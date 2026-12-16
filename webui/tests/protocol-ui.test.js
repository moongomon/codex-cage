import {test,expect} from 'bun:test';
import {JSDOM} from 'jsdom';
import fc from 'fast-check';
import {requestForm,notice,diagnosticsOnly,safeNotification} from '../public/protocol-ui.js';
import {Attention} from '../attention.js';
import {recentThread,alreadySent} from '../turn-pages.js';

test('notice rules',()=>{
  expect(notice('configWarning',{summary:'invalid'})).toBe('配置警告 invalid');
  expect(notice('model/rerouted',{fromModel:'A',toModel:'B',reason:'busy'})).toContain('A → B busy');
  expect(notice('unknown',{})).toBeUndefined();
});
test('URL policy and submission retry after disconnect',async()=>{
  const old=globalThis.document;
  globalThis.document=new JSDOM().window.document;
  try{
    for(const [url,valid] of [['https://example.com',true],['javascript:1',false],['http://example.com',false],['https://user@example.com',false],['',false]]){
      let calls=0;
      const form=requestForm({method:'mcpServer/elicitation/request',params:{mode:'url',url}},async r=>{
        expect(r.action).toBe('cancel');
        if(++calls===1)throw Error('offline');
      });
      expect(!!form.querySelector('a')).toBe(valid);
      const cancel=form.lastChild;
      cancel.click();cancel.click();await Promise.resolve();
      expect(calls).toBe(1);
      expect(form.textContent).toContain('offline');
      cancel.click();expect(calls).toBe(2);
    }
  }finally{globalThis.document=old}
});
test('generated pages preserve order and detect previous sends',async()=>{
  await fc.assert(fc.asyncProperty(fc.integer({min:0,max:250}),fc.integer({min:0,max:251}),async(n,target)=>{
    const rows=Array.from({length:n},(_,i)=>({id:n-i,items:[{type:'userMessage',clientId:n-i}]}));
    const rpc=async(method,{cursor=0,limit,includeTurns})=>{
      if(method==='thread/read'){expect(includeTurns).toBe(false);return {thread:{id:'a'}}}
      return {data:rows.slice(cursor,cursor+limit),nextCursor:cursor+limit<n?cursor+limit:null};
    };
    expect((await recentThread(rpc,'a')).thread.turns).toEqual(rows.slice(0,20).reverse());
    expect(await alreadySent(rpc,'a',target)).toBe(target>0&&target<=n);
  }),{seed:413});
  await expect(alreadySent(async()=>({data:[],nextCursor:'x'}),'a','b')).rejects.toThrow('游标');
});
test('duplicate and background requests survive refresh until resolved',()=>{
  for(const method of ['mcpServer/elicitation/request','future/request']){
    const a=new Attention();
    for(let i=0;i<2;i++)a.observe({id:3,method,params:{threadId:'a'}});
    expect(a.snapshot('b').waiting).toEqual([{threadId:'a',kind:'question'}]);
    expect(a.snapshot('a').requests.length).toBe(1);
    a.observe({method:'serverRequest/resolved',params:{requestId:3}});
    expect(a.snapshot('a').requests).toEqual([]);
  }
});

import {threadHistory,threadUpdatedAt} from '../public/thread-history.js';

test('sidebar dates use local update minutes regardless of creation or activity order',()=>{
  const fallback=1700000000;
  for(const updatedAt of [null,undefined,0,-1,'bad',Infinity,Number.MAX_VALUE]){
    expect(threadUpdatedAt({updatedAt})).toBeNull();
    expect(threadUpdatedAt({updatedAt,recencyAt:fallback}).date.getTime()).toBe(fallback*1000);
  }
  fc.assert(fc.property(fc.integer({min:946684800,max:2147483647}),updatedAt=>{
    const thread={createdAt:1,updatedAt,recencyAt:fallback};
    const {date,label}=threadUpdatedAt(thread);
    expect(date.getTime()).toBe(updatedAt*1000);
    expect(label).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
    expect(label.split(/[- :]/).map(Number)).toEqual([date.getFullYear(),date.getMonth()+1,date.getDate(),date.getHours(),date.getMinutes()]);
  }),{seed:1215});
});

