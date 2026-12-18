import {rememberCommand} from '../plugins/memory/ui/memory-plugin.js';
import {test,expect} from 'bun:test';
import {mkdtempSync,rmSync,symlinkSync,writeFileSync,readFileSync,mkdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {textFile} from '../text-files.js';
import {serialize,messages,matchShortcut} from '../public/session-tools.js';
test('editor preserves concurrent changes, rejects binary and outside files',()=>{
  const base=mkdtempSync(join(tmpdir(),'edit-'));
  try{
    const root=join(base,'project'),path=join(root,'test.md');mkdirSync(root);
    const apply=params=>textFile({path,...params},[root]);
    const {version}=apply({action:'create',content:'abc'});
    expect(apply({action:'read'}).content).toBe('abc');
    apply({action:'save',version,content:'def'});
    expect(()=>apply({action:'save',version,content:'wrong'})).toThrow('重新读取');
    expect(readFileSync(path,'utf8')).toBe('def');
    writeFileSync(path,Buffer.from([0,7]));
    expect(()=>apply({action:'read'})).toThrow('UTF-8');
    symlinkSync(base,join(root,'linked'));
    expect(()=>apply({action:'create',path:join(root,'linked/file'),content:''})).toThrow('目录');
    expect(()=>apply({action:'create',path:join(base,'outside'),content:''})).toThrow('目录');
  }finally{rmSync(base,{recursive:true,force:true})}
});
test('transcript exports only human and assistant messages, configurable keys ignore composition',()=>{
  const t={id:'t',turns:[{id:'one',items:[{type:'userMessage',content:[{type:'text',text:'hello'}]},{type:'agentMessage',text:'ok'},{type:'commandExecution',text:'private'}]}]};
  expect(messages(t)).toHaveLength(2);
  expect(JSON.parse(serialize(t,'json')).messages[1].text).toBe('ok');
  expect(serialize(t,'md')).not.toContain('private');
  const event={ctrlKey:true,shiftKey:true,code:'KeyB'};
  expect(matchShortcut(event,{find:'B'})).toBe('find');
  expect(matchShortcut({...event,isComposing:true},{find:'B'})).toBeUndefined();
});

test('only /remember as the first complete token can bypass a conversation',()=>{
  for(const line of ['记住：原话','全局记住：原话','项目记住: 原话','会话记住：原话',
    '说明 /remember project 这条命令','/remember-me hi','/remembered hello','/remember/notes',
    '"/remember secret"','//remember test','```\n/remember test\n```','/remember：内容','请记住：这个偏好']){
    expect(rememberCommand(line)).toBeUndefined();
  }
  expect(rememberCommand(' /remember 默认使用中文回答 ')).toEqual({scope:'global',text:'默认使用中文回答'});
  expect(rememberCommand('/remember session')).toEqual({scope:'session',text:''});
  expect(rememberCommand('/REMEMBER PROJECT  第一句\n第二句')).toEqual({scope:'project',text:'第一句\n第二句'});
  expect(rememberCommand('/remember global project notes')).toEqual({scope:'global',text:'project notes'});
});
