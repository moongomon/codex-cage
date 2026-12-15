import {preferenceKey} from './account-routing.js';
import {field,button,row,labeled,node} from './panel-kit.js';

export function branchPrefix(value){
  if(typeof value!=='string'||value.length>64||value&&!/^[\p{L}\p{N}_][\p{L}\p{N}_-]*([/][\p{L}\p{N}_][\p{L}\p{N}_-]*)*[/]?$/u.test(value))
    throw Error('请使用不超过 64 字的分支前缀，可用字母、数字、下划线、连字符和单个斜杠');
  return value;
}
const key=(cwd,tree)=>preferenceKey('branch-prefix:'+JSON.stringify([cwd,tree]));
export function prefixFor(cwd,tree=false,storage){
  try{return branchPrefix((storage??localStorage).getItem(key(cwd,tree))||'')}catch{return ''}
}
export function prefixControl(cwd,tree){
  const input=field(tree?'工作树新分支前缀':'新分支前缀',prefixFor(cwd,tree));
  const status=node('small','只影响本浏览器中当前工作站和仓库的新分支提示。留空保存可恢复默认。');
  status.setAttribute('role','status');
  return row(labeled(input),button('保存前缀',()=>{
    const value=branchPrefix(input.value.trim());
    if(value)localStorage.setItem(key(cwd,tree),value);
    else localStorage.removeItem(key(cwd,tree));
    input.value=value;
    status.textContent=value?'已保存前缀':'已恢复默认';
  },e=>{status.textContent=e.message}),status);
}
