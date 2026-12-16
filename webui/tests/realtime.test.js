import {test,expect} from 'bun:test';
import {VoiceSessions,voiceInput,transcript} from '../live-service.js';
import {Captions,encodePcm,decodePcm} from '../public/realtime.js';
import {isAllowedBrowserRpcMethod} from '../server-security.js';
test('audio conversion uses signed little endian PCM with clipping and duration checks',()=>{
  const audio=voiceInput(encodePcm([-2,0,0.5,1]));
  expect([...decodePcm(audio)[0]]).toEqual([-1,0,0.5,32767/32768]);
  for(const value of ['','abc','!!','AAA','AA==','AAAA'.repeat(5000)])expect(()=>voiceInput(value)).toThrow(/无效音频/);
  for(const extra of [{sampleRate:3},{numChannels:0},{samplesPerChannel:5},{data:''}])
    expect(()=>decodePcm({...audio,...extra})).toThrow(extra.sampleRate||extra.numChannels===0?/不支持的语音格式/:/音频长度无效/);
});
test('private audio, input role and projected history never expose unselected fields',async()=>{
  const calls=[],messages=[],client={readyState:1,send:s=>messages.push(JSON.parse(s).payload.params)};
  const api=new VoiceSessions(async(method,p)=>{
    calls.push([method,p]);
    return {data:[{item:{type:'frame',id:'a',channels:{voice_transcript:{role:'user',text:'hello',secret:'x'}}}}]};
  });
  const p={threadId:'a',key:crypto.randomUUID(),output:'audio'};
  await api.change(client,{...p,action:'start',prompt:'evil'});
  await api.change(client,{...p,action:'text',text:'hello',role:'developer'});
  expect(calls[0][1].prompt).toBeUndefined();
  expect(calls[1][1].role).toBe('user');
  for(const threadId of ['a','b'])expect(api.observe({method:'thread/realtime/transcript/done',params:{threadId,role:'user',text:'x',secret:'x'}})).toBe(true);
  expect(messages).toEqual([{threadId:'a',key:p.key,event:'transcript/done',role:'user',text:'x'}]);
  expect((await api.change(client,{...p,action:'history'})).rows).toEqual([{id:'a',role:'user',text:'hello'}]);
  expect(transcript({type:'sessionInputSaved',input:'secret'})).toBeNull();
  expect(isAllowedBrowserRpcMethod('host/voice')).toBe(true);
  for(const method of ['thread/realtime/start','thread/realtime/appendAudio','account/voiceSettings/write'])expect(isAllowedBrowserRpcMethod(method)).toBe(false);
});
test('completed captions win over late events and duplicate flat stream',()=>{
  const c=new Captions();
  for(const [event,text] of [['item/started',''],['item/transcript/delta','hi'],['item/completed','hello'],['item/completed','late'],['transcript/done','duplicate']])
    c.update({event,text,role:'assistant',id:'a'});
  expect(c.rows).toEqual([{text:'hello',role:'assistant'}]);
});
