import {test,expect,afterEach} from 'bun:test';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,closeSync,rmSync,symlinkSync,linkSync,readdirSync,unlinkSync} from 'node:fs';
import {join} from 'node:path';
import {traverse} from './state-graph.js';
import {DeliveryArchive} from '../delivery-archive.js';

const roots=[];
afterEach(()=>{for(const path of roots.splice(0))rmSync(path,{force:true,recursive:true})});
function fixture(){
  const root=mkdtempSync('/tmp/delivery-');
  roots.push(root);
  for(const id of ['alice','bob'])mkdirSync(join(root,id));
  const account=(id='alice')=>new DeliveryArchive(join(root,id));
  return {root,account,path:join(root,'report 中文.txt'),store:join(root,'alice','deliveries-v1')};
}
function read(account,path,turn='one'){
  const file=account.open(turn,path);
  if(!file)return null;
  try{return readFileSync(file.fd,'utf8')}finally{closeSync(file.fd)}
}

test('archive state transitions and adjacent actions preserve separate versions and accounts',async()=>{
  const actions=['save','replace','delete','restart','view'];
  const states=['absent','live','saved','reused','deleted'];
  let cases=0;
  await traverse('absent',states,actions,async(trace,step)=>{
    const {account,path}=fixture();
    let a=account(),live=null,saved=null,version=0;
    const state=()=>saved===null?(live===null?'absent':'live'):
      live===null?'deleted':live===saved?'saved':'reused';
    for(const action of trace){
      const from=state();
      if(action==='save'){
        if(!saved&&!live)await expect(a.save('one',path)).rejects.toThrow();
        else {await a.save('one',path);saved??=live}
      }
      if(action==='delete'){rmSync(path,{force:true});live=null}
      if(action==='replace')writeFileSync(path,live='version-'+(++version));
      if(action==='restart')a=account();
      expect(read(a,path)).toBe(saved);
      expect(read(account('bob'),path)).toBeNull();
      expect(read(a,path,'other')).toBeNull();
      if(live)expect(readFileSync(path,'utf8')).toBe(live);
      step({action,from,to:state()});
    }
    cases++;
  },{pairs:true});
  expect(cases).toBe(25+125);
},15000);

test('concurrent saves and lost acknowledgement do not overwrite a published file',async()=>{
  const {path,account,store}=fixture(),a=account();
  writeFileSync(path,'first');
  await Promise.all([a.save('one',path),a.save('one',path),account().save('one',path)]);
  writeFileSync(path,'second');
  await account().save('one',path);
  await account().save('two',path);
  await account('bob').save('one',path);
  unlinkSync(path);
  expect(read(a,path)).toBe('first');
  expect(read(a,path,'two')).toBe('second');
  expect(read(account('bob'),path)).toBe('second');
  expect(readdirSync(store)).toHaveLength(2);
});

test('generated path and content classes reject credentials, aliases, links and stale writes',async()=>{
  const {root,path,account,store}=fixture(),a=account();
  for(const name of ['.env','auth.json','x.pem','my-token.txt','file.key','session.db','id_rsa','login.json','secret.txt']){
    writeFileSync(join(root,name),'test');
    await expect(a.save('one',join(root,name))).rejects.toThrow();
  }
  writeFileSync(path,'original');
  for(const bad of ['/etc/hosts','/home/dev/doc','/tmp/../tmp/report',path+'\0','/var/tmp/./file']){
    await expect(a.save('one',bad)).rejects.toThrow();
  }
  symlinkSync(path,join(root,'alias'));
  await expect(a.save('one',join(root,'alias'))).rejects.toThrow();
  linkSync(path,join(root,'second'));
  await expect(a.save('one',path)).rejects.toThrow();
  unlinkSync(join(root,'second'));
  for(const prefix of [0,1048571])for(const secret of ['{"refresh_token":"synthetic"}','password=synthetic','{"cookies":[{"name":"session"}]}','-----BEGIN PRIVATE KEY-----']){
    writeFileSync(path,' '.repeat(prefix)+secret);
    await expect(a.save('one',path)).rejects.toThrow();
    expect(read(a,path)).toBeNull();
  }
  writeFileSync(path,'x'.repeat(2**21));
  const pending=a.save('one',path);
  writeFileSync(path,'changed');
  await expect(pending).rejects.toThrow();
  expect(readdirSync(store)).toHaveLength(0);
  await a.save('one',path);
  expect(read(a,path)).toBe('changed');
});

test('unwritable store and substituted directories fail closed, then retry',async()=>{
  const {path,account,store,root}=fixture(),a=account();
  writeFileSync(path,'report');
  symlinkSync(join(root,'bob'),store);
  await expect(a.save('one',path)).rejects.toThrow();
  expect(readdirSync(join(root,'bob'))).toHaveLength(0);
  unlinkSync(store);
  writeFileSync(store,'obstruction');
  await expect(a.save('one',path)).rejects.toThrow();
  unlinkSync(store);
  await a.save('one',path);
  expect(read(account(),path)).toBe('report');
});

test('restart clears dead writers, keeps active ones and fails closed on damage',async()=>{
  const {path,store,account}=fixture();
  writeFileSync(path,'x'.repeat(2**20+1));
  const pending=account().save('one',encodeURI(path));
  const stale=join(store,'99999999-00000000-0000-0000-0000-000000000000.part');
  mkdirSync(stale);
  writeFileSync(join(stale,'file'),'incomplete');
  const a=account();
  expect(readdirSync(store)).toHaveLength(1);
  expect(a.open('one',path)).toBeNull();
  await pending;
  expect(read(a,path)?.length).toBe(2**20+1);
  writeFileSync(path,'replacement');
  unlinkSync(join(store,readdirSync(store)[0],'file'));
  expect(()=>read(a,path)).toThrow();
  await expect(a.save('one',path)).rejects.toThrow();
});
