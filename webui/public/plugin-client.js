// Transport never retries writes. The RPC belongs to the selected workstation.
export function pluginTransport(rpc,subscribe){
  return {
    rpc:(method,params,signal)=>rpc(method,params,signal),
    on:(method,listener)=>subscribe(method,listener)
  };
}

export function pluginClient(transport,source){
  const check=ok=>{if(!ok)throw Error('Invalid plugin response')};
  const guard=({id,generation,revision})=>({id,expectedGeneration:generation,expectedRevision:revision,...(source?{source}:{})});
  async function send(action,params,signal=AbortSignal.timeout(35000)){
    const response=await transport.rpc('host/cagePlugins',{apiVersion:1,action,...params},signal);
    check(response?.apiVersion===1&&response.action===action);
    if(action==='catalog')check(Array.isArray(response.entries));
    if(action==='get'||response.snapshot){
      check(response.snapshot?.entry?.id===params.id&&response.snapshot.config?.id===params.id);
    }
    if(params.requestId)check(response.receipt?.requestId===params.requestId&&
      ['committed','pending','rejected','unknown'].includes(response.receipt.outcome));
    if(params.jobId)check(response.job?.jobId===params.jobId);
    return response;
  }
  return {
    catalog:async signal=>(await send('catalog',{},signal)).entries,
    get:async id=>(await send('get',{id})).snapshot,
    configure:(snapshot,config,write)=>send('configure',{...guard(snapshot.entry),config,...write}),
    read:async(entry,operation,input)=>(await send('read',{...guard(entry),operation,input})).output,
    run:(entry,operation,input,write)=>send('run',{...guard(entry),operation,input,...write}),
    receipt:async(id,requestId)=>(await send('receipt',{id,requestId})).receipt,
    job:async(id,jobId)=>(await send('job',{id,jobId})).job,
    onChanged:(id,refresh)=>transport.on('host/cagePlugins/changed',e=>{
      if(e?.apiVersion===1&&e.id===id)refresh();
    })
  };
}
