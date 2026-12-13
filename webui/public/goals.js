const labels={active:'进行中',paused:'已暂停',blocked:'受阻',usageLimited:'额度受限',budgetLimited:'预算已用完',complete:'已完成'};

export function goalSummary(goal){
  const seconds=Math.max(0,Math.floor(goal.timeUsedSeconds||0));
  const time=seconds>=60?Math.floor(seconds/60)+' 分 '+seconds%60+' 秒':seconds+' 秒';
  const budget=goal.tokenBudget==null?'':' / '+goal.tokenBudget.toLocaleString();
  return [labels[goal.status]||goal.status,time,(goal.tokensUsed||0).toLocaleString()+budget+' tokens'].join(' · ');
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
  let id=null,goal=null,version=0,busy=false,onSaved=null,revision=0;
  function render(){
    trigger.hidden=!id;
    bar.hidden=!goal;
    bar.textContent=goal?goalSummary(goal)+' · '+goal.objective:'';
    bar.title=goal?.objective||'';
    toggle.hidden=!goal||!['active','paused','blocked'].includes(goal.status);
    toggle.textContent=goal?.status==='active'?'暂停目标':'恢复目标';
    clear.hidden=!goal;
    message.textContent=goal?goalSummary(goal):'保存后从下一条指令开始执行，不会自动发送消息。';
    for(const control of [objective,budget,toggle,clear,form.querySelector('[type=submit]')])control.disabled=busy;
  }
  function fill(){
    objective.value=goal?.objective||'';
    budget.value=goal?.tokenBudget??'';
  }
  async function load(open=false,seed='',saved=null){
    if(!id||id!==state.active?.id||foreignThread(state.active)){
      if(open)toast('请在执行账号中打开会话后设置目标。');
      return;
    }
    if(busy)return;
    const ticket=++version,whenRequested=revision;
    try{
      const result=await rpc('thread/goal/get',{threadId:id});
      if(ticket!==version)return;
      if(!result||!Object.hasOwn(result,'goal'))throw Error('当前工作站不支持目标模式。');
      // Push updates can arrive while a preceding read is still in flight.
      if(whenRequested===revision)goal=result.goal;
      render();
      if(open){
        onSaved=saved;
        fill();
        if(seed)objective.value=seed;
        dialog.showModal();
        objective.focus();
      }
    }catch(error){if(open&&ticket===version)toast(error.message)}
  }
  function select(){
    const next=foreignThread(state.active)?null:state.active?.id||null;
    if(next===id)return;
    version++;
    if(dialog.open)dialog.close();
    id=next;goal=null;onSaved=null;busy=false;render();
    if(id)void load();
  }
  async function mutate(action,fields={}){
    if(busy||!id||id!==state.active?.id||foreignThread(state.active))return;
    const ticket=++version,done=onSaved;
    busy=true;render();
    try{
      const result=await rpc('thread/goal/'+action,{threadId:id,origin:'user',...fields});
      if(ticket!==version)return;
      if(action==='set'&&result?.goal?.threadId!==id)throw Error('工作站未返回有效目标。');
      if(action==='clear'&&typeof result?.cleared!=='boolean')throw Error('工作站未确认清除目标。');
      goal=action==='clear'?null:result.goal;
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
      revision++;
      goal=method==='thread/goal/updated'?p.goal:null;
      render();
    }else if(method==='turn/completed'&&!busy)void load();
  }
  return {select,notify,refresh:()=>load(),open:(seed,saved)=>load(true,seed,saved)};
}
