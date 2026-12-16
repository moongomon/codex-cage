import {fc,check,generated,rules,fault,matrix} from './support.js';
import {rpcErrorPayload,createBridgeError,bridgeErrorCode} from '../../public/bridge-errors.js';
generated('RPC identifiers and explicit error codes survive JSON',fc.tuple(fc.integer(),fc.string({minLength:1})),([id,text])=>{
  const p=JSON.parse(JSON.stringify(rpcErrorPayload(id,createBridgeError(text,'offline'))));
  check.equal(p.id,id);check.equal(p.code,'offline');check.equal(p.type,'rpc/error');
});
rules('error precedence across native and decoded errors',()=>{
  for(const [msg,code] of matrix(['thread not found','no active turn'],['override','codex_error'])){
    const expected=code==='override'?code:msg.replaceAll(' ','_');
    for(const error of [Error(msg),{message:msg}])check.equal(bridgeErrorCode(Object.assign(error,{code})),expected);
  }
});
fault('dropped or partial error payload has a stable fallback',()=>{
  for(const raw of [null,{},undefined,{message:''}])
    check.deepEqual(rpcErrorPayload(7,raw),{type:'rpc/error',id:7,error:'Codex request failed',code:'codex_error'});
});

import {notice,rememberWarning,diagnosticText} from '../../public/protocol-ui.js';
generated('diagnostic content is bounded and secret lines are removed',fc.string(),s=>{
  check.ok(diagnosticText(s.repeat(400)).length<=400);
  check.equal(diagnosticText('Authorization: Bearer '+s),'已隐藏可能含凭据的内容');
});
rules('diagnostics deduplicate across warning classes',()=>{
  for(const type of ['configWarning','model/rerouted']){
    const rows=[],line=notice(type,{summary:'hello',toModel:'test'});
    for(const value of [line,line,'other',line])rememberWarning(rows,value);
    check.deepEqual(rows,[line,'other']);
  }
});
fault('malformed warning details do not prevent following notices',()=>{
  check.equal(notice('configWarning',{details:{token:'secret'}}),'配置警告');
  check.equal(notice('configWarning',{summary:'next'}),'配置警告 next');
});

import {temporary} from './support.js';
import {writeFileSync} from 'node:fs';
import {Migration} from '../../migration.js';
import {localSummary,issueText} from '../../public/local-report.js';
generated('diagnostics never serialize arbitrary warning details or model names',fc.string(),text=>{
  const summary=localSummary({config:{desktopUrl:text},models:[text],active:text},['配置警告 '+text]);
  delete summary.generatedAt;
  check.deepEqual(summary,{format:1,connected:false,protocol:'unknown',models:1,desktop:!!text,warnings:{config:1,model:0}});
  check.equal(issueText('password='+text.replace(/[\r\n]/g,' ')),'[已隐藏敏感行]');
});
rules('migration filtering combines scope, source type and confirmation',()=>temporary(async home=>{
  writeFileSync(home+'/CLAUDE.md','text');
  for(const [itemType,confirmed,scope] of matrix(['AGENTS_MD','MEMORY','HOOKS','PLUGINS','MCP_SERVER_CONFIG','CONFIG','unknown'],[true,false],[home,'/'])){
    let writes=0;
    const api=new Migration(async m=>{
      if(m.endsWith('/detect'))return {items:[{itemType,cwd:scope}]};
      writes++;return {importId:'one'};
    },{home,codexHome:home,roots:[home]});
    const client={readyState:1},view=await api.change(client,{action:'preview',cwd:home});
    const allowed=itemType==='AGENTS_MD'&&scope===home;
    check.equal(view.rows.length,Number(allowed));
    const op=api.change(client,{action:'import',keys:view.rows.map(r=>r.key),confirmed});
    if(allowed&&confirmed)await op;else await check.rejects(op,/重新预览/);
    check.equal(writes,Number(confirmed&&allowed));
  }
}));
fault('source replacement, forged selections, reset and lost write receipts never replay an import',()=>temporary(async home=>{
  const path=home+'/CLAUDE.md';
  writeFileSync(path,'original');
  let writes=0;
  const api=new Migration(async m=>{
    if(m.endsWith('/detect'))return {items:[{itemType:'AGENTS_MD',cwd:home}]};
    writes++;throw Error('lost');
  },{home,codexHome:home,roots:[home]});
  const client={readyState:1};
  const preview=async()=>(await api.change(client,{action:'preview',cwd:home})).rows[0].key;
  const run=(...keys)=>api.change(client,{action:'import',confirmed:true,keys});
  const first=await preview();
  await check.rejects(run(first,first),/重新预览/);await check.rejects(run('fake'),/重新预览/);
  writeFileSync(path,'changed file');await check.rejects(run(first),/未确认导入结果/);
  const next=await preview();api.reset();await check.rejects(run(next),/重新预览/);
  const final=await preview();await check.rejects(run(final),/未确认导入结果/);await check.rejects(run(final),/重新预览/);
  check.equal(writes,1);
}));

