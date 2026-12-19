// node --test tests/prompt_actions.test.cjs (Node 18+, no network).
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {runInNewContext} = require('node:vm');
const source = readFileSync(require.resolve('../app.js'), 'utf8');

class Node {
  constructor(tag) {
    this.tag = tag;
    this.children = [];
    this.className = this.textContent = this.innerHTML = '';
  }
  appendChild(child) { child.parentElement = this; this.children.push(child); return child; }
  append(...children) { children.forEach(c => this.appendChild(c)); }
  setAttribute(key, value) { this[key] = value; }
  addEventListener(event, fn) { this['on' + event] = fn; }
  showModal() { this.open = true; }
  focus() { this.focused = true; }
  select() { this.selected = this.value; }
  close() { this.open = false; this.onclose(); }
  remove() { this.parentElement.children = this.parentElement.children.filter(child => child !== this); }
  async click() { await this.onclick(); await new Promise(resolve => setImmediate(resolve)); }
}

function client(share, writeText) {
  const clipboard = [], log = new Node('section'), body = new Node('body');
  const context = {
    document: {body, createElement: tag => new Node(tag)}, log, stick() {},
    navigator: {share, clipboard: {writeText: writeText || (async text => clipboard.push(text))}},
    setTimeout() {}, clearTimeout() {},
  };
  const esc = source.slice(source.indexOf('const esc ='), source.indexOf('function inline('));
  const render = source.slice(source.indexOf('function add('), source.indexOf('function setBusy('));
  runInNewContext(esc + render, context);
  function prompt(...args) {
    context.addPrompt(...args);
    const row = log.children.at(-1);
    const bubble = row.children.find(el => el.className === 'bubble');
    const actions = row.children.find(el => el.className === 'prompt-actions');
    assert.ok(bubble && actions, 'actions are siblings of the bubble and stay out of exports');
    assert.equal(actions.role, 'group');
    assert.equal(actions['aria-label'], 'Prompt actions');
    const buttons = actions.children.filter(el => el.tag === 'button');
    assert.deepEqual(buttons.map(b => b.type), ['button', 'button']);
    assert.deepEqual(buttons.map(b => b['aria-label']), ['Copy prompt', 'Share prompt']);
    const [copy, share] = buttons;
    assert.match(copy.textContent + copy.innerHTML, /Copy/i);
    assert.match(share.textContent + share.innerHTML, /Share/i);
    return {bubble, copy, share};
  }
  return {body, clipboard, prompt};
}

test('each prompt acts on its own original plaintext, even after another message arrives', async () => {
  const shared = [];
  const {prompt, clipboard} = client(async data => shared.push({...data}));
  const text = 'Compare A & B\n  "Paris" <script> €50';
  const first = prompt(text);
  const second = prompt('Second question');
  assert.doesNotMatch(first.bubble.innerHTML, /<script>|Copy|Share/);
  await first.copy.click();
  await second.share.click();
  await first.share.click();
  assert.deepEqual(clipboard, [text]);
  assert.deepEqual(shared, [{text:'Second question'}, {text}]);
});

test('fresh and restored prompts exclude filenames and attachment previews from both actions', async () => {
  const shared = [];
  const {prompt, clipboard} = client(async data => shared.push({...data}));
  const fresh = prompt('Review this', ['private.txt']);
  const restored = prompt('My text\n\n[Attached files, available in /work]\n- name\n  start of file:\n  |secret');
  for (const item of [fresh, restored]) {
    await item.copy.click();
    await item.share.click();
  }
  assert.deepEqual(clipboard, ['Review this', 'My text']);
  assert.deepEqual(shared, [{text:'Review this'}, {text:'My text'}]);
});

test('cancelling native share leaves clipboard untouched', async () => {
  let calls = 0;
  const {prompt, clipboard} = client(async () => {
    calls++;
    throw Object.assign(new Error('Cancelled'), {name:'AbortError'});
  });
  await prompt('Keep private').share.click();
  assert.equal(calls, 1);
  assert.deepEqual(clipboard, []);
});

test('missing native share falls back to copying only the selected text', async () => {
  const {prompt, clipboard} = client();
  prompt('Other message');
  await prompt('Share this').share.click();
  assert.deepEqual(clipboard, ['Share this']);
});

test('blocked clipboard opens a labelled read-only selection for manual copying', async () => {
  const {body, prompt} = client(undefined, async () => { throw new Error('Permission denied'); });
  const text = 'A & B\n  Second line <with markup>';
  const {copy, share} = prompt(text, ['private.txt']);
  for (const button of [copy, share]) {
    await button.click();
    const [dialog] = body.children;
    assert.equal(dialog.tag, 'dialog');
    assert.equal(dialog.open, true);
    assert.equal(dialog['aria-label'], 'Copy prompt');
    const [label, done] = dialog.children;
    const [field] = label.children;
    assert.equal(label.tag, 'label');
    assert.equal(field.tag, 'textarea');
    assert.equal(field.readOnly, true);
    assert.equal(field.value, text);
    assert.equal(field.focused, true);
    assert.equal(field.selected, text);
    await done.click();
    assert.equal(body.children.length, 0);
  }
});
