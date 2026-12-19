// node --test tests/chat_render.test.cjs (Node 18+, no network or model)
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {runInNewContext} = require('node:vm');
const src = readFileSync(require.resolve('../app.js'), 'utf8');

function section(start, stop) {
  const lo = src.indexOf(start), hi = src.indexOf(stop, lo);
  assert.ok(lo >= 0 && hi > lo, start);
  return src.slice(lo, hi);
}
class Element {
  constructor(tag) {
    this.tag = tag;
    this.children = [];
    this.classList = {remove() {}, add: x => { this.state = x; }};
  }
  appendChild(node) { this.children.push(node); }
  setAttribute(key, val) { this[key] = val; }
  addEventListener(key, fn) { this[key] = fn; }
  querySelector(selector) { return this[selector] ??= new Element('div'); }
}
function client(overrides = {}) {
  const ctx = {
    document: {createElement: tag => new Element(tag)}, URL, TextDecoder, AbortController,
    pending: [], input: {value:'', focus(){}}, busy:false, sid:'example', signedIn:false, agentMode:false,
    stick(){}, stopThink(){}, ...overrides
  };
  const fns = section('const esc =', 'function add(') +
    section('function addPrompt(', 'function setBusy(') +
    section('function finishSearch(', 'async function previews(') +
    section('async function stream(', 'let signedIn =') +
    section('async function openChat(', 'async function bootChats(') +
    section('function chatMessages()', 'function saveBlob(');
  runInNewContext(fns, ctx);
  return ctx;
}
const answer = 'Read [the source](https://example.com/report).';
const qs = ['What led to the votes?', 'Who is the prime minister?', 'What does the budget cover?'];
const xml = '<follow-ups>\n' + qs.join('\n') + '\n</follow-ups>';
const fence = '```follow-ups\n' + qs.join('\n') + '\n```';

test('XML and fenced follow-ups stay out of every streamed prefix', () => {
  const {splitReply} = client();
  for (const suffix of [xml, fence, fence.replace('follow-ups',' Follow-Ups  ').replaceAll('\n','\r\n')]) {
    for (let i = 0; i <= suffix.length; ++i) {
      assert.equal(splitReply(answer+'\n\n'+suffix.slice(0,i), true).text, answer, 'prefix '+i);
    }
    const result = splitReply(answer+'\n\n'+suffix);
    assert.equal(result.text, answer);
    assert.deepEqual([...result.questions], qs);
  }
});

test('incomplete and invalid suggestions never become visible code or controls', () => {
  const {splitReply} = client();
  for (const suffix of ['<follow-ups>\nWhat', '```follow-ups\nWhat', '<follow-ups></follow-ups>',
    '<follow-ups>\n<img src=x>\n' + 'a'.repeat(180) + '\n</follow-ups>']) {
    const result = splitReply(answer+'\n'+suffix);
    assert.equal(result.text, answer);
    assert.equal(result.questions.length, 0);
  }
});

test('numbering and duplicates are removed, with at most three suggestions', () => {
  const result = client().splitReply('Hello\n<FOLLOW-UPS>\n1. A?\n- a?\n* B?\n3) C?\nD?\n</FOLLOW-UPS>');
  assert.deepEqual([...result.questions], ['A?', 'B?', 'C?']);
  assert.equal(result.text,'Hello');
});

test('code examples, ordinary prose and actual search commands remain intact', () => {
  const {splitReply} = client();
  for (const sample of ['Use the <follow-ups> tag.', '```xml\n'+xml+'\n```',
    '````markdown\n'+fence+'\n````', '```web-search\nFrance news\n```']) {
    assert.equal(splitReply(sample+'\n'+xml).text,sample);
  }
});

test('click sends the exact question once and cannot discard drafts or attach a pending file', () => {
  const sent = [], app = client({ask:q=>sent.push(q), toast(){}});
  const b = new Element('div');
  assert.equal(app.renderReply(b,answer+'\n'+xml,'demo'),answer);
  assert.match(b.innerHTML,/href="https:\/\/example.com\/report"/);
  assert.doesNotMatch(b.innerHTML,/follow-ups|prime minister/);
  assert.equal(b.children[0].textContent,'via demo');
  const buttons = b.children[1].children;
  assert.deepEqual(buttons.map(x=>x.textContent),qs);
  buttons[1].click();
  app.busy = true; buttons[0].click();
  app.busy = false; app.input.value='draft'; buttons[2].click();
  app.input.value=''; app.pending.push('notes.txt'); buttons[2].click();
  assert.deepEqual(sent,[qs[1]]);
});

