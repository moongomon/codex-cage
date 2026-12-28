import {test} from 'bun:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,rmSync,writeFileSync,readFileSync,statSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {traverse} from './state-graph.js';
import {Redaction} from '../redaction.js';
import {WorkstationPlugins} from '../cage-plugins.js';
import {redactBundle} from '../plugins/redact/host.js';

const term='SyntheticHarbor888',threadId='thread-one';
const input=(...parts)=>({method:'turn/start',params:{threadId,input:parts.map(text=>({type:'text',text}))}});
const message=(text=term)=>({model:'sample',prompt_cache_key:threadId,input:[{type:'message',role:'user',content:[{type:'input_text',text}]}]});
async function fixture(run,route='api'){
  const home=mkdtempSync(join(tmpdir(),'private-test-'));
  writeFileSync(join(home,'auth.json'),JSON.stringify({OPENAI_API_KEY:'synthetic'}));
  const calls=[];
  const start=route=>new Redaction({codexHome:home,settingsHome:'',route,forward:async(url,opts)=>{
    calls.push({url,body:opts.body});
    if(opts.body.includes('disconnect'))throw Error('network');
    return new Response('data: masked\n\n',{headers:{'content-type':'text/event-stream'}});
  }});
  const host=start(route);
  host.opened({id:threadId,ephemeral:false});
  const send=(body=message(),overrides={},path='/responses')=>fetch(host.gate.base+path,{method:'POST',
    headers:{'content-type':'application/json',authorization:'Bearer synthetic','thread-id':threadId,...overrides},
    body:JSON.stringify(body)});
  try{await run({host,calls,home,send,start})}
  finally{host.close();rmSync(home,{recursive:true,force:true})}
}

test('private terms, RE2 captures and prefixes stay out of catalog, receipts and outgoing fields',()=>fixture(async({host,send,calls})=>{
  const plugins=new WorkstationPlugins({redaction:host},[redactBundle]);
  const rpc=(action,p={})=>plugins.rpc({apiVersion:1,id:'cage.redact',action,...p});
  const {snapshot:{entry}}=await rpc('get');
  const params={expectedGeneration:entry.generation,expectedRevision:entry.revision,requestId:'save-rules',
    config:{addWords:[term],addRules:[{kind:'DEMO',prefix:'dmo-'},{kind:'CODE',regex:'sample=(Z[0-9]+)'}]}};
  const receipt=await rpc('configure',params);
  for(const obj of [receipt,await plugins.rpc({apiVersion:1,action:'catalog'}),await rpc('get')])assert(!JSON.stringify(obj).includes(term));
  await assert.rejects(rpc('configure',params));
  assert.equal(statSync(host.file).mode&0o777,0o600);
  const src=input(term+' dmo-123456789 sample=Z98765432');
  src.params.additionalContext={memory:{kind:'untrusted',value:JSON.stringify([{text:term}])}};
  const before=JSON.stringify(src);
  const {bytes,row}=await host.prepare(src);
  assert.equal(before,JSON.stringify(src));
  for(const raw of [term,'123456789','Z98765432'])assert(!bytes.includes(raw));
  assert.equal(row.count,4);
  assert.equal(row.distinct,3);
  const [token]=bytes.match(/\{\{TERM_\w+\}\}/);
  assert.equal((await send()).status,200);
  assert(calls[0].body.includes(token));
  assert(!JSON.stringify(host.history).includes(term));
  const other=await host.check('another',term,'outbound');
  assert(!other.bytes.includes(token));
  const n=host.history.length;
  host.opened({id:'private',ephemeral:true});
  await host.check('private',term,'inbound');
  assert.equal(host.history.length,n);
  plugins.close();
}));

