import styles from './memory.css' with {type:'text'};
import {messages} from './memory-messages.js';
import {createControl} from '../../../public/standard-controls.js';
import manifest from './cage-memory.manifest.json' with {type:'json'};
import {injectionHistory} from './memory-injections.js';
import {memoryAccess} from './memory-plugin-client.js';
import {installMemoryPlugin,memoryRequest,rememberCommand} from './memory-plugin.js';
import {group} from '../../../public/panel-kit.js';

export const memoryView={
  manifest,messages,
  settingsTitle:'Voice and memory',
  keywords:'记忆 memory',
  serviceHint:'在常规 → 本地共享记忆中切换服务',
  mount({state,rpc,notify:toast,t},plugins){
    const style=document.createElement('style');
    style.textContent=styles;
    document.head.append(style);
    const sidebar=createControl('button',{id:'memoryCenterButton',className:'sidebar-row',hidden:true});
    sidebar.setAttribute('aria-haspopup','dialog');
    sidebar.setAttribute('aria-controls','memoryCenter');
    sidebar.innerHTML='<span class="icon-slot" data-icon="bookMarked"></span><span>Memory center</span>';
    document.querySelector('#taskCenterButton').after(sidebar);
    const dialog=document.createElement('dialog');
    dialog.id='memoryCenter';
    dialog.className='cage-menu';
    dialog.setAttribute('aria-labelledby','memoryTitle');
    dialog.innerHTML=`<header class="dialog-header">
      <strong id="memoryTitle"><span class="icon-slot" data-icon="bookMarked"></span><span>Memory center</span></strong>
    </header><div data-memory-body></div><div class="memory-status" role="status"></div>`;
    for(const [action,title,icon] of [['refresh','Refresh','refreshCw'],['close','Close memory center','x']]){
      const button=createControl('button',{className:'icon-button small',title});
      button.dataset[action]='';
      button.innerHTML='<span class="icon-slot" data-icon="'+icon+'"></span>';
      dialog.querySelector('header').append(button);
    }
    document.body.append(dialog);
    const memory=installMemoryPlugin({plugins,state,rpc,notify:toast});
    let settings;
    plugins.subscribe(()=>{
      if(!settings)return;
      const current=plugins.entry;
      settings.hidden=!current;
      if(settings.generation!==current?.generation||!current){
        settings.open=false;
        settings.replaceChildren(settings.querySelector('summary'));
        settings.generation=current?.generation;
      }
    });
    return {
      userMessage:injectionHistory({state,rpc,plugins}),
      views:[{id:'center',title:'Memory center',button:'memoryCenterButton',dialog:'memoryCenter'}],
      settings(){
        const section=settings=group('Local shared memory');
        section.hidden=!plugins.entry;
        section.generation=plugins.entry?.generation;
        section.ontoggle=()=>{
          if(section.open&&plugins.entry&&section.childElementCount===1)void memory(section,state.active);
        };
        return section;
      },
      commands:[{
        id:'remember',title:'/remember',icon:'file',label:'Save memory',pending:'Saving local memory…',
        get description(){return t('Save directly without sending to Codex. Scope: global (default), project or session.')},
        parse:rememberCommand,
        async run({thread,current,clear},parsed){
          const {scope,text}=parsed;
          const pluginGuard=plugins.guard('remember');
          if(!pluginGuard)return toast(t('Memory is unavailable. Your draft was kept.'));
          const target=scope==='session'?(thread?.cageRoot||thread?.id):scope==='project'?(thread?.projectless?null:thread?.cwd):'';
          if(!text)return toast(t('Enter the text to save after /remember.'));
          if(scope==='project'&&!target)return toast(t('Open a project conversation before using /remember project.'));
          if(scope==='session'&&!target)return toast(t('Open a conversation before using /remember session.'));
          const access=memoryAccess({rpc,plugins,thread,current});
          const result=await memoryRequest(p=>access({...p,pluginGuard}),{action:'add',scope,target,text,pinned:true},message=>{if(current())toast(message)},current);
          if(!result||!current())return;
          clear();
          if(!result.duplicateId&&!result.parts)toast(t('Saved to local shared memory'));
        }
      }]
    };
  }
};
