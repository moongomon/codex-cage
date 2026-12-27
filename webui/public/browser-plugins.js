import {catalogTransport,PluginCatalog} from './cage-plugins.js';
import {reservations} from './plugin-reservations.js';
import {views} from './bundled-views.js';

export class BrowserPlugins{
  constructor(context,definitions=views){
    this.t=context.t;
    this.notify=context.notify;
    this.settingsTitle='Voice';
    this.keywords='';
    this.catalogs=[];
    this.panels=[];
    this.settingsPages=new Map();
    this.messageViews=[];
    this.commands=[];
    this.views=[];
    // Catalog responses already include every bundle. Share a single
    // synchronous refresh wave, never cache across reconnects or retries.
    const fetchCatalog=catalogTransport(context.rpc);
    let batch;
    const load=signal=>{
      if(!batch||batch.signal.aborted){
        const group=batch={signal,promise:fetchCatalog(signal)};
        queueMicrotask(()=>{if(batch===group)batch=null});
      }
      return batch.promise;
    };
    for(const def of definitions){
      const {manifest}=def;
      const catalog=new PluginCatalog(load,manifest);
      if(def.messages)context.i18n.register(def.messages);
      const binding=def.mount(context,catalog);
      this.catalogs.push(catalog);
      if(binding.userMessage)this.messageViews.push(binding.userMessage);
      if(binding.settingsPage)this.settingsPages.set(binding.settingsPage,binding);
      else if(binding.settings)this.panels.push(binding.settings);
      this.settingsTitle=def.settingsTitle??this.settingsTitle;
      if(!binding.settingsPage)this.keywords+=' '+(def.keywords??'');
      for(const command of binding.commands??[]){
        if(!manifest.contributes.commands?.some(c=>c.name===command.id))continue;
        this.commands.push(Object.assign(Object.create(command),{local:true,visible:()=>!!catalog.guard(command.id)}));
      }
      for(const view of binding.views??[]){
        const spec=manifest.contributes.views?.find(v=>v.id===view.id);
        if(!spec)continue;
        const visible=()=>!!catalog.guard(view.id);
        this.views.push({...view,visible,surfaces:spec.surfaces});
        catalog.subscribe(()=>{
          document.getElementById(view.button).hidden=!visible();
          for(const action of document.querySelectorAll('[data-plugin-action]'))
            if(action.dataset.pluginAction===view.button)action.hidden=!visible();
        });
      }
    }
  }
  userMessage(el){for(const render of this.messageViews)render(el)}
  connect(){return Promise.all(this.catalogs.map(c=>c.connect()))}
  disconnect(){for(const c of this.catalogs)c.disconnect()}
  refresh(force){return Promise.all(this.catalogs.map(c=>c.refresh(force)))}
  subscribe(fn){for(const c of this.catalogs)c.subscribe(fn)}
  settings(){return this.panels.map(render=>render())}
  quickActions(){return this.views.filter(v=>v.surfaces.includes('quickActions')).map(v=>[this.t(v.title),v.button])}
  restorePane(){return this.views.some(view=>view.visible()&&view.restorePane?.())}
  contains(path){return this.views.some(v=>[v.button,v.dialog,v.pane].some(id=>id&&path.includes(document.getElementById(id))))}
  bindAction(action,id){
    const view=this.views.find(v=>v.button===id);
    if(view){action.dataset.pluginAction=id;action.hidden=!view.visible()}
  }
  parse(text){
    for(const command of this.commands){
      const parsed=command.parse(text);
      if(parsed)return {id:command.id,pending:command.pending,label:command.label,run:ctx=>command.run(ctx,parsed)};
    }
    const name=text.trim().split(/\s+/,1)[0].toLowerCase();
    if(reservations.some(r=>name==='/'+r.command))return {
      id:'unavailable',pending:'Unavailable',label:'Unavailable',
      run:()=>this.notify(this.t('Plugin unavailable. Your draft was kept.'))
    };
  }
}
