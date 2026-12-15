import {ui,uiList} from './ui-values.js';
import {fields,configValue} from './config-fields.js';
import {button,choice,dialogHeader,field,group,labeled,node,row,skeleton} from './panel-kit.js';

const inherit=['','继承上层或默认值'];
const sourceNames={user:'用户',project:'项目',system:'系统',mdm:'设备管理',sessionFlags:'启动参数',enterpriseManaged:'组织策略',packagedDefaults:'内置默认值'};
const labels={true:'开启',false:'关闭',low:'低',medium:'中',high:'高',concise:'精简',detailed:'详细',auto:'自动',none:'无',persistent:'持续工作',total:'全部',body_after_prefix:'去掉前缀后',disabled:'关闭',cached:'缓存',indexed:'索引',live:'实时'};
const show=value=>labels[value]??String(value??'默认');
const sourceName=layer=>sourceNames[layer?.type]||layer?.type||'默认';

function editor([key,label,section,type,max],value,models){
  const initial=value==null?'':String(value);
  let control;
  if(Array.isArray(type)||type==='boolean'){
    const values=type==='boolean'?['true','false']:type.slice();
    if(initial&&!values.includes(initial))values.push(initial);
    control=choice(label,[inherit,...values.map(v=>[v,show(v)])],initial);
  }else if(type==='model'){
    control=field(label,initial);
    control.placeholder='默认 可填写模型 ID';
    const list=node('datalist');
    list.id='models-'+key.replaceAll('.','-');
    control.setAttribute('list',list.id);
    for(const m of models)list.append(new Option(m.displayName||m.model,m.model));
    control.modelList=list;
  }else{
    control=field(label,initial,type);
    if(type==='number'){control.min=1;control.step=1;if(max)control.max=max}
    if(type==='textarea')control.rows=5;
  }
  function read(){
    const v=type==='textarea'?control.value:control.value.trim();
    return configValue(key,!v.trim()?null:type==='boolean'?v==='true':type==='number'?Number(v):v);
  }
  return {key,control,read,initial};
}

export function configurationPanel(container,{rpc,cwd,models,review=false,openOptions,refreshModels,showSources=false}){
  const box=node('div',null,'tool-stack configuration-panel');
  container.append(box);
  const invoke=(action,params={})=>rpc('host/preferences',{action,...params});
  let revision=0;
  async function render(notice=''){
    const ticket=++revision;
    box.replaceChildren(skeleton('读取工作站配置…'));
    delete box.dataset.unsaved;
    try{
      const state=await invoke('read',{cwd});
      if(!box.isConnected||ticket!==revision)return;
      if(!state?.rows)throw Error('工作站未返回配置，请检查版本');
      const status=node('div',notice||'只保存已修改的用户配置。留空清除该字段，模型与会话级设置通常从新会话生效。','preference-note');
      status.setAttribute('role','status');
      const form=node('div',null,'tool-stack');
      const editors=[];
      const actions=row();
      const save=button('保存修改',async()=>{
        const changes={};
        for(const e of editors)if(e.control.value!==e.initial){
          if(!e.control.checkValidity())throw Error('请检查 '+e.control.getAttribute('aria-label'));
          changes[e.key]=e.read();
        }
        if(!Object.keys(changes).length)return;
        form.inert=true;
        try{
          const result=await invoke('write',{version:state.version,changes});
          if(ticket===revision&&box.isConnected)await render(result.status==='okOverridden'?'已保存。部分值被更高优先级配置覆盖，请核对来源。':'已保存工作站配置');
        }finally{form.inert=false}
      },e=>{status.textContent=e.message});
      const refresh=button('重新读取',()=>{
        if(!box.hasAttribute('data-unsaved')||confirm('放弃尚未保存的修改并重新读取？'))return render();
      });
      function update(){
        const count=editors.filter(e=>e.control.value!==e.initial).length;
        box.toggleAttribute('data-unsaved',count>0);
        save.disabled=!state.version||!count;
        save.replaceChildren(count?ui`保存 ${count} 项修改`:'保存修改');
      }
      for(const section of new Set(fields.map(f=>f[2]))){
        const grid=node('div',null,'preference-grid');
        for(const def of fields.filter(f=>f[2]===section&&(!review||f[0]==='review_model'))){
          const data=state.rows[def[0]]||{};
          const entry=editor(def,data.value,models);
          const {control}=entry;
          control.disabled=!state.version;
          control.dataset.configKey=entry.key;
          editors.push(entry);
          control.oninput=control.onchange=update;
          const label=labeled(control);
          if(control.modelList)label.append(control.modelList);
          const applied=show(data.effective);
          label.append(node('small',ui`生效 ${applied.slice(0,95)+(applied.length>95?'…':'')} ${sourceName(data.source)}`));
          grid.append(label);
        }
        if(!grid.childNodes.length)continue;
        if(review)form.append(grid);
        else{
          const detail=group(section,grid);
          detail.open=section==='模型'&&!showSources;
          form.append(detail);
        }
      }
      if(!state.version)status.textContent='当前用户层不可写，可查看生效值与来源。';
      actions.append(save,refresh);
      if(!review)actions.append(button('模型参数',openOptions));
      form.append(actions);
      box.replaceChildren(status,form);
      update();
      if(review)return;
      const layers=node('div',null,'tool-stack');
      for(const layer of state.layers||[])layers.append(node('p',uiList([sourceName(layer),layer.profile||layer.name,layer.file||layer.dotCodexFolder,layer.disabled?'已禁用':''])));
      const constraints=node('pre','正在读取…');
      const diagnostic=group('配置来源与受管限制',layers,constraints);
      diagnostic.open=showSources;
      box.append(diagnostic);
      let loaded=false;
      const inspect=async()=>{
        if(loaded||!diagnostic.open)return;
        loaded=true;
        try{
          const data=await invoke('limits');
          constraints.textContent=data===null?'未配置受管限制':Object.keys(data).length?JSON.stringify(data,null,2):'没有可显示的受管字段';
        }catch(e){constraints.textContent=e.message;loaded=false}
      };
      diagnostic.ontoggle=inspect;
      void inspect();
      providerPanel(box,invoke,refreshModels);
    }catch(e){
      if(ticket===revision)box.replaceChildren(node('p',e.message),button('重试',()=>render()));
    }
  }
  void render();
}

