import {rememberCommand} from '../../plugins/memory/ui/memory-plugin.js';
import {fc,check,generated,rules,fault,matrix} from './support.js';
import {serialize,matchShortcut,messages} from '../../public/session-tools.js';
const turn=text=>({id:'t',items:[{type:'userMessage',content:[{type:'text',text}]}]});
generated('conversation exports keep Unicode and ordering',fc.array(fc.string({minLength:1,unit:'grapheme'})),texts=>{
  const data=JSON.parse(serialize({id:'thread',turns:texts.map(turn)},'json'));
  check.deepEqual(data.messages.map(m=>m.text),texts);
});
rules('keyboard modifiers, repeat and IME composition',()=>{
  const flags=[false,true];
  for(const [metaKey,ctrlKey,shiftKey,altKey,isComposing,repeat] of matrix(...Array(6).fill(flags))){
    const action=matchShortcut({code:'KeyF',metaKey,ctrlKey,shiftKey,altKey,isComposing,repeat},{find:'F'});
    check.equal(action,(metaKey||ctrlKey)&&shiftKey&&!altKey&&!isComposing&&!repeat?'find':undefined);
  }
});
fault('incomplete turn payload between two valid messages',()=>{
  const turns=[turn('first'),{items:[{type:'userMessage'}]},turn('last')];
  check.deepEqual(messages({turns}).map(m=>m.text),['first','last']);
});

import {agentMessageText,renderAssistantMarkdown} from '../../public/rendering.js';
generated('streamed message fragments preserve graphemes and order',fc.array(fc.constantFrom('文本','🙂','a','é','\n',' '),{minLength:1}),parts=>{
  const content=parts.map((text,i)=>i%2?{text}:{value:text});
  check.equal(agentMessageText({content}),parts.join(''));
});
rules('legacy and current assistant message shapes agree',()=>{
  for(const text of ['sample','中文','🙃']){
    for(const content of [text,[text],[{text}],[{value:text}],[{content:text}]])
      check.equal(agentMessageText({content}),text);
  }
});
fault('missing stream fragments and a truncated code block leave subsequent rendering intact',()=>{
  check.equal(agentMessageText({content:['a',null,{},'b']}),'ab');
  check.match(renderAssistantMarkdown('```js\npartial'),/partial/);
  check.match(renderAssistantMarkdown('## ready'),/<h2>ready<\/h2>/);
});

import {VoiceSessions,voiceInput} from '../../live-service.js';
import {encodePcm,decodePcm,Captions} from '../../public/realtime.js';
generated('24kHz PCM round-trips signed extrema and generated samples',fc.array(fc.integer({min:-32768,max:32767}),{minLength:1,maxLength:2048}),samples=>{
  const audio=voiceInput(encodePcm(samples.map(n=>n/32768)));
  check.deepEqual([...decodePcm(audio)[0]].map(n=>n*32768),samples);
});
generated('completed item captions cannot be reopened by late deltas',fc.array(fc.string(),{minLength:1}),parts=>{
  const c=new Captions(),id='i',role='user';
  c.update({event:'item/started',id,role});
  parts.forEach(text=>c.update({event:'item/transcript/delta',id,text}));
  check.equal(c.rows[0].text,parts.join('').slice(0,32768));
  c.update({event:'item/completed',id,role,text:'done'});
  for(const text of parts)c.update({event:'item/transcript/delta',id,text});
  check.deepEqual(c.rows,[{role,text:'done'}]);
});
rules('audio and text require same socket, call token and thread; no HTTP fallback',async()=>{
  for(const [socket,key,thread,action] of matrix(['same','other','http'],[true,false],[true,false],['audio','text','stop'])){
    const client={readyState:1,send(){}},api=new VoiceSessions(async()=>({}));
    const base={threadId:'a',key:crypto.randomUUID(),output:'audio'};
    await api.change(client,{...base,action:'start'});
    const change=api.change(socket==='same'?client:socket==='other'?{...client}:null,{
      action,threadId:thread?'a':'b',key:key?base.key:'x',text:'test',data:'AAA='});
    if(socket==='same'&&key&&thread)await change;else await check.rejects(change,socket==='http'?/需要 WebSocket/:/通话已结束或属于其他窗口/);
  }
});
fault('disconnect while starting stops once and a restart invalidates old owners',async()=>{
  const delayed=Promise.withResolvers(),calls=[];
  const api=new VoiceSessions(async m=>{calls.push(m);if(m.endsWith('/start'))await delayed.promise});
  const client={readyState:1,send(){}},p={action:'start',key:crypto.randomUUID(),output:'audio',threadId:'a'};
  const start=api.change(client,p);
  await check.rejects(api.change({...client},p),/已有/);
  api.close(client);api.close(client);
  delayed.resolve();await start;await new Promise(r=>setTimeout(r,0));
  check.deepEqual(calls,['thread/realtime/start','thread/realtime/stop']);
  check.equal(api.sessions.size,0);
  await api.change(client,p);api.reset();
  await check.rejects(api.change(client,{...p,action:'stop'}),/通话已结束/);
});

