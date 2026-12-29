import {isSupervisorMessage,supervisorLabel} from './message-source.js';
import {translate} from './i18n.js';
import {ui,uiList} from './ui-values.js';
import {liveKey,liveListener} from './live-panel.js';
import {button,dialogHeader,node,row,field,group,choice,skeleton} from './panel-kit.js';

const names={timeline:'会话时间线',queue:'原生待发记录',attachments:'会话附件记录',owners:'附件关联会话',metadata:'回合元数据'};
const methods={timeline:'thread/timeline/list',queue:'thread/queue/list',attachments:'thread/attachment/list',owners:'thread/attachmentOwner/list',metadata:'thread/metadata/list'};
const identity=({attachmentType,identityKey})=>({attachmentType,identityKey});
export function attachmentInput(type,key,raw){
  if(!type.trim()||!key.trim())throw Error('请填写类型和标识');
  let payload;
  try{payload=JSON.parse(raw)}catch{throw Error('请填写有效的 JSON')}
  return {attachmentType:type.trim(),identityKey:key.trim(),payload};
}
export function editable(entry){
  return entry.input?.length===1&&entry.input[0].type==='text'&&!entry.input[0].text_elements?.length&&!entry.input[0].textElements?.length;
}
export async function recordPage(rpc,threadId,view,cursor,attachment){
  const scope=view==='owners'?identity(attachment):{threadId};
  const page=await rpc(methods[view],{...scope,cursor,limit:20});
  if(!Array.isArray(page.data))throw Error('返回记录无效');
  return page;
}
export async function reorder(rpc,threadId,id,step){
  const ids=[],seen=new Set(),unique=new Set();
  let cursor;
  do{
    const page=await recordPage(rpc,threadId,'queue',cursor);
    for(const item of page.data){
      if(!item.id||unique.has(item.id))throw Error('队列已变化，请刷新');
      unique.add(item.id);
      ids.push(item.id);
    }
    cursor=page.nextCursor;
    if(cursor&&seen.has(cursor))throw Error('分页游标重复');
    seen.add(cursor);
  }while(cursor);
  const index=ids.indexOf(id),target=index+step;
  if(index<0||![-1,1].includes(step))throw Error('找不到待发记录');
  if(target<0||target>=ids.length)return;
  [ids[index],ids[target]]=[ids[target],ids[index]];
  await rpc('thread/queue/reorder',{threadId,queuedSubmissionIds:ids});
}

const activityTypes=new Map(Object.entries({
  turnStarted:'回合开始',turnCompleted:'回合结束',userMessage:'用户消息',agentMessage:'助手回复',
  commandExecution:'执行命令',fileChange:'文件变更',mcpToolCall:'MCP 调用',plan:'计划',
  collabAgentToolCall:'协作',webSearch:'网页搜索',realtime:'实时对话',reasoning:'推理摘要'
}));
function timelineFields(entry,source){
  const item=entry.item,type=item?.type||entry.type;
  const summary=item?.type==='mcpToolCall'?[item.server,item.tool].filter(Boolean).join(' / '):
    item?.type==='commandExecution'?item.command:['agentMessage','plan'].includes(item?.type)?item.text:null;
  const preview=typeof summary==='string'?summary.slice(0,120).replace(/\s+/g,' ').trim()+(summary.length>120?'…':''):'';
  return [entry.position,isSupervisorMessage(item)?source():activityTypes.get(type)||type,entry.status??item?.status,
    entry.durationMs!=null?entry.durationMs+' ms':'',preview].filter(v=>v!=null&&v!=='');
}
export function timelineLabel(entry){
  return timelineFields(entry,()=>translate('Supervisor',globalThis.document?.documentElement.lang||'zh-CN')).join(' ');
}

