import {test} from 'bun:test';
import {traverse} from '../state-graph.js';
import {JSDOM} from 'jsdom';
import {check,fc,generated,matrix,rules,fault} from './support.js';
import {watchTabTitle} from '../../public/tab-title.js';

function fixture(host){
  const {document}=new JSDOM('<header><span>Chat</span><span>/private/path</span></header>').window;
  const thread=document.querySelector('span'),pane=document.createElement('span');
  watchTabTitle(thread,()=>pane.isConnected?pane:null,host);
  return {document,thread,pane};
}

rules('pane takes priority, empty headings clear the name and remote tabs keep the host',async()=>{
  for(const [host,brand] of [[undefined,'Codex Cage'],['Server','Server Codex Cage']]){
    const {document,thread,pane}=fixture(host);
    check.equal(document.title,'Chat — '+brand);
    for(const [chat,room] of matrix(['','Topic'],[null,'','Room'])){
      thread.textContent=chat;
      if(room===null)pane.remove();
      else{pane.textContent=room;thread.before(pane)}
      await Promise.resolve();
      const prefix=room===null?(chat?'Topic — ':''):(room?'Room — ':'');
      check.equal(document.title,prefix+brand);
    }
    document.defaultView.close();
  }
});

const label=fc.array(fc.constantFrom('字','0','🔎','·','<b>','&','Settings'),{minLength:1,maxLength:200})
  .map(parts=>parts.join(''));
generated('renaming preserves raw names across repeated updates and never changes another tab',
  fc.array(label,{minLength:1,maxLength:10}),async names=>{
    const {document,thread}=fixture(),other=fixture('Server');
    try{
      for(const name of names){
        thread.textContent=name;
        await Promise.resolve();
        check.equal(document.title,name+' — Codex Cage');
        check.equal(other.document.title,'Chat — Server Codex Cage');
        check.equal(document.head.children.length,1);
      }
    }finally{document.defaultView.close();other.document.defaultView.close()}
  });

fault('a late pane update cannot revive a removed name after access is lost',async()=>{
  const {document,thread,pane}=fixture();
  const delayed=Promise.withResolvers();
  const late=delayed.promise.then(()=>{pane.textContent='Old room'});
  pane.textContent='Room';
  thread.before(pane);
  await Promise.resolve();
  check.equal(document.title,'Room — Codex Cage');
  thread.textContent='Old chat';
  pane.remove();
  thread.textContent='';
  delayed.resolve();
  await late;
  check.equal(document.title,'Codex Cage');
  thread.textContent='New chat';
  await Promise.resolve();
  check.equal(document.title,'New chat — Codex Cage');
  document.defaultView.close();
});

test('graph: closing a room reveals only the latest available chat',async()=>{
  const actions=['restore','clear','open','close'];
  const transitions={
    chat: ['chat','empty','roomChat','chat'],
    empty: ['chat','empty','roomEmpty','empty'],
    roomChat: ['roomChat','roomEmpty','roomChat','chat'],
    roomEmpty: ['roomChat','roomEmpty','roomEmpty','empty']
  };
  const titles={chat:'Chat — Codex Cage',empty:'Codex Cage',roomChat:'Room — Codex Cage',roomEmpty:'Room — Codex Cage'};
  await traverse('chat',Object.keys(transitions),actions,async(trace,step)=>{
    const {document,thread,pane}=fixture();
    pane.textContent='Room';
    let from='chat';
    try{
      for(const action of trace){
        const to=transitions[from][actions.indexOf(action)];
        if(action==='restore')thread.textContent='Chat';
        if(action==='clear')thread.textContent='';
        if(action==='open')thread.before(pane);
        if(action==='close')pane.remove();
        await Promise.resolve();
        check.equal(document.title,titles[to]);
        step({from,action,to});
        from=to;
      }
    }finally{document.defaultView.close()}
  },{pairs:true});
});
