import {fc,check,generated,rules,fault,matrix,storage} from './support.js';
import {draftStore,threadDraftKey} from '../../public/drafts.js';
generated('draft operations survive reopening',fc.array(fc.tuple(fc.constantFrom('a','b'),fc.string()),{minLength:1}),ops=>{
  const db=storage(),expected={a:'',b:''};
  for(const [key,text] of ops){
    draftStore(db,check.fail).write(key,{text});
    expected[key]=text;
    for(const k of ['a','b'])check.equal(draftStore(db,check.fail).read(k).text,expected[k]);
  }
});
rules('logical thread keys survive handoff',()=>{
  for(const [id,cageRoot] of matrix(['one','two'],[undefined,'old']))
    check.equal(threadDraftKey({id,cageRoot}),'draft:thread:'+(cageRoot||id));
});
fault('quota failure and malformed storage preserve previous draft and warn once',()=>{
  const db=storage(),put=db.setItem;
  let warnings=0;
  const store=draftStore(db,()=>warnings++);
  store.write('a',{text:'first'});
  db.setItem=()=>{throw Error('quota')};
  store.write('a',{text:'lost'});
  put('b','{');
  check.equal(store.read('b').text,'');
  check.equal(store.read('a').text,'first');
  check.equal(warnings,1);
  db.setItem=put;
  store.write('a',{text:'recovered'});
  check.equal(store.read('a').text,'recovered');
});
