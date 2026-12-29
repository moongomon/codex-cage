import {fc,check,generated,rules,fault,matrix} from './support.js';
import {skillHeader,mcpAction} from '../../extensions.js';
const header=(name,description='fixture',eol='\n')=>['---','name: '+name,'description: '+description,'---','text'].join(eol);
generated('valid skill names round trip YAML',fc.array(fc.integer({min:1,max:999}),{minLength:1,maxLength:10}),parts=>{
  const name='fixture-'+parts.join('-');
  check.equal(skillHeader(header(name)),name);
});
rules('skill name length, line ending and required description',()=>{
  for(const [n,eol,desc] of matrix([1,64,65],['\n','\r\n'],['demo',''])){
    const parse=()=>skillHeader(header('x'.repeat(n),desc,eol));
    if(n>64||!desc)check.throws(parse,/技能名称/);else check.equal(parse(),'x'.repeat(n));
  }
});
fault('reload failure after config commit is reconciled by re-reading before retry',async()=>{
  const current={};
  let writes=0;
  const call=async method=>{
    if(method==='config/read')return {config:{mcp_servers:current}};
    if(method==='config/value/write'){writes++;current.demo={url:'https://example.org/mcp'};return {}}
    throw Error('reload interrupted');
  };
  const add=()=>mcpAction({action:'add',name:'demo',url:'https://example.org/mcp'},call);
  await check.rejects(add(),/reload interrupted/);
  check.equal((await mcpAction({action:'list'},call))[0].name,'demo');
  await check.rejects(add(),/重复/);
  check.equal(writes,1);
});

import {contextConfig,contextConfigFromCache} from '../../model-limits.js';
import {writeFileSync} from 'node:fs';
import {temporary} from './support.js';
generated('catalog order does not affect maximum model window',fc.array(fc.integer({min:1,max:2000000}),{minLength:1}),values=>{
  const rows=values.map((n,i)=>i%2?{maxContextWindow:n}:{max_context_window:n});
  for(const entries of [rows,[...rows].reverse()])check.equal(contextConfig(entries).model_context_window,Math.max(...values));
});
rules('ignore invalid catalog entries in either naming convention',()=>{
  for(const [field,value] of matrix(['maxContextWindow','max_context_window'],[null,0,-1,1.5,NaN,'100',Infinity]))
    check.deepEqual(contextConfig([{[field]:value}]),{});
});
fault('interrupted cache replacement recovers on next read',()=>temporary(async root=>{
  const path=root+'/models.json';
  writeFileSync(path,'{"models":[');
  check.deepEqual(await contextConfigFromCache(path),{});
  writeFileSync(path,JSON.stringify({models:[{maxContextWindow:32000}]}));
  check.deepEqual(await contextConfigFromCache(path),{model_context_window:32000});
}));

import {featureCatalog,hookCatalog,pluginView} from '../../settings-catalog.js';
generated('hook and plugin metadata never depend on raw command or registry credentials',fc.string(),async secret=>{
  const read=command=>hookCatalog(async()=>({data:[{cwd:'a',errors:[],warnings:[],hooks:[{command}]}]}),'a');
  check.deepEqual(await read(secret),await read(''));
  const detail=token=>pluginView({plugin:{hooks:[{key:token}],skills:[{name:'example',token}]}});
  check.deepEqual(detail(secret),detail(''));
});
rules('feature stage, competing layers and typed values gate every write',async()=>{
  const name='image_resize_notice';
  for(const [stage,locked,value] of matrix(['stable','beta','underDevelopment','deprecated','removed'],['managed','system',false],[true,false,null,0,'true'])){
    let writes=0;
    const call=async m=>{
      if(m==='experimentalFeature/list')return {data:[{name,enabled:false,stage}]};
      if(m==='configRequirements/read')return {requirements:locked==='managed'?{featureRequirements:{[name]:false}}:null};
      if(m==='config/read')return {layers:[{name:{type:'user'},version:'a'},...(locked==='system'?[{name:{type:'system'},config:{features:{[name]:false}}}]:[])]};
      writes++;return {status:'ok'};
    };
    const action=featureCatalog(call,{name,value,version:'a',action:'featureSet'});
    if(!locked&&['beta','underDevelopment'].includes(stage)&&(value===null||typeof value==='boolean')){
      await action;check.equal(writes,1);
    }else{await check.rejects(action,value!==null&&typeof value!=='boolean'?/未开放该开关/:/功能已不可用/);check.equal(writes,0)}
  }
});
fault('repeated pagination and disconnect abort before config mutation',async()=>{
  for(const mode of ['repeat','disconnect']){
    let calls=0;
    await check.rejects(featureCatalog(async method=>{
      check.equal(method,'experimentalFeature/list');calls++;
      if(calls===2&&mode==='disconnect')throw Error('offline');
      return {data:[],nextCursor:'a'};
    },{action:'features'}),mode==='disconnect'?/offline/:/分页异常/);
    check.equal(calls,2);
  }
});

