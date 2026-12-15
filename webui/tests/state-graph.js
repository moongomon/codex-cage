import assert from 'node:assert/strict';

// One shortest prefix per abstract state. Each outgoing edge runs against a
// fresh fixture, including self-loops and edges into already explored states.
// The expected state is supplied by the test, never inferred from the SUT.
export async function traverse(initial,states,actions,replay,{pairs=false}={}){
  const paths=new Map([[initial,[]]]);
  let edges=0;
  const transitions=new Map();
  for(const [source,prefix] of paths){
    for(const action of actions){
      const trace=[...prefix,action];
      let index=0,state=initial;
      try{
        await replay(trace,step=>{
          if(index===prefix.length)assert.equal(state,source);
          assert.equal(trace[index++],step.action);
          assert.equal(step.from,state);
          assert.ok(states.includes(step.to),'undeclared state '+step.to);
          state=step.to;
        });
        assert.equal(index,trace.length,'unverified step');
        transitions.set(JSON.stringify([source,action]),state);
        if(!paths.has(state))paths.set(state,trace);
        edges++;
      }catch(e){throw Error('Trace '+trace.join(' → ')+': '+e.message,{cause:e})}
    }
  }
  assert.deepEqual(new Set(paths.keys()),new Set(states),'unreachable state');
  assert.equal(edges,states.length*actions.length);
  // Optional adjacent-edge coverage: detect hidden state after self-loops,
  // retries and merged paths, without enumerating arbitrary long traces.
  if(!pairs)return;
  for(const prefix of paths.values())for(const first of actions)for(const second of actions){
    const trace=[...prefix,first,second];
    let current=initial,index=0;
    try{
      await replay(trace,({action,from,to})=>{
        assert.equal(trace[index++],action);
        assert.equal(from,current);
        current=transitions.get(JSON.stringify([from,action]));
        assert.equal(to,current);
      });
      assert.equal(index,trace.length);
    }catch(e){throw Error('Trace '+trace.join(' → ')+': '+e.message,{cause:e})}
  }
}
