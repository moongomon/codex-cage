import {legacyMethods} from './cage-plugins.js';
// Both gateway transports and direct worker requests enter here before
// forwarding. JSON.parse validates the syntax but silently keeps the last key.
export function parseBridgeMessage(raw){
  const message=JSON.parse(raw);
  if(!['host/cagePlugins',...legacyMethods].includes(message?.method))return message;
  if(Buffer.byteLength(raw)>256000)throw Error('Bridge payload too large');
  const levels=[];
  for(const match of raw.matchAll(/"(?:[^"\\]|\\.)*"|[{}\[\]]/g)){
    const token=match[0];
    if(token==='{'||token==='['){
      if(levels.length>=32)throw Error('Plugin request too deep');
      levels.push(token==='{'?new Set():null);
    }else if(token==='}'||token===']')levels.pop();
    else if(levels.at(-1)){
      let i=match.index+token.length;
      while(/\s/.test(raw[i]))i++;
      if(raw[i]!==':')continue;
      const keys=levels.at(-1),key=JSON.parse(token);
      if(keys.has(key))throw Error('Duplicate plugin field');
      keys.add(key);
    }
  }
  return message;
}