import {preview,McpStreams,SkillRoots,mcpInspect} from '../../mcp-workbench.js';
import {authMatch,registration,parseArgs,expandTemplate} from '../../public/mcp-workbench.js';
generated('tool JSON and encoded resource identifiers round trip arbitrary values',fc.string({minLength:1,maxLength:180}),name=>{
  check.deepEqual(parseArgs(JSON.stringify({[name]:name})),{[name]:name});
  check.equal(decodeURIComponent(expandTemplate('{key}',{key:name})),name);
  const result=preview({contents:[{text:name.repeat(500)}]});
  check.equal(result.text,name.repeat(500).slice(0,32768));
});
rules('OAuth receipts match the service, conversation and attempt, including legacy missing IDs',()=>{
  for(const [name,threadId,loginId,old] of matrix(['demo','other'],['one','two',null],['auth','late',null],[false,true])){
    const attempt={name:'demo',threadId:'one',loginId:old?undefined:'auth'};
    check.equal(authMatch(attempt,{name,threadId,loginId}),name==='demo'&&threadId==='one'&&loginId===(old?null:'auth'));
  }
  check.notEqual(registration('a','b'),registration('a','c'));
});
fault('socket closes before subscription acknowledgement and tool disconnect never auto retries',async()=>{
  const hold=Promise.withResolvers(),calls=[],client={readyState:1};
  const streams=new McpStreams(async method=>{calls.push(method);if(method.endsWith('start'))await hold.promise});
  const pending=streams.start(client,{server:'codex_apps',threadId:'t',name:'event',confirmed:true,arguments:{}});
  streams.close(client);hold.resolve();
  await check.rejects(pending,/连接已关闭/);
  check.equal(streams.entries.size,0);
  check.deepEqual(calls,['mcpServer/event/stream/start','mcpServer/event/stream/stop']);
  let sends=0;
  await check.rejects(mcpInspect({action:'invoke',confirmed:true,server:'demo',threadId:'t',tool:'go',arguments:{}},async m=>{
    if(m==='mcpServerStatus/list')return {data:[{name:'demo',tools:{go:{inputSchema:{type:'object'}}}}]};
    sends++;throw Error('lost response');
  }),/lost response/);
  check.equal(sends,1);
});
fault('worker restart invalidates an in-flight skill root update',async()=>{
  const hold=Promise.withResolvers(),roots=new SkillRoots([],()=>hold.promise);
  const update=()=>roots.update({paths:[],version:roots.current.version});
  const pending=update();await check.rejects(update(),/目录列表已变化/);
  roots.reset();hold.resolve();await check.rejects(pending,/工作站已重启/);
  check.deepEqual(roots.current.paths,[]);
});

import {connectionView,leaveConnections,mcpNotification} from '../../public/mcp-workbench.js';
fault('early startup notices, socket loss and late stream results remain scoped to their view',async()=>{
  const hold=Promise.withResolvers(),calls=[];
  const view=connectionView(async(_,params)=>{calls.push(params.action);return params.action==='subscribe'?hold.promise:{}},'first');
  const method='mcpServer/startupStatus/updated';
  mcpNotification(method,{threadId:'second',name:'demo',status:'ready'});
  check.equal(view.startup.size,0);
  mcpNotification(method,{threadId:'first',name:'demo',status:'starting'});
  mcpNotification(method,{threadId:'first',name:'demo',status:'ready'});
  check.equal(view.startup.get(registration('demo')).status,'ready');
  const pending=view.subscribe({action:'subscribe'},()=>check.fail('unexpected delivery'));
  leaveConnections();
  hold.resolve({subscriptionId:'old'});
  await pending;
  check.deepEqual(calls,['subscribe','unsubscribe']);
});