import {checkThreadConfig,localOnlyFlags} from '../../runtime-policy.js';
generated('private configuration namespaces remain reserved for every suffix',fc.string(),key=>{
  check.throws(()=>checkThreadConfig({['analytics.'+key]:true}),/不能覆盖/);
  check.throws(()=>checkThreadConfig({['memories.'+key]:true}),/不能覆盖/);
});
rules('runtime overrides are disabled at launch and rejected on browser thread creation',()=>{
  for(const flag of ['features.memories','features.external_agent_memory_import','analytics.enabled','feedback.enabled']){
    const [group,key]=flag.split('.');
    check.ok(localOnlyFlags.includes(flag+'=false'));
    for(const value of [false,true,null,'1']){
      check.throws(()=>checkThreadConfig({[flag]:value}),/不能覆盖/);
      check.throws(()=>checkThreadConfig({[group]:{[key]:value}}),/不能覆盖/);
    }
  }
  checkThreadConfig({features:{hooks:false},model_verbosity:'high'});
});
fault('malformed override values do not corrupt policy for a later thread',()=>{
  for(const data of ['true',[],23,true])check.throws(()=>checkThreadConfig(data),/无效的会话配置/);
  checkThreadConfig(null);checkThreadConfig({model_context_window:1000});
  check.throws(()=>checkThreadConfig({otel:{}}),/不能覆盖/);
});

import {StartupWarnings,safeNotification} from '../../public/protocol-ui.js';
generated('startup diagnostic replay is bounded and never retains extra fields',fc.array(fc.string(),{maxLength:64}),values=>{
  const cache=new StartupWarnings(),actual=[];
  for(const summary of values)cache.observe({method:'configWarning',params:{summary,extra:'hidden'}});
  cache.connect(s=>actual.push(JSON.parse(s).payload.params));
  const expected=[...new Set(values.map(diagnosticText).filter(Boolean))].slice(-8);
  check.deepEqual(actual,expected.map(summary=>({summary})));
});
rules('only non-thread configuration warnings before a connection can be replayed',()=>{
  for(const [method,threadId,turnId,connected] of matrix(['configWarning','model/rerouted','warning','unknown'],[null,'a'],[null,'b'],[true,false])){
    const cache=new StartupWarnings(),rows=[];
    if(connected)cache.connect(()=>{});
    cache.observe({method,params:{summary:'test',threadId,turnId}});
    cache.connect(s=>rows.push(s));
    check.equal(rows.length,Number(method==='configWarning'&&!threadId&&!turnId&&!connected));
  }
});
fault('disconnected client does not corrupt replay, restart removes stale configuration',()=>{
  const cache=new StartupWarnings(),rows=[];
  cache.observe({method:'configWarning',params:{summary:'old'}});
  check.throws(()=>cache.connect(()=>{throw Error('connection lost')}),/connection lost/);
  cache.connect(s=>rows.push(s));
  check.equal(rows.length,1);
  cache.clear();
  cache.observe({method:'configWarning',params:{summary:'new'}});
  cache.connect(s=>rows.push(s));
  check.equal(JSON.parse(rows[1]).payload.params.summary,'new');
  check.deepEqual(safeNotification({method:'warning',params:{message:{text:'private'}}}).params,{});
});