export function showRecords(thread,rpc,initial){
  const dialog=node('dialog',null,'item-reader');
  const threadId=thread.id;
  document.body.append(dialog);
  const off=liveListener('thread/queue/changed',p=>{
    if(p.threadId===threadId&&initial==='queue'){
      const status=dialog.querySelector('[role=status]');
      if(status)status.textContent='原生队列已变化，请刷新核对。';
    }
  });
  dialog.onclose=()=>{off();dialog.remove()};
  dialog.showModal();
  let generation=0;
  async function load(view,path=[],attachment=null,notice=''){
    const version=++generation;
    const current=()=>version===generation&&dialog.open;
    const title=dialogHeader(dialog,thread.activityTitle?'子任务活动':names[view]);
    const message=node('p',notice);
    message.setAttribute('role','status');
    const body=node('section');body.append(skeleton('读取中…','compact'));
    dialog.replaceChildren(title,message,body);
    if(thread.activityTitle)title.after(node('p',thread.activityTitle,'task-activity-title'));
    const refresh=()=>load(view,path,attachment);
    async function mutate(fn){
      if(!current()||body.inert)return;
      body.inert=true;
      message.textContent='正在保存…';
      try{
        const result=await fn();
        if(result?.thread?.id===threadId){
          thread.gitInfo=result.thread.gitInfo;thread.projectId=result.thread.projectId;
        }
        if(current())await load(view,[],attachment,result?.outcome==='existing'?'该附件已存在，原内容保持不变':result?.turnId?'已启动回合':view==='queue'&&result?.id?'已提交，可能已自动执行。':'已刷新');
      }catch(error){
        if(current()){
          message.replaceChildren(ui`${error.message}。如遇断线，请先刷新核对。`);
          body.inert=false;
        }
      }
    }
    const write=(method,p)=>mutate(()=>rpc(method,{threadId,...p}));
    try{
      const page=await recordPage(rpc,threadId,view,path.at(-1),attachment);
      if(!current())return;
      body.replaceChildren(button('刷新',refresh));
      if(view==='owners')body.append(button('返回附件',()=>load('attachments')));
      if(view==='attachments'){
        const type=field('附件类型'),key=field('唯一标识'),json=field('JSON 内容','{}','textarea');
        body.append(node('p','此处管理结构化记录。移除记录不会删除上传文件。'),
          group('添加附件记录',type,key,json,button('保存附件',()=>write('thread/attachment/add',attachmentInput(type.value,key.value,json.value)))));
      }
      if(view==='metadata'){
        const target=choice('记录字段',[['branch','Git 分支'],['sha','提交哈希'],['originUrl','HTTPS 仓库地址']]);
        const value=field('记录值');
        const fill=()=>{value.value=target.value==='originUrl'?'':thread.gitInfo?.[target.value]||''};
        target.onchange=fill;fill();
        const projects=node('div');
        async function projectPage(cursor){
          const data=await rpc('host/nativeProjects',{cursor});
          if(!current())return;
          const select=choice('原生项目',[['','移除项目关联'],...data.data.map(r=>[r.id,r.name+' '+r.id])]);
          projects.replaceChildren(select,button('更新项目关联',()=>{
            if(confirm('修改原生项目关联？工作目录保持不变。'))return write('thread/metadata/update',{projectId:select.value});
          }));
          if(data.nextCursor&&data.nextCursor!==cursor)projects.append(button('更多项目',()=>projectPage(data.nextCursor)));
        }
        body.append(node('p','仅修改会话记录，不操作 Git 或移动文件。已有仓库地址不会预填。'),
          group('修改 Git 记录',target,value,row(button('更新记录',()=>{
            if(!value.value.trim())throw Error('请输入记录值或使用清除操作');
            return write('thread/metadata/update',{gitInfo:{[target.value]:value.value.trim()}});
          }),button('清除所选字段',()=>{
            if(confirm('清除 '+target.selectedOptions[0].text+' 记录？'))return write('thread/metadata/update',{gitInfo:{[target.value]:null}});
          }))),group('原生项目关联',node('p',thread.projectId||'未关联'),button('列出已有项目',()=>projectPage()),projects));
        if(page.unavailableTurnIds?.length)body.append(node('p',ui`元数据暂不可用 ${uiList(page.unavailableTurnIds)}`));
      }
      if(view==='queue'){
        const text=field('原生待发文本','','textarea'),clientId=liveKey();
        body.append(node('p','Codex 可能在入队后立即执行或在当前回合结束后自动执行，沿用会话设置。请勿与输入框待发队列重复提交。'),
          group('添加原生消息',text,button('确认入队',()=>{
            if(!text.value.trim())throw Error('请输入消息');
            if(confirm('提交到 Codex 原生队列并允许自动执行？不附加 WebUI 的单轮参数和记忆上下文。'))return write('host/nativeQueue',{action:'add',clientId,text:text.value,confirmed:true});
          })));
      }
      if(!page.data.length)body.append(node('p','本页暂无记录'));
      for(const entry of page.data){
        if(view==='timeline'){
          const details=group(uiList(timelineFields(entry,supervisorLabel)));
          details.ontoggle=()=>{
            if(details.open&&details.childElementCount===1)details.append(node('pre',JSON.stringify(entry,null,2)));
          };
          body.append(details);
        }else if(view==='owners'){
          body.append(node('p',ui`${entry.archived?'已归档':'当前'} ${entry.threadId}`));
        }else if(view==='attachments'){
          body.append(group(ui`${entry.attachmentType} ${entry.identityKey}`,node('pre',JSON.stringify(entry.payload,null,2)),
            row(button('查看关联会话',()=>load('owners',[],entry)),button('移除',()=>{
              if(confirm('从当前会话移除附件记录 '+entry.identityKey+'？'))return write('thread/attachment/remove',identity(entry));
            }))));
        }else if(view==='metadata'){
          body.append(group(ui`${entry.turnId} ${entry.record?.type||entry.firstSeenOrdinal}`,node('pre',JSON.stringify(entry,null,2))));
        }else{
          const actions=row(...[-1,1].map(step=>button(step<0?'上移':'下移',()=>mutate(()=>reorder(rpc,threadId,entry.id,step)))));
          if(editable(entry))actions.append(button('编辑',()=>{
            const text=prompt('修改原生待发文本',entry.input[0].text);
            if(text?.trim()&&text!==entry.input[0].text)return write('thread/queue/update',{
              queuedSubmissionId:entry.id,input:[{...entry.input[0],text}],
              responsesapiClientMetadata:entry.responsesapiClientMetadata
            });
          }));
          actions.append(button('启动此条',()=>{
            if(confirm('启动这条原生队列消息？如果已自动启动，请刷新核对。'))return write('host/nativeQueue',{action:'start',queuedSubmissionId:entry.id,confirmed:true});
          }));
          actions.append(button('删除',()=>{
            if(confirm('删除这条原生待发记录？'))return write('thread/queue/delete',{queuedSubmissionId:entry.id});
          }));
          body.append(group(entry.input?.[0]?.text?.slice(0,90)||entry.id,node('pre',JSON.stringify(entry.input,null,2)),actions));
        }
      }
      const footer=node('footer');
      if(path.length)footer.append(button('上一页',()=>load(view,path.slice(0,-1),attachment)));
      footer.append(node('span',ui`第 ${path.length+1} 页`));
      if(page.nextCursor)footer.append(path.includes(page.nextCursor)?node('span','分页游标重复'):
        button('下一页',()=>load(view,[...path,page.nextCursor],attachment)));
      body.append(footer);
    }catch(error){
      if(current())body.replaceChildren(error.message,button('重试',refresh),button('返回首页',()=>load(initial)));
    }
  }
  void load(initial);
}
