import {test} from 'bun:test';
import {check,fc,generated,rules,fault,matrix,storage} from './support.js';
import {traverse} from '../state-graph.js';
import {AttachmentUploads,scaledSize,uploadAttachment} from '../../public/attachment-uploads.js';
import {draftStore} from '../../public/drafts.js';

const image={name:'same.png',size:300};
const small={path:'/tmp/attachment-sm/same.png',reduced:true,bytes:200};
const full={path:'/tmp/attachment-lg/same.png',reduced:false,bytes:300};

test('upload boundary accepts only a successful Codex upload receipt',async()=>{
  const signal=new AbortController().signal;
  const file=new File(['hello'],'a & b.txt');
  for(const [status,path] of matrix([201,413,500],[null,'/etc/hosts','/tmp/attachment-fixture/a & b.txt'])){
    const sent=[];
    const result=uploadAttachment(async(url,options)=>{
      sent.push([url,options.method,options.headers['Content-Type'],await options.body.text()]);
      return Response.json({path},{status});
    },file,signal);
    if(status===201&&path?.endsWith(file.name)){
      check.deepEqual(await result,{path,bytes:5,reduced:false});
    }else await check.rejects(result,/Upload failed/);
    check.deepEqual(sent,[['/api/files/upload?name=a%20%26%20b.txt','POST','application/octet-stream','hello']]);
  }
  for(const size of [0,25*1024*1024,25*1024*1024+1]){
    let posts=0;
    const op=uploadAttachment(async()=>{posts++;return Response.json(full)},{...image,size},signal,true);
    if(size>25*1024*1024)await check.rejects(op,/25 MB/);
    else check.equal((await op).bytes,size);
    check.equal(posts,Number(size<=25*1024*1024));
  }
});

const side=fc.oneof(fc.constantFrom(1,2047,2048,2049,2**31-1),fc.integer({min:1,max:2**31-1}));
generated('reduced canvas keeps aspect ratio to one pixel, never upscales or rounds to zero',fc.tuple(side,side),([w,h])=>{
  const size=scaledSize(w,h);
  if(w<=2048&&h<=2048)return check.equal(size,undefined);
  const [x,y]=size;
  check.equal(Math.max(x,y),2048);
  check.ok(x>=1&&y>=1&&x<=w&&y<=h);
  check.ok(Math.abs(x*h-y*w)<=Math.max(w,h));
});

generated('duplicate names, failures and retries preserve selection order and send only successful slots',
  fc.array(fc.constantFrom('ok','fail','remove'),{minLength:1,maxLength:35}),async outcomes=>{
    const calls=outcomes.map(()=>0);
    const selections=outcomes.map((_,i)=>({name:'repeat.txt',id:i}));
    const path=i=>'/tmp/attachment-'+i+'/repeat.txt';
    const uploads=new AttachmentUploads(async({id})=>{
      if(++calls[id]===1&&outcomes[id]!=='ok')throw Error('offline');
      return {path:path(id)};
    },()=>{});
    uploads.add(selections);
    await uploads.queue;
    check.deepEqual(uploads.paths,selections.filter(({id})=>outcomes[id]==='ok').map(({id})=>path(id)));
    const saved=uploads.unfinished;
    const reopened=new AttachmentUploads();
    reopened.reset(uploads.paths,saved);
    check.deepEqual(reopened.unfinished,saved);
    for(const row of uploads.rows.slice().reverse()){
      if(row.file&&outcomes[row.file.id]==='remove')uploads.remove(row);
      else uploads.retry(row);
    }
    await uploads.queue;
    check.deepEqual(uploads.paths,selections.filter(({id})=>outcomes[id]!=='remove').map(({id})=>path(id)));
    check.deepEqual(calls,outcomes.map(outcome=>outcome==='fail'?2:1));
    check.ok(!uploads.pending&&!uploads.failed);
  });