import {extensionCatalog,appInfo} from '../../extension-catalog.js';
import {filterSkills,pageMerge,pluginBlocked,parseReference,reference} from '../../public/extension-catalog.js';
generated('application pages merge duplicate updates with last value and stable order',fc.array(fc.integer({min:0,max:20}),{maxLength:150}),ids=>{
  const rows=ids.map((n,index)=>appInfo({id:String(n),name:String(index),installUrl:'secret'}));
  const merged=pageMerge(rows.slice(0,5),rows.slice(5),r=>r.id);
  check.deepEqual(merged.map(r=>Number(r.id)),[...new Set(ids)]);
  for(const item of merged)check.equal(Number(item.name),ids.lastIndexOf(Number(item.id)));
  check.ok(!JSON.stringify(merged).includes('secret'));
});
generated('reference import round trips without origin paths',fc.integer({min:0,max:1000000}),n=>{
  const ref=reference('market-'+n,'plugin-'+n);
  check.deepEqual(parseReference(JSON.stringify(ref)),ref);
});
rules('market operations require a current user receipt and upgrades require a Git source',async()=>{
  for(const [action,git,locked,current,confirmed] of matrix(['remove','upgrade'],[true,false],[true,false],[true,false],[true,false])){
    const calls=[];
    const request=async(m,p)=>{
      if(m==='config/read')return {layers:[{name:{type:'user'},version:'v',config:{marketplaces:{demo:{source_type:git?'git':'local'}}}},...(locked?[{name:{type:'system'},config:{marketplaces:{demo:{}}}}]:[])]};
      calls.push([m,p]);return {upgradedRoots:['a'],errors:[{message:'secret'}]};
    };
    const op=extensionCatalog(request,{action,name:'demo',confirmed,version:current?'v':'stale'});
    if(confirmed&&current&&!locked&&(git||action==='remove')){
      const result=await op;
      if(action==='upgrade')check.deepEqual(result,{updated:1,failed:1});
      check.deepEqual(calls,[['marketplace/'+action,{marketplaceName:'demo'}]]);
    }else{await check.rejects(op,!confirmed?/请确认操作/:!current?/配置已变化/:locked?/市场不可修改/:/本地目录无需升级/);check.equal(calls.length,0)}
  }
});
rules('plugin removal policy is independent of install availability',()=>{
  for(const [installed,availability,installPolicy,installPolicySource] of matrix([true,false],['AVAILABLE','DISABLED_BY_ADMIN'],['NOT_AVAILABLE','AVAILABLE','INSTALLED_BY_DEFAULT'],[null,'WORKSPACE_SETTING'])){
    const blocked=pluginBlocked({installed,availability,installPolicy,installPolicySource});
    if(installed)check.equal(blocked,installPolicy==='INSTALLED_BY_DEFAULT'&&!!installPolicySource);
    else check.equal(blocked,installPolicy!=='AVAILABLE'&&installPolicy!=='INSTALLED_BY_DEFAULT'||availability!=='AVAILABLE');
  }
});
fault('lost market write reply is never retried and concurrent changes cannot collide',async()=>{
  const held=Promise.withResolvers(),calls=[];
  const add=()=>extensionCatalog(async m=>{calls.push(m);return held.promise},{action:'add',confirmed:true,source:'owner/demo'});
  const first=add();
  await check.rejects(add(),/等待上次修改/);held.reject(Error('disconnect'));
  await check.rejects(first,/disconnect/);
  check.deepEqual(calls,['marketplace/add']);
  const next=await extensionCatalog(async()=>({marketplaceName:'demo',alreadyAdded:true}),{action:'add',confirmed:true,source:'owner/demo'});
  check.equal(next.alreadyAdded,true);
});
fault('unavailable user layers leave installed application access visible but locked',async()=>{
  const snapshot=await extensionCatalog(async m=>{
    if(m==='app/installed')return {apps:[{id:'ok',enabled:true,callable:false}]};
    throw Error('offline');
  },{action:'installed'});
  check.equal(snapshot.rows[0].locked,true);check.equal(snapshot.rows[0].callable,false);
});