import {traverse} from '../state-graph.js';
import {Attention} from '../../attention.js';
import {TemporaryThreads} from '../../temporary-threads.js';

rules('startup warning graph: early duplicates, transport failure, reconnect and CLI restart',()=>traverse(
  0,[0,1,2,3],['warn','private','ws','sse','disconnect','restart'],(trace,edge)=>{
    const cache=new StartupWarnings();
    let state=0;
    for(const action of trace){
      const from=state;
      if(action==='restart'){cache.clear();state=0}
      else if(['warn','private'].includes(action)){
        cache.observe({method:'configWarning',params:{summary:'notice',threadId:action==='private'?'other':null}});
        if(action==='warn'&&state===0)state=1;
      }else{
        const sent=[];
        const connect=()=>cache.connect(line=>{
          sent.push(JSON.parse(line).payload.params.summary);
          if(action==='disconnect')throw Error('lost');
        });
        if(action==='disconnect'&&(state&1))check.throws(connect,/lost/);else connect();
        check.deepEqual(sent,state&1?['notice']:[]);
        state|=2;
      }
      edge({from,action,to:state});
    }
    const seen=[];cache.connect(line=>seen.push(line));
    check.equal(seen.length,state&1);
  }
));

rules('MCP and unknown requests graph: parallel ids, lost replies, foreign turns and resolution',()=>traverse(
  0,[0,1,2,3],['ask','future','lost','resolve','other','complete','restart'],(trace,edge)=>{
    const api=new Attention();
    let state=0;
    for(const action of trace){
      const from=state;
      if(action==='ask'||action==='future'){
        const ask=action==='ask';
        api.observe({method:ask?'mcpServer/elicitation/request':'future/request',id:ask?1:'1',params:{threadId:'a',turnId:'t'}});
        state|=ask?1:2;
      }else if(action==='resolve'){
        api.observe({method:'serverRequest/resolved',params:{requestId:1}});state&=2;
      }else if(action==='restart'){api.pending.clear();state=0}
      else if(action==='lost')check.equal(api.snapshot('b').requests.length,0);
      else{
        api.observe({method:'turn/completed',params:{threadId:'a',turn:{id:action==='other'?'old':'t'}}});
        if(action==='complete')state=0;
      }
      check.equal(api.accepts(1),!!(state&1));check.equal(api.accepts('1'),!!(state&2));
      edge({action,from,to:state});
    }
  }
));

rules('temporary chat graph: busy, uncertain receipt, completion, stop and retirement',()=>traverse(
  'idle',['idle','busy','unknown','closed'],['send','timeout','finish','stop','close','late'],async(trace,edge)=>{
    let timeout=false,starts=0;
    const api=new TemporaryThreads(async method=>{
      if(method==='thread/start')return {thread:{id:'a',ephemeral:true}};
      if(method==='turn/start'){starts++;if(timeout)throw Error('timed out');return {turn:{id:['old','recent','t'][starts-1]}}}
    });
    const {key}=await api.change({action:'open'});
    for(const id of ['old','recent']){
      await api.change({key,action:'send',text:'warmup'});
      api.observe({method:'turn/completed',params:{threadId:'a',turn:{id}}});
    }
    let state='idle';
    for(const action of trace){
      const from=state,before=starts;
      if(action==='finish'||action==='late'){
        check.ok(api.observe({method:'turn/completed',params:{threadId:'a',turn:{id:action==='late'?'old':'t'}}}));
        if(action==='finish'&&state!=='closed')state='idle';
      }else{
        timeout=action==='timeout';
        const send=timeout||action==='send';
        const op=api.change({key,action:send?'send':action,text:'hello'});
        if(state==='closed'||send&&state!=='idle')await check.rejects(op,state==='closed'?/临时会话不存在/:/等待回答结束/);
        else if(timeout){await check.rejects(op,/timed out/);state='unknown'}
        else{await op;if(send)state='busy';if(action==='close')state='closed'}
      }
      check.equal(starts-before,Number(from==='idle'&&['send','timeout'].includes(action)));
      if(state!=='closed')check.equal((await api.change({key,action:'read'})).busy,state!=='idle');
      else check.equal(api.has('a'),false);
      edge({from,action,to:state});
    }
  }
));
fault('restart during ephemeral open and old send receipt after next turn',async()=>{
  const open=Promise.withResolvers(),send=Promise.withResolvers();
  let calls=0;
  const api=new TemporaryThreads(async method=>{
    if(method==='thread/start')return open.promise;
    if(method==='turn/start')return ++calls===1?send.promise:{turn:{id:'next'}};
  });
  const stale=api.change({action:'open'});
  api.reset();open.resolve({thread:{id:'a',ephemeral:true}});
  await check.rejects(stale,/无法建立临时会话/);check.equal(api.sessions.size,0);
  const {key}=await api.change({action:'open'});
  const start=()=>api.change({key,action:'send',text:'x'});
  const finish=id=>api.observe({method:'turn/completed',params:{threadId:'a',turn:{id}}});
  const first=start();finish('first');await start();
  send.resolve({turn:{id:'first'}});await first;
  finish('first');check.equal((await api.change({key,action:'read'})).busy,true);
  finish('next');check.equal((await api.change({key,action:'read'})).busy,false);
});

