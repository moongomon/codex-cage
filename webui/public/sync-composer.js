// Each open owns a single live read result. Never use a preview for routing.
// Newer gateways can verify the writer while history is still loading.
export function openingDraft(id,owner,view){
  const controller=new AbortController();
  let resolve;
  const loaded=new Promise(done=>{resolve=done});
  return {id,owner,view,loaded,signal:controller.signal,writes:0,
    finish(result){
      if(!result)controller.abort();
      resolve(result);
    }
  };
}

export async function composeTarget(opening,shared,rpc){
  const {id,owner}=opening;
  const signal=AbortSignal.any([opening.signal,AbortSignal.timeout(30000)]);
  signal.throwIfAborted();
  let result;
  try{
    result=shared
      ?await rpc('cage/compose',{threadId:id,owner},signal)
      :await rpc('thread/read',{threadId:id,includeTurns:false},signal);
  }catch(error){
    if(!shared||!(error.code==='method_not_found'||/unknown method|method not found/i.test(error.message)))throw error;
  }
  signal.throwIfAborted();
  if(shared&&!result?.thread){
    // Older gateways must confirm via the original read. A denial or
    // transport error from either endpoint must not trigger a second send.
    result=await Promise.race([opening.loaded,new Promise(resolve=>{
      signal.addEventListener('abort',()=>resolve(null),{once:true});
    })]);
  }
  const thread=result?.thread;
  if(!thread?.id||!thread.cwd||(thread.id!==id&&(!shared||thread.cageRoot!==id))||
     (shared&&!thread.cageOwner))return null;
  return {thread,turnId:result.turnId};
}