export function gatewayAuthLabel(settings){
  if(settings?.type!=='customGateway')return '';
  switch(settings.auth?.mode){
    case 'none':return '网关未配置认证';
    case 'environmentVariable':return '环境变量认证';
    case 'externallyConfigured':return '外部管理认证，OAuth 登录状态未知';
    default:return '认证方式未知';
  }
}

function providerPanel(box,invoke,refreshModels){
  const list=node('div',null,'tool-stack');
  const detail=group('模型提供商',list);
  box.append(detail);
  let version=0;
  async function load(){
    const ticket=++version;
    list.replaceChildren(skeleton('读取提供商…'));
    try{
      const result=await invoke('providers');
      if(!list.isConnected||ticket!==version)return;
      const info=node('p','读取当前提供商能力…');
      list.replaceChildren(info);
      void invoke('capabilities').then(data=>{
        const label=b=>b==null?'未知':b?'支持':'不支持';
        info.replaceChildren(ui`当前提供商 图像生成 ${label(data.imageGeneration)} 网页搜索 ${label(data.webSearch)}`);
      }).catch(e=>{info.replaceChildren(ui`能力查询失败 ${e.message}`)});
      for(const p of result.data){
        const active=p.id===result.defaultProviderId;
        const controls=row(node('strong',ui`${p.name}${active?' 默认':null}`));
        if(p.canEdit&&p.settings.type!=='openai')controls.append(button('编辑',()=>edit(p)));
        if(!active&&result.canChangeDefault)controls.append(button('设为默认',async()=>{
          if(!confirm('切换到 '+p.name+'？新会话的模型请求与上下文将交给选择的提供商。'))return;
          await invoke('setProvider',{providerId:p.id});
          await load();
          await refreshModels();
        }));
        list.append(controls,node('small',uiList([p.id,p.baseUrl,gatewayAuthLabel(p.settings),p.settings.auth?.envKey])));
      }
      list.append(row(button('添加自定义网关',()=>edit()),button('刷新',load)));
    }catch(e){list.replaceChildren(node('p',e.message),button('重试',load))}
  }
  function edit(provider){
    const settings=provider?.settings||{type:'customGateway'};
    const form=node('dialog',null,'cage-menu preference-dialog');
    const body=node('div',null,'tool-stack preference-body');
    const error=node('div',null,'tool-error');
    const controls=[];
    const add=(key,label,value)=>{
      const input=field(label,value||'');
      body.append(labeled(input));
      controls.push({key,input,old:input.value});
    };
    if(settings.type==='customGateway'){
      add('name','显示名称',provider?.name);
      add('baseUrl','HTTPS 服务地址',provider?.baseUrl);
      if(!provider||settings.auth?.mode!=='externallyConfigured')add('envKey','API 密钥环境变量名',settings.auth?.envKey);
      body.append(node('small','只填写提供商专用的环境变量名称，禁止填写密钥。请核对地址与变量，避免将凭据发送到错误的服务。'));
    }else if(settings.type==='gcp'){
      add('projectId','项目 ID',settings.projectId);
      add('location','位置',settings.location);
    }else{
      add('profile','配置名称',settings.profile);
      add('region','区域',settings.region);
    }
    form.append(dialogHeader(form,provider?'编辑提供商':'添加网关'),body,error,button('保存提供商',async()=>{
      const patch={type:settings.type};
      if(provider)patch.providerId=provider.id;
      for(const {key,input,old} of controls)if(input.value!==old)patch[key]=input.value.trim()||null;
      if(!controls.some(c=>c.input.value!==c.old))return form.close();
      if(!confirm('保存提供商配置？修改当前提供商可能改变后续请求的接收方。'))return;
      await invoke('editProvider',{settings:patch});
      form.close();
      await load();
    },e=>{error.textContent=e.message}));
    document.body.append(form);
    form.onclose=()=>form.remove();
    form.showModal();
  }
  detail.ontoggle=()=>{if(detail.open&&!list.childNodes.length)void load()};
}
