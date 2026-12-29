// Only display data can survive navigation. Paging, edit permissions and
// delivery targets must come from the next confirmed read.
export class RecentHistory {
  entries=new Map();
  units=0;
  constructor(count=12,total=16_000_000,item=8_000_000){
    this.count=count;
    this.total=total;
    this.item=Math.min(item,total);
  }
  get(key){return this.entries.get(key)}
  delete(key){
    this.units-=this.get(key)?.data.length||0;
    this.entries.delete(key);
  }
  clear(){this.entries.clear();this.units=0}
  save(key,turns,earlier){
    this.delete(key);
    if(!turns?.length||this.count<=0)return;
    let data=JSON.stringify(turns);
    if(data.length>this.item){
      // A large earlier page shouldn't evict an otherwise usable tail.
      if(turns.length<=20)return;
      data=JSON.stringify(turns.slice(-20));
      if(data.length>this.item)return;
      earlier=true;
    }
    while(this.entries.size>=this.count||this.units+data.length>this.total)
      this.delete(this.entries.keys().next().value);
    this.units+=data.length;
    this.entries.set(key,{data,earlier});
  }
}

// Share only overlapping navigation reads. Retire the reference on writes,
// disconnects and permission changes without cancelling an actual delivery.
export class PendingReads {
  requests=new Map();
  clear(){this.requests.clear()}
  invalidate(id){
    for(const [key,entry] of this.requests)if(entry.id===id)this.requests.delete(key);
  }
  read(key,load,id,now=performance.now()){
    const previous=this.requests.get(key);
    if(previous&&now-previous.started<3000)return previous.promise;
    const promise=load().finally(()=>{
      if(this.requests.get(key)?.promise===promise)this.requests.delete(key);
    });
    if(this.requests.size>=12)this.requests.delete(this.requests.keys().next().value);
    this.requests.set(key,{started:now,promise,id});
    return promise;
  }
}

// An unchanged prefix can keep its DOM and any expanded tool details.
// Replacements, deletions and reordering use the normal snapshot renderer.
export function appendedTurns(previous,next){
  if(!previous.length||next.length<=previous.length)return null;
  if(JSON.stringify(previous)!==JSON.stringify(next.slice(0,previous.length)))return null;
  return next.slice(previous.length);
}
