import {stripVTControlCharacters} from 'node:util';
export class MaskingBusy extends Error {}
// Only transmit the serialized, inspected copy. Keep protocol identifiers and
// schema keys immutable. A match there stops delivery instead of breaking IDs.
export function stopped(){
  return Object.assign(Error('Privacy check failed. Sending paused.'),{code:'redaction_stopped'});
}
export function requireSafe(ok){if(!ok)throw stopped()}
function uniqueKeys(text){
  const levels=[];
  for(const m of text.matchAll(/"(?:[^"\\]|\\.)*"|[{}[\]]/g)){
    const token=m[0];
    if(token==='{'||token==='[')levels.push(token==='{'?new Set():null);
    else if(token==='}'||token===']')levels.pop();
    else if(levels.at(-1)){
      let i=m.index+token.length;
      while(/\s/.test(text[i]))i++;
      if(text[i]!==':')continue;
      const keys=levels.at(-1),key=JSON.parse(token);
      requireSafe(!keys.has(key));keys.add(key);
    }
  }
}
const object=x=>x&&typeof x==='object'&&!Array.isArray(x);
function only(value,keys){
  const allowed=new Set(keys.split(' '));
  requireSafe(object(value)&&Object.keys(value).every(k=>allowed.has(k)));
}
const inputs=new Set(['turn/start','turn/steer','thread/queue/add','thread/queue/update']);
const opening=new Set(['thread/start','thread/fork','thread/resume']);
const controls=new Set(('initialize initialized account/read account/rateLimits/read account/logout account/login/start account/login/cancel '+
  'model/list permissionProfile/list config/read configRequirements/read thread/list thread/loaded/list thread/read thread/archive thread/unarchive thread/delete thread/unsubscribe '+
  'thread/turns/list thread/items/list thread/items/read thread/timeline/list thread/readState/update thread/queue/list thread/queue/delete thread/queue/reorder thread/queue/start '+
  'thread/goal/get thread/goal/clear thread/revert thread/rollback thread/compact/start thread/backgroundTerminals/list thread/backgroundTerminals/terminate thread/backgroundTerminals/clean '+
  'thread/search/cancel thread/search/stream/cancel thread/metadata/list turn/interrupt skills/list plugin/installed plugin/list plugin/read '+
  'mcpServerStatus/list app/list config/mcpServer/reload fs/readFile fs/readDirectory fs/getMetadata').split(' '));
const extra=new Set(['thread/goal/set','thread/name/set','thread/search','thread/search/stream','thread/metadata/update',
  'review/start','turn/settings/update','thread/prepareApprovedPlan','thread/prediction/request','thread/inject_items']);
