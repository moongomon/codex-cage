import {expect,test} from 'bun:test';
import {readdirSync,readFileSync} from 'node:fs';
import {plain} from '../public/ui-values.js';

test('UI copy uses no middle dot separators in source',()=>{
  const dir=new URL('../public/',import.meta.url);
  const files=readdirSync(dir).filter(name=>/\.(html|css|js)$/.test(name)&&!name.endsWith('.bundle.js'));
  expect(files).toContain('account-switcher.js');
  expect(files.filter(name=>/·|&middot;|&#183;|&#xb7;|\\u00b7/i.test(readFileSync(new URL(name,dir),'utf8')))).toEqual([]);
});

test('plain text output keeps opaque values and zero and omits missing fields',()=>{
  for(const value of [0,'A·B','<b>123</b>','保存','12/15 14:00',null,undefined]){
    expect(plain`次数 ${0} 最近 ${value}`).toBe('次数 0 最近 '+(value??''));
  }
});

import {JSDOM} from 'jsdom';
import {ui,uiList} from '../public/ui-values.js';

test('render with the active document, preserving data as separate literal nodes',()=>{
  const previous=globalThis.document;
  const dom=new JSDOM();
  globalThis.document=dom.window.document;
  try{
    const date=new Date('2026-12-15T14:00:00Z');
    const value='<b>A·B</b>';
    const fragment=ui`重试 ${0} 最近 ${date} ${uiList([null,value])}`;
    expect(fragment.querySelector('data').value).toBe('0');
    expect(fragment.querySelector('time').dateTime).toBe(date.toISOString());
    expect(fragment.querySelector('bdi').textContent).toBe(value);
    expect(fragment.querySelector('b')).toBeNull();
    expect(fragment.querySelectorAll('[data-i18n-ignore]').length).toBe(3);
  }finally{
    globalThis.document=previous;
    dom.window.close();
  }
});

import {createDomI18n,createI18n} from '../public/i18n.js';

test('changing locale translates labels but never user values, even inside translated controls',()=>{
  const previous=globalThis.document;
  const dom=new JSDOM('<button data-i18n-ui></button>');
  globalThis.document=dom.window.document;
  const button=document.querySelector('button');
  const i18n=createI18n({storage:{getItem:()=>null,setItem(){}},languages:['en']});
  const long='目录·'.repeat(1000);
  button.append(ui`Worked for ${'New chat'}`,uiList([0,undefined,long]));
  const observer=createDomI18n(i18n,{root:document});
  try{
    for(const locale of ['zh-CN','en','zh-CN']){
      i18n.setPreference(locale);
      expect(button.firstChild.textContent.trim()).toBe(locale==='en'?'Worked for':'处理耗时');
      expect([...button.querySelectorAll('.ui-value')].map(el=>el.textContent)).toEqual(['New chat','0',long]);
    }
  }finally{
    observer.disconnect();
    dom.window.close();
    globalThis.document=previous;
  }
});
