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
import {assignment,execute} from '../plugins/rooms/executor.js';

const home=mkdtempSync(join(tmpdir(),'rooms-native-')),project=join(home,'repo');
const calls=[],children=[];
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
  const id='resp_'+calls.length;
  const text=JSON.stringify({decision:'pass',text:'Checked fixture'});
  const tool=!body.input.some(i=>i.type==='function_call_output');
  const role=name=>body.input.some(i=>JSON.stringify(i).includes('You are the '+name+' member'));
  const cmd=role('catalog')?'printf catalog-change > catalog.txt':
    role('cart')?'printf cart-change > cart.txt':
    role('lead')?'cat catalog.txt cart.txt':role('writer')?'pwd':role('develop')?
    "printf 'replacement\\n' > sample.txt":role('test')?"cat sample.txt && printf verified > sample.test":role('verify')?"cat sample.txt sample.test":"cat sample.txt";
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
  const write=(action,input)=>api.run(entry,action,input,{confirmed:true,requestId:randomUUID()});
  const {output}=await write('create',{title:'Room',project,goal:'Replace sample text',members:
    Object.fromEntries(['plan','develop','test','verify'].map((role,i)=>[role,{account:i%2?'two':'one',model:'gpt-5.5'}]))});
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
    members:{catalog:{name:'Catalog',account:'two'},cart:{name:'Cart'},lead:{name:'Acceptance'}},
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
  console.log('Rooms passed with two workers, nine CLI turns, parallel features, integrated output and long multilingual handoff');
}finally{
  for(const child of children.reverse()){
    child.kill('SIGTERM');
    const timer=setTimeout(()=>child.kill('SIGKILL'),6000);await child.exited;clearTimeout(timer);
  }
  model.stop(true);rmSync(home,{recursive:true,force:true});
}
