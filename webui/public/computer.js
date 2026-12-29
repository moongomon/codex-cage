import {node,button,field,choice} from './panel-kit.js';
import {uiValue} from './ui-values.js';
import {codexIcon} from './codex-icons.js';
import styles from './computer.css' with {type:'text'};

const tr=(zh,en)=>globalThis.__codexWebuiI18n.locale==='en'?en:zh;
const label=key=>{
  const entries={
    idle:['在线','Online'],offline:['离线','Offline'],active:['已占用','In use'],waiting:['等待目标端确认','Awaiting approval'],
    stopping:['正在停止','Stopping'],handoff:['正在交接','Transferring'],transferred:['已交接','Transferred'],
    view:['仅查看','View only'],control:['允许操作','Allow input'],off:['禁止访问','Blocked'],
    stopped:['已撤回授权','Access removed'],localStop:['已在电脑上停止','Stopped locally'],denied:['已拒绝','Denied'],
    expired:['已超时','Timed out'],ended:['任务结束','Task ended'],bound:['已关联任务','Task linked'],
    observe:['请求查看','View requested'],click:['请求单击','Click requested'],move:['请求移动鼠标','Pointer move requested'],
    double_click:['请求双击','Double click requested'],right_click:['请求右键单击','Right click requested'],
    scroll:['请求滚动','Scroll requested'],drag:['请求拖动','Drag requested'],key:['请求按键','Key press requested'],type:['请求输入','Typing requested'],
    received:['收到结果','Result received'],unknown:['输入结果未知','Input outcome unknown']
  };
  return tr(...(entries[key]||['未知','Unknown']));
};
function stack(cls,...items){
  const el=node('div',null,'computer-'+cls);
  el.append(...items);
  return el;
}
const mark=(id,el)=>{el.dataset.computer=id;return el};
const unavailable=()=>tr('电脑操作不可用。请检查连接、登录状态和设备权限后刷新。','Computer unavailable. Check the connection, sign-in and permissions, then refresh.');
async function request(action,params={}){
  const response=await fetch('/api/computer',{method:'POST',cache:'no-store',redirect:'error',
    headers:{'content-type':'application/json','x-cage-ui':'computer'},
    body:JSON.stringify({action,...params}),signal:AbortSignal.timeout(10000)});
  if(!response.ok)throw Error(unavailable());
  return response.json();
}

