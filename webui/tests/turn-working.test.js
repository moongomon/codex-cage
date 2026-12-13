import { expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';

test('thinking indicator spans turn startup and clears on completion or failure', async () => {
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
    // Keep boot and background sync offline. Control only the turn/start response.
    let respond;
    window.fetch = (_, options) => new Promise(resolve => {
      if (options?.body && JSON.parse(options.body).method === 'turn/start') respond = resolve;
    });
    window.eval(await build.outputs[0].text());
    const api = window.__codexWebuiDebug;
    Object.assign(api.state, {
      connected: true, transport: 'sse', config: { defaultCwd: '/tmp', home: '/tmp' },
      active: { id: 'test', cwd: '/tmp', canAcceptDirectInput: true, turns: [] },
    });
    api.state.models = [{model:'astra',catalogLimits:{normal:272000,max:872000,percent:95}}];
    api.renderModels();
    window.document.querySelector('#modelSubmenuButton').click();
    const limits = window.document.querySelector('.catalog-limits').textContent;
    expect(limits).toContain('872,000');
    expect(limits).toContain('828,400');
    api.notify('thread/tokenUsage/updated',{threadId:'test',tokenUsage:{modelContextWindow:258400,last:{totalTokens:64600}}});
    const tooltip = window.document.querySelector('#contextUsage').dataset.tooltip;
    expect(tooltip).toContain('25%');
    expect(tooltip).toContain('258,400');
    expect(tooltip).not.toContain('872,000');
    const prompt = window.document.querySelector('#prompt');
    const submit = () => {
      prompt.value = 'hello';
      window.document.querySelector('#composer').requestSubmit();
    };
    const check = async expected => {
      await Bun.sleep(0);
      const indicators = window.document.querySelectorAll('#conversation .turn-working');
      expect(Array.from(indicators, node => node.textContent)).toEqual(expected);
    };
    const thinking = ['正在思考...'];
    const turn = { id: 'a', status: 'inProgress' };
    submit();
    await check(thinking);
    respond(Response.json({ type: 'rpc/result', result: { turn } }));
    await check(thinking);
    api.notify('turn/started', { threadId: 'test', turn });
    await check(thinking);
    const compact={threadId:'test',turnId:'a',item:{type:'contextCompaction',id:'compact-a'}};
    const notices=()=>Array.from(window.document.querySelectorAll('.context-compaction'),el=>el.textContent);
    api.notify('item/started',{...compact,threadId:'background'});
    expect(notices()).toEqual([]);
    api.notify('item/started',compact);
    expect(notices()).toEqual(['正在压缩上下文…']);
    api.notify('item/completed',compact);
    api.notify('thread/compacted',{threadId:'test',turnId:'a'});
    expect(notices()).toEqual(['上下文已压缩']);
    api.notify('item/started',{...compact,item:{...compact.item,id:'compact-b'}});
    api.notify('turn/completed',{threadId:'test',turn:{...turn,status:'failed',items:[compact.item]}});
    expect(notices()).toEqual(['上下文已压缩','上下文压缩失败']);
    api.notify('turn/completed',{threadId:'test',turn:{id:'history',status:'completed',
      items:[{type:'contextCompaction',id:'history-compact'}]}});
    expect(notices()).toEqual(['上下文已压缩','上下文压缩失败','上下文已压缩']);
    api.notify('turn/completed', { threadId: 'test', turn: { ...turn, status: 'completed' } });
    await check([]);

    submit();
    await check(thinking);
    respond(Response.json({ type: 'rpc/error', error: 'failed' }));
    await check([]);
    expect(prompt.value).toBe('hello');

    api.notify('turn/started',{threadId:'test',turn});
    api.handle({type:'bridge/status',status:'disconnected'});
    await check([]);
    expect(window.document.querySelector('#sendButton').dataset.turnId).toBe('');
    let status='notLoaded';
    window.fetch=async (_,options)=>{
      const method=options?.body && JSON.parse(options.body).method;
      if(method==='host/thread/live')return Response.json({type:'rpc/result',result:{
        active:true,beforeRestart:true,turn:{...turn,items:[]}
      }});
      if(method==='thread/read')return Response.json({type:'rpc/result',result:{thread:{status:{type:status}}}});
      return new Promise(()=>{});
    };
    api.handle({type:'bridge/status',status:'connected'});
    await api.syncActiveThread();
    await check([]);
    expect(api.state.active.turns.at(-1).status).toBe('interrupted');
    expect(window.document.querySelector('#toast').textContent).toContain('上一轮任务已中断');
    expect(prompt.value).toBe('hello');
    status='active';
    await api.syncActiveThread();
    await check(thinking);
  } finally {
    window.close();
  }
}, 15000);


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
  }finally{w.close();}
},15000);

import {createMessageEditor} from '../edit-service.js';
test('edit resumes unloaded conversations, forks legacy history, and rejects busy queues before mutation',async()=>{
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
  expect((await edit(args)).threadId).toBe('branch');
  expect(calls.map(c=>c.method)).toEqual(['thread/read','thread/fork','turn/start']);
  expect(calls.at(-1).params.threadId).toBe('branch');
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
  expect(attachmentSummary(raw)).toBe('hello · 图 1.png · file "q".pdf');
  expect(splitAttachments(attachedText('',paths))).toEqual({text:'',paths});
  expect(splitAttachments(attachedText('updated',splitAttachments(raw).paths)).paths).toEqual(paths);
  for(const plain of ['Attached file: "/some/file.txt"','Attached file: "/tmp/attachment-one/.."','Attached file: bad JSON','read /tmp/test.jpg']){
    expect(splitAttachments(plain)).toEqual({text:plain,paths:[]});
  }
});
