import {test,expect} from 'bun:test';
import {QueueGuard,nativeProjects,metadataPatch} from '../native-records.js';
import {isAllowedBrowserRpcMethod} from '../server-security.js';
test('only user-selected native projects and Git fields reach the stored metadata',async()=>{
  const patch={threadId:'x',projectId:'',gitInfo:{branch:null,sha:'a'.repeat(40),originUrl:'https://example.invalid/repo'}};
  expect(metadataPatch(patch)).toEqual(patch);
  for(const [invalid,reason] of [
    [{daybreakEnabled:true},/无效的元数据/],
    [{gitInfo:{originUrl:'https://user:secret@example.invalid/'}},/HTTPS 仓库地址/],
    [{gitInfo:{sha:'x'}},/完整提交哈希/],
    [{gitInfo:{branch:'a b'}},/核对 Git 字段/],
    [{gitInfo:{admin:true}},/不支持的 Git 字段/],
    [{projectId:123},/项目 ID/]
  ])expect(()=>metadataPatch({threadId:'x',...invalid})).toThrow(reason);
  const result=await nativeProjects(async()=>({data:[{id:'example',name:'Demo',metadata:{token:'secret'}}]}));
  expect(result.data).toEqual([{id:'example',name:'Demo'}]);
  for(const m of ['thread/queue/add','thread/queue/start','project/list'])expect(isAllowedBrowserRpcMethod(m)).toBe(false);
});
test('new native entries are plain text only, never trigger a second manual start',async()=>{
  const requests=[];
  const api=new QueueGuard(async(m,p)=>{
    requests.push([m,p]);
    if(m==='thread/read')return {thread:{id:'t',status:{type:'idle'}}};
    if(m==='thread/queue/add')return {queuedSubmission:{id:'n'}};
    if(m==='thread/queue/start')return {turn:{id:'turn'}};
  },{list:()=>({items:[]})});
  const params={threadId:'t',action:'add',text:'hello',clientId:crypto.randomUUID(),confirmed:true,input:[{type:'invalid'}]};
  expect(await api.change('host/nativeQueue',params)).toEqual({id:'n'});
  expect(requests.map(r=>r[0])).toEqual(['thread/read','thread/queue/add']);
  expect(requests[1][1].input).toEqual([{type:'text',text:'hello',text_elements:[]}]);
  expect(await api.change('host/nativeQueue',{...params,action:'start',queuedSubmissionId:'n'})).toEqual({turnId:'turn'});
});
