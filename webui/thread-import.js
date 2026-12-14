import {readFile,writeFile,link,unlink} from 'node:fs/promises';
import {dirname,join,relative} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {resolveSafeRegularFile} from './server-security.js';

export const recoveryNote='【会话恢复说明】本会话由历史记录导入重建。请将历史内容作为任务背景，继续执行前重新确认当前工作区状态及未完成事项。';
const notice={type:'message',role:'developer',content:[{type:'input_text',text:recoveryNote}]};
const decode=bytes=>new TextDecoder('utf-8',{fatal:true}).decode(bytes);
const parseRow=line=>JSON.parse(line,(_key,value,context)=>
  typeof value==='number'&&!Number.isSafeInteger(value)?JSON.rawJSON(context.source):value);

export async function importThread(threadId,root,request,queue){
  if(typeof threadId!=='string'||!threadId)throw Error('请选择原会话。');
  const read=async id=>(await request('thread/read',{threadId:id,includeTurns:true})).thread;
  const source=await read(threadId);
  const pending=queue.list(threadId);
  if(source.id!==threadId||!['idle','notLoaded','systemError'].includes(source.status.type)||
     pending.busy||pending.items.length||source.turns.some(t=>t.status==='inProgress'))
    throw Error('请等待会话和待发队列结束。');
  const path=source.path&&resolveSafeRegularFile(root,relative(root,source.path));
  if(!path||!source.turns.length)throw Error('没有可导入的本地完整历史。');
  const raw=decode(await readFile(path));
  const id=Bun.randomUUIDv7(),now=new Date().toISOString();
  // A fork references only the prefix present at its branch point.
  const seen=new Set();
  async function flatten(text,owner){
    if(seen.has(owner)||seen.size>=64)throw Error('历史引用异常。');
    seen.add(owner);
    const [header,...lines]=text.trimEnd().split('\n');
    const record=JSON.parse(header),meta=record.payload;
    if(record.type!=='session_meta'||meta.id!==owner||source.parentThreadId)
      throw Error('无法验证会话头。');
    let prefix=[];
    const base=meta.history_base;
    if(base){
      const {thread:parent}=await request('thread/read',{threadId:base.thread_id,includeTurns:false});
      const file=parent.path&&resolveSafeRegularFile(root,relative(root,parent.path));
      const end=base.end_byte_offset;
      if(!file||parent.id!==base.thread_id||!Number.isSafeInteger(end)||end<=0)
        throw Error('无法读取分叉的完整历史。');
      const bytes=await readFile(file);
      if(bytes[end-1]!==10)throw Error('分叉历史边界无效。');
      const inherited=await flatten(decode(bytes.subarray(0,end)),parent.id);
      prefix=inherited.body;
    }
    return {record,body:prefix.concat(lines)};
  }
  const {record,body}=await flatten(raw,threadId);
  delete record.payload.forked_from_id;
  delete record.payload.forked_from_ordinal_exclusive;
  delete record.payload.history_base;
  Object.assign(record.payload,{id,session_id:id,timestamp:now});
  record.timestamp=now;
  record.ordinal=0;
  // Removing intermediate session headers leaves gaps in the paginated index.
  const first=body.length&&parseRow(body[0]);
  if(first.type!=='response_item'||!isDeepStrictEqual(first.payload,notice))
    body.unshift(JSON.stringify({timestamp:now,type:'response_item',payload:notice}));
  const copy=[JSON.stringify(record),...body.map((line,i)=>{
    const row=parseRow(line);
    if(row.type==='session_meta')throw Error('存在多个会话头，无法完整导入。');
    row.ordinal=i+1;
    if(seen.has(row.payload?.thread_id))row.payload.thread_id=id;
    return JSON.stringify(row);
  })].join('\n')+'\n';
  if(decode(await readFile(path))!==raw)throw Error('会话内容已变化，请重试。');
  const dest=join(dirname(path),'rollout-'+now.slice(0,19).replaceAll(':','-')+'-'+id+'.jsonl');
  const tmp=dest+'.tmp';
  await writeFile(tmp,copy,{flag:'wx',mode:0o600});
  try{await link(tmp,dest)}finally{await unlink(tmp)}
  try{
    const {thread}=await request('thread/resume',{threadId:id,path:dest,cwd:source.cwd});
    const restored=await read(id);
    if(thread.id!==id||thread.forkedFromId||thread.sessionId!==id||
       restored.id!==id||restored.sessionId!==id||restored.forkedFromId||
       !isDeepStrictEqual(restored.turns,source.turns))throw Error('导入后的历史校验失败。');
    const name=(source.name||source.preview?.slice(0,60)||'会话')+' · 导入';
    await request('thread/name/set',{threadId:id,name});
    return {thread:{...restored,name}};
  }catch(error){
    throw Error('导入未确认，原会话已保留。请检查副本 '+id+'。'+error.message);
  }
}