rules('migration graph: invalidate preview, uncertain import and delayed completion',()=>temporary(home=>{
  writeFileSync(home+'/CLAUDE.md','fixture');
  return traverse(0,[0,1,2,3],['preview','submit','lost','done','other','reset'],async(trace,edge)=>{
    let state=0,key,writes=0,action;
    const client={readyState:1,send(){}};
    const api=new Migration(async m=>{
      if(m.endsWith('/detect'))return {items:[{itemType:'AGENTS_MD',cwd:home}]};
      writes++;if(action==='lost')throw Error('lost');
      return {importId:'active'};
    },{home,codexHome:home,roots:[home]});
    for(action of trace){
      const from=state,before=writes;
      if(action==='preview'){
        key=(await api.change(client,{action,cwd:home})).rows[0].key;state|=1;
      }else if(action==='reset'){api.reset();state=0}
      else if(['done','other'].includes(action)){
        api.observe({method:'externalAgentConfig/import/completed',params:{importId:action==='done'?'active':'other',itemTypeResults:[]}});
        if(action==='done')state&=1;
      }else{
        const op=api.change(client,{action:'import',keys:[key],confirmed:true});
        if(state===1&&action==='submit'){await op;state=2}
        else{await check.rejects(op,state===1?/未确认导入结果/:state===3?/正在导入/:/重新预览/);if(state===1)state=0}
      }
      check.equal(writes-before,Number(from===1&&['submit','lost'].includes(action)));
      check.equal(!!api.active,!!(state&2));check.equal(api.previews.has(client),!!(state&1));
      edge({action,from,to:state});
    }
  });
}));
fault('late unsubscribe after restart cannot retire a replacement ephemeral thread',async()=>{
  const gate=Promise.withResolvers();
  const api=new TemporaryThreads(async m=>m==='thread/start'?{thread:{id:'same',ephemeral:true}}:gate.promise);
  const first=await api.change({action:'open'});
  const close=api.change({...first,action:'close'});
  api.reset();
  await api.change({action:'open'});
  gate.resolve();await close;
  check.equal(api.has('same'),true);check.equal(api.retired.has('same'),false);
});

import {diagnosticsOnly} from '../../public/protocol-ui.js';
const questionFeature='default_mode_request_user_input';
const featureNotice=names=>'Under-development features enabled: '+names+'. Under-development features are incomplete and may behave unpredictably.';
rules('only the built-in question experiment alone is silent',()=>{
  for(const [method,features] of matrix(['warning','configWarning','model/rerouted'],
    [questionFeature,'other',questionFeature+', other','other, '+questionFeature,''])){
    check.equal(diagnosticsOnly(method,{message:featureNotice(features)}),method==='warning'&&features===questionFeature);
  }
});
generated('unrelated feature names and extra warnings stay visible',fc.string(),text=>{
  check.equal(diagnosticsOnly('warning',{message:featureNotice(questionFeature+', '+text)}),false);
  check.equal(diagnosticsOnly('warning',{message:featureNotice(questionFeature)+' Error: '+text}),false);
});
fault('replayed question notices cannot replace or hide a subsequent operational warning',()=>{
  const rows=[],toasts=[];
  for(const message of [null,{},featureNotice(questionFeature),featureNotice(questionFeature),'connection lost']){
    const p={message},line=notice('warning',p);
    if(line&&rememberWarning(rows,line)&&!diagnosticsOnly('warning',p))toasts.push(line);
  }
  check.equal(rows.length,2);
  check.deepEqual(toasts,['工作站提示 connection lost']);
});

