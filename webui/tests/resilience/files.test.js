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
