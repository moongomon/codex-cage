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