test('graph: a protection requirement survives damage, repair, repeated restart and a missing plugin',async()=>{
  await traverse('ready',['ready','missing','broken','repaired'],['damage','reload','repair','send'],async(trace,step)=>{
    await fixture(async({host,start})=>{
      const original=readFileSync(host.file);
      let state='ready',gate=host;
      try{
        for(const action of trace){
          const from=state;
          if(action==='damage'){
            writeFileSync(gate.file,'{');
            state=['ready','missing'].includes(state)?'missing':'broken';
          }else if(action==='repair'){
            writeFileSync(gate.file,original);
            state=['ready','missing'].includes(state)?'ready':'repaired';
          }else if(action==='reload'){
            const valid=['ready','repaired'].includes(state);
            gate.close();gate=start('');
            state=valid?'ready':'broken';
          }else{
            const result=gate.prepare(input('password=syntheticPassword123'));
            if(state==='ready')assert(!(await result).bytes.includes('syntheticPassword123'));
            else await assert.rejects(result);
          }
          assert.equal(gate.route,'api');
          assert.equal(gate.valid(),state==='ready');
          step({action,from,to:state});
        }
      }finally{gate.close()}
    });
  },{pairs:true});
},30000);

test('fault: stale policy, detector failure, unknown delivery and retry do not replay plaintext',()=>fixture(async({host,send,calls})=>{
  const old=await host.prepare(input('demo'));
  await host.save({addWords:[term]},host.revision);
  assert.throws(()=>host.dispatched(old));
  await assert.rejects(host.save({removeWords:[0]},host.revision));
  await assert.rejects(host.save({addRules:[{kind:'BROKEN',regex:'('}]},host.revision));
  const path=host.detectors.binary;
  host.detectors.close();host.detectors.binary='/nonexistent/invalid-fixture';
  assert.equal((await send()).status,403);
  assert.equal(calls.length,0);
  host.detectors.binary=path;
  assert.equal((await send(message('disconnect '+term))).status,403);
  assert.equal(calls.length,1);
  assert.equal((await send()).status,200);
  assert.equal(calls.length,2);
  for(const call of calls)assert(!call.body.includes(term));
}));

test('property: every split, escaped business JSON, overlap and duplicate keys mask or stop',()=>fixture(async({host})=>{
  await host.save({addWords:[term,'ABCDE','CDEFGY']},host.revision);
  for(let cut=1;cut<term.length;cut++)await assert.rejects(host.prepare(input(term.slice(0,cut),term.slice(cut))));
  const secret='SyntheticSecret88';
  const bad=[input('DB_PASSWORD=',secret),input('XABCDEFGYZ'),input('{"password":"'+secret+'","password":"ok"}'),
    input('Authorization: Bearer '+secret+' {{TERM_abcdefgh}}')];
  const quoted=await host.prepare(input('password="multi word '+secret+'"'));
  assert(quoted.bytes.includes('{{SECRET_')&&!quoted.bytes.includes(secret));
  for(const item of bad)await assert.rejects(host.prepare(item));
  for(const name of ['password','service_token','api_key','密码','accessKey']){
    for(let depth=0;depth<4;depth++){
      let raw=JSON.stringify({[name]:secret});
      for(let i=0;i<depth;i++)raw=JSON.stringify(raw);
      const result=await host.prepare(input(raw));
      assert(!result.bytes.includes(secret));
    }
  }
}));

test('both checks deny unsupported input, destination and state changes',()=>fixture(async({host,calls,send})=>{
  for(const method of ['thread/start','thread/fork','thread/resume']){
    for(const patch of [{modelProvider:'elsewhere'},{config:{openai_base_url:'https://example.invalid'}},{config:{model_provider:'unverified'}}])
      await assert.rejects(host.prepare({method,params:{threadId,...patch}}));
  }
  for(const method of ['unknown/action','thread/realtime/start','config/value/write'])
    await assert.rejects(host.prepare({method,params:{}}));
  const upload=input('ok');upload.params.input.push({type:'image',url:'file:///mock'});
  await assert.rejects(host.prepare(upload));
  for(const headers of [{'content-encoding':'zstd'},{'chatgpt-account-id':'other'},{'session-id':'other'},{authorization:''}])
    assert.equal((await send(undefined,headers)).status,403);
  for(const body of [{...message(),future:true},{...message(),input:[{type:'image'}]},message('-----BEGIN PRIVATE KEY-----\nfixture\n-----END PRIVATE KEY-----')])
    assert.equal((await send(body)).status,403);
  assert.equal((await send(undefined,{},'/other')).status,403);
  assert.equal(calls.length,0);
}));

