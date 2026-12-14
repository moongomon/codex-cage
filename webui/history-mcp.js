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
  return Bun.serve({hostname,port,maxRequestBodySize:16384,async fetch(request){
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
