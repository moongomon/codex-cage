// Manual offline integration. Real WebUI and Codex subprocesses, only a local
// synthetic model. Do not inherit API keys, workstation endpoints or user HOME.
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:net';
import {randomUUID,randomBytes} from 'node:crypto';
import {chmodSync,cpSync,mkdtempSync,mkdirSync,rmSync,writeFileSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import {pluginClient,pluginTransport} from '../public/plugin-client.js';

const root=mkdtempSync(join(tmpdir(),'native-workbench-')),cwd=join(root,'fixture'),codexHome=join(root,'.codex');
const key=randomUUID(),authorization='Basic '+Buffer.from('codex:'+key).toString('base64');
const profilesMode=process.argv.includes('--profiles');
const calls=[],events=[],requests=[],pending=new Map();
let memoryCall,computerStep;
let seq=0,ws,app,hold,launchTerminal=false;
const model=Bun.serve({hostname:'127.0.0.1',port:0,async fetch(req){
  if(new URL(req.url).pathname!=='/v1/responses'||req.method!=='POST')return new Response('unknown',{status:404});
  const body=await req.json();
  calls.push(body);
  const id='resp_'+calls.length;
  const text=body.text?.format?.schema?.properties?.indices?JSON.stringify({indices:[0,1,4,5]}):
    body.text?.format?.schema?.properties?.title?JSON.stringify({title:'Shared fixture title'}):body.text?.format?.schema?JSON.stringify({answer:'Synthetic reply'}):profilesMode?'history verified [Writer file](sandbox:/tmp/worker-output.txt)':'Synthetic response '+calls.length;
  if(computerStep)memoryCall??=computerStep(body);
  const executing=launchTerminal||memoryCall;
  const action=memoryCall||{name:'exec_command',arguments:JSON.stringify({cmd:'sleep 25',yield_time_ms:100,login:false})};
  memoryCall=null;
  launchTerminal=false;
  const item=executing?{type:'function_call',id:'fc_'+calls.length,call_id:'call_'+calls.length,
    ...action,status:'completed'}:{id:'msg_'+calls.length,type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text}]};
  const stream=[
    {type:'response.created',response:{id,status:'in_progress'}},
    {type:'response.output_item.added',output_index:0,item:{...item,status:'in_progress',content:[]}},
    ...(executing?[]:[{type:'response.output_text.delta',item_id:item.id,output_index:0,content_index:0,delta:text}]),
    {type:'response.output_item.done',output_index:0,item},
    {type:'response.completed',response:{id,status:'completed',output:[item],usage:{input_tokens:10,output_tokens:2,total_tokens:12}}}
  ].map(obj=>'event: '+obj.type+'\ndata: '+JSON.stringify(obj)+'\n\n').join('');
  if(hold)await hold.promise;
  return new Response(stream,{headers:{'Content-Type':'text/event-stream'}});
}});
async function until(check,description,timeout=30000){
  const end=Date.now()+timeout;
  while(Date.now()<end){
    if(app?.exitCode!=null)throw Error('WebUI exited');
    const result=await check();
    if(result)return result;
    await Bun.sleep(60);
  }
  throw Error('Timed out · '+description);
}
function rpc(method,params={}){
  if(process.env.CAGE_FIXTURE_DEBUG)console.log(Date.now(),'RPC',method,params.action||'');
  const id=++seq,p=Promise.withResolvers();
  pending.set(id,p);
  ws.send(JSON.stringify({type:'rpc',id,method,params}));
  const timer=setTimeout(()=>p.reject(Error('No reply · '+method)),35000);
  return p.promise.finally(()=>{clearTimeout(timer);pending.delete(id)});
}
const event=(method,match)=>until(()=>events.find(m=>m.method===method&&match(m.params))?.params,method);
function file(path,content){
  mkdirSync(path.slice(0,path.lastIndexOf('/')),{recursive:true});
  writeFileSync(path,content);
}
async function start(){
  mkdirSync(join(root,'tmp'));
  file(cwd+'/CLAUDE.md','Synthetic project instructions');
  file(cwd+'/folder/example.md','before');
  file(codexHome+'/config.toml',[
    'model_provider="fixture"','model="gpt-5.5"','approval_policy="on-request"','sandbox_mode="read-only"',
    '[analytics]','enabled=false','[feedback]','enabled=false','[features]','memories=false','step_model_switching=true',
    '[model_providers.fixture]','name="Local fixture"','wire_api="responses"','requires_openai_auth=false',
    'base_url="http://127.0.0.1:'+model.port+'/v1"','request_max_retries=0','stream_max_retries=0',
    '[mcp_servers.fixture]','command='+JSON.stringify(process.execPath),
    'args='+JSON.stringify([profilesMode?'/app/tests/fixture-elicitation.mjs':join(import.meta.dir,'fixture-elicitation.mjs')]),
    '[projects.'+JSON.stringify(profilesMode?'/home/dev/fixture':cwd)+']','trust_level="trusted"',
  ].join('\n'));
  if(!profilesMode){
    const setup=Bun.spawnSync(["python3",join(import.meta.dir,"../../scripts/storage_guidance.py")],{env:{PATH:process.env.PATH,HOME:root,CODEX_HOME:codexHome}});
    assert.equal(setup.exitCode,0,setup.stderr.toString());
  }
  if(!profilesMode)await startWorker();
}
async function startWorker(extra={}){
  const port=await openPort();
  const env={...localEnv(port),TMPDIR:join(root,'tmp'),CODEX_WEBUI_ACCESS_TOKEN:key,...extra};
  app=spawn(process.execPath,['server.ts'],{cwd:join(import.meta.dir,'..'),env,stdio:['ignore','ignore','pipe']});
  app.stderr.on('data',data=>{if(process.env.CAGE_FIXTURE_DEBUG)console.error(String(data).slice(0,300))});
  await until(async()=>{
    try{return (await (await fetch('http://127.0.0.1:'+port+'/api/health',{headers:{authorization}})).json()).codex}catch{return false}
  },'worker startup',120000);
  ws=new WebSocket('ws://127.0.0.1:'+port+'/ws',{headers:{authorization}});
  ws.on('message',raw=>{
    const msg=JSON.parse(String(raw));
    if(msg.type==='codex/notification'){events.push(msg.payload);if(process.env.CAGE_FIXTURE_DEBUG)console.log(Date.now(),msg.payload.method)}
    if(msg.type==="codex/request"){requests.push(msg.payload);if(process.env.CAGE_FIXTURE_DEBUG)console.log("request:",msg.payload.method)}
    const p=pending.get(msg.id);
    if(p)msg.type==='rpc/result'?p.resolve(msg.result):p.reject(Error(msg.error));
  });
  await once(ws,'open');
  return 'http://127.0.0.1:'+port;
}
async function openPort(){
  const socket=createServer();socket.listen(0,'127.0.0.1');await once(socket,'listening');
  const port=String(socket.address().port);socket.close();await once(socket,'close');
  return port;
}
function localEnv(port){
  return {PATH:process.env.PATH,HOME:root,CODEX_HOME:codexHome,HOST:'127.0.0.1',PORT:port,
    CODEX_WEBUI_CWD:cwd,CODEX_WEBUI_REVIEW_ROOT:cwd,
    NO_PROXY:'127.0.0.1,localhost',HTTPS_PROXY:'http://127.0.0.1:1',HTTP_PROXY:'http://127.0.0.1:1'};
}
async function stop(child){
  if(!child||child.exitCode!==null||child.signalCode)return;
  const exit=once(child,'exit'),timer=setTimeout(()=>child.kill('SIGKILL'),8000);
  child.kill('SIGTERM');
  try{await exit}finally{clearTimeout(timer)}
}
async function profilesTest(){
  if(!Bun.which('bwrap'))throw Error('The two-worker fixture requires bubblewrap on Linux');
  const children=[],password=randomUUID();
  file(join(root,'hosts'),'127.0.0.1 localhost account-hub\n');
  cpSync(join(import.meta.dir,'../public'),join(root,'public'),{recursive:true});
  async function launch(extra,profiles){
    const port=await openPort();
    // Reproduce the deployment's exact shared directory and upload paths,
    // without mounting the developer's real home in either workstation.
    const home='/home/dev',project=home+'/fixture';
    const artifact=join(root,'worker-'+port+'.txt');
    file(artifact,extra.CODEX_HOME?.split('/').at(-1)||'hub');
    const child=spawn('bwrap',['--die-with-parent','--ro-bind','/','/',
      '--ro-bind',join(root,'hosts'),'/etc/hosts',
      '--ro-bind',join(import.meta.dir,'..'),'/app','--bind',join(root,'public'),'/app/public','--bind',root,home,
      '--tmpfs','/tmp','--ro-bind',artifact,'/tmp/worker-output.txt','--dev','/dev','--proc','/proc','--chdir','/app',
      '--',process.execPath,'server.ts'],{
      env:{...localEnv(port),HOME:home,CODEX_HOME:home+'/.codex',CODEX_WEBUI_CWD:project,
        CODEX_WEBUI_REVIEW_ROOT:project,...extra},stdio:['ignore','ignore','pipe']});
    children.push(child);
    child.stderr.on('data',data=>{if(process.env.CAGE_FIXTURE_DEBUG)console.error(String(data).slice(0,300))});
    const url='http://127.0.0.1:'+port;
    await until(async()=>{
      if(child.exitCode!==null)throw Error('Fixture server exited');
      try{
        if(profiles)return (await fetch(url+'/')).ok;
        const response=await fetch(url+'/api/health',{headers:{authorization:'Bearer '+extra.CODEX_WEBUI_ACCESS_TOKEN}});
        return (await response.json()).codex;
      }catch{return false}
    },'profile startup',120000);
    return {url,port:Number(port)};
  }
  try{
    const profiles=[];
    for(const id of ['default','work']){
      const home=join(root,id),secret=randomBytes(32).toString('hex');
      file(home+'/config.toml',await Bun.file(codexHome+'/config.toml').text());
      const {port}=await launch({CODEX_HOME:'/home/dev/'+id,CAGE_ACCOUNT_WORKER:'true',CODEX_WEBUI_ACCESS_TOKEN:secret,
        CODEX_WEBUI_BROWSER_URL:'http://127.0.0.1:1/'+id});
      profiles.push({id,name:id,host:'127.0.0.1',port,secret,shared:true});
    }
    const client=profile=>pluginClient(pluginTransport(async(method,params)=>{
      const response=await fetch('http://127.0.0.1:'+profile.port+'/api/rpc',{method:'POST',
        headers:{authorization:'Bearer '+profile.secret,'content-type':'application/json'},
        body:JSON.stringify({id:1,method,params})});
      const reply=await response.json();
      if(reply.type==='rpc/error')throw Object.assign(Error(reply.error),{code:reply.code});
      assert.equal(reply.type,'rpc/result');
      return reply.result;
    }));
    const memory=async(profile,{action,...input})=>{
      const api=client(profile);
      const {entry}=await api.get('cage.memory');
      if(action==='list')return (await api.read(entry,'list',{})).items;
      const write={requestId:randomUUID(),confirmed:true};
      const {receipt,output}=await api.run(entry,action,input,write);
      assert.equal(receipt.outcome,'committed');
      assert.deepEqual(await api.receipt(entry.id,write.requestId),receipt);
      await assert.rejects(client(profiles.find(p=>p!==profile)).receipt(entry.id,write.requestId),{code:'plugin_unknown'});
      return output.items;
    };
    const note='Use metric units in fixture replies.';
    const created=await memory(profiles[0],{action:'add',scope:'global',pinned:true,text:note});
    assert.equal(created.length,1);
    assert.deepEqual(await memory(profiles[1],{action:'list'}),created);
    console.log('PASS shared memory visible from second worker');
    const {url}=await launch({CAGE_PROFILES:JSON.stringify(profiles),CODEX_WEBUI_PASSWORD:password},true);
    for(const name of ['account-switch','shared-conversations']){
      const child=spawn(process.execPath,[join(import.meta.dir,name+'.e2e.mjs')],{
        env:{...localEnv('0'),CAGE_FIXTURE_DEBUG:process.env.CAGE_FIXTURE_DEBUG,CAGE_LOCAL_FIXTURE:'1',CAGE_TEST_PASSWORD:password,CODEX_WEBUI_TEST_URL:url,
          LD_LIBRARY_PATH:process.env.LD_LIBRARY_PATH,PLAYWRIGHT_BROWSERS_PATH:process.env.PLAYWRIGHT_BROWSERS_PATH||join(process.env.HOME,'.cache','ms-playwright'),
          PLAYWRIGHT_EXECUTABLE_PATH:process.env.PLAYWRIGHT_EXECUTABLE_PATH},stdio:'inherit'});
      assert.equal((await once(child,'exit'))[0],0,name);
    }
    const naming=calls.filter(c=>c.text?.format?.schema?.properties?.title);
    assert.equal(naming.length,1);
    assert.equal(naming[0].tools?.length||0,0);
    assert(!JSON.stringify(naming[0].input).includes(note));
    assert(!JSON.stringify(naming[0].input).includes('Attached file:'));
    assert.equal(calls.length,5);
    const edited=JSON.stringify(calls.at(-1).input);
    assert(edited.includes('shared-text-proof')&&edited.includes('second question')&&edited.includes('continue after editing'));
    assert(!edited.includes('reply from first account'));
    for(const call of calls)if(call!==naming[0])assert(JSON.stringify(call.input).includes(note));
    const [{id,version}]=created;
    await memory(profiles[1],{action:'delete',id,version});
    assert.deepEqual(await memory(profiles[0],{action:'list'}),[]);
    console.log('PASS memory recall on all four turns and shared deletion');
    // Use the actual gateway and authenticated worker HTTP transports. No
    // browser or account worker owns the pairing, even for private projects.
    const request=async(path,data,secret=password)=>{
      const r=await fetch(url+path,{method:'POST',headers:{authorization:'Bearer '+secret,
        'x-cage-ui':'computer','content-type':'application/json'},body:JSON.stringify(data)});
      assert.equal(r.status,200,path);
      const reply=await r.json();
      assert(!reply.error,reply.error);
      return reply;
    };
    const ui=data=>request('/api/computer',data);
    const {code}=await ui({action:'pair'});
    const {id:device,credential}=await request('/computer/agent',{action:'pair',name:'Fixture'},code);
    const {connection}=await request('/computer/agent',{action:'connect'},credential);
    const poll=()=>request('/computer/agent',{action:'poll',connection},credential);
    for(const {id:owner} of profiles){
      const send=async(method,params)=>(await request('/_profiles/'+owner+'/api/rpc',{id:1,method,params})).result;
      const {ticket:cageComputerTicket}=await ui({action:'prepare',id:device,revision:0,owner});
      const {thread}=await send('thread/start',{cwd:'/home/dev/fixture',cageComputerTicket});
      assert.equal((await poll()).owner,owner);
      memoryCall={name:'cage_computer_observe',arguments:'{}'};
      await send('turn/start',{threadId:thread.id,cageComputerTicket,input:[{type:'text',text:'Show the fixture',text_elements:[]}]});
      const {job}=await until(async()=>{const p=await poll();return p.job&&p},'workstation tool delivery',8000);
      assert.equal(job.kind,'observe');
      await ui({action:'stop',id:device});
      assert.equal((await poll()).session,null);
      assert.equal((await ui({action:'list'})).devices.length,1);
      await until(()=>JSON.stringify(calls.at(-1).input.at(-1)).includes('Computer unavailable'),'local rejection');
    }
    console.log('PASS both native workers used one hub pairing and stopped without a picture');

  }finally{await Promise.all(children.map(stop))}
}
async function extractTest(){
  const {thread}=await rpc('thread/start',{cwd});
  const threadId=thread.id;
  async function send(threadId,text){
    const {turn}=await rpc('turn/start',{threadId,input:[{type:'text',text,text_elements:[]}]});
    await event('turn/completed',p=>p.turn.id===turn.id&&p.turn.status==='completed');
  }
  const read=async threadId=>(await rpc('thread/read',{threadId,includeTurns:true})).thread;
  for(const text of ['first feature','unrelated marker','feature fix'])await send(threadId,text);
  const before=(await read(threadId)).turns;
  const {rows,nonce,revision}=await rpc('host/thread/extract',{threadId,action:'preview'});
  assert.equal(rows.length,6);
  const {indices}=await rpc('host/thread/rank',{goal:'feature',rows,model:'gpt-5.5'});
  assert.deepEqual(indices,[0,1,4,5]);
  // This CLI can still advertise patch and search in read-only mode.
  assert((calls.at(-1).tools||[]).every(tool=>['apply_patch','tool_search'].includes(tool.name||tool.type)));
  const create={threadId,action:'create',selected:indices,nonce,revision,goal:'feature'};
  const {thread:copy}=await rpc('host/thread/extract',create);
  assert.notEqual(threadId,copy.id);
  assert.equal(calls.length,4);
  ws.terminate();await stop(app);await startWorker();
  await assert.rejects(rpc('host/thread/extract',create),/unconfirmed/);
  const restored=await read(copy.id);
  assert.equal(restored.name,'feature');
  assert.equal(restored.turns.length,2);
  assert.equal(restored.forkedFromId,null);
  assert.equal(restored.cwd,cwd);
  assert.equal((await rpc('thread/list',{limit:10})).data.length,2);
  await rpc('thread/resume',{threadId:copy.id});
  await send(copy.id,'next task');
  const context=JSON.stringify(calls.at(-1).input);
  for(const term of ['first feature','Synthetic response 1','feature fix','Synthetic response 3','next task'])assert(context.includes(term));
  for(const term of ['unrelated marker','Synthetic response 2'])assert(!context.includes(term));
  assert.deepEqual((await read(threadId)).turns,before);
  console.log('PASS isolated model selection, independent history, restart, duplicate refusal and continuation');
}
async function singleTest(){
  await assert.rejects(rpc('thread/start',{cwd,config:{features:{memories:true}}}),/记忆/);
  const pref=(action,options={})=>rpc('host/preferences',{action,...options});
  const {version}=await pref('read',{cwd});
  const changes={model_verbosity:'high',review_model:'gpt-5.5',model_auto_compact_token_limit:100000,
    compact_prompt:'Fixture compact prompt','agents.default_subagent_model':'gpt-5.5',
    'agents.default_subagent_reasoning_effort':'medium','agents.max_depth':2,'agents.max_concurrent_threads_per_session':3};
  await pref('write',{changes,version});
  await assert.rejects(pref('write',{changes,version}),/配置已/);
  const saved=await pref('read',{cwd});
  for(const [k,v] of Object.entries(changes))assert.equal(saved.rows[k].value,v,k);
  const providers=await pref('providers'),caps=await pref('capabilities');
  if(process.env.CAGE_FIXTURE_DEBUG)console.log('fixture preferences',providers.data.map(p=>p.id),caps,saved.rows.model_verbosity);
  for(const key of ['webSearch','imageGeneration'])assert.equal(typeof caps[key],'boolean');
  assert(providers.data.some(p=>p.id==='fixture'));
  console.log('PASS configuration round trip, stale write refusal and provider list');
  const models=await rpc('model/list',{});
  assert(models.data.some(m=>m.model==='gpt-5.5'));
  const {thread,modelProvider}=await rpc('thread/start',{cwd});
  assert.equal(modelProvider,'fixture');
  const threadId=thread.id,run=(method,p={})=>rpc(method,{threadId,...p});
  const input=text=>[{type:'text',text,text_elements:[]}];
  const first=Promise.withResolvers();hold=first;
  const schema={type:'object',properties:{answer:{type:'string'}},required:['answer'],additionalProperties:false};
  const {turn}=await run('turn/start',{input:input('first fixture'),effort:'medium',serviceTier:'priority',serviceTierForTurn:'flex',summary:'detailed',outputSchema:schema});
  await until(()=>calls.length,'model request');
  if(process.env.CAGE_FIXTURE_DEBUG)console.log('tier',calls[0].service_tier,calls[0].text?.verbosity,calls[0].tools.map(t=>t.name));
  assert.match(JSON.stringify(calls[0].input),/\/home\/dev\/Tasks\//);
  assert.match(JSON.stringify(calls[0].input),/memory_update/);
  console.log("PASS persistent storage guidance reaches the model");
  assert.equal(calls[0].service_tier,'flex');
  assert.equal(calls[0].text.verbosity,'high');
  const update=await run('turn/settings/update',{turnId:turn.id,model:'gpt-5.5',effort:'high'});
  assert.equal(update.status,'applied');
  assert.equal(calls[0].reasoning.summary,'detailed');
  assert.deepEqual(calls[0].text.format.schema,schema);
  assert.deepEqual((await run('thread/backgroundTerminals/list')).data,[]);
  await run('thread/backgroundTerminals/clean');
  const add=text=>run('host/nativeQueue',{action:'add',confirmed:true,clientId:randomUUID(),text});
  const one=await add('first queued'),two=await add('second queued');
  await assert.rejects(run('host/queue',{action:'add',turnId:turn.id,input:input('duplicate')}),/原生/);
  await run('thread/queue/reorder',{queuedSubmissionIds:[two.id,one.id]});
  await run('thread/queue/delete',{queuedSubmissionId:one.id});
  await run('thread/queue/update',{queuedSubmissionId:two.id,input:input('edited queued')});
  assert.equal((await run('thread/queue/list')).data[0].input[0].text,'edited queued');
  hold=null;first.resolve();
  await until(()=>events.filter(e=>e.method==='turn/completed'&&e.params.threadId===threadId).length>=2,'native auto-start');
  assert.equal(calls.length,2);
  if(process.env.CAGE_FIXTURE_DEBUG)console.log("next tier",calls[1].service_tier,calls[1].text);
  assert.equal(calls[1].service_tier,'priority');
  assert.equal(calls[1].text?.format,undefined);
  assert(JSON.stringify(calls[1].input).includes('edited queued'));
  assert.equal((await run('thread/queue/list')).data.length,0);
  console.log('PASS model schema, summary, terminals, native queue mutations and auto-start');
  const {readState}=await run('thread/read',{includeTurns:false});
  const unread=await run('thread/readState/update',{expectedRevision:readState.revision,operation:{type:'unread'}});
  assert(unread.readState.firstUnread);
  await run('thread/readState/update',{expectedRevision:unread.readState.revision,operation:{type:'read'}});
  const gitInfo={sha:'1'.repeat(40),branch:'test',originUrl:'https://example.invalid/demo'};
  assert.deepEqual((await run('thread/metadata/update',{gitInfo})).thread.gitInfo,gitInfo);
  assert(Array.isArray((await rpc('host/nativeProjects')).data));
  const attachment={attachmentType:'example',identityKey:'key'};
  await run('thread/attachment/add',{...attachment,payload:{label:'fixture'}});
  assert.equal((await run('thread/attachment/list')).data[0].identityKey,'key');
  assert.equal((await rpc('thread/attachmentOwner/list',attachment)).data[0].threadId,threadId);
  await run('thread/attachment/remove',attachment);
  const recent=await run('thread/read',{cageRecent:true});
  assert.deepEqual(recent.thread.turns.map(t=>t.status),['completed','completed']);
  const timeline=await run('thread/timeline/list',{limit:2});
  assert.equal(timeline.data.length,2);
  assert(timeline.nextCursor);
  const next=await run('thread/timeline/list',{limit:2,cursor:timeline.nextCursor});
  assert(next.data.length>0);
  assert(!next.data.some(item=>timeline.data.some(t=>t.position===item.position)));
  const items=await run('thread/items/list',{turnId:turn.id,sortDirection:'desc',limit:20,
    deferOutput:{commandExecution:true,mcpToolCall:true}});
  const answer=items.data.find(row=>row.item.type==='agentMessage');
  assert.equal(answer.turnId,turn.id);
  const detail=await run('thread/items/read',{turnId:turn.id,itemIds:[answer.item.id]});
  assert.equal(detail.data[0].item.text,answer.item.text);
  console.log('PASS read receipts, Git metadata, attachment ownership, timeline and item pagination');
  for(const [tool,key] of [['account_health','monitored'],['account_announcements','items'],['schedule_list','jobs']]){
    const result=await run('host/mcp',{action:'invoke',server:'cage_station',tool,arguments:{},confirmed:true});
    assert(!result.isError);
    assert(Object.hasOwn(JSON.parse(result.text),key));
  }
  console.log('PASS default local workstation MCP read-only tools');
  const memoryTurn=async(prompt,name,args,action="accept")=>{
    memoryCall={namespace:'mcp__cage_memory',name,arguments:JSON.stringify(args)};
    const offset=requests.length;
    const {turn}=await run('turn/start',{input:input(prompt),approvalPolicy:'on-request'});
    if(['memory_delete','memory_update'].includes(name)){
      const req=await until(()=>requests.slice(offset).find(r=>r.method==='mcpServer/elicitation/request'),'memory approval');
      assert.equal(req.params.serverName,'cage_memory');
      ws.send(JSON.stringify({type:'codex/response',requestId:req.id,result:{action,content:action==='accept'?{}:null,_meta:null}}));
    }
    await event('turn/completed',p=>p.turn.id===turn.id);
    const result=calls.at(-1).input.at(-1);
    assert.equal(result.type,'function_call_output');
    return JSON.stringify(result.output);
  };
  const note='Use spruce for fixture examples';
  await memoryTurn('Remember this preference: '+note,'memory_add',{text:note});
  const [savedNote]=(await run('host/memory',{action:'list'})).items;
  assert.equal(savedNote?.text,note);
  const revision={id:savedNote.id,version:savedNote.version};
  assert((await memoryTurn('Find spruce','memory_search',{query:'spruce'})).includes(note));
  assert((await memoryTurn('List my preferences','memory_list',{})).includes(note));
  await memoryTurn('Forget the spruce preference','memory_delete',revision,'decline');
  assert.deepEqual((await run('host/memory',{action:'list'})).items,[savedNote]);
  const replacement='Use maple for fixture examples';
  await memoryTurn('Change spruce to maple','memory_update',{...revision,text:replacement});
  const [edited]=(await run('host/memory',{action:'list'})).items;
  assert.equal(edited.text,replacement);
  assert.equal(edited.version,revision.version+1);
  await memoryTurn('Forget the maple preference','memory_delete',{id:edited.id,version:edited.version});
  assert.deepEqual((await run('host/memory',{action:'list'})).items,[]);
  console.log('PASS model calls shared memory tools through Codex');
  const learned=await run('turn/start',{input:input('请用中文回答')});
  await event('turn/completed',p=>p.turn.id===learned.turn.id);
  const manage=async p=>{
    const {epoch,expectedGeneration,expectedRevision}=await run('host/memory',{action:'list'});
    return run('host/memory',{...p,expectedEpoch:epoch,expectedGeneration,expectedRevision});
  };
  const review=async()=> (await run('host/memory',{action:'list'})).learning;
  await until(async()=> (await review()).candidates.some(c=>c.count===1),'local learning worker');
  await manage({action:'candidateClear'});
  assert.equal((await review()).candidates.length,0);
  const api=pluginClient(pluginTransport(rpc),'center');
  const {entry}=await api.get('cage.memory');
  const {receipt:reviewReceipt}=await api.run(entry,'history-review',{days:30},{requestId:randomUUID(),confirmed:true});
  assert.equal(reviewReceipt.outcome,'committed');
  await until(async()=> (await api.job(entry.id,reviewReceipt.jobId)).state==='completed','plugin history review');
  await until(async()=> (await review()).candidates.some(c=>c.count===1),'local history review');
  await manage({action:'candidateClear'});
  console.log('PASS local worker and explicit history review');
  for(const action of ['accept','decline','cancel']){
    const offset=requests.length;
    const call=run('host/mcp',{action:'invoke',server:'fixture',tool:'ask',arguments:{},confirmed:true});
    const req=await Promise.race([until(()=>requests.slice(offset).find(r=>r.method==='mcpServer/elicitation/request'),'elicitation'),
      call.then(result=>{throw Error('No elicitation: '+JSON.stringify(result))})]);
    assert.equal(req.params.serverName,'fixture');
    assert.equal(req.params.requestedSchema.properties.count.type,'integer');
    const content=action==='accept'?{count:2}:null;
    ws.send(JSON.stringify({type:'codex/response',requestId:req.id,result:{action,content,_meta:null}}));
    const response=JSON.parse((await call).text);
    assert.equal(response.action,action);
    assert.deepEqual(response.content??null,content);
  }
  console.log('PASS MCP elicitation accept, decline and cancel');
  for(const method of ['terminate','clean']){
    launchTerminal=true;
    const {turn}=await run('turn/start',{input:input('start local timer'),serviceTier:'priority'});
    await event('turn/completed',p=>p.turn.id===turn.id);
    const rows=(await run('thread/backgroundTerminals/list')).data;
    assert.equal(rows.length,1);
    assert.match(rows[0].command,/sleep 25/);
    await run('thread/backgroundTerminals/'+method,method==='terminate'?{processId:rows[0].processId}:{});
    await until(async()=>!(await run('thread/backgroundTerminals/list')).data.length,'process exit');
  }
  console.log('PASS native background terminal listing, termination and cleanup');
  // Match the Git panel's direct creation path, independently of host/aside.
  const catalog=async()=>(await rpc('host/cagePlugins',{apiVersion:1,action:'catalog'})).entries.find(e=>e.id==='cage.memory');
  const active=await catalog();
  assert.deepEqual(active.views,['center']);
  await manage({action:'provider',provider:'off'});
  assert.deepEqual((await catalog()).commands,[]);
  const cached=await run('mcpServerStatus/list',{serverName:'cage_memory',detail:'toolsAndAuthOnly'});
  assert(!cached.data.some(row=>row.name==='cage_memory'&&Object.keys(row.tools??{}).length));
  await assert.rejects(run('host/mcp',{action:'invoke',server:'cage_memory',tool:'memory_list',arguments:{},confirmed:true}));
  const denied=await memoryTurn('Test disabled tools','memory_add',{text:'Should not persist'});
  assert(!denied.includes('changed":true'));
  await assert.rejects(rpc('host/memory',{action:'add',scope:'global',text:'old command',
    pluginGuard:{source:'remember',revision:active.revision,generation:active.generation}}));
  await manage({action:'provider',provider:'builtin'});
  assert.equal((await run('host/memory',{action:'list'})).items.length,0);
  const marker='Synthetic pin for isolated threads';
  const [pin]=(await manage({action:'add',scope:'global',text:marker,pinned:true})).items;
  assert.equal(pin.text,marker);
  assert.deepEqual((await catalog()).views,['center']);
  const {thread:helper}=await rpc('thread/start',{cwd,ephemeral:true,sandbox:'read-only',approvalPolicy:'never'});
  assert.equal(helper.ephemeral,true);
  const inventory=await rpc('mcpServerStatus/list',{threadId:helper.id,serverName:'cage_memory',detail:'toolsAndAuthOnly'});
  assert(!inventory.data.some(r=>r.name==='cage_memory'&&Object.keys(r.tools??{}).length));
  for(const text of ['synthetic Git diff','以后都用英语回答']){
    const reply=await rpc('turn/start',{threadId:helper.id,input:input(text)});
    await event('turn/completed',p=>p.turn.id===reply.turn.id);
    assert(!JSON.stringify(calls.at(-1).input).includes(marker));
    assert(!JSON.stringify(calls.at(-1).tools).includes('cage_memory'));
  }
  assert.deepEqual((await run('host/memory',{action:'list'})).items,[pin]);
  console.log('PASS managed plugin inventory, stale command, direct ephemeral helper, second turn and no capture');
  const visible='Visible parent turn for aside';
  const parent=await run('turn/start',{input:input(visible)});
  await event('turn/completed',p=>p.turn.id===parent.turn.id);
  assert(JSON.stringify(calls.at(-1).input).includes(marker));
  for(const source of [null,threadId]){
    const {key}=await rpc('host/aside',{action:'open',source});
    await rpc('host/aside',{action:'send',key,text:'temporary question'});
    const response=await until(async()=>{const r=await rpc('host/aside',{action:'read',key});return !r.busy&&r},'temporary reply');
    assert.match(response.text,/Synthetic response/);
    assert.equal(JSON.stringify(calls.at(-1).input).includes(visible),!!source);
    assert(!JSON.stringify(calls.at(-1).input).includes(marker));
    assert(!JSON.stringify(calls.at(-1).tools).includes('cage_memory'));
    await rpc('host/aside',{action:'close',key});
    assert(!events.some(e=>JSON.stringify(e).includes('temporary question')));
  }
  console.log('PASS temporary thread and contextual aside with isolated replies');
  const key=randomUUID(),path=cwd+'/folder/example.md';
  await rpc('host/files',{action:'watch',key,path});
  writeFileSync(path,'after');
  await event('host/files',p=>p.key===key&&p.paths.includes('example.md'));
  await rpc('host/files',{action:'stop',key});
  const search=randomUUID();
  await rpc('host/files',{action:'search',key:search,path:cwd});
  await rpc('host/files',{action:'query',key:search,query:'example'});
  await event('host/files',p=>p.key===search&&p.rows.some(f=>f.path==='folder/example.md'));
  await rpc('host/files',{action:'stop',key:search});
  assert((await run('host/voice',{action:'voices'})).voices.v2.length);
  assert(Array.isArray((await run('host/voice',{action:'history'})).rows));
  assert.equal((await rpc('host/remote',{action:'status'})).status,'disabled');
  const view=await rpc('host/migration',{action:'preview',cwd});
  const selected=view.rows.find(r=>r.type==='AGENTS_MD');
  const receipt=await rpc('host/migration',{action:'import',keys:[selected.key],confirmed:true});
  const done=await event('host/migration',p=>p.key===receipt.key&&p.done);
  assert.equal(done.rows[0].ok,1);assert(existsSync(cwd+'/AGENTS.md'));
  console.log('PASS filesystem, voice catalog, voice history, remote status and native migration');
  const interrupted=Promise.withResolvers(),before=calls.length;
  hold=interrupted;
  const last=await run('turn/start',{input:input('interrupt fixture')});
  await until(()=>calls.length>before,'interruption request');
  await run('turn/interrupt',{turnId:last.turn.id});
  const completed=await event('turn/completed',p=>p.turn.id===last.turn.id);
  assert.equal(completed.turn.status,'interrupted');
  hold=null;interrupted.resolve();
  console.log('PASS interrupt an in-flight local model call');
  await run('thread/archive');await event('thread/archived',p=>p.threadId===threadId);
  await run('thread/unarchive');await event('thread/unarchived',p=>p.threadId===threadId);
  await run('thread/delete');await event('thread/deleted',p=>p.threadId===threadId);
  console.log('PASS archive, restore and deletion events');
  const beforeTitle=calls.length;
  const named=(await rpc('thread/start',{cwd,cageAutoTitle:true})).thread.id;
  const message=await rpc('turn/start',{threadId:named,input:input('请整理项目文档')});
  await event('turn/completed',p=>p.turn.id===message.turn.id);
  await event('thread/name/updated',p=>p.threadId===named&&p.threadName==='Shared fixture title');
  const titleRequest=calls.slice(beforeTitle).find(call=>call.text?.format?.schema?.properties?.title);
  assert(titleRequest);
  assert(!JSON.stringify(titleRequest.input).includes(marker));
  assert(!JSON.stringify(titleRequest.tools).includes('cage_memory'));
  assert(calls.slice(beforeTitle).some(call=>JSON.stringify(call.input).includes(marker)));
  await manage({action:'delete',id:pin.id,version:pin.version});
  const name='step_model_switching';
  const initial=await pref('features',{cwd});
  assert.equal(initial.rows.find(r=>r.name===name)?.enabled,true);
  await pref('featureSet',{cwd,name,version:initial.version,value:false});
  ws.terminate();
  await stop(app);
  assert.equal(app.exitCode,0,"WebUI shutdown must release the Codex writer cleanly");
  await startWorker();
  const restored=await rpc('thread/read',{threadId:named,includeTurns:true});
  assert.equal(restored.thread.name,'Shared fixture title');
  assert.equal(restored.thread.turns.length,1);
  console.log('PASS automatic title persists across restart with one user turn');
  const changed=await pref('features',{cwd});
  assert.equal(changed.rows.find(r=>r.name===name)?.enabled,false);
  await pref('featureSet',{cwd,name,version:changed.version,value:true});
  assert.equal((await pref('features',{cwd})).rows.find(r=>r.name===name)?.value,true);
  assert.equal((await pref('read',{cwd})).rows.model_verbosity.effective,'high');
  console.log('PASS experimental change survives restart and preference can be restored');
}
async function memoryKeysTest(){
  const {thread:{id:threadId}}=await rpc('thread/start',{cwd});
  const api=pluginClient(pluginTransport(rpc),'center');
  const manage=async input=>{
    const {epoch,expectedGeneration,expectedRevision}=await rpc('host/memory',{action:'list',threadId});
    return rpc('host/memory',{threadId,...input,expectedEpoch:epoch,expectedGeneration,expectedRevision});
  };
  // Use exact identifiers to vary rank without a concurrent vector-cache write.
  const pin='Metric 314159',a='Apricot 271828',b='Sailing 161803';
  const add=text=>manage({action:'add',scope:'global',text,pinned:true});
  const remove=({id,version})=>manage({action:'delete',id,version});
  const send=async(text,selected,history)=>{
    const offset=calls.length;
    const {turn}=await rpc('turn/start',{threadId,input:[{type:'text',text,text_elements:[]}]});
    await event('turn/completed',p=>p.turn.id===turn.id&&p.turn.status==='completed');
    const {entry}=await api.get('cage.memory');
    const [receipt]=await api.read(entry,'injections',{root:threadId,turns:[turn.id],detail:true});
    assert.deepEqual(receipt.items.map(n=>n.text),selected);
    const requests=calls.slice(offset).filter(r=>!r.text?.format?.schema);
    assert.equal(requests.length,1);
    const blocks=requests[0].input.filter(i=>i.type==='function_call_output'&&i.name==='local_memory');
    const actual=blocks.flatMap(i=>JSON.parse(i.output)).map(n=>n.text);
    assert.deepEqual(actual.toSorted(),history.toSorted());
    assert(blocks.every(i=>JSON.parse(i.output).length===1));
  };
  const [first]=(await add(pin)).items;
  await send('0',[pin],[pin]);
  const [second]=(await add(a)).items;
  await send('271828',[a,pin],[pin,a]);
  await send('314159',[pin,a],[pin,a]);
  await remove(second);
  const [third]=(await add(b)).items;
  await send('161803',[b,pin],[pin,a,b]);
  await remove(third);
  await send('0',[pin],[pin,a,b]);
  await remove(first);
  console.log('PASS Codex reuses one memory per key through changed selection and ranking');
}
async function retitleTest(){
  const create=async text=>{
    const {thread:{id:threadId}}=await rpc('thread/start',{cwd});
    const {turn}=await rpc('turn/start',{threadId,input:[{type:'text',text,text_elements:[]}]});
    await event('turn/completed',p=>p.turn.id===turn.id&&p.turn.status==='completed');
    await rpc('thread/name/set',{threadId,name:'Original'});
    return threadId;
  };
  const other=await create('unselected topic'),threadId=await create('first topic');
  const {turn}=await rpc('turn/start',{threadId,input:[{type:'text',text:'latest revision',text_elements:[]}]});
  await event('turn/completed',p=>p.turn.id===turn.id&&p.turn.status==='completed');
  const read=async id=>(await rpc('thread/read',{threadId:id,includeTurns:true})).thread;
  const ids=async()=>(await rpc('thread/list',{limit:50})).data.map(t=>t.id).sort();
  const before=await read(threadId),rows=await ids(),offset=calls.length;
  const params={threadId,expectedName:'Original'};
  const proposal=await rpc('host/thread/retitle',{...params,action:'preview'});
  assert.equal(proposal.name,'Shared fixture title',JSON.stringify(proposal));
  assert.equal(calls.length,offset+1);
  const input=JSON.stringify(calls.at(-1).input);
  // Native read-only sessions still advertise patch and tool discovery.
  assert((calls.at(-1).tools||[]).every(tool=>['apply_patch','tool_search'].includes(tool.name||tool.type)));
  assert.match(input,/first topic/);
  assert.match(input,/latest revision/);
  assert.doesNotMatch(input,/unselected topic/);
  assert.equal((await read(threadId)).name,'Original');
  const apply=()=>rpc('host/thread/retitle',{...params,...proposal,action:'apply'});
  assert.equal((await apply()).name,proposal.name);
  ws.terminate();
  await stop(app);
  await startWorker();
  assert.equal((await apply()).reason,'changed');
  const saved=await read(threadId);
  assert.equal(saved.name,proposal.name);
  assert.equal((await read(other)).name,'Original');
  assert.equal(saved.cwd,before.cwd);
  assert.deepEqual(saved.turns.map(t=>t.items),before.turns.map(t=>t.items));
  assert.deepEqual(await ids(),rows);
  assert.equal(calls.length,offset+1);
  console.log('PASS title preview and explicit rename survive native restart with identical conversation history');
}
async function editRestartTest(){
  const {thread:{id:threadId}}=await rpc('thread/start',{cwd});
  const run=(method,params={})=>rpc(method,{threadId,...params});
  for(const text of ['first','later']){
    const {turn}=await run('turn/start',{input:[{type:'text',text,text_elements:[]}]});
    await event('turn/completed',p=>p.turn.id===turn.id);
  }
  await run('thread/name/set',{name:'Edit fixture'});
  const read=async()=>(await run('thread/read',{includeTurns:true})).thread;
  const rows=async()=>(await rpc('thread/list',{limit:50})).data.map(t=>t.id).sort();
  const before=await rows();
  for(const rejected of [true,false]){
    const target=(await read()).turns[1];
    const send=()=>run('host/edit',{beforeTurnId:target.id,originalText:'later',text:'edited',
      settings:{model:'gpt-5.5',permissions:rejected?'missing-profile':undefined}});
    if(rejected)await assert.rejects(send,/permission/i);
    else{
      const result=await send();
      assert.equal(result.threadId,threadId);
      await event('turn/completed',p=>p.turn.id===result.turn.id);
    }
    ws.terminate();
    await stop(app);
    await startWorker();
    const after=await read();
    assert.equal(after.name,'Edit fixture');
    assert.equal(after.cwd,cwd);
    assert.deepEqual(after.turns.map(t=>t.items.find(i=>i.type==='userMessage').content[0].text),
      ['first',rejected?'later':'edited']);
    assert.deepEqual(await rows(),before);
  }
  console.log('PASS rejected and accepted edits across restart preserve identity and sidebar');
  await run('thread/resume',{excludeTurns:true});
  const input=text=>[{type:'text',text,text_elements:[]}];
  const offset=calls.length;
  hold=Promise.withResolvers();
  const {turn}=await run('turn/start',{input:input('keep-earlier-instruction')});
  await until(()=>calls.length>offset,'turn ready for steering');
  await run('turn/steer',{expectedTurnId:turn.id,input:input('replace-steering')});
  hold.resolve();hold=null;
  await event('turn/completed',p=>p.turn.id===turn.id);
  const last=(await read()).turns.at(-1);
  const messages=last.items.filter(i=>i.type==='userMessage');
  assert.deepEqual(messages.map(m=>m.content[0].text),['keep-earlier-instruction','replace-steering']);
  const result=await run('host/edit',{beforeTurnId:last.id,messageId:messages[1].id,
    originalText:'replace-steering',text:'replacement-text',settings:{model:'gpt-5.5'}});
  await event('turn/completed',p=>p.turn.id===result.turn.id);
  const delivered=JSON.stringify(calls.at(-1).input);
  assert(delivered.includes('keep-earlier-instruction')&&delivered.includes('replacement-text'));
  assert(!delivered.includes('replace-steering'));
  ws.terminate();await stop(app);await startWorker();
  const saved=(await read()).turns.at(-1).items.filter(i=>i.type==='userMessage');
  assert.deepEqual(saved.map(m=>m.content[0].text),['replacement-text']);
  assert.deepEqual(await rows(),before);
  console.log('PASS steering edit retains earlier instructions as model context and replaces the saved turn');
}
// The real CLI cannot be asked to emit a future request or a reroute.
// Use a deterministic stdio peer for these transport-only cases.
async function notificationTest(){
  ws.terminate();
  await stop(app);
  const bin=join(root,'bin');
  file(join(bin,'codex'),`#!/usr/bin/env bun
import {createInterface} from 'node:readline';
const send=msg=>console.log(JSON.stringify(msg));
for await(const line of createInterface({input:process.stdin})){
  const {id,method,error}=JSON.parse(line);
  if(method==='initialize'){
    for(let i=0;i<2;i++)send({method:'configWarning',params:{summary:'Fixture startup',details:'api_key=private'}});
    send({id,result:{}});
  }else if(method==='model/list'){
    send({method:'model/rerouted',params:{fromModel:'a',toModel:'b',reason:'fixture'}});
    send({id:'fixture-request',method:'future/request',params:{extra:'private'}});
    send({id,result:{data:[]}});
  }else if(id==='fixture-request'&&error?.code===-32601){
    send({method:'warning',params:{message:'Unknown request declined'}});
  }else if(id!=null)send({id,result:{}});
}`);
  chmodSync(join(bin,'codex'),0o700);
  events.length=requests.length=0;
  const url=await startWorker({PATH:bin+':'+process.env.PATH});
  const warning=await event('configWarning',p=>p.summary==='Fixture startup');
  assert.equal(warning.details,'已隐藏可能含凭据的内容');
  const res=await fetch(url+'/api/events',{headers:{authorization},signal:AbortSignal.timeout(8000)});
  const reader=res.body.getReader(),decoder=new TextDecoder();
  let buffer='';
  try{
    while(!buffer.includes('Fixture startup')){
      const {done,value}=await reader.read();
      assert(!done);
      buffer+=decoder.decode(value,{stream:true});
    }
    assert(!buffer.includes('private'));
  }finally{await reader.cancel()}
  await rpc('model/list');
  await event('model/rerouted',p=>p.fromModel==='a'&&p.toModel==='b');
  assert.equal(events.filter(e=>e.method==='configWarning').length,1);
  const req=await until(()=>requests.find(r=>r.method==='future/request'),'unknown request');
  assert(!JSON.stringify(req).includes('private'));
  ws.send(JSON.stringify({type:'codex/error',requestId:req.id,error:{code:-32601,message:'Unsupported request'}}));
  await event('warning',p=>p.message==='Unknown request declined');
  console.log('PASS synthetic startup replay over WS and SSE, reroute event and unknown request refusal');
}
async function computerTest(){
  const url='http://'+new URL(ws.url).host;
  const post=async (body,secret)=>{
    const r=await fetch(url+(secret?'/computer/agent':'/api/computer'),{method:'POST',
      headers:{'content-type':'application/json',...(secret?{authorization:'Bearer '+secret}:{authorization,'x-cage-ui':'computer'})},
      body:JSON.stringify(body)});
    assert.equal(r.status,200,body.action);
    return r.json();
  };
  for(const headers of [{},{authorization},{'x-cage-ui':'computer'},
      {authorization,'x-cage-ui':'computer',origin:'https://other.invalid'}]){
    const denied=await fetch(url+'/api/computer',{method:'POST',headers:{...headers,'content-type':'application/json'},
      body:JSON.stringify({action:'pair'})});
    assert.equal(denied.status,403);
    assert.equal(denied.headers.get('cache-control'),'no-store');
  }
  const {code}=await post({action:'pair'});
  const {id,credential}=await post({action:'pair',name:'Test device'},code);
  const {connection}=await post({action:'connect'},credential);
  const agent=p=>post({...p,connection},credential);
  const {ticket:cageComputerTicket}=await post({action:'prepare',id,revision:0,owner:'default'});
  const {thread:{id:threadId}}=await rpc('thread/start',{cwd,cageComputerTicket});
  memoryCall={name:'cage_computer_observe',arguments:'{}'};
  const {turn}=await rpc('turn/start',{threadId,cageComputerTicket,input:[{type:'text',text:'Observe',text_elements:[]}]});
  const {session,generation,job}=await until(async()=>{
    const q=await agent({action:'poll'});
    if(q.job)return q;
    if(calls.length>1)throw Error('Unexpected tool reply '+JSON.stringify(calls.at(-1).input.at(-1)).slice(0,300));
  },'native observe',8000);
  assert.equal(job.kind,'observe');
  assert(calls[0].tools.some(t=>t.name==='cage_computer_observe'));
  assert(JSON.stringify(calls[0].input).includes('remote computer'));
  await agent({action:'claim',session,generation,job:job.id});
  const image='data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAAgACADASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAf/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFgEBAQEAAAAAAAAAAAAAAAAAAAUH/8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAwDAQACEQMRAD8AjgDcUwAAAAAB/9k=';
  await agent({action:'result',session,generation,job:job.id,image,ok:true});
  await event('turn/completed',p=>p.turn.id===turn.id);
  assert.equal(calls.length,2);
  assert(JSON.stringify(calls[1].input).includes('data:image/'), 'native model received image');
  const {devices}=await post({action:'list'});
  assert.equal(devices[0].busy,false);
  const {thread}=await rpc('thread/read',{threadId,includeTurns:true});
  const hasImage=JSON.stringify(thread).includes('data:image/');
  assert(!hasImage&&!JSON.stringify(events).includes('data:image/'));
  console.log('PASS native observation, model image, release and filtered web history');
  memoryCall={name:'cage_computer_observe',arguments:'{}'};
  const next=await rpc('turn/start',{threadId,input:[{type:'text',text:'Next',text_elements:[]}]});
  await event('turn/completed',p=>p.turn.id===next.turn.id);
  assert.equal((await agent({action:'poll'})).session,null);
  assert(JSON.stringify(calls.at(-1).input.at(-1)).includes('Computer not available'));
  console.log('PASS later turn cannot observe');
  // Exercise the real Python transport and consent state machine. The desktop
  // and all approvals belong exclusively to this loopback fixture.
  const client=Bun.spawn(['python3','-B','-c',`
import json, sys, threading, time
from helper import Session, Transport
from test_desktop import Board, A, B
from desktop import Desktop
import desktop
url, credential, image = json.load(sys.stdin)
assert url.startswith("http://127.0.0.1:")
board = Board()
editor = Desktop(board)
desktop.encode = lambda pixels: image
client = Session(Transport(url), credential, editor, threading.Event(), True)
client.connect()
print("connected", flush=True)
end = time.monotonic()+15
actions = []
while time.monotonic()<end:
    client.poll()
    if client.session and not client.target:
        client.select(editor.choose(None))
        board.front = B
        client.select(editor.choose(client.target))
        board.front = A
    if client.job:
        actions.append(client.job["kind"])
        client.approve(client.job["id"],editor.activity())
    if actions and not client.session: break
    time.sleep(.035)
assert actions == ["observe","click","observe","key","observe","type","observe","click","observe"], actions
assert board.inputs == [(2,"click",(-7,85)),(2,"key","ctrl+f"),(2,"type","fixture-entry"),(1,"click",(-32,80))],board.inputs
assert board.front == A
client.close()
`],{cwd:join(import.meta.dir,'../../computer'),stdin:Buffer.from(JSON.stringify([url,credential,image])),
    stdout:'pipe',stderr:'inherit',env:{PATH:process.env.PATH,HOME:root}});
  try{
    const ready=await client.stdout.getReader().read();
    assert.equal(Buffer.from(ready.value||[]).toString().trim(),'connected');
    await post({action:'policy',id,revision:0,mode:'control'});
    const binding=await post({action:'prepare',id,revision:1,owner:'default'});
    const {thread:target}=await rpc('thread/start',{cwd,cageComputerTicket:binding.ticket});
    const offset=calls.length;
    memoryCall={name:'cage_computer_observe',arguments:'{}'};
    computerStep=body=>{
      const step=calls.length-offset;
      const actions={2:['click',{x:25,y:5}],4:['key',{key:'ctrl+f'}],
        6:['type',{text:'fixture-entry'}],8:['click',{x:0,y:0}]};
      if(actions[step]){
        const result=body.input.at(-1);
        const payload=result.output.find(item=>item.type==='input_text');
        const {frame,width,height,surface,windows}=JSON.parse(payload.text);
        assert.deepEqual([width,height,surface],[32,32,'Desktop']);
        assert.deepEqual(windows.map(w=>[w.left,w.right,w.active]),[[0,32,step===2],[16,32,step!==2]]);
        const [kind,args]=actions[step];
        return {name:'cage_computer_'+kind,arguments:JSON.stringify({frame,...args})};
      }
      if(step<10)return {name:'cage_computer_observe',arguments:'{}'};
    };
    const response=await rpc('turn/start',{threadId:target.id,cageComputerTicket:binding.ticket,
      input:[{type:'text',text:'Test edit',text_elements:[]}]});
    await event('turn/completed',p=>p.turn.id===response.turn.id);
    assert.equal(await client.exited,0);
    assert.equal((await post({action:'list'})).devices.find(d=>d.id===id).online,false);
    assert.equal(calls.length-offset,10);
    assert(JSON.stringify(calls.at(-1).input.at(-1)).includes('data:image/'));
    const record=await rpc('thread/read',{threadId:target.id,includeTurns:true});
    for(const secret of ['fixture-entry','ctrl+f','data:image/']){
      assert(!JSON.stringify(record).includes(secret));
      assert(!JSON.stringify(events).includes(secret));
    }
    console.log('PASS Codex → hub → Python helper → two simulated apps, four inputs and five observations');
  }finally{computerStep=null;client.kill()}
  ws.terminate();await stop(app);
  await startWorker();
  const resumed=await rpc('thread/resume',{threadId,cwd});
  assert(!JSON.stringify(resumed.thread).includes('data:image/'));
  memoryCall={name:'cage_computer_observe',arguments:'{}'};
  const again=await rpc('turn/start',{threadId,input:[{type:'text',text:'After restart',text_elements:[]}]});
  await event('turn/completed',p=>p.turn.id===again.turn.id);
  assert(JSON.stringify(calls.at(-1).input.at(-1)).includes('Computer not available'));
  console.log('PASS resume after restart cannot observe or return native images to browser');

}
async function goalLimitsTest(){
  for(const turns of [1,2,3]){
    const {thread:{id:threadId}}=await rpc('thread/start',{cwd});
    const {turn}=await rpc('turn/start',{threadId,input:[{type:'text',text:'make a list',text_elements:[]}]});
    await event('turn/completed',p=>p.turn.id===turn.id);
    const offset=calls.length;
    const starts=()=>events.filter(e=>e.method==='turn/started'&&e.params.threadId===threadId&&e.params.turn.id!==turn.id);
    await rpc('thread/goal/set',{threadId,objective:'Check the list',origin:'user',tokenBudget:500,
      status:'active',cageLimits:{minutes:1,turns}});
    await event('thread/goal/updated',p=>p.threadId===threadId&&p.goal.status==='paused');
    await event('turn/completed',p=>p.threadId===threadId&&p.turn.id===starts()[turns-1]?.params.turn.id);
    await Bun.sleep(250);
    const {goal}=await rpc('thread/goal/get',{threadId});
    assert.equal(goal.status,'paused');
    assert.equal(goal.cageLimits.usedTurns,turns);
    assert.equal(starts().length,turns);
    assert.equal(calls.length-offset,turns);
  }
  console.log('PASS native goals pause at 1, 2 and 3 turns with an immediate model response');
  // The receiving worker attaches the goal to an already accepted turn.
  const {thread:{id:threadId}}=await rpc('thread/start',{cwd});
  const offset=calls.length;
  hold=Promise.withResolvers();
  const {turn}=await rpc('turn/start',{threadId,input:[{type:'text',text:'handoff',text_elements:[]}]});
  await until(()=>calls.length===offset+1,'receiving worker model request');
  await rpc('thread/goal/set',{threadId,objective:'Check the list',origin:'automatic',tokenBudget:150,
    status:'active',cageLimits:{minutes:1,turns:2},cageCarry:{usedMs:1100,usedTurns:2,turnId:turn.id}});
  await event('thread/goal/updated',p=>p.threadId===threadId&&p.goal.status==='paused');
  hold.resolve();hold=null;
  await event('turn/completed',p=>p.turn.id===turn.id);
  const {goal}=await rpc('thread/goal/get',{threadId});
  assert.equal(goal.status,'paused');
  assert.equal(goal.cageLimits.usedTurns,2);
  assert(goal.cageLimits.usedMs>=1100);
  assert.equal(calls.length,offset+1);
  console.log('PASS automatic native goal attachment with the final turn already in flight');
}
try{
  await start();
  if(process.argv.includes('--computer'))await computerTest();
  else if(process.argv.includes('--retitle'))await retitleTest();
  else if(process.argv.includes('--extract'))await extractTest();
  else if(process.argv.includes('--goal-limits'))await goalLimitsTest();
  else if(process.argv.includes('--empty')){
    const catalog=await rpc('host/cagePlugins',{apiVersion:1,action:'catalog'});
    assert.deepEqual(catalog.entries,[]);
    await assert.rejects(rpc('host/memory',{action:'list'}));
    await assert.rejects(rpc('host/cagePlugins',{apiVersion:1,action:'get',id:'cage.memory'}));
    const {thread}=await rpc('thread/start',{cwd});
    const {turn}=await rpc('turn/start',{threadId:thread.id,input:[{type:'text',text:'empty fixture',text_elements:[]}]});
    await event('turn/completed',p=>p.turn.id===turn.id&&p.turn.status==='completed');
    assert.equal(calls.length,1);
    assert(!/cage_memory|memory_update|local_memory|\/remember/.test(JSON.stringify(calls[0])));
    assert(!existsSync(join(root,'.cage-memory')));
    console.log('PASS no installed plugins, real turn without memory tools, guidance or storage');
  }else if(profilesMode)await profilesTest();
  else {await singleTest();await memoryKeysTest();await editRestartTest();await notificationTest()}
}finally{
  hold?.resolve();ws?.terminate();model.stop(true);
  await stop(app);
  rmSync(root,{recursive:true,force:true});
}
