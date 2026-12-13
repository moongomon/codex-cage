import {test,expect} from 'bun:test';
import {effectiveDate,readProfiles,publicProfiles,profileRoute} from '../account-hub.js';
import {accountPath,preferenceKey,sessionDraft} from '../public/account-routing.js';
import {usageText} from '../public/account-switcher.js';
const profiles=readProfiles(JSON.stringify(['personal','work'].map((id,i)=>({
  id, name:id, host:'worker-'+id, secret:String(i).repeat(64)
}))));
test('gateway lists labels but no upstream addresses or keys',()=>{
  expect(publicProfiles(profiles)).toEqual([
    {id:'personal',name:'personal',shared:false},{id:'work',name:'work',shared:false}
  ]);
  expect(()=>readProfiles(JSON.stringify([...profiles.values(),profiles.get('personal')]))).toThrow();
});
test('scope HTTP, SSE and terminal destinations to registered profiles',()=>{
  const route=(path,ws=false)=>profileRoute(profiles,new URL(path,'http://test'),ws);
  expect(route('/_profiles/work/api/events').profile.host).toBe('worker-work');
  expect(route('/_profiles/personal/api/files/download?path=a').path).toBe('/api/files/download?path=a');
  expect(route('/_profiles/work/terminal?cwd=%2Fwork',true).path).toBe('/terminal?cwd=%2Fwork');
  expect(route('/_profiles/personal/ws',true).profile.id).toBe('personal');
  for(const path of ['/api/config','/_profiles/other/api/config','/_profiles/work/api/auth/login',
    '/_profiles/work/http://example.com','/_profiles/work/terminal','/_profiles/work/api/%2f','/_profiles/work/api/../../api/config']){
    expect(route(path)).toBeUndefined();
  }
  expect(route('/_profiles/work/api/rpc',true)).toBeUndefined();
});
test('individual threads, permissions and files, shared model and reasoning preferences',()=>{
  for(const key of ['codex-webui-active-thread','codex-webui-project','cage-pins','codex-webui-permission-mode']){
    expect(preferenceKey(key,'personal')).not.toBe(preferenceKey(key,'work'));
    expect(preferenceKey(key)).toBe(key);
  }
  for(const key of ['codex-webui-model','codex-webui-effort:test']){
    expect(preferenceKey(key,'personal')).toBe(preferenceKey(key,'work'));
  }
  expect(accountPath('/api/images/local','personal')).toBe('/_profiles/personal/api/images/local');
  expect(accountPath('/api/config')).toBe('/api/config');
});
test('an approved handoff is a one-use draft bound to one account',()=>{
  const map=new Map();
  const storage={getItem:key=>map.get(key),removeItem:key=>map.delete(key)};
  const draft={to:'work',expires:Date.now()+5000,text:'review this'};
  map.set('cage:handoff:work',JSON.stringify(draft));
  expect(sessionDraft(storage,'personal')).toBeNull();
  expect(sessionDraft(storage,'work')).toEqual(draft);
  expect(sessionDraft(storage,'work')).toBeNull();
  map.set('cage:handoff:personal',JSON.stringify(draft));
  expect(sessionDraft(storage,'personal')).toBeNull();
  map.set('cage:handoff:work',JSON.stringify({...draft,expires:1}));
  expect(sessionDraft(storage,'work')).toBeNull();
});
test('display only quota reported by the account',()=>{
  expect(usageText(undefined)).toBe('');
  expect(usageText({rateLimits:{primary:{windowDurationMins:300,usedPercent:27}}})).toContain('73%');
});

test('policy reminders use published dates, never guess when a page is missing',()=>{
  expect(effectiveDate('<p>Effective: <b>January 1, 2026</b></p>')).toBe('January 1, 2026');
  expect(effectiveDate('<script>Effective: June 1, 2025</script>')).toBeNull();
});
