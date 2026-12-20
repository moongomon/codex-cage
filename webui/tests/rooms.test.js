import {test} from 'bun:test';
import check from 'node:assert/strict';
import {claim,createRoom,change,finish} from '../plugins/rooms/workflow.js';
import {assignment,quotaRejection} from '../plugins/rooms/executor.js';

const phases=['plan','develop','test','verify'];
const data={title:'Fixture',goal:'A new feature',project:'/workspace/project'};
const report=(decision='pass')=>({decision,text:'Report',base:'a'.repeat(40),commands:[{command:'check',exit:0}]});
function fresh(extra={}){
  return createRoom({...data,...extra},['local'],'local');
}

test('four member handoff pins the candidate, invalidates stale verdicts and preserves discussion prompts',()=>{
  const room=fresh(),act=(op,input)=>change(room,op,{id:room.id,version:room.version,...input});
  const question='specific question '+'a'.repeat(3900);
  act('message',{text:question,target:'test'});
  for(let i=0;i<9;i++)act('message',{text:'later note'});
  claim(room,1);
  check.equal(assignment(room).question,question);
  finish(room,room.run.token,report());
  check.deepEqual(room.results,{});
  act('start');
  for(const role of phases){
    claim(room,1);
    check.equal(room.run.role,role);
    if(role==='test'||role==='verify')check.equal(assignment(room).candidate.token,room.results.develop);
    finish(room,room.run.token,{...report(role==='verify'?'rework':'pass'),
      artifact:role==='develop'?{token:room.run.token}:undefined});
  }
  const obsolete=room.history.at(-1).token;
  check.equal(room.stage,'develop');
  check.deepEqual(Object.keys(room.results),['plan']);
  claim(room,2);
  check.equal(assignment(room).candidate.token,room.previous);
  check.throws(()=>finish(room,obsolete,report()),{code:'plugin_stale'});
  check.equal(room.status,'running');
});


test('a rejected retry preserves the failure and exhausted budget',()=>{
  const r=fresh({members:{person:{name:'A'}},tasks:[{id:'read',member:'person',title:'Read'}],budget:1});
  const op=action=>change(r,action,{id:r.id,version:0});
  op('start');claim(r,1);finish(r,r.run.token,{error:'execution'});
  const before=structuredClone(r);
  check.throws(()=>op('retry'),{code:'plugin_invalid'});
  check.deepEqual(r,before);
  op('extend');op('retry');claim(r,2);
  check.equal(r.attempts,2);
});

test('graph: every avatar pair reserves explicit choices and rejects collisions',()=>{
  for(let a=0;a<24;a++)for(let b=0;b<24;b++){
    const members={a:{name:'Alpha',avatar:a},c:{name:'Gamma'},b:{name:'Beta',avatar:b}};
    const make=()=>fresh({members,tasks:[]});
    if(a===b){check.throws(make,{code:'plugin_invalid'});continue}
    const team=make().members;
    check.equal(team.a.avatar,a);
    check.equal(team.b.avatar,b);
    check.equal(new Set(Object.values(team).map(m=>m.avatar)).size,3);
    check.equal(members.c.avatar,undefined);
  }
  for(const avatar of [-1,24,1.5,'1',null,{},false])
    check.throws(()=>fresh({members:{a:{name:'Alpha',avatar}},tasks:[]}),{code:'plugin_invalid'});
});

test('only a terminal quota rejection before any work permits automatic room redelivery',()=>{
  const limited={message:'You’ve hit your usage limit. Try again later.'};
  const failed={type:'turn.failed',error:limited};
  const stream=(...events)=>events.map(e=>JSON.stringify(e)).join('\n');
  const prefix=[{type:'thread.started'},{type:'turn.started'},{type:'error',...limited}];
  check(quotaRejection(stream(...prefix,failed)));
  check(quotaRejection(stream({type:'turn.failed',error:{code:'usage_limit_reached'}})));
  for(const event of [{type:'item.started'},{type:'item.completed',item:{type:'command_execution'}},
    {type:'turn.completed'},{type:'error',message:'HTTP 429'},failed,null]){
    check.equal(quotaRejection(stream(...prefix,event,failed)),false);
  }
  for(const output of [stream(...prefix),stream(failed)+'\n{','',stream({type:'turn.failed',error:{message:'HTTP 429'}})])
    check.equal(quotaRejection(output),false);
  const room=fresh({members:{develop:{account:'local'}}});
  check.equal(room.members.plan.account,'');
  check.equal(room.members.develop.account,'local');
});
