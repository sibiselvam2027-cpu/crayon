// Offline UI contract checks. Uses a small DOM and fake transport, no network.
'use strict';
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const run = async code => {
  const events = {}, calls = [], results = [];
  function check(value, item){if(!value)throw Error(item);results.push(item)}
  class Element {
    constructor(tag) {
      this.tag=tag;this.children=[];this.attrs={};this.value='';this.hidden=false;this._txt='';this.classes=new Set();
      this.classList={toggle:(c,y)=>y?this.classes.add(c):this.classes.delete(c),contains:c=>this.classes.has(c)};
    }
    set textContent(s){this.children=[];this._txt=s}
    get textContent(){return this._txt+this.children.map(c=>c.textContent).join('')}
    setAttribute(k,v){this.attrs[k]=v}
    append(...nodes){for(const c of nodes){c.parent=this;this.children.push(c)}}
    replaceChildren(...nodes){this._txt='';this.children=[];this.append(...nodes)}
    remove(){this.parent.children=this.parent.children.filter(n=>n!==this)}
    querySelectorAll(select) {let tags=select.split(',').map(s=>s.trim());return this.children.flatMap(c=>[...(tags.includes(c.tag)?[c]:[]),...c.querySelectorAll(select)])}
    focus(){}
    showModal(){this.open=true}
    close(){this.open=false;this.onclose?.()}
    click(){if(!this.disabled)this.onclick?.()}
  }
  let window={addEventListener:(name,cb)=>events[name]=cb},document={body:new Element('body'),createElement:tag=>new Element(tag)};
  class AbortController {signal={aborted:false};abort(){this.signal.aborted=true}}
  class FileReader {readAsDataURL(){this.result='data:text/plain;base64,aGVsbG8=';this.onload()}}
  let token='sample',revoked=false,late=null,hold=false,failure=0,project=null;
  const fetch=async(url,args)=>{
    const body=JSON.parse(args.body);calls.push({url,body,args});
    let data=null;
    if(hold)await new Promise(resolve=>late=resolve);
    if(failure)return {ok:false,status:failure,json:async()=>({error:'Failed safely'})}
    if(url==='/web/incognito')data={reply:'Private reply'};
    else {
      const action=body.action;
      if(action==='list')data={projects:project?[{id:'p',name:project.name}]:[]};
      if(action==='create')project={id:'p',name:body.name,instructions:'',version:1,chats:[],files:[]};
      if(action==='send'){
        if(!body.chat)project.chats.push({id:'c'+project.chats.length,title:body.message,turns:[]});
        let chat=body.chat?project.chats.find(c=>c.id===body.chat):project.chats.at(-1);
        chat.turns.push([body.message,'Project reply']);
        data={active:chat.id,project};
      }
      if(action==='edit'){project.name=body.name;project.instructions=body.instructions}
      if(action==='upload')project.files.push({name:body.name,id:'f',size:5});
      if(action==='remove_file')project.files=[];
      if(action==='delete_chat')project.chats=project.chats.filter(c=>c.id!==body.chat);
      if(action==='delete'){project=null;data={deleted:true}}
      if(!data)data={project};
      if(project&&!['list','open','create'].includes(action))project.version++;
    }
    return {ok:true,status:200,json:async()=>JSON.parse(JSON.stringify(data))}
  };
  new Function('window','document','fetch','AbortController','FileReader','confirm','prompt',code)(window,document,fetch,AbortController,FileReader,()=>true,()=>null);
  const flush=async()=>{for(let i=0;i<20;i++)await Promise.resolve()};
  const body=document.body, all=sel=>body.querySelectorAll(sel), dlg=()=>all('dialog')[0], btn=label=>all('button').find(b=>b.textContent===label);
  const click=async name=>{let b=btn(name);if(!b)throw Error('Button missing '+name+' in '+body.textContent.slice(0,500));b.click();await flush()};
  const type=(name,s)=>{let t=all('textarea,input').find(n=>n.attrs['aria-label']===name);if(!t)throw Error('Missing '+name);t.value=s;t.oninput?.();return t};
  const open=async name=>{window.CrayonSpaces.open(name,()=>token,()=>{revoked=true});await flush()};
  await open('incognito');
  check(!calls.length&&dlg().open,'No history fetch when opening incognito');
  let input=type('Message','first secret');
  await click('Send');
  check(body.textContent.includes('Private reply')&&input.value==='','Private response');
  type('Message','second');await click('Send');
  check(JSON.stringify(calls.at(-1).body.turns)==='[["first secret","Private reply"]]','Transient follow-up');
  check(calls.every(c=>c.url==='/web/incognito'&&c.args.cache==='no-store'&&c.args.headers.Authorization==='Bearer sample'),'Only authenticated no-store private endpoint');
  type('Message','draft');await click('End chat');
  check(!dlg()&&!input.value&&!body.textContent,'End clears conversation and draft');
  await open('incognito');hold=true;type('Message','again');await click('Send');
  check(!calls.at(-1).body.turns.length,'No carryover into new private chat');
  await click('End chat');check(calls.at(-1).args.signal.aborted,'Pending request aborted');
  hold=false;await open('projects');late();await flush();
  check(!body.textContent.includes('Private reply'),'Late private reply discarded');
  type('New project name','My topic');await click('Create project');
  check(body.textContent.includes('My topic'),'Create project');
  type('Project instructions','Use bullet points');await click('Save changes');
  check(project.instructions==='Use bullet points','Edit instructions');
  type('Message','New topic');await click('Send');
  check(calls.at(-1).body.id==='p'&&calls.at(-1).body.chat===null&&body.textContent.includes('Project reply'),'New project thread');
  type('Message','continue');await click('Send');check(calls.at(-1).body.chat==='c0','Continue thread');
  await click('+ New chat');type('Message','Other topic');await click('Send');
  check(project.chats.length===2&&calls.at(-1).body.chat===null,'Separate thread in same project');
  await click('New topic');check(body.textContent.includes('continue'),'Reopen earlier thread');
  const picker=all('input').find(i=>i.type==='file');picker.files=[{name:'Hello.txt',size:5}];picker.onchange();await flush();
  check(calls.at(-1).body.data==='aGVsbG8='&&btn('Hello.txt'),'File upload');
  await click('Remove');check(!project.files.length,'Remove file');
  failure=409;const draft=type('Message','Do not lose');await click('Send');
  check(draft.value==='Do not lose'&&btn('Reload project'),'Conflict preserves draft');
  failure=0;await click('Reload project');
  check(draft.value==='Do not lose','Reload keeps draft');type('Message','');
  await click('Delete');check(project.chats.length===1,'Delete one chat');
  await click('All projects');await click('My topic');check(!!btn('Other topic'),'Reopen saved project');
  await click('Delete project');check(!project&&!!btn('Create project'),'Delete project');
  check(calls.filter(c=>c.url==='/web/projects').every(c=>!JSON.stringify(c.body).includes('secret')&&!c.body.turns),'No private or untrusted turns sent to project routes');
  await click('Close');
  for(const event of ['storage','pagehide']){await open('incognito');let t=type('Message','draft');events[event]({key:'crayon.web.session'});check(!dlg()&&!t.value,'Clear on '+event)}
  await open('incognito');dlg().oncancel({preventDefault(){}});check(!dlg(),'Clear on Escape');
  failure=401;await open('incognito');type('Message','bye');await click('Send');check(!dlg()&&revoked,'Close on unauthorized');
  failure=0;hold=true;await open('incognito');type('Message','switch');await click('Send');
  token='changed';late();await flush();check(!dlg()&&!body.textContent,'Different account cannot see pending reply');
  return results;
};
run(readFileSync(join(__dirname, '../private/docs/spaces.js'), 'utf8'))
  .then(checks => console.log(checks.length + ' UI checks passed'))
  .catch(error => { console.error(error); process.exitCode = 1; });
