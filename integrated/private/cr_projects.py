"""Private, owner-scoped projects. Revisions prevent stale writes after a reply."""
import json
import re
import secrets

import cr_db as db
import cr_isolated_chat as chat
import cr_project_files as files
import cr_web_app as web

SCHEMA = (
    """CREATE TABLE IF NOT EXISTS web_projects(
        user_id BIGINT NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
        id TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1,
        title TEXT NOT NULL, encrypted TEXT NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY(user_id,id))""",
    """CREATE TABLE IF NOT EXISTS web_project_files(
        user_id BIGINT NOT NULL, project_id TEXT NOT NULL, id TEXT NOT NULL,
        encrypted TEXT NOT NULL, PRIMARY KEY(user_id,project_id,id),
        FOREIGN KEY(user_id,project_id) REFERENCES web_projects(user_id,id) ON DELETE CASCADE)"""
)


class Conflict(ValueError):
    pass


def init():
    for sql in SCHEMA:
        db.q(sql, fetch='none')


def _id():
    return secrets.token_urlsafe(24)


def _require_id(value):
    if not isinstance(value, str) or not re.fullmatch(r'[A-Za-z0-9_-]{32}', value):
        raise ValueError('Invalid identifier.')
    return value


def _find(items, ident):
    _require_id(ident)
    for item in items:
        if item['id'] == ident:
            return item
    raise ValueError('Item no longer available.')


def _view(project):
    return {**project, 'files': [{k: f[k] for k in ('id', 'name', 'size')}
                                 for f in project['files']]}


def _create(uid, name):
    project = dict(id=_id(), version=1, name=name, instructions='', chats=[], files=[])
    with db._conn().transaction():
        # First-time Telegram web sessions can predate a user profile.
        db.q("""INSERT INTO users(user_id) SELECT user_id FROM web_sessions
                WHERE user_id=%s AND expires_at>now() LIMIT 1 ON CONFLICT DO NOTHING""",
             (uid,), 'none')
        if not db.q('SELECT user_id FROM users WHERE user_id=%s FOR UPDATE', (uid,), 'one'):
            raise ValueError('Sign in again to create a project.')
        if db.q('SELECT count(*) AS n FROM web_projects WHERE user_id=%s',
                (uid,), 'one')['n'] >= 20:
            raise ValueError('You can keep up to 20 projects.')
        db.q('INSERT INTO web_projects(user_id,id,title,encrypted) VALUES(%s,%s,%s,%s)',
             (uid, project['id'], web.encode(name), web.encode(project)), 'none')
    return {'project': _view(project)}


def _load(uid, pid):
    row = db.q('SELECT encrypted FROM web_projects WHERE user_id=%s AND id=%s',
               (uid, _require_id(pid)), 'one')
    if not row:
        raise ValueError('Project unavailable.')
    return web.decode(row['encrypted'])


def _save(uid, project, upload=None, removal=None):
    prior = project['version']
    project['version'] += 1
    pid = project['id']
    with db._conn().transaction():
        row = db.q("""UPDATE web_projects SET version=version+1, title=%s, encrypted=%s,
                     updated_at=now() WHERE user_id=%s AND id=%s AND version=%s RETURNING id""",
                   (web.encode(project['name']), web.encode(project), uid, pid, prior), 'one')
        if not row:
            raise Conflict('Project changed. Reload it and try again.')
        if upload:
            db.q('INSERT INTO web_project_files(user_id,project_id,id,encrypted) VALUES(%s,%s,%s,%s)',
                 (uid, pid, upload[0], web.encode(upload[1])), 'none')
        if removal:
            db.q('DELETE FROM web_project_files WHERE user_id=%s AND project_id=%s AND id=%s',
                 (uid, pid, removal), 'none')