export function nativeShape(method,p){
  if(controls.has(method))return false;
  if(opening.has(method)){
    only(p,'threadId lastTurnId beforeTurnId deferGoalContinuation cwd model serviceTier config permissions approvalPolicy approvalsReviewer sandbox sessionStartSource ephemeral dynamicTools baseInstructions developerInstructions personality excludeTurns persistExtendedHistory experimentalRawEvents experimentalPredictionMode');
    if(method!=='thread/fork')requireSafe(!['lastTurnId','beforeTurnId','deferGoalContinuation'].some(k=>Object.hasOwn(p,k)));
    if(p.config!=null){
      only(p.config,'model_context_window project_doc_max_bytes web_search features.multi_agent features.shell_tool features.skills features.hooks features.apps mcp_servers');
      if(p.config.mcp_servers!=null){
        requireSafe(object(p.config.mcp_servers));
        for(const server of Object.values(p.config.mcp_servers)){
          only(server,'enabled command');
          requireSafe(server.enabled===false&&server.command==='false');
        }
      }
    }
    return true;
  }
  if(inputs.has(method)){
    // The native queue editor echoes the empty metadata slot from list.
    // Never accept an opaque metadata payload on a protected route.
    const metadata=method==='thread/queue/update'&&p.responsesapiClientMetadata===null;
    only(p,'threadId input cwd model permissions approvalPolicy approvalsReviewer sandboxPolicy effort summary serviceTier personality collaborationMode additionalContext outputSchema expectedTurnId clientUserMessageId queuedSubmissionId environments'+
      (metadata?' responsesapiClientMetadata':''));
    requireSafe(p.threadId&&Array.isArray(p.input)&&p.input.length>0&&!p.environments);
    for(const part of p.input){
      if(part.type==='image'){
        only(part,'type url detail');
        requireSafe(typeof part.url==='string'&&part.url.startsWith('data:image/'));
        continue;
      }
      only(part,'type text text_elements textElements');
      requireSafe(part.type==='text'&&typeof part.text==='string');
      for(const key of ['text_elements','textElements'])if(part[key]!=null)requireSafe(Array.isArray(part[key])&&!part[key].length);
    }
    if(p.additionalContext!=null){
      requireSafe(object(p.additionalContext));
      for(const block of Object.values(p.additionalContext)){
        only(block,'kind name value');
        requireSafe(['untrusted','application'].includes(block.kind)&&typeof block.value==='string');
      }
    }
    return true;
  }
  requireSafe(extra.has(method));
  return true;
}
export function modelShape(p){
  only(p,'model stream input tools tool_choice parallel_tool_calls reasoning store include prompt_cache_key text client_metadata instructions service_tier temperature top_p max_output_tokens metadata truncation stream_options');
  requireSafe(typeof p.model==='string'&&Array.isArray(p.input)&&p.input.length>0);
  for(const item of p.input){
    if(item.type==='message'){
      only(item,'type id role content status phase end_turn');
      requireSafe(Array.isArray(item.content));
      for(const part of item.content){
        if(part.type==='input_image'){
          only(part,'type image_url detail');
          requireSafe(typeof part.image_url==='string'&&part.image_url.startsWith('data:image/'));
          continue;
        }
        only(part,'type text');
        requireSafe(['input_text','output_text'].includes(part.type)&&typeof part.text==='string');
      }
    }else if(['function_call','custom_tool_call'].includes(item.type)){
      only(item,'type id name arguments input call_id status namespace');
      if(item.type==='function_call')requireSafe(typeof item.arguments==='string'&&object(JSON.parse(item.arguments)));
      else requireSafe(typeof item.input==='string');
    }else if(['function_call_output','custom_tool_call_output'].includes(item.type)){
      only(item,'type id name output call_id status namespace');
      if(typeof item.output!=='string'){
        requireSafe(Array.isArray(item.output));
        for(const part of item.output){
          if(part.type==='input_image'){
            only(part,'type image_url detail');
            requireSafe(typeof part.image_url==='string'&&part.image_url.startsWith('data:image/'));
            continue;
          }
          only(part,'type text');
          requireSafe(part.type==='input_text'&&typeof part.text==='string');
        }
      }
    }else if(item.type==='agent_message'){
      only(item,'type id author recipient content');
      requireSafe(typeof item.author==='string'&&typeof item.recipient==='string'&&Array.isArray(item.content));
      for(const part of item.content){
        only(part,'type text');
        requireSafe(part.type==='input_text'&&typeof part.text==='string');
      }
    }else if(item.type==='additional_tools'){
      only(item,'type id role tools');
      requireSafe(Array.isArray(item.tools)&&item.tools.every(object));
    }else if(item.type==='configuration_update'){
      only(item,'type reasoning');
      only(item.reasoning,'effort');
      requireSafe(typeof item.reasoning.effort==='string');
    }else if(item.type==='reasoning'){
      only(item,'type id summary content status');
    }else throw stopped();
  }
}
const immutable=new Set(('id type role name author recipient model modelProvider status call_id namespace threadId turnId lastTurnId beforeTurnId expectedTurnId clientUserMessageId queuedSubmissionId prompt_cache_key cwd permissions sandbox sandboxPolicy approvalPolicy approvalsReviewer effort mode kind phase sessionStartSource').split(' '));
const escapedCode=/\\(?:u[\da-f]{4}|x[\da-f]{2})/i;
const unsupported=/^(?:encrypted_content|file_data|file_id|image_url|input_audio|audio_url|signature|previous_response_id)$/i;
const credential=/(?:pass(?:word|wd|phrase)|pwd|token|secret|credential|auth[-_]?key|authorization|cookies?|(?:access|api|private|service)[-_]?key|密码|口令)(?:[-_]?hash)?$/i;

