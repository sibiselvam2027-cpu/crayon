"""Offline checks for the signed-in web modes. No provider or personal data."""
import base64
import io
import json
import sqlite3

from cryptography.fernet import Fernet
import pytest

import cr_config as config
import cr_db as db
import cr_isolated_chat as isolated
import cr_projects as projects
import cr_web_app as web
import cr_web_auth as auth
import cr_web_http as http


@pytest.fixture
def local(monkeypatch):
    """Run ownership, version predicates, transactions and FK cascades in SQLite."""
    conn = sqlite3.connect(':memory:')
    conn.row_factory = sqlite3.Row
    conn.execute('PRAGMA foreign_keys=ON')
    conn.execute('CREATE TABLE users(user_id BIGINT PRIMARY KEY)')
    conn.execute('CREATE TABLE web_sessions(user_id BIGINT,expires_at TEXT)')
    conn.executemany('INSERT INTO users VALUES(?)', [(7,), (8,)])
    conn.commit()
    class Connection:
        @staticmethod
        def transaction():
            return conn

    def query(sql, params=(), fetch='all'):
        sql = sql.replace('%s', '?').replace(' FOR UPDATE', '').replace('now()', 'CURRENT_TIMESTAMP')
        cur = conn.execute(sql, params)
        if fetch == 'one':
            return cur.fetchone()
        if fetch == 'all':
            return cur.fetchall()

    monkeypatch.setenv('CRAYON_WEB_ENCRYPTION_KEY', Fernet.generate_key().decode())
    monkeypatch.setattr(db, '_conn', Connection)
    monkeypatch.setattr(db, 'q', query)
    projects.init()
    yield conn
    conn.close()


def call(project, action, owner=7, **fields):
    return projects.handle(owner, {'id': project['id'], 'version': project['version'],
                                   'action': action, **fields})


def create(name):
    return projects.handle(7, {'action': 'create', 'name': name})['project']


def test_owner_and_project_boundaries(local, monkeypatch):
    observed = []
    def answer(uid, message, pairs, reference):
        observed.append((uid, pairs, json.loads(reference)))
        return 'Reply to ' + message
    monkeypatch.setattr(isolated, 'answer', answer)
    one, two = create('Alpine'), create('Studio')
    assert projects.handle(8, {'action': 'list'}) == {'projects': []}
    assert {p['name'] for p in projects.handle(7, {'action': 'list'})['projects']} == {'Alpine', 'Studio'}
    one = call(one, 'edit', name='Alpine', instructions='Use metres')['project']
    encoded = base64.b64encode(b'Summit is 3400 metres').decode()
    one = call(one, 'upload', name='notes.txt', data=encoded)['project']
    file_id = one['files'][0]['id']
    assert '3400' not in json.dumps(one)
    assert call(one, 'download', file=file_id)['data'] == encoded
    for action in ('open', 'edit', 'send', 'delete', 'download', 'remove_file'):
        with pytest.raises(ValueError, match='unavailable'):
            call(one, action, owner=8, file=file_id, message='hello')
    with pytest.raises(ValueError):
        call(two, 'download', file=file_id)
    first = call(one, 'send', message='Camp starts Wednesday', chat=None)
    one = first['project']
    with pytest.raises(ValueError):
        call(two, 'send', chat=first['active'], message='hello')
    follow = call(one, 'send', chat=first['active'], message='What day?')
    assert observed[-1][1] == [('Camp starts Wednesday', 'Reply to Camp starts Wednesday')]
    another = call(follow['project'], 'send', chat=None, message='Brief me')
    assert another['active'] != first['active']
    assert observed[-1][1] == []
    context = observed[-1][2]
    assert context['instructions'] == 'Use metres'
    assert '3400' in str(context) and 'Wednesday' in str(context)
    call(two, 'send', message='Brief me', chat=None)
    assert observed[-1][2] == {'project': 'Studio', 'instructions': '', 'references': []}
    stored = str(list(map(tuple, local.execute('SELECT * FROM web_projects'))))
    assert all(s not in stored for s in ('Alpine', 'Wednesday', '3400', 'Use metres'))
    assert encoded not in local.execute('SELECT encrypted FROM web_project_files').fetchone()[0]
    one = call(another['project'], 'delete_chat', chat=first['active'])['project']
    one = call(one, 'remove_file', file=file_id)['project']
    call(one, 'send', chat=None, message='Check context')
    assert 'Wednesday' not in str(observed[-1]) and '3400' not in str(observed[-1])
    assert local.execute('SELECT count(*) FROM web_project_files').fetchone()[0] == 0


