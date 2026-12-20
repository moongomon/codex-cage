// The caller supplies a server-authorized scope and only displayable snapshots.
// No tickets, authorization decisions or live UI objects are restored from disk.
const databaseName='cage-conversation-cache';
const storeName='snapshots';
const signalKey='cage:conversation-invalidation';
const generationKey='cage:conversation-generation';
const limits={maxBytes:64*1024*1024,maxEntries:96,maxItemBytes:8*1024*1024,ttl:7*86400000};
const valid=(key,max=2048)=>typeof key==='string'&&key.length>0&&key.length<=max;
const nonce=()=>Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-');
const generation=()=>{try{return localStorage.getItem(generationKey)||''}catch{return ''}};

// Small metadata record in the same read/write transaction as the payloads.
// Read order controls eviction. Issue order, never completion time, governs writes.
export class ConversationIndex {
  constructor(state,marker,now=Date.now(),policy=limits){
    this.now=now;
    this.policy=policy;
    this.removed=[];
    const good=state&&state.marker===marker&&valid(state.session)&&Number.isSafeInteger(state.issued)
      &&Number.isSafeInteger(state.floor)&&state.floor>=0&&state.issued>=state.floor
      &&Array.isArray(state.rows)&&state.rows.length<=policy.maxEntries
      &&state.rows.every(r=>valid(r?.key,128*1024)&&Number.isSafeInteger(r.bytes)&&r.bytes>0&&r.bytes<=policy.maxItemBytes
        &&Number.isSafeInteger(r.saved)&&Number.isSafeInteger(r.seq)&&r.seq>0&&r.seq<=state.issued);
    const intact=good&&new Set(state.rows.map(r=>r.key)).size===state.rows.length
      &&state.rows.reduce((bytes,r)=>bytes+r.bytes,0)<=policy.maxBytes;
    this.reset=!intact;
    this.state=intact?state:{session:nonce(),marker,issued:0,floor:0,rows:[]};
    this.bytes=0;
    for(const row of this.state.rows)this.bytes+=row.bytes;
    for(const row of [...this.state.rows]){
      if(row.saved>now||now-row.saved>=policy.ttl)this.drop(row);
    }
  }
  begin(){
    return {session:this.state.session,seq:++this.state.issued};
  }
  drop(row,replacing=false){
    this.state.rows.splice(this.state.rows.indexOf(row),1);
    this.removed.push(row.key);
    this.bytes-=row.bytes;
    // Bound the old-write barrier even after payload eviction.
    if(!replacing)this.state.floor=Math.max(this.state.floor,row.seq);
  }
  invalidate(keys){
    this.state.floor=this.state.issued;
    for(const row of [...this.state.rows])if(keys.includes(row.key))this.drop(row);
  }
  find(key){
    const rows=this.state.rows,index=rows.findIndex(r=>r.key===key);
    if(index<0)return null;
    const [row]=rows.splice(index,1);
    rows.push(row);
    return row;
  }
  put(key,bytes,ticket){
    const {rows,session,floor,issued}=this.state;
    const old=rows.find(r=>r.key===key);
    if(ticket?.session!==session||!Number.isSafeInteger(ticket.seq)||ticket.seq<=floor||ticket.seq>issued
      ||(old&&old.seq>=ticket.seq))return false;
    if(old)this.drop(old,true);
    if(!Number.isSafeInteger(bytes)||bytes<=0||bytes>Math.min(this.policy.maxItemBytes,this.policy.maxBytes)){
      this.state.floor=Math.max(this.state.floor,ticket.seq);
      return false;
    }
    while(rows.length>=this.policy.maxEntries||this.bytes+bytes>this.policy.maxBytes)this.drop(rows[0]);
    this.bytes+=bytes;
    rows.push({key,bytes,saved:this.now,seq:ticket.seq});
    return true;
  }
}

