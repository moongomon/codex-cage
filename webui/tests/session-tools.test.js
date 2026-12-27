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

import {browserDictation,speechError} from '../public/dictation.js';
import {translate} from '../public/i18n.js';
test('dictation distinguishes network, permission, capture and language failures in both locales',()=>{
  const codes=['network','not-allowed','audio-capture','no-speech','language-not-supported','service-not-allowed','timeout','unknown'];
  const errors=codes.map(speechError);
  expect(new Set(errors).size).toBe(codes.length);
  for(const message of errors)expect(translate(message,'zh-CN')).not.toBe(message);
  expect(speechError('network')).toContain('system dictation');
  expect(speechError('NotAllowedError')).toBe(speechError('not-allowed'));
  expect(speechError('unknown')).toBe(speechError(null));
});
test('no hidden recording, unsupported API or synchronous failure can retain a capture',()=>{
  let scope=null,starts=0;
  const notices=[],states=[];
  const voice=browserDictation({scope:()=>scope,draft:()=>{throw Error('unexpected')},
    changed:x=>states.push(x),notify:m=>notices.push(m)});
  class Denied{start(){starts++;throw new DOMException('private','NotAllowedError')}}
  voice.toggle(Denied,'zh-CN');
  expect(starts).toBe(0);
  scope=0;
  voice.toggle(undefined,'zh-CN');
  voice.toggle(Denied,'zh-CN');
  expect(starts).toBe(1);
  expect(states).toEqual([true,false]);
  expect(notices).toEqual([speechError('unsupported'),speechError('not-allowed')]);
  expect(voice.active).toBe(false);
});

import {localDictation,localLabels} from '../public/local-dictation.js';
test('local dictation ends after a pause, a silent start, or the one-minute sample limit',async()=>{
  for(const [speech,quiet,expected] of [[6,75,81],[0,500,500],[3001,0,3000]]){
    const calls=[],stages=[];
    let capture;
    const voice=localDictation({scope:()=>0,changed:(_,stage)=>stages.push(stage),
      async open(_signal,samples){capture=samples},
      async send(body,lang){calls.push([body.byteLength,lang]);return ''},
      notify:msg=>expect(msg).toBe(speechError('no-speech')),
      draft:()=>{throw Error('no transcript expected')}});
    voice.toggle('zh-TW');await Promise.resolve();
    for(let i=0;i<speech+quiet;i++)capture(new Float32Array(320).fill(i<speech ? .02 : 0));
    await Promise.resolve();
    expect(calls).toEqual([[expected*640,'zh-TW']]);
    expect(stages).toEqual(['opening','listening','transcribing','idle']);
  }
  for(const label of Object.values(localLabels)){
    expect(translate(label,'zh-CN')).toMatch(/[\u4e00-\u9fff]/);
    expect(translate(label,'en')).toBe(label);
  }
});