import {ThreadTitles,generateTitle,titleSource,parseTitle} from '../../thread-titles.js';
generated('title input and output remain bounded at Unicode boundaries',fc.integer({min:1,max:1999}),n=>{
  const text='a'.repeat(n)+'😀'.repeat(1001);
  const source=titleSource([{type:'text',text}]);
  check.ok(source.isWellFormed()&&source.length<=2000);
  const title=parseTitle(JSON.stringify({title:text}));
  check.ok(title.isWellFormed()&&Array.from(title).length<=36);
});
rules('first accepted input, thread type and title completion outcome',async()=>{
  for(const [kind,mode,content] of matrix(['normal','named','ephemeral','resume'],
    ['ok','manual','reset','concurrent','readerror','acklost','reject','interrupt','malformed'],
    ['text','blank','attachment'])){
    const input=content==='text'?[{type:'text',text:'中文😀\nAttached file: "/private"'}]:
      content==='blank'?[{type:'text',text:'  '}]:[{type:'localImage',path:'/tmp/private'}];
    const thread={id:'A',ephemeral:kind==='ephemeral',name:kind==='named'?'旧名':null};
    const inputs=[],writes=[];
    const request=async(method,p)=>{
      if(method==='thread/start')return {thread:{id:'T',ephemeral:true}};
      if(method==='turn/start'){
        inputs.push(p.input[0].text);
        if(mode==='reject')throw Error('rejected');
        temp.observe({method:'turn/completed',params:{threadId:'T',turn:{id:'U',
          status:mode==='interrupt'?'interrupted':'completed',
          items:[{type:'agentMessage',text:mode==='malformed'?'?':JSON.stringify({title:'对话标题'})}]}}});
        return {turn:{id:'U'}};
      }
      if(method==='thread/read'){
        if(mode==='readerror')throw Error('failed');
        if(mode==='manual')titles.cancel('A');
        if(mode==='reset')titles.reset();
        if(mode==='concurrent')thread.name='外部';
        return {thread};
      }
      if(method==='thread/name/set'){
        writes.push(p);
        if(mode==='acklost')throw Error('lost');
      }
    };
    const temp=new TemporaryThreads(request);
    const titles=new ThreadTitles(request,(...args)=>generateTitle(temp,...args));
    if(kind!=='resume')titles.created(thread);
    const accept=()=>titles.accepted({threadId:'A',input},{turn:{id:'1'}});
    await titles.accepted({threadId:'A',input},{});
    await Promise.all([accept(),accept()]);
    await accept();
    const eligible=kind==='normal'&&content==='text';
    check.deepEqual(inputs,eligible?['中文😀']:[]);
    check.deepEqual(writes,eligible&&['ok','acklost'].includes(mode)?[{threadId:'A',name:'对话标题'}]:[]);
    check.equal(temp.sessions.size,0);
    check.equal(titles.jobs.size,0);
  }
});
fault('reused thread ID after restart ignores late title generation',async()=>{
  const gate=Promise.withResolvers(),writes=[];
  const titles=new ThreadTitles(async(method,p)=>{
    if(method==='thread/read')return {thread:{id:p.threadId}};
    writes.push(p.name);
  },async source=>{await gate.promise;return source});
  const submit=text=>{
    titles.created({id:'one'});
    return titles.accepted({threadId:'one',input:[{type:'text',text}]},{turn:{id:'ok'}});
  };
  const stale=submit('old');
  titles.reset();
  const fresh=submit('new');
  gate.resolve();
  await Promise.all([stale,fresh]);
  check.deepEqual(writes,['new']);
});
