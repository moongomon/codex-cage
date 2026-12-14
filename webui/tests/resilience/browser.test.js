import {fc,check,generated,rules,fault,matrix} from './support.js';
import {normalizeBrowserUrl} from '../../public/browser-panel.js';
generated('normalized URLs are stable across tab restore',fc.tuple(fc.integer({min:1024,max:65535}),fc.string()),([port,s])=>{
  const {url}=normalizeBrowserUrl('localhost:'+port+'/demo?q='+encodeURIComponent(s));
  check.ok(url);
  check.equal(normalizeBrowserUrl(url).url,url);
});
rules('default scheme with local and external hosts',()=>{
  for(const [host,port] of matrix(['localhost','127.0.0.1','[::1]','example.org'],['',':4100'])){
    const result=normalizeBrowserUrl(host+port+'/page');
    check.equal(result.url,(host==='example.org'?'https':'http')+'://'+host+port+'/page');
  }
});
fault('broken restored tab does not poison next navigation',()=>{
  for(const input of ['','https://','localhost:99999','http://[::']){
    check.ok(normalizeBrowserUrl(input).error);
    check.equal(normalizeBrowserUrl('localhost:4100').url,'http://localhost:4100/');
  }
});
