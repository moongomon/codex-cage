import {fc,check,generated,rules,fault,matrix} from './support.js';
import {TurnQueue} from '../../turn-queue.js';
function setup(start){
  const q=new TurnQueue(start,()=>{});
  q.started({threadId:'x',turn:{id:'a'}});
  return q;
}
const add=(q,text)=>q.change({action:'add',threadId:'x',turnId:'a',input:[{type:'text',text}]});
const done=(q,id='a',status='completed')=>q.completed({threadId:'x',turn:{id,status}});
generated('add, edit, promote and remove against an array model',fc.array(fc.constantFrom('add','edit','remove','up'),{maxLength:20,minLength:1}),ops=>{
  const q=setup(check.fail),expected=[];
  for(const [i,op] of ops.entries()){
    const text='message-'+i;
    if(op==='add'||!expected.length||op==='up'&&expected.length<2){
      add(q,text);expected.push(text);
    }else{
      const id=q.list('x').items.at(-1).id;
      q.change({threadId:'x',action:op,id,text});
      if(op==='remove')expected.pop();
      if(op==='edit')expected[expected.length-1]=text;
      if(op==='up'){const last=expected.pop();expected.splice(expected.length-1,0,last)}
    }
    check.deepEqual(q.list('x').items.map(row=>row.text),expected);
  }
});
rules('delivery is gated by observed turn and success',async()=>{
  for(const [id,status] of matrix(['a','other'],['completed','failed','interrupted'])){
    let count=0;
    const q=setup(async()=>{count++;return {turn:{id:'b'}}});
    add(q,'next');
    await Promise.all([done(q,id,status),done(q,id,status)]);
    check.equal(count,Number(id==='a'&&status==='completed'));
  }
});
fault('transport fails during send, late acceptance reconciles exactly once',async()=>{
  const q=setup(async()=>{throw Error('link down')});
  const first=add(q,'first').items[0];
  add(q,'second');
  await done(q);
  check.equal(q.list('x').items[0].id,first.id);
  for(let i=0;i<2;i++)q.accepted({threadId:'x',turnId:'b',item:{type:'userMessage',clientId:first.id}});
  check.deepEqual(q.list('x').items.map(x=>x.text),['second']);
});
