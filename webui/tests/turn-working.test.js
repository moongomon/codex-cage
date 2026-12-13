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