test('search partials deduplicate, cancelled results never replace a newer query',async()=>{
  const calls=[];
  let finish;
  const history=threadHistory({shared:false,render(){},rpc(method,p){
    calls.push([method,p]);
    return new Promise(resolve=>{finish=resolve});
  }});
  history.change('abc');
  await Bun.sleep(350);
  const key=calls[0][1].searchKey;
  expect(calls[0][0]).toBe('thread/search/stream');
  const data=[{thread:{id:'1'},snippet:'abc'}];
  for(let i=0;i<20;i++)history.partial({requestId:key,data});
  expect(history.rows([]).length).toBe(1);
  const oldFinish=finish;
  history.change('xyz');
  expect(calls[1]).toEqual(['thread/search/stream/cancel',{requestId:key}]);
  history.partial({requestId:key,data});
  oldFinish({data});await Bun.sleep(1);
  expect(history.rows([])).toEqual([]);
  history.change('');
});

import {installMatches} from '../public/protocol-ui.js';
test('message navigation wraps at both ends',()=>{
  const old=globalThis.document;
  globalThis.document=new JSDOM().window.document;
  try{
    const seen=[];
    installMatches(document.body,['a','b','c'],hit=>seen.push(hit));
    const [prev,next]=document.querySelectorAll('button');
    prev.click();next.click();next.click();
    expect(seen).toEqual(['a','c','a','b']);
  }finally{globalThis.document=old}
});

test('threadless unknown request is redacted and only pending numeric or string IDs can be answered',()=>{
  const a=new Attention();
  for(const id of ['req-17',17]){
    a.observe({id,method:'future/request',params:{token:'hidden'}});
    expect(a.accepts(id)).toBe(true);
    const snapshot=a.snapshot(null);
    expect(snapshot.requests[0].id).toBe(id);
    expect(JSON.stringify(snapshot)).not.toContain('hidden');
    a.observe({method:'serverRequest/resolved',params:{requestId:id}});
    expect(a.accepts(id)).toBe(false);
  }
  expect(a.accepts(null)).toBe(false);
});

test('outgoing diagnostics exclude common credentials and preserve routing fields',()=>{
  const message={method:'configWarning',params:{summary:'bad config',details:'Bearer private',path:'https://example.org/?key=private',threadId:'t'}};
  const safe=safeNotification(message);
  expect(JSON.stringify(safe)).not.toContain('private');
  expect(safe.params.threadId).toBe('t');
  expect(safe.params.summary).toBe('bad config');
  expect(safeNotification({method:'other',params:{details:'token'}}).params.details).toBe('token');
});

import {StartupWarnings} from '../public/protocol-ui.js';

test('both browser transports see only startup config summaries in delivery order',()=>{
  const cache=new StartupWarnings();
  for(let i=0;i<10;i++){
    const warning={method:'configWarning',params:{summary:'warning '+i,details:'password=private',internal:'private'}};
    cache.observe(warning);
    cache.observe(warning);
  }
  const ws=[],sse=[];
  cache.connect(text=>ws.push(JSON.parse(text)));
  cache.observe({method:'configWarning',params:{summary:'late'}});
  cache.connect(text=>sse.push(JSON.parse(text)));
  expect(ws).toEqual(sse);
  expect(ws.map(m=>m.payload.params.summary)).toEqual(Array.from({length:8},(_,i)=>'warning '+(i+2)));
  expect(JSON.stringify(ws)).not.toContain('private');
  expect(ws.every(m=>m.type==='codex/notification')).toBe(true);
  expect(notice('warning',{message:'temporary warning'})).toBe('工作站提示 temporary warning');
  expect(notice('warning',{message:'api_key=private'})).not.toContain('private');
});

test('default questions warning remains in diagnostics with the native suppression hint',()=>{
  const message='Under-development features enabled: default_mode_request_user_input. Under-development features are incomplete and may behave unpredictably. To suppress this warning, set `suppress_unstable_features_warning = true` in /home/dev/.codex/config.toml.';
  const event=safeNotification({method:'warning',params:{message}});
  expect(diagnosticsOnly(event.method,event.params)).toBe(true);
  expect(diagnosticsOnly('warning',{message:message.replaceAll('Under-development','Under-\ndevelopment')})).toBe(true);
  expect(notice(event.method,event.params)).toContain('default_mode_request_user_input');
  expect(diagnosticsOnly('warning',{message:message+' Additional error.'})).toBe(false);
});
