import {button,field,node,row,skeleton} from '../../../public/panel-kit.js';
import {ui,uiValue} from '../../../public/ui-values.js';
import {defaultRecallLimits,maxRecall,validRecallLimits} from './memory-limits.js';

const tabs={library:'Memories',automation:'Automation',thresholds:'Thresholds',service:'Service'};
const recallFields=[
  ['total','Total per turn','Caps all three types together. Zero skips automatic recall without pausing learning.'],
  ['conditional','Conditional priority limit','Project or keyword matches are selected first.'],
  ['priority','Priority limit','Counts priority notes that match the message or fill unused slots.'],
  ['onDemand','On-demand limit','Includes relevant notes whose priority conditions did not match.']
];
const thresholds=[
  ['recall','Semantic recall','Higher values reduce matches based on meaning alone. Keyword matches and priority recall still apply.',88.5],
  ['similar','Similar memory warning','Lower values flag more possible duplicates and group more messages into recurring topics.',93.5],
  ['conversations','Conversations required','Learning needs independent conversations across multiple UTC dates. Changes apply to new evidence.',3],
  ['related','Learning similarity check','Lower values send more preferences similar to existing notes for review instead of saving automatically.',90]
];

function description(title,hint){
  const copy=node('span');
  copy.append(node('strong',title),node('small',hint));
  return copy;
}

export function memoryToggle(title,hint,enabled,change){
  const label=node('label',null,'settings-row settings-toggle-row');
  const input=field(title,enabled,'checkbox');
  input.setAttribute('role','switch');
  // Show the committed state until the server acknowledges the change.
  input.onchange=()=>{input.checked=enabled;return change()};
  label.append(description(title,hint),input,node('span',null,'settings-switch'));
  return label;
}

function thresholdForm(values,limits,update,view){
  const form=node('form',null,'memory-thresholds');
  if(!values){
    form.append(node('small','Thresholds require the built-in memory service.'));
    return form;
  }
  form.append(node('small','These values apply to all accounts sharing this local memory. Changes take effect after saving.'));
  const inputs=new Map();
  function add(key,title,hint,original,reset,min,max,step){
    const label=node('label',null,'settings-row');
    const input=field(title,original,'number');
    input.name=key;
    input.required=true;
    input.min=String(min);
    input.max=String(max);
    input.step=String(step);
    if(step===1)input.inputMode='numeric';
    const value=node('span',null,'memory-number');
    const number=row(input);
    if(step!==1)number.append(node('span','%'));
    const range=node('small',ui`${min}–${max}`);
    value.append(number,range);
    label.append(description(title,hint),value);
    form.append(label);
    inputs.set(key,{input,original,reset});
  }
  // Older workstations do not advertise these fields. Keep their existing
  // threshold form usable without suggesting that a limit would be saved.
  const supported=validRecallLimits(limits);
  if(supported){
    form.append(node('h3','Automatic recall limits'),
      node('small','Set a type to zero to skip it. These limits do not affect manual searches.'));
    for(const [key,title,hint] of recallFields)
      add(key,title,hint,limits[key],defaultRecallLimits[key],0,maxRecall,1);
    form.append(node('h3','Matching and learning'));
  }
  for(const [key,title,hint,reset] of thresholds){
    const count=key==='conversations';
    add(key,title,hint,values[key],reset,count?2:70,count?10:100,count?1:0.1);
  }
  const changed=()=>[...inputs.values()].some(({input,original})=>input.valueAsNumber!==original);
  const save=button('Save thresholds');
  save.type='submit';
  save.classList.add('primary-action');
  const refresh=()=>{save.disabled=!changed()};
  const reset=button('Restore defaults',()=>{
    for(const {input,reset} of inputs.values())input.value=String(reset);
    refresh();
  });
  const footer=row(reset,save);
  footer.classList.add('dialog-actions');
  form.append(footer);
  view.dirty=changed;
  form.oninput=refresh;
  form.onsubmit=event=>{
    event.preventDefault();
    if(!changed()||!form.reportValidity())return;
    const params={action:'thresholds',version:values.version};
    for(const [key] of thresholds)params[key]=inputs.get(key).input.valueAsNumber;
    if(supported)params.recallLimits=Object.fromEntries(recallFields.map(([key])=>[key,inputs.get(key).input.valueAsNumber]));
    void update(params);
  };
  refresh();
  return form;
}

