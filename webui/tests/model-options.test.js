import {expect,test} from 'bun:test';
import fc from 'fast-check';
import {configValue,fields} from '../public/config-fields.js';
import {modelFields,modelPreferences,forwardModelFields,parseOutputSchema,serviceTiers} from '../public/model-params.js';
import {providerPatch,workspaceConfig} from '../workspace-config.js';
import {TurnQueue} from '../turn-queue.js';
import {createMessageEditor} from '../edit-service.js';
import {isAllowedBrowserRpcMethod} from '../server-security.js';

const model={model:'a',serviceTiers:[{id:'priority',name:'Fast'}],additionalSpeedTiers:['priority','flex']};
const schema={type:'object',properties:{value:{type:'integer'}},required:['value'],additionalProperties:false};
const sample=modelFields(model,{tone:'friendly',summary:'concise',tier:'priority'},{tier:'default',schema,skip:['demo']});

test('rules: model capability, defaults, single-turn tier and ignored legacy fields',()=>{
  expect(serviceTiers(model)).toEqual([['default','标准速度'],['priority','Fast'],['flex','flex']]);
  expect(modelFields(null,{},{})).toEqual({});
  for(const tier of ['','default','priority','flex','bad']){
    for(const once of ['','default','priority','bad']){
      const result=modelFields(model,{tier},{tier:once});
      expect(Object.hasOwn(result,'serviceTier')).toBe(['default','priority','flex'].includes(tier));
      if(tier==='default')expect(result.serviceTier).toBeNull();
      expect(result.serviceTierForTurn).toBe(['default','priority'].includes(once)?once:undefined);
      expect(result).not.toHaveProperty('multiAgentMode');
      expect(result).not.toHaveProperty('personality');
    }
  }
  expect(sample.outputSchema).toEqual(schema);
  expect(sample.additionalContext.responsePreferences.value).toContain('demo');
  expect(sample).not.toHaveProperty('disabledPluginIds');
  expect(forwardModelFields({...sample,sandbox:'no',additionalContext:{...sample.additionalContext,localMemory:'secret'}})).toEqual(sample);
});
test('structured output rejects broken, oversized and ambiguous forms',()=>{
  expect(parseOutputSchema(JSON.stringify(schema))).toEqual(schema);
  expect(parseOutputSchema('')).toBeUndefined();
  for(const raw of ['{','false','{}','[]',JSON.stringify({...schema,required:['missing']}),JSON.stringify({...schema,properties:{x:{$ref:'https://example.invalid'}}}),JSON.stringify({...schema,title:'汉'.repeat(11000)})])
    expect(()=>parseOutputSchema(raw)).toThrow(/JSON Schema|顶层必须为 object|required 只能/);
});
function fixture(){
  const data=new Map();
  let gen=1,selected=model;
  const prefs=modelPreferences({preferences:{getItem:k=>data.get(k),setItem:(k,v)=>data.set(k,v)},selected:()=>selected,scope:()=>gen,changed(){}});
  prefs.save({tier:'priority'},{tier:'default',schema});
  return {prefs,switch(){gen++},choose(m){selected=m}};
}
test('faults: duplicate, dropped and late sends cannot consume another draft',async()=>{
  const {prefs,choose,switch:move}=fixture();
  const gate=Promise.withResolvers();
  const send=(fn,consume)=>prefs.submit(model,fn,consume);
  expect((await send(v=>v,false)).outputSchema).toBeUndefined();
  const p=send(()=>gate.promise);
  await expect(send(()=>{})).rejects.toThrow('提交中');
  gate.reject(Error('offline'));await expect(p).rejects.toThrow('offline');
  expect(prefs.current().next.schema).toEqual(schema);
  choose({model:'b'});expect(prefs.current()).toBeNull();choose(model);
  const second=Promise.withResolvers(),late=send(()=>second.promise);
  move();prefs.clear();
  prefs.save({}, {tier:'flex'});
  second.resolve({});await late;
  expect((await send(v=>v)).serviceTierForTurn).toBe('flex');
  expect(await send(v=>v)).toEqual(model);
});
test('generated: one-shot output disappears after exactly one accepted submission',async()=>{
  await fc.assert(fc.asyncProperty(fc.array(fc.boolean(),{maxLength:35}),async values=>{
    const {prefs}=fixture();
    let applied=0;
    for(const fail of [...values,false]){
      try{await prefs.submit(model,async v=>{if(fail)throw Error('loss');if(v.outputSchema)applied++})}
      catch(e){expect(e.message).toBe('loss')}
    }
    expect(applied).toBe(1);
  }),{seed:2832});
});
test('queue and edit keep model fields, not arbitrary additional context',async()=>{
  const captured=[];
  const settings={model:'a',...sample,additionalContext:{...sample.additionalContext,other:'no'}};
  const q=new TurnQueue(async p=>{captured.push(p);return {turn:{id:'b'}}},()=>{});
  q.started({threadId:'t',turn:{id:'a'}});
  q.change({action:'add',threadId:'t',turnId:'a',input:[{type:'text',text:'queued'}],settings});
  await q.completed({threadId:'t',turn:{id:'a',status:'completed'}});
  const edit=createMessageEditor(async(method,p)=>{
    if(method==='thread/read')return {thread:{id:'t',cwd:'/tmp',status:{type:'idle'},turns:[{id:'u',items:[{id:'i',type:'userMessage',content:[]}]}]}};
    if(method==='turn/start'){captured.push(p);return {turn:{id:'next'}}}
  },{list:()=>({items:[]})});
  await edit({threadId:'t',beforeTurnId:'u',messageId:'i',text:'changed',settings});
  expect(captured.length).toBe(2);
  for(const p of captured){
    expect(p).toMatchObject(sample);
    expect(p.additionalContext).not.toHaveProperty('other');
  }
});
test('config field rules cover all paths, clears and bounds; nested secret fields never reach UI',async()=>{
  for(const [path,,section,kind,max] of fields){
    expect(configValue(path,null)).toBeNull();
    const valid=Array.isArray(kind)?kind:kind==='boolean'?[true,false]:kind==='number'?[1,max||Number.MAX_SAFE_INTEGER]:['abc'];
    for(const value of valid)expect(configValue(path,value)).toBe(value);
    for(const bad of [[],{},0,-1,1.5,Number.MAX_SAFE_INTEGER+1])expect(()=>configValue(path,bad)).toThrow(/请检查「.+」的值/);
    expect(section).toBeTruthy();
  }
  for(const path of ['analytics.enabled','otel','memories','mcp_servers','hooks','__proto__','constructor','agents.foo'])
    expect(()=>configValue(path,null)).toThrow(/配置项未开放/);
  const request=async()=>({layers:[{name:{type:'user'},config:{model:'one',auth:'secret'},version:'1'}],config:{model:'two',auth:'secret'},origins:{model:{name:{type:'project'}}}});
  const result=await workspaceConfig(request,{action:'read'});
  expect(result.rows.model).toEqual({value:'one',effective:'two',source:{type:'project'}});
  expect(JSON.stringify(result)).not.toContain('secret');
  expect(isAllowedBrowserRpcMethod('config/batchWrite')).toBe(false);
  expect(isAllowedBrowserRpcMethod('host/preferences')).toBe(true);
});
test('stale or missing config versions and invalid batches cannot partially save',async()=>{
  const calls=[];
  const request=async(method,p)=>{
    if(method==='config/read')return {layers:[{name:{type:'user'},version:'v2',config:{agents:{max_threads:2}}}]};
    calls.push([method,p]);return {status:'ok',version:'v3'};
  };
  for(const [version,changes] of [['v1',{model:'m'}],['v2',{model:'m','memories.enabled':true}],['v2',{}],[null,{compact_prompt:'x'}]])
    await expect(workspaceConfig(request,{action:'write',version,changes})).rejects.toThrow(version==='v1'?/其他窗口变更/:changes.model?/配置项未开放/:/缺少配置版本或修改内容/);
  expect(calls).toHaveLength(0);
  await workspaceConfig(request,{action:'write',version:'v2',changes:{'agents.max_concurrent_threads_per_session':5,review_model:null}});
  expect(calls[0][1]).toEqual({expectedVersion:'v2',edits:[{keyPath:'agents.max_threads',value:5,mergeStrategy:'replace'},{keyPath:'review_model',value:null,mergeStrategy:'replace'}]});
});
test('provider settings reject embedded credentials, secrets, read-only or unknown targets',async()=>{
  const patch={type:'customGateway',name:'Test',baseUrl:'https://example.invalid/v1',envKey:'EXAMPLE_API_KEY'};
  expect(providerPatch(patch,[])).toEqual(patch);
  for(const extra of [{baseUrl:'https://u:p@example.invalid'},{baseUrl:'http://example.invalid'},{baseUrl:'https://example.invalid?key=secret'},{envKey:'never paste a token'},{apiKey:'secret'},{providerId:'openai'}])
    expect(()=>providerPatch({...patch,...extra},[])).toThrow(extra.baseUrl?/HTTPS 地址/:extra.envKey?/envKey/:extra.apiKey?/不支持的提供商字段/:/提供商不可编辑/);
  const request=async()=>({data:[{id:'openai',canEdit:false,name:'OpenAI',baseUrl:'https://example.invalid/?secret',settings:{type:'openai',credentialFile:'secret'}}],canChangeDefault:false});
  expect(JSON.stringify(await workspaceConfig(request,{action:'providers'}))).not.toContain('secret');
  await expect(workspaceConfig(request,{action:'setProvider',providerId:'openai'})).rejects.toThrow(/无法选择该提供商/);
});
