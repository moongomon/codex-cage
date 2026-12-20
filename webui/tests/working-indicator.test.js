import { expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';

test('working indicator spans turn startup and clears on completion or failure', async () => {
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
    // Open a real draft destination. Keep boot and background sync offline.
    const thread={id:'test',cwd:'/tmp',canAcceptDirectInput:true,turns:[]};
    let respond;
    window.fetch = (_, options) => new Promise(resolve => {
      const method=options?.body&&JSON.parse(options.body).method;
      if(method==='thread/read')resolve(Response.json({type:'rpc/result',result:{thread}}));
      if(method==='turn/start')respond=resolve;
    });
    window.eval(await build.outputs[0].text());
    const api = window.__codexWebuiDebug;
    Object.assign(api.state, {
      connected: true, transport: 'sse', config: { defaultCwd: '/tmp', home: '/tmp' },
      threads:[thread],
    });
    expect(await api.openThread(thread.id)).toBe(true);
    api.state.models = [{model:'astra',catalogLimits:{normal:272000,max:872000,percent:95}}];
    api.renderModels();
    window.document.querySelector('#modelSubmenuButton').click();
    const limits = window.document.querySelector('.catalog-limits').textContent;
    expect(limits).toContain('872,000');
    expect(limits).toContain('828,400');
    expect([...window.document.querySelectorAll(".catalog-limits data")].map(el=>el.value)).toEqual(["872000","95","828400","272000"]);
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
    const working = ['正在工作...'];
    let now=1800000000000;
    window.Date.now=()=>now;
    const elapsed=()=>window.document.querySelector('#conversation .turn-working')?.dataset.elapsed;
    const turn = { id: 'a', status: 'inProgress', startedAt: now/1000-78 };
    submit();
    await check(working);
    expect(elapsed()).toBe('0s');
    now+=2000;
    api.notify('turn/started',{threadId:'test',turn:{id:'a',status:'inProgress'}});
    expect(elapsed()).toBe('2s');
    respond(Response.json({ type: 'rpc/result', result: { turn } }));
    await check(working);
    expect(elapsed()).toBe('80s');
    now+=3000;
    api.notify('turn/started', { threadId: 'test', turn });
    expect(elapsed()).toBe('83s');
    api.syncTurnSnapshot({id:'a',status:'inProgress',items:[]});
    expect(elapsed()).toBe('83s');
    await check(working);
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
    await check(working);
    respond(Response.json({ type: 'rpc/error', error: 'failed' }));
    await check([]);
    expect(prompt.value).toBe('hello');

    api.notify('turn/started',{threadId:'test',turn});
    api.handle({type:'bridge/status',status:'disconnected'});
    await check([]);
    expect(window.document.querySelector('#sendButton').dataset.turnId).toBe('');
    let status='notLoaded',restart=true;
    window.fetch=async (_,options)=>{
      const method=options?.body && JSON.parse(options.body).method;
      if(method==='host/thread/live')return Response.json({type:'rpc/result',result:{
        active:true,...(restart?{beforeRestart:true}:{}),turn:{...turn,items:[]}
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
    now+=17000;
    status='active';
    await api.syncActiveThread();
    await check(working);
    expect(elapsed()).toBe('100s');
    // Quota exhaustion ends the thread as systemError while the live record still claims it runs.
    // The view must close that turn itself, or switching accounts keeps showing it as in progress.
    restart=false;
    status='systemError';
    await api.syncActiveThread();
    await check([]);
    expect(window.document.querySelector('#sendButton').dataset.turnId).toBe('');
    expect(api.state.active.turns.at(-1).status).toBe('interrupted');
  } finally {
    window.close();
  }
}, 15000);