let connection;
function database(){
  if(connection)return connection;
  const opening=new Promise((resolve,reject)=>{
    const request=indexedDB.open(databaseName,1);
    const timer=setTimeout(()=>fail(),1500);
    let stopped=false;
    function fail(){
      clearTimeout(timer);
      stopped=true;
      reject(Error('Cache unavailable'));
    }
    request.onblocked=request.onerror=fail;
    request.onupgradeneeded=()=>{
      if(stopped){request.transaction.abort();return}
      request.result.createObjectStore(storeName).createIndex('refs','refs',{multiEntry:true});
    };
    request.onsuccess=()=>{
      clearTimeout(timer);
      const db=request.result;
      if(stopped){db.close();return}
      db.onclose=db.onversionchange=()=>{
        if(connection===opening)connection=null;
        db.close();
      };
      resolve(db);
    };
  });
  connection=opening;
  opening.catch(()=>{if(connection===opening)connection=null});
  return opening;
}

// Keep all requests in the active IDB callback and only acknowledge on commit.
// Reads touch the metadata but only deserialize the requested payload.
async function transaction(action){
  const db=await database();
  return new Promise((resolve,reject)=>{
    const tx=db.transaction(storeName,'readwrite'),store=tx.objectStore(storeName);
    let result;
    const fail=()=>{
      clearTimeout(timer);
      try{tx.abort()}catch{}
      reject(Error('Cache transaction failed'));
    };
    const timer=setTimeout(fail,1500);
    tx.onabort=fail;
    tx.oncomplete=()=>{clearTimeout(timer);resolve(result)};
    function receive(request,callback){
      request.onsuccess=()=>{try{callback(request.result)}catch{fail()}};
    }
    receive(store.get(''),state=>{
      const index=new ConversationIndex(state,generation());
      if(index.reset)store.clear();
      function done(value){
        for(const key of index.removed)store.delete(key);
        store.put(index.state,'');
        result=value;
      }
      action(index,store,done,receive);
    });
  });
}

let channel,revision=0,revoked=0;
const listeners=new Set();
function subscribe(){
  if(channel)return;
  function receive(id){
    if(id!==null&&(!valid(id?.id)||!valid(id?.scope,16384)))return;
    revision++;
    if(id===null)revoked++;
    for(const listener of listeners)listener(id);
  }
  try{
    channel=new BroadcastChannel(databaseName);
    channel.onmessage=event=>receive(event.data);
  }catch{
    // Older WebViews only support storage events. Never retain a deleted id.
    globalThis.addEventListener?.('storage',event=>{
      if(event.key===signalKey&&event.newValue)receive(JSON.parse(event.newValue));
    });
    channel={postMessage(id){
      localStorage.setItem(signalKey,JSON.stringify(id));
      localStorage.removeItem(signalKey);
    }};
  }
}
function notify(id){
  subscribe();
  try{channel.postMessage(id)}catch{}
}

export async function clearConversationCache(){
  revision++;
  revoked++;
  // Change a separate, non-sensitive marker first. If the transaction is
  // aborted (e.g. navigation on logout), the next open also purges old rows.
  try{localStorage.setItem(generationKey,nonce())}catch{}
  let cleared=false;
  try{
    cleared=await transaction((index,store,done)=>{
      store.clear();
      index.state={session:nonce(),marker:generation(),issued:0,floor:0,rows:[]};
      done(true);
    });
  }catch{}
  notify(null);
  return cleared;
}

function references(kind,value){
  const rows=kind==='list'?(Array.isArray(value)?value:value?.data):[value];
  if(!Array.isArray(rows)||rows.length>4096||kind==='thread'&&!Array.isArray(value?.turns))return null;
  const refs=new Set();
  for(const row of rows){
    if(!valid(row?.id))return null;
    refs.add(row.id);
    if(row.cageRoot){
      if(!valid(row.cageRoot))return null;
      refs.add(row.cageRoot);
    }
  }
  return [...refs];
}

