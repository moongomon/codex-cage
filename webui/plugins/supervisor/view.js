import {manifest,defaultLimit,validLimit,validBudget} from './manifest.js';
import {button,dialogHeader,node,row,field,labeled} from '../../public/panel-kit.js';
import {uiValue} from '../../public/ui-values.js';
import {codexIcon} from '../../public/codex-icons.js';
import {pluginClient,pluginTransport} from '../../public/plugin-client.js';
import styles from './style.css' with {type:'text'};

const phase={binding:'Confirming account switch',off:'Not supervising',checking:'Checking conversation',waiting:'Waiting for the answer',
  reviewing:'Reviewing progress',sending:'Sending guidance',complete:'Goal verified',paused:'Review paused'};
const running=mode=>['binding','checking','waiting','reviewing','sending'].includes(mode);
const resetNotice='Supervision stopped after a reset';
const reason={deadline:'Supervision time limit reached.',tokens:'Supervision token limit reached.',
  repeated:'Repeated guidance. Check progress before restarting.',unmetered:'Token usage unavailable. Supervision paused.',
  handoff:'Turn stopped. Supervision follows a confirmed automatic switch.',unknown:'Delivery is uncertain. Check the conversation before starting again.',
  input:'Read the finding before continuing.',limit:'Automatic follow-up limit reached. Review the work before restarting.',
  changed:'Conversation changed or stopped. Check the latest turn.',
  timeout:'Review timed out. No automatic retry.',
  history:'The goal or answer is missing, or the history is too long to review safely.',
  conflict:'Finish queued messages and pause any active native goal first.',
  unavailable:'Review unavailable. Check the latest turn, connection and account.'};
const decision={continue:'Suggested next step',pause:'Needs attention',complete:'Completion evidence'};
const messages={
  'Review status unavailable':'暂时无法获取监工状态',
  [resetNotice]:'监工已重置并停止',
  'The service may have restarted or the account may have changed. Check the conversation before starting supervision again.':'服务可能已重启，或登录身份已变化。请先核对会话，再重新开启监工。',
  'Supervision time limit reached.':'已达监工时限。','Supervision token limit reached.':'已达监工 Token 上限。',
  'Repeated guidance. Check progress before restarting.':'监工建议重复，请检查进度后再开启。',
  'Token usage unavailable. Supervision paused.':'未收到 Token 用量，监工已暂停。',
  'Supervision minutes':'监工分钟数','Worker and review tokens':'执行与复核 Token','Identical findings':'连续相同建议次数',
  'Optional limits':'可选限制','Leave blank for no limit. Limits stop future reviews and guidance, not the running turn.':'留空表示不限。达到上限会停止后续复核与续发，当前回合可继续执行。',
  'Use positive integers up to a week and up to 20 identical findings.':'请输入正整数，时长最长一周，重复建议最多 20 次。',
  'Tokens observed':'已记录 Token','Deadline':'截止时间',
  'Confirming account switch':'正在确认换号','Turn stopped. Supervision follows a confirmed automatic switch.':'本轮已停止。自动换号成功后，监工将跟随新账号。',
  'Follow-up limit':'自动续发上限','Unlimited':'不限次数','Apply limit':'保存上限',
  'Enter a positive whole number no smaller than the used count.':'请输入正整数，且不能小于已用次数。',
  'Automatic account switches keep the remaining allowance.':'自动换号后继续监工，已用次数不清零。',
  'Supervisor mode':'监工模式','Start supervision':'开启监工','Stop supervision':'停止监工','Not supervising':'未开启监工',
  'Review progress after each turn':'每轮结束后复核进展','Checking conversation':'正在检查会话',
  'Waiting for the answer':'等待本轮回答','Reviewing progress':'正在复核进展','Sending guidance':'正在发送建议',
  'Completion evidence':'完成依据','Goal verified':'目标已完成','Review paused':'监工已暂停','Original goal':'最初目标','Suggested next step':'建议下一步',
  'Needs attention':'需要处理','Automatic follow-ups':'自动续发','Dismiss review':'清除复核结果','Review again':'重新复核',
  'Review timed out. No automatic retry.':'复核超时，已停止自动重试。',
  'Delivery is uncertain. Check the conversation before starting again.':'发送结果未知，请核对会话后再开启。',
  'Read the finding before continuing.':'请查看复核意见后再继续。','Conversation changed or stopped. Check the latest turn.':'会话已变化或停止，请核对最新一轮。',
  'Automatic follow-up limit reached. Review the work before restarting.':'已达自动续发上限，请核对成果后再开启。',
  'The goal or answer is missing, or the history is too long to review safely.':'缺少目标或回答，或历史过长，无法可靠复核。',
  'Finish queued messages and pause any active native goal first.':'请先处理待发消息，暂停正在执行的原生目标。',
  'Review unavailable. Check the latest turn, connection and account.':'无法复核，请检查最新轮次、连接和账号。',
  'Open a local conversation and use /supervise without arguments.':'请在当前账号的普通会话中单独输入 /supervise。',
  'A separate read-only chat compares each answer with the first request and later corrections. It can send guidance to continue work here.':'独立只读会话会根据最初请求和后续修正复核每轮回答，必要时发送建议，让当前会话继续工作。',
  'Reviews and follow-ups use your quota. Closing this tab does not stop supervision. Restarting the service does.':'复核和续发会消耗额度。关闭页面后监工仍会运行，服务重启后停止。',
  'Stopping supervision leaves any running work intact.':'停止监工不会中断正在执行的工作。',
  'Refresh review':'刷新复核状态','Reading review…':'正在读取复核状态…'
};

