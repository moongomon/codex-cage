// Replay deltas against the exact inputs used by each task. Applying deltas
// directly on top of siblings can lose a chmod on delete or silently grant a
// downstream task permission to overwrite a branch it never saw.
export async function restorePatches({parts,previous,git,load,apply}){
  const oid=async(...args)=>(await git(...args)).toString().trim();
  const base={tree:await oid('write-tree'),commit:await oid('rev-parse','HEAD')};
  if(!parts.length&&!previous)return base.tree;
  const nodes=new Map(),merges=new Map();
  const conflict=token=>Object.assign(Error('Patch conflict'),{reason:'conflict',conflict:token});

  // Git computes merge bases from this temporary DAG in the disposable
  // checkout. No refs move. Distinct task IDs keep identical trees on
  // independent branches distinct even when created in the same second.
  async function snapshot(tree,parents,label){
    const commit=await oid('-c','user.name=Room','-c','user.email=room@example.invalid',
      'commit-tree',tree,...parents.flatMap(p=>['-p',p.commit]),'-m',label);
    return {tree,commit};
  }
  async function combine(ids){
    if(!ids.length)return base;
    const covered=new Set(ids.flatMap(id=>nodes.get(id).inputs));
    // Only merge branch tips. A superseded intermediate version may
    // conflict with a peer even when their final versions agree.
    const tips=ids.filter(id=>!covered.has(id));
    let result=nodes.get(tips[0]);
    for(const id of tips.slice(1)){
      const right=nodes.get(id),key=result.commit+':'+right.commit;
      if(!merges.has(key)){
        let tree;
        try{tree=await oid('merge-tree','--write-tree','--no-messages',result.commit,right.commit)}
        catch(e){if(e.exitCode===1)throw conflict(id);throw e}
        merges.set(key,await snapshot(tree,[result,right],'Temporary integration'));
      }
      result=merges.get(key);
    }
    return result;
  }
  async function restore(part){
    const patch=await load(part);
    const inputs=part.inputs??[...nodes.keys()]; // pre-graph linear deliveries
    if(!Array.isArray(inputs)||new Set(inputs).size!==inputs.length||inputs.some(id=>!nodes.has(id))||
        nodes.has(part.token))throw Object.assign(Error('Invalid patch ancestry'),{reason:'artifact'});
    const parent=await combine(inputs);
    await git('read-tree',parent.tree);
    try{await apply(patch)}catch{throw conflict(part.token)}
    const node=await snapshot(await oid('write-tree'),[parent],part.token);
    nodes.set(part.token,{...node,inputs});
  }
  for(const part of parts)await restore(part);
  const source=await combine([...nodes.keys()]);
  if(previous)await restore(previous);
  const result=previous?await combine([...nodes.keys()]):source;
  // Cached application leaves the checkout untouched. Restore the baseline
  // index before materializing the final tree in one operation.
  await git('read-tree',base.tree);
  await git('read-tree','--reset','-u',result.tree);
  return source.tree;
}
