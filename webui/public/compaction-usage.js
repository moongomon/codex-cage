// Codex reports context usage separately from contextCompaction. Associate
// only live snapshots inside the same item, never later unrelated generation.
export function compactionUsage(render){
  let open;
  const count=usage=>{
    const n=usage?.last?.totalTokens;
    return Number.isSafeInteger(n)&&n>=0?n:null;
  };
  return {
    reset(){open=null},
    start(row,thread,turn,usage){
      if(!thread||!turn||open?.row===row)return;
      open={row,thread,turn,before:count(usage),after:null};
    },
    update({threadId,turnId,tokenUsage}){
      if(open&&threadId===open.thread&&turnId===open.turn)open.after=count(tokenUsage);
    },
    finish(row,status){
      if(!open||open.row!==row)return;
      const {before,after}=open;
      open=null;
      if(status==='completed'&&before!==null&&after!==null)render(row,before,after);
    }
  };
}