export function installComputer({owner,thread,scope,blocked,settings,vision}){
  document.head.append(node('style',styles));
  const picker=document.querySelector('#computerButton'),summary=document.querySelector('#summaryComputer');
  const chip=document.querySelector('#computerSelection');
  let selected,dialog;
  function clear(){
    selected=null;chip.hidden=true;chip.replaceChildren();
  }
  function refreshChip(){
    if(!selected)return;
    const remove=button(tr('移除','Remove'),clear);
    chip.replaceChildren(node('span',tr('本次使用','Use once')),uiValue(selected.name),remove);
    chip.hidden=false;
  }
  function open(){
    const title=node('h2',tr('电脑操作','Computer use'));
    const box=dialog=node('dialog',null,'computer-dialog');
    box.setAttribute('aria-label',title.textContent);
    const close=button(tr('关闭','Close'),()=>box.close());
    box.append(stack('bar',title,close));
    document.body.append(box);
    box.onclose=()=>{box.replaceChildren();box.remove()};
    box.showModal();
    mount(box,false);
  }
  picker.onclick=summary.onclick=open;
  globalThis.__codexWebuiI18n.subscribe(()=>{
    refreshChip();
    if(dialog?.open)dialog.close();
  });
  function mount(container,manage=true){
    const panel=stack('panel'),list=stack('list'),error=node('p',null,'computer-error'),pair=stack('pair');
    panel.dataset.i18nIgnore='';
    error.role='alert';
    const current=()=>panel.isConnected&&!!panel.closest('dialog[open]');
    let serial=0,previewVersion=0,editing=false,previous='',timer;
    const fail=()=>{++previewVersion;error.textContent=unavailable();list.querySelectorAll('img').forEach(el=>el.remove())};
    const action=(id,text,fn)=>mark(id,button(text,fn,fail));
    const refresh=action('refresh',tr('刷新','Refresh'),()=>load(true));
    const setup=manage?action('pair',tr('配对电脑','Pair computer'),async()=>{
      const {code,until}=await request('pair');
      if(!current())return;
      const value=mark('code',node('code',code));
      pair.replaceChildren(node('strong',tr('在 Windows 助手中输入一次性配对码','Enter this one-time code in the Windows helper')),
        value,stack('bar',node('span',tr('到期时间','Expires')),uiValue(new Date(until)),action('copy',tr('复制','Copy'),async()=>navigator.clipboard.writeText(code))));
      clearTimeout(timer);
      timer=setTimeout(()=>pair.replaceChildren(),Math.max(0,until-Date.now()));
    }):action('settings',tr('管理电脑','Manage devices'),()=>{dialog.close();settings()});
    const help=manage?tr('设备与权限由所有工作站共享。启动 Windows 助手，连接此 Cage 并配对。更改权限会结束当前授权。','Devices and permissions are shared across workstations. Connect the Windows helper to this Cage to pair. Changing permission ends access.'):
      thread()?tr('可查看当前任务或停止操作。选择电脑需在新会话首次发送前完成。','Review or stop a task here. Select a device before the first message in a new chat.'):
      tr('仅限新会话首回合。自动换号可接续。助手将逐次确认，画面会发给模型并保留在会话历史中，共享会话的其他账号也可能看到。','First turn only, including automatic account handoffs. The helper asks each time. Images go to the model and remain in history, potentially visible to other accounts in shared chats.');
    panel.append(stack('bar',node('strong',tr('全局设备','Shared devices')),refresh,setup),node('p',help),
      node('p',tr('在 Windows 助手中勾选共享整块显示器。整屏画面包含其他窗口和通知，请先隐藏隐私内容。输入仅限本机添加的窗口。','Choose whole-display sharing in the Windows helper. Hide private windows and notifications before sharing. Only locally selected windows accept input.')),pair,error,list);
    container.append(panel);
    if(blocked()){error.textContent=tr('远程工作站或脱敏模式下无法使用。','Unavailable on remote hosts or with masking enabled.');setup.disabled=refresh.disabled=true;return}
    function card(d){
      const {id,revision}=d;
      const write=async(kind,args)=>{
        ++serial;++previewVersion;
        await request(kind,{id,revision,...args});
        if(selected?.id===id)clear();
        editing=false;await load(true);
      };
      const badge=node('span',label(d.online?d.state:'offline'),'computer-badge');
      badge.dataset.online=d.online;
      const icon=node('span',null,'computer-icon');
      icon.innerHTML=codexIcon('monitor');
      const heading=stack('bar',icon,uiValue(d.name),badge);
      const tools=stack('tools');
      const card=stack('card',heading,tools);
      card.dataset.device=id;
      if(d.online){
        const surface=stack('surface',node('span',d.display?tr('整屏共享','Whole display'):tr('记事本文本区','Notepad editor')));
        if(d.size&&d.display)surface.append(uiValue(d.size.width),node('span','×'),uiValue(d.size.height));
        if(d.display&&d.mode==='control'&&!d.input)surface.append(node('span',tr('本机仅允许查看','View only on device')));
        heading.after(surface);
      }
      if(d.busy){
        card.append(stack('bar',node('span',tr('执行账号','Account')),uiValue(d.owner||'—')));
        if(d.display&&d.state==='waiting'&&thread()===d.thread&&owner()===d.owner){
          card.append(node('p',tr('请在目标电脑按 Ctrl+Alt+F8 添加窗口，核对请求后按 Ctrl+Alt+F9 批准一次。Ctrl+Alt+F10 停止。','On the PC, add windows with Ctrl+Alt+F8. Review and approve once with Ctrl+Alt+F9. Stop with Ctrl+Alt+F10.')));
        }
        const stop=action('stop',tr('接管并停止','Take over and stop'),async()=>{
          card.querySelector('img')?.remove();
          await write('stop');
        });
        stop.classList.add('computer-danger');tools.append(stop);
      }
      if(d.uncertain){
        card.append(node('strong',tr('输入结果未知。请在目标电脑核对，避免重复输入。','Input outcome unknown. Check the device before trying again.')));
        if(manage&&d.online&&d.state==='idle')tools.append(action('acknowledge',tr('已核对现场','I checked the result'),()=>write('acknowledge')));
      }
      if(manage){
        const policy=mark('policy',choice(tr('访问权限','Access'),['off','view','control'].map(v=>[v,label(v)]),d.mode));
        policy.onchange=async()=>{
          policy.disabled=true;
          try{await write('policy',{mode:policy.value})}catch{policy.value=d.mode;policy.disabled=false;fail()}
        };
        const edit=(...els)=>{editing=true;tools.replaceChildren(...els,action('cancel',tr('取消','Cancel'),()=>load(true)))};
        tools.append(policy,action('rename',tr('重命名','Rename'),()=>{
          const input=mark('name',field(tr('设备名称','Device name'),d.name));
          input.maxLength=64;
          edit(input,action('save',tr('保存','Save'),()=>write('rename',{name:input.value.trim()})));
          input.select();
        }),action('revoke',tr('解除配对','Unpair'),()=>{
          edit(node('span',tr('停止任务并撤销设备凭据？','Stop and revoke this device?')),action('confirm',tr('确认解除','Confirm unpair'),()=>write('revoke')));
        }));
      }else{
        tools.prepend(node('span',label(d.display&&d.mode==='control'&&!d.input?'view':d.mode)));
        if(!thread()){
          const choose=action('choose',tr('选择电脑','Select device'),()=>{
            if(thread()||blocked())return;
            selected={id,name:d.name,display:d.display===true,input:d.input,revision,scope:scope()};
            refreshChip();dialog.close();
          });
          choose.disabled=d.online!==true||d.busy!==false||d.state!=='idle'||!['view','control'].includes(d.mode)||
            !Number.isSafeInteger(d.revision)||d.revision<0||d.uncertain!==false;
          tools.append(choose);
        }
        if(d.busy&&thread()===d.thread&&owner()===d.owner&&d.state!=='handoff'){
          const preview=action('preview',tr('查看最近画面','View last image'),async()=>{
            const stamp=++previewVersion;
            const result=await request('preview',{id,owner:owner(),threadId:thread()});
            if(stamp!==previewVersion||!current()||!card.isConnected||thread()!==d.thread||owner()!==d.owner)return;
            card.querySelector('figure')?.remove();
            const frame=node('figure');
            if(result.image){
              const img=node('img');img.src=result.image;img.alt=tr('上次获准的画面','Last approved image');frame.append(img);
              if(d.display){
                const zoom=button(tr('放大画面','Enlarge image'),()=>{
                  const expanded=frame.classList.toggle('expanded');
                  zoom.textContent=expanded?tr('适应宽度','Fit width'):tr('放大画面','Enlarge image');
                });
                frame.prepend(zoom);
              }
            }else frame.append(node('span',tr('还没有画面','No image available')));
            card.append(frame);
          });
          tools.append(preview);
        }
      }
      if(d.log?.length){
        const log=node('details');
        log.append(node('summary',tr('操作记录','Activity')));
        for(const e of d.log)log.append(stack('bar',node('span',label(e.event)),uiValue(new Date(e.time))));
        card.append(log);
      }
      return card;
    }
    async function load(force=false){
      const version=++serial;
      if(force)editing=false;
      try{
        const {devices}=await request('list');
        if(!current()||version!==serial||editing)return;
        const signature=JSON.stringify(devices);
        if(force||signature!==previous){
          previous=signature;
          error.textContent='';
          list.replaceChildren(...devices.map(card));
          if(!devices.length)list.append(node('p',tr('尚未配对电脑','No paired devices'),'computer-empty'));
        }
      }catch{if(current()&&version===serial){previous='';fail()}}
    }
    async function poll(){
      if(!current()){clearTimeout(timer);pair.replaceChildren();return}
      if(!editing&&!document.hidden)await load();
      setTimeout(poll,2200);
    }
    void load(true);setTimeout(poll,2200);
  }
  return {mount,clear,open,async prepare(){
    if(!selected)return {};
    const d=selected;
    if(!vision())throw Error(tr('请选择支持图片的模型。','Choose a model with image input.'));
    if(blocked()||thread()||scope()!==d.scope)throw Error(unavailable());
    try{
      const {ticket}=await request('prepare',{id:d.id,revision:d.revision,owner:owner(),display:d.display,input:d.input});
      if(!ticket||selected!==d||thread()||scope()!==d.scope||blocked())throw Error();
      clear();return {cageComputerTicket:ticket};
    }catch{throw Error(unavailable())}
  }};
}
