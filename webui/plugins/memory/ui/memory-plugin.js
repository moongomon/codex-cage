import {ui} from '../../../public/ui-values.js';
import {memoryAccess} from './memory-plugin-client.js';
import {installMemoryCenter,memoryToggle,renderCenter} from './memory-center.js';
import {node,button,choice,field,labeled,row,group,controlModel} from '../../../public/panel-kit.js';

// Only an explicit slash command may consume the composer without a model turn.
export function rememberCommand(input){
  const match=input.trim().match(/^\/remember(?:\s+(global|project|session)(?=\s|$))?(?:\s+([\s\S]*))?$/i);
  if(match)return {scope:match[1]?.toLowerCase()||'global',text:match[2]||''};
}

// Keep the same explanations in the dialog, settings and slash command.
// The legacy bridge returns the same safe messages without a plugin code.
const memoryProblems=new Map([
  ['请填写有效的项目绝对路径或关键词。','Enter a valid absolute project path or keyword.'],
  ['条件优先召回需要内置本地记忆。','Conditional priority requires built-in memory.'],
  ['记忆内容需为 1–600 字。','Enter nonblank text, up to 600 characters.'],
  ['内容可能含敏感信息，未保存。','This memory may contain sensitive information. Remove any credentials before saving.'],
  ['修改内容与其他偏好冲突，原记忆未更改。','This edit conflicts with another preference. The original memory is unchanged.'],
  ['存在重复或不可用的记忆。','A memory already exists or is unavailable. No changes were saved.'],
  ['记忆已变化，请刷新后重试。','This memory changed elsewhere. Refresh before trying again.'],
  ['记忆库已达 240 KB，请先清理旧条目。','The memory library is full (240 KB). Remove unused notes before saving.'],
  ['最多保存 1000 条记忆。','The library holds up to 1,000 memories. Remove unused notes before saving.']
]);

// Keep the unsaved input intact on cancellation or a stale confirmation.
export async function memoryRequest(call,params,notify,current=()=>true){
  const t=globalThis.__codexWebuiI18n.t;
  async function send(input){
    try{return await call(input)}
    catch(error){
      const message=memoryProblems.get(error.message);
      if(message)throw Error(t(message));
      if(error.code==='plugin_busy')throw Error(t('Memory is busy. Refresh and check your changes before retrying.'));
      if(error.code==='plugin_unavailable')throw Error(t('Memory service unavailable.'));
      throw error;
    }
  }
  let result=await send(params);
  if(!result||result.provider!=='builtin')return result;
  if(result.similarId){
    const matches=[result.similarId,...result.additionalIds??[]].map(id=>result.items.find(r=>r.id===id));
    if(!current()||matches.some(r=>!r))return;
    const message=matches.length===1?'A similar memory exists. Keep both?\n\nExisting memory\n{old}\n\nYour text\n{next}':
      'Similar memories exist. Keep all of them?\n\nExisting memories\n{old}\n\nYour text\n{next}';
    if(!confirm(t(message,{old:matches.map(r=>r.text).join('\n\n'),next:params.text})))return;
    const [first,...rest]=matches;
    const retry={...params,keepBothId:first.id,keepBothVersion:first.version};
    if(rest.length)retry.alsoKeep=rest.map(({id,version})=>({id,version}));
    result=await send(retry);
    if(result.similarId)throw Error(t('The matches have changed. Review the memories and try again.'));
  }
  if(result.parts&&current()){
    const saved=result.parts.filter(p=>p.status==='saved').length;
    const duplicates=result.parts.filter(p=>p.status==='duplicate').length;
    const conflicts=result.parts.filter(p=>p.status==='conflict');
    if(conflicts.length){
      alert(t('Saved {saved}. Skipped {duplicates} duplicates. These preferences conflict and were not saved.\n\n{notes}',{
        saved,duplicates,notes:conflicts.map(p=>p.text).join('\n')
      }));
      if(!saved)return;
    }else notify(ui`${t('Memories saved')} ${saved}  ${t('Duplicates skipped')} ${duplicates}`);
  }
  if(result.duplicateId){
    const item=result.items.find(r=>r.id===result.duplicateId);
    notify(t(item?.enabled?'An equivalent memory already exists. Kept the original.':'This memory already exists and is disabled.'));
  }
  return result;
}

