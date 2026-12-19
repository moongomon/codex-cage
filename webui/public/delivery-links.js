import {createControl} from './standard-controls.js';

// Both URLs stay on the authoring workstation, even in a handed-off conversation.
export function deliveryLinks(body,id,{workstationFileUrl,t,toast,fileAccessMessage}){
  const turn=String(id||'').replace(/^shared-/,'');
  if(!/^[a-zA-Z0-9_-]{1,160}$/.test(turn))return;
  for(const link of body.querySelectorAll('a.file-download,[data-image-src]')){
    const image=!!link.dataset.imageSrc;
    const target=image?link.dataset.imageSrc:link.href;
    if(!target||!URL.canParse(target,location.origin))continue;
    const url=new URL(target,location.origin);
    if(!workstationFileUrl(url,image?'/api/images/local':'/api/files/download'))continue;
    const path=url.searchParams.get('path');
    if(!/^\/(?:tmp|var\/tmp|mnt\/data)\//.test(path||''))continue;
    url.searchParams.set('delivery',turn);
    const relative=url.pathname+url.search;
    if(image){
      link.dataset.imageSrc=relative;
      const img=link.querySelector('img');
      if(img)img.src=relative;
    }else{
      link.href=relative;
      if(link.dataset.filePreview)link.dataset.filePreview=relative;
    }
    const endpoint=new URL(url);
    endpoint.pathname=endpoint.pathname.replace(/api\/(?:images\/local|files\/download)$/,'api/files/archive');
    endpoint.search=new URLSearchParams({turn,path}).toString();
    const button=createControl('button',{className:'delivery-keep',ariaLabel:t('Keep copy'),
      title:t('Temporary file. Keep a copy across workstation rebuilds.')});
    link.after(button);
    function saved(){
      button.disabled=true;
      button.ariaLabel=t('Copy kept');
      button.title=t('This link opens the saved version.');
    }
    const check=()=>fetch(endpoint,{method:'HEAD',cache:'no-store'}).then(r=>r.status===200).catch(()=>false);
    button.onclick=async event=>{
      event.preventDefault();
      event.stopPropagation();
      if(!confirm(t('Keep the current file in the original account? Viewers of this conversation can access it after a rebuild. Exclude credentials and temporary-only files.')+'\n\n'+path))return;
      button.disabled=true;
      button.ariaLabel=t('Saving…');
      const response=await fetch(endpoint,{method:'POST',headers:{'content-type':'application/json'},
        body:JSON.stringify({retain:true})}).catch(()=>null);
      if(response?.status===204||await check())return saved();
      button.disabled=false;
      button.ariaLabel=t('Keep copy');
      toast([403,404,413].includes(response?.status)?fileAccessMessage(response):
        t('Copy not confirmed. Refresh to check before retrying.'),5500);
    };
    // Only look up visible links, never POST on render or preview.
    if(typeof IntersectionObserver!=='undefined'){
      const observer=new IntersectionObserver(entries=>{
        if(!entries.some(e=>e.isIntersecting))return;
        observer.disconnect();
        check().then(ok=>{if(ok&&button.isConnected)saved()});
      });
      observer.observe(button);
    }
  }
}
