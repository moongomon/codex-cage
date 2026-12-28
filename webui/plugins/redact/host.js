import {manifest} from './manifest.js';
import {redactGrant} from '../../bundled-grants.js';
import {MaskingBusy,requireSafe,stopped} from '../../redaction-fields.js';

export const redactBundle={manifest,create({redaction:host,changed,switchProtection}){
  if(!host)return {};
  requireSafe(redactGrant.id===manifest.id&&redactGrant.scope===manifest.scope&&redactGrant.version===manifest.version&&
    manifest.permissions.every(p=>redactGrant.permissions.has(p)));
  const {id,version,scope}=manifest;
  function snapshot(){
    return {entry:{id,version,scope,phase:'active',configurable:true,generation:host.generation,revision:host.revision,
      views:[],commands:[],operations:['preview','records','page',...(host.route?['checks','term']:[])]},config:{id,...host.publicConfig()}};
  }
  return {snapshot,async rpc(p){
    const response={apiVersion:1,action:p.action};
    if(p.action==='get')return {...response,snapshot:snapshot()};
    const current=()=>requireSafe(host.valid()&&p.expectedGeneration===host.generation&&p.expectedRevision===host.revision);
    current();
    try{
      if(p.action==='read'){
        let output;
        if(p.operation==='preview')output=await host.preview(p.input.change,p.input.text);
        else if(p.operation==='records')output=host.history;
        else if(p.operation==='page')output=host.records(p.input);
        else if(p.operation==='term'&&host.route)output=await host.term(p.input);
        else if(p.operation==='checks'&&host.route){
          const {thread,turns}=p.input;
          requireSafe(Array.isArray(turns)&&turns.length<=64);
          output=[...new Set(turns)].flatMap(turn=>host.records({thread,turn}).rows);
        }else throw stopped();
        current();return {...response,output};
      }
      requireSafe(p.action==='configure'&&typeof p.requestId==='string'&&/^[a-zA-Z0-9_-]{8,80}$/.test(p.requestId));
      if(Object.hasOwn(p.config,'protection')){
        await host.setProtection(p.config,current,switchProtection);
      }else await host.save(p.config,p.expectedRevision);
      changed?.({apiVersion:1,id});
      return {...response,snapshot:snapshot(),receipt:{requestId:p.requestId,outcome:'committed'}};
    }catch(error){
      if(error instanceof MaskingBusy&&p.action==='configure'&&host.revision===p.expectedRevision)
        return {...response,receipt:{requestId:p.requestId,outcome:'rejected',reason:'busy'}};
      throw stopped();
    }
  }};
}};
