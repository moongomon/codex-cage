import {ui,uiValue,uiList} from './ui-values.js';
import {accounts,accountPath} from './account-routing.js';
import {node,row,choice,button,field,group,labeled,autoRefresh,controlModel,resource,showState} from './panel-kit.js';

const snapshots=new Map();
export async function renderSchedules(rows,rpc,cwd,open,context={}){
  const list=node('div',null,'tool-stack extension-list');
  const current=accounts?.current||{id:'',name:'当前账号'};
  const profiles=accounts?.profiles||[current];
  const account=choice('执行账号',profiles.map(p=>[p.id,p.name]),current.id);
  const inbox=node('div',null,'tool-stack'),jobs=node('div',null,'tool-stack');
  const zone=node('small'),model=choice('任务模型',[['','默认模型']]),effort=choice('思考强度',[['','默认强度']]);
  const date=field('执行日期','','date'),time=field('执行时间','09:00','time');
  const frequency=choice('执行频率',[['daily','每天'],['once','一次'],['weekly','每周']]);
  const weekday=choice('星期','日一二三四五六'.split('').map((d,i)=>[String(i),'周'+d]));
  const worktree=field('使用独立工作树','','checkbox');
  const text=field('任务内容','','textarea');
  const schedule=node('div',null,'tool-stack');
  const notice=node('small');notice.setAttribute('role','status');
  let version=0,pending=false,shown;
  const feedback=node('small');
  const data=resource();
  const keyFor=owner=>JSON.stringify([owner,cwd]);
  const modelStatus=node('small');
  const dateField=labeled(date),dayField=labeled(weekday);
  const sync=()=>{dateField.hidden=frequency.value!=='once';dayField.hidden=frequency.value!=='weekly'};
  controlModel(frequency).subscribe(sync);
  async function call(owner,method,params){
    if(owner===current.id)return rpc(method,params);
    const response=await fetch(accountPath('/api/rpc',owner),{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({id:1,method,params})});
    if(!response.ok)throw Error('账号不可用');
    const reply=await response.json();
    if(reply.type!=='rpc/result')throw Error(reply.error||'加载失败');
    return reply.result;
  }
  data.state.subscribe(snapshot=>{
    const owner=account.value;
    if(!list.isConnected||snapshot.key!==keyFor(owner))return;
    showState(feedback,snapshot);
    feedback.hidden=!feedback.textContent;
    if(!snapshot.hasValue){
      shown=null;jobs.replaceChildren();inbox.replaceChildren();zone.textContent='';
      return;
    }
    const result=snapshot.value;
    if(snapshot.phase==='ready'){
      snapshots.delete(snapshot.key);
      snapshots.set(snapshot.key,result);
      if(snapshots.size>8)snapshots.delete(snapshots.keys().next().value);
    }
    if(shown===result)return;
    shown=result;
    draw(result,owner);
  });
  async function refresh(action={action:'list'}){
    const owner=account.value,ticket=++version,key=keyFor(owner);
    pending=true;
    try{
      if(action.action==='list'){
        if(snapshots.has(key)&&data.state.value.key!==key)data.publish(key,snapshots.get(key));
        await data.load(key,async()=>{
          const result=await call(owner,'host/schedules',action);
          if(!Array.isArray(result?.jobs))throw Error('未收到任务列表');
          return result;
        });
      }else{
        data.reset();
        const result=await call(owner,'host/schedules',action);
        if(ticket===version&&list.isConnected)data.publish(key,result);
        else snapshots.delete(key);
      }
    }finally{if(ticket===version)pending=false}
  }
  function draw(result,owner){
    const expanded=new Set(Array.from(jobs.querySelectorAll('details[open]'),el=>el.dataset.job));
    const unread=result.jobs.flatMap(j=>j.runs).filter(r=>r.unread).length;
    zone.replaceChildren(ui`工作站时区 ${result.zone} 只读执行 ${cwd}`);
    jobs.replaceChildren(node('strong',ui`任务 ${result.jobs.length}`));
    inbox.replaceChildren(node('strong',ui`收件箱 ${unread} 条未读`));
    const events=[];
    for(const job of result.jobs){
      const mutation=(action,runId)=>refresh({action,id:job.id,runId});
      const header=[job.frequency==='once'?job.date:job.frequency==='weekly'?'每周'+'日一二三四五六'[job.weekday]:'每天',
        job.time,job.enabled?'已启用':'已暂停',job.model,job.effort].filter(Boolean);
      const controls=row(button('立即执行',()=>confirm('使用所选账号执行一次？会消耗额度。')&&mutation('run')),
        button('删除',()=>confirm('删除任务及其执行记录？保留会话和工作目录。')&&mutation('remove')));
      if(job.frequency!=='once'||!job.runs.some(r=>!r.manual))controls.append(button(job.enabled?'暂停':'启用',()=>{
        if(!job.needsOwner||confirm('确认由当前账号执行？'))return mutation('toggle');
      }));
      jobs.append(group(ui`${uiList(header)} ${job.text.slice(0,50)}`,node('p',job.text),node('small',job.target||job.cwd),controls));
      jobs.lastElementChild.dataset.job=job.id;
      jobs.lastElementChild.open=expanded.has(job.id);
      for(const run of job.runs)events.push({job,run,mutation});
    }
    for(const {job,run,mutation} of events.sort((a,b)=>(b.run.startedAt||0)-(a.run.startedAt||0))){
      const when=run.startedAt?new Date(run.startedAt).toLocaleString():run.day;
      const status={completed:'已完成',failed:'失败',interrupted:'已中断'}[run.status]||run.status;
      const bar=row(node('small',ui`${run.startedAt?uiValue(new Date(run.startedAt),when):when} ${status}`,run.unread?'status-dot':''));
      if(run.threadId)bar.append(button('查看结果',async()=>{
        if(owner!==current.id)window.open('/?'+new URLSearchParams({account:owner,thread:run.threadId}),'_blank','noopener');
        else await open(run.threadId);
        if(run.unread&&owner===account.value)await mutation('read',run.id);
      }));
      if(run.unread)bar.append(button('标记已读',()=>mutation('read',run.id)));
      inbox.append(node('strong',job.text.slice(0,60)),bar);
      if(run.error)inbox.append(node('small',run.error));
    }
  }
  let loadVersion=0;
  const load=async()=>{
    const request=++loadVersion;
    const owner=account.value;
    showState(modelStatus,{phase:'loading'});
    model.replaceChildren(new Option('默认模型',''));effort.replaceChildren(new Option('默认强度',''));
    try{
      await refresh();
      const {data}=await call(owner,'model/list',{limit:200});
      if(request!==loadVersion||owner!==account.value||!list.isConnected)return;
      showState(modelStatus,{phase:'idle'});
      for(const m of data)model.add(new Option(m.model,m.model));
      model.onchange=()=>{
        effort.replaceChildren(new Option('默认强度',''));
        const entry=data.find(m=>m.model===model.value);
        for(const e of entry?.supportedReasoningEfforts||[])effort.add(new Option(e.reasoningEffort,e.reasoningEffort));
      };
    }catch(e){if(request===loadVersion&&owner===account.value)showState(modelStatus,{phase:'error',error:e})}
  };
  account.onchange=load;
  const isolated=node('label',null,'tool-row');isolated.append(worktree,'使用独立工作树');
  const content=controlModel(text);
  content.subscribe(()=>{
    notice.textContent='';
    text.toggleAttribute('data-unsaved',Boolean(text.value.trim()));
  });
  schedule.append(labeled(text),row(labeled(frequency),dayField,dateField,labeled(time)),row(labeled(model),labeled(effort)),isolated,
    row(button('从当前对话填入',()=>{
      if(!context.text){notice.textContent='当前会话和草稿没有可填入的内容。';return}
      if(text.value&&text.value!==context.text&&!confirm('用对话内容替换已写的任务？'))return;
      content.value=context.text;text.focus();
    }),button('创建任务',async()=>{
      if(!text.value.trim()||!cwd)throw Error('请选择项目并填写任务内容。');
      if(frequency.value==='once'&&!date.value)throw Error('请选择日期。');
      if(!confirm('使用 '+account.selectedOptions[0].text+' 执行此任务？会消耗账号额度。'))return;
      const submitted=text.value,owner=account.value;
      await refresh({action:'add',text:submitted,cwd,time:time.value,frequency:frequency.value,
        weekday:Number(weekday.value),date:date.value,model:model.value,effort:effort.value,worktree:worktree.checked});
      if(owner!==account.value)return;
      if(text.value===submitted)content.value='';
      notice.textContent='任务已创建';
    })),notice);
  list.append(row(account,button('刷新',()=>refresh())),feedback,zone,modelStatus,group('新建任务',schedule),inbox,jobs);
  rows.replaceChildren(list);
  await load();
  if(list.isConnected)autoRefresh(list,()=>{
    if(!pending&&!jobs.contains(document.activeElement)&&!inbox.contains(document.activeElement))return refresh();
  });
}
