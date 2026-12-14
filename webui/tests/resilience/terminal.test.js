import {fc,check,generated,rules,fault,matrix,temporary} from './support.js';
import {normalizeTerminalResize,resolveTerminalCwd} from '../../terminal-service.js';
import {mkdirSync,rmdirSync} from 'node:fs';
const resize=(cols,rows)=>normalizeTerminalResize({type:'resize',cols,rows});
generated('terminal size survives JSON string conversion',fc.tuple(fc.integer({min:20,max:500}),fc.integer({min:5,max:200})),([cols,rows])=>{
  check.deepEqual(resize(String(cols),String(rows)),{cols,rows});
});
rules('terminal geometry boundaries',()=>{
  for(const [cols,rows] of matrix([19,20,500,501],[4,5,200,201]))
    check.equal(!!resize(cols,rows),cols>=20&&cols<=500&&rows>=5&&rows<=200);
});
fault('deleted terminal directory falls back and can be restored',()=>temporary(root=>{
  const dir=root+'/project',cwd=()=>resolveTerminalCwd(dir,[root],root);
  mkdirSync(dir);check.equal(cwd(),dir);
  rmdirSync(dir);check.equal(cwd(),root);
  mkdirSync(dir);check.equal(cwd(),dir);
}));
