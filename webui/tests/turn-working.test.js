import { expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';

test('late enqueue responses cannot restore delivered rows, and reconnect reloads the queue', async () => {
  const root = import.meta.dir + '/..';
  const build = await Bun.build({ entrypoints: [root + '/public/app.js'], target: 'browser', format: 'iife' });
  const { window } = new JSDOM(await Bun.file(root + '/public/index.html').text(), {
    url: 'http://localhost/', runScripts: 'outside-only', pretendToBeVisual: true,
  });
  try {
    window.localStorage.setItem('codex-webui-locale', 'zh-CN');
    window.matchMedia = () => ({ matches: false, addEventListener() {} });
    window.HTMLCanvasElement.prototype.getContext = () => ({ fillRect() {}, measureText: () => ({ width: 10 }) });
    window.ResizeObserver = class { observe() {} };
    window.CSS = { escape: s => s };
    window.Notification = { permission: 'denied' };
    let reply,listing;
    window.fetch=(_,options)=>new Promise(resolve=>{
      const message=options?.body&&JSON.parse(options.body);
      if(message?.method!=='host/queue')return;
      const respond=result=>resolve(Response.json({type:'rpc/result',result}));
      if(message.params.action==='add')reply=respond;
      else listing=respond;
    });
    window.eval(await build.outputs[0].text());
    const api=window.__codexWebuiDebug;
    Object.assign(api.state,{connected:true,transport:'sse',config:{defaultCwd:'/tmp',home:'/tmp'},
      active:{id:'one',cwd:'/tmp',canAcceptDirectInput:true,turns:[]}});
    api.state.models=[{model:'fixture',isDefault:true}];api.renderModels();
    const list=window.document.querySelector('#pendingTurns');
    const pending={threadId:'one',revision:1,items:[{id:'a',text:'README'}]};
    const empty={threadId:'one',revision:2,items:[]};
    api.notify('turn/started',{threadId:'one',turn:{id:'first'}});
    window.document.querySelector('#prompt').value='README';
    const request=window.document.querySelector('#enqueue').onclick();
    api.notify('host/queue',pending);
    expect(list.textContent).toContain('README');
    api.notify('host/queue',empty);
    reply(pending);
    await request;
    expect(list.hidden).toBe(true);
    expect(list.textContent).toBe('');
    api.notify('host/queue',{...pending,revision:3});
    api.notify('turn/started',{threadId:'one',turn:{id:'next'}});
    listing({...empty,revision:4});
    await Bun.sleep(10);
    expect(list.hidden).toBe(true);
    api.notify('host/queue',{...pending,revision:5});
    api.handle({type:'bridge/status',status:'disconnected'});
    expect(list.hidden).toBe(true);
    api.handle({type:'bridge/status',status:'connected'});
    listing({...pending,revision:1,items:[{id:'b',text:'new'}]});
    await Bun.sleep(10);
    expect(list.textContent).toContain('new');
    expect(list.textContent).not.toContain('README');
  } finally {window.close()}
}, 15000);

test('saved preferences survive delayed account data and Save and resend uses them once',async()=>{
  const root=import.meta.dir+'/..';
  const build=await Bun.build({entrypoints:[root+'/public/app.js'],target:'browser',format:'iife'});
  const {window:w}=new JSDOM(await Bun.file(root+'/public/index.html').text(),{
    url:'http://localhost/',runScripts:'outside-only',pretendToBeVisual:true,
  });
  try {
    const $=s=>w.document.querySelector(s);
    const profile={id:'work',name:'工作账号',shared:false};
    w.__cageAccounts={current:profile,profiles:[profile]};
    w.matchMedia=()=>({matches:false,addEventListener(){}});
    w.HTMLCanvasElement.prototype.getContext=()=>({fillRect(){},measureText:()=>({width:10})});
    w.ResizeObserver=class{observe(){}};
    w.CSS={escape:s=>s};
    w.Notification={permission:'denied'};
    w.localStorage.setItem('cage:work:codex-webui-permission-mode','guardian-approvals');
    w.localStorage.setItem('codex-webui-model','chosen');
    w.localStorage.setItem('codex-webui-effort:chosen','high');
    const calls=[];
    let finish;
    w.fetch=async (_,opt)=>{
      const body=opt?.body&&JSON.parse(opt.body);
      if(body?.method==='host/edit'){
        calls.push(body.params);
        return new Promise(resolve=>finish=resolve);
      }
      return new Promise(()=>{});
    };
    w.eval(await build.outputs[0].text());
    const api=w.__codexWebuiDebug;
    Object.assign(api.state,{connected:true,transport:'sse',config:{defaultCwd:'/tmp',home:'/tmp'},
      active:{id:'one',cwd:'/tmp',turns:[]},models:[{model:'default',isDefault:true},
        {model:'chosen',supportedReasoningEfforts:[{reasoningEffort:'low'},{reasoningEffort:'high'}]}]});
    api.renderModels();
    expect(api.selectedPermission().mode).toBe('default');
    api.renderAccount({type:'chatgpt',displayName:'Profile',initials:'PR'});
    expect($('#accountName').textContent).toBe('工作账号');
    expect($('#accountAvatar').textContent).toBe('工作');
    expect(api.selectedPermission().mode).toBe('guardian-approvals');
    api.setPermissionProfiles([{id:'limited'}]);
    api.setPermissionMode('profile:limited');
    api.setPermissionProfiles([]);
    expect(api.selectedPermission().mode).toBe('default');
    api.setPermissionProfiles([{id:'limited'}]);
    expect(api.selectedPermission().mode).toBe('profile:limited');
    api.syncTurnSnapshot({id:'turn-1',status:'completed',items:[
      {id:'user',type:'userMessage',content:[{type:'text',text:'original'}]}
    ]});
    $('#prompt').value='unrelated draft';
    $('.user-edit').click();
    $('.user-message-input').value='changed';
    $('.user-edit-save').click();
    $('.user-edit-save').click();
    await Bun.sleep(5);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({threadId:'one',beforeTurnId:'turn-1',text:'changed',
      settings:{model:'chosen',effort:'high',permissions:'limited'}});
    finish(Response.json({type:'rpc/error',error:'test rejection'}));
    await Bun.sleep(5);
    expect($('.user-edit-save').disabled).toBe(false);
    expect($('.user-message-input').value).toBe('changed');
    expect($('#prompt').value).toBe('unrelated draft');
    const oldSave=$('.user-edit-save');
    api.state.active={id:'other',cwd:'/tmp',turns:[]};
    oldSave.click();
    $('.user-edit-cancel').click();
    $('.user-edit').click();
    expect($('.user-message-input')).toBeNull();
    expect(calls).toHaveLength(1);
  }finally{w.close();}
},15000);

import {createMessageEditor} from '../edit-service.js';
test('edit resumes unloaded conversations, keeps legacy identity, and rejects busy queues before mutation',async()=>{
  const thread={cwd:'/tmp',id:'t',status:{type:'notLoaded'},historyMode:'paginated',
    turns:[{id:'first',items:[{type:'userMessage',content:[{type:'text',text:'before'}]}]}]};
  const calls=[];
  const q={items:[],busy:true};
  const edit=createMessageEditor(async(method,params)=>{
    calls.push({method,params});
    if(method==='thread/read')return {thread};
    if(method==='thread/fork')return {thread:{id:'branch'}};
    if(method==='turn/start')return {turn:{id:'second'}};
  },{list:()=>q});
  const args={threadId:'t',beforeTurnId:'first',text:'after',settings:{model:'chosen',effort:'high'}};
  await expect(edit(args)).rejects.toThrow('队列');
  expect(calls.map(c=>c.method)).toEqual(['thread/read']);
  calls.length=0;q.busy=false;
  expect((await edit(args)).threadId).toBe('t');
  expect(calls.map(c=>c.method)).toEqual(['thread/read','thread/resume','thread/revert','turn/start']);
  expect(calls.at(-1).params.input[0].text).toBe('after');
  thread.historyMode='legacy';calls.length=0;
  expect((await edit(args)).threadId).toBe('t');
  expect(calls.map(c=>c.method)).toEqual(['thread/read','thread/revert','turn/start']);
  expect(calls.at(-1).params.threadId).toBe('t');
});

test('streaming respects a scroll up even before the pending animation frame runs',async()=>{
  const {window:w}=new JSDOM('<section></section><button hidden></button>',{runScripts:'outside-only'});
  try{
    let frame;
    w.requestAnimationFrame=callback=>{frame=callback;return 1;};
    w.ResizeObserver=class {observe(){}};
    const {conversationScroll:init}=await import('../public/conversation-scroll.js');
    const root=w.document.querySelector('section'),button=w.document.querySelector('button');
    let height=900,top=0;
    Object.defineProperties(root,{
      scrollHeight:{get:()=>height},clientHeight:{get:()=>300},
      scrollTop:{get:()=>top,set:value=>{top=Math.max(0,Math.min(value,height-300));}},
    });
    const viewport=init(root,button);
    viewport.latest();frame();
    height+=50;viewport.update();frame();
    expect(top).toBe(650);
    viewport.update();top-=10;frame();
    expect(button.hidden).toBe(false);
    height+=120;viewport.update();frame();
    expect(top).toBe(640);
    button.click();frame();
    expect(button.hidden).toBe(true);
    expect(top).toBe(770);
    viewport.restore(120);viewport.update();frame();
    expect(top).toBe(120);
    root.scrollTop=height;root.dispatchEvent(new w.Event('scroll'));
    height+=60;viewport.update();frame();
    expect(top).toBe(830);
    expect(button.hidden).toBe(true);
  }finally{w.close();}
});

test('uploaded images and files stay out of message text but survive an edit',async()=>{
  const {splitAttachments,attachedText,attachmentSummary}=await import('../public/attachments.js');
  const paths=['/home/dev/.local/share/codex-cage/uploads/attachment-a_b-2/图 1.png',
    '/app/tmp/attachment-xyz/file "q".pdf'];
  const raw=attachedText('hello',paths);
  expect(splitAttachments(raw)).toEqual({text:'hello',paths});
  expect(attachmentSummary(raw)).toBe('hello 图 1.png file "q".pdf');
  expect(splitAttachments(attachedText('',paths))).toEqual({text:'',paths});
  expect(splitAttachments(attachedText('updated',splitAttachments(raw).paths)).paths).toEqual(paths);
  for(const plain of ['Attached file: "/some/file.txt"','Attached file: "/tmp/attachment-one/.."','Attached file: bad JSON','read /tmp/test.jpg']){
    expect(splitAttachments(plain)).toEqual({text:plain,paths:[]});
  }
});

test('drafts survive navigation, failed sends and missing files without crossing accounts',async()=>{
  const root=import.meta.dir+'/..';
  const build=await Bun.build({entrypoints:[root+'/public/app.js'],target:'browser',format:'iife'});
  const {window:w}=new JSDOM(await Bun.file(root+'/public/index.html').text(),{
    url:'http://localhost/',runScripts:'outside-only',pretendToBeVisual:true,
  });
  try{
    const $=s=>w.document.querySelector(s);
    const profile={id:'personal',name:'个人',shared:false};
    w.__cageAccounts={current:profile,profiles:[profile]};
    w.matchMedia=()=>({matches:false,addEventListener(){}});
    w.HTMLCanvasElement.prototype.getContext=()=>({fillRect(){},measureText:()=>({width:10})});
    w.ResizeObserver=class{observe(){}};
    w.CSS={escape:s=>s};
    w.Notification={permission:'denied'};
    w.AbortSignal=AbortSignal;
    const key=id=>'cage:personal:draft:thread:'+id;
    const file='/tmp/attachment-xyz/ok.txt',lost='/tmp/attachment-xyz/lost.txt';
    w.localStorage.setItem(key('two'),JSON.stringify({text:'saved',attachments:[file,lost,'/etc/hosts']}));
    w.localStorage.setItem('cage:other:draft:thread:one',JSON.stringify({text:'other'}));
    let respond;
    w.fetch=async(url,opt)=>{
      if(opt?.method==='HEAD')return new Response(null,{status:url.includes('lost.txt')?404:200});
      const body=opt?.body&&JSON.parse(opt.body);
      if(body?.method==='thread/read')return Response.json({type:'rpc/result',result:{thread:{
        id:body.params.threadId,cwd:'/tmp',turns:[],canAcceptDirectInput:true
      }}});
      if(body?.method==='turn/start')return new Promise(resolve=>respond=resolve);
      return new Promise(()=>{});
    };
    w.eval(await build.outputs[0].text());
    const api=w.__codexWebuiDebug;
    Object.assign(api.state,{connected:true,transport:'sse',config:{defaultCwd:'/tmp',home:'/tmp'}});
    api.state.models=[{model:'fixture',isDefault:true}];api.renderModels();
    const input=$('#prompt');
    const type=value=>{input.value=value;input.dispatchEvent(new w.Event('input'))};
    expect(await api.openThread('one')).toBe(true);
    expect(input.value).toBe('');
    type('first');
    expect(JSON.parse(w.localStorage.getItem(key('one'))).text).toBe('first');
    expect(await api.openThread('two')).toBe(true);
    await Bun.sleep(5);
    expect(input.value).toBe('saved');
    expect(api.state.attachments).toEqual([file]);
    expect($('#toast').textContent).toContain('lost.txt');
    expect(await api.openThread('one')).toBe(true);
    expect(input.value).toBe('first');
    expect(api.state.attachments).toEqual([]);
    $('#composer').requestSubmit();
    await api.openThread('two');
    respond(Response.json({type:'rpc/error',error:'failed'}));
    await Bun.sleep(5);
    expect(input.value).toBe('saved');
    await api.openThread('one');
    expect(input.value).toBe('first');
    $('#composer').requestSubmit();
    respond(Response.json({type:'rpc/result',result:{turn:{id:'sent',status:'inProgress'}}}));
    await Bun.sleep(5);
    expect(w.localStorage.getItem(key('one'))).toBeNull();
    expect(w.localStorage.getItem('cage:other:draft:thread:one')).toContain('other');
  }finally{w.close()}
},15000);

import {ThreadProjects} from '../thread-projects.js';
import {mkdtempSync,mkdirSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';

test('project changes survive reload and failed starts, and attach once to the next accepted turn',async()=>{
  const root=mkdtempSync(join(tmpdir(),'cage-move-'));
  try{
    const paths=['old','intermediate','new'].map(x=>join(root,x));
    for(const p of paths)mkdirSync(p);
    const init=()=>new ThreadProjects(join(root,'projects.json'),[root],root);
    let projects=init(),busy=false,failed=true;
    const calls=[];
    const request=(m,p)=>projects.call(m,p,async(method,params)=>{
      calls.push({method,params});
      if(method==='thread/read')return {thread:{id:'t',cwd:paths[0],status:{type:'idle'}}};
      if(method==='turn/start'&&failed)throw Error('offline');
      return {};
    });
    const move=i=>projects.change({threadId:'t',previous:paths[i-1],cwd:paths[i]},request,{list:()=>({items:[],busy})});
    busy=true;await expect(move(1)).rejects.toThrow('队列');busy=false;
    await move(1);await move(2);projects=init();
    expect((await request('thread/read',{threadId:'t'})).thread.cwd).toBe(paths[2]);
    await expect(request('turn/start',{threadId:'t'})).rejects.toThrow('offline');
    failed=false;await request('turn/start',{threadId:'t'});
    expect(calls.at(-1).params.cwd).toBe(paths[2]);
    expect(JSON.parse(calls.at(-1).params.additionalContext.projectChange.value)).toEqual({
      previousProject:{name:'old',path:paths[0]},currentProject:{name:'new',path:paths[2]}
    });
    projects=init();await request('turn/start',{threadId:'t'});
    expect(calls.at(-1).params.additionalContext).toBeUndefined();
  }finally{rmSync(root,{recursive:true})}
});

test('edit the last steering item in place without using the first image',async()=>{
  const messages=['first','last'].map((text,i)=>({type:'userMessage',id:'m'+i,content:[{type:'text',text},{type:'localImage',path:'/img'+i}]}));
  const calls=[];
  const edit=createMessageEditor(async(method,p)=>{
    calls.push({method,p});
    if(method==='thread/read')return {thread:{id:'chat',cwd:'/tmp',cagePreviousCwd:'/old',status:{type:'idle'},turns:[{id:'t',items:messages}]}};
    if(method==='thread/fork')return {thread:{id:'copy'}};
    if(method==='turn/start')return {turn:{id:'new'}};
  },{list:()=>({items:[]})});
  const args={threadId:'chat',beforeTurnId:'t',messageId:'m1',originalText:'last',text:'corrected',settings:{model:'m'}};
  await expect(edit({...args,originalText:'stale'})).rejects.toThrow('刷新');
  expect((await edit(args)).threadId).toBe('chat');
  expect(calls.map(c=>c.method)).toEqual(['thread/read','thread/read','thread/revert','turn/start']);
  expect(calls.at(-1).p.input).toEqual([{type:'text',text:'corrected'},{type:'localImage',path:'/img1'}]);
  expect(JSON.parse(calls.at(-1).p.additionalContext.priorRequests.value)).toEqual(['first']);
  expect(calls.at(-1).p.additionalContext.priorRequests.value).toBe('["first"]');
});