// Build one batch, including field names, escaped tool JSON, local context
// arrays and neighbouring text segments. Reassemble only after a full verdict.
export function fields(value,ocr=false){
  const source=JSON.stringify(value);
  requireSafe(source&&Buffer.byteLength(source)<=8*1024*1024);
  const root={value:JSON.parse(source)},texts=[],images=[],imageSlots=[],fixed=[],groups=[],write=[],finish=[];
  const keys=new Set(),sources=[],issued=[];
  let sourceKind='other';
  function checkText(text,quotedPrefixes){
    // Tool source code can build a data URL prefix from a MIME property.
    // Only ignore that expression for the inline-binary check.
    const inline=quotedPrefixes?text.replace(/(['"])data:\1\+[a-z_$][\w$]*(?:\.[a-z_$][\w$]*)*\+\1;base64,\1(?=\+[a-z_$][\w$]*\()/gi,''):text;
    requireSafe(text.isWellFormed()&&!/data:[^,\s]{0,128};base64,/i.test(inline));
  }
  function add(text,keep,set,quotedPrefixes=false){
    checkText(text,quotedPrefixes);
    const index=texts.length;
    if(keep)fixed.push(index);
    sources.push(sourceKind);texts.push(text);write.push(set);
    return index;
  }
  // Codex returns terminal output as a list of input_text parts too.
  // Only actual tool results may introduce a serialized terminal transcript.
  const toolResults=new WeakSet(),transcripts=new WeakSet();
  const outputParts=new WeakSet();
  const outputLists=new WeakSet();
  for(const call of Array.isArray(root.value?.input)?root.value.input:[]){
    if(!['function_call_output','custom_tool_call_output'].includes(call?.type))continue;
    toolResults.add(call);
    if(!Array.isArray(call.output)||!call.output.every(p=>p?.type==='input_text'&&typeof p.text==='string'))continue;
    outputLists.add(call.output);
    for(const part of call.output)outputParts.add(part);
  }
  // JSON.parse can also materialize embedded controls (including NUL).
  // Ordinary tabs and line endings alone do not indicate terminal escapes.
  const terminalControl=/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/;
  function probeEscapes(text,parts,scalarOutput=false){
    const pattern=/\\+(?:u([\da-f]{4})|x([\da-f]{2}))?/gi;
    const decoded=text.replace(pattern,(raw,u,x)=>{
      if(!u&&!x)return raw;
      const code=Number.parseInt(u||x,16);
      // Tool output can quote code examples. Never expand a second layer,
      // arbitrary byte strings or malformed Unicode.
      const char=String.fromCharCode(code);
      // Scalar results also carry escaped spaces and punctuation in systemd unit
      // names. Keep encoded letters and bytes restricted to text parts.
      const separator=scalarOutput&&code>=32&&code<=126&&!/[a-z0-9]/i.test(char);
      requireSafe(code!==92&&(code<32||parts&&code<=159||separator));
      return char;
    });
    const plain=s=>s.replace(/[\x00-\x1f\x7f-\x9f]/g,'');
    const probes=new Set([decoded,plain(decoded),plain(stripVTControlCharacters(decoded))]);
    for(const probe of probes){
      requireSafe(!escapedCode.test(probe));
      add(probe,true,undefined,parts);
    }
  }
  let nodes=0;
  function walk(parent,key,depth,business=false,freeze=false,sensitive=false,schema=false){
    requireSafe(++nodes<=100000&&depth<40);
    const item=parent[key];
    const keep=freeze||!business&&immutable.has(key);
    if(typeof item==='string'){
      if(sensitive&&item){
        // Only the current detector can attest to an already masked
        // credential. A pasted or expired token must not grant an exception.
        if(/^\{\{[A-Z][A-Z_0-9]*_[a-z2-7]{8}\}\}$/.test(item)){
          issued.push(item);
          return add(item,true);
        }
        const prefix='password=';
        return add(prefix+item,keep,s=>{
          requireSafe(/^password=\{\{[A-Z][A-Z_0-9]*_[a-z2-7]{8}\}\}$/.test(s)&&s!==prefix+item);
          parent[key]=s.slice(prefix.length);
        });
      }
      const part=key==='text'&&outputParts.has(parent);
      const result=key==='output'&&toolResults.has(parent);
      if(/^[\[{"]/.test(item.trimStart())&&item.trim().length>1){
        let parsed;
        try{parsed=JSON.parse(item)}catch{}
        if(object(parsed)||Array.isArray(parsed)||typeof parsed==='string'){
          // Reject duplicate keys, including equivalent escaped spellings.
          if(typeof parsed!=='string')uniqueKeys(item);
          const first=texts.length;
          const nested={value:parsed};
          // exec_command returns JSON alongside the tool's text header.
          // Keep inspecting every field, but join only the output string
          // with its neighbouring parts, never metadata or arbitrary JSON.
          if((part||result)&&object(parsed)&&typeof parsed.output==='string')
            transcripts.add(parsed);
          const segment=walk(nested,'value',depth+1,true,keep);
          const last=texts.length;
          finish.push(values=>{
            if(values.slice(first,last).some((s,i)=>s!==texts[first+i]))parent[key]=JSON.stringify(nested.value);
          });
          if(transcripts.has(parsed))return segment;
          return;
        }
      }
      // Tool transcripts can contain literal terminal escapes. Check both
      // interpretations and the text joined across controls. Fixed probes
      // reject any match that would need rewriting in the decoded form.
      const terminal=part||key==='output'&&transcripts.has(parent);
      if(escapedCode.test(item)||(terminal||result)&&terminalControl.test(item)){
        const command=business?key==='cmd':parent.type==='custom_tool_call'&&key==='input';
        requireSafe(sourceKind==='tool'&&!schema&&(command||result||terminal));
        probeEscapes(item,terminal,result);
      }
      return add(item,keep,s=>{parent[key]=s},terminal);
    }
    requireSafe(!sensitive||item==null||typeof item==='object');
    if(typeof item==='number'){
      requireSafe(Number.isFinite(item)&&(!Number.isInteger(item)||Number.isSafeInteger(item)));
      if(business)add(String(item),true);
    }
    if(!object(item)&&!Array.isArray(item))return;
    const array=Array.isArray(item),segments=[];
    for(const k of Object.keys(item)){
      if(!array){
        if(!schema&&!business&&((item.type==='input_image'&&k==='image_url')||(item.type==='image'&&k==='url'))){
          requireSafe(ocr&&typeof item[k]==='string'&&/^data:image\/(?:png|jpeg);base64,[A-Za-z0-9+/]+=*$/.test(item[k]));
          images.push(item[k].split(',')[1]);
          // Negative indices preserve image positions between text segments.
          segments.push(-images.length);
          imageSlots.push(s=>{requireSafe(typeof s==='string'&&s.startsWith('data:image/png;base64,'));item[k]=s});
          continue;
        }
        requireSafe(schema||!unsupported.test(k));
        if(!keys.has(k)){keys.add(k);add(k,true)}
      }
      const secret=sensitive||business&&(credential.test(k)||k==='value'&&
        (credential.test(item.name)||credential.test(item.key)||/^(?:authorization|cookies?|set-cookie|x-api-key)$/i.test(item.name)));
      const definition=schema||depth===0&&(k==='tools'||k==='dynamicTools'||k==='outputSchema');
      const previous=sourceKind;
      if(!business){
        if(k==='additionalContext')sourceKind='context';
        else if(k==='input'&&depth<=1)sourceKind='input';
        else if(['instructions','developerInstructions','baseInstructions'].includes(k))sourceKind='instructions';
        else if(k==='content'&&item.type==='message')
          sourceKind=item.role==='user'?'input':item.role==='assistant'?'reply':'instructions';
        else if(['output','result','arguments'].includes(k)||item.type==='custom_tool_call'&&k==='input')sourceKind='tool';
        else if(definition)sourceKind='schema';
      }
      const index=walk(item,k,depth+1,business,keep,secret,definition);
      sourceKind=previous;
      if(index!=null&&(array||(transcripts.has(item)?k==='output':k==='text')))segments.push(index);
    }
    if(outputLists.has(item)&&item.length>1){
      const raw=item.map(part=>part.text).join('');
      checkText(raw,true);
      // Nested JSON may have no single corresponding text slot. Never
      // infer adjacency after losing such a part of an escaped transcript.
      if(escapedCode.test(raw)||terminalControl.test(raw))requireSafe(segments.length===item.length);
    }
    if(array&&segments.length>1){
      // An escape can itself be split across adjacent content parts.
      const joined=segments.map(i=>texts[i]).join('');
      if(escapedCode.test(joined)||outputLists.has(item)&&terminalControl.test(joined)){
        requireSafe(outputLists.has(item)&&segments.length===item.length);
        // Reject an escape spanning a boundary, even when other parts
        // already contain complete escapes.
        const count=text=>text.match(/\\(?:u[\da-f]{4}|x[\da-f]{2})/ig)?.length||0;
        requireSafe(count(joined)===segments.reduce((n,i)=>n+count(texts[i]),0));
        probeEscapes(joined,true);
      }
      groups.push(segments);
    }
    if(!array&&segments.length===1)return segments[0];
  }
  walk(root,'value',0);
  return {texts,fixed,groups,images,sources,issued,encode(values,output=[]){
    requireSafe(imageSlots.length===output.length);
    imageSlots.forEach((set,i)=>set(output[i]));
    requireSafe(Array.isArray(values)&&values.length===texts.length&&values.every(v=>typeof v==='string'));
    for(const i of fixed)requireSafe(values[i]===texts[i]);
    write.forEach((fn,i)=>fn?.(values[i]));
    for(const apply of finish)apply(values);
    return JSON.stringify(root.value);
  }};
}
