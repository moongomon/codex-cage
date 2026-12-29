import {check,fc,generated,rules,fault,matrix,temporary} from './support.js';
import {traverse} from '../state-graph.js';
import {readdirSync,readFileSync,writeFileSync,statSync} from 'node:fs';
import {join} from 'node:path';
import {extractThread,visibleRows,rankMessages,withPrior} from '../../thread-extract.js';
import {localSelection} from '../../public/extract-filter.js';

const user=text=>({type:'userMessage',content:[{type:'text',text}]});
const turn=text=>({items:[user(text),{type:'agentMessage',text:'answer '+text}]});
const original=[turn('apple'),turn('plum'),turn('apple update')];

generated('inserting irrelevant turns and unsafe items preserves exact order and selected originals',
  fc.array(fc.tuple(fc.boolean(),fc.string({maxLength:80})),{maxLength:80}),async parts=>{
    const turns=parts.map(([hit,text],i)=>({items:[user((hit?'pineapple':'blueberry')+' '+i),
      {type:'commandExecution',text:'pineapple'},{type:'agentMessage',text:'reply '+i+' '+text.replace(/pineapple/gi,'')}] }));
    const rows=visibleRows(turns);
    const expected=parts.flatMap(([hit],i)=>hit?[2*i,2*i+1]:[]);
    check.deepEqual([...localSelection(rows,'pineapple')],expected);
    check.equal(rows.length,parts.length*2);
    if(!expected.length)return;
    const split=Math.floor(rows.length/4);
    const preview=await withPrior({action:'preview'},turns.slice(0,split),()=>({rows:visibleRows(turns.slice(split))}));
    check.deepEqual(preview.rows,rows);
    const p=await withPrior({...preview,action:'create',selected:expected},turns.slice(0,split),p=>p);
    check.deepEqual([...p.prior,...p.selected.map(i=>rows[i+split*2])],expected.map(i=>rows[i]));
  });

rules('activity, message type, attachment and empty text projected by role in all combinations',()=>{
  let count=0;
  for(const [status,type,text,attached] of matrix(['completed','interrupted','inProgress','failed'],
    ['userMessage','agentMessage','reasoning','other'],['ok','  ',''],[true,false])){
    const item={...user(text),type,text};
    if(attached)item.content.push({type:'localImage',path:'private'});
    const rows=visibleRows([{status,items:[item]}]);
    const role=type==='userMessage'?'user':type==='agentMessage'?'assistant':null;
    check.deepEqual(rows,status!=='inProgress'&&text==='ok'&&role?[{group:0,text,role}]:[]);
    count++;
  }
  check.equal(count,96);
});

async function fixture(root){
  const path=join(root,'source.jsonl');
  const source={path,id:'source',ephemeral:false,cwd:'/workspace/example',turns:structuredClone(original)};
  const header=JSON.stringify({type:'session_meta',payload:{id:source.id,history_base:'private',base_instructions:'private'}})+'\n';
  writeFileSync(path,header);
  const files=()=>readdirSync(root).filter(n=>n!== 'source.jsonl');
  const state={files,source,writes:[],live:true};
  const request=async(method,{threadId:id})=>{
    if(method==='thread/read'&&id===source.id)return {thread:source};
    state.writes.push(method);
    if(method===state.fail)throw Error('lost reply');
    return {thread:{id,cwd:source.cwd,sessionId:id,turns:[original[0],original[2]]}};
  };
  const run=p=>extractThread({threadId:source.id,...p},{root,request,current:()=>state.live,redaction:state.guard});
  const preview=await run({action:'preview'});
  check.deepEqual(files(),[]);
  state.create=patch=>run({...preview,action:'create',selected:[0,1,4,5],goal:'apple',...patch});
  state.verify=()=>{
    check.equal(readFileSync(path,'utf8'),header);
    check.equal(files().length,1);
    const dest=join(root,files()[0]);
    check.equal(statSync(dest).mode&0o777,0o600);
    const data=readFileSync(dest,'utf8');
    check(!data.includes('private')&&!data.includes('plum'));
    check(data.includes('apple update'));
    const records=data.trim().split('\n').map(JSON.parse);
    check.deepEqual(records.map(r=>r.ordinal),records.map((_,i)=>i));
    check.deepEqual(records.filter(r=>r.type==='response_item'&&r.payload.role!=='developer').map(r=>r.payload.content[0].text),
      ['apple','answer apple','apple update','answer apple update']);
  };
  return state;
}

