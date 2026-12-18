import {test,expect} from 'bun:test';
import {setButtonAction,controlModel,installControls,buttonHtml,model,bindControl,resource,valueState} from '../public/standard-controls.js';

test('missing, zero, false and failed reads are distinct',async()=>{
  expect([null,undefined,'',[],0,false].map(valueState)).toEqual(['empty','empty','empty','empty','ready','ready']);
  const data=resource(1),phases=[];
  data.state.subscribe(s=>phases.push(s.phase));
  const fail=async()=>{throw Error('offline')};
  await data.load('a',fail);
  await data.load('a',async()=>0);
  await data.load('a',fail);
  expect(data.state.value.value).toBe(0);
  await data.load('b',async()=>null);
  await data.load('a',fail);
  expect(phases).toEqual(['idle','loading','error','loading','ready','refreshing','stale','loading','empty','loading','error']);
});

test('late responses cannot overwrite push updates or selection changes',async()=>{
  const data=resource();
  const pending=data.load('a',async()=>1);
  data.publish('a',2);
  await pending;
  expect(data.state.value.value).toBe(2);
  const late=data.load('a',async()=>3);
  data.reset(true);
  await late;
  expect(data.state.value.phase).toBe('idle');
});

test('controls share changes in both directions and detach cleanly',()=>{
  const source=model('0'),a=new EventTarget(),b=new EventTarget();
  const off=bindControl(a,source);
  bindControl(b,source);
  expect(a.value).toBe('0');
  a.value='写';
  a.dispatchEvent(new Event('input'));
  expect(b.value).toBe('写');
  off();
  source.value='';
  expect(a.value).toBe('写');
  expect(b.value).toBe('');
});

test('IME composition survives background changes and commits on completion',()=>{
  const source=model(''),el=new EventTarget();
  bindControl(el,source);
  el.dispatchEvent(new Event('compositionstart'));
  el.value='拼';
  source.value='remote';
  expect(el.value).toBe('拼');
  el.dispatchEvent(new Event('compositionend'));
  expect(source.value).toBe('拼');
});

test('static controls retain native types and share the standard binding path',async()=>{
  const {JSDOM}=await import('jsdom');
  const {window}=new JSDOM(await Bun.file(import.meta.dir+'/../public/index.html').text());
  try{
    const doc=window.document;
    const inputs=doc.querySelectorAll('input,select,textarea');
    const nativeTypes=Array.from(doc.querySelectorAll('form button'),el=>el.type);
    installControls(doc);
    expect(Array.from(doc.querySelectorAll('form button'),el=>el.type)).toEqual(nativeTypes);
    for(const el of inputs){
      if(['password','file'].includes(el.type))continue;
      const source=controlModel(el);
      const value=el.type==='checkbox'?!el.checked:el.tagName==='SELECT'?el.options[el.options.length-1]?.value:'0';
      if(value===undefined)continue;
      source.value=value;
      expect(el.type==='checkbox'?el.checked:el.value).toBe(value);
    }
    const row=doc.createElement('div');
    let clicks=0;
    setButtonAction(row,()=>clicks++);
    expect(row.tabIndex).toBe(0);
    for(const key of ['Enter',' ','Escape'])row.dispatchEvent(new window.KeyboardEvent('keydown',{key}));
    expect(clicks).toBe(2);
    setButtonAction(row,null);
    row.click();
    expect(clicks).toBe(2);
    expect(row.hasAttribute('role')).toBe(false);
    const form=doc.createElement('form');
    form.innerHTML=buttonHtml({'aria-label':'"><i>','aria-expanded':false},'OK')+buttonHtml({type:'submit',autofocus:true});
    expect(form.children.length).toBe(2);
    expect(form.firstChild.type).toBe('button');
    expect(form.firstChild.getAttribute('aria-label')).toBe('"><i>');
    expect(form.firstChild.getAttribute('aria-expanded')).toBe('false');
    expect(form.lastChild.type).toBe('submit');
    expect(form.lastChild.autofocus).toBe(true);
  }finally{window.close()}
});

test('WebUI modules use the standard entry points for native controls',async()=>{
  const bypass=[];
  for(const dir of [import.meta.dir+'/../public',import.meta.dir+'/../plugins'])
  for(const path of new Bun.Glob('**/*.js').scanSync(dir)){
    if(path==='standard-controls.js'||path.endsWith('.bundle.js'))continue;
    const code=await Bun.file(dir+'/'+path).text();
    if(/\.setAttribute\(\s*['"]role['"],\s*['"]button['"]|<(?:button|input|select|textarea)\b|\.createElement\(\s*['"`](?:button|input|select|textarea)['"`]/i.test(code))bypass.push(path);
  }
  expect(bypass).toEqual([]);
});
