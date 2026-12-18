// Bound in-flight work, including jobs whose callers already fell back.
// Late replies only release capacity. They never trigger a second delivery.
export class BackgroundRecall {
  constructor(home,url,budget=220){
    this.home=home;
    this.url=url;
    this.budget=budget;
    this.pending=new Map();
    this.sequence=0;
  }
  close(){
    clearTimeout(this.idle);
    const worker=this.worker;
    this.worker=null;
    worker?.terminate();
    for(const job of this.pending.values()){
      clearTimeout(job.timer);
      clearTimeout(job.watchdog);
      job.resolve(null);
    }
    this.pending.clear();
  }
  run(request,generation){
    if(this.pending.size>=4)return null;
    clearTimeout(this.idle);
    if(!this.worker){
      const worker=this.worker=new Worker(this.url);
      worker.unref();
      worker.onmessage=({data:{id,rows,filling}})=>{
        const job=this.pending.get(id);
        if(!job)return;
        clearTimeout(job.timer);
        job.resolve(rows);
        // Keep counting unfinished cache work against the queue limit.
        if(filling)return;
        this.pending.delete(id);
        clearTimeout(job.watchdog);
        if(!this.pending.size)this.idle=setTimeout(()=>this.close(),130000).unref();
      };
      worker.onerror=()=>{if(this.worker===worker)this.close()};
    }
    const id=++this.sequence,job=Promise.withResolvers();
    // Avoid paying the entire deadline repeatedly during cold starts.
    // Keep the work queued so the cache still advances after fallback.
    const stalled=[...this.pending.values()].some(previous=>previous.late);
    job.timer=setTimeout(()=>{
      job.late=true;
      job.resolve(null);
    },stalled?Math.min(25,this.budget):this.budget);
    job.watchdog=setTimeout(()=>this.close(),15000);
    job.watchdog.unref();
    this.pending.set(id,job);
    try{this.worker.postMessage({home:this.home,id,request,generation})}
    catch{this.close()}
    return job.promise;
  }
}
