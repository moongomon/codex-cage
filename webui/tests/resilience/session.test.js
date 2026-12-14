import {fc,check,generated,rules,fault,matrix} from './support.js';
import {serialize,matchShortcut,messages} from '../../public/session-tools.js';
const turn=text=>({id:'t',items:[{type:'userMessage',content:[{type:'text',text}]}]});
generated('conversation exports keep Unicode and ordering',fc.array(fc.string({minLength:1,unit:'grapheme'})),texts=>{
  const data=JSON.parse(serialize({id:'thread',turns:texts.map(turn)},'json'));
  check.deepEqual(data.messages.map(m=>m.text),texts);
});
rules('keyboard modifiers, repeat and IME composition',()=>{
  const flags=[false,true];
  for(const [metaKey,ctrlKey,shiftKey,altKey,isComposing,repeat] of matrix(...Array(6).fill(flags))){
    const action=matchShortcut({code:'KeyF',metaKey,ctrlKey,shiftKey,altKey,isComposing,repeat},{find:'F'});
    check.equal(action,(metaKey||ctrlKey)&&shiftKey&&!altKey&&!isComposing&&!repeat?'find':undefined);
  }
});
fault('incomplete turn payload between two valid messages',()=>{
  const turns=[turn('first'),{items:[{type:'userMessage'}]},turn('last')];
  check.deepEqual(messages({turns}).map(m=>m.text),['first','last']);
});

import {agentMessageText,renderAssistantMarkdown} from '../../public/rendering.js';
generated('streamed message fragments preserve graphemes and order',fc.array(fc.constantFrom('文本','🙂','a','é','\n',' '),{minLength:1}),parts=>{
  const content=parts.map((text,i)=>i%2?{text}:{value:text});
  check.equal(agentMessageText({content}),parts.join(''));
});
rules('legacy and current assistant message shapes agree',()=>{
  for(const text of ['sample','中文','🙃']){
    for(const content of [text,[text],[{text}],[{value:text}],[{content:text}]])
      check.equal(agentMessageText({content}),text);
  }
});
fault('missing stream fragments and a truncated code block leave subsequent rendering intact',()=>{
  check.equal(agentMessageText({content:['a',null,{},'b']}),'ab');
  check.match(renderAssistantMarkdown('```js\npartial'),/partial/);
  check.match(renderAssistantMarkdown('## ready'),/<h2>ready<\/h2>/);
});