def _excerpt(text, budget, terms):
    """Keep the beginning, relevant passages and most recent ending, in order."""
    if len(text) <= budget:
        return text
    width = min(1000, budget // 3 - 8)
    chunks = [text[i:i+width] for i in range(0, len(text), width)]
    def score(i):
        words = set(re.findall(r'\w+', chunks[i].casefold()))
        return len(terms & words), i
    best = sorted(range(1, len(chunks)-1), key=score, reverse=True)
    selected = sorted([0, len(chunks)-1] + best[:budget // (width + 4) - 2])
    return '\n…\n'.join(chunks[i] for i in selected)


def _context(project, active, question):
    # Preserve direct conversational roles for the latest complete turns. Older
    # turns compete for context alongside other chats and the files.
    recent, remaining = [], 20000
    for q, a in reversed(active['turns']):
        if len(q) + len(a) > remaining or len(recent) >= 16:
            break
        recent.append((q, a))
        remaining -= len(q) + len(a)
    sources = [('file', f['name'], f['text']) for f in project['files']]
    for item in project['chats']:
        turns = item['turns']
        if item is active and recent:
            turns = turns[:-len(recent)]
        if turns:
            content = '\n'.join('User: ' + q + '\nCrayon: ' + a for q, a in turns)
            sources.append(('chat', item['title'], content))
    terms = set(re.findall(r'\w{2,}', question.casefold()))
    references = []
    left, shortened = 42000, False
    for i, (kind, name, content) in enumerate(sorted(sources, key=lambda s: len(s[2]))):
        excerpt = _excerpt(content, left // (len(sources) - i), terms)
        shortened |= excerpt != content
        left -= len(excerpt)
        references.append({'type': kind, 'name': name, 'text': excerpt})
    context = json.dumps({'project': project['name'], 'instructions': project['instructions'],
                          'references': references}, ensure_ascii=False)
    return recent[::-1], context, shortened


def _send(uid, project, body):
    question = chat.checked(body.get('message'))
    if body.get('chat') is None:
        if len(project['chats']) >= 32:
            raise ValueError('This project has 32 chats. Remove one to start another.')
        active = {'id': _id(), 'title': ' '.join(question.split())[:62], 'turns': []}
        project['chats'].insert(0, active)
    else:
        active = _find(project['chats'], body['chat'])
    total = sum(len(q) + len(a) for c in project['chats'] for q, a in c['turns'])
    if total + len(question) + 12000 > 400000 or len(active['turns']) >= 200:
        raise ValueError('Chat storage is full. Start another chat or remove an old one.')
    pairs, reference, shortened = _context(project, active, question)
    response = chat.answer(uid, question, pairs, reference)
    active['turns'].append([question, response])
    project['chats'].remove(active)
    project['chats'].insert(0, active)
    return {'active': active['id'], 'shortened': shortened}


def handle(uid, body):
    action = body.get('action')
    if action == 'list':
        rows = db.q('SELECT id,title FROM web_projects WHERE user_id=%s ORDER BY updated_at DESC',
                    (uid,))
        return {'projects': [{'id': r['id'], 'name': web.decode(r['title'])} for r in rows]}
    if action == 'create':
        return _create(uid, chat.checked(body.get('name'), 80))
    pid = body.get('id')
    project = _load(uid, pid)
    if action == 'open':
        return {'project': _view(project)}
    version = body.get('version')
    if type(version) is not int or version != project['version']:
        raise Conflict('Project changed. Reload it and try again.')
    upload = removal = None
    result = {}
    if action == 'delete':
        if not db.q('DELETE FROM web_projects WHERE user_id=%s AND id=%s AND version=%s RETURNING id',
                    (uid, pid, version), 'one'):
            raise Conflict('Project changed. Reload it and try again.')
        return {'deleted': True}
    if action == 'edit':
        project['name'] = chat.checked(body.get('name'), 80)
        project['instructions'] = chat.checked(body.get('instructions'), 4000, optional=True)
    elif action == 'upload':
        if len(project['files']) >= 8:
            raise ValueError('You can keep up to eight files in a project.')
        name = chat.checked(body.get('name'), 150)
        if any(f['name'].casefold() == name.casefold() for f in project['files']):
            raise ValueError('That filename is already in this project.')
        text, size = files.extract(name, body.get('data'))
        ident = _id()
        project['files'].append(dict(id=ident, name=name, text=text, size=size))
        upload = (ident, body['data'])
    elif action in ('remove_file', 'download'):
        item = _find(project['files'], body.get('file'))
        if action == 'download':
            raw = db.q('SELECT encrypted FROM web_project_files WHERE user_id=%s AND project_id=%s AND id=%s',
                       (uid, pid, item['id']), 'one')
            if not raw:
                raise ValueError('File unavailable.')
            return {'name': item['name'], 'data': web.decode(raw['encrypted'])}
        removal = item['id']
        project['files'].remove(item)
    elif action in ('rename_chat', 'delete_chat'):
        item = _find(project['chats'], body.get('chat'))
        if action == 'rename_chat':
            item['title'] = chat.checked(body.get('title'), 80)
        else:
            project['chats'].remove(item)
    elif action == 'send':
        result = _send(uid, project, body)
    else:
        raise ValueError('Unknown project action.')
    # Network work and file extraction happen outside the DB transaction.
    _save(uid, project, upload, removal)
    return {**result, 'project': _view(project)}