export const supervisorView={manifest,messages,mount({state,rpc,t,notify,foreignThread},catalog){
  const api=pluginClient(pluginTransport(rpc),'supervise');
  document.head.append(node('style',styles));
  const trigger=button('');
  trigger.id='supervisorButton';
  trigger.className='composer-text-button';
  trigger.title='Supervisor mode';
  trigger.setAttribute('aria-label','Supervisor mode');
  trigger.setAttribute('aria-haspopup','dialog');
  trigger.setAttribute('aria-controls','supervisorDialog');
  trigger.innerHTML=codexIcon('list');
  trigger.append(node('span','Supervisor mode','control-label'));
  document.querySelector('#autoContinue').after(trigger);
  const bar=button('');
  bar.id='supervisorSummary';
  bar.setAttribute('aria-live','polite');
  document.querySelector('#goalSummary').after(bar);
  const dialog=node('dialog',null,'cage-menu');
  dialog.id='supervisorDialog';
  const body=node('div',null,'goal-body'),actions=row();
  dialog.append(dialogHeader(dialog,'Supervisor mode'),body,actions);
  document.body.append(dialog);
  let id,version=0,current=null,busy=false,retry;
  let offered,generation,activeGeneration;
  const local=()=>state.active&&!foreignThread(state.active)&&!state.active.ephemeral?state.active.id:null;
  const unlimited=field('Unlimited',false,'checkbox'),amount=field('Follow-up limit',defaultLimit,'number');
  const fields={minutes:field('Supervision minutes','','number'),tokens:field('Worker and review tokens','','number'),repeats:field('Identical findings','','number')};
  for(const [name,el] of Object.entries(fields)){el.name=name;el.min='1';el.step='1';el.placeholder='—';el.oninput=()=>edited=true}
  fields.minutes.max='10080';fields.repeats.max='20';
  const optional=node('details');
  optional.append(node('summary','Optional limits'),...Object.values(fields).map(labeled),
    node('small','Leave blank for no limit. Limits stop future reviews and guidance, not the running turn.'));
  amount.name='limit';
  amount.min='1';amount.step='1';amount.inputMode='numeric';
  const toggle=node('label');
  toggle.append(unlimited,node('span','Unlimited'));
  const limits=row(labeled(amount),toggle);
  limits.classList.add('supervisor-limits');
  let edited=false,lastAmount=defaultLimit;
  amount.placeholder='—';
  function editLimit(){
    edited=true;
    if(current?.phase==='off'){
      const cap=unlimited.checked?null:amount.valueAsNumber;
      body.querySelector('.supervisor-overview .tool-row').lastChild.replaceWith(
        cap===null?node('span','Unlimited'):uiValue(validLimit(cap)?cap:'—'));
    }
  }
  unlimited.onchange=()=>{
    if(unlimited.checked&&validLimit(amount.valueAsNumber))lastAmount=amount.valueAsNumber;
    amount.disabled=unlimited.checked;
    amount.value=unlimited.checked?'':String(lastAmount);
    editLimit();
  };
  amount.oninput=editLimit;
  function render(){
    trigger.hidden=!id;
    const mode=current?.phase,active=running(mode);
    if(!mode)trigger.removeAttribute('aria-pressed');
    else trigger.setAttribute('aria-pressed',String(active));
    const label=current?.error?'Review status unavailable':current?.reset?resetNotice:phase[mode];
    bar.hidden=!id||!label||mode==='off'&&!current.reset;
    bar.replaceChildren(node('strong','Supervisor mode'),node('span',label));
    actions.replaceChildren();
    body.replaceChildren();
    if(!current){
      body.append(node('small','Reading review…'));
      return;
    }
    if(current.error){
      body.append(node('small',reason.unavailable));
      actions.append(button('Refresh review',()=>catalog.entry?load():catalog.refresh(true)));
      return;
    }
    if(current.reset)body.append(node('strong',resetNotice),node('small','The service may have restarted or the account may have changed. Check the conversation before starting supervision again.'));
    const limit=current.limit===undefined?defaultLimit:current.limit;
    const counts=row(node('span','Automatic follow-ups'),uiValue(current.count),node('span','/'),
      limit===null?node('span','Unlimited'):uiValue(limit));
    const overview=row(node('strong',phase[mode]),counts);
    overview.classList.add('supervisor-overview');
    body.append(overview);
    const budget=current.budget;
    if(budget?.tokens)body.append(row(node('span','Tokens observed'),uiValue(budget.used),node('span','/'),uiValue(budget.tokens)));
    if(budget?.until)body.append(row(node('span','Deadline'),uiValue(new Date(budget.until))));
    if(budget?.repeats)body.append(row(node('span','Identical findings'),uiValue(budget.repeats)));
    if(!active||mode==='waiting'||mode==='reviewing'){
      if(!edited){
        unlimited.checked=limit===null;
        lastAmount=limit??Math.max(defaultLimit,current.count+1);
        amount.value=unlimited.checked?'':String(lastAmount);
      }
      amount.disabled=busy||unlimited.checked;
      unlimited.disabled=busy;
      body.append(limits);
      if(!active){
        for(const [name,el] of Object.entries(fields)){
          if(!edited)el.value=budget?.[name]??'';
          el.disabled=busy;
        }
        body.append(optional);
      }
      if(active){
        const apply=button('Apply limit',()=>change('setLimit'));
        apply.disabled=busy;
        body.append(apply);
      }
      if(state.active?.cageShared)body.append(node('small','Automatic account switches keep the remaining allowance.'));
    }
    if(current.reason)body.append(node('small',reason[current.reason]));
    if(current.goal){
      const goal=node('details');
      goal.append(node('summary','Original goal'),uiValue(current.goal));
      body.append(goal);
    }
    for(const item of [...current.history].reverse()){
      const section=node('section');
      section.append(node('strong',decision[item.decision]),uiValue(item.finding));
      if(item.evidence){
        const quote=node('blockquote');
        quote.append(uiValue(item.evidence));
        section.append(quote);
      }
      body.append(section);
    }
    if(!active)body.append(node('span','A separate read-only chat compares each answer with the first request and later corrections. It can send guidance to continue work here.'),
      node('small','Reviews and follow-ups use your quota. Closing this tab does not stop supervision. Restarting the service does.'));
    else body.append(node('small','Stopping supervision leaves any running work intact.'));
    if(!active)actions.append(button(mode==='off'?'Start supervision':'Review again',()=>change('start')));
    if(mode!=='off')actions.append(button(active?'Stop supervision':'Dismiss review',()=>change('stop')));
    for(const b of actions.children)b.disabled=busy;
  }
  async function load(){
    clearTimeout(retry);
    const ticket=++version;
    if(!id||id!==local())return;
    const entry=catalog.entry;
    if(!entry){current={error:true};render();return}
    if(generation!==entry.generation){
      generation=entry.generation;
      current=null;edited=false;busy=false;
      render();
    }
    try{
      const result=await api.read(entry,'status',{threadId:id});
      if(ticket!==version||id!==local())return;
      if(!Object.hasOwn(phase,result?.phase)||!Array.isArray(result.history))throw Error('Invalid review status');
      // Only a confirmed off state from a new worker can explain a lost activation.
      const reset=result.phase==='off'&&activeGeneration&&activeGeneration!==entry.generation;
      if(!reset)activeGeneration=running(result.phase)?entry.generation:null;
      current=reset?{...result,reset:true}:result;
    }catch{
      if(ticket!==version||id!==local())return;
      current={error:true};
      retry=setTimeout(()=>{if(ticket===version)void load()},5000);
    }
    render();
  }
  function select(refresh=false){
    const next=(catalog.unavailable?offered!==false:offered)?local():null;
    if(id!==next){
      clearTimeout(retry);
      activeGeneration=null;
      version++;
      if(dialog.open)dialog.close();
      id=next;current=null;busy=false;edited=false;
      render();
      refresh=true;
    }
    if(refresh)void load();
  }
  async function change(operation){
    if(busy||!id||id!==local()||!current?.phase||!catalog.guard('supervise'))return;
    const threadId=id,worker=generation,input={threadId,root:state.active.cageRoot||id,session:current.session};
    const sameView=()=>id===threadId&&worker===generation;
    if(operation!=='stop'){
      input.limit=unlimited.checked?null:amount.valueAsNumber;
      if(!validLimit(input.limit)||operation==='setLimit'&&input.limit!==null&&input.limit<current.count){
        notify(t('Enter a positive whole number no smaller than the used count.'));
        amount.focus();
        return;
      }
    }
    if(operation==='start'){
      const budget=Object.fromEntries(Object.entries(fields).map(([name,el])=>[name,el.value===''?null:el.valueAsNumber]));
      if(!validBudget(budget)||Object.values(fields).some(el=>!el.validity.valid)){
        optional.open=true;
        notify(t('Use positive integers up to a week and up to 20 identical findings.'));
        return;
      }
      if(Object.values(budget).some(Boolean))input.budget=budget;
    }
    busy=true;render();
    try{
      await api.run(catalog.entry,operation,input,{requestId:crypto.randomUUID()});
      if(sameView())edited=false;
    }
    catch{if(sameView())notify(t(reason.unavailable))}
    finally{
      if(sameView()){busy=false;await catalog.refresh(true);if(sameView())await load()}
    }
  }
  function open(){
    select(true);
    if(!id)return false;
    if(!dialog.open)dialog.showModal();
    return true;
  }
  trigger.onclick=bar.onclick=open;
  catalog.subscribe(()=>{
    // Remember only visibility across outages. Reads and writes still need
    // a live catalog, and an explicit withdrawal hides the entry immediately.
    if(catalog.unavailable===false)offered=!!catalog.guard('supervise');
    select(true);
  });
  return {select,commands:[{id:'supervise',requiresThread:true,title:'/supervise',icon:'list',
    label:'Supervisor mode',pending:'Reading review…',get description(){return t('Review progress after each turn')},
    parse:text=>/^\/supervise(?:\s|$)/i.test(text.trim())&&text.trim(),
    run({clear},text){
      if(text.toLowerCase()==='/supervise'&&open())clear();
      else notify(t('Open a local conversation and use /supervise without arguments.'));
    }}]};
}};