fault('concurrent confirmations, timeouts after publication and repeated reopen do not overwrite history',async()=>{
  for(const fail of [null,'thread/resume','thread/read','thread/name/set'])await temporary(async root=>{
    const s=await fixture(root);
    s.fail=fail;
    const results=await Promise.allSettled([s.create(),s.create()]);
    check.equal(results.filter(r=>r.status==='fulfilled').length,fail?0:1);
    check.equal(s.writes.filter(m=>m==='thread/resume').length,1);
    s.verify();
    s.fail=null;
    for(let i=0;i<2;i++)await check.rejects(s.create(),/unconfirmed/);
    check.equal(s.writes.filter(m=>m==='thread/resume').length,1);
    s.verify();
  });
});

fault('stale preview, invalid selections and protection revoked after staging publish nothing',()=>temporary(async root=>{
  const s=await fixture(root);
  for(const selected of [[],[-1],[1,1],[1,0],[1.5],[6],['0'],null])await check.rejects(s.create({selected}));
  s.source.turns.reverse();
  await check.rejects(s.create(),/changed/);
  s.source.turns.reverse();
  let calls=0;
  s.guard={route:'api',prepare:p=>p,dispatched:p=>{
    if(++calls===2)throw Error('policy changed');
    return JSON.stringify(p);
  }};
  await check.rejects(s.create(),/policy/);
  check.equal(calls,2);
  check.deepEqual(s.files(),[]);
  check.deepEqual(s.writes,[]);
  s.guard=null;
  await s.create();
  s.verify();
}));

fault('temporary selection timeout and disconnect close the reviewer without sending again',async()=>{
  for(const fail of ['timeout','disconnect']){
    const actions=[],controller=new AbortController();
    const temporary={change:async p=>{
      actions.push(p.action);
      if(p.action==='open')return {key:'temp'};
      if(p.action==='send'){
        if(fail==='disconnect')throw Error('disconnect');
        controller.abort();
        return {busy:true};
      }
    }};
    await check.rejects(rankMessages({goal:'apple',rows:visibleRows(original)},temporary,controller.signal));
    check.deepEqual(actions,['open','send','close']);
  }
});

rules('graph: preview, disconnect, publication, unknown receipt and reconnect with adjacent actions',async()=>{
  // A detached UI cannot confirm. A lost creation receipt is reconciled by
  // reading the durable file, never by issuing a second creation.
  const transitions={ready:{lose:'unknown',confirm:'done',disconnect:'offline'},offline:{reopen:'ready'},
    unknown:{reopen:'done'},done:{}};
  await traverse('ready',Object.keys(transitions),['lose','confirm','disconnect','reopen','invalid'],async(trace,step)=>{
    await temporary(async root=>{
      const s=await fixture(root);
      let state='ready';
      for(const action of trace){
        const from=state;
        state=transitions[from][action]||from;
        if(action==='disconnect')s.live=false;
        if(action==='reopen')s.live=true;
        if(action==='invalid')await check.rejects(s.create({selected:[]}));
        if(['confirm','lose'].includes(action)){
          s.fail=action==='lose'?'thread/name/set':null;
          if(from==='ready'&&action==='confirm')await s.create();
          else await check.rejects(s.create());
        }
        if(['unknown','done'].includes(state))s.verify();
        else check.deepEqual(s.files(),[]);
        check.equal(s.writes.filter(m=>m==='thread/resume').length,s.files().length);
        step({from,action,to:state});
      }
    });
  },{pairs:true});
});
