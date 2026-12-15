import {isDeepStrictEqual} from 'node:util';
import {readProfiles} from './account-hub.js';

// The host controller is the only writer. No Docker or filesystem operations
// are accepted through the web API. Never forward /routes to browser clients.
export async function brokerRequest(path, endpoint, body) {
  const raw=body===undefined?undefined:JSON.stringify(body);
  const response=await fetch('http://localhost/'+endpoint,{
    unix:path,method:raw?'POST':'GET',body:raw,
    headers:raw?{'content-type':'application/json'}:{},
    redirect:'error',signal:AbortSignal.timeout(5000),
  });
  const data=await response.json();
  if(!response.ok)throw Error(data.error||'添加账号服务暂不可用');
  return data;
}

export function createRegistry(profiles, path) {
  let fixed=new Map(profiles);
  let syncing;
  async function refresh(){
    const rows=await brokerRequest(path,'routes');
    if(!Array.isArray(rows)) throw Error('Invalid profile registry');
    const extra=rows.length?readProfiles(JSON.stringify(rows)):new Map();
    // Compose returns all enabled accounts, starting with default. Older
    // enrollment-only controllers send additions without the primary.
    if(extra.has('default')){
      if(rows[0].id!=='default')throw Error('Invalid primary profile');
      fixed=extra;
    }
    const combined=new Map(fixed);
    for(const [id,p] of extra) if(!fixed.has(id)) combined.set(id,p);
    const primary=fixed.get('default');
    if(primary&&[...combined.values()].some(p=>p.shared)){
      combined.set('default',{...primary,shared:true});
    }
    // In-flight conversations compare profile identity across worker calls.
    // A no-op registry refresh must not retire an unchanged route.
    for(const [id,next] of combined){
      const current=profiles.get(id);
      if(isDeepStrictEqual(current,next))combined.set(id,current);
    }
    profiles.clear();
    for(const [id,p] of combined) profiles.set(id,p);
  }
  return {
    refresh(){
      if(!syncing)syncing=refresh().finally(()=>{syncing=null;});
      return syncing;
    },
    async handle(req,res,readBody){
      res.setHeader('cache-control','no-store');
      res.setHeader('content-type','application/json');
      const reply=(status,value)=>{res.writeHead(status);res.end(JSON.stringify(value));};
      const post=req.method==='POST';
      if(!post && req.method!=='GET')return reply(405,{});
      let action='status', data;
      if(post){
        if(req.headers['x-cage-action']!=='enroll'||!req.headers['content-type']?.startsWith('application/json'))
          return reply(403,{error:'请求无效'});
        try{
          const body=await readBody(req,2048);
          action=body.action;
          if(!['start','retry','cancel','card'].includes(action))return reply(400,{error:'操作无效'});
          if(action==='card')data={card:body.card,jobId:body.jobId};
          else data=action==='start'?{id:body.id,name:body.name,shared:body.shared,port:body.port}:{jobId:body.jobId};
        }catch{return reply(400,{error:'参数无效'});}
      }
      try{
        // Credentials stay in the host controller; the browser only relays the card once.
        const status=await brokerRequest(path,action==='card'?'login-card':action,data);
        if(status.job?.phase==='done')await this.refresh();
        reply(200,status);
      }catch(error){
        const validation=error.message && /[\u4e00-\u9fff]/.test(error.message);
        reply(validation?400:503,{error:validation?error.message:'添加账号服务暂时离线，请稍后重试。'});
      }
    }
  };
}
