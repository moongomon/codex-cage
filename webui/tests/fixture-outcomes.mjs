// Only deliberate protocol rejections may become a simulated RPC error.
// A failed assertion, typo or unexpected exception must fail the browser test.
import assert from 'node:assert/strict';

export class ExpectedRejection extends Error {}

export function recordFailure(errors,method,error){
  if(!(error instanceof ExpectedRejection))errors.push(method+' '+(error.stack||String(error)));
  return error.message;
}

// Check cardinality as well as the destination and content of each attempt.
// Ignore unrelated transport fields, but never skip a mismatching target.
export function expectRequests(calls,method,expected,action){
  const rows=calls.filter(c=>c.method===method&&(!action||c.params.action===action));
  const label=[method,action].filter(Boolean).join(' ');
  assert.equal(rows.length,expected.length,label+' attempt count');
  rows.forEach(({params},i)=>{
    for(const [key,value] of Object.entries(expected[i]))
      assert.deepEqual(params[key],value,label+' attempt '+(i+1)+' '+key);
  });
}

// Only the two mock transports import this hook. Change one field on one
// request, before both the simulated backend and the request log see it.
const fault=process.env.CAGE_TEST_RPC_FAULT?JSON.parse(process.env.CAGE_TEST_RPC_FAULT):null;
let injected=false;
export function injectFault(method,params){
  if(!fault||injected||method!==fault.method||fault.action&&params.action!==fault.action)return;
  if(!Object.hasOwn(params,fault.field)||params[fault.field]===fault.value)return;
  params[fault.field]=fault.value;
  injected=true;
  console.log('INJECTED',method,fault.field);
}