test('preview processes samples without retaining data or creating a provider',()=>fixture(async({host})=>{
  assert.equal((await host.preview({whole:true,addWords:['987654']},'12.987654')).text,'12.987654');
  const text='mailbox@github.com';
  const result=await host.preview({},text);
  assert.equal(result.count,1);assert(!result.text.includes(text));
  assert.equal(host.detectors.workers.size,0);
  assert(!host.history.length&&!host.gate);
  assert.equal((await host.preview({},'')).count,0);
  const block=await host.preview({addWords:[term],block:['TERM']},term);
  assert(block.blocked&&block.text===null);
},''));

test('rules: small and overlapping captures, words and segment boundaries never leave a suffix',()=>fixture(async({host})=>{
  for(const first of ['words','rules'])for(const second of ['words','rules']){
    const patch={addWords:[],addRules:[]};
    for(const [kind,text] of [[first,'SUNR'],[second,'NRISE']]){
      if(kind==='words')patch.addWords.push(text);
      else patch.addRules.push({kind:'DEMO',regex:text});
    }
    assert.equal((await host.preview(patch,'SUNRISE')).text,null);
  }
  assert.equal((await host.preview({},'password=SUN')).text,null);
  assert.equal((await host.preview({addRules:[{kind:'DEMO',regex:'AB[CE]DAB'}]},'ABCDABCDAB')).text,null);
  await host.save({addWords:['SUN'],addRules:[{kind:'DEMO',regex:'SUNRISE'}],block:[...host.policy.block,'DEMO']},host.revision);
  await assert.rejects(host.prepare(input('SUN','RISE')));
}));

test('fault: a stale token, late save, missing directory or rolled back policy cannot authorize delivery',()=>fixture(async({home,host,send,calls,start})=>{
  const prior=readFileSync(host.file);
  await host.save({addWords:[term]},host.revision);
  const fresh=readFileSync(host.file);
  const save=host.save({addWords:['LateEdit']},host.revision);
  writeFileSync(join(home,'auth.json'),JSON.stringify({OPENAI_API_KEY:'synthetic-second'}));
  host.accountChanged();
  await assert.rejects(save);
  assert.equal((await send()).status,403);
  assert.equal(calls.length,0);
  assert.equal((await send(message(),{authorization:'Bearer synthetic-second'})).status,200);
  assert(!calls[0].body.includes(term));
  assert.equal(host.policy.words.length,1);
  writeFileSync(host.file,prior);
  const invalid=async route=>{
    const next=start(route);
    try{assert(next.route);await assert.rejects(next.prepare(input(term)))}
    finally{next.close()}
  };
  await invalid('');
  writeFileSync(host.file,fresh);
  const restored=start('');
  try{assert(!(await restored.prepare(input(term))).bytes.includes(term))}
  finally{restored.close()}
  rmSync(host.dir,{recursive:true});
  for(const route of ['','api'])await invalid(route);
  assert.equal(calls.length,1);
}),15000);

test('only a recorded custom term can be viewed locally while its thread is live',()=>fixture(async({host})=>{
  await host.save({addWords:[term]},host.revision);
  const checked=await host.prepare(input(term+' password=mockSecret7654321'));
  host.accepted(checked,'turn');
  const {row,id}=checked;
  assert.deepEqual(row.sources,{input:2});
  assert.equal(row.terms.length,1);
  const key={thread:threadId,turn:'turn',id,token:row.terms[0]};
  assert(!JSON.stringify(host.history).includes('mockSecret'));
  assert.equal(await host.term(key),term);
  for(const patch of [{turn:'another'},{thread:'another'},{id:id+1},{token:'{{SECRET_abcdefgh}}'}])
    await assert.rejects(host.term({...key,...patch}));
  host.forget(threadId);
  await assert.rejects(host.term(key));
  assert.equal(host.records(key).rows.length,1);
  assert(!host.records(key).rows[0].terms);
}));

test('failed model and OCR provisioning cannot replace a saved rule or allow images through',()=>fixture(async({host,calls,send})=>{
  host.detectors.models=join(host.dir,'absent');
  const revision=host.revision;
  for(const change of [{model:true},{ocr:true},{model:true,ocr:true}]){
    await assert.rejects(host.save(change,revision));
    assert.equal(host.revision,revision);
  }
  const body=message();
  body.input[0].content=[{type:'input_image',image_url:'data:image/png;base64,AAAA'}];
  assert.equal((await send(body)).status,403);
  assert.equal(calls.length,0);
}));

