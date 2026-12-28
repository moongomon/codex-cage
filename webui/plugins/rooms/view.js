import {accessLabels,executionAccess} from './execution-access.js';
import {face} from './avatars.js';
import {conversationScroll} from '../../public/conversation-scroll.js';
import {renderFileMarkdown} from '../../public/rendering.js';
import {codexIcon} from '../../public/codex-icons.js';
import {roomEditor} from './editor.js';
import {canRepairProject,canReviseTask,ready,runs,joining,limits,deliveries} from './graph.js';
import {manifest} from './manifest.js';
import {messages} from './messages.js';
import styles from './rooms.css' with {type:'text'};
import {node,button,field,choice,iconButton} from '../../public/panel-kit.js';
import {accountPath} from '../../public/account-routing.js';
import {uiValue} from '../../public/ui-values.js';
import {pluginClient,pluginTransport} from '../../public/plugin-client.js';

const labels={plan:'Planner',develop:'Developer',test:'Tester',verify:'Verifier',user:'User',
  auto:'Automatic handoff',discussion:'Discussion',approval:'Approve each stage',
  paused:'Waiting to start',running:'Running',queued:'Queued',pausing:'Pausing',stopping:'Stopping',
  blocked:'Needs attention',unknown:'Check before retry',accepted:'Accepted',archived:'Archived',review:'Ready for acceptance',
  pass:'Passed',rework:'Rework',revision:'Revision request',all:'All members',note:'Note only'};
const errors={conflict:'Patches conflict. Review the affected task and request a revision.',baseline:'Different project commits. Check the shared project and retry.',
  blocked:'A member needs your input.',artifact:'The candidate patch or tracked files changed. Review the delivery and request a revision.',
  project_path:'Choose an existing project directory inside the allowed folders.',
  project_parent:'Choose a repository whose parent folder is allowed and writable.',
  project_root:'Select the Git repository root, not a subfolder or a regular directory.',
  project_head:'The repository needs a readable HEAD commit.',
  project_checkout:'Could not prepare a checkout. Check the commit, permissions and free space.',
  project_unavailable:'Could not check the project on this workstation. Reconnect and try again.',
  project:'Check the Git root, committed HEAD, parent directory permissions and available disk space.',
  model:'Could not confirm support for the selected model and reasoning effort.',
  quota:'No shared account with available quota could be verified.',limited:'Account quota exhausted.',
  account:'Account unavailable or changed.',format:'The model did not provide a valid report.',
  evidence:'The report has no successful command evidence.',empty:'No code changes were delivered.',
  execution:'Codex could not complete the run. Check login, model and quota.',limit:'Output exceeded the size limit.'};