import {storage} from './support.js';
import {presetStore,readConversation} from '../../public/command-tools.js';
generated('preset edit sequences are equivalent to a map of last writes',fc.array(fc.tuple(fc.constantFrom('a','字','__proto__','constructor'),fc.option(fc.string().map(s=>'x'+s)))),ops=>{
  const local=storage(),expected=new Map(),store=presetStore(local);
  for(const [name,text] of ops){
    if(text===null)expected.delete(name);else expected.set(name,text);
    store.update(name,text);
    const rows=presetStore(local).rows;
    check.equal(rows.length,expected.size);
    check.deepEqual(new Map(rows.map(r=>[r.name,r.text])),expected);
  }
});
rules('empty and oversized values are refused independently, null is deletion only',()=>{
  for(const [name,text] of matrix(['',' ','x','a'.repeat(80),'a'.repeat(81)],[null,'',' ','x','a'.repeat(12000),'a'.repeat(12001)])){
    const store=presetStore(storage());
    const run=()=>store.update(name,text);
    if(name.trim()&&name.length<=80&&(text===null||text.trim()&&text.length<=12000))run();
    else check.throws(run,/名称和提示词/);
    check.ok(store.rows.every(r=>r.name.trim()&&r.text.trim()));
  }
});
fault('storage quota failure leaves last durable preset and export cancellation prevents further reads',async()=>{
  const local=storage(),store=presetStore(local);store.update('one','saved');
  local.setItem=()=>{throw Error('quota')};check.throws(()=>store.update('one','lost'),/quota/);
  check.equal(store.rows[0].text,'saved');
  let calls=0;
  await check.rejects(readConversation({id:'t'},async()=>{calls++;return {data:[],nextCursor:'next'}},null,()=>false),/取消/);
  check.equal(calls,1);
});

import {traverse} from '../state-graph.js';
rules('voice graph: failed stop, other window, retry, duplicate start and reset',()=>traverse(
  false,[false,true],['start','stop','lostStop','other','restart','text'],async(trace,edge)=>{
    let state=false,fail=false;
    const owner={readyState:1,send(){}},base={threadId:'t',key:crypto.randomUUID(),output:'audio',text:'ok'};
    const api=new VoiceSessions(async m=>{if(fail&&m.endsWith('/stop'))throw Error('lost')});
    for(const action of trace){
      const from=state;
      fail=action==='lostStop';
      if(action==='restart'){api.reset();state=false}
      else{
        const op=api.change(action==='other'?{...owner}:owner,{...base,action:fail||action==='other'?'stop':action});
        if(action==='other'||fail||(action==='start'?state:!state))await check.rejects(op,state&&fail?/停止未确认/:action==='start'?/已有通话/:/通话已结束或属于其他窗口/);
        else{await op;state=action!=='stop'}
      }
      const {rows}=await api.change(owner,{action:'sessions'});
      check.deepEqual(rows.map(r=>[r.owned,r.stopping]),state?[[true,false]]:[]);
      edge({action,from,to:state});
    }
  }
));
rules('preset graph: edits, removal, stale tab and quota error',()=>traverse(
  '',['','one','two'],['one','two','delete','quota','race'],async(trace,edge)=>{
    const db=storage();let state='';
    for(const action of trace){
      const from=state,api=presetStore(db);
      if(action==='quota'){
        const save=db.setItem;db.setItem=()=>{throw Error('full')};
        check.throws(()=>api.update('k','bad'),/full/);db.setItem=save;
      }else if(action==='race'){
        state=state==='one'?'two':'one';presetStore(db).update('k',state);
        check.throws(()=>api.update('k','stale'),/其他窗口/);
      }else{state=action==='delete'?'':action;api.update('k',state||null)}
      check.deepEqual(presetStore(db).rows,state?[{name:'k',text:state}]:[]);
      edge({action,from,to:state});
    }
  }
));

