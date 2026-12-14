import {skeleton,node,button,choice,field,row,group,controlModel,autoRefresh,showState} from './panel-kit.js';
import {accounts,preferenceKey} from './account-routing.js';
import {agentMessageText} from './rendering.js';

export function messages(thread){
  const result=[];
  for(const turn of thread.turns||[]){
    for(const item of turn.items||[]){
      let text;
      if(item.type==='userMessage')text=item.content.filter(c=>c.type==='text').map(c=>c.text).join('\n');
      else if(item.type==='agentMessage')text=agentMessageText(item,'');
      if(text)result.push({role:item.type==='userMessage'?'用户':'Codex',text,turnId:turn.id,startedAt:turn.startedAt});
    }
  }
  return result;
}
export function serialize(thread,format){
  const rows=messages(thread);
  if(format==='json')return JSON.stringify({name:thread.name,id:thread.id,messages:rows},null,2);
  return '# '+(thread.name||thread.id)+'\n\n'+rows.map(m=>'## '+m.role+'\n\n'+m.text).join('\n\n');
}
export function matchShortcut(event,bindings){
  if(event.isComposing||event.repeat||event.altKey||!event.shiftKey||!(event.metaKey||event.ctrlKey))return;
  return Object.keys(bindings).find(action=>bindings[action]&&event.code==='Key'+bindings[action]);
}
export function sessionTools({panel,state,rpc,preview,open,draft,show,notify,foreign,settings,activeTurn}){
  const key=preferenceKey('workspace-appearance');
  const defaults={find:'F',voice:'V',prefs:'U',tasks:'T'};
  let prefs={};
  try{prefs=JSON.parse(localStorage.getItem(key))||{}}catch{}
  let bindings={...defaults,...prefs.keys};
  const apply=()=>{
    document.documentElement.dataset.appearance=prefs.theme||'auto';
    if(prefs.size)document.documentElement.style.setProperty('--codex-chat-font-size',prefs.size+'px');
    else document.documentElement.style.removeProperty('--codex-chat-font-size');
  };
  const save=()=>{localStorage.setItem(key,JSON.stringify(prefs));apply()};
  apply();
  const preferenceControls=new Map();
  let receiving=false;
  function bindPreference(name,el,parse=String){
    const source=controlModel(el);
    preferenceControls.set(name,source);
    let initial=true;
    source.subscribe(value=>{
      if(!initial&&!receiving){prefs[name]=parse(value);save()}
      initial=false;
    });
  }
  window.addEventListener('storage',event=>{
    if(event.key!==key&&event.key!==null)return;
    try{prefs=JSON.parse(event.newValue)||{}}catch{return}
    bindings={...defaults,...prefs.keys};
    receiving=true;
    try{
      for(const [name,value] of Object.entries({theme:prefs.theme??'auto',size:String(prefs.size??16),lang:prefs.lang??'zh-CN'})){
        const source=preferenceControls.get(name);
        if(source)source.value=value;
      }
      apply();
    }finally{receiving=false}
  });
  let recording=null,prediction,version=0,watched;
  function recordingState(active){
    const el=document.querySelector('#voiceInput');
    if(el)el.textContent=active?'停止录音':'语音输入';
    const mic=document.querySelector('[data-composer-control="dictation"]');
    if(!mic)return;
    mic.setAttribute('aria-pressed',String(active));
    mic.title=active?'停止录音':'语音输入';
    mic.setAttribute('aria-label',mic.title);
  }
  function voice(){
    const Recognition=window.SpeechRecognition||window.webkitSpeechRecognition;
    if(!Recognition)throw Error('当前浏览器不支持语音识别。');
    if(recording){recording.stop();return}
    const id=state.active?.id;
    const speech=new Recognition();
    speech.lang=prefs.lang||'zh-CN';speech.interimResults=false;
    speech.onresult=e=>{
      if(state.active?.id!==id)return notify('会话已切换，语音未加入草稿。');
      draft(Array.from(e.results).map(r=>r[0].transcript).join(' '));
    };
    speech.onerror=e=>notify('语音识别失败 · '+e.error);
    speech.onend=()=>{if(recording===speech){recording=null;recordingState(false)}};
    recording=speech;recordingState(true);
    try{speech.start()}catch(error){recording=null;recordingState(false);throw error}
  }
  async function memory(container,thread){
    try{
      const info=await rpc('memory/status',{});
      container.append(node('small',(info.v2Ready?'可用':'准备中')+' · 已整理 '+info.v2ConsolidatedThreads+' 个会话'));
      if(!thread||foreign(thread))return;
      const output=node('pre','');
      const check=async()=>{
        if(state.active?.id!==thread.id)throw Error('请重新打开当前会话的设置。');
        if(thread.status?.type==='notLoaded')await rpc('thread/resume',{threadId:thread.id,excludeTurns:true});
      };
      const set=async mode=>{
        await check();await rpc('thread/memoryMode/set',{threadId:thread.id,mode});
        output.textContent=mode==='enabled'?'当前会话已启用记忆':'当前会话已停用记忆';
      };
      container.append(row(button('查看摘要',async()=>{
        await check();
        output.textContent=(await rpc('thread/memory/read',{threadId:thread.id})).summary||'暂无摘要';
      }),button('启用记忆',()=>set('enabled')),button('停用记忆',()=>set('disabled'))),output);
    }catch(e){container.append(node('small','记忆不可用 · '+e.message))}
  }
  function settingsControls(container,section){
    if(section==='general'){
      const lang=choice('识别语言',[['zh-CN','普通话'],['en-US','英语'],['zh-TW','繁体中文']],prefs.lang);
      lang.className='settings-select';
      bindPreference('lang',lang);
      const voice=node('label',null,'settings-row settings-select-row');
      const copy=node('span');
      copy.append(node('strong','语音识别语言'),node('small','浏览器可能使用在线服务识别语音，结果会加入草稿。'));
      voice.append(copy,lang);
      const memories=group('当前会话记忆');
      memories.ontoggle=()=>{if(memories.open&&memories.childElementCount===1)void memory(memories,state.active)};
      container.replaceChildren(node('div','语音与记忆','settings-section-title settings-section-spaced'),voice,memories);
      return;
    }
    if(section==='appearance'){
      const theme=choice('主题',[['auto','跟随系统'],['light','浅色'],['dark','深色']],prefs.theme||'auto');
      const size=choice('对话字号',[12,14,15,16,17,18,20,22,24].map(n=>[String(n),n+' px']),String(prefs.size||16));
      bindPreference('theme',theme);
      bindPreference('size',size,Number);
      container.replaceChildren(row('主题',theme,'字号',size));
      return;
    }
    const shortcuts=group('快捷键 · Ctrl / ⌘ + Shift + 字母');
    const inputs={};
    for(const [id,label] of Object.entries({find:'对话工具',voice:'语音输入',prefs:'设置',tasks:'任务中心'})){
      const input=field(label,bindings[id]);input.maxLength=1;inputs[id]=input;
      shortcuts.append(row(label,input));
    }
    const shortcutStatus=node('small');shortcutStatus.setAttribute('role','status');
    shortcuts.append(button('保存快捷键',()=>{
      const next=Object.fromEntries(Object.entries(inputs).map(([k,v])=>[k,v.value.trim().toUpperCase()]));
      const used=Object.values(next).filter(Boolean);
      if(used.some(v=>!/^[A-Z]$/.test(v))||new Set(used).size!==used.length)throw Error('字母无效或重复。留空可取消绑定。');
      bindings=prefs.keys=next;save();shortcutStatus.textContent='快捷键已保存';
    },error=>shortcutStatus.textContent=error.message),shortcutStatus);
    shortcuts.open=true;
    container.replaceChildren(shortcuts);
  }
  function observe(method,p){
    if(method==='thread/prediction/updated'&&prediction&&p.threadId===prediction.id&&p.sourceTurnId===prediction.turn){
      const {output}=prediction;
      clearTimeout(prediction.timer);prediction=null;
      if(!output.isConnected)return;
      output.replaceChildren(p.result?.text||'模型未提供建议。');
      if(p.result?.text)output.append(button('加入草稿',()=>draft(p.result.text)));
    }
  }
  async function render(force=false){
    if(panel.hidden||panel.closest('[hidden]'))return;
    const current=state.active;
    if(!force&&watched===current?.id)return;
    watched=current?.id;
    const ticket=++version;
    const picker=choice('对照会话',[['','当前会话'],...state.threads.filter(t=>t.id!==current?.id).map(t=>[t.id,t.name||t.preview?.slice(0,45)||t.id])]);
    const search=field('查找对话内容'),results=node('div',null,'tool-stack'),actions=row(),info=node('small');
    const predicted=node('div');
    const predict=button('预测下一条输入',async()=>{
      if(!current||foreign(current)||activeTurn())throw Error('请在当前账号已结束的会话中使用。');
      const turn=thread?.turns?.at(-1);
      if(!turn||thread.id!==current.id||turn.status!=='completed')throw Error('请选择当前已完成的会话。');
      await resume(thread);
      if(prediction)clearTimeout(prediction.timer);
      predicted.replaceChildren(skeleton('正在请求建议…','inline'));
      prediction={id:current.id,turn:turn.id,output:predicted,timer:setTimeout(()=>{
        predicted.textContent='未收到预测，请检查模型是否支持。';prediction=null;
      },15000)};
      try{await rpc('thread/prediction/request',{threadId:current.id,sourceTurnId:turn.id})}
      catch(error){clearTimeout(prediction?.timer);prediction=null;predicted.textContent=error.message}
    });
    const mic=button(recording?'停止录音':'语音输入',voice);mic.id='voiceInput';
    panel.replaceChildren(row(picker,button('刷新',()=>load())),search,actions,row(mic,predict),predicted,info,results);
    let thread,sequence=0,limit=60,syncing=false,failed;
    async function resume(t){
      if(t.status?.type==='notLoaded')await rpc('thread/resume',{threadId:t.id,excludeTurns:true});
    }
    function exportAs(format){
      if(!thread)return;
      const a=node('a');
      a.download='conversation-'+thread.id+'.'+format;
      a.href=URL.createObjectURL(new Blob([serialize(thread,format)],{type:'text/plain;charset=utf-8'}));
      a.click();setTimeout(()=>URL.revokeObjectURL(a.href),5000);
    }
    function display(){
      if(!thread)return;
      const term=search.value.toLocaleLowerCase();
      const matches=messages(thread).filter(item=>item.text.toLocaleLowerCase().includes(term));
      info.setAttribute('aria-busy',String(syncing));
      info.dataset.state=failed?'stale':syncing?'refreshing':matches.length?'ready':'empty';
      info.textContent=(failed?'更新失败，显示上次结果 · '+failed+' · ':syncing?'同步中 · ':'')+matches.length+' 条消息 · '+(thread.name||thread.preview?.slice(0,50)||thread.id.slice(0,8));
      results.replaceChildren();
      if(!matches.length)results.append(node('small',term?'没有找到匹配的消息，请换一个关键词。':'这段会话还没有文字消息。'));
      if(matches.length>limit)results.append(button('显示更早的消息',()=>{limit+=60;display()}));
      for(const message of matches.slice(-limit)){
        const bar=row(node('strong',message.role),button('引用',()=>draft('> '+message.text.replaceAll('\n','\n> ')+'\n')));
        if(!failed&&!syncing&&message.turnId&&!foreign(thread)&&thread.turns.some(t=>t.id===message.turnId&&t.status!=='inProgress'&&!t.id.startsWith('shared-'))){
          bar.append(button('从此轮分叉',async()=>{
            const source=thread;
            const {thread:fork}=await rpc('thread/fork',{threadId:source.id,lastTurnId:message.turnId});
            if(ticket===version)await open(fork.id,fork);
          }));
        }
        const text=node('div',message.text,'session-text');
        results.append(bar,text);
      }
    }
    async function load(){
      const id=picker.value||current?.id,seq=++sequence;
      failed=null;
      if(thread?.id!==id){thread=null;results.replaceChildren()}
      actions.replaceChildren();
      clearTimeout(prediction?.timer);prediction=null;predicted.replaceChildren();
      predict.disabled=true;limit=60;
      showState(info,{phase:id?'loading':'empty'},'请先选择会话');
      if(!id)return;
      const source=state.threads.find(t=>t.id===id)||current;
      syncing=true;
      if(source?.id===id){
        thread??=current?.id===id&&state.active?.id===id&&state.active.turns?.length?state.active:preview?.(source);
        if(thread)display();
      }
      try{
        const result=accounts?.current.shared?await rpc('cage/read',{threadId:id,owner:source?.cageOwner||accounts.current.id}):
          await rpc('thread/read',{threadId:id,includeTurns:true});
        if(seq!==sequence||ticket!==version)return;
        syncing=false;thread=result.thread;
        predict.disabled=thread.id!==current?.id||foreign(thread)||thread.turns?.at(-1)?.status!=='completed';
        predict.title=predict.disabled?'请先打开已完成的本账号会话。':'';
        actions.append(button('导出 Markdown',()=>exportAs('md')),button('导出 JSON',()=>exportAs('json')));
        if(thread.id!==current?.id)actions.append(button('切换到此会话',()=>open(thread.id,thread)));
        display();
      }catch(e){
        if(seq!==sequence||ticket!==version)return;
        syncing=false;failed=e.message;
        if(thread)display();else showState(info,{phase:'error',error:e});
      }
    }
    picker.onchange=load;controlModel(search).subscribe(()=>{limit=60;display()});
    autoRefresh(info,()=>{
      if(!syncing&&!prediction&&limit===60&&!panel.contains(document.activeElement))return load();
    });
    await load();
  }
  document.querySelector('#sessionButton').onclick=show;
  window.addEventListener('keydown',event=>{
    if(document.querySelector('dialog[open]')||event.target.closest?.('.terminal-host'))return;
    const action=matchShortcut(event,bindings);
    if(!action)return;
    event.preventDefault();event.stopImmediatePropagation();
    try{({find:show,voice,prefs:settings,tasks:()=>document.querySelector('#taskCenterButton').click()})[action]()}
    catch(error){notify(error.message)}
  },true);
  return {render,observe,voice,settingsControls};
}