test('both stages validate the same structured credential without accepting foreign tokens',()=>fixture(async({host,send,calls})=>{
  const secret='VioletSample42';
  const {bytes}=await host.prepare(input(JSON.stringify({password:secret})));
  const masked=JSON.parse(bytes).params.input[0].text;
  assert(!masked.includes(secret));
  assert.equal((await send(message(masked))).status,200);
  assert.equal(JSON.parse(calls[0].body).input[0].content[0].text,masked);
  await assert.rejects(host.check('different-thread',masked,'outbound'));
  host.forget(threadId);
  assert.equal((await send(message(masked))).status,403);
  assert.equal(calls.length,1);
}));

test('turn records persist, isolate logins and never persist the live token or the supplied secret',()=>fixture(async({host,home,start,send})=>{
  await host.save({addWords:[term]},host.revision);
  const first=await host.prepare(input(term));
  host.accepted(first,'first');
  const token=first.row.terms[0];
  const filter={thread:threadId,turn:'first'};
  host.active.set(threadId,'second');
  assert.equal((await send(message('ordinary'),{'x-codex-turn-metadata':JSON.stringify({thread_id:threadId,turn_id:'first'})})).status,200);
  assert.deepEqual(host.records(filter).rows.map(r=>r.count),[0,1]);
  const login=key=>{
    writeFileSync(join(home,'auth.json'),JSON.stringify({OPENAI_API_KEY:key}));
    host.accountChanged();
    host.opened({id:threadId,ephemeral:false});
  };
  login('different');
  assert.deepEqual(host.history,[]);
  const other=await host.prepare(input('other'));
  host.accepted(other,'first');
  host.accepted(first,'second');
  assert.deepEqual(host.records(filter).rows.map(r=>r.count),[0]);
  login('synthetic');
  assert.deepEqual(host.records(filter).rows.map(r=>r.count),[0,1]);
  assert.deepEqual(host.records({...filter,turn:'second'}).rows,[]);
  host.close();
  const path=join(host.dir,'checks.sqlite');
  assert.equal(statSync(path).mode&0o777,0o600);
  for(const raw of [term,token,'synthetic'])assert(!readFileSync(path).includes(raw));
  const next=start('');
  try{
    const {rows}=next.records(filter);
    assert.deepEqual(rows.map(r=>[r.stage,r.count]),[['outbound',0],['inbound',1]]);
    assert(!rows.some(r=>r.terms));
    await assert.rejects(next.term({...filter,id:first.id,token}));
  }finally{next.close()}
}));

test('native queue edits, late receipts and retry keep only the accepted inspection under the prompt',()=>fixture(async({host})=>{
  for(const order of ['manual','automatic','early']){
    const clientUserMessageId='client-'+order,queuedSubmissionId='queued-'+order;
    const send=async(method,text,fields)=>{
      const params={...input(text).params,...fields};
      const checked=await host.prepare({method,params});
      host.dispatched(checked);
      return ()=>host.confirmed(method,params,checked,{queuedSubmission:{id:queuedSubmissionId},turn:{id:order}});
    };
    const recover=()=>host.recover(threadId,order,{type:'userMessage',clientId:clientUserMessageId});
    await send('turn/start','rejected',{clientUserMessageId});
    (await send('thread/queue/add','original',{clientUserMessageId}))();
    const edit=await send('thread/queue/update','password=MockValueOnly8790',{queuedSubmissionId});
    if(order==='early')recover();
    edit();
    await send('thread/queue/update','unconfirmed',{queuedSubmissionId});
    host.reset();
    host.opened({id:threadId,ephemeral:false});
    if(order==='manual')host.confirmed('thread/queue/start',{threadId,queuedSubmissionId},null,{turn:{id:order}});
    else recover();
    const read=()=>host.records({thread:threadId,turn:order}).rows.map(r=>r.count);
    assert.deepEqual(read(),[1]);
    recover();recover();
    assert.deepEqual(read(),[1]);
  }
  assert.equal(host.history.length,12);
}),15000);

