import {fc,check,generated,rules,fault,matrix} from './support.js';
import {workspaceConfig} from '../../workspace-config.js';
import {modelFields,parseOutputSchema} from '../../public/model-params.js';

generated('structured output preserves arbitrary property names without inserting keys',fc.string({maxLength:100}),name=>{
  const value={type:'object',properties:{[name]:{type:'string'}},required:[name]};
  check.deepEqual(parseOutputSchema(JSON.stringify(value)),value);
});
rules('summary, tier and one-shot overrides are independent',()=>{
  for(const [summary,tier,once] of matrix(['auto','none','detailed','concise','',null],['fast','default',''],['default','fast',null])){
    const params=modelFields({serviceTiers:[{id:'fast'}]},{summary,tier},{tier:once});
    check.equal(params.summary,summary||undefined);
    check.equal(params.serviceTier,tier==='default'?null:tier||undefined);
    check.equal(params.serviceTierForTurn,once||undefined);
  }
});
fault('a lost write receipt must be checked against the new user version',async()=>{
  let version='v1',writes=0;
  const request=async method=>{
    if(method==='config/read')return {layers:[{name:{type:'user'},version,config:{}}]};
    writes++;version='v2';throw Error('disconnected');
  };
  const save=()=>workspaceConfig(request,{action:'write',version:'v1',changes:{model_verbosity:'high'}});
  await check.rejects(save(),/disconnected/);
  await check.rejects(save(),/其他窗口/);
  check.equal(writes,1);
});

import {gatewayAuthLabel} from '../../public/configuration.js';
generated('unknown gateway auth modes cannot display supplied credentials',fc.string(),value=>{
  check.equal(gatewayAuthLabel({type:'customGateway',auth:{mode:'unknown:'+value,token:value}}),'认证方式未知');
});
rules('authentication display belongs only to custom gateways',()=>{
  const labels=new Map([['none','网关未配置认证'],['environmentVariable','环境变量认证'],['externallyConfigured','外部管理认证，OAuth 登录状态未知'],[null,'认证方式未知']]);
  for(const [type,mode] of matrix(['customGateway','openai','gcp','bedrock'],[...labels.keys()])){
    check.equal(gatewayAuthLabel({type,auth:{mode}}),type==='customGateway'?labels.get(mode):'');
  }
});
fault('a failed provider lookup leaves the next read usable without forwarding secrets',async()=>{
  await check.rejects(workspaceConfig(async()=>{throw Error('offline')},{action:'providers'}),/offline/);
  const result=await workspaceConfig(async()=>({data:[{id:'local',settings:{type:'customGateway',auth:{mode:'externallyConfigured',token:'secret'}}}]}),{action:'providers'});
  check.ok(!JSON.stringify(result).includes('secret'));
  check.match(gatewayAuthLabel(result.data[0].settings),/未知/);
});

import {traverse} from '../state-graph.js';
import {modelPreferences} from '../../public/model-params.js';
import {storage} from './support.js';
rules('one-shot preference graph: failed submit retains lease, steer and other model never consume it',()=>traverse(
  false,[false,true],['save','clear','send','loss','steer','foreign'],async(trace,edge)=>{
    const api=modelPreferences({preferences:storage(),selected:()=>({model:'a'}),scope:()=>1,changed(){}});
    let state=false;
    for(const action of trace){
      const from=state;
      if(action==='save'){api.save({},{tier:'default'});state=true}
      else if(action==='clear'){api.clear();state=false}
      else{
        const eligible=!['steer','foreign'].includes(action);
        const result=api.submit({model:action==='foreign'?'b':'a'},async p=>{
          check.equal(p.serviceTierForTurn,state&&eligible?'default':undefined);
          if(action==='loss')throw Error('lost');
        },action!=='steer');
        if(action==='loss')await check.rejects(result,/lost/);else await result;
        if(action==='send')state=false;
      }
      check.equal(!!api.current(),state);
      edge({action,from,to:state});
    }
  }
));
fault('old submit settles after clear and replacement without consuming new options',async()=>{
  const gate=Promise.withResolvers();
  const api=modelPreferences({preferences:storage(),selected:()=>({model:'a'}),scope:()=>1,changed(){}});
  api.save({},{tier:'default'});
  const old=api.submit({model:'a'},()=>gate.promise);
  api.clear();api.save({},{schema:{type:'object'}});
  gate.resolve();await old;
  check.deepEqual(api.current().next.schema,{type:'object'});
});

generated('changes before delivery cannot replace a prepared model or its options',
  fc.array(fc.constantFrom('switch','save','clear','restore'),{minLength:1,maxLength:40}),async actions=>{
    let model='alpha';
    const api=modelPreferences({preferences:storage(),selected:()=>({model}),scope:()=>1,changed(){}});
    api.save({summary:'concise'},{tier:'default'});
    const dispatch=api.prepare({model,effort:'high'});
    let replacement=false;
    for(const action of actions){
      if(action==='switch')model='beta';
      if(action==='restore')model='alpha';
      if(action==='save'){api.save({summary:'none'},{schema:{type:'object'}});replacement=true}
      if(action==='clear'){api.clear();replacement=false}
    }
    const pending=api.current();
    const sent=await dispatch(p=>p);
    check.deepEqual(sent,{model:'alpha',effort:'high',summary:'concise',serviceTierForTurn:'default'});
    check.equal(api.current(),replacement?pending:null);
  });

rules('prepared options survive rejection and only a confirmed consuming send uses them',async()=>{
  for(const [consume,accepted,changed] of matrix([true,false],[true,false],[true,false])){
    let model='a';
    const api=modelPreferences({preferences:storage(),selected:()=>({model}),scope:()=>1,changed(){}});
    api.save({summary:'detailed'},{tier:'default'});
    const dispatch=api.prepare({model},consume);
    if(changed)model='b';
    const sent=[];
    const send=dispatch(p=>{sent.push(p);if(!accepted)throw Error('rejected')});
    if(accepted)await send;else await check.rejects(send,/rejected/);
    check.deepEqual(sent,[{model:'a',summary:'detailed',...(consume?{serviceTierForTurn:'default'}:{})}]);
    model='a';
    check.equal(!!api.current(),!(consume&&accepted));
  }
});

fault('two pending preparations cannot spend one override twice, even after a late receipt',async()=>{
  const api=modelPreferences({preferences:storage(),selected:()=>({model:'a'}),scope:()=>1,changed(){}});
  api.save({},{tier:'default'});
  const gate=Promise.withResolvers(),sent=[];
  const first=api.prepare({model:'a'}),second=api.prepare({model:'a'});
  const send=p=>{sent.push(p);return gate.promise};
  const receipt=first(send);
  await check.rejects(second(send));
  gate.resolve();await receipt;
  await check.rejects(second(send));
  check.deepEqual(sent,[{model:'a',serviceTierForTurn:'default'}]);
  check.equal(api.current(),null);
});