fault('account switch before acknowledgement discards the old upload, queued work and retries',async()=>{
  const db=storage(),drafts=draftStore(db,check.fail);
  const calls=[];
  let release;
  const uploads=new AttachmentUploads(file=>{
    calls.push(file.name);
    if(calls.length===1)return new Promise(resolve=>release=resolve);
    if(calls.length<4)throw Error('disconnected');
    return full;
  },()=>{});
  uploads.add([image,{name:'must-not-start'}]);
  const first=uploads.queue;
  await Promise.resolve();
  drafts.write('a',{text:'keep',unfinished:uploads.unfinished,attachments:uploads.paths});
  const old=uploads.reset();
  uploads.add([image]);
  await uploads.queue;
  uploads.retry(uploads.rows[0]);
  await uploads.queue;
  check.ok(uploads.failed);
  uploads.retry(uploads.rows[0]);
  await uploads.queue;
  drafts.write('b',{attachments:uploads.paths});
  release(small);await first;
  uploads.retry(old[0]);uploads.remove(old[0]);
  check.deepEqual(uploads.paths,[full.path]);
  check.deepEqual(calls,Array(4).fill(image.name));
  for(let i=0;i<2;i++){
    const saved=draftStore(db,check.fail).read('a');
    uploads.reset(saved.attachments,saved.unfinished);
    check.deepEqual(uploads.rows.map(row=>row.name),[image.name,'must-not-start']);
    check.ok(uploads.failed&&!uploads.pending&&uploads.rows.every(row=>!row.file));
    check.deepEqual(drafts.read('b').attachments,[full.path]);
    check.equal(saved.text,'keep');
  }
});

// One selected, reducible image. Independent outcomes for both requests;
// no full-only upload without a confirmed smaller version. Other files and
// duplicate selections are exercised by the generated sequence above.
const states=['shrinking','failed','small','switching','fullFailed','full','bothSmall','removed'];
const actions=['accept','timeout','switch','retry','remove','late'];
rules('attachment graph: first upload, retries, cached choices, removal and late receipts',()=>traverse(
  'shrinking',states,actions,async(trace,edge)=>{
    const requests=[];
    const uploads=new AttachmentUploads((file,signal,original)=>new Promise((ok,fail)=>{
      requests.push({ok:()=>ok(original?full:small),fail:()=>fail(Error('timeout')),signal,original});
    }),()=>{});
    uploads.add([image]);
    const row=uploads.rows[0];
    await Promise.resolve();
    let state='shrinking',attempts=1;
    for(const action of trace){
      const from=state;
      const pending=['shrinking','switching'].includes(state);
      const current=requests.at(-1);
      if(action==='remove'){
        uploads.remove(row);
        if(pending){
          check.ok(current.signal.aborted);
          current.ok();await uploads.queue;
        }
        state='removed';
      }else if(action==='switch'){
        uploads.switchVersion(row);
        if(state==='small'){state='switching';attempts++}
        else if(state==='fullFailed')state='small';
        else if(state==='full')state='bothSmall';
        else if(state==='bothSmall')state='full';
      }else if(action==='retry'){
        uploads.retry(row);
        if(state==='failed'){state='shrinking';attempts++}
        if(state==='fullFailed'){state='switching';attempts++}
      }else if(action==='late'){
        requests.at(-2)?.ok();
      }else if(pending){
        if(action==='accept'){
          current.ok();
          state=state==='shrinking'?'small':'full';
        }else{
          current.fail();
          state=state==='shrinking'?'failed':'fullFailed';
        }
        await uploads.queue;
      }
      await Promise.resolve();
      check.equal(requests.length,attempts);
      check.equal(uploads.rows.length,Number(state!=='removed'));
      check.equal(uploads.pending,['shrinking','switching'].includes(state));
      if(uploads.pending)check.equal(requests.at(-1).original,state==='switching');
      check.equal(uploads.failed,['failed','fullFailed'].includes(state));
      check.deepEqual(uploads.paths,state==='full'?[full.path]:['small','bothSmall'].includes(state)?[small.path]:[]);
      check.equal(uploads.unfinished.length,Number(uploads.pending||uploads.failed));
      edge({action,from,to:state});
    }
  },{pairs:true}
));