export function conversationCache({scope,onInvalidate}={}){
  const marker=generation(),start=revoked,tickets=new WeakMap();
  let closed=!valid(scope,16384),session,hits=0,misses=0,errors=0,readMs=null;
  const current=()=>!closed&&start===revoked&&marker===generation();
  const listener=event=>{
    if(event===null||event.scope===scope)onInvalidate(event?.id??null);
  };
  if(!closed&&typeof onInvalidate==='function'){
    listeners.add(listener);
    subscribe();
  }
  function close(){
    closed=true;
    listeners.delete(listener);
  }
  async function run(fallback,action){
    if(!current())return fallback;
    try{
      const result=await transaction((index,store,done,receive)=>{
        session??=index.state.session;
        if(session!==index.state.session)close();
        if(!current())return done(fallback);
        action(index,store,done,receive);
      });
      return current()?result:fallback;
    }catch{
      errors++;
      return fallback;
    }
  }
  function begin(){
    const ticket={};
    tickets.set(ticket,run(null,(index,store,done)=>done(index.begin())));
    return ticket;
  }
  async function put(kind,id,value,ticket,privateThreads=[]){
    if(!current()||!valid(id)||!tickets.has(ticket))return false;
    const key=JSON.stringify([scope,kind,id]);
    let text,bytes=0,refs;
    try{
      refs=references(kind,value);
      if(!refs)return false;
      text=JSON.stringify(value);
      if(text.length<=limits.maxItemBytes)bytes=new TextEncoder().encode(text).length;
    }catch{return false}
    const issued=await tickets.get(ticket);
    if(!issued)return false;
    return run(false,(index,store,done)=>{
      const accepted=index.put(key,bytes,issued);
      if(accepted){
        if(kind==='thread'){
          index.find(key).shared=value.cageShared===true;
        }else if(privateThreads.length){
          const keys=new Set(privateThreads.map(id=>JSON.stringify([scope,'thread',id])));
          for(const row of [...index.state.rows]){
            if(row.shared&&row.seq<issued.seq&&keys.has(row.key)){
              index.drop(row);
              index.state.floor=Math.max(index.state.floor,issued.seq-1);
            }
          }
        }
      }
      done(accepted);
      if(accepted)store.put({text,refs},key);
    });
  }
  async function get(kind,id){
    const started=performance.now(),before=revision;
    const key=valid(id)?JSON.stringify([scope,kind,id]):null;
    let value=key&&await run(null,(index,store,done,receive)=>{
      const row=index.find(key);
      if(!row)return done(null);
      receive(store.get(key),record=>{
        let data;
        try{
          if(typeof record?.text==='string'&&record.text.length<=row.bytes)data=JSON.parse(record.text);
        }catch{}
        if(references(kind,data))return done(data);
        index.drop(row);
        done(null);
      });
    });
    if(before!==revision)value=null;
    readMs=performance.now()-started;
    if(value===null)misses++;else hits++;
    return value;
  }
  async function remove(id){
    if(!valid(id)||!current())return false;
    revision++;
    const ok=await run(false,(index,store,done,receive)=>{
      receive(store.index('refs').getAllKeys(id),keys=>{
        index.invalidate(keys.filter(key=>typeof key==='string'&&key.startsWith('['+JSON.stringify(scope)+',')));
        done(true);
      });
    });
    if(ok)notify({scope,id});
    else if(current())await clearConversationCache();
    return ok;
  }
  async function stats(){
    const usage=await run(null,(index,store,done)=>done({bytes:index.bytes,entries:index.state.rows.length}));
    return {hits,misses,errors,readMs,hitRate:hits+misses?hits/(hits+misses):null,available:!!usage,
      bytes:0,entries:0,...usage,maxBytes:limits.maxBytes,maxEntries:limits.maxEntries};
  }
  return {begin,remove,clear:clearConversationCache,close,stats,
    getList:id=>get('list',id),getThread:id=>get('thread',id),
    putList:(id,value,ticket,privateThreads)=>put('list',id,value,ticket,privateThreads),
    putThread:(id,value,ticket)=>put('thread',id,value,ticket)};
}
