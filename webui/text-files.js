import {readFileSync,lstatSync,realpathSync,writeFileSync,renameSync,unlinkSync,chmodSync} from 'node:fs';
import {createHash,randomUUID} from 'node:crypto';
import {dirname,join,resolve,relative,isAbsolute} from 'node:path';

const hash=data=>createHash('sha256').update(data).digest('hex');
const limit=180000;
export function textFile({action,path,content,version},roots){
  if(!path||!isAbsolute(path)||path!==resolve(path))throw Error('请选择文件。');
  const parent=realpathSync(dirname(path));
  if(!roots.some(root=>{
    try{
      const child=relative(realpathSync(root),parent);
      return !child||(!child.startsWith('../')&&child!=='..'&&!isAbsolute(child));
    }catch{return false}
  }))throw Error('文件不在允许的目录内。');
  if(action!=='read'&&(typeof content!=='string'||content.includes('\0')||Buffer.byteLength(content)>limit))
    throw Error('仅支持不超过 180 KB 的文本。');
  if(action==='create'){
    writeFileSync(path,content,{flag:'wx',mode:0o600});
    return {version:hash(content)};
  }
  const meta=lstatSync(path);
  if(!meta.isFile()||meta.size>limit)throw Error('只支持小于 180 KB 的普通文本文件。');
  const raw=readFileSync(path);
  if(raw.includes(0)||!raw.equals(Buffer.from(raw.toString())))throw Error('仅支持 UTF-8 文本。');
  const current=hash(raw);
  if(action==='read')return {content:raw.toString(),version:current};
  if(action!=='save'||version!==current)throw Error('文件已被修改，请重新读取。');
  if(meta.nlink!==1)throw Error('请在终端中编辑硬链接文件。');
  const tmp=join(parent,'.cage-'+randomUUID());
  writeFileSync(tmp,content,{flag:'wx',mode:0o600});
  try{
    chmodSync(tmp,meta.mode&0o777);
    if(hash(readFileSync(path))!==current)throw Error('文件已被修改，请重新读取。');
    renameSync(tmp,path);
  }catch(error){unlinkSync(tmp);throw error}
  return {version:hash(content)};
}
