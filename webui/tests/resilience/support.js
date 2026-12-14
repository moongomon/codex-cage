import {test} from 'bun:test';
import {mkdtempSync,rmSync,existsSync,renameSync,mkdirSync,rmdirSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import * as fc from 'fast-check';
export {fc};
export {default as check} from 'node:assert/strict';

export function matrix(...dimensions){
  return dimensions.reduce((rows,values)=>rows.flatMap(row=>values.map(x=>[...row,x])),[[]]);
}

export function generated(name,arbitrary,verify){
  test('generated: '+name,async()=>{
    await fc.assert(fc.asyncProperty(arbitrary,verify),{
      seed:Number(process.env.CAGE_SEED??20261214),numRuns:Number(process.env.CAGE_RUNS??80),
      path:process.env.CAGE_PATH??'',verbose:true
    });
  },60000);
}

export function rules(name,run){test('rules: '+name,run)}
export function fault(name,run){test('fault: '+name,run,15000)}

export async function temporary(run){
  const dir=mkdtempSync(join(tmpdir(),'cage-resilience-'));
  try{await run(dir)}finally{rmSync(dir,{recursive:true,force:true})}
}
export function storage(){
  const data=new Map();
  return {getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,v),removeItem:k=>data.delete(k)};
}

// Substitute a directory for the destination so rename fails even as root.
// Restore the last durable snapshot before checking retries or restarting.
export function blockCommit(path,operation){
  const original=existsSync(path);
  if(original)renameSync(path,path+'.old');
  mkdirSync(path);
  try{operation()}finally{
    rmdirSync(path);
    if(original)renameSync(path+'.old',path);
  }
}
