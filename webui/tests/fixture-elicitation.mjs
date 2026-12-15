// Local stdio peer for native-workbench.mjs. No network or persistent state.
import {createInterface} from 'node:readline';
const send=payload=>console.log(JSON.stringify({jsonrpc:'2.0',...payload}));
const pending=new Map();
let seq=0;
for await(const line of createInterface({input:process.stdin})){
  const {method,params,id,result,error}=JSON.parse(line);
  if(id==null)continue;
  if(method==='initialize'){
    send({id,result:{protocolVersion:params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'fixture',version:'1.0'}}});
  }else if(method==='tools/list'){
    send({id,result:{tools:[{name:'ask',description:'Local fixture question',inputSchema:{type:'object',properties:{}}}]}});
  }else if(method==='tools/call'&&params.name==='ask'){
    pending.set(++seq,id);
    send({id:seq,method:'elicitation/create',params:{mode:'form',message:'Fixture question',requestedSchema:{
      type:'object',properties:{count:{type:'integer',minimum:1}},required:['count']
    }}});
  }else if(!method&&pending.has(id)){
    send({id:pending.get(id),result:{isError:!!error,content:[{type:'text',text:JSON.stringify(result||error)}]}});
    pending.delete(id);
  }else if(method)send({id,error:{code:-32601,message:'Not supported'}});
}
