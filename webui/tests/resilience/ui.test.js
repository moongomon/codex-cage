import {fc,check,generated,rules,fault,matrix} from './support.js';
import {panelLayout} from '../../public/panel-resize.js';
import {resource} from '../../public/standard-controls.js';
generated('desktop panels preserve chat minimum width',fc.tuple(fc.integer({min:920,max:4000}),fc.integer(),fc.integer()),([w,left,right])=>{
  const r=panelLayout(w,{left,right},{open:true});
  check.ok(r.left.width>=200&&r.right.width>=280&&w-r.left.width-r.right.width>=440);
});
rules('latest request wins regardless of response order or failure',async()=>{
  for(const [reverse,oldFails,newFails] of matrix([true,false],[true,false],[true,false])){
    const r=resource(),gates=[Promise.withResolvers(),Promise.withResolvers()];
    const calls=gates.map((g,i)=>r.load(i,()=>g.promise));
    for(const i of reverse?[1,0]:[0,1]){
      if(i?newFails:oldFails)gates[i].reject(Error('offline'));else gates[i].resolve(i);
      await calls[i];
    }
    check.equal(r.state.value.key,1);
    check.equal(r.state.value.phase,newFails?'error':'ready');
  }
});
fault('stale content retained during outage then updated',async()=>{
  const r=resource();
  r.publish('x',0);
  await r.load('x',()=>{throw Error('offline')});
  check.equal(r.state.value.phase,'stale');
  check.equal(r.state.value.value,0);
  await r.load('x',()=>42);
  check.equal(r.state.value.value,42);
});