const problem=code=>errors[code]||'This run may already have changed its isolated checkout. Inspect it before retrying.';
const box=(cls,...items)=>{const el=node('div',null,cls);el.append(...items);return el};
const line=(...items)=>box('room-line',...items);
const meta=(key,value)=>box('room-meta',node('span',key),uiValue(value));
const primary=el=>{el.classList.add('primary');return el};
const options=ids=>ids.map(id=>[id,labels[id]??id]);
const idleRoom=room=>['paused','blocked','unknown','accepted','review'].includes(room.status);
function delivery(entry){
  const {artifact}=entry,path=entry.workspace.replace(/checkout$/,'candidate.patch');
  const status=node('div',null,'room-alert');status.setAttribute('role','status');
  const title=entry.integrate?'Combined patch':'Candidate patch';
  const view=box('room-delivery',meta(title,path),meta('SHA-256',artifact.sha));
  if(artifact.files)view.append(meta('Changed files',artifact.files));
  if(!crypto.subtle)return view;
  const download=button('Download verified patch',async()=>{
    status.replaceChildren();
    const response=await fetch(accountPath('/api/files/download?'+new URLSearchParams({path})),{cache:'no-store',signal:AbortSignal.timeout(30000)});
    if(!response.ok||Number(response.headers.get('content-length'))>8388608)throw Error();
    const bytes=await response.arrayBuffer();
    const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');
    if(hash!==artifact.sha)throw Error();
    if(!view.isConnected)return;
    const link=document.createElement('a');
    link.download=(entry.integrate?'combined':entry.task??entry.role)+'-'+artifact.sha.slice(0,10)+'.patch';
    link.href=URL.createObjectURL(new Blob([bytes],{type:'application/octet-stream'}));
    link.click();setTimeout(()=>URL.revokeObjectURL(link.href),30000);
  },()=>{status.textContent='Could not verify the patch. Check the file and access permissions.'});
  view.append(download,status);
  return view;
}
function historyItem(entry,room,locale,currentPatches){
  const user=entry.role==='user',system=entry.configured||entry.integrate;
  const el=node('article',null,system?'room-system':user?'room-user':'room-agent');
  const member=room.members[entry.role],author=entry.author||member?.name;
  const header=box('room-byline',entry.configured?node('strong','Configuration changed'):entry.integrate?node('strong','Patch integration'):
    user?node('strong','User'):author?uiValue(author):node('strong',labels[entry.role]??entry.role));
  const content=box('room-content',header);
  if(!system&&!user)el.append(face(entry.avatar??(entry.author===undefined?member?.avatar:undefined)));
  el.append(content);
  const task=entry.taskTitle??room.tasks.find(t=>t.id===entry.task)?.title;
  if(task)header.append(uiValue(task));
  if(entry.account)header.append(meta('Use account',entry.account));
  if(entry.target){
    const recipient=entry.recipient??room.members[entry.target]?.name;
    header.append(recipient&& !['all','note','revision'].includes(entry.target)?uiValue(recipient):node('span',labels[entry.target]));
  }
  if(entry.artifact){
    const order=currentPatches.indexOf(entry.token);
    if(order>=0)header.append(meta('Apply in order',order+1));
    else if(room.combined===entry.token)header.append(node('strong','Current delivery'));
    else header.append(node('span',room.results[entry.task]===entry.token?'Included in integration':'Previous patch'));
  }
  if(entry.conflict)header.append(meta('Conflicting execution',entry.conflict));
  if(!entry.discussion&&entry.decision)header.append(node('span',labels[entry.decision]));
  const time=new Date(entry.at);
  const stamp=uiValue(time,time.toLocaleTimeString(locale,{hour:'2-digit',minute:'2-digit',hour12:false}));
  stamp.title=time.toLocaleString(locale);
  if(!entry.discussion&&entry.cycle>1)header.append(meta('Revision',entry.cycle));
  header.append(stamp);
  if(entry.text&&!entry.integrate){
    if(user)content.append(box('user-message',uiValue(entry.text)));
    else{
      const text=box('message-text');
      text.dataset.i18nIgnore='';
      text.innerHTML=renderFileMarkdown(entry.text,{literalHtml:true});
      for(const link of text.querySelectorAll('a[href]')){
        link.target='_blank';link.rel='noopener noreferrer';
      }
      content.append(text);
    }
  }
  if(entry.error)content.append(node('div',problem(entry.error),'room-alert'));
  if(entry.token){
    const details=node('details');
    details.append(node('summary',entry.discussion?'Reply details':'Delivery details'));
    if(entry.discussion)details.append(node('span','Read-only discussion'));
    details.append(meta('Revision',entry.cycle),meta('Execution ID',entry.token));
    if(entry.workspace)details.append(meta('Checkout',entry.workspace));
    if(entry.artifact&&entry.workspace)details.append(delivery(entry));
    for(const c of entry.commands??[])details.append(line(meta('Command evidence',c.command),meta('Exit code',c.exit??'—')));
    if(entry.usage)details.append(line(meta('Input tokens',entry.usage.input_tokens??'—'),meta('Output tokens',entry.usage.output_tokens??'—')));
    content.append(details);
  }
  return el;
}
export const roomsView={manifest,messages,keywords:'Agent rooms 房间',
  mount({rpc,t,state,i18n,showConversationPane},catalog){
    const style=node('style',styles);document.head.append(style);
    const sidebar=node('button',null,'sidebar-row');sidebar.id='roomsButton';sidebar.hidden=true;
    sidebar.setAttribute('aria-controls','agentRooms');
    sidebar.innerHTML='<span class="icon-slot" data-icon="messageSquare"></span><span>Agent rooms</span>';
    document.querySelector('#taskCenterButton').after(sidebar);
    const recent=node('nav',null,'room-recent');recent.hidden=true;recent.setAttribute('aria-label','Recent rooms');
    document.querySelector('#sessionButton').before(recent);
    const panel=node('section');panel.id='agentRooms';panel.hidden=true;panel.setAttribute('aria-labelledby','roomsTitle');
    const title=node('span',null,'room-heading');title.id='roomsTitle';
    const selector=choice('Choose room',[]);
    const body=box('room-body'),alert=node('div',null,'room-alert');alert.setAttribute('role','status');
    const api=pluginClient(pluginTransport(rpc));
    const log=box('room-log'),jump=iconButton('arrowDown','Jump to latest');
    jump.classList.add('room-jump');jump.hidden=true;
    log.setAttribute('role','log');log.setAttribute('aria-label','Delivery history');log.tabIndex=0;
    const viewport=conversationScroll(log,jump);
    const stream=box('room-stream',log,jump);
    const drafts=new Map(),sending=new Map();
    let current,editor,session=0,timer,busy=false,loading=false,index,epoch,selectedId,lastId;
    const fresh=token=>token===session&&!panel.hidden&&catalog.guard('rooms');
    const pane={element:panel,heading:title,close};
    function remember(id){
      selectedId=id;
      history.replaceState({...history.state,cageRoom:id||true},'');
    }
    function showRecent(){
      const rooms=index?.rooms.filter(r=>r.status!=='archived').slice(0,4)??[];
      recent.hidden=!rooms.length;
      const signature=JSON.stringify(rooms.map(r=>[r.id,r.title,selectedId===r.id&&!panel.hidden]));
      if(recent.dataset.list===signature)return;
      recent.dataset.list=signature;
      recent.replaceChildren(...rooms.map(r=>{
        const item=node('button',null,'sidebar-row');
        item.innerHTML=codexIcon('messageSquare');
        item.append(uiValue(r.title));
        if(selectedId===r.id&&!panel.hidden)item.setAttribute('aria-current','page');
        item.onclick=()=>open(r.id);
        return item;
      }));
    }
    function warn(e){
      delete alert.dataset.readError;
      alert.textContent=e?.code==='plugin_invalid'?'Check room settings and input length.':
        ['plugin_stale','plugin_busy','plugin_forbidden'].includes(e?.code)?'Room changed. Review the latest state before continuing.':
        'Cannot confirm the operation. Refresh before trying again.';
    }
    async function write(operation,input){
      if(busy||!fresh(session)||sending.has(input.id))return;
      const submitted=['message','revise'].includes(operation)?drafts.get(input.id):null;
      if(submitted)sending.set(input.id,submitted);
      const token=session,requestId=crypto.randomUUID?.()??Array.from(crypto.getRandomValues(new Uint8Array(18)),
        n=>n.toString(16).padStart(2,'0')).join(''),entry=catalog.entry;
      busy=true;delete alert.dataset.readError;alert.replaceChildren();
      const rejected=receipt=>{
        if(receipt?.outcome!=='rejected')return false;
        if(fresh(token))alert.textContent=problem(receipt.error);
        return true;
      };
      let id;
      try{
        const result=await api.run(entry,operation,input,{requestId,confirmed:true});
        if(rejected(result.receipt))return;
        if(result.receipt.outcome!=='committed')throw Error();
        id=result.output.id;
      }catch(e){
        if(epoch!==entry.generation)return;
        const receipt=await api.receipt(entry.id,requestId).catch(()=>null);
        if(rejected(receipt))return;
        if(receipt?.outcome==='committed')id=receipt.roomId??input.id;
        else if(fresh(token)){
          warn(e);
          if(operation==='configure'&&e?.code!=='plugin_invalid'){
            editor.lock(['plugin_stale','plugin_busy','plugin_forbidden'].includes(e?.code)?
              'Room changed. Refresh to review your draft with the latest configuration.':alert.textContent);
          }
        }
      }finally{
        if(token===session)busy=false;
        if(submitted&&sending.get(input.id)===submitted)sending.delete(input.id);
      }
      // A reply can arrive after navigation. Retire only the exact draft
      // submitted by this request, including when its room is in the background.
      if(id&&submitted&&drafts.get(id)===submitted){
        drafts.delete(id);
        if(current?.id===id){
          const area=body.querySelector('.room-composer textarea');
          if(area){
            area.value='';area.style.height='';
            if(fresh(token))area.focus({preventScroll:true});
          }
          if(fresh(token))viewport.latest();
        }
      }
      if(!fresh(token)){
        if(id&&current?.id===id&&epoch===entry.generation)void refresh(id,true);
        return;
      }
      // Keep the editor's original baseline until the user asks to refresh.
      // An unconfirmed save must never be replayed by the refresh itself.
      if(!id&&operation==='configure')return;
      if(id)editor=null;
      if(id&&operation==='remove'){drafts.delete(id);lastId=null}
      if(id&&operation==='remove'){current=null;id=undefined;body.replaceChildren()}
      await refresh(id||current?.id,true);
    }
    let roomModels;
    function newRoom(template,editing=false){
      if(!index||busy)return;
      const previous=current;
      title.textContent=editing?'Edit configuration':'New room';
      title.removeAttribute('data-i18n-ignore');
      remember(null);showRecent();
      body.classList.remove('chat');
      session++;loading=false;current=null;alert.replaceChildren();selector.value='';
      editor=roomEditor({body,alert,index,t,models:()=>roomModels??state.models,
        peerModels:account=>api.read(catalog.entry,'models',{account}),template,editing,write,warn,cwd:state.active?.cwd??state.workspaceContext?.cwd??'',
        cancel:()=>{if(busy)return;if(!previous){close(true);return}editor=null;alert.replaceChildren();body.replaceChildren();remember(previous.id);void refresh(previous.id,true)}});
    }
    function render(room){
      const same=current?.id===room.id&&stream.isConnected;
      const progressOpen=same&&body.querySelector('.room-progress')?.open;
      const controlsTop=same?body.querySelector('.room-controls').scrollTop:0;
      const membersLeft=same?body.querySelector('.room-members').scrollLeft:0;
      const draft=drafts.get(room.id);
      if(draft&&draft.since!==room.since){
        draft.recipient='note';draft.task='';draft.since=room.since;
      }
      if(!same)log.replaceChildren();
      current=room;lastId=room.id;
      if(selectedId!==room.id)remember(room.id);
      title.dataset.i18nIgnore='';title.textContent=room.title;
      body.classList.add('chat');showRecent();
      const {id,version,status,members,results,tasks}=room,roles=Object.keys(members);
      const canRun=room.attempts<room.budget,active=runs(room),next=ready(room);
      const displayName=id=>members[id].name||t(labels[id]??id);
      const idle=idleRoom(room);
      const details=node('details',null,'room-details');
      details.open=!!(same&&body.querySelector('.room-details')?.open);
      const summary=node('summary');summary.append(node('span','Project brief'),' ',uiValue(room.title));
      details.append(summary,room.project?meta('Project',room.project):node('small','Text only'),box('room-goal',uiValue(room.goal)));
      if(room.base&&room.project)details.append(meta('Base commit',room.base));
      const board=box('room-board');
      board.style.setProperty('--columns',Math.min(4,roles.length));
      for(const role of roles){
        const working=active.some(a=>a.role===role&&!a.integrate),m=members[role];
        const card=node('section',null,working?'current':'');
        card.append(box('room-person',face(m.avatar),uiValue(displayName(role))));
        const account=index.accounts.find(a=>a.id===m.account);
        card.append(box('room-meta',m.account===''?node('span','Automatic by quota'):account?.name?uiValue(account.name):node('span',account?'Current account':'Account unavailable or changed.'),
          m.model?uiValue(m.model):node('span','Default model')));
        if(active.some(a=>a.discussion&&a.role===role))card.append(node('small','Read-only discussion'));
        for(const task of tasks.filter(task=>task.member===role)){
          const state=results[task.id]?'Passed':active.some(a=>a.task===task.id)?labels[status]:
            room.retryTasks?.includes(task.id)&&['blocked','unknown'].includes(status)?labels[status]:
            next.includes(task)?'Ready':'Awaiting handoff';
          const item=meta(state,task.title);
          item.dataset.task=task.id;
          card.append(item);
          if(task.dependsOn.length){
            const deps=box('room-meta',node('span','Prerequisites'));
            for(const dep of task.dependsOn)deps.append(uiValue(tasks.find(t=>t.id===dep).title));
            card.append(deps);
          }
        }
        board.append(card);
      }
      const talking=status==='paused'&&!tasks.length;
      const toolbar=line(node('strong',talking?'Discussion':labels[status]),node('span',talking?'':labels[room.mode]),meta('Attempts',room.attempts),uiValue('/'),uiValue(room.budget),node('span',accessLabels[executionAccess(room.executionAccess)],'room-permission'));
      const currentPatches=room.combined?[]:deliveries(room).map(item=>item.token);
      const expanded=new Set([...log.querySelectorAll('details[open]')].map(el=>el.dataset.token));
      // History is append-only. Preserve selected text, open evidence, links
      // and screen reader position when only another participant has replied.
      const old=Array.from(log.querySelectorAll(':scope > article'));
      if(!old.length)log.replaceChildren();
      room.history.forEach((item,i)=>{
        const key=JSON.stringify([item.at,item.token,item.role,item.avatar,item.author,item.recipient,item.taskTitle,i18n.locale,
          item.artifact&&[currentPatches.indexOf(item.token),room.combined===item.token,results[item.task]===item.token]]);
        if(old[i]?.roomKey===key&&old[i].roomText===item.text)return;
        const article=historyItem(item,room,i18n.locale,currentPatches);
        article.roomKey=key;article.roomText=item.text;
        const detail=article.querySelector('details');
        if(detail){detail.dataset.token=item.token;detail.open=expanded.has(item.token)}
        if(old[i])old[i].replaceWith(article);else log.append(article);
      });
      for(const extra of old.slice(room.history.length))extra.remove();
      if(!room.history.length)log.append(box('room-welcome',uiValue(room.goal),node('small','Notes are included in the next turn. Address a member to start a read-only discussion.')));
      const canSend=['paused','queued','running','review','blocked'].includes(status);
      const canRevise=canRun&&idle&&tasks.length>0;
      const composer=same&&body.querySelector('.room-composer')||box('composer room-composer');
      const text=composer.querySelector('textarea')??field('Room message',draft?.text??'','textarea');
      text.maxLength=4000;text.rows=2;text.placeholder='Message the room';
      if(!text.isConnected)composer.append(text);
      const targets=['note'];
      if(canRun&&['paused','review'].includes(status)&&!room.pending.length){
        if(room.budget-room.attempts>=roles.length)targets.push('all');
        targets.push(...roles);
      }
      const prior=draft?.recipient;
      const target=choice('Recipient',options(targets),targets.includes(prior)?prior:'note');
      for(const opt of target.options)if(members[opt.value]?.name){
        opt.textContent='@'+members[opt.value].name;opt.dataset.i18nIgnore='';
      }
      const send=button('Post message',()=>{
        if(!text.value.trim()){text.focus();return}
        let recipient=target.value;
        const message=text.value.trim().normalize('NFKC').toLowerCase();
        if(message.startsWith('@')){
          const matches=['all',...roles].filter(role=>{
            const names=role==='all'?['all','所有人','全体成员']:[members[role].name,
              ...(!members[role].name||[labels[role],messages[labels[role]]].includes(members[role].name)?
                [role,labels[role],messages[labels[role]]]:[])];
            return names.some(alias=>{
              if(!alias)return false;
              const prefix='@'+alias.normalize('NFKC').toLowerCase();
              return message.startsWith(prefix)&&(!message[prefix.length]||/[\s,:]/u.test(message[prefix.length]));
            });
          });
          if(matches.length!==1||!targets.includes(matches[0])||recipient!=='note'&&recipient!==matches[0]){
            alert.textContent='Choose an available recipient or remove the mention.';return;
          }
          recipient=matches[0];
        }
        return write('message',{id,version,text:text.value,target:recipient});
      },warn);
      target.hidden=send.hidden=!canSend;
      send.className='send-button';send.setAttribute('aria-label','Post message');send.title='Post message';
      send.innerHTML=codexIcon('arrowUp');
      const participants=box('room-members');
      participants.setAttribute('role','group');participants.setAttribute('aria-label','Room members');
      const rememberDraft=()=>{
        if(text.value||target.value!=='note'||revision.value)
          drafts.set(id,{text:text.value,recipient:target.value,task:revision.value,since:room.since});
        else drafts.delete(id);
      };
      const selectedFace=box('room-chosen');
      function selectMember(){
        selectedFace.replaceChildren();
        if(members[target.value])selectedFace.append(face(members[target.value].avatar));
        for(const el of participants.children)el.setAttribute('aria-pressed',String(el.dataset.member===target.value));
      }
      for(const role of roles){
        const chip=node('button',null,'room-chip');
        chip.dataset.member=role;
        chip.append(face(members[role].avatar),uiValue(displayName(role)));
        chip.title=displayName(role);
        if(active.some(a=>a.role===role&&!a.integrate)){
          chip.classList.add('working');chip.append(node('span','Replying','sr-only'));
        }
        chip.disabled=!targets.includes(role);
        chip.onclick=()=>{
          target.value=target.value===role?'note':role;
          selectMember();rememberDraft();text.focus();
        };
        participants.append(chip);
      }
      selectMember();
      target.onchange=()=>{selectMember();rememberDraft();text.focus()};
      text.oninput=()=>{rememberDraft();text.style.height='auto';text.style.height=text.scrollHeight+'px'};
      text.onkeydown=e=>{
        if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing&&e.keyCode!==229&&canSend){e.preventDefault();send.click()}
      };
      const footer=box('composer-footer',selectedFace,target,send);
      if(composer.lastChild===text)composer.append(footer);else composer.lastChild.replaceWith(footer);
      const revision=choice('Revision scope',[['','Entire workflow'],...tasks.map(t=>[t.id,t.title])]);
      const scopeWarning='Check unconfirmed runs first. A revision must cover all unconfirmed tasks.';
      for(const opt of revision.options)if(opt.value){
        opt.dataset.i18nIgnore='';
        opt.disabled=!canReviseTask(room,opt.value);
      }
      const previousScope=draft?.task;
      revision.onchange=rememberDraft;
      if(tasks.some(t=>t.id===previousScope))revision.value=previousScope;
      revision.className='room-revision';
      const actions=box('room-line room-actions');
      const add=(op,name,confirmText,highlight=false)=>{
        const b=button(name,()=>{
          if(op==='revise'&&!canReviseTask(room,revision.value||undefined)){
            alert.textContent=scopeWarning;revision.focus();return;
          }
          if(op==='revise'&&!text.value.trim()){alert.textContent='Write the new requirement in the message box first.';text.focus();return}
          if(confirmText&&!confirm(t(confirmText)))return;
          return write(op,{id,version,...(op==='revise'?{text:text.value,task:revision.value||undefined}:{})});
        },warn);
        b.dataset.operation=op;(['archive','remove','extend'].includes(op)?actions:toolbar).append(highlight?primary(b):b);
      };
      if((canRun||joining(room))&&status==='paused'){
        if((room.mode==='discussion'||!tasks.length)&&targets.includes('all'))toolbar.append(primary(button('Discuss with team',()=>{
          if(!text.value.trim()){text.focus();return}
          return write('message',{id,version,text:text.value,target:'all'});
        },warn)));
        if(room.pending.length)add('start','Resume discussion',null,true);
        else if(room.join)add('start','Combine patches',null,true);
        else if(tasks.length)add('start',room.mode==='auto'?'Start workflow':room.mode==='approval'?'Start stage':'Run one stage',null,room.mode!=='discussion');
      }
      if(['queued','running'].includes(status))add('pause','Pause after turn');
      if(['running','pausing'].includes(status))add('stop','Stop now','Stop the current run? Partial work may remain.');
      if((canRun||joining(room))&&['blocked','unknown'].includes(status))add('retry','Retry stage','Retry this task in a new checkout?');
      if(status==='review')add('accept','Accept delivery',null,true);
      if(canRevise){
        toolbar.append(revision);
        add('revise','Request revision','Restart selected tasks and invalidate their dependent approvals?');
      }
      if(idle)actions.append(button('Edit configuration',()=>newRoom(room,true),warn));
      if(['paused','blocked','review','accepted','unknown'].includes(status))add('archive','Archive room');
      if(status==='archived'){
        add('restore','Restore room');
        add('remove','Remove record','Delete the archived conversation and settings? Checkouts and patch files will stay on disk.');
      }
      if(!canRun&&room.budget<limits.budget&&idle)
        add('extend','Increase run limit','Allow up to four more Codex runs?');
      actions.append(button('Use team as template',()=>newRoom(room),warn));
      const more=node('details',null,'room-tools');
      more.open=!!(same&&body.querySelector('.room-tools')?.open);
      more.append(node('summary','Team and tasks'),details,board,actions);
      const strip=box('room-strip',participants,more);
      const controls=box('room-controls',strip,toolbar);
      if(!same)body.replaceChildren(controls,stream);else body.firstChild.replaceWith(controls);
      if(room.join)controls.append(node('small','Patch integration'));
      if(active.length){
        const progress=node('details',null,'room-progress');
        progress.open=!!progressOpen;
        const summary=node('summary');
        summary.append(node('span','Active runs'),' ',uiValue(active.length));
        progress.append(summary);
        for(const item of active){
          const date=new Date(item.started);
          const task=tasks.find(t=>t.id===item.task);
          progress.append(line(item.integrate?node('strong','Patch integration'):uiValue(displayName(item.role)),
            task?uiValue(task.title):node('span',''),
            ...(item.account?[meta('Use account',item.account)]:[]),node('span','Started at'),
            uiValue(date,date.toLocaleString(i18n.locale,{hour12:false})),meta('Execution ID',item.token)));
        }
        controls.append(progress);
      }
      if(room.error)controls.append(node('div',problem(room.error),'room-alert'));
      if(canRepairProject(room))controls.append(node('small',tasks.length?'Correct the Git project root in Edit configuration, save and start the workflow again.':'For text only, clear the Git project root in Edit configuration, save and ask again.'));
      if(canRevise&&revision.querySelector('option:disabled'))controls.append(node('small',scopeWarning));
      if(!canRun&&!joining(room)&&room.budget===limits.budget&&['paused','blocked','unknown'].includes(status))controls.append(node('small','No runs left. Reuse the team to continue in a new room.'));
      if(canSend||canRevise){
        if(!composer.isConnected)body.append(composer);
      }else composer.remove();
      controls.scrollTop=controlsTop;
      participants.scrollLeft=membersLeft;
      if(!same)viewport.latest();else viewport.update();
    }
    async function refresh(id=selectedId,force=false){
      if(!fresh(session)||busy||loading&&!force)return;
      if(force){session++;loading=false}
      const token=session,entry=catalog.entry;
      loading=true;
      editor?.lock?.('Refreshing configuration…');
      if(force&&editor){
        editor.refreshModels(true);
        // A failed catalog request must not block configuration recovery
        // or replace the main composer's model selection.
        void rpc('model/list',{limit:200}).then(result=>{
          if(fresh(token)&&editor&&Array.isArray(result?.data)){
            roomModels=result.data;
            editor.refreshModels();
          }
        }).catch(()=>{});
      }
      try{
        const list=await api.read(entry,'list',{});
        if(!fresh(token)||busy)return;
        index=list;
        showRecent();
        const selected=id??list.rooms.find(r=>r.status!=='archived')?.id??list.rooms[0]?.id;
        const optionsKey=JSON.stringify([i18n.locale,list.rooms.map(r=>[r.id,r.title,r.status==='archived'])]);
        if((!editor||force)&&selector.optionsKey!==optionsKey){
          selector.optionsKey=optionsKey;
          selector.replaceChildren(new Option(t('Choose room'),''),...list.rooms.map(r=>{
            const opt=new Option((r.status==='archived'?'[ '+t('Archived')+' ] ':'')+r.title,r.id);
            opt.dataset.i18nIgnore='';return opt;
          }));
        }
        selector.value=editor?'':selected??'';
        if(editor){
          // A new room (including one copied from a template) has no saved
          // version. Only refresh the exact room being edited.
          if(!editor.id)return editor.refreshAccounts(list);
          if(!list.rooms.some(r=>r.id===editor.id))return editor.lock('This room is unavailable. Choose another room.');
          const room=await api.read(entry,'room',{id:editor.id});
          if(!fresh(token)||busy)return;
          if(!idleRoom(room)||room.run||room.history.length>=160)
            return editor.lock('This room cannot be edited now. Your draft is still here. Refresh to check again.');
          editor.refresh(room,list);
          return;
        }
        if(selected&&!list.rooms.some(r=>r.id===selected)){
          current=null;body.replaceChildren();log.replaceChildren();
          alert.dataset.readError='';alert.textContent='This room is unavailable. Choose another room.';
          title.textContent=t('Agent rooms');return;
        }
        if(!selected){newRoom();return}
        if(alert.hasAttribute('data-read-error')){alert.replaceChildren();delete alert.dataset.readError}
        if(selectedId!==selected)remember(selected);
        if(!force&&current?.id===selected&&current.version===list.rooms.find(r=>r.id===selected)?.version)return;
        const room=await api.read(entry,'room',{id:selected});
        if(fresh(token)&&!busy&&!editor)render(room);
      }catch(e){
        if(fresh(token)&&editor?.id)editor.lock('Could not load the room. Refresh to try again.');
        else if(fresh(token)&&(!alert.textContent||alert.hasAttribute('data-read-error'))){
          alert.dataset.readError='';alert.textContent='Could not load the room. Refresh to try again.';
        }
      }
      finally{if(token===session)loading=false}
    }
    selector.onchange=()=>{
      if(busy||!selector.value){selector.value=selectedId??'';return}
      open(selector.value);
    };
    const back=iconButton('chevronLeft','Back to chat',()=>close(true));
    const switchRoom=node('label',null,'room-switch');
    const chevron=node('span');chevron.innerHTML=codexIcon('chevronDown');
    switchRoom.append(node('strong','Agent rooms'),chevron,selector);
    const create=button('New room',()=>newRoom(),warn);
    create.prepend(document.createRange().createContextualFragment(codexIcon('plus')));
    panel.append(box('room-head',back,switchRoom,create,
      // The header is shared across rooms. A stalled read must not disable
      // refresh in the next room. The session token discards late responses.
      iconButton('refreshCw','Refresh',()=>{void refresh(selectedId,true)})),alert,body);
    document.querySelector('.conversation-shell').append(panel);
    function close(focus=false){
      if(panel.hidden)return;
      session++;clearInterval(timer);
      busy=loading=false;editor=current=null;
      if(history.state?.cageRoom){
        const {cageRoom,...rest}=history.state;
        history.replaceState(rest,'');
      }
      sidebar.removeAttribute('aria-current');
      pane.restore();
      body.replaceChildren();log.replaceChildren();alert.replaceChildren();selector.replaceChildren();selector.optionsKey=null;
      selectedId=null;showRecent();
      if(focus)document.querySelector('#prompt').focus({preventScroll:true});
    }
    function open(id,restore=false){
      if(!catalog.guard('rooms'))return;
      showConversationPane(pane);
      if(!restore&&!history.state?.cageRoom)history.pushState({...history.state,cageRoom:id||true},'');
      sidebar.setAttribute('aria-current','page');
      if(current&&current.id===id&&!editor){body.querySelector('textarea')?.focus();return}
      session++;loading=busy=false;editor=current=null;roomModels=undefined;
      body.replaceChildren();log.replaceChildren();alert.replaceChildren();
      title.removeAttribute('data-i18n-ignore');title.textContent='Agent rooms';
      remember(id);showRecent();
      selector.focus({preventScroll:true});
      void refresh(id,true);
      clearInterval(timer);
      timer=setInterval(()=>{if(!document.hidden){if(editor)editor.refreshModels();else void refresh()}},2000);
    }
    function restorePane(){
      const id=history.state?.cageRoom;
      if(!id)return false;
      open(typeof id==='string'?id:null,true);return true;
    }
    catalog.subscribe(()=>{
      const next=catalog.guard('rooms')?.generation;
      if(epoch===next)return;
      epoch=next;
      close();index=null;lastId=null;drafts.clear();sending.clear();showRecent();
      if(next)restorePane();
    });
    i18n.subscribe(()=>{
      if(current&&!panel.hidden)render(current);
    });
    sidebar.onclick=()=>{
      if(!panel.hidden){showConversationPane(pane);return}
      open(lastId);
    };
    return {views:[{id:'rooms',title:'Agent rooms',button:'roomsButton',pane:'agentRooms',restorePane}]};
  }
};
