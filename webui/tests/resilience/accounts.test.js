import {fc,check,generated,rules,fault,matrix} from './support.js';
import {accountPath,preferenceKey} from '../../public/account-routing.js';
import {profileRoute,workerRpc} from '../../account-hub.js';
generated('account route round trip preserves query and target',fc.integer({min:1,max:999999}),n=>{
  const id='profile-'+n,path='/api/health?cursor='+n;
  const route=profileRoute(new Map([[id,{id}]]),new URL(accountPath(path,id),'http://localhost'));
  check.equal(route.profile.id,id);check.equal(route.path,path);
});
rules('shared vs per-account preferences',()=>{
  for(const [id,key] of matrix(['home','work'],['draft','sidebar','codex-webui-model','codex-webui-effort:model','codex-webui-review-preferences'])){
    const scoped=['draft','sidebar'].includes(key);
    check.equal(preferenceKey(key,id),scoped?'cage:'+id+':'+key:key);
  }
});
fault('worker outage and truncated response followed by a healthy response',async()=>{
  const replies=[new Response(null,{status:503}),new Response('{'),Response.json({type:'rpc/result',result:{ok:true}})];
  const server=Bun.serve({hostname:'127.0.0.1',port:0,fetch:()=>replies.shift()});
  try{
    const read=()=>workerRpc({host:'127.0.0.1',port:server.port,secret:'fixture'},'thread/list',{});
    await check.rejects(read(),/工作站/);
    await check.rejects(read());
    check.deepEqual(await read(),{ok:true});
  }finally{server.stop(true)}
});