test('a WebUI switch accepts no login, rejects stale guards and respects confirmation, busy work and pins',()=>fixture(async({home,host,start})=>{
  const toggle=(guard,on,options={})=>guard.setProtection({login:guard.publicConfig().login,protection:on,...options},()=>{});
  const stale=host.publicConfig().login;
  writeFileSync(join(home,'auth.json'),'{}');
  await host.setProtection({protection:true},()=>{});
  assert.equal(host.route,'pending');
  await assert.rejects(host.prepare(input('no credentials')));
  await host.setProtection({protection:false,confirmOff:true},()=>{});
  writeFileSync(join(home,'auth.json'),JSON.stringify({OPENAI_API_KEY:'replacement'}));
  await assert.rejects(toggle(host,true,{login:stale}));
  const revision=host.revision;
  await assert.rejects(host.setProtection({login:host.publicConfig().login,protection:true},()=>{},()=>{throw Error('Busy')}));
  assert.equal(host.revision,revision);
  assert.equal(host.route,'');
  await toggle(host,true);
  const checked=await host.prepare(input('clean'));
  await assert.rejects(toggle(host,false));
  await toggle(host,false,{confirmOff:true});
  assert.throws(()=>host.dispatched(checked));
  assert.equal(host.publicConfig().state,'preview');
  const reopened=start('');
  try{
    assert.equal(reopened.route,'');
    await toggle(reopened,true);
  }finally{reopened.close()}
  assert(!host.valid());
  const pinned=start('api');
  try{
    assert(pinned.valid());
    assert(!pinned.publicConfig().canSwitch);
    await assert.rejects(toggle(pinned,false,{confirmOff:true}));
  }finally{pinned.close()}
},''));

test('one shared switch and policy follow different logins, with separate histories and mappings',()=>fixture(async({home})=>{
  const settingsHome=join(home,'global');
  const station=(name,login)=>{
    const codexHome=join(home,name);
    mkdirSync(codexHome);
    writeFileSync(join(codexHome,'auth.json'),JSON.stringify(login));
    return new Redaction({codexHome,settingsHome});
  };
  const a=station('first',{OPENAI_API_KEY:'example'}),b=station('second',{tokens:{access_token:'fixture',account_id:'example'}});
  try{
    await a.save({addWords:[term],addRules:[{kind:'CODE',prefix:'dmo-'}],kinds:{...a.policy.kinds,ip:true},
      block:[...a.policy.block,'EMAIL']},a.revision);
    assert(!b.valid());
    b.refresh();
    assert.deepEqual(a.policy,b.policy);
    await b.setProtection({protection:true,login:b.login().id},()=>{});
    assert(!a.valid());
    assert.throws(()=>a.hold());
    a.refresh();
    assert.equal(a.route,'api');
    assert.equal(b.route,'chatgpt');
    const inspect=async guard=>{
      guard.opened({id:threadId,ephemeral:false});
      const result=await guard.prepare(input(term));
      const value=guard.dispatched(result);
      assert(!value.includes(term));
      assert(value.includes('{{TERM_'));
      return value;
    };
    const first=await inspect(a);
    assert.equal(b.history.length,0);
    assert.notEqual(first,await inspect(b));
    assert.equal(a.history.length,1);
    const late=station('late',{});
    try{
      assert.equal(late.route,'pending');
      assert.deepEqual(late.policy,a.policy);
      await assert.rejects(late.prepare(input(term)));
      writeFileSync(join(late.home,'auth.json'),JSON.stringify({OPENAI_API_KEY:'new'}));
      late.refresh();
      assert.equal(late.route,'api');
      await inspect(late);
      await late.setProtection({protection:false,login:late.login().id,confirmOff:true},()=>{});
      for(const guard of [a,b]){
        assert(!guard.valid());
        guard.refresh();
        assert.equal(guard.route,'');
        assert.deepEqual(guard.policy,late.policy);
      }
    }finally{late.close()}
  }finally{a.close();b.close()}
},''));