rules('direct save requires the slash command and keeps empty scoped commands out of the model',()=>{
  let count=0;
  for(const [command,scope,delimiter,body] of matrix(['/remember','/REMEMBER'],['','global','project','session'],[' ','\t','\n','　'],['','内容','hello\nworld'])){
    const value=command+(scope?delimiter+scope:'')+delimiter+body;
    check.deepEqual(rememberCommand(value),{scope:scope||'global',text:body});
    count++;
  }
  check.equal(count,96);
});
generated('pasted notes, old prefixes and quoted commands are ordinary messages',fc.string({unit:'grapheme',maxLength:640}),body=>{
  for(const prefix of ['记住：','项目记住：','会话记住:','全局记住:','Example: /remember ','/remember_']){
    check.equal(rememberCommand(prefix+body),undefined);
  }
  check.deepEqual(rememberCommand('/remember project '+body),{scope:'project',text:body.trim()});
});

import {browserDictation,speechError} from '../../public/dictation.js';
function micFixture(){
  let generation=0,pressed=false;
  const timers=new Map(),attempts=[],texts=[],notices=[];
  const clock={setTimeout(f,ms){timers.set(f,ms);return f},clearTimeout(f){timers.delete(f)}};
  class Recognition{
    start(){attempts.push(this)}
    stop(){this.stopped=true}
    abort(){this.aborted=true;this.onerror({error:'aborted'});this.onend()}
    result(transcript){this.onresult({results:[[{transcript}]]})}
  }
  const voice=browserDictation({scope:()=>generation,draft:s=>texts.push(s),
    notify:s=>notices.push(s),changed:on=>pressed=on,clock});
  return {voice,timers,attempts,texts,notices,pressed:()=>pressed,click:()=>voice.toggle(Recognition,'zh-CN'),
    replace(){generation++;voice.cancel()}};
}
fault('a lost end, failed stop, stale result and timeout cannot hold the microphone or affect retry',()=>{
  const {voice,attempts,texts,notices,timers,click,replace}=micFixture();
  click();
  const [first]=attempts;
  first.onerror({error:'network'});
  check.equal(voice.active,false);
  click();
  attempts[1].stop=()=>{throw Error('device lost')};
  click();click();
  first.result('late');first.onend();
  check.ok(voice.active);
  click(); // stop with no response
  const [timeout]=timers.keys();
  timeout();click();
  attempts[2].result('lost');
  timeout();
  check.ok(voice.active);
  replace();click();
  attempts[3].result('expired');
  attempts[4].result('ok');
  attempts[4].result('duplicate');
  check.deepEqual(texts,['ok']);
  check.deepEqual(notices,[speechError('network'),speechError('Error'),speechError('timeout')]);
  check.equal(timers.size,0);
  check.ok(attempts.every(r=>r.aborted));
});
generated('dictation commits at most one nonempty transcript to the original draft',
  fc.array(fc.tuple(fc.string({unit:'grapheme'}),fc.boolean()),{minLength:1,maxLength:40}),entries=>{
    const {click,attempts,texts,replace,timers}=micFixture();
    const expected=[];
    for(const [text,switched] of entries){
      click();
      const current=attempts.at(-1);
      if(switched)replace();
      current.result(text);current.result(text);current.onend();
      if(!switched&&text.trim())expected.push(text.trim());
      check.equal(timers.size,0);
    }
    check.deepEqual(texts,expected);
  });