test('the send flow passes only the visible prompt to message actions', async () => {
  const sent = [], shared = [], rows = [];
  const app = client({
    pending: ['file.txt'], input: {style: {}, focus() {}}, hero: new Element('hero'),
    navigator: {share: async data => shared.push(data.text)},
    renderPending() {}, startThink() {}, setBusy() {}, planFinish() {}, refreshChats() {},
    wantSpeak: false, previews: async () => 'private file excerpt',
    add(role, html) {
      const bubble = new Element(role);
      bubble.innerHTML = html;
      bubble.parentElement = new Element('row');
      rows.push(bubble);
      return bubble;
    },
  });
  app.stream = async text => { sent.push(text); return 'Reply'; };
  runInNewContext(section('async function ask(', 'function stopNow('), app);
  await app.ask('Check A & B\nLine two');
  assert.match(sent[0], /private file excerpt/);
  assert.match(rows[0].innerHTML, /file.txt/);
  const buttons = rows[0].parentElement.children[0].children;
  await buttons.find(el => el.textContent === 'Share').click();
  assert.deepEqual(shared, ['Check A & B\nLine two']);
  assert.equal(rows[1].parentElement.children.length, 0);
});

test('restored questions render as buttons, user content stays literal', async () => {
  const rendered=[];
  const app=client({stopNow(){}, killWorker(){}, store:new Map(), renderPending(){}, log:{},
    hero:new Element('div'), markActive(){}, closeSide(){},
    add(role,html) {const el=new Element(role); el.parentElement=new Element('row'); el.innerHTML=html; rendered.push(el); return el;},
    fetch:async()=>({json:async()=>({messages:[{role:'user',text:xml},{role:'ai',text:answer+'\n'+fence}]})})});
  await app.openChat('saved');
  assert.match(rendered[0].innerHTML,/&lt;follow-ups&gt;/);
  assert.equal(rendered[0].parentElement.children[0].className,'prompt-actions');
  assert.equal(rendered[1].children[0].children.length,3);
  assert.doesNotMatch(rendered[1].innerHTML,/follow-ups/);
});

test('sources are grouped by host without dropping distinct articles or accepting bad URLs', () => {
  const card = new Element(), rows = ['https://www.example.com/1','https://example.com/1',
    'https://example.com/2','javascript:alert(1)','invalid','https://b.com','https://c.com',
    'https://d.com','https://e.com','https://f.com','https://g.com'].map(url=>({url,title:'Article'}));
  client().finishSearch(card,rows,'');
  const links=card['.srcs'].children;
  assert.equal(links.length,6);
  assert.equal(links[0].children[0].textContent,'example.com (3)');
  assert.equal(links[0].children[2].href,'https://example.com/1');
  assert.equal(links[5].textContent,'f.com');
  assert.equal(card['.hd span'].textContent,'Web sources');
  assert.equal(rows.length,11);
});

test('failed searches are labelled and never displayed as success', () => {
  const card = new Element();
  client().finishSearch(card,[],'No connection');
  assert.equal(card.state,'bad');
  assert.equal(card['.hd span'].textContent,'Search failed');
  assert.equal(card['.srcs'].textContent,'No connection');
});

test('stream returns only the answer for voice, with clickable questions in the bubble', async () => {
  const frames = [], chunks = [answer, '\n<fol', 'low-ups>\nOne?\n', '</follow-ups>'];
  const b=new Element();
  let pending;
  const app=client({requestAnimationFrame:fn=>{pending=fn;return 1;},cancelAnimationFrame:()=>{pending=null;},
    fetch:async()=>({ok:true,body:{getReader:()=>({read:async()=>{
      if (pending) {pending();pending=null;frames.push(b.innerHTML);}
      if (!chunks.length) return {done:true};
      return {value:Buffer.from('data: '+JSON.stringify({t:chunks.shift()})+'\n\n')};
    }})}})});
  assert.equal(await app.stream('q',b),answer);
  assert.equal(b.children[0].children[0].textContent,'One?');
  assert.ok(frames.length>=3);
  assert.doesNotMatch(frames.join(''),/follow|&lt;fol|One\?/);
});

test('exports preserve the user prompt and exclude assistant controls', () => {
  const rows = [true,false].map(user=>({classList:{contains:()=>user},querySelector:s=>
    s==='.reply-text' && !user ? {innerText:'Answer'} : s==='.bubble' ? {innerText:user?'Question':'Answer and buttons'} : null}));
  const app = client({log:{querySelectorAll:()=>rows}});
  assert.deepEqual(Array.from(app.chatMessages(),r=>r.text),['Question','Answer']);
});