function memoryLearning({enabled,organization,semantic,candidates=[],pending=0,error},update,labels,targets,t,available,center){
  const panel=node('section',null,'memory-learning');
  const toggle=()=>{
    if(!enabled||confirm(t('Stop learning on all shared workstations and clear unconfirmed observations? Saved memories will remain.')))
      return update({action:'learningSwitch',enabled:!enabled});
  };
  const help='Analyze repeated preferences locally across shared accounts. Suggestions stay out of model context until saved.';
  const controls=row();
  if(center)panel.append(memoryToggle('Automatic learning',help,enabled,toggle),controls);
  else{
    controls.append(node('strong','Automatic learning'),button(enabled?'Disable learning':'Enable learning',toggle));
    panel.append(controls,node('small',help));
  }
  if(organization){
    const section=node('section');
    section.append(node('strong','Continuous organization'),
      node('small','Group similar user messages locally and show recurring topics for review. Also organize known response preferences. Only the latest organization can be undone.'),
      button(organization.enabled?'Pause organization':'Enable organization',()=>{
        if(organization.enabled||confirm(t('Organize memories and store local embeddings and one example per recurring topic for all shared accounts to review?')))
          return update({action:'organizationSwitch',enabled:!organization.enabled});
      }));
    if(semantic&&organization.enabled)section.append(
      node('strong','Semantic statistics'),
      row(node('small',ui`Messages analyzed ${semantic.messages}`),
        node('small',ui`Independent conversations ${semantic.conversations}`),
        node('small',ui`Topics in multiple conversations ${semantic.recurring}`)),
      node('small','Counts cover retained samples from the last 30 days. Suggestions also require the conversation threshold and two UTC dates.'));
    if(organization.conflicts)section.append(node('small','Conflicting preferences were left unchanged.'));
    if(organization.undoId)section.append(button('Undo latest organization',()=>{
      if(confirm(t('Restore the previous wording and pause organization?')))
        return update({action:'organizationUndo',id:organization.undoId});
    }));
    panel.append(section);
  }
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
  function suggestion({id,text,scope,target,count,state,pattern,evidence=[]}){
    const card=node('article');
    const meta=row(node('small',labels[scope]),ui`${target}`,node('small',ui`Independent conversations ${count}`));
    if(state==='conflict')meta.prepend(node('strong','Review conflict'));
    if(pattern){
      meta.prepend(node('strong','Recurring topic'));
      meta.append(node('small',ui`UTC dates ${pattern.days}`),
        node('small',ui`Mean similarity ${pattern.similarity+'%'}`));
      card.append(meta,node('small','One example from related conversations. Similar messages may disagree. Edit to describe what to remember.'));
    }
    else if(state==='confirm')meta.prepend(node('strong','Ready for review'));
    if(state==='observing')meta.prepend(node('small','Collecting evidence'));
    if(!pattern)card.append(meta);
    card.append(node('div',ui`${text}`));
    if(state==='conflict')card.append(node('small','Saving or declining closes all suggestions on this topic. Check existing notes first.'));
    if(evidence.length)card.append(group('View evidence',...evidence.map(value=>{
      const stamp=new Date(value);
      return node('div',ui`${Number.isFinite(stamp.getTime())&&stamp.toISOString()===value?stamp:value}`);
    })));
    const actions=row(...(pattern?[]:[button('Save memory',()=>update({action:'candidateSave',id,text,scope,target}))]),
      button('Edit',()=>{
        const editor=field('Edit suggestion',pattern?'':text,'textarea');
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

function priorityEditor(item,currentProject){
  const {priorityWhen:when,pinned}=item;
  const initial=when?'conditional':pinned?'always':'as-needed';
  const mode=choice('Recall priority',[
    ['as-needed','On demand'],['always','Priority'],['conditional','Conditional priority']
  ],initial);
  const panel=node('div',null,'memory-conditions');
  const projects=field('Project paths',when?.projects?.join('\n'),'textarea');
  const keywords=field('Keywords',when?.keywords?.join('\n'),'textarea');
  const lines=input=>input.value.split('\n').map(v=>v.trim()).filter(Boolean);
  panel.append(node('small','Any matching project or keyword gives this memory priority. Otherwise it is recalled on demand.'),
    labeled(projects),node('small','One absolute path per line, including subfolders. Up to 8 paths.'));
  if(currentProject)panel.append(button('Use current project',()=>{
    projects.value=[...new Set([...lines(projects),currentProject])].join('\n');
    projects.focus();
  }));
  panel.append(labeled(keywords),node('small','One keyword per line, ignoring case. Up to 16 keywords, 80 characters each.'));
  mode.onchange=()=>{panel.hidden=mode.value!=='conditional'};
  mode.onchange();
  const values=()=>[mode.value,projects.value,keywords.value];
  const original=values();
  const dirty=()=>values().some((v,i)=>v!==original[i]);
  const params=()=>{
    if(!dirty())return {};
    return mode.value==='conditional'?{priorityWhen:{projects:lines(projects),keywords:lines(keywords)}}:
      {pinned:mode.value==='always'};
  };
  return {mode,panel,params,dirty,drafts:()=>dirty()?values():[]};
}

export function installMemoryPlugin({plugins,state,rpc,notify}){
  installMemoryCenter(plugins,(container,center)=>memory(container,state.active,center));
  async function memory(container,thread,center){
    const generation=plugins.entry?.generation;
    const summary=container.querySelector('summary');
    let epoch;
    const access=memoryAccess({rpc,plugins,thread,current:()=>current()});
    const call=async params=>{
      if(center){
        const pluginGuard=plugins.guard('center');
        if(!pluginGuard||!current())throw Error('记忆设置已变化，请刷新后重试。');
        params={...params,pluginGuard};
      }
      try{
        const result=await access(params.action==='list'||epoch===undefined?params:{...params,expectedEpoch:epoch});
        if(center&&(result.provider!=='builtin'||!result.enabled)){
          center.revoke();
          return;
        }
        return result;
      }finally{
        if(center||['provider','switch','learningSwitch','capture','thresholds','candidateClear'].includes(params.action))
          void plugins.refresh(true);
      }
    };
    const targets={global:'',project:thread?.projectless?null:thread?.cwd,session:thread?.cageRoot||thread?.id};
    const labels={global:'Global',project:'Project',session:'Session'};
    const t=globalThis.__codexWebuiI18n.t;
    let query='',scopeFilter='',draft,scopeDraft,priorityDraft;
    const edits=new Map();
    if(center)center.hasEdits=()=>priorityDraft?.dirty()||[...edits.values()].some(({editor,original,priority})=>
      editor.value!==original.text||priority?.dirty());
    const current=()=>center?center.current():generation===plugins.entry?.generation&&container.isConnected&&container.getClientRects().length>0;
    if(center)center.drafts=()=>[
      draft?.value,
      ...priorityDraft?.drafts()??[],
      ...[...edits.values()].flatMap(e=>e.priority?.drafts()??[]),
      ...[...edits.values()].filter(e=>e.editor.value!==e.original.text).map(e=>e.editor.value),
      ...(center.dirty?.()?[...container.querySelectorAll('.memory-thresholds input')].map(i=>i.name+' = '+i.value):[])
    ].filter(Boolean);
    if(center)center.reload=()=>update({action:'list'});
    async function update(params){
      if(container.inert||center&&!current())return;
      container.inert=true;
      center?.busy(true);
      center?.report('');
      try{
        const result=await memoryRequest(call,params,center?.report??notify,current);
        if(!result||!current())return;
        if(params.action==='edit'||params.action==='delete'||params.action==='autoUndo')edits.delete(params.id);
        if(params.action==='list'||params.action==='provider')edits.clear();
        if(center){
          const preserve=!['list','thresholds','provider'].includes(params.action)&&center.dirty?.();
          center.pendingForm=preserve?container.querySelector('.memory-thresholds'):null;
          if(params.action==='add'||params.action==='provider'){draft=null;scopeDraft=null;priorityDraft=null}
          if(params.action==='list')priorityDraft=null;
          if(params.action==='provider')center.page='library';
          if(params.action==='thresholds')center.report(t('Thresholds saved.'));
          if(params.action==='add'&&!result.duplicateId&&!result.parts)center.report(t('Saved to local shared memory'));
        }
        render(result);
        if(params.action==='historyReview'){
          const status=node('small','History reviewed. Refresh to see the latest learning results.');
          status.setAttribute('role','status');
          container.querySelector('.memory-learning')?.prepend(status);
        }
      }catch(e){
        if(!center)throw e;
        if(!current())return;
        if(params.action==='list'&&container.querySelector('.skeleton'))container.replaceChildren();
        const messages={
          '记忆设置已变化，请刷新后重试。':'Settings changed elsewhere. Refresh before trying again.',
          '无效的记忆阈值。':'Check the threshold values.',
          '请先启用内置本地记忆。':'Thresholds require the built-in memory service.',
          '本地记忆已关闭。':'Memory is off'
        };
        if(e.code==='plugin_stale'||e.code==='plugin_disabled')
          return center.report(t('Settings changed elsewhere. Refresh before trying again.'),true);
        center.report(Object.hasOwn(messages,e.message)?t(messages[e.message]):ui`${e.message}`,true);
      }finally{container.inert=false;center?.busy(false)}
    }
    function render(snapshot){
      epoch=snapshot.epoch;
      let {enabled,items,provider="builtin",capture=true,error,learning}=snapshot;
      if(provider!=='builtin')learning=null;
      const pause=()=>!learning?.enabled||!enabled||!capture||
        confirm(t('This pauses learning and clears pending suggestions on all shared workstations. Continue?'));
      const source=choice('Memory service',[['builtin','Built-in local MCP'],['socket','Custom local MCP'],['off','Disable memory']],provider);
      const switcher=row(source,button('Apply service',()=>(!center||center.discard())&&(source.value==='builtin'||pause())&&update({action:'provider',provider:source.value})));
      const hint=node('small','This setting applies to all shared workstations. A custom service must provide a compatible interface at ~/.cage-memory/provider.sock. Existing notes stay in place.');
      if(error||provider==='off'){
        if(center)return renderCenter(center,snapshot,{switcher,hint},update);
        container.replaceChildren(summary,switcher,hint,node('small',error?ui`${error}`:'Memory is off'));
        return;
      }
      const scope=scopeDraft??choice('Memory scope',Object.entries(labels).filter(([k])=>k==='global'||targets[k]),'global');
      const content=draft??field('Memory text','','textarea');
      const createPriority=provider==='builtin'?(priorityDraft??priorityEditor({},targets.project)):null;
      if(center){draft=content;scopeDraft=scope;priorityDraft=createPriority}
      content.maxLength=600;
      const search=field('Search memories',query,'search');
      const filterScope=choice('Filter by scope',[['','All scopes'],...Object.entries(labels)],scopeFilter);
      const list=node('div',null,'memory-list');
      function filter(){
        list.replaceChildren();
        query=search.value;
        scopeFilter=filterScope.value;
        // Keep unsaved edits tied to their original revision, even if a
        // different action returns a newer snapshot while editing.
        const removed=[...edits.values()].filter(({original})=>!items.some(r=>r.id===original.id));
        for(const item of [...items,...removed.map(r=>r.original)]){
          const {id,version,text,target,scope,enabled}=item;
          if(scopeFilter&&scope!==scopeFilter)continue;
          const {projects=[],keywords=[]}=item.priorityWhen??{};
          if(![text,target,...projects,...keywords].join(' ').toLowerCase().includes(search.value.toLowerCase()))continue;
          const body=node('div',ui`${text}`);
          body.style.whiteSpace='pre-wrap';
          const card=node('div');
          card.className='memory-entry';
          card.dataset.enabled=String(enabled);
          function edit(){
            if(!edits.has(id)){
              const editor=field('Edit memory',text,'textarea');
              editor.maxLength=600;
              const priority=provider==='builtin'?priorityEditor(item,targets.project):null;
              edits.set(id,{editor,original:item,priority});
            }
            const {editor,original,priority}=edits.get(id);
            const stale=original.version!==version||removed.some(r=>r.original===item);
            const save=button('Save',()=>update({action:'edit',id,version:original.version,text:editor.value,enabled,...priority?.params()}));
            save.disabled=stale;
            const cancel=button('Cancel',()=>{
              edits.delete(id);
              if(stale)return filter();
              body.replaceChildren(ui`${text}`);
              actions.hidden=false;
            });
            body.replaceChildren(editor);
            if(priority)body.append(priority.mode,priority.panel);
            body.append(row(save,cancel));
            if(stale)body.prepend(node('small','This memory changed elsewhere. Refresh before trying again.','tool-error'));
            actions.hidden=true;
          }
          const actions=row(button('Edit',()=>{edit();edits.get(id).editor.focus()}),button(enabled?'Disable':'Enable',()=>update({action:'edit',id,version,text,enabled:!enabled})),
          button('Delete',()=>{if(confirm(t('Delete this shared memory?')))return update({action:'delete',id,version})}));
          if(!item.priorityWhen)actions.append(button(item.pinned?'Recall as needed':'Prioritize recall',()=>update({action:'edit',id,version,text,enabled,pinned:!item.pinned})));
          const learned=learning?.autoIds?.includes(id);
          if(learned)actions.append(button('Undo automatic save',()=>{
            if(confirm(t('Remove this learned memory from all shared workstations and prevent it from being learned again?')))
              return update({action:'autoUndo',id,version});
          }));
          const meta=row(node('small',labels[scope]),node('small',learned?'Learned automatically':item.automatic?'Automatic':'Manual'));
          if(item.pinned)meta.append(node('small','Priority','memory-priority'));
          if(item.priorityWhen)meta.append(node('small','Conditional priority','memory-priority'));
          if(!enabled)meta.append(node('small','Disabled'));
          if(target)meta.append(node('small',ui`${target}`));
          if(edits.has(id))edit();
          card.append(meta,body);
          for(const [label,values] of [['Project paths',projects],['Keywords',keywords]]){
            if(values.length)card.append(row(node('small',label),...values.map(value=>node('small',ui`${value}`))));
          }
          card.append(actions);
          list.append(card);
        }
        if(!list.childElementCount)list.append(node('small','No matching memories'));
      }
      filterScope.onchange=search.oninput=filter;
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
      const learningView=learning?memoryLearning(learning,update,labels,targets,t,enabled&&capture,center):document.createDocumentFragment();
      const help=node('small','Shared workstations use one local database. Built-in recall combines keywords and local semantic matching when available. Recalled notes go to the current model. Use /remember followed by text to save a global note without sending a message to Codex. Use /remember project or /remember session to limit its scope.');
      const files=[button('Import',()=>file.click()),file,button('Export',()=>{
        const a=node('a');
        a.download='local-memory.json';
        a.href=URL.createObjectURL(new Blob([JSON.stringify(items)],{type:'application/json'}));
        a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);
      })];
      const save=button('Add memory',()=>update({action:'add',scope:scope.value,target:targets[scope.value],text:content.value,...createPriority?.params()}));
      const add=row(scope,save);
      if(createPriority){
        add.insertBefore(createPriority.mode,save);
        add.append(createPriority.panel);
      }
      if(center){
        save.classList.add('primary-action');
        content.placeholder='What should be remembered?';
        return renderCenter(center,snapshot,{switcher,hint,help,pause,learningView,search,filterScope,content,add,list,files},update);
      }
      container.replaceChildren(summary,switcher,hint,learningView,
        row(button(capture?'Disable automatic capture':'Enable automatic capture',()=>pause()&&update({action:'capture',capture:!capture}))),
        node('small','After a successful turn, save explicit preferences for language, detail, conclusion order, project package manager and testing. Keep one note per topic and respect manual changes and deletions.'),
        help,row(button(enabled?'Disable automatic recall':'Enable automatic recall',()=>pause()&&update({action:'switch',enabled:!enabled})),
          button('Refresh',()=>update({action:'list'})),...files),content,add,search,list);
    }
    try{await update({action:'list'})}
    catch(e){container.append(node('small',ui`Could not read local memory ${e.message}`))}
  }
  return memory;
}
