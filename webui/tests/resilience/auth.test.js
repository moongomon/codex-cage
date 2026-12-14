import {fc,check,generated,rules,fault,matrix,temporary} from './support.js';
import {passwordStorePath,loadStoredPassword} from '../../password-store.ts';
import {writeFileSync,unlinkSync} from 'node:fs';
generated('custom store location takes precedence over profile home',fc.integer({min:1,max:99999}),n=>{
  const path='/fixture/store-'+n;
  check.equal(passwordStorePath({CODEX_WEBUI_AUTH_STORE:path,CODEX_HOME:'/unused'}),path);
});
rules('profile and explicit store path combinations',()=>{
  for(const [home,override] of matrix(['/fixture/a','/fixture/b'],['','/fixture/settings.json']))
    check.equal(passwordStorePath({CODEX_HOME:home,CODEX_WEBUI_AUTH_STORE:override}),override||home+'/codex-webui-auth.json');
});
fault('missing and incomplete local settings are distinguishable',()=>temporary(dir=>{
  const path=dir+'/settings.json';
  check.equal(loadStoredPassword(path),null);
  writeFileSync(path,'{');
  check.throws(()=>loadStoredPassword(path),SyntaxError);
  unlinkSync(path);check.equal(loadStoredPassword(path),null);
}));