test('a protected resume keeps native providers, drops private replay and checks tools and old text',()=>fixture(async({host,send,calls})=>{
  await host.save({addWords:[term]},host.revision);
  const providers=['openai','cage_redacted'];
  const list=async params=>JSON.parse((await host.prepare({method:'thread/list',params})).bytes).params;
  assert.deepEqual((await list({})).modelProviders,providers);
  for(const filter of [[],['openai'],['cage_redacted']])assert.deepEqual((await list({modelProviders:filter})).modelProviders,filter);
  for(const modelProvider of [...providers,'unknown']){
    host.opened({id:threadId,ephemeral:false,modelProvider});
    for(const method of ['thread/start','thread/resume','thread/fork']){
      const data=await host.prepare({method,params:{threadId}});
      const expected=method==='thread/resume'&&modelProvider===providers[1]?providers[1]:providers[0];
      assert.equal(JSON.parse(data.bytes).params.modelProvider,expected);
    }
    host.forget(threadId);
  }
  assert(host.gate.flags.includes('openai_base_url="'+host.gate.base+'"'));
  const payload=message();
  payload.input[0].internal_chat_message_metadata_passthrough={turn_id:crypto.randomUUID(),content_item_kinds:['user.text']};
  payload.input.unshift({type:'reasoning',summary:[],encrypted_content:'opaque-replay'},
    {type:'configuration_update',reasoning:{effort:'medium'}},
    {type:'additional_tools',role:'developer',tools:[{name:'helper',description:term}]},
    {type:'message',role:'assistant',content:[{type:'output_text',text:term,annotations:[],logprobs:[]}]},
    {type:'agent_message',author:'assistant',recipient:'worker',content:[
      {type:'input_text',text:term},{type:'encrypted_content',encrypted_content:'opaque-replay'}]},
    {type:'function_call',name:'helper',call_id:'call-1',arguments:JSON.stringify({text:term})},
    {type:'function_call_output',call_id:'call-1',name:'helper',output:term});
  assert.equal((await send(payload)).status,200);
  assert.equal(calls.length,1);
  assert(!calls[0].body.includes(term));
  assert(!/opaque-replay|metadata_passthrough/.test(calls[0].body));
  assert.equal(JSON.parse(calls[0].body).input.length,payload.input.length-1);
  for(const item of [{type:'compaction',encrypted_content:'opaque'},
    {type:'agent_message',author:'assistant',recipient:'worker',content:[{type:'encrypted_content',encrypted_content:'opaque'}]}]){
    assert.equal((await send({...payload,input:[item]})).status,403);
  }
  assert.equal(calls.length,1);
}));

test('outbound tool history accepts escaped controls only after checking every representation',()=>fixture(async({host,send,calls})=>{
  await host.save({addWords:[term]},host.revision);
  const replay=(field,text)=>{
    const item=field==='arguments'?{type:'function_call',name:'exec_command',call_id:'sample',arguments:JSON.stringify({cmd:text})}:
      field==='input'?{type:'custom_tool_call',name:'synthetic',call_id:'sample',input:text}:
      {type:'function_call_output',call_id:'sample',output:text};
    const body=message('Continue');
    body.input.unshift(item);
    return body;
  };
  for(const field of ['input','output','arguments']){
    for(const escape of [String.raw`\x1b`,String.raw`\\x1B`,String.raw`\u001b`,String.raw`\x09`]){
      const text='pattern='+escape+'[0m';
      assert.equal((await send(replay(field,text))).status,200);
      const sentText=JSON.parse(calls.at(-1).body).input[0][field];
      assert.equal(field==='arguments'?JSON.parse(sentText).cmd:sentText,text);
      const sent=calls.length;
      for(let cut=1;cut<term.length;cut++)
        assert.equal((await send(replay(field,term.slice(0,cut)+escape+term.slice(cut)))).status,403);
      assert.equal(calls.length,sent);
    }
    const sent=calls.length;
    for(const text of [String.raw`\x53yntheticHarbor888`,String.raw`\u0053yntheticHarbor888`,String.raw`\x1b\x53`,String.raw`\x80`])
      assert.equal((await send(replay(field,text))).status,403);
    assert.equal(calls.length,sent);
  }
  const hidden=term.slice(0,5)+String.raw`\x1b`+term.slice(5);
  const sent=calls.length;
  for(let cut=0;cut<=hidden.length;cut++){
    const parts=[hidden.slice(0,cut),hidden.slice(cut)].map(text=>({type:'input_text',text}));
    assert.equal((await send(replay('output',parts))).status,403);
  }
  assert.equal(calls.length,sent);
  assert.equal((await send(message(String.raw`\x1b`))).status,403);
  assert.equal((await send(message('Next'))).status,200);
}),30000);