@pytest.mark.parametrize('erase_account', [False, True])
def test_cascades(local, erase_account):
    p = create('Project')
    p = call(p, 'upload', name='hello.md', data='aGVsbG8=')['project']
    if erase_account:
        local.execute('DELETE FROM users WHERE user_id=7')
    else:
        call(p, 'delete')
    for table in ('web_projects', 'web_project_files'):
        assert local.execute('SELECT count(*) FROM ' + table).fetchone()[0] == 0


def test_stale_writes_and_deletion_during_generation(local, monkeypatch):
    p = create('Draft')
    updated = call(p, 'edit', name='Final', instructions='')['project']
    with pytest.raises(projects.Conflict):
        call(p, 'delete')
    def answer(*args):
        call(updated, 'delete')
        local.commit()  # A separate tab has already committed the delete.
        return 'Late reply'
    monkeypatch.setattr(isolated, 'answer', answer)
    with pytest.raises(projects.Conflict):
        call(updated, 'send', message='hello')
    assert projects.handle(7, {'action': 'list'})['projects'] == []


def test_file_checks_and_context_budget(local):
    p = create('Notes')
    for name, data in [('a.exe', 'YQ=='), ('../a.txt', 'YQ=='), ('a.md', '!!!'),
                       ('a.md', ''), ('a.txt', 'A' * 1400000), ('a.md', 'AA==')]:
        with pytest.raises(ValueError):
            call(p, 'upload', name=name, data=data)
    p['files'] = [dict(name='brief', text='A' * 50000 + ' specificphrase ' + 'Z' * 45000)]
    active = {'title': 'hello', 'turns': []}
    p['chats'] = [active]
    _, context, shortened = projects._context(p, active, 'specificphrase')
    assert shortened and 'specificphrase' in context and len(context) < 43000


def test_incognito_never_uses_regular_transport_or_writes(monkeypatch):
    seen = []
    def query(sql, params, fetch):
        assert sql.startswith('SELECT (SELECT count(*)')
        seen.append(params)
        return {'n': 0}
    monkeypatch.setattr(db, 'q', query)
    monkeypatch.setattr(isolated, '_usage', {})
    monkeypatch.setattr(config, 'DAILY_MESSAGE_CAP', 1)
    monkeypatch.setattr(web, 'submit', lambda *args: pytest.fail('regular transport'))
    def complete(system, messages):
        assert [m['content'] for m in messages] == ['question', 'reply', 'follow-up']
        assert [m['role'] for m in messages] == ['user', 'assistant', 'user']
        return 'temporary answer'
    monkeypatch.setattr(isolated, '_complete', complete)
    body = {'turns': [['question', 'reply']], 'message': 'follow-up'}
    assert isolated.incognito(7, body) == {'reply': 'temporary answer'}
    assert seen == [(7, 7)]
    with pytest.raises(ValueError, match='limit'):
        isolated.incognito(7, body)
    for extra in ({'project': 'x'}, {'turns': [['bad']]}, {'turns': [['q', 'a']] * 13},
                  {'turns': [['q' * 8000, 'a' * 9000]] * 2}, {'message': 'password=example123'}):
        with pytest.raises(ValueError, match='Invalid|long|credentials'):
            isolated.incognito(7, {**body, **extra})


def test_routes_fail_closed(monkeypatch):
    class Handler:
        path = '/web/incognito'
        headers = {'Origin': 'https://example.test', 'Content-Type': 'application/json'}
        def __init__(self):
            self.wfile = io.BytesIO()
            self.out = {}
        def send_response(self, status):
            self.code = status
        def send_header(self, key, value):
            self.out[key] = value
        def end_headers(self):
            pass

    def post(path='/web/incognito'):
        h = Handler()
        h.path = path
        assert http.handle(h, 'POST', b'{"message":"private text","turns":[]}')
        assert h.out['Cache-Control'] == 'no-store'
        return h
    monkeypatch.setattr(auth, 'origin', lambda: 'https://wrong.test')
    assert post().code == 403
    monkeypatch.setattr(auth, 'origin', lambda: 'https://example.test')
    assert post().code == post('/web/projects').code == 401
    monkeypatch.setattr(auth, 'session', lambda header: {'user_id': 7})
    monkeypatch.setattr(isolated, 'check_usage', lambda uid, **opts: None)
    def fail(*args):
        raise ValueError('provider leaked private text')
    monkeypatch.setattr(isolated, '_complete', fail)
    failed = post()
    assert failed.code == 503 and b'private text' not in failed.wfile.getvalue()
    monkeypatch.setattr(isolated, '_complete', lambda *args: 'ok')
    assert json.loads(post().wfile.getvalue()) == {'reply': 'ok'}