function sections(view,panels){
  const bar=node('div',null,'memory-tabs');
  bar.setAttribute('role','tablist');
  bar.setAttribute('aria-labelledby','memoryTitle');
  const pages=Object.keys(tabs).filter(key=>panels[key]);
  const controls=new Map();
  function select(key){
    view.page=key;
    for(const [name,control] of controls){
      const active=name===key;
      control.setAttribute('aria-selected',String(active));
      control.tabIndex=active?0:-1;
      panels[name].hidden=!active;
    }
  }
  for(const name of pages){
    const control=node('button',tabs[name],'memory-tab');
    control.onclick=()=>{
      view.report('');
      select(name);
    };
    control.id='memory-tab-'+name;
    control.setAttribute('role','tab');
    control.setAttribute('aria-controls','memory-page-'+name);
    control.onkeydown=e=>{
      const i=pages.indexOf(name),n=pages.length;
      const next={ArrowRight:(i+1)%n,ArrowLeft:(i+n-1)%n,Home:0,End:n-1}[e.key];
      if(next===undefined)return;
      e.preventDefault();
      const target=controls.get(pages[next]);
      target.click();target.focus();
    };
    const panel=panels[name];
    panel.id='memory-page-'+name;
    panel.classList.add('memory-page','tool-stack');
    panel.setAttribute('role','tabpanel');
    panel.setAttribute('aria-labelledby',control.id);
    controls.set(name,control);
    bar.append(control);
  }
  select(pages.includes(view.page)?view.page:pages[0]);
  view.container.replaceChildren(bar,...pages.map(key=>panels[key]));
}

export function renderCenter(view,data,parts,update){
  const {provider,enabled,capture=true,learning,thresholds,error,items}=data;
  const {switcher,hint,help,pause,learningView,search,filterScope,content,add,list,files}=parts;
  const service=node('section');
  service.append(node('strong','Memory service'),switcher,hint);
  if(!view.pendingForm)view.dirty=null;
  if(error||provider==='off'){
    service.prepend(node('p',error?ui`${error}`:'Memory is off',error?'tool-error':''));
    sections(view,{service});
    return;
  }
  const builtin=provider==='builtin';
  service.append(help);
  const library=node('section');
  const toolbar=row(search,filterScope);
  toolbar.classList.add('memory-toolbar');
  const compose=node('div',null,'memory-compose');
  compose.append(content,add);
  const stats=row(node('small','Saved memories'),uiValue(items.length),node('small','Enabled'),uiValue(items.filter(r=>r.enabled).length));
  stats.classList.add('memory-counts');
  const info=row(stats,...files);
  info.classList.add('memory-info');
  library.append(compose,toolbar,info,list);
  const automation=node('section');
  automation.append(
    memoryToggle('Automatic recall','Include relevant memories in new turns. Recalled text goes to the current model.',enabled,
      ()=>pause()&&update({action:'switch',enabled:!enabled})),
    memoryToggle('Automatic capture','Save explicit, lasting preferences after successful turns. Manual saves remain available.',capture,
      ()=>pause()&&update({action:'capture',capture:!capture})),
    learningView
  );
  if(!builtin||!learning)automation.append(node('small','Automatic learning requires the built-in memory service.'));
  sections(view,{library,automation,thresholds:builtin&&(view.pendingForm??thresholdForm(thresholds,data.recallLimits,update,view)),service});
}

export function installMemoryCenter(plugins,open){
  const dialog=document.querySelector('#memoryCenter');
  const body=dialog.querySelector('[data-memory-body]');
  const status=dialog.querySelector('[role=status]');
  const refresh=dialog.querySelector('[data-refresh]');
  const t=globalThis.__codexWebuiI18n.t;
  let active;
  const discard=()=>active?.hasEdits?.()?confirm(t('Discard unsaved edits in the memory center?')):
    !active?.dirty?.()||confirm(t('Discard unsaved threshold changes?'));
  dialog.querySelector('[data-close]').onclick=()=>{if(discard())dialog.close()};
  dialog.oncancel=e=>{if(!discard())e.preventDefault()};
  dialog.onclose=()=>{
    if(dialog.open)return;
    active=null;
    body.replaceChildren();
    status.replaceChildren();
    refresh.onclick=null;
  };
  plugins.subscribe(()=>{
    const guard=plugins.guard('center');
    if(active&&active.generation!==guard?.generation)active.revoke();
  });
  document.querySelector('#memoryCenterButton').onclick=()=>{
    const guard=plugins.guard('center');
    if(dialog.open||!guard)return;
    refresh.hidden=false;
    refresh.disabled=false;
    const container=node('div',null,'memory-content');
    container.append(skeleton(t('Loading memories…')));
    body.replaceChildren(container);
    status.replaceChildren();
    dialog.showModal();
    const view=active={
      container,page:'library',discard,generation:guard.generation,
      current:()=>dialog.open&&active===view&&!view.revoked,
      revoke(){
        if(!view.current())return;
        const drafts=view.drafts?.()??[];
        view.revoked=true;
        refresh.hidden=true;
        refresh.onclick=null;
        body.replaceChildren();
        if(!drafts.length){dialog.close();return}
        status.replaceChildren(t('Memory center is unavailable. Copy any unsaved changes before closing.'));
        const copy=field('Unsaved changes',drafts.join('\n\n'),'textarea');
        copy.readOnly=true;
        body.append(copy);
        copy.focus();
      },
      report(message,error=false){
        if(!view.current())return;
        status.classList.toggle('tool-error',error);
        status.replaceChildren(message);
      },
      busy(value){
        if(!view.current())return;
        refresh.disabled=value;
        container.setAttribute('aria-busy',String(value));
      }
    };
    refresh.onclick=()=>{if(discard())void view.reload()};
    open(container,view);
  };
}
