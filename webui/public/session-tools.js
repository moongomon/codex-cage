import {ui} from './ui-values.js';
import {watchEditor} from './file-streams.js';
import {skeleton,node,button,choice,field,row,group,controlModel,autoRefresh,showState} from './panel-kit.js';
import {accounts,preferenceKey} from './account-routing.js';
import {agentMessageText} from './rendering.js';

export function messages(thread){
  const result=[];
  for(const turn of thread.turns||[]){
    for(const item of turn.items||[]){
      let text;
      if(item?.type==='userMessage'&&Array.isArray(item.content))text=item.content.filter(c=>c?.type==='text'&&typeof c.text==='string').map(c=>c.text).join('\n');
      else if(item?.type==='agentMessage')text=agentMessageText(item,'');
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
function memoryLearning({enabled,candidates=[],pending=0,error},update,labels,targets,t,available){
  const panel=node('section',null,'memory-learning');
  const controls=row(node('strong','Automatic learning'),button(enabled?'Disable learning':'Enable learning',()=>{
    if(!enabled||confirm(t('Stop learning on all shared workstations and clear unconfirmed observations? Saved memories will remain.')))
      return update({action:'learningSwitch',enabled:!enabled});
  }));
  panel.append(controls,node('small','Analyze repeated preferences locally across shared accounts. Suggestions stay out of model context until saved.'));
  if(error)panel.append(node('small',error==='pressure'?'Learning paused while the host is busy.':
    error==='unavailable'?'Learning is temporarily unavailable.':ui`${error}`));
  if(enabled&&!available)panel.append(node('small','Learning is paused. Enable automatic capture and recall to resume.'));
  if(enabled&&available)controls.append(button('Review recent history',()=>{
    if(confirm(t('Review user messages from the last 30 days locally? Only unarchived CLI, VS Code and appServer conversations on this workstation are included. Forks, temporary conversations, scheduled tasks and messages without reliable timestamps are skipped. Eligible preferences may be saved automatically.')))
      return update({action:'historyReview',days:30});
  }));
  if(!enabled&&!candidates.length&&!pending)return panel;
  const heading=row(node('strong','Memories to review'),ui`${candidates.length}`,node('small',ui`Waiting for processing ${pending}`));
  panel.append(heading);
  if(candidates.length||pending)heading.append(button('Clear suggestions',()=>{
    if(confirm(t('Clear all suggestions and observations on shared workstations? Saved memories will remain.')))
      return update({action:'candidateClear'});
  }));
  if(!candidates.length)panel.append(node('small','No suggestions yet'));
  function suggestion({id,text,scope,target,count,state,evidence=[]}){
    const card=node('article');
    const meta=row(node('small',labels[scope]),ui`${target}`,node('small',ui`Independent conversations ${count}`));
    if(state==='conflict')meta.prepend(node('strong','Review conflict'));
    if(state==='confirm')meta.prepend(node('strong','Ready for review'));
    if(state==='observing')meta.prepend(node('small','Collecting evidence'));
    card.append(meta,node('div',ui`${text}`));
    if(state==='conflict')card.append(node('small','Saving or declining closes all suggestions on this topic. Check existing notes first.'));
    if(evidence.length)card.append(group('View evidence',...evidence.map(value=>{
      const stamp=new Date(value);
      return node('div',ui`${Number.isFinite(stamp.getTime())&&stamp.toISOString()===value?stamp:value}`);
    })));
    const actions=row(button('Save memory',()=>update({action:'candidateSave',id,text,scope,target})),
      button('Edit',()=>{
        const editor=field('Edit suggestion',text,'textarea');
        editor.maxLength=600;
        const available={...targets,[scope]:target};
        const select=choice('Memory scope',Object.entries(labels).filter(([k])=>k==='global'||available[k]),scope);
        const destination=node('small');
        select.onchange=()=>destination.replaceChildren(ui`${available[select.value]}`);
        select.onchange();
        const form=node('div');
        form.append(editor,row(select,destination),row(button('Save memory',()=>update({
          action:'candidateSave',id,text:editor.value,scope:select.value,target:available[select.value]
        })),button('Cancel',()=>form.replaceWith(actions))));
        actions.replaceWith(form);
        editor.focus();
      }),
      button('Do not suggest again',()=>{
        if(confirm(t('Decline this suggestion across all shared workstations and prevent future suggestions on this topic?')))
          return update({action:'candidateReject',id});
      }));
    card.append(actions);
    return card;
  }
  let offset=0;
  function more(){
    next.remove();
    panel.append(...candidates.slice(offset,offset+10).map(suggestion));
    offset+=10;
    if(offset<candidates.length)panel.append(next);
  }
  const next=button('Show more suggestions',more);
  more();
  return panel;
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
    speech.onerror=e=>notify('语音识别失败 '+e.error);
    speech.onend=()=>{if(recording===speech){recording=null;recordingState(false)}};
    recording=speech;recordingState(true);
    try{speech.start()}catch(error){recording=null;recordingState(false);throw error}
  }
  async function memory(container,thread){
    const summary=container.querySelector('summary');
    const call=params=>rpc('host/memory',params);
    const targets={global:'',project:thread?.cwd,session:thread?.cageRoot||thread?.id};
    const labels={global:'Global',project:'Project',session:'Session'};
    const t=globalThis.__codexWebuiI18n.t;
    async function update(params){
      if(container.inert)return;
      container.inert=true;
      try{
        render(await call(params));
        if(params.action==='historyReview'){
          const status=node('small','History reviewed. Refresh to see the latest learning results.');
          status.setAttribute('role','status');
          container.querySelector('.memory-learning')?.prepend(status);
        }
      }
      finally{container.inert=false}
    }
    function render({enabled,items,provider="builtin",capture=true,error,learning}){
      if(provider!=='builtin')learning=null;
      const pause=()=>!learning?.enabled||!enabled||!capture||
        confirm(t('This pauses learning and clears pending suggestions on all shared workstations. Continue?'));
      const source=choice('Memory service',[['builtin','Built-in local MCP'],['socket','Custom local MCP'],['off','Disable memory']],provider);
      const switcher=row(source,button('Apply service',()=>(source.value==='builtin'||pause())&&update({action:'provider',provider:source.value})));
      const hint=node('small','This setting applies to all shared workstations. A custom service must provide a compatible interface at ~/.cage-memory/provider.sock. Existing notes stay in place.');
      if(error||provider==='off'){
        container.replaceChildren(summary,switcher,hint,node('small',error?ui`${error}`:'Memory is off'));
        return;
      }
      const scope=choice('Memory scope',Object.entries(labels).filter(([k])=>k==='global'||targets[k]),'global');
      const content=field('Memory text','','textarea');
      content.maxLength=600;
      const search=field('Search memories');
      const list=node('div');
      function filter(){
        list.replaceChildren();
        for(const item of items){
          const {id,version,text,target,scope,enabled}=item;
          if(!(text+' '+target).toLowerCase().includes(search.value.toLowerCase()))continue;
          const body=node('div',ui`${text}`);
          body.style.whiteSpace='pre-wrap';
          const card=node('div');
          card.style.cssText='padding:10px 0;border-bottom:1px solid #8884;overflow-wrap:anywhere';
          const actions=row(button('Edit',()=>{
            const editor=field('Edit memory',text,'textarea');
            editor.maxLength=600;
            body.replaceChildren(editor,row(button('Save',()=>update({action:'edit',id,version,text:editor.value,enabled})),
              button('Cancel',()=>{body.replaceChildren(ui`${text}`)})));
            editor.focus();
          }),button(enabled?'Disable':'Enable',()=>update({action:'edit',id,version,text,enabled:!enabled})),
          button('Delete',()=>{if(confirm(t('Delete this shared memory?')))return update({action:'delete',id,version})}));
          actions.append(button(item.pinned?'Recall as needed':'Prioritize recall',()=>update({action:'edit',id,version,text,enabled,pinned:!item.pinned})));
          const learned=learning?.autoIds?.includes(id);
          if(learned)actions.append(button('Undo automatic save',()=>{
            if(confirm(t('Remove this learned memory from all shared workstations and prevent it from being learned again?')))
              return update({action:'autoUndo',id,version});
          }));
          card.append(row(node('small',learned?'Learned automatically':item.automatic?'Automatic':'Manual'),
            node('small',labels[scope]),node('small',ui`${target}`),node('small',enabled?'':'Disabled')),body,actions);
          list.append(card);
        }
        if(!list.childElementCount)list.append(node('small','No matching memories'));
      }
      search.oninput=filter;
      filter();
      const file=field('Import memories','','file');
      file.accept='.json';
      file.hidden=true;
      file.onchange=async()=>{
        try{
          const f=file.files[0];
          if(!f)return;
          if(f.size>256000)throw Error(t('File too large.'));
          const items=JSON.parse(await f.text());
          if(confirm(t('Add these memories to all shared workstations?')))await update({action:'import',items});
        }catch(e){alert(e.message)}finally{file.value=''}
      };
      const learningView=learning?memoryLearning(learning,update,labels,targets,t,enabled&&capture):document.createDocumentFragment();
      container.replaceChildren(summary,switcher,hint,learningView,
        row(button(capture?'Disable automatic capture':'Enable automatic capture',()=>pause()&&update({action:'capture',capture:!capture}))),
        node('small','After a successful turn, save explicit preferences for language, detail, conclusion order, project package manager and testing. Keep one note per topic and respect manual changes and deletions.'),
        node('small','Shared workstations use one local database. Built-in recall combines keywords and local semantic matching when available. Recalled notes go to the current model. Use /remember global to pin a note.'),
        row(button(enabled?'Disable automatic recall':'Enable automatic recall',()=>pause()&&update({action:'switch',enabled:!enabled})),
          button('Refresh',()=>update({action:'list'})),button('Import',()=>file.click()),file,
          button('Export',()=>{
            const a=node('a');
            a.download='local-memory.json';
            a.href=URL.createObjectURL(new Blob([JSON.stringify(items,null,2)],{type:'application/json'}));
            a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);
          })),content,row(scope,button('Add memory',()=>update({action:'add',scope:scope.value,target:targets[scope.value],text:content.value}))),search,list);
    }
    try{await update({action:'list'})}
    catch(e){container.append(node('small',ui`Could not read local memory ${e.message}`))}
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
      const memories=group('Local shared memory');
      memories.ontoggle=()=>{if(memories.open&&memories.childElementCount===1)void memory(memories,state.active)};
      container.replaceChildren(node('div','Voice and memory','settings-section-title settings-section-spaced'),voice,memories);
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
    const shortcuts=group('快捷键 Ctrl / ⌘ + Shift + 字母');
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
      info.replaceChildren(failed?ui`更新失败，显示上次结果 ${failed} `:syncing?'同步中 ':'',
        ui`${matches.length} 条消息 ${thread.name||thread.preview?.slice(0,50)||thread.id.slice(0,8)}`);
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
  let path,version,original,requestId=0,stopWatch,changeTimer;
  const external=node('small');
  notice.after(external);
  const release=()=>{stopWatch?.();clearTimeout(changeTimer);external.textContent=''};
  function monitor(ticket){
    const unavailable=()=>{if(ticket===requestId)external.textContent='实时监听不可用，保存时仍会检查文件版本。'};
    const verify=()=>{
      clearTimeout(changeTimer);
      changeTimer=setTimeout(async()=>{
        if(ticket!==requestId)return;
        try{
          const latest=await rpc('host/text',{action:'read',path});
          if(ticket===requestId&&latest.version!==version)external.textContent='文件已在外部更改，请保留草稿并重新打开。';
        }catch{if(ticket===requestId)external.textContent='文件可能已移动或删除，请保留草稿。'}
      },300);
    };
    stopWatch=watchEditor(rpc,path,verify,unavailable);
  }
  const save=dialog.querySelector('[data-save]');
  const unsaved=()=>!input.disabled&&original!==input.value;
  const leave=()=>!unsaved()||confirm('放弃尚未保存的修改？');
  input.oninput=()=>{
    notice.textContent=unsaved()?'尚未保存 Ctrl / ⌘ + S 保存':'没有未保存的修改';
    save.disabled=input.readOnly||!unsaved();
  };
  dialog.addEventListener('close',()=>{release();requestId++;dialog.querySelector('.skeleton')?.remove();input.hidden=false});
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
    release();const ticket=++requestId;path=file;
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
      input.hidden=false;notice.textContent='Ctrl / ⌘ + S 保存';input.disabled=false;save.disabled=true;input.focus();monitor(ticket);
    }catch(e){if(ticket===requestId)notice.textContent=e.message}
    finally{pending.remove();if(ticket===requestId)input.hidden=false}
  };
}
