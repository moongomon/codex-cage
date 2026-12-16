import {test,expect} from 'bun:test';
import {FileStreams} from '../file-streams.js';
import {temporary} from './resilience/support.js';
import {writeFileSync,symlinkSync} from 'node:fs';
test('watch parent survives replacement, only selected leaf is reported',()=>temporary(async root=>{
  const path=root+'/item',calls=[],events=[],key=crypto.randomUUID();
  writeFileSync(path,'1');
  const client={readyState:1,send:s=>events.push(JSON.parse(s).payload.params)};
  const api=new FileStreams(async(m,p)=>calls.push([m,p]),[root]);
  await api.change(client,{action:'watch',path,key});
  const {watchId}=calls[0][1];
  expect(calls[0][1].path).toBe(root);
  api.observe({method:'fs/changed',params:{watchId,changedPaths:[path,path,root+'/item2','/etc']}});
  expect(events).toEqual([{key,event:'changed',paths:['item']}]);
  await api.change({...client},{action:'stop',key});
  expect(api.entries.size).toBe(1);
  api.close(client);
  expect(calls[1]).toEqual(['fs/unwatch',{watchId}]);
}));
test('search ignores stale notifications, escapes and symlinks out of root',()=>temporary(async root=>{
  writeFileSync(root+'/safe','ok');symlinkSync('/',root+'/outside');
  const key=crypto.randomUUID(),events=[],client={readyState:1,send:s=>events.push(JSON.parse(s).payload.params)};
  const api=new FileStreams(async()=>({}),[root]);
  await expect(api.change(client,{action:'search',key,path:root+'/outside'})).rejects.toThrow(/路径超出范围/);
  await api.change(client,{action:'search',key,path:root});
  const sessionId=[...api.entries.keys()][0];
  for(const query of ['s','sa'])await api.change(client,{action:'query',key,query});
  for(const query of ['s','sa'])api.observe({method:'fuzzyFileSearch/sessionUpdated',params:{sessionId,query,
    files:['safe','../safe','outside','/etc','missing'].map(path=>({root,path,match_type:'file'}))}});
  expect(events).toEqual([{key,event:'results',query:'sa',rows:[{path:'safe',directory:false}]}]);
  api.close(client);
}));
