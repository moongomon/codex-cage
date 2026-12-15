import {ui,plain} from './ui-values.js';
import {controlModel,resource,showState,autoRefresh} from './panel-kit.js';
const labels={active:'进行中',paused:'已暂停',blocked:'受阻',usageLimited:'额度受限',budgetLimited:'预算已用完',complete:'已完成'};

export function goalSummary(goal,format=plain){
  const seconds=Number.isFinite(goal.timeUsedSeconds)?Math.max(0,Math.floor(goal.timeUsedSeconds)):null;
  const time=seconds===null?'耗时未知':seconds>=60?format`${Math.floor(seconds/60)} 分 ${seconds%60} 秒`:format`${seconds} 秒`;
  const budget=goal.tokenBudget==null?null:format` / ${goal.tokenBudget.toLocaleString()}`;
  const tokens=Number.isFinite(goal.tokensUsed)?goal.tokensUsed.toLocaleString():'—';
  return format`${labels[goal.status]||goal.status} ${time} ${tokens}${budget} tokens`;
}

export function goalParams(threadId,objective,budget){
  const text=objective.trim();
  if(!text)throw Error('请填写目标。');
  const value=budget.trim()?Number(budget):null;
  if(value!==null&&(!Number.isSafeInteger(value)||value<1))throw Error('预算须为正整数，留空表示不设上限。');
  return {threadId,origin:'user',objective:text,tokenBudget:value};
}

export function installGoals({rpc,state,foreignThread,toast}){
  const trigger=document.querySelector('#goalButton');
  const bar=document.querySelector('#goalSummary');
  const dialog=document.querySelector('#goalDialog');
  const form=dialog.querySelector('form');
  const objective=form.elements.objective,budget=form.elements.budget;
  const message=dialog.querySelector('[role=status]');
  const toggle=dialog.querySelector('[data-toggle]');
  const clear=dialog.querySelector('[data-clear]');
  const data=resource(),objectiveModel=controlModel(objective),budgetModel=controlModel(budget);
  const dirty=new Set();
  for(const el of [objective,budget])el.addEventListener('input',()=>dirty.add(el));
  let id=null,goal=null,version=0,busy=false,onSaved=null;
  const feedback=document.createElement('small');
  message.after(feedback);
  data.state.subscribe(snapshot=>{
    if(snapshot.key!==id)return;
    showState(feedback,snapshot,'','list');
    feedback.hidden=!feedback.textContent;
    form.classList.toggle('goal-pending',snapshot.phase==='loading');
    goal=snapshot.value??null;
    render();
    if(dialog.open)fill();
  });
  function render(){
    trigger.hidden=!id;
    bar.hidden=!goal;
    bar.replaceChildren(goal?ui`${goalSummary(goal,ui)} ${goal.objective}`:'');
    bar.title=goal?.objective||'';
    toggle.hidden=!goal||!['active','paused','blocked'].includes(goal.status);
    toggle.textContent=goal?.status==='active'?'暂停目标':'恢复目标';
    clear.hidden=!goal;
    message.replaceChildren(goal?goalSummary(goal,ui):'保存后从下一条指令开始执行，不会自动发送消息。');
    for(const control of [objective,budget,toggle,clear,form.querySelector('[type=submit]')])control.disabled=busy||form.classList.contains('goal-pending');
  }
  function fill(){
    if(!dirty.has(objective))objectiveModel.value=goal?.objective??'';
    if(!dirty.has(budget))budgetModel.value=String(goal?.tokenBudget??'');
  }
  async function load(open=false,seed='',saved=null){
    if(!id||id!==state.active?.id||foreignThread(state.active)){
      if(open)toast('请在执行账号中打开会话后设置目标。');
      return;
    }
    if(busy)return;
    const ticket=++version,key=id;
    const request=data.load(key,async()=>{
      const result=await rpc('thread/goal/get',{threadId:key});
      if(!result||!Object.hasOwn(result,'goal'))throw Error('当前工作站不支持目标模式。');
      return result.goal;
    });
    const waiting=open&&!data.state.value.hasValue;
    if(open){
      dirty.clear();
      onSaved=saved;
      fill();
      if(seed){objectiveModel.value=seed;dirty.add(objective)}
      dialog.showModal();
      if(!objective.disabled)objective.focus();
    }
    await request;
    if(ticket!==version||!open||!dialog.open)return;
    if(!data.state.value.hasValue){
      dialog.close();
      toast(data.state.value.error?.message||'目标加载失败');
    }else if(waiting&&document.activeElement===dialog.querySelector('[data-close]'))objective.focus();
  }
  function select(){
    const next=foreignThread(state.active)?null:state.active?.id||null;
    if(next===id)return;
    version++;
    if(dialog.open)dialog.close();
    data.reset();dirty.clear();feedback.hidden=true;
    id=next;goal=null;onSaved=null;busy=false;render();
    if(id)void load();
  }
  async function mutate(action,fields={}){
    if(busy||!id||id!==state.active?.id||foreignThread(state.active))return;
    const ticket=++version,done=onSaved;
    data.reset();busy=true;render();
    try{
      const result=await rpc('thread/goal/'+action,{threadId:id,origin:'user',...fields});
      if(ticket!==version)return;
      if(action==='set'&&result?.goal?.threadId!==id)throw Error('工作站未返回有效目标。');
      if(action==='clear'&&typeof result?.cleared!=='boolean')throw Error('工作站未确认清除目标。');
      data.publish(id,action==='clear'?null:result.goal);
      busy=false;onSaved=null;render();dialog.close();
      done?.();
    }catch(error){
      if(ticket!==version)return;
      busy=false;render();message.textContent=error.message;
    }
  }
  form.onsubmit=event=>{
    event.preventDefault();
    try{
      const params=goalParams(id,objective.value,budget.value);
      if(!goal)params.status='active';
      void mutate('set',params);
    }catch(error){message.textContent=error.message}
  };
  clear.onclick=()=>{if(confirm('清除当前会话的目标？会话和文件将保留。'))void mutate('clear')};
  toggle.onclick=()=>void mutate('set',{status:goal.status==='active'?'paused':'active'});
  dialog.querySelector('[data-close]').onclick=()=>dialog.close();
  trigger.onclick=bar.onclick=()=>load(true);
  function notify(method,p){
    if(!id||p.threadId!==id)return;
    if(method==='thread/goal/updated'||method==='thread/goal/cleared'){
      data.publish(id,method==='thread/goal/updated'?p.goal:null);
    }else if(method==='turn/completed'&&!busy)void load();
  }
  autoRefresh(dialog,()=>load());
  return {select,notify,refresh:()=>load(),open:(seed,saved)=>load(true,seed,saved)};
}
