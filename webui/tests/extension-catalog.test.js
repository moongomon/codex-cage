import {test,expect} from 'bun:test';
import {mkdirSync,symlinkSync} from 'node:fs';
import {temporary} from './resilience/support.js';
import {marketSource,extensionCatalog,changePlugin,appInfo} from '../extension-catalog.js';
import {reference,parseReference,pluginBlocked,pageMerge} from '../public/extension-catalog.js';
import {isAllowedBrowserRpcMethod} from '../server-security.js';

test('market sources are scoped, complete and credential-free',()=>temporary(home=>{
  const dir=home+'/allowed';
  mkdirSync(dir);symlinkSync(home,dir+'/out');
  expect(marketSource(dir,[dir])).toBe(dir);
  for(const source of [dir+'/out',dir+'/missing','../repo','http://host/test','https://user:pass@host/repo','https://host/repo?token=foo','git@host:repo','https://host/repo#test'])
    expect(()=>marketSource(source,[dir])).toThrow(source===dir+'/out'?/outside allowed roots/:source===dir+'/missing'?/目录不存在/:/HTTPS 仓库地址/);
  expect(marketSource('owner/repo',[])).toBe('owner/repo');
  expect(marketSource('https://example.org/group/repo.git',[])).toBe('https://example.org/group/repo.git');
}));
test('privileged native methods are not general browser RPCs',()=>{
  expect(isAllowedBrowserRpcMethod('host/catalog')).toBe(true);
  for(const m of ['marketplace/remove','marketplace/add','marketplace/upgrade','plugin/share/save','plugin/share/delete','config/batchWrite'])
    expect(isAllowedBrowserRpcMethod(m)).toBe(false);
});
test('search pagination and app previews omit opaque metadata and authorization URLs',async()=>{
  const request=async(m,p)=>{
    if(m==='plugin/search'){
      expect(p).toEqual({searchTerm:'needle',scope:'global',limit:30,cursor:'two',cwds:[]});
      return {data:[{marketplaceName:'catalog',plugin:{name:'needle',source:{type:'git',url:'secret'}}}],nextCursor:'more'};
    }
    return {apps:[{id:'app',name:'tools',installUrl:'secret',toolSummaries:[{name:'query',isEnabled:true,isReadOnly:true,metadata:'secret'}]}]};
  };
  const result=await extensionCatalog(request,{action:'search',cursor:'two',query:' needle '});
  expect(result.nextCursor).toBe('more');
  expect(result.marketplaces[0].plugins[0].name).toBe('needle');
  const app=await extensionCatalog(request,{action:'details',id:'app'});
  expect(app.tools[0].readOnly).toBe(true);
  expect(JSON.stringify([result,app,appInfo({id:'test',logoUrl:'secret'})])).not.toContain('secret');
});
test('only an installed app may update its own versioned enablement path',async()=>{
  const writes=[];
  const request=async(m,p)=>{
    if(m==='app/installed')return {apps:['tool','_default','a.b'].map(id=>({id,enabled:true,callable:false}))};
    if(m==='config/read')return {layers:[{name:{type:'user'},version:'v',config:{}}]};
    writes.push([m,p]);return {status:'ok'};
  };
  const save=extra=>extensionCatalog(request,{action:'setApp',confirmed:true,id:'tool',value:false,version:'v',...extra});
  for(const bad of [{id:'a.b'},{id:'_default'},{id:'missing'},{confirmed:false},{version:'old'},{value:0}])await expect(save(bad)).rejects.toThrow(bad.confirmed===false?/请确认操作/:bad.version?/配置已变化/:/应用不可修改/);
  await save({});
  expect(writes).toEqual([['config/batchWrite',{expectedVersion:'v',edits:[{keyPath:'apps.tool.enabled',value:false,mergeStrategy:'replace'}]}]]);
});
test('local references contain only names, import never executes a request',()=>{
  const ref=reference('catalog','example');
  expect(parseReference(JSON.stringify(ref))).toEqual(ref);
  for(const bad of [{...ref,path:'/tmp'},{...ref,market:'../bad'},{...ref,plugin:'a/b'},{...ref,format:'invalid'}])
    expect(()=>parseReference(JSON.stringify(bad))).toThrow(/清单格式无效|有效的市场名和插件名/);
  expect(pageMerge([{id:'1'}],[{id:'1',name:'new'}],r=>r.id)).toEqual([{id:'1',name:'new'}]);
});
test('installation rechecks availability, identity and version before sending',async()=>{
  const meta={name:'local',id:'id',availability:'AVAILABLE',localVersion:'1'};
  const calls=[];
  const request=async(m,p)=>{
    if(m==='plugin/read')return {plugin:{summary:meta}};
    calls.push([m,p]);return {appsNeedingAuth:[]};
  };
  const install=extra=>changePlugin(request,'plugin/install',{confirmed:true,pluginName:'local',id:'id',remoteMarketplaceName:'demo',version:'1',...extra});
  for(const p of [{confirmed:false},{version:'2'},{id:'different'}])await expect(install(p)).rejects.toThrow(p.confirmed===false?/请确认操作/:/插件已变化或无法安装/);
  meta.availability='DISABLED_BY_ADMIN';
  expect(pluginBlocked(meta)).toBe(true);
  await expect(install({})).rejects.toThrow(/插件已变化或无法安装/);
  meta.availability='AVAILABLE';await install({});
  expect(calls).toEqual([['plugin/install',{pluginName:'local',remoteMarketplaceName:'demo'}]]);
});
