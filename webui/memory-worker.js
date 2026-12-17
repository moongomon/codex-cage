// The WebUI owns the delivery deadline. The worker may finish a late cache
// fill, but cannot deliver context directly to Codex or change a user note.
import {LocalMemory} from './local-memory.js';
import {encode} from './memory-encoder.js';
// The foreground has its own short deadline. Give a CPU-starved encoder
// time to finish warming up and populate the next request's cache.
const backgroundEncode=texts=>encode(texts,12000);
let store;
self.onmessage=async({data:{home,id,request,generation}})=>{
  try{
    store??=new LocalMemory(home,backgroundEncode);
    const current=()=>!!store.db.query(`SELECT 1 FROM preferences JOIN recall_clock USING(id)
      JOIN settings USING(id) WHERE provider='builtin' AND enabled=1 AND generation=?`).get(generation);
    if(!request)generation=store.db.query('SELECT generation FROM recall_clock WHERE id=1').get()?.generation;
    if(!current())return postMessage({id,rows:[]});
    if(!request){
      if(store.db.query('SELECT 1 FROM notes WHERE enabled=1 LIMIT 1').get())await backgroundEncode(['warmup']);
      return postMessage({id,rows:[]});
    }
    const rows=await store.recall(request,current,items=>postMessage({id,rows:items,filling:true}));
    postMessage({id,rows});
  }catch{postMessage({id,rows:null})}
};