// A browser utterance carries no durable pending request. After termination
// only the committed draft remains. Old callbacks are checked at every edge.
rules('dictation graph: capture, stop, completion, lost end, retry and draft replacement',()=>traverse(
  'idle',['idle','listening','waiting'],['click','interim','final','error','end','timeout','switch','late'],async(trace,edge)=>{
    const {voice,click,attempts,texts,replace,pressed,timers,notices}=micFixture();
    let state='idle',started=0,commits=0,reports=0;
    for(const action of trace){
      const from=state,live=state!=='idle',mic=attempts.at(-1);
      if(action==='click'){
        if(!live)started++;
        state={idle:'listening',listening:'waiting',waiting:'idle'}[from];
        click();
      }else if(action==='switch'){
        replace();state='idle';
      }else if(action==='late'){
        const stale=attempts.at(live?-2:-1);
        stale?.result('stale');stale?.onerror({error:'network'});stale?.onend();
      }else if(action==='interim'){
        mic?.onresult({results:[Object.assign([{transcript:'interim'}],{isFinal:false})]});
      }else{
        if(live){
          if(action==='final')commits++;else reports++;
          state='idle';
        }
        if(action==='final')mic?.result('final');
        if(action==='error')mic?.onerror({error:'network'});
        if(action==='end')mic?.onend();
        if(action==='timeout')[...timers.keys()][0]?.();
      }
      check.equal(voice.active,state!=='idle');
      check.equal(pressed(),state!=='idle');
      check.deepEqual([...timers.values()],state==='idle'?[]:[state==='waiting'?8000:60000]);
      check.equal(attempts.length,started);
      if(state!=='idle')check.equal(!!attempts.at(-1).stopped,state==='waiting');
      check.equal(notices.length,reports);
      check.deepEqual(texts,Array(commits).fill('final'));
      edge({action,from,to:state});
    }
  },{pairs:true}
));

import {localDictation} from '../../public/local-dictation.js';
function localMic(){
  let owner=0;
  const timers=new Map(),mics=[],requests=[],texts=[],errors=[];
  const clock={setTimeout(fn,ms){timers.set(fn,ms);return fn},clearTimeout(fn){timers.delete(fn)}};
  const voice=localDictation({scope:()=>owner,changed(){},clock,
    draft:t=>texts.push(t),notify:t=>errors.push(t),
    open(signal,samples,lost){
      const mic={signal,samples,lost,...Promise.withResolvers()};
      mics.push(mic);return mic.promise;
    },
    send(body,lang,signal){
      const req={body,lang,signal,...Promise.withResolvers()};
      requests.push(req);return req.promise;
    }
  });
  return {voice,timers,mics,requests,texts,errors,click:()=>voice.toggle('zh-CN'),switchOwner(){owner++}};
}
generated('local capture clips to PCM16, preserves sample order and submits only once',
  fc.array(fc.integer({min:-65536,max:65536}),{minLength:1,maxLength:320}),async values=>{
    const {click,voice,mics,requests,texts}=localMic();
    click();mics[0].resolve();await Promise.resolve();
    const samples=new Float32Array(3200);
    samples.set(values.map(n=>n/32768));
    mics[0].samples(samples);click();
    check.equal(requests.length,1);
    const [req]=requests,pcm=new DataView(req.body);
    check.equal(pcm.byteLength,6400);
    values.forEach((n,i)=>check.equal(pcm.getInt16(i*2,true),Math.min(32767,Math.max(-32768,n))));
    req.resolve('文字');req.resolve('late');await Promise.resolve();
    check.deepEqual(texts,['文字']);check.equal(voice.active,false);
  });
