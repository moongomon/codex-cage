import {codexIcon} from '../../public/codex-icons.js';
import {manifest} from './manifest.js';
import {pluginClient,pluginTransport} from '../../public/plugin-client.js';
import {node,button,field,labeled,group,row,choice} from '../../public/panel-kit.js';
import {uiValue} from '../../public/ui-values.js';
import styles from './redaction.css' with {type:'text'};

const kinds={ssn:'Social Security numbers',passport:'Passport numbers',iban:'IBAN',birthday:'Birth dates',mac:'MAC addresses',serial:'Serial numbers',uscc:'Unified social credit codes',home:'Home directory names',userhost:'User and host names',ip:'Public IP addresses',bucket:'Storage bucket names'};
const origins={input:'User input',instructions:'Instructions',context:'Additional context',reply:'Earlier replies',tool:'Tool calls and results',schema:'Tool definitions',image:'Image text',other:'Other fields'};
const messages={
  'Identity numbers':'身份证号','User names':'用户名','Host names':'主机名','Passwords':'密码','Names':'姓名','Addresses':'地址','Accounts':'账号',
  'User input':'用户输入','Instructions':'指令','Additional context':'附加上下文','Earlier replies':'历史回复','Tool calls and results':'工具调用和结果','Tool definitions':'工具定义','Image text':'图片文字','Other fields':'其他字段',
  'Show saved term':'查看已保存的词','Hide term':'隐藏原词','Term unavailable':'原词不可用','Masking record unavailable':'脱敏记录不可用',
  'Checks':'检查次数','Blocked requests':'已阻止的请求','Masked values':'已遮蔽次数','Mask applied':'已遮蔽','No matches':'未命中',
  'Other categories to block (comma separated)':'其他阻止类别（用逗号分隔）',
  'Checks are kept locally without expiry. Temporary chats are excluded.':'检查记录永久保存在本地，不含临时会话。',
  'Newer checks':'较新的记录','Older checks':'更早的记录','Checks on this page':'本页检查次数',
  'Reading checks…':'正在读取检查记录…','Check failed':'检查失败','Retry loading':'重新读取',
  'No record for this turn':'本轮没有可用的脱敏记录',
  'Model traffic only. Tool network access is separate.':'仅保护模型请求，工具自身的网络访问不在保护范围内。',

  'Masking was not switched. A workstation is busy. Finish tasks, close temporary chats and clear queues across all accounts before retrying.':'未切换脱敏保护。工作站正忙，请等所有账号的任务结束，关闭临时会话并处理待发消息后重试。',
  'Rules were not saved. A workstation is busy. Try again when all tasks finish.':'未保存规则。工作站正忙，请在所有任务结束后重试。',
  'Optional local detectors':'可选本地检测器','Require AstrLink Guard':'强制使用 AstrLink Guard','Minimum confidence':'最低置信度','Check PNG and JPEG with PP-OCR':'使用 PP-OCR 检查 PNG 和 JPEG','Install the local weights first. If any selected detector fails, sending stops.':'请先安装本地模型。任何已选检测器故障都会暂停发送。','Images checked':'已检查图片','Preview only. Messages are not protected.':'仅预览，实际消息未受保护。',
  'Enable masking':'开启脱敏保护','Disable masking':'关闭脱敏保护',
  'All accounts and workstations share this switch and these rules. Check history stays separate.':'所有账号和工作站共用开关和规则。检查记录按账号隔离。',
  'When enabled, busy workstations reconnect after current tasks finish. Existing turns stay unprotected. Masking pauses handoffs, rooms and voice sessions.':'开启后，忙碌的工作站会在当前任务结束后重新连接。进行中的轮次仍未受保护。开启后会暂停跨账号接续、智能体房间和实时语音。',
  'Save your rule changes before switching.':'请先保存规则修改，再切换保护状态。',
  'Masking enabled. New messages are paused until reconnection. Current turns remain unprotected. Stop any turn waiting for input and close temporary chats and voice sessions.':'已开启脱敏，重新连接前暂停发送新消息。进行中的轮次仍未受保护。请停止等待输入的任务，关闭临时会话和语音会话。',
  'Reconnecting to Codex…':'正在重新连接 Codex…',
  'Settings changed or disconnected. Copy any unsaved edits before reloading.':'设置已变更或连接已断开。重新加载前，请复制需要保留的修改。',
  'Discard edits and reload':'放弃修改并重新加载',
  'Checking settings…':'正在核对设置…',
  'Masking settings unavailable. Reconnect and try again.':'暂时无法读取脱敏设置，请重新连接后重试。',
  'No confirmation received. Check the reloaded protection status before retrying.':'未收到切换确认。请先核对重新加载后的保护状态，再决定是否重试。',
  'Deployment requires masking.':'部署配置要求开启保护。',
  'Disable masking for all accounts and workstations? Future messages will be sent without masking.':'关闭所有账号和工作站的保护？之后发送的消息将不再脱敏。',
  'Confirm disable':'确认关闭','Cancel':'取消',
  'Checking credentials is mandatory. Unsupported attachments and incomplete checks stop delivery.':'系统会检查凭据。遇到不支持的附件或检查未完成时将阻止发送。',
  'Protected text requests':'文本请求保护中','Sending paused or awaiting the first verified request':'发送已暂停或正在等待首次检查通过',
  'Privacy check failed. Sending paused.':'隐私检查未通过，发送已暂停。',
  'Personal data':'个人信息','Email, phone, identity and payment card numbers':'邮箱、电话、身份证号和银行卡号',
  'Social Security numbers':'社会保障号','Passport numbers':'护照号','IBAN':'国际银行账户号码','Birth dates':'出生日期','MAC addresses':'MAC 地址','Serial numbers':'序列号',
  'Unified social credit codes':'统一社会信用代码','Home directory names':'主目录用户名','User and host names':'用户名与主机名','Public IP addresses':'公网 IP 地址','Storage bucket names':'存储桶名称',
  'Custom detection':'自定义识别','Ignore letter case':'忽略大小写','Whole words only':'仅匹配完整词','Keep key format':'保留密钥格式',
  'Saved terms':'已保存的词','New terms, one per line':'新增自定义词，每行一个','Remove saved terms':'移除已保存的词',
  'Rule name':'规则名称','Prefix':'前缀','Pattern (RE2)':'正则表达式 (RE2)','Rule type':'规则类型','Pattern or prefix':'正则表达式或前缀',
  'Remove rule':'移除规则','Block instead of masking':'命中时阻止发送','Custom terms':'自定义词','Private keys':'私钥','Recovery phrases':'恢复短语','Access tokens':'访问令牌','API keys':'API 密钥','Passwords and secrets':'密码及其他凭据','Email addresses':'邮箱','Phone numbers':'电话号码','Payment cards':'银行卡号',
  'Test locally':'本地试用','Sample text':'样例文本','Try masking':'预览脱敏结果','Save masking rules':'保存脱敏规则','Request blocked':'请求已阻止',
  'Masking rules saved':'已保存脱敏规则','Check the rules and local detector, then try again.':'请检查规则和本地检测器后重试。',
  'Check history':'检查记录','No checks recorded':'暂无检查记录','Masking checks':'脱敏记录',
  'Before Codex':'提交给 Codex 前','Before the model':'发送到模型前','Occurrences':'命中次数','Distinct values':'不同值','Elapsed (ms)':'耗时（毫秒）',
  'Rules are stored locally. Never add credentials as terms.':'规则保存在本地。请勿将凭据填入词表。',
  'Protection is locked. You can add rules and strengthen checks.':'已锁定保护要求。可以新增规则或加强检查。'
};
const actions={PRIVATE_KEY:'Private keys',SEED_PHRASE:'Recovery phrases',API_KEY:'API keys',TOKEN:'Access tokens',SECRET:'Passwords and secrets',TERM:'Custom terms',EMAIL:'Email addresses',PHONE:'Phone numbers',BANK_CARD:'Payment cards'};
const categoriesByCode={...actions,SSN:kinds.ssn,PASSPORT:kinds.passport,IBAN:kinds.iban,BIRTHDAY:kinds.birthday,
  MAC:kinds.mac,SERIAL:kinds.serial,USCC:kinds.uscc,IP:kinds.ip,BUCKET:kinds.bucket,
  ID_CARD:'Identity numbers',USERNAME:'User names',HOSTNAME:'Host names',PASSWORD:'Passwords',
  NAME:'Names',PERSON:'Names',ADDRESS:'Addresses',ACCOUNT:'Accounts'};