test('segmented tool results inspect quoted code without treating source as an attachment',()=>fixture(async({host,calls,send})=>{
  await host.save({addWords:[term]},host.revision);
  const replay=(type,...chunks)=>{
    const body=message('Continue');
    body.input.unshift({type,call_id:'example',output:chunks.map(text=>({type:'input_text',text}))});
    return body;
  };
  const prefix="'data:'+image.mime+';base64,'+readBytes(file)";
  for(const type of ['custom_tool_call_output','function_call_output']){
    const safe=replay(type,'Tool returned:\n',prefix+String.raw` code \x1b[0m \x09 \x53 \u0053 \x80`);
    assert.equal((await send(safe)).status,200);
    assert.deepEqual(JSON.parse(calls.at(-1).body).input[0],safe.input[0]);
    const before=calls.length;
    for(const parts of [
      ['sample',String.raw`\x53yntheticHarbor888`],
      [String.raw`\x53yn`,'theticHarbor888'],
      ['Synthetic',String.raw`\x1bHarbor888`],
      [String.raw`\x1b \x5`,'3yntheticHarbor888'],
      ['tool',String.raw`\x5cx53yntheticHarbor888`],
      ['tool',String.raw`\uD800`],
      ['tool',prefix+' data:image/png;base64,AAAA'],
      ["'data:'+image.mime+';base64,'+'AAAA'",''],
      [prefix+' data:text/','plain;base64,AAAA'],
      [String.raw`Synthetic\x1b[31m`,'Harbor888'],
      ['Synthetic\x1b[31m','Harbor888'],
      [String.raw`Synthetic\x48`,'\x1barbor888'],
      [String.raw`Synthetic\x1b`,JSON.stringify('Harbor888')],
      ['tool','-----BEGIN PRIVATE KEY-----\nfictional\n-----END PRIVATE KEY-----']
    ])assert.equal((await send(replay(type,...parts))).status,403);
    assert.equal(calls.length,before);
    assert.equal(host.history[0].hits.PRIVATE_KEY,1);
    host.detectors.close();
    assert.equal((await send(safe)).status,200);
  }
}),15000);

test('escaped terminal output inside a JSON result survives tool history and follow-up turns',()=>fixture(async({host,send,calls})=>{
  await host.save({addWords:[term,'demo-unit','demo unit']},host.revision);
  const envelope=output=>JSON.stringify({chunk_id:'example',exit_code:0,output});
  const result=envelope(String.raw`mount\x2ddata\x40demo.service \u001b[0m`);
  const parts=(...texts)=>texts.map(text=>({type:'input_text',text}));
  for(const type of ['custom_tool_call_output','function_call_output']){
    const replay=output=>{
      const body=message('Continue');
      body.input.unshift({type,call_id:'sample',output});
      return body;
    };
    const safe=replay(parts('Result:\n',result));
    for(const body of [safe,replay(result),replay(parts(result)),safe]){
      const before=calls.length;
      assert.equal((await send(body)).status,200);
      assert.equal(calls.length,before+1);
      assert.deepEqual(JSON.parse(calls.at(-1).body),body);
    }
    const before=calls.length;
    for(const output of [
      parts('Result:\n',envelope(String.raw`\x53yntheticHarbor888`)),
      parts('Synthetic',envelope('\x00Harbor888')),
      parts(envelope('Synthetic\x1f'),envelope('Harbor888')),
      parts('Synthetic',envelope(String.raw`\x48arbor888`)),
      parts(envelope('Synthetic\x1b[31m'),envelope('Harbor888')),
      parts(String.raw`\x5`,envelope('3yntheticHarbor888')),
      parts(envelope(String.raw`\x5cx53yntheticHarbor888`)),
      parts(envelope(String.raw`\uD800`)),
      parts(JSON.stringify({other:String.raw`\x2d`,output:'ok'})),
      parts(String.raw`{"output":"one","output":"two\\x2d"}`)
    ])assert.equal((await send(replay(output))).status,403);
    assert.equal(calls.length,before);
    for(const text of [String.raw`demo\x2dunit`,String.raw`demo\x20unit`])
      assert.equal((await send(replay(text))).status,403);
    assert.equal(calls.length,before);
    const masked=replay(parts('Result:\n',JSON.stringify({output:String.raw`unit\x2dname`,password:'fictionalValue'})));
    assert.equal((await send(masked)).status,200);
    const sent=JSON.parse(JSON.parse(calls.at(-1).body).input[0].output[1].text);
    assert.equal(sent.output,String.raw`unit\x2dname`);
    assert.match(sent.password,/^\{\{[A-Z_]+_[a-z2-7]{8}\}\}$/);
    assert(!JSON.stringify(host.history).includes('fictionalValue'));
  }
}),15000);

