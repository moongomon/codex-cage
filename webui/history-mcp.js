import {request as internalRequest} from 'node:http';
import {createHmac,timingSafeEqual} from 'node:crypto';
import {Server} from '@modelcontextprotocol/sdk/server/index.js';
import {WebStandardStreamableHTTPServerTransport} from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {CallToolRequestSchema,ListToolsRequestSchema} from '@modelcontextprotocol/sdk/types.js';
import {historyTools,HistoryArgumentError} from './history-tools.js';

const identity={name:'cage-history',version:'1.0.0'};
const content=text=>[{type:'text',text}];
const signature=(key,thread,time,body)=>createHmac('sha256',key)
  .update(JSON.stringify(['cage-history-v1',thread,time,body])).digest('hex');

// Only the internal Compose network reaches this listener. Bind every POST to
// the app-server's native thread and the sending worker, never to tool arguments.
export function serveHistory(conversations,hostname,port=8900){
  return Bun.serve({hostname,port,idleTimeout:75,maxRequestBodySize:16384,async fetch(request){
    if(request.method==='POST'&&new URL(request.url).pathname==='/computer')return computerRequest(request,conversations);
    if(request.method!=='POST'||new URL(request.url).pathname!=='/mcp')return new Response(null,{status:405});
    const thread=request.headers.get('x-cage-thread');
    const time=request.headers.get('x-cage-time');
    const mac=request.headers.get('x-cage-signature');
    const deny=()=>new Response(null,{status:403});
    if(!thread||thread.length>128||!/^\d{13}$/.test(time)||Math.abs(Date.now()-Number(time))>30000
        ||!/^[0-9a-f]{64}$/.test(mac))return deny();
    const body=await request.text();
    const profile=[...conversations.profiles.values()].find(p=>p.shared&&timingSafeEqual(
      Buffer.from(signature(p.secret,thread,time,body)),Buffer.from(mac)));
    if(!profile)return deny();
    const server=new Server(identity,{capabilities:{tools:{}}});
    server.setRequestHandler(ListToolsRequestSchema,async()=>({tools:historyTools.map(tool=>({
      ...tool,annotations:{readOnlyHint:true,openWorldHint:false}
    }))}));
    server.setRequestHandler(CallToolRequestSchema,async({params})=>{
      try{
        const result=conversations.historyQuery(profile,thread,params.name,params.arguments??{});
        return {content:content(JSON.stringify(result))};
      }catch(error){
        const message=error instanceof HistoryArgumentError?error.message:'无法读取历史，请检查当前会话的共享状态。';
        return {isError:true,content:content(message)};
      }
    });
    const transport=new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator:undefined,enableJsonResponse:true
    });
    try{
      await server.connect(transport);
      return await transport.handleRequest(request,{parsedBody:JSON.parse(body)});
    }catch{
      return new Response(null,{status:400});
    }finally{await server.close();}
  }});
}

export function historyClient(key,thread,url='http://account-hub:8900/mcp'){
  const client=new Client({name:'cage-worker',version:'1.0.0'});
  const transport=new StreamableHTTPClientTransport(new URL(url),{
    fetch:async(input,init)=>{
      if(init?.method!=='POST')return new Response(null,{status:405});
      const headers=new Headers(init.headers);
      const time=String(Date.now());
      headers.set('x-cage-thread',thread);
      headers.set('x-cage-time',time);
      headers.set('x-cage-signature',signature(key,thread,time,init.body));
      return fetch(input,{...init,headers,redirect:'error',
        signal:AbortSignal.any([AbortSignal.timeout(8000),init.signal].filter(Boolean))});
    }
  });
  return {client,transport};
}

export async function historyCall(key,params,url){
  const {client,transport}=historyClient(key,params.threadId,url);
  try{
    await client.connect(transport);
    const result=await client.callTool({name:params.tool,arguments:params.arguments});
    return {success:!result.isError,contentItems:[{type:'inputText',text:result.content[0].text}]};
  }catch{
    return {success:false,contentItems:[{type:'inputText',text:'历史服务暂不可用，请向用户确认缺失的内容。'}]};
  }finally{await client.close();}
}

// A distinct domain prevents history requests from authorizing device calls.
// This endpoint is internal only. The profile comes from the verified caller.
const computerMac=(key,time,body)=>createHmac('sha256',key)
  .update(JSON.stringify(['cage-computer-v1',time,body])).digest('hex');
async function computerRequest(request,conversations){
  const time=request.headers.get('x-cage-time'),mac=request.headers.get('x-cage-signature');
  const deny=()=>new Response(null,{status:403});
  if(!conversations.computer||!/^\d{13}$/.test(time)||Math.abs(Date.now()-Number(time))>30000||
    !/^[0-9a-f]{64}$/.test(mac))return deny();
  try{
    const body=await request.text();
    const profile=[...conversations.profiles.values()].find(p=>timingSafeEqual(
      Buffer.from(computerMac(p.secret,time,body)),Buffer.from(mac)));
    if(!profile)return deny();
    return Response.json(await conversations.computer.worker(profile.id,JSON.parse(body)));
  }catch{return deny()}
}
export async function computerCall(key,p,url='http://account-hub:8900/computer'){
  const time=String(Date.now()),body=JSON.stringify(p);
  // Keep clipboard-free tool inputs and images off outbound HTTP proxies.
  // Never follow a redirect from the internal service.
  return new Promise((resolve,reject)=>{
    const fail=()=>reject(Error('Computer unavailable'));
    const req=internalRequest(url,{method:'POST',signal:AbortSignal.timeout(65000),
      headers:{'x-cage-time':time,'x-cage-signature':computerMac(key,time,body)}},res=>{
      if(res.statusCode!==200){res.resume();fail();return}
      let json='';
      res.setEncoding('utf8');
      res.on('data',chunk=>{
        json+=chunk;
        if(json.length>1500000){res.destroy();fail()}
      });
      res.on('error',fail);
      res.on('end',()=>{try{resolve(JSON.parse(json))}catch{fail()}});
    });
    req.on('error',fail);
    req.end(body);
  });
}
