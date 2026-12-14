import {fc,check,generated,rules,fault,matrix} from './support.js';
import {skillHeader,mcpAction} from '../../extensions.js';
const header=(name,description='fixture',eol='\n')=>['---','name: '+name,'description: '+description,'---','text'].join(eol);
generated('valid skill names round trip YAML',fc.array(fc.integer({min:1,max:999}),{minLength:1,maxLength:10}),parts=>{
  const name='fixture-'+parts.join('-');
  check.equal(skillHeader(header(name)),name);
});
rules('skill name length, line ending and required description',()=>{
  for(const [n,eol,desc] of matrix([1,64,65],['\n','\r\n'],['demo',''])){
    const parse=()=>skillHeader(header('x'.repeat(n),desc,eol));
    if(n>64||!desc)check.throws(parse);else check.equal(parse(),'x'.repeat(n));
  }
});
fault('reload failure after config commit is reconciled by re-reading before retry',async()=>{
  const current={};
  let writes=0;
  const call=async method=>{
    if(method==='config/read')return {config:{mcp_servers:current}};
    if(method==='config/value/write'){writes++;current.demo={url:'https://example.org/mcp'};return {}}
    throw Error('reload interrupted');
  };
  const add=()=>mcpAction({action:'add',name:'demo',url:'https://example.org/mcp'},call);
  await check.rejects(add(),/reload interrupted/);
  check.equal((await mcpAction({action:'list'},call))[0].name,'demo');
  await check.rejects(add(),/重复/);
  check.equal(writes,1);
});

import {contextConfig,contextConfigFromCache} from '../../model-limits.js';
import {writeFileSync} from 'node:fs';
import {temporary} from './support.js';
generated('catalog order does not affect maximum model window',fc.array(fc.integer({min:1,max:2000000}),{minLength:1}),values=>{
  const rows=values.map((n,i)=>i%2?{maxContextWindow:n}:{max_context_window:n});
  for(const entries of [rows,[...rows].reverse()])check.equal(contextConfig(entries).model_context_window,Math.max(...values));
});
rules('ignore invalid catalog entries in either naming convention',()=>{
  for(const [field,value] of matrix(['maxContextWindow','max_context_window'],[null,0,-1,1.5,NaN,'100',Infinity]))
    check.deepEqual(contextConfig([{[field]:value}]),{});
});
fault('interrupted cache replacement recovers on next read',()=>temporary(async root=>{
  const path=root+'/models.json';
  writeFileSync(path,'{"models":[');
  check.deepEqual(await contextConfigFromCache(path),{});
  writeFileSync(path,JSON.stringify({models:[{maxContextWindow:32000}]}));
  check.deepEqual(await contextConfigFromCache(path),{model_context_window:32000});
}));