function stats(r,reveal){
  const box=node('div',null,'redact-stats');
  if(r.stage)box.append(node('strong',r.stage==='inbound'?'Before Codex':'Before the model'),uiValue(new Date(r.at)));
  if(r.failed){box.append(node('strong','Check failed'));return box}
  if(r.blocked)box.append(node('strong','Request blocked'));
  else if(r.stage)box.append(node('small',r.count?'Mask applied':'No matches'));
  for(const [key,label] of [['count','Occurrences'],['distinct','Distinct values'],['ms','Elapsed (ms)'],['images','Images checked']]){
    if(Number.isInteger(r[key])&&(key!=='images'||r.images>0))box.append(row(node('span',label),uiValue(r[key])));
  }
  for(const [kind,n] of Object.entries(r.hits)){
    const label=Object.hasOwn(categoriesByCode,kind)?categoriesByCode[kind]:null;
    box.append(row(label?node('span',label):uiValue(kind),uiValue(n)));
  }
  for(const [kind,n] of Object.entries(r.sources??{})){
    if(origins[kind])box.append(row(node('span',origins[kind]),uiValue(n)));
  }
  if(typeof reveal==='function')for(const token of r.terms??[]){
    const value=node('span');
    const show=button('Show saved term',async()=>{
      if(value.childElementCount){value.replaceChildren();show.textContent='Show saved term';return}
      const text=await reveal(token);
      if(!box.isConnected||!box.closest('details')?.open)return;
      value.replaceChildren(uiValue(text));show.textContent='Hide term';
    },()=>{if(box.isConnected)value.textContent='Term unavailable'});
    box.append(row(uiValue(token),show,value));
  }
  return box;
}
function summary(rows){
  const box=node('div',null,'redact-stats');
  for(const [label,value] of [['Checks on this page',rows.length],['Blocked requests',rows.filter(r=>r.blocked).length],
    ['Masked values',rows.reduce((n,r)=>n+(r.blocked?0:r.count),0)]]){
    box.append(row(node('span',label),uiValue(value)));
  }
  return box;
}
export const redactView={manifest,messages,keywords:'脱敏 隐私 privacy masking redact',
  mount({rpc,state,t,notify},catalog){
    const api=pluginClient(pluginTransport(rpc));
    document.head.append(node('style',styles));
    let panel,ticket=0,switching=false,dirty;
    const error=()=>notify(t('Check the rules and local detector, then try again.'));
    async function load(){
      dirty=null;
      const seq=++ticket;
      if(!panel)return;
      if(switching){panel.replaceChildren(node('small','Reconnecting to Codex…'));return}
      const unavailable=()=>panel.replaceChildren(node('small','Masking settings unavailable. Reconnect and try again.'),
        button('Retry loading',async()=>{await catalog.refresh(true);await load()},error));
      if(!catalog.entry){unavailable();return}
      panel.replaceChildren(node('small','Checking settings…'));
      let snapshot;
      try{snapshot=await api.get(manifest.id)}
      catch{if(ticket===seq)unavailable();return}
      if(seq!==ticket||!panel.isConnected)return;
      const {entry,config:c}=snapshot;
      if(entry.generation!==catalog.entry?.generation){unavailable();return}
      if(c.enabling){
        panel.replaceChildren(node('strong','Masking enabled. New messages are paused until reconnection. Current turns remain unprotected. Stop any turn waiting for input and close temporary chats and voice sessions.'));
        return;
      }
      if(c.valid===false){unavailable();return}
      const p=c.policy,locked=!!c.route;
      const status=node('strong',({preview:'Preview only. Messages are not protected.',active:'Protected text requests',
        paused:'Sending paused or awaiting the first verified request'})[c.state]);
      const body=node('div',null,'redact-body');
      const head=node('section',null,'redact-status');
      head.dataset.mode=c.state;
      status.setAttribute('role','status');
      const warning=node('small');
      warning.setAttribute('role','alert');
      const confirmBox=node('div',null,'redact-confirm');
      const switcher=button(locked?'Disable masking':'Enable masking',async()=>{
        if(locked){confirmBox.hidden=false;cancel.focus();return}
        await switchMode(true);
      },error);
      switcher.disabled=!c.canSwitch;
      const cancel=button('Cancel',()=>{confirmBox.hidden=true;switcher.focus()});
      confirmBox.append(node('span','Disable masking for all accounts and workstations? Future messages will be sent without masking.'),
        row(cancel,button('Confirm disable',()=>switchMode(false),error)));
      confirmBox.hidden=true;
      head.append(row(status,switcher));
      if(locked)head.append(node('small','Checking credentials is mandatory. Unsupported attachments and incomplete checks stop delivery.'),
        node('small','Model traffic only. Tool network access is separate.'));
      head.append(node('small','All accounts and workstations share this switch and these rules. Check history stays separate.'));
      if(c.canSwitch)head.append(node('small','When enabled, busy workstations reconnect after current tasks finish. Existing turns stay unprotected. Masking pauses handoffs, rooms and voice sessions.'));
      else if(c.valid&&locked)head.append(node('small','Deployment requires masking.'));
      head.append(confirmBox,warning);
      body.append(head);
      async function switchMode(on){
        if(switching||seq!==ticket||!panel.isConnected||(!on&&switcher.disabled))return;
        switching=true;
        confirmBox.hidden=true;
        body.inert=true;
        warning.textContent='Reconnecting to Codex…';
        try{
          const config={protection:on,...on?{}:{confirmOff:true}};
          const response=await api.configure({entry},config,{requestId:crypto.randomUUID()});
          if(response.receipt.outcome==='rejected'&&response.receipt.reason==='busy'){
            notify(t('Masking was not switched. A workstation is busy. Finish tasks, close temporary chats and clear queues across all accounts before retrying.'));
            return;
          }
          if(response.receipt.outcome!=='committed'||!!(response.snapshot.config.route||response.snapshot.config.enabling)!==on)throw Error();
          if(ticket===seq)state.config.redaction=on;
        }catch{
          notify(t('No confirmation received. Check the reloaded protection status before retrying.'));
        }finally{
          await catalog.refresh(true);
          switching=false;
          if(panel?.isConnected)await load();
        }
      }
      const toggle=(box,title,on,disabled=false)=>{
        const input=field(title,on,'checkbox');
        input.disabled=disabled;
        const label=node('label');
        label.append(input,node('span',title));box.append(label);
        return input;
      };
      const personal=group('Personal data');
      const enabled=toggle(personal,'Email, phone, identity and payment card numbers',p.personal,locked&&p.personal);
      const categories={};
      for(const [k,v] of Object.entries(kinds))categories[k]=toggle(personal,v,p.kinds[k],locked&&p.kinds[k]);
      const local=group('Optional local detectors',node('small','Install the local weights first. If any selected detector fails, sending stops.'));
      const model=toggle(local,'Require AstrLink Guard',p.model,locked&&p.model);
      const score=choice('Minimum confidence',[0.5,0.6,0.7,0.8,0.9,1].filter(n=>!locked||!p.model||n<=p.score).map(n=>[String(n),String(n)]),String(p.score));
      local.append(labeled(score));
      const ocr=toggle(local,'Check PNG and JPEG with PP-OCR',p.ocr,locked&&p.ocr);
      const custom=group('Custom detection');
      const any=toggle(custom,'Ignore letter case',p.anyCase,locked&&p.anyCase);
      const whole=toggle(custom,'Whole words only',p.whole,locked&&!p.whole);
      const shape=toggle(custom,'Keep key format',p.shape,locked);
      custom.append(row(node('span','Saved terms'),uiValue(c.wordCount)),node('small','Rules are stored locally. Never add credentials as terms.'));
      const clear=!locked&&c.wordCount?toggle(custom,'Remove saved terms',false):null;
      const words=field('New terms, one per line','','textarea');
      const remove=[];
      for(const [i,r] of c.rules.entries()){
        const line=row(uiValue(r.kind),node('span',r.type==='regex'?'Pattern (RE2)':'Prefix'));
        if(!locked)remove[i]=toggle(line,'Remove rule',false);
        custom.append(line);
      }
      const name=field('Rule name','CUSTOM'),type=choice('Rule type',[['prefix','Prefix'],['regex','Pattern (RE2)']]),pattern=field('Pattern or prefix');
      custom.append(labeled(words),labeled(name),type,labeled(pattern));
      const block=group('Block instead of masking');
      const switches={};
      for(const [k,label] of Object.entries(actions))switches[k]=toggle(block,label,p.block.includes(k),locked&&p.block.includes(k));
      const more=field('Other categories to block (comma separated)',p.block.filter(k=>!actions[k]).join(', '));
      block.append(labeled(more));
      function change(){
        return {model:model.checked,ocr:ocr.checked,score:Number(score.value),personal:enabled.checked,kinds:Object.fromEntries(Object.entries(categories).map(([k,input])=>[k,input.checked])),
          anyCase:any.checked,whole:whole.checked,shape:shape.checked,
          addWords:words.value.split('\n').map(s=>s.trim()).filter(Boolean),
          removeWords:clear?.checked?Array.from({length:c.wordCount},(_,i)=>i):[],
          addRules:pattern.value?[{kind:name.value.trim().toUpperCase(),[type.value]:pattern.value.trim()}]:[],
          removeRules:remove.flatMap((el,i)=>el.checked?[i]:[]),
          block:[...new Set([...Object.keys(switches).filter(k=>switches[k].checked),...more.value.toUpperCase().split(/[\s,]+/).filter(Boolean)])]};
      }
      const sample=field('Sample text','API_KEY=sk-Demo9FictitiousOnly7','textarea');
      for(const input of [words,pattern,sample]){input.spellcheck=false;input.autocomplete='off';input.translate=false}
      const result=node('div');
      result.setAttribute('role','status');
      let trial=0;
      body.oninput=e=>{
        trial++;result.replaceChildren();
        if(e.target!==sample){
          dirty=()=>{
            // Keep unsaved fields available for copying, but never apply
            // index-based removals to a different version of the rule list.
            head.dataset.mode='conflict';
            const conflict=node('strong','Settings changed or disconnected. Copy any unsaved edits before reloading.');
            conflict.setAttribute('role','alert');
            if(catalog.entry)switcher.textContent=catalog.entry.operations.includes('checks')?'Disable masking':'Enable masking';
            head.replaceChildren(conflict,switcher,button('Discard edits and reload',async()=>{
              dirty=null;
              await catalog.refresh(true);
              await load();
            },error));
            for(const el of body.querySelectorAll('textarea,input'))el.readOnly=true;
            for(const el of body.querySelectorAll('select,input[type=checkbox]'))el.disabled=true;
            switcher.disabled=preview.disabled=save.disabled=true;
            result.replaceChildren();
            history.remove();
          };
          switcher.disabled=true;
          confirmBox.hidden=true;
          warning.textContent='Save your rule changes before switching.';
        }
      };
      const preview=button('Try masking',async()=>{
        if(ticket!==seq)return;
        const id=++trial;
        result.replaceChildren();
        const r=await api.read(entry,'preview',{change:change(),text:sample.value});
        if(id!==trial||ticket!==seq)return;
        if(!r.blocked){
          const out=node('pre');out.append(uiValue(r.text));result.append(out);
        }
        result.append(stats(r));
      },error);
      const save=button('Save masking rules',async()=>{
        if(ticket!==seq)return;
        body.inert=true;
        try{
          const {receipt}=await api.configure({entry},change(),{requestId:crypto.randomUUID()});
          if(receipt.outcome==='rejected'&&receipt.reason==='busy'){
            notify(t('Rules were not saved. A workstation is busy. Try again when all tasks finish.'));
            return;
          }
          if(receipt.outcome!=='committed')throw Error();
          notify(t('Masking rules saved'));
          if(!body.isConnected)return;
          dirty=null;
          await catalog.refresh(true);
          if(body.isConnected)await load();
        }finally{body.inert=false}
      },error);
      const history=group('Check history');
      bindHistory(history,entry);
      body.append(personal,local,custom,block,node('strong','Test locally'),labeled(sample),row(preview,save),result,history);
      panel.replaceChildren(body);
    }
    // A disclosure belongs to exactly one render and loads only when
    // opened. Paging uses the last visible ID, never an offset that can
    // shift when another request completes.
    function bindHistory(detail,entry,thread,turn){
      let version=0,timer;
      const cursors=[undefined];
      const matches=()=>entry.generation===catalog.entry?.generation&&entry.revision===catalog.entry?.revision&&
        (!thread||thread===state.active?.id&&detail.closest('[data-plugin-turn]')?.dataset.pluginTurn===turn);
      async function refresh(background=false){
        clearTimeout(timer);
        const request=++version;
        if(!background)detail.replaceChildren(detail.firstElementChild);
        if(!detail.open||!detail.isConnected||!matches())return;
        const valid=()=>request===version&&detail.open&&detail.isConnected&&matches();
        if(!background)detail.append(node('small','Reading checks…'));
        try{
          const {rows,next}=await api.read(entry,'page',{thread,turn,before:cursors.at(-1)});
          if(!valid())return;
          const signature=rows.map(r=>r.id+'-'+(r.terms?.length??0)).join(',');
          if(!background||detail.dataset.rows!==signature){
            detail.dataset.rows=signature;
            detail.replaceChildren(detail.firstElementChild);
            if(!turn)detail.append(node('small','Checks are kept locally without expiry. Temporary chats are excluded.'),summary(rows));
            if(!rows.length)detail.append(node('small',turn?'No record for this turn':'No checks recorded'));
            const list=node('div',null,'redact-list');
            for(const r of rows)list.append(stats(r,turn?token=>api.read(entry,'term',{thread,turn,id:r.id,token}):undefined));
            if(rows.length)detail.append(list);
            const nav=row();
            if(cursors.length>1)nav.append(button('Newer checks',()=>{cursors.pop();return refresh()}));
            if(next!=null)nav.append(button('Older checks',()=>{cursors.push(next);return refresh()}));
            if(nav.childElementCount)detail.append(nav);
          }
          // A tool continuation may arrive after the user opens this turn.
          // The last poll after completion captures its final check.
          if(turn&&cursors.length===1&&document.getElementById('sendButton')?.dataset.turnId===turn)
            timer=setTimeout(()=>refresh(true),1500);
        }catch{
          if(valid())detail.replaceChildren(detail.firstElementChild,node('small','Masking record unavailable'),
            button('Retry loading',()=>refresh()));
        }
      }
      detail.ontoggle=()=>{cursors.length=1;void refresh()};
    }
    function schedule(el){
      const old=el.querySelector('.redact-checks'),thread=state.active?.id,turn=el.dataset.pluginTurn;
      if(old){
        if(old.dataset.turn===turn&&old.dataset.thread===thread)return;
        old.remove();
      }
      const entry=catalog.entry;
      if(!thread||!turn||!entry?.operations.includes('checks')||!entry.operations.includes('page'))return;
      const detail=group('Masking checks');
      const summary=detail.firstElementChild;
      const title=node('span',summary.textContent);
      summary.innerHTML=codexIcon('shield');
      summary.append(title);
      summary.insertAdjacentHTML('beforeend',codexIcon('chevronDown'));
      detail.className='redact-checks';detail.dataset.i18nUi='';
      detail.dataset.turn=turn;detail.dataset.thread=thread;
      bindHistory(detail,entry,thread,turn);
      el.querySelector('.user-message-records')?.append(detail);
    }
    catalog.subscribe(()=>{
      ticket++;
      // The switch can change from another tab before its notification arrives.
      if(catalog.entry&&state.config)state.config.maskingControl=true;
      if(catalog.entry&&state.config)state.config.redaction=catalog.entry.operations.includes('checks');
      if(panel?.isConnected){if(dirty)dirty();else void load()}
      for(const el of document.querySelectorAll('#conversation .redact-checks'))el.remove();
      for(const el of document.querySelectorAll('#conversation [data-plugin-turn]'))schedule(el);
    });
    return {userMessage:schedule,settingsPage:'redaction',settings(){
      panel=node('div');
      panel.id='redactSettings';
      void load();
      return panel;
    }};
  }
};
