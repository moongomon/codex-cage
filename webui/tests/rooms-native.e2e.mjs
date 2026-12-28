// Real Codex CLI, temporary repository and local Responses endpoint. No account or credentials.
import {mkdtempSync,rmSync,mkdirSync,writeFileSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID,randomBytes} from 'node:crypto';
import {createServer} from 'node:net';
import {once} from 'node:events';
import {pluginClient,pluginTransport} from '../public/plugin-client.js';
import assert from 'node:assert/strict';
import {change,claim,createRoom,finish} from '../plugins/rooms/workflow.js';
import {RoomsHost} from '../plugins/rooms/host.js';
import {assignment,execute} from '../plugins/rooms/executor.js';

const home=mkdtempSync(join(tmpdir(),'rooms-native-')),project=join(home,'repo');
const calls=[],children=[];
let rejection;
const probes=[];
const probe=Bun.serve({hostname:'127.0.0.1',port:0,fetch(req){
  probes.push(new URL(req.url).pathname);
  return new Response('ok');
}});
async function launch(extra){
  const socket=createServer().listen(0,'127.0.0.1');await once(socket,'listening');
  const port=socket.address().port;socket.close();await once(socket,'close');
  const proc=Bun.spawn([process.execPath,'server.ts'],{cwd:join(import.meta.dir,'..'),
    env:{...process.env,HOST:'127.0.0.1',PORT:String(port),CODEX_WEBUI_CWD:project,...extra},
    stdout:'ignore',stderr:'inherit'});
  children.push(proc);
  for(let i=0;i<400&&proc.exitCode==null;i++){
    try{
      const url='http://127.0.0.1:'+port;
      const gateway=!!extra.CAGE_PROFILES;
      const response=await fetch(url+(gateway?'/api/auth/status':'/api/health'),
        {headers:{authorization:'Bearer '+(extra.CODEX_WEBUI_ACCESS_TOKEN||extra.CODEX_WEBUI_PASSWORD)}});
      if(response.ok&&(gateway||(await response.json()).codex))return port;
    }catch{}
    await Bun.sleep(100);
  }
  throw Error('Fixture failed to start');
}
const model=Bun.serve({hostname:'127.0.0.1',port:0,async fetch(req){
  if(new URL(req.url).pathname!=='/v1/responses')return new Response('unknown',{status:404});
  const body=await req.json();
  calls.push(body);
  if(rejection){
    const error=rejection;
    rejection=null;
    return Response.json({error},{status:429});
  }
  const id='resp_'+calls.length;
  const text=JSON.stringify({decision:'pass',text:'Checked fixture'});
  const tool=!body.input.some(i=>i.type==='function_call_output');
  const role=name=>body.input.some(i=>JSON.stringify(i).includes('You are the '+name+' member'));
  const checkNetwork=`python3 -c 'import http.client; c=http.client.HTTPConnection("127.0.0.1",${probe.port},timeout=3); c.request("GET","/${calls.length}"); assert c.getresponse().read()==b"ok"'`;
  const cmd=checkNetwork+' && '+(role('catalog')?'printf catalog-change > catalog.txt':
    role('cart')?'printf cart-change > cart.txt':
    role('lead')?'cat catalog.txt cart.txt':role('writer')?'pwd':role('develop')?
    "printf 'replacement\\n' > sample.txt":role('test')?"cat sample.txt && printf verified > sample.test":role('verify')?"cat sample.txt sample.test":"cat sample.txt");
  const item=tool?{type:'function_call',id:'fc_'+calls.length,call_id:'call_'+calls.length,
    name:'exec_command',arguments:JSON.stringify({cmd,login:false}),status:'completed'}:
    {id:'msg_'+calls.length,type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text}]};
  const stream=[
    {type:'response.created',response:{id,status:'in_progress'}},
    {type:'response.output_item.added',output_index:0,item:{...item,status:'in_progress',content:[]}},
    ...(tool?[]:[{type:'response.output_text.delta',item_id:item.id,output_index:0,content_index:0,delta:text}]),
    {type:'response.output_item.done',output_index:0,item},
    {type:'response.completed',response:{id,status:'completed',output:[item],usage:{input_tokens:10,output_tokens:2,total_tokens:12}}}
  ].map(obj=>'event: '+obj.type+'\ndata: '+JSON.stringify(obj)+'\n\n').join('');
  return new Response(stream,{headers:{'Content-Type':'text/event-stream'}});
}});
try{
  const path=process.env.PATH;
  for(const key of Object.keys(process.env))delete process.env[key];
  Object.assign(process.env,{PATH:path,HOME:home,CODEX_HOME:join(home,'.codex'),NO_PROXY:'127.0.0.1,localhost',HTTPS_PROXY:'http://127.0.0.1:1',HTTP_PROXY:'http://127.0.0.1:1'});
  mkdirSync(project);mkdirSync(process.env.CODEX_HOME);
  const git=(...args)=>assert.equal(Bun.spawnSync(['git',...args],{cwd:project,env:{PATH:path,HOME:home,GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1'}}).exitCode,0);
  git('init','-q');writeFileSync(join(project,'sample.txt'),'original\n');
  git('add','.');git('-c','user.name=Fixture','-c','user.email=test@example.invalid','commit','-qm','initial');
  const flags=['-c','model_provider="fixture"','-c','model_providers.fixture={name="Local fixture",wire_api="responses",requires_openai_auth=false,base_url="http://127.0.0.1:'+model.port+'/v1",request_max_retries=0,stream_max_retries=0}'];
  // Point both workers at the local synthetic model even when exec intentionally
  // ignores user configuration. Keep auth, browser and model data in the fixture.
  const binary=Bun.which('codex',{PATH:path});
  assert(binary);
  const quote=s=>"'"+s.replaceAll("'","'\\''")+"'";
  writeFileSync(join(home,'codex'),'#!/bin/sh\nexec '+quote(binary)+' '+flags.map(quote).join(' ')+' "$@"\n',{mode:0o700});
  process.env.PATH=home+':'+path;
  const profiles=[];
  for(const id of ['one','two']){
    const secret=randomBytes(32).toString('hex'),dir=join(home,id);mkdirSync(dir);
    const port=await launch({CODEX_HOME:dir,CAGE_ACCOUNT_WORKER:'true',CODEX_WEBUI_ACCESS_TOKEN:secret});
    profiles.push({id,name:id,port,host:'127.0.0.1',secret,shared:true});
  }
  const password=randomUUID(),gateway=await launch({CAGE_PROFILES:JSON.stringify(profiles),CODEX_WEBUI_PASSWORD:password});
  const client=owner=>pluginClient(pluginTransport(async(method,params)=>{
    const response=await fetch('http://127.0.0.1:'+gateway+'/_profiles/'+owner+'/api/rpc',{
      method:'POST',headers:{authorization:'Bearer '+password,'content-type':'application/json'},
      body:JSON.stringify({id:1,method,params})});
    const reply=await response.json();
    assert.equal(reply.type,'rpc/result',reply.error);
    return reply.result;
  }));
  const api=client('one'),other=client('two');
  const entry=(await api.catalog()).find(e=>e.id==='cage.rooms');
  assert(entry);
  const models=await api.read(entry,'models',{account:'two'});
  assert(models.some(m=>m.model==='gpt-5.5'&&m.efforts.includes('high')));
  assert.equal(calls.length,0);
  const write=(action,input)=>api.run(entry,action,input,{confirmed:true,requestId:randomUUID()});
  const rejected=await write('create',{title:'Invalid',project:home,goal:'Check project',members:{a:{name:'A'}},tasks:[]});
  assert.equal(rejected.receipt.outcome,'rejected');
  assert.equal(rejected.receipt.error,'project_parent');
  assert.deepEqual((await api.read(entry,'list',{})).rooms,[]);
  assert.equal(calls.length,0);
  const {output}=await write('create',{title:'Room',project,goal:'Replace sample text',members:
    Object.fromEntries(['plan','develop','test','verify'].map((role,i)=>[role,{account:i%2?'two':'one',model:'gpt-5.5',effort:'high'}]))});
  await write('start',output);
  let room;
  for(let i=0;i<600;i++){
    room=await api.read(entry,'room',{id:output.id});
    if(!['running','queued'].includes(room.status))break;
    await Bun.sleep(100);
  }
  assert.equal(room.status,'review',JSON.stringify(room.history));
  assert.deepEqual(room.history.map(h=>h.role),['plan','develop','test','verify']);
  for(const item of room.history)assert.equal(item.commands.at(-1)?.exit,0);
  assert.equal(readFileSync(join(project,'sample.txt'),'utf8'),'original\n');
  for(const i of [5,7])assert.match(JSON.stringify(calls[i].input.filter(i=>i.type==='function_call_output')),/replacement/);
  assert.match(JSON.stringify(calls[7].input.filter(i=>i.type==='function_call_output')),/verified/);
  assert.equal(room.history[2].artifact.parent,room.history[1].artifact.sha);
  assert(calls.every(c=>c.text.format.schema.properties.decision));
  const peer=(await other.get('cage.rooms')).entry;
  assert.deepEqual((await other.read(peer,'list',{})).rooms,[]);
  assert.equal(calls.length,8);
  assert.equal(probes.length,4,'All four roles must reach the isolated endpoint');
  assert(calls.every(body=>body.reasoning?.effort==='high'));
  assert(!calls.some(c=>JSON.stringify(c.tools??[]).includes('cage_memory')));
  const candidate=room.history[1].artifact;
  const patch=join(home,'.cage-room-'+candidate.token,'candidate.patch');
  writeFileSync(patch,'changed');
  await assert.rejects(execute({project,base:room.base,candidate,run:{token:randomUUID(),role:'test'}},
    {browseRoots:[home],home},AbortSignal.timeout(5000)),{reason:'artifact'});
  async function executeRoom(input){
    const {output}=await write('create',input);
    await write('start',output);
    for(let i=0;i<600;i++){
      const state=await api.read(entry,'room',{id:output.id});
      if(!['running','queued'].includes(state.status))return state;
      await Bun.sleep(100);
    }
    assert.fail('Timed out waiting for room');
  }
  const parallel=await executeRoom({title:'Store',project,goal:'Implement two independent features',parallelism:2,budget:3,
    members:{catalog:{name:'Catalog',account:'two'},cart:{name:'Cart',account:'one'},lead:{name:'Acceptance',account:'one'}},
    tasks:[{id:'search',member:'catalog',title:'Search',access:'write'},
      {id:'basket',member:'cart',title:'Basket',access:'write'},
      {id:'review',member:'lead',title:'Review both',dependsOn:['basket','search'],evidence:true}]});
  assert.equal(parallel.status,'review',JSON.stringify(parallel.history));
  assert.equal(parallel.attempts,3);
  const merged=parallel.history.at(-1);
  assert.equal(merged.token,parallel.combined);
  assert.deepEqual(merged.artifact.inputs,[parallel.results.search,parallel.results.basket]);
  for(const feature of ['catalog','cart']){
    assert.equal(readFileSync(join(merged.workspace,feature+'.txt'),'utf8'),feature+'-change');
    assert(!await Bun.file(join(project,feature+'.txt')).exists());
  }
  assert.equal(calls.length,14);
  assert.match(JSON.stringify(calls.at(-1).input.filter(i=>i.type==='function_call_output')),/catalog-changecart-change/);
  const textOnly=await executeRoom({title:'Text',goal:'Summarize the conversation',
    members:{writer:{name:'Author',account:'two'}},tasks:[{id:'draft',member:'writer',title:'Draft'}]});
  assert.equal(textOnly.status,'review',JSON.stringify(textOnly.history));
  assert.equal(textOnly.base,'conversation');
  assert.equal(textOnly.history[0].workspace,undefined);
  assert.equal(calls.length,16);
  assert(!calls.some(c=>JSON.stringify(c.tools??[]).includes('cage_memory')));
  assert.deepEqual((await other.read(peer,'list',{})).rooms,[]);
  // Long multilingual assignments must fit the authenticated worker transport.
  // Build the state locally so only the final turn runs the fixture CLI.
  const tasks=Array.from({length:24},(_,i)=>({id:'t'+i,member:'writer',title:'步骤'+i,dependsOn:i?['t'+(i-1)]:[]}));
  const large=createRoom({title:'产品',goal:'详'.repeat(8000),tasks,members:{writer:{name:'校对'}},budget:24},['one'],'one');
  const act=(op,x)=>change(large,op,{id:large.id,version:large.version,...x});
  for(const t of tasks)act('revise',{task:t.id,text:t.id+'订'.repeat(3996)});
  act('start');
  for(let i=0;i<23;i++){
    claim(large,i);
    finish(large,large.run.token,{decision:'pass',text:'测'.repeat(2000),base:'conversation',
      commands:Array(3).fill({command:'检'.repeat(200),exit:0})});
  }
  claim(large,23);
  const worker=profiles[0];
  const post=body=>fetch('http://127.0.0.1:'+worker.port+'/internal/cage-job',{
    method:'POST',headers:{authorization:'Bearer '+worker.secret,'content-type':'application/json'},body});
  const body=JSON.stringify({id:'cage.rooms',job:assignment(large)});
  assert(Buffer.byteLength(body)>512000);
  const reply=await post(body);
  assert.equal(reply.status,200);
  assert.equal((await reply.json()).decision,'pass');
  const prompt=JSON.stringify(calls.at(-1).input);
  for(const t of tasks)assert(prompt.includes(t.id+'订'.repeat(3996)));
  assert(prompt.includes('校对'));
  assert.equal((await post(' '.repeat(2*1024*1024)+body)).status,503);
  assert.equal(calls.length,18);
  assert.equal(probes.length,9);
  const restricted=await executeRoom({title:'Restricted',goal:'Check network',project,executionAccess:'sandbox',
    members:{writer:{name:'Author',account:'two'}},tasks:[{id:'test',member:'writer',title:'Probe',evidence:true}]});
  assert.equal(restricted.status,'blocked');
  assert.equal(restricted.error,'evidence');
  assert.equal(probes.length,9);
  // Exercise both real worker endpoints with synthetic quota readings.
  // The second worker must be able to open the same token's write checkout.
  let clock=0;
  const coordinator=new RoomsHost({clock:()=>clock,home:join(home,'dispatch'),codexHome:home,browseRoots:[home],
    hub:new Map(profiles.map(p=>[p.id,p])),manual:true,call:async(p,method)=>method==='model/list'?
      {data:[{model:'gpt-5.5',supportedReasoningEfforts:[{reasoningEffort:'high'}]}]}:{signedIn:true,usage:{rateLimits:{
        primary:{windowDurationMins:300,usedPercent:p.id==='one'?0:40},
        secondary:{windowDurationMins:10080,usedPercent:0}}}}});
  try{
    const request=(operation,input)=>coordinator.rpc({id:'cage.rooms',apiVersion:1,operation,input,
      expectedRevision:'1',expectedGeneration:coordinator.snapshot('one').entry.generation,
      ...(operation==='room'?{action:'read'}:{action:'run',confirmed:true,requestId:randomUUID()})},'one');
    for(const limited of [false,true]){
      rejection=limited?{type:'usage_limit_reached',code:'usage_limit_reached',message:'Usage limit',plan_type:'plus',resets_in_seconds:180}:
        {type:'rate_limit_error',message:'slow down'};
      clock+=60000;
      const before=calls.length;
      const created=(await request('create',{title:'Routing',goal:'Apply change',project,budget:1,
        members:{develop:{name:'Builder',model:'gpt-5.5',effort:'high'}},tasks:[{id:'build',title:'Build',member:'develop',access:'write'}]})).output;
      request('start',created);coordinator.tick();
      const read=()=>request('room',{id:created.id}).output;
      assert.equal(read().run.account,undefined);
      for(let i=0;i<400&&read().status==='running';i++)await Bun.sleep(100);
      const result=read();
      assert.equal(result.attempts,1);
      assert.equal(result.history.length,1);
      assert.equal(result.status,limited?'review':'blocked',JSON.stringify(result.history));
      assert.equal(result.history[0].account,limited?'two':'one');
      assert.equal(calls.length-before,limited?3:1);
      assert(calls.slice(before).every(body=>body.reasoning?.effort==='high'));
      if(limited)assert.equal(readFileSync(join(result.history[0].workspace,'sample.txt'),'utf8'),'replacement\n');
      assert.equal(readFileSync(join(project,'sample.txt'),'utf8'),'original\n');
    }
  }finally{coordinator.close()}
  assert.equal(probes.length,10,'Successful failover must also have network access');
  console.log('Rooms passed with real workers, parallel handoff, quota failover and ordinary 429 isolation');
}finally{
  for(const child of children.reverse()){
    child.kill('SIGTERM');
    const timer=setTimeout(()=>child.kill('SIGKILL'),6000);await child.exited;clearTimeout(timer);
  }
  probe.stop(true);model.stop(true);rmSync(home,{recursive:true,force:true});
}
