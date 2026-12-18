(() => {
  'use strict';

  const el = (tag, cls, text) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  function button(label, act, cls = '') {
    const b = el('button', cls, label);
    b.type = 'button';
    b.onclick = act;
    return b;
  }
  function field(label, placeholder, max, multiline = false) {
    const input = el(multiline ? 'textarea' : 'input');
    input.maxLength = max;
    input.placeholder = placeholder;
    input.setAttribute('aria-label', label);
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.setAttribute('autocorrect', 'off');
    return input;
  }
  function recent(turns) {
    let size = 0;
    const out = [];
    for (const pair of turns.slice(-12).reverse()) {
      size += pair[0].length + pair[1].length;
      if (size > 32000) break;
      out.unshift(pair);
    }
    return out;
  }
  function asBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result.split(',')[1]);
      reader.onerror = reader.onabort = () => reject(new Error('Cannot read this file.'));
      reader.readAsDataURL(file);
    });
  }
  function download(file) {
    const bytes = Uint8Array.from(atob(file.data), c => c.charCodeAt(0));
    const url = URL.createObjectURL(new Blob([bytes], {type: 'application/octet-stream'}));
    const link = el('a');
    link.href = url;
    link.download = file.name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }

  let dispose = null;
  function close() { if (dispose) dispose(); }
  window.addEventListener('pagehide', close);
  window.addEventListener('storage', e => {
    if (e.key === 'crayon.web.session' || e.key === null) close();
  });

  function open(mode, token, expired) {
    close();
    if (!token() || !['incognito', 'projects'].includes(mode)) return;
    const incognito = mode === 'incognito';
    const bearer = token();
    const abort = new AbortController();
    const alive = () => !abort.signal.aborted && bearer === token();
    const dialog = el('dialog', mode);
    dialog.id = 'spaces';
    dialog.setAttribute('aria-label', incognito ? 'Incognito chat' : 'Projects');
    let project = null, chat = null, busy = false;
    const transient = [];
    const top = el('div', 'sp-top');
    const title = el('strong', 'sp-title', incognito ? 'Incognito chat' : 'Projects');
    const back = button('All projects', () => home(), 'sp-link');
    const end = button(incognito ? 'End chat' : 'Close', close, 'sp-end');
    const workspace = el('div', 'sp-work');
    const rail = el('div', 'sp-rail');
    const center = el('div', 'sp-center');
    const feed = el('div', 'sp-feed');
    feed.setAttribute('role', 'log');
    const status = el('div', 'sp-status');
    status.setAttribute('role', 'status');
    const input = field('Message', incognito ? 'Message privately…' : 'Ask about this project…', 8000, true);
    input.rows = 2;
    const send = button('Send', submit, 'sp-primary');
    const composer = el('div', 'sp-composer');
    composer.append(input, send);
    const hint = el('div', 'sp-hint');
    const mobile = button('Chats & files', () => toggleRail(), 'sp-mobile');
    const logo = el('img');
    logo.src = './crayon.svg';
    logo.alt = 'Crayon';
    top.append(logo, back, title, mobile, end);
    center.append(feed, status, composer, hint);
    workspace.append(rail, center);
    dialog.append(top, workspace);
    document.body.append(dialog);

    dispose = () => {
      dispose = null;
      abort.abort();
      transient.length = 0;
      project = chat = null;
      input.value = '';
      dialog.querySelectorAll('input,textarea').forEach(node => { node.value = ''; });
      rail.replaceChildren();
      feed.replaceChildren();
      status.replaceChildren();
      if (dialog.open) dialog.close();
      dialog.remove();
    };
    dialog.oncancel = e => { e.preventDefault(); close(); };
    dialog.onclose = () => { if (!abort.signal.aborted) close(); };
    input.onkeydown = e => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        submit();
      }
    };
    input.oninput = () => { send.disabled = busy || !input.value.trim(); };
    function toggleRail(show = !dialog.classList.contains('sp-expanded')) {
      dialog.classList.toggle('sp-expanded', show);
      mobile.textContent = show ? 'Back to chat' : 'Chats & files';
      mobile.setAttribute('aria-expanded', String(show));
    }
    function layout() {
      const inside = !!project;
      back.hidden = mobile.hidden = rail.hidden = !inside;
      composer.hidden = hint.hidden = !inside && !incognito;
      if (!incognito) title.textContent = inside ? project.name : 'Projects';
      dialog.classList.toggle('sp-inside', inside);
    }
    function lock(value) {
      busy = value;
      dialog.querySelectorAll('button, input, textarea').forEach(node => {
        if (node !== end && node !== mobile) node.disabled = value;
      });
      feed.setAttribute('aria-busy', String(value));
      input.oninput();
    }
    async function request(payload) {
      if (!alive()) throw new Error();
      const res = await fetch(incognito ? '/web/incognito' : '/web/projects', {
        method: 'POST', credentials: 'omit', cache: 'no-store', signal: abort.signal,
        headers: {'Content-Type': 'application/json', Authorization: 'Bearer ' + bearer},
        body: JSON.stringify(payload)
      });
      if (!alive()) throw new Error();
      if (res.status === 401) { close(); expired(); throw new Error(); }
      const data = await res.json();
      if (!alive()) throw new Error();
      if (!res.ok) {
        const error = new Error(data.error || 'Request failed. Try again.');
        error.conflict = res.status === 409;
        throw error;
      }
      return data;
    }
    async function run(task, label = 'Saving…') {
      if (busy || !alive()) return;
      lock(true);
      status.textContent = label;
      try {
        await task();
        if (!alive()) return;
        status.textContent = '';
      } catch (error) {
        if (!alive()) return;
        status.textContent = error.message || 'Connection interrupted. Try again.';
        if (error.conflict && project) {
          status.append(button('Reload project', () => openProject(project.id, true)));
        } else if (!incognito && !project) {
          status.append(button('Refresh', home));
        }
      } finally {
        if (!alive() && !abort.signal.aborted) close();
        if (alive()) {
          lock(false);
          if (!composer.hidden && !dialog.classList.contains('sp-expanded')) input.focus();
        }
      }
    }
    function message(who, text) {
      const row = el('div', 'sp-message ' + (who === 'You' ? 'sp-you' : ''));
      row.append(el('strong', '', who), el('div', '', text));
      feed.append(row);
    }
    function renderChat(shortened = false) {
      layout();
      feed.replaceChildren();
      const active = project?.chats.find(c => c.id === chat);
      const turns = incognito ? transient : active?.turns || [];
      if (!turns.length) {
        const empty = el('div', 'sp-empty');
        const heading = incognito ? 'A conversation just for now' : 'New project chat';
        empty.append(el('h2', '', heading));
        if (incognito) {
          empty.append(el('p', '', 'Crayon keeps this conversation out of history, saved memory, projects and Telegram. End the chat or leave this page to clear it.'));
          empty.append(el('p', '', 'Messages and recent turns go to the AI provider for replies. Its retention policy applies. Avoid sharing passwords or credentials.'));
        } else {
          empty.append(el('p', '', 'Every chat here can use this project’s instructions, files and earlier conversations. Add files or start with a question.'));
        }
        feed.append(empty);
      } else {
        if (active) feed.append(el('h2', 'sp-chat-title', active.title));
        for (const [q, a] of turns) { message('You', q); message('Crayon', a); }
      }
      hint.textContent = incognito
        ? 'Incognito · Recent turns go to the AI provider. End chat to clear this view.'
        : project.files.length + ' files · ' + project.chats.length + ' chats · ' +
          (shortened ? 'This reply used selected excerpts.' : 'Only this project supplies context.');
      input.oninput();
      feed.scrollTop = feed.scrollHeight;
    }
    function submit() {
      const text = input.value.trim();
      if (!text || busy || (!incognito && !project)) return;
      run(async () => {
        if (incognito) {
          const data = await request({message: text, turns: recent(transient)});
          if (!alive()) return;
          transient.push([text, data.reply]);
        } else {
          const data = await change('send', {message: text, chat});
          chat = data.active;
          renderRail();
          input.value = '';
          renderChat(data.shortened);
          return;
        }
        input.value = '';
        renderChat();
      }, 'Crayon is thinking…');
    }
    async function change(action, fields = {}) {
      const data = await request({id: project.id, version: project.version, action, ...fields});
      if (!alive()) throw new Error();
      if (data.project) project = data.project;
      return data;
    }
    function selectChat(id) {
      if (busy) return;
      if (id !== chat && input.value.trim() && !confirm('Discard this unsent message?')) return;
      if (id !== chat) input.value = '';
      chat = id;
      toggleRail(false);
      renderRail();
      renderChat();
      input.focus();
    }
    function enter(data, preserve = false) {
      if (!alive()) return;
      project = data.project;
      if (!preserve) { chat = null; input.value = ''; }
      else if (!project.chats.some(c => c.id === chat)) chat = null;
      toggleRail(false);
      renderRail();
      renderChat();
    }
    function openProject(id, preserve = false) {
      run(async () => enter(await request({action: 'open', id}), preserve), 'Opening project…');
    }
    function renderRail() {
      rail.replaceChildren();
      const settings = el('details', 'sp-settings');
      settings.append(el('summary', '', 'Project settings'));
      const name = field('Project name', 'Project name', 80);
      name.value = project.name;
      const instructions = field('Project instructions', 'How should Crayon help in this project?', 4000, true);
      instructions.rows = 5;
      instructions.value = project.instructions;
      settings.append(el('label', '', 'Name'), name, el('label', '', 'Instructions'), instructions,
        button('Save changes', () => run(async () => {
          await change('edit', {name: name.value, instructions: instructions.value});
          renderRail();
          renderChat();
        })),
        button('Delete project', () => {
          if (confirm('Delete this project, its chats and all its files? This cannot be undone.')) {
            run(async () => { await change('delete'); await listProjects(); });
          }
        }, 'sp-danger'));
      rail.append(settings, button('+ New chat', () => selectChat(null), 'sp-new'));
      rail.append(el('h3', '', 'Chats'));
      if (!project.chats.length) rail.append(el('p', '', 'Your first message starts a chat.'));
      for (const c of project.chats) {
        const row = el('div', 'sp-row');
        const link = button(c.title, () => selectChat(c.id), 'sp-item');
        link.setAttribute('aria-current', String(c.id === chat));
        row.append(link);
        if (c.id === chat) {
          row.append(button('Rename', () => {
            const next = prompt('Chat title', c.title);
            if (next?.trim()) run(async () => {
              await change('rename_chat', {chat, title: next});
              renderRail();
              renderChat();
            });
          }, 'sp-link'), button('Delete', () => {
            if (confirm('Delete this chat and remove it from project context?')) {
              run(async () => { await change('delete_chat', {chat}); enter({project}); });
            }
          }, 'sp-danger'));
        }
        rail.append(row);
      }
      rail.append(el('h3', '', 'Files · ' + project.files.length + '/8'));
      for (const f of project.files) {
        const row = el('div', 'sp-row');
        const link = button(f.name, () => run(async () => {
          download(await change('download', {file: f.id}));
        }, 'Preparing download…'), 'sp-item');
        link.title = 'Download · ' + Math.ceil(f.size / 1024) + ' KiB';
        const remove = button('Remove', () => {
          if (confirm('Remove this file? Existing chat replies will remain.')) {
            run(async () => {
              await change('remove_file', {file: f.id});
              renderRail();
              renderChat();
            });
          }
        }, 'sp-danger');
        remove.setAttribute('aria-label', 'Remove ' + f.name);
        row.append(link, remove);
        rail.append(row);
      }
      const picker = el('input');
      picker.type = 'file';
      picker.hidden = true;
      picker.accept = '.pdf,.docx,.pptx,.xlsx,.txt,.md,.csv,.tsv,.json';
      picker.onchange = () => {
        const file = picker.files[0];
        picker.value = '';
        if (!file) return;
        if (!file.size || file.size > 1048576) {
          status.textContent = 'Choose a non-empty file up to 1 MiB.';
          return;
        }
        run(async () => {
          const data = await asBase64(file);
          if (!alive()) return;
          await change('upload', {name: file.name, data});
          renderRail();
          renderChat();
        }, 'Reading file…');
      };
      if (project.files.length < 8) rail.append(picker, button('+ Add file', () => picker.click()));
      rail.append(el('p', '', 'PDF, Word, PowerPoint, Excel, TXT, MD, CSV, TSV or JSON. Up to 1 MiB and 100,000 characters per file. Select a filename to download it.'));
      rail.append(el('p', '', 'Crayon saves project files and chats. The AI provider receives text and relevant excerpts for replies. Images and scanned pages are skipped.'));
    }
    async function listProjects() {
      project = chat = null;
      input.value = '';
      toggleRail(false);
      layout();
      rail.replaceChildren();
      feed.replaceChildren();
      const data = await request({action: 'list'});
      const area = el('div', 'sp-library');
      area.append(el('h2', '', 'Your projects'),
        el('p', '', 'Give a topic its own chats, files and instructions. Project chats stay separate from account memory and Telegram.'));
      const name = field('New project name', 'Name your project', 80);
      const create = () => {
        if (!name.value.trim()) { name.focus(); return; }
        run(async () => enter(await request({action: 'create', name: name.value})), 'Creating project…');
      };
      name.onkeydown = e => { if (e.key === 'Enter' && !e.isComposing) create(); };
      const row = el('div', 'sp-create');
      row.append(name, button('Create project', create, 'sp-primary'));
      area.append(row);
      for (const p of data.projects) {
        area.append(button(p.name, () => openProject(p.id), 'sp-card'));
      }
      feed.append(area);
    }
    function home() {
      if (input.value.trim() && !confirm('Discard this unsent message?')) return;
      run(listProjects, 'Loading projects…');
    }
    layout();
    dialog.showModal();
    if (incognito) { renderChat(); input.focus(); }
    else home();
  }

  window.CrayonSpaces = {open, close};
})();
