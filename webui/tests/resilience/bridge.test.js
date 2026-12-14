import {fc,check,generated,rules,fault,matrix} from './support.js';
import {rpcErrorPayload,createBridgeError,bridgeErrorCode} from '../../public/bridge-errors.js';
generated('RPC identifiers and explicit error codes survive JSON',fc.tuple(fc.integer(),fc.string({minLength:1})),([id,text])=>{
  const p=JSON.parse(JSON.stringify(rpcErrorPayload(id,createBridgeError(text,'offline'))));
  check.equal(p.id,id);check.equal(p.code,'offline');check.equal(p.type,'rpc/error');
});
rules('error precedence across native and decoded errors',()=>{
  for(const [msg,code] of matrix(['thread not found','no active turn'],['override','codex_error'])){
    const expected=code==='override'?code:msg.replaceAll(' ','_');
    for(const error of [Error(msg),{message:msg}])check.equal(bridgeErrorCode(Object.assign(error,{code})),expected);
  }
});
fault('dropped or partial error payload has a stable fallback',()=>{
  for(const raw of [null,{},undefined,{message:''}])
    check.deepEqual(rpcErrorPayload(7,raw),{type:'rpc/error',id:7,error:'Codex request failed',code:'codex_error'});
});