export function textEditor(rpc){
  const dialog=document.querySelector('#textEditor'),input=dialog.querySelector('textarea'),notice=dialog.querySelector('small');
  let path,version,original,requestId=0;
  const save=dialog.querySelector('[data-save]');
  const unsaved=()=>!input.disabled&&original!==input.value;
  const leave=()=>!unsaved()||confirm('放弃尚未保存的修改？');
  input.oninput=()=>{
    notice.textContent=unsaved()?'尚未保存 · Ctrl / ⌘ + S 保存':'没有未保存的修改';
    save.disabled=input.readOnly||!unsaved();
  };
  dialog.addEventListener('close',()=>{requestId++;dialog.querySelector('.skeleton')?.remove();input.hidden=false});
  dialog.oncancel=event=>{if(input.readOnly||!leave())event.preventDefault()};
  dialog.querySelector('[data-close]').onclick=()=>{if(!input.readOnly&&leave())dialog.close()};
  save.onclick=async()=>{
    if(save.disabled)return;
    const ticket=requestId,content=input.value;
    input.readOnly=save.disabled=true;notice.textContent='正在保存…';
    try{
      const result=await rpc('host/text',{action:'save',path,version,content});
      if(ticket!==requestId)return;
      original=content;version=result.version;notice.textContent='已保存';
    }catch(e){if(ticket===requestId)notice.textContent=e.message}
    finally{if(ticket===requestId){input.readOnly=false;save.disabled=!unsaved()}}
  };
  dialog.onkeydown=event=>{
    event.stopPropagation();
    if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='s'){event.preventDefault();save.click()}
  };
  return async file=>{
    const ticket=++requestId;path=file;
    dialog.querySelector('strong').textContent=path;
    controlModel(input).value='';input.disabled=save.disabled=true;
    const pending=skeleton('正在读取文件…','document');
    input.before(pending);
    input.hidden=true;
    notice.textContent='';
    dialog.showModal();
    try{
      const result=await rpc('host/text',{action:'read',path});
      if(requestId!==ticket)return;
      version=result.version;original=result.content;controlModel(input).value=original;
      input.hidden=false;notice.textContent='Ctrl / ⌘ + S 保存';input.disabled=false;save.disabled=true;input.focus();
    }catch(e){if(ticket===requestId)notice.textContent=e.message}
    finally{pending.remove();if(ticket===requestId)input.hidden=false}
  };
}