test('new and resumed chats inspect tool code, handoff excerpts and mixed credentials',()=>fixture(async({host,send,calls})=>{
  const parts=text=>[{type:'input_text',text:'Result\n'},{type:'input_text',text}];
  const secret='FictionalExample893';
  const escaped=String.raw`data\x2dvolume.service`;
  const history={type:'function_call_output',name:'handoff',output:String.raw`prior test \\x5cx53 and \\uD800`};
  const command={type:'custom_tool_call',call_id:'one',name:'example',input:"s/secret='[^']+'/secret='<masked>'/"};
  const result={type:'custom_tool_call_output',call_id:'one',output:parts(JSON.stringify({
    output:escaped+" password='"+secret+"'",exit_code:0
  }))};
  for(const previous of [false,true]){
    const body=message('Read output');
    if(previous)body.input.unshift(history);
    body.input.push(command,result);
    if(previous)body.input.push(...message('Continue').input);
    const original=JSON.stringify(body);
    for(let n=0;n<2;n++){
      host.detectors.close();
      const before=calls.length;
      assert.equal((await send(body)).status,200);
      assert.equal(calls.length,before+1);
      const sent=JSON.parse(calls.at(-1).body).input;
      assert.equal(sent.length,body.input.length);
      assert(!calls.at(-1).body.includes(secret));
      assert.equal(JSON.stringify(body),original);
      assert.equal(sent.at(-1).content?.[0]?.text,previous?'Continue':undefined);
      const data=JSON.parse(sent.find(x=>x.call_id==='one'&&x.output).output[1].text);
      assert(data.output.includes(escaped));
      assert.match(data.output,/\{\{SECRET_[a-z2-7]{8}\}\}/);
      assert.equal(data.exit_code,0);
      if(previous)assert(!sent[0].output.includes('D800'));
    }
  }
  assert(!JSON.stringify(host.history).includes(secret));
}),15000);

test('completed tool history with opaque text keeps the dialogue and checks the current turn',()=>fixture(async({host,calls,send})=>{
  const denied='RestrictedExample394';
  await host.save({addWords:[denied],block:[...host.policy.block,'TERM']},host.revision);
  const prior=message('Previous question').input[0];
  const answer={type:'message',role:'assistant',phase:'final_answer',content:[{type:'output_text',text:'Previous answer'}]};
  const cmd={type:'function_call',call_id:'old',name:'example',arguments:JSON.stringify({cmd:'old command'})};
  const result={type:'function_call_output',call_id:'old',output:'source: data:image/png;base64,AAAA'};
  const now=message('Continue').input[0];
  const history=[prior,cmd,result,answer,now];
  const body={...message(),input:history};
  const original=JSON.stringify(body);
  assert.equal((await send(body)).status,200);
  assert.equal(JSON.stringify(body),original);
  const sent=JSON.parse(calls[0].body).input;
  assert.deepEqual(sent.filter(item=>item.type==='message'),[prior,answer,now]);
  assert.equal(sent[1].call_id,sent[2].call_id);
  assert.doesNotThrow(()=>JSON.parse(sent[1].arguments));
  assert(!calls[0].body.includes('AAAA'));
  for(const input of [[prior,cmd,result,now],[prior,cmd,result,answer],[...history,cmd,result],
    [...history,...message(denied).input],[...message(denied).input,cmd,result,answer,now],
    [prior,cmd,{...result,output:denied},answer,now],
    [prior,cmd,{...result,output:'{"x":1,"x":2}'},answer,now]])
    assert.equal((await send({...body,input})).status,403);
  assert.equal(calls.length,1);
}));
