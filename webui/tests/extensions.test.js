import {test,expect} from 'bun:test';
import {mkdtempSync,rmSync,mkdirSync,symlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {skillFile,mcpAction,skillHeader,mcpValue} from '../extensions.js';
import {skillSuggestions} from '../public/extensions.js';
import {getComposerAutocomplete} from '../public/ui-core.js';

test('create, import, read and edit only known skills with matching file revisions',async()=>{
  const root=mkdtempSync(join(tmpdir(),'skills-'));
  try{
    const codexHome=join(root,'account'),cwd=join(root,'project');
    mkdirSync(cwd);mkdirSync(codexHome);
    const catalog=[];
    const env={codexHome,roots:[cwd],request:async()=>({data:[{skills:catalog}]})};
    const content='---\nname: demo\ndescription: a test\n---\ntext';
    const act=p=>skillFile({cwd,...p},env);
    for(const scope of ['user','repo']){
      await act({action:'create',scope,content});
      await expect(act({action:'create',scope,content})).rejects.toThrow(/EEXIST/);
      const path=join(scope==='user'?codexHome:join(cwd,'.agents'),'skills/demo/SKILL.md');
      await expect(act({action:'read',path})).rejects.toThrow(/找不到已安装的技能/);
      catalog.push({path,scope,name:'demo',enabled:true});
      const item=await act({action:'read',path});
      expect(item.editable).toBeTrue();expect(item.content).toBe(content);
      await act({action:'save',path,version:item.version,content:content+'2'});
      await expect(act({action:'save',path,version:item.version,content})).rejects.toThrow('重新读取');
    }
    expect(()=>skillHeader(content.replace('demo','../escape'))).toThrow(/技能名称/);
    symlinkSync(tmpdir(),join(codexHome,'skills/other'));
    await expect(act({action:'create',scope:'user',content:content.replace('demo','other')})).rejects.toThrow(/技能目录无效/);
    expect(getComposerAutocomplete('试试 $de')).toMatchObject({type:'skill',query:'de'});
    expect((await skillSuggestions(env.request,cwd,'dem')).length).toBe(2);
  }finally{rmSync(root,{recursive:true,force:true})}
});
test('MCP actions restrict changes to named services, redact advanced settings and detect stale edits',async()=>{
  const current={local:{command:'fixture',env:{private:'never return'}}};
  const calls=[];
  const request=async(method,p)=>{
    calls.push(method);
    if(method==='config/read')return {config:{mcp_servers:current}};
    if(method==='config/value/write'){
      const name=p.keyPath.split('.')[1];
      if(p.value===null)delete current[name];else current[name]=p.value;
    }
    return {};
  };
  const act=params=>mcpAction(params,request);
  await act({action:'add',name:'sample',url:'https://example.org/mcp'});
  const list=await act({action:'list'});
  expect(JSON.stringify(list)).not.toContain('never return');
  expect(list[0].editable).toBeFalse();
  await act({...list[1],action:'edit',url:'https://example.org/new'});
  await expect(act({...list[1],action:'remove'})).rejects.toThrow(/配置重复或已更改/);
  await act({...(await act({action:'list'}))[1],action:'remove'});
  expect(Object.keys(current)).toEqual(['local']);
  expect(calls.filter(c=>c==='config/mcpServer/reload')).toHaveLength(3);
  expect(()=>mcpValue('https://example.org/mcp?token=x')).toThrow(/HTTPS/);
  await expect(act({action:'add',name:'invalid.key',url:'https://example.org'})).rejects.toThrow(/服务名称无效/);
});