fault('local capture rejects expired permissions, late responses and failure during recovery',async()=>{
  const {voice,click,mics,requests,texts,errors,timers,switchOwner}=localMic();
  const timeout=()=>[...timers.keys()][0]();
  click();timeout();click();mics[0].resolve();await Promise.resolve();
  check.equal(voice.stage,'opening');check.ok(mics[0].signal.aborted);
  for(const action of ['timeout','offline','replaced','success']){
    const mic=mics.at(-1);
    mic.resolve();await Promise.resolve();
    mic.samples(new Float32Array(3200).fill(.4));click();
    check.ok(mic.signal.aborted);
    const request=requests.at(-1);
    if(action==='timeout')timeout();
    if(action==='offline')request.reject(Error('private details'));
    if(action==='replaced')switchOwner();
    if(action!=='timeout')request.resolve(action);
    await Promise.resolve();
    check.equal(voice.stage,'idle');check.ok(request.signal.aborted);
    if(action!=='success')click();
    requests[0].resolve('late');mic.lost();await Promise.resolve();
  }
  check.equal(errors.length,3);check.equal(requests.length,4);
  check.deepEqual(texts,['success']);check.equal(timers.size,0);
});
// No audio is persisted. Before the minimum length, stopping discards the
// attempt. Once submitted the microphone is off and a click cancels the result.
rules('local dictation graph: permission, short recording, upload, interruption and retry',()=>traverse(
  'idle',['idle','opening','short','ready','transcribing'],
  ['click','grant','capture','lost','finish','timeout','cancel','fail'],async(trace,edge)=>{
    const {voice,click,mics,requests,texts,timers,errors}=localMic();
    let state='idle',written=0,submitted=0,notices=0;
    for(const action of trace){
      const from=state,mic=mics.at(-1),req=requests.at(-1);
      const listening=from==='short'||from==='ready';
      if(action==='click'||action==='timeout'){
        if(action==='click')click();else [...timers.keys()][0]?.();
        if(from==='ready')submitted++;
        if(from==='short'||(action==='timeout'&&['opening','transcribing'].includes(from)))notices++;
        state=from==='idle'&&action==='click'?'opening':from==='ready'?'transcribing':'idle';
      }else if(action==='grant'){
        mic?.resolve();if(from==='opening')state='short';
      }else if(action==='capture'){
        mic?.samples(new Float32Array(3200).fill(.2));if(listening)state='ready';
      }else if(action==='lost'){
        mic?.lost();if(listening||from==='opening'){state='idle';notices++}
      }else if(action==='finish'){
        req?.resolve('ok');if(from==='transcribing'){written++;state='idle'}
      }else if(action==='fail'){
        if(from==='opening')mic.reject(Error('no device'));
        else req?.reject(Error('lost reply'));
        if(from==='opening'||from==='transcribing'){state='idle';notices++}
      }else{
        voice.cancel();state='idle';
      }
      await Promise.resolve();
      check.equal(voice.stage,['short','ready'].includes(state)?'listening':state);
      check.equal(mics.filter(m=>!m.signal.aborted).length,+['opening','short','ready'].includes(state));
      check.equal(requests.filter(r=>!r.signal.aborted).length,+(state==='transcribing'));
      check.equal(requests.length,submitted);check.equal(errors.length,notices);
      check.deepEqual(texts,Array(written).fill('ok'));
      check.deepEqual([...timers.values()],state==='idle'?[]:[state==='opening'?20000:state==='transcribing'?30000:60000]);
      edge({action,from,to:state});
    }
  },{pairs:true}
));

import {normalizeKeys} from '../../public/shortcuts.js';
import {compactionUsage} from '../../public/compaction-usage.js';

const keyboardModes=[
  ['Mod',{ctrlKey:true}],['Mod+Shift',{ctrlKey:true,shiftKey:true}],
  ['Mod+Alt',{ctrlKey:true,altKey:true}],['Mod+Alt+Shift',{ctrlKey:true,altKey:true,shiftKey:true}],
  ['Alt+Shift',{altKey:true,shiftKey:true}]
];
rules('custom shortcuts use physical keys and preserve text input, clipboard and undo',()=>{
  const bindings=normalizeKeys({find:'B',new:'',permissions:'Mod+Alt+0'});
  check.equal(bindings.find,'Mod+Shift+B');
  check.equal(bindings.new,'');
  check.equal(matchShortcut({ctrlKey:true,code:'KeyK'},bindings),undefined);
  for(const value of ['Mod+A','Mod+X','Mod+C','Mod+V','Mod+Z','Mod+Y','Mod+Shift+Z',
    'Mod+K','F','Mod+Shift+F','Alt+1','Shift+1','Mod+Enter','Mod+','Mod+Ctrl+Q','中文',{},[]]){
    check.throws(()=>normalizeKeys({permissions:value}),/Invalid or duplicate/);
  }
  let count=0;
  for(const [[prefix,keys],platform,key,guard] of matrix(keyboardModes,['ctrl','meta'],['B','0'],[
    {},{repeat:true},{isComposing:true},{keyCode:229},{defaultPrevented:true},{getModifierState:name=>name==='AltGraph'}])){
    const event={...keys,code:key==='0'?'Digit0':'KeyB',key:'字',...guard};
    if(platform==='meta'&&keys.ctrlKey){event.ctrlKey=false;event.metaKey=true}
    const normalized=normalizeKeys({permissions:prefix+'+'+key});
    check.equal(matchShortcut(event,normalized),Object.keys(guard).length?undefined:'permissions');
    check.equal(matchShortcut({...event,code:'Numpad0'},normalized),undefined);
    count++;
  }
  check.equal(count,120);
});
generated('rebinding or clearing one shortcut never activates its old key or changes other bindings',
  fc.array(fc.option(fc.tuple(fc.constantFrom(...keyboardModes),fc.integer({min:0,max:9}))),{minLength:1,maxLength:40}),steps=>{
    let bindings=normalizeKeys(),previous;
    for(const step of steps){
      const next=step?step[0][0]+'+'+step[1]:'';
      const saved={...bindings,permissions:next};
      bindings=normalizeKeys(JSON.parse(JSON.stringify(saved)));
      check.deepEqual(bindings,saved);
      for(const [prefix,keys] of keyboardModes){
        const digit=step?.[1]??0;
        check.equal(matchShortcut({...keys,code:'Digit'+digit},bindings),step&&prefix===step[0][0]?'permissions':undefined);
      }
      if(previous&&previous[0][0]+'+'+previous[1]!==next)
        check.equal(matchShortcut({...previous[0][1],code:'Digit'+previous[1]},bindings),undefined);
      previous=step;
      check.equal(matchShortcut({ctrlKey:true,code:'KeyJ'},bindings),'bottom');
    }
  });

