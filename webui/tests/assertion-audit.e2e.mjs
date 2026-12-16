// Exercise only isolated browser fixtures. A crash, timeout or unrelated
// assertion must never be accepted as evidence of detection.
import {spawnSync} from 'node:child_process';
import assert from 'node:assert/strict';

const cases={
  extensions:[
    ['host/skill','content','','save'],
    ['skills/config/write','enabled',true],
    ['host/mcp','name','wrong','add'],
    ['plugin/install','pluginName','wrong'],
    ['plugin/install','id','wrong'],
    ['plugin/uninstall','pluginId','wrong']
  ],
  'git-panel':[
    ['host/project','cwd','/wrong','commit'],
    ['host/project','message','wrong','commit'],
    ['review/start','threadId','wrong']
  ],
  schedules:[
    ['host/schedules','text','wrong','add'],
    ['host/schedules','weekday',2,'add'],
    ['host/schedules','id','wrong','run']
  ],
  usability:[['host/edit','threadId','wrong'],['host/edit','text','wrong']],
  'model-options':[['turn/start','threadId','wrong'],['turn/start','serviceTier','wrong']],
  'native-records':[
    ['host/nativeQueue','queuedSubmissionId','wrong','start',2],
    ['thread/metadata/update','threadId','wrong']
  ],
  'session-tools':[['thread/fork','threadId','wrong']],
  'command-tools':[['thread/name/set','threadId','wrong']]
};

function run(suite,fault){
  const env={...process.env,CAGE_TEST_RPC_FAULT:fault?JSON.stringify(fault):'',NO_COLOR:'1'};
  const child=spawnSync(process.execPath,[suite+'.e2e.mjs'],{
    cwd:import.meta.dir,env,encoding:'utf8',timeout:120000
  });
  if(child.error)throw child.error;
  const log=child.stdout+'\n'+child.stderr;
  assert.equal(child.signal,null,log);
  if(!fault){
    assert.equal(child.status,0,log);
    assert(!log.includes('INJECTED '),log);
    console.log('PASS normal browser flow',suite);
    return;
  }
  const {method,field,action,attempt}=fault;
  const label=[method,method==='host/nativeQueue'?null:action,'attempt',attempt,field].filter(Boolean).join(' ');
  assert.equal(child.status,1,log);
  assert(log.includes('INJECTED '+method+' '+field),log);
  assert(log.split(/\r?\n/).includes('AssertionError: '+label),log);
  console.log('PASS detected wrong request',suite,label);
}
for(const [suite,rows] of Object.entries(cases)){
  run(suite);
  for(const [method,field,value,action,attempt=1] of rows)
    run(suite,{method,field,value,action,attempt});
}
