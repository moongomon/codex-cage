import {fc,check,generated,rules,fault,matrix,temporary} from './support.js';
import {textFile} from '../../text-files.js';
import {readFileSync,writeFileSync,readdirSync} from 'node:fs';
const file=root=>params=>textFile({path:root+'/note.txt',...params},[root]);
generated('Unicode file edits round trip and return current revision',fc.array(fc.string({unit:'grapheme',maxLength:16}).filter(s=>!s.includes('\0')),{minLength:1,maxLength:5}),changes=>temporary(root=>{
  const edit=file(root);
  let version;
  for(const content of changes){
    ({version}=edit({action:version?'save':'create',content,version}));
    check.deepEqual(edit({action:'read'}),{content,version});
  }
}));
rules('byte cap on both ASCII and multibyte writes',()=>temporary(root=>{
  for(const [char,over] of matrix(['a','中','😀'],[true,false])){
    const content=char.repeat(180000/Buffer.byteLength(char))+(over?'a':'');
    const call=()=>textFile({path:root+'/'+char,action:'create',content},[root]);
    if(over)check.throws(call,/180 KB/);else check.ok(call().version);
  }
}));
fault('concurrent external save preserves the winning bytes and leaves no temp file',()=>temporary(root=>{
  const edit=file(root);
  const {version}=edit({action:'create',content:'base'});
  writeFileSync(root+'/note.txt','external');
  check.throws(()=>edit({action:'save',content:'old',version}),/重新读取/);
  check.equal(readFileSync(root+'/note.txt','utf8'),'external');
  check.deepEqual(readdirSync(root),['note.txt']);
}));

import {FileStreams} from '../../file-streams.js';
generated('watch notifications never include siblings of the requested file',fc.array(fc.string()),parts=>temporary(async root=>{
  const path=root+'/file',events=[],client={readyState:1,send:m=>events.push(JSON.parse(m).payload.params)};
  writeFileSync(path,'test');
  const api=new FileStreams(async()=>({}),[root]);
  await api.change(client,{action:'watch',key:crypto.randomUUID(),path});
  api.observe({method:'fs/changed',params:{watchId:[...api.entries.keys()][0],changedPaths:[path,...parts.map(s=>root+'/'+s)]}});
  check.deepEqual(events[0].paths,['file']);
}));
rules('stream actions require a valid key, open socket, allowed root and supported method',()=>temporary(async root=>{
  for(const [action,key,readyState,path] of matrix(['search','watch','query','invalid'],[crypto.randomUUID(),''],[1,3],[root,'/'])){
    const api=new FileStreams(async()=>({}),[root]);
    const op=api.change({readyState},{action,path,key});
    if(['watch','search'].includes(action)&&key&&readyState===1&&path===root)await op;
    else{
      const reason=!key||readyState!==1?/需要 WebSocket/:action==='query'?/重新打开搜索/:
        action==='invalid'?/先关闭其他文件监听/:/路径超出范围/;
      await check.rejects(op,reason);
      check.equal(api.entries.size,0);
    }
  }
}));
fault('failed search setup and late events after restart cannot leak streams',()=>temporary(async root=>{
  let fail=true;
  const api=new FileStreams(async()=>{if(fail)throw Error('timeout')},[root]);
  const client={readyState:1,send(){throw Error('stale')}},params={action:'watch',path:root,key:crypto.randomUUID()};
  await check.rejects(api.change(client,params),/无法开启文件监听/);
  check.equal(api.entries.size,0);fail=false;
  await api.change(client,params);
  const watchId=[...api.entries.keys()][0];
  api.reset();
  check.ok(api.observe({method:'fs/changed',params:{watchId,changedPaths:[root]}}));
}));

import {traverse} from '../state-graph.js';
rules('watch/search graph: timeout, query replacement, late event, release and reset',()=>traverse(
  'off',['off','watch','search','a','b'],['watch','search','a','b','late','stop','timeout','restart'],async(trace,edge)=>{
    let state='off',fail=false,id,sends=0;
    const client={readyState:1,send(){sends++}},key=crypto.randomUUID();
    const api=new FileStreams(async(m,p)=>{
      if(m==='fs/watch'||m.endsWith('sessionStart')){id=p.watchId||p.sessionId;if(fail)throw Error('timeout')}
    },[process.cwd()]);
    for(const action of trace){
      const from=state;
      fail=action==='timeout';
      if(action==='restart'){api.reset();state='off'}
      else if(action==='late'){
        const before=sends;
        api.observe({method:'fuzzyFileSearch/sessionUpdated',params:{query:'a',sessionId:id,files:[]}});
        api.observe({method:'fs/changed',params:{watchId:id,changedPaths:[process.cwd()+'/file']}});
        check.equal(sends-before,Number(state==='watch'||state==='a'));
      }else{
        const query=action==='a'||action==='b';
        const op=api.change(client,{action:query?'query':fail?'watch':action,key,path:process.cwd(),query:action});
        if(fail||(query?['off','watch'].includes(state):action!=='stop'&&state!=='off'))
          await check.rejects(op,query?/重新打开搜索/:state==='off'?/无法开启文件监听/:/先关闭其他文件监听/);
        else{await op;state=action==='stop'?'off':action}
      }
      check.equal(api.entries.size,Number(state!=='off'));
      edge({action,from,to:state});
    }
  }
));
