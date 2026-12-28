import {randomBytes} from 'node:crypto';
import {modelShape,requireSafe} from './redaction-fields.js';

const targets={chatgpt:'https://chatgpt.com/backend-api/codex',api:'https://api.openai.com/v1'};
const identifier=s=>typeof s==='string'&&/^[a-zA-Z0-9._-]{1,128}$/.test(s);
const allowed=['authorization','chatgpt-account-id','openai-beta','originator','version','user-agent','session-id','thread-id','session_id','conversation_id','x-client-request-id','x-codex-turn-state','x-codex-beta-features','x-codex-installation-id'];
const denied=()=>Response.json({error:{message:'Privacy check failed. Sending paused.'}},{status:403});

// The forwarding function is injected only in isolated tests. No target,
// provider headers or forwarding overrides are accepted from the browser.
export function gateway(owner,forward=fetch){
  const prefix='/'+randomBytes(32).toString('hex');
  const server=Bun.serve({hostname:'127.0.0.1',port:0,maxRequestBodySize:8*1024*1024,idleTimeout:0,
    error:denied,async fetch(req){
      const url=new URL(req.url),path=url.pathname.slice(prefix.length);
      try{
        requireSafe(url.pathname===prefix+path&&!url.search);
        // Built-in OpenAI tries a socket first. Codex treats 426 as a
        // request to use the inspected HTTP transport on this same URL.
        if(path==='/responses'&&req.method==='GET'&&req.headers.get('upgrade')?.toLowerCase()==='websocket')
          return new Response(null,{status:426});
        requireSafe(req.method==='POST'&&
          ['/responses','/responses/compact'].includes(path)&&!req.headers.has('content-encoding')&&
          /^application\/json(?:;\s*charset=utf-8)?$/i.test(req.headers.get('content-type')||''));
        const h=new Headers({'content-type':'application/json',accept:'text/event-stream, application/json'});
        for(const name of allowed)if(req.headers.has(name))h.set(name,req.headers.get(name));
        const account=h.get('chatgpt-account-id');
        requireSafe(/^Bearer \S+$/.test(h.get('authorization')||'')&&
          (owner.route==='chatgpt'?identifier(account)&&account===owner.accountId:owner.route==='api'&&!account));
        const session=owner.session.signal;
        const authorized=()=>!session.aborted&&owner.authorized(h.get('authorization'),account);
        requireSafe(authorized());
        const payload=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(await req.arrayBuffer()));
        // Match the native custom-provider transport. Internal attribution
        // is optional and must never carry unchecked metadata upstream.
        if(Array.isArray(payload?.input))payload.input=payload.input.filter(item=>{
          if(item&&typeof item==='object')delete item.internal_chat_message_metadata_passthrough;
          if(item?.type==='message'&&Array.isArray(item.content)){
            for(const part of item.content)if(part?.type==='output_text'){
              delete part.annotations;
              delete part.logprobs;
            }
          }
          if(item?.type==='agent_message'&&Array.isArray(item.content)){
            // Only the readable representation may leave the workstation.
            item.content=item.content.filter(part=>part?.type!=='encrypted_content');
            requireSafe(item.content.length>0);
          }
          // Encrypted reasoning cannot be inspected. Omit the optional
          // replay item entirely, never the associated messages or calls.
          return !(item?.type==='reasoning'&&typeof item.encrypted_content==='string');
        });
        modelShape(payload);
        const ids=['thread-id','session-id','session_id','conversation_id'].map(name=>h.get(name));
        ids.push(payload.prompt_cache_key);
        const metadata=JSON.parse(req.headers.get('x-codex-turn-metadata')||'{}');
        ids.push(metadata.thread_id);
        if(metadata.turn_id)requireSafe(identifier(metadata.turn_id));
        const thread=ids.find(Boolean);
        requireSafe(identifier(thread)&&ids.every(id=>id==null||id===thread));
        const record=await owner.check(thread,payload,'outbound',{turn:metadata.turn_id||undefined});
        const upstream=targets[owner.route];
        requireSafe(upstream&&authorized()&&owner.current(record)&&!req.signal.aborted);
        const res=await forward(upstream+path,{method:'POST',headers:h,body:record.bytes,redirect:'error',signal:AbortSignal.any([req.signal,session])});
        if(!authorized()){
          await res.body?.cancel();
          return denied();
        }
        if(!res.ok){
          // The built-in transport retries 5xx responses. Once a request
          // reached the upstream, only an explicit user retry may resend it.
          await res.body?.cancel();
          const status=res.status>=500||[408,429].includes(res.status)?400:res.status;
          return Response.json({error:{message:'Model request failed.'}},{status});
        }
        const headers=new Headers();
        for(const [name,value] of res.headers)if(['content-type','x-request-id','x-codex-turn-state','openai-model'].includes(name)||name.startsWith('x-codex-primary-')||name.startsWith('x-codex-secondary-'))headers.set(name,value);
        const stream=res.body?.pipeThrough(new TransformStream({
          transform(chunk,controller){
            requireSafe(!session.aborted);
            controller.enqueue(chunk);
          }
        }),{signal:session});
        return new Response(stream,{status:res.status,headers});
      }catch{return denied()}
    }});
  const base='http://127.0.0.1:'+server.port+prefix;
  // Resume pins the provider ID saved in the rollout. Route both IDs
  // locally and keep the old alias only for previously protected threads.
  const provider='openai',legacy='cage_redacted';
  const flags=['model_provider="'+provider+'"','openai_base_url="'+base+'"','features.enable_request_compression=false',
    'model_providers.'+legacy+'={name="Cage",base_url="'+base+'",wire_api="responses",requires_openai_auth=true,supports_websockets=false,request_max_retries=0,stream_max_retries=0}']
    .flatMap(v=>['-c',v]);
  return {base,provider,legacy,flags,close:()=>server.stop(true)};
}