const usage=totalTokens=>({last:{totalTokens}});
const sample=(totalTokens,threadId='thread',turnId='turn')=>({threadId,turnId,tokenUsage:usage(totalTokens)});
const tokenCounts=fc.oneof(fc.maxSafeNat(),fc.constantFrom(0,Number.MAX_SAFE_INTEGER));
generated('compaction shows exact live counts only for the same thread, turn and successful item',
  fc.tuple(tokenCounts,fc.array(fc.tuple(fc.constantFrom('same','other-thread','other-turn'),tokenCounts),{maxLength:35})),
  ([before,updates])=>{
    const stats=[],row={},meter=compactionUsage((...args)=>stats.push(args));
    meter.start(row,'thread','turn',usage(before));
    for(const [source,count] of updates){
      meter.update(sample(count,source==='other-thread'?'other':'thread',source==='other-turn'?'other':'turn'));
    }
    meter.finish(row,'completed');
    const latest=updates.findLast(([source])=>source==='same');
    check.deepEqual(stats,latest?[[row,before,latest[1]]]:[]);
  });
fault('missing or malformed usage, replacement, disconnect and repeated restart cannot fabricate savings',()=>{
  const stats=[],meter=compactionUsage((...args)=>stats.push(args));
  for(const n of [null,undefined,'2',-1,Infinity,NaN,1.5,Number.MAX_SAFE_INTEGER+1]){
    for(const [before,after] of [[n,2],[2,n]]){
      meter.start('bad','thread','turn',usage(before));meter.update(sample(after));meter.finish('bad','completed');
    }
  }
  meter.start('old','thread','turn',usage(20));meter.update(sample(10));
  meter.start('new','thread','retry',usage(10));meter.finish('old','completed');
  meter.update(sample(2));meter.finish('new','completed');
  meter.start('lost','thread','turn',usage(2));meter.reset();meter.reset();
  meter.update(sample(1));meter.finish('lost','completed');
  check.deepEqual(stats,[]);
  meter.start('retry','thread','turn',usage(2));meter.update(sample(0));meter.finish('retry','completed');
  check.deepEqual(stats,[['retry',2,0]]);
});
// No baseline can be recovered after start. A terminal event closes the
// sample window even when no statistics were displayed. A new row can retry.
rules('compaction graph: duplicates, stale events, missing counts, failure, reconnect and retry',()=>traverse(
  'idle',['idle','noBaseline','waiting','ready'],
  ['start','missing','sample','foreign','otherTurn','otherRow','failed','interrupted','completed','reset'],async(trace,edge)=>{
    const stats=[],meter=compactionUsage((...args)=>stats.push(args));
    let state='idle',row=0;
    for(const action of trace){
      const from=state,offset=stats.length;
      if(action==='start'||action==='missing'){
        if(from==='idle'){row++;state=action==='start'?'waiting':'noBaseline'}
        meter.start(row,'thread','turn',action==='start'?usage(100):null);
      }else if(action==='sample'){
        meter.update(sample(0));
        if(from==='waiting')state='ready';
      }else if(action==='foreign')meter.update(sample(5,'different'));
      else if(action==='otherTurn')meter.update(sample(6,'thread','other'));
      else if(action==='otherRow')meter.finish(row-1,'completed');
      else if(action==='reset'){meter.reset();state='idle'}
      else{meter.finish(row,action);state='idle'}
      check.deepEqual(stats.slice(offset),from==='ready'&&action==='completed'?[[row,100,0]]:[]);
      edge({action,from,to:state});
    }
  },{pairs:true}
));