import {traverse} from '../state-graph.js';
rules('MCP stream graph: lost stop, foreign window, late delivery and restart',()=>traverse(
  false,[false,true],['start','stop','loss','other','reset','deliver'],async(trace,edge)=>{
    let state=false,id,action,count=0;
    const client={readyState:1,send(){count++}};
    const api=new McpStreams(async()=>{if(action==='loss')throw Error('offline')});
    for(action of trace){
      const from=state,before=count;
      if(action==='start'){
        if(!state)id=(await api.start(client,{server:'codex_apps',threadId:'t',name:'event',confirmed:true,arguments:{}})).subscriptionId;
        state=true;
      }else if(action==='reset'){api.entries.clear();state=false}
      else if(action==='deliver')api.forward({subscriptionId:id,notification:{text:'fixture'}});
      else{
        const op=api.stop(action==='other'?{...client}:client,id);
        if(state&&action==='stop'){await op;state=false}else await check.rejects(op,state&&action!=='other'?/offline/:/没有该订阅/);
      }
      check.equal(api.entries.size,Number(state));
      check.equal(count-before,Number(state&&action==='deliver'));
      edge({from,action,to:state});
    }
  }
));

rules('feature switch graph: stale versions, lost commit acknowledgement, refresh and restart',()=>traverse(
  0,[0,1,2,3,4,5,6,7],['toggle','lost','refresh','restart','managed'],async(trace,edge)=>{
    const name='step_model_switching';
    let version=1,seen='1',saved=false,running=false,state=0,action,writes=0;
    const rpc=async (method,p)=>{
      if(method==='experimentalFeature/list')return {data:[{name,stage:'underDevelopment',enabled:running}]};
      if(method==='configRequirements/read')return {requirements:action==='managed'?{featureRequirements:{[name]:false}}:null};
      if(method==='config/read')return {layers:[{name:{type:'user'},version:String(version),config:{features:{[name]:saved}}}]};
      check.equal(method,'config/batchWrite');check.equal(p.expectedVersion,String(version));
      writes++;version++;saved=p.edits[0].value;
      if(action==='lost')throw Error('lost');
      return {status:'ok'};
    };
    for(action of trace){
      const from=state,before=writes;
      if(action==='refresh'){seen=(await featureCatalog(rpc,{action:'features'})).version;state&=3}
      else if(action==='restart'){running=saved;state=(state&5)|((state&1)<<1)}
      else{
        const op=featureCatalog(rpc,{action:'featureSet',name,value:!saved,version:seen});
        if(action==='toggle'&&!(from&4))await op;else await check.rejects(op,action==='managed'?/功能已不可用/:from&4?/配置已变更/:/lost/);
        if(action!=='managed'&&!(from&4))state=(state^1)|4;
      }
      const {rows}=await featureCatalog(rpc,{action:'features'});
      check.equal(writes-before,Number(!!((state^from)&1)));
      check.equal(rows[0].value,!!(state&1));check.equal(rows[0].enabled,!!(state&2));
      check.equal(rows[0].locked,action==='managed');
      edge({from,action,to:state});
    }
  }
));

// Nine filter/search states. Changing either independent control never resets
// the other. No pagination or network state participates in this local view.
rules('skill filter graph: state and query, 54 edges and 324 adjacent pairs',()=>traverse(
  0,[0,1,2,3,4,5,6,7,8],['all','enabled','disabled','clear','match','miss'],(trace,edge)=>{
    const rows=[{name:'one',enabled:true},{name:'two',enabled:false,description:'Alpha'},{name:'three',enabled:true,pluginId:'ALPHA'}];
    const expected=[['one','two','three'],['two','three'],[],['one','three'],['three'],[],['two'],['two'],[]];
    let filter='all',query='',state=0;
    for(const action of trace){
      const from=state;
      if(['all','enabled','disabled'].includes(action)){
        filter=action;
        state={all:0,enabled:3,disabled:6}[filter]+from%3;
      }else{
        query={clear:'',match:'  alpha ',miss:'absent'}[action];
        state=from-from%3+{clear:0,match:1,miss:2}[action];
      }
      check.deepEqual(filterSkills(rows,filter,query).map(x=>x.name),expected[state]);
      edge({from,action,to:state});
    }
  },{pairs:true}
));
generated('skill filters partition search results without changing names, order or source',fc.array(fc.record({
  name:fc.string(),enabled:fc.boolean(),description:fc.option(fc.string()),pluginId:fc.option(fc.string())
})),rows=>{
  const original=rows.map(row=>Object.assign(Object.create(Object.getPrototypeOf(row)),row));
  for(const query of ['','a','0','系统','  ']){
    const all=filterSkills(rows,'all',query);
    check.deepEqual(filterSkills(rows,'enabled',query),all.filter(r=>r.enabled));
    check.deepEqual(filterSkills(rows,'disabled',query),all.filter(r=>!r.enabled));
    if(!query.trim())check.deepEqual(all,original);
  }
  check.deepEqual(rows,original);
});
