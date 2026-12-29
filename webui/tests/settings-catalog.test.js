import {test,expect} from 'bun:test';
import {workspaceConfig} from '../workspace-config.js';
import {pluginView} from '../settings-catalog.js';
import {diagnosticText,rememberWarning} from '../public/protocol-ui.js';
import {branchPrefix} from '../public/git-defaults.js';
const name='cwd_relative_turn_diffs';
test('hook list is scoped and contains no raw handler, path, matcher or error',async()=>{
  const request=async(m,p)=>{
    expect(m).toBe('hooks/list');expect(p).toEqual({cwds:['/repo']});
    return {data:[{cwd:'/other'},{cwd:'/repo',hooks:[{eventName:'stop',handlerType:'command',source:'user',trustStatus:'modified',enabled:false,command:'secret',matcher:'secret',sourcePath:'secret'}],warnings:['secret'],errors:[{message:'secret'}]}]};
  };
  const data=await workspaceConfig(request,{action:'hooks'},'/repo');
  expect(data.hooks[0].trust).toBe('modified');
  expect(data.errors).toBe(1);
  expect(JSON.stringify(data)).not.toContain('secret');
  await expect(workspaceConfig(request,{action:'hooks'})).rejects.toThrow(/先选择工作目录/);
});
test('only offered experimental names can be saved with the latest receipt',async()=>{
  const calls=[];
  const request=async(m,p)=>{
    if(m==='experimentalFeature/list')return p.cursor?{data:[{name,stage:'underDevelopment',enabled:false}]}:{data:[{name:'memories',stage:'beta',enabled:false}],nextCursor:'next'};
    if(m==='configRequirements/read')return {requirements:null};
    if(m==='config/read')return {layers:[{name:{type:'user'},version:'a',config:{}}]};
    calls.push([m,p]);return {status:'ok'};
  };
  expect((await workspaceConfig(request,{action:'features'})).rows.map(r=>r.name)).toEqual([name]);
  const save=extra=>workspaceConfig(request,{action:'featureSet',name,value:true,version:'a',...extra});
  for(const patch of [{version:'b'},{name:'telemetry'},{name:'memories'},{name:'image_resize_notice'},{value:'false'}])await expect(save(patch)).rejects.toThrow(patch.version?/配置已变更/:/未开放该开关|功能已不可用/);
  await save({value:null});
  expect(calls).toEqual([['config/batchWrite',{expectedVersion:'a',edits:[{keyPath:'features.'+name,value:null,mergeStrategy:'replace'}]}]]);
});
test('plugin preview drops nested source credentials and internal keys',()=>{
  const rows=pluginView({marketplaces:[{plugins:[{source:{type:'git',url:'secret'},token:'secret'}]}]});
  expect(rows.marketplaces[0].plugins[0].source).toBe('git');
  const detail=pluginView({plugin:{hooks:[{key:'secret',eventName:'stop'}],scheduledTasks:[{prompt:'secret'}]}});
  expect(JSON.stringify([rows,detail])).not.toContain('secret');
});
test('diagnostic history and repository prefixes',()=>{
  const rows=[];
  for(let n=0;n<40;n++)rememberWarning(rows,String(n));
  expect(rememberWarning(rows,'39')).toBe(false);
  rememberWarning(rows,'20');
  expect(rows.length).toBe(30);
  expect(rows[0]).toBe('20');
  expect(diagnosticText('password=private')).not.toContain('private');
  expect(branchPrefix('主题/')).toBe('主题/');
  expect(()=>branchPrefix('../')).toThrow(/分支前缀/);
});

test('plugin lists expose only bounded, filtered summaries and never load remote icon metadata',()=>{
  const plugins=['Useful summary','token=private','x'.repeat(450),null].map(shortDescription=>({
    interface:{shortDescription,longDescription:'hidden',composerIconUrl:'https://example.org/private'}
  }));
  const result=pluginView({marketplaces:[{plugins}]});
  const summaries=result.marketplaces[0].plugins.map(p=>p.description);
  expect(summaries).toEqual(['Useful summary','已隐藏可能含凭据的内容','x'.repeat(400),'']);
  expect(JSON.stringify(result)).not.toMatch(/private|hidden|example\.org/);
});
