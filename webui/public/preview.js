// Optional development-only bridge. Bundle with the WebUI origin pinned at download time.
import html2canvas from 'html2canvas';

const host = document.currentScript?.dataset.codexOrigin;
if (host && parent !== window) {
  const errors=[];
  window.addEventListener('error',event=>{
    errors.push({message:String(event.message||'资源加载失败').slice(0,240),line:event.lineno});
    if(errors.length>30)errors.shift();
  });
  window.addEventListener('message', async event => {
    if (event.source !== parent || event.origin !== host) return;
    const { type, id, x, y } = event.data || {};
    const reply = data => parent.postMessage({ type: 'preview-result', id, ...data }, host);
    if(type==='preview-debug'){
      const resources=performance.getEntriesByType('resource').slice(-40).map(entry=>{
        let path;
        try{path=new URL(entry.name).pathname.slice(0,180)}catch{path='unknown'}
        return {path,type:entry.initiatorType,ms:Math.round(entry.duration),status:entry.responseStatus};
      });
      return reply({report:{viewport:[innerWidth,innerHeight],errors,resources}});
    }
    if (type === 'preview-ping') return reply({ ready: true });
    if (type === 'preview-pick') {
      const el = document.elementFromPoint(x * innerWidth, y * innerHeight);
      if (!el) return reply({});
      const target = el.closest('button,a,label,input,select,textarea,[role=button]') || el;
      const r = target.getBoundingClientRect();
      const selector = target.id ? '#' + CSS.escape(target.id) :
        target.localName + [...target.classList].slice(0, 3).map(c => '.' + CSS.escape(c)).join('');
      return reply({ selector, rect: [r.x / innerWidth, r.y / innerHeight, r.width / innerWidth, r.height / innerHeight] });
    }
    if (type !== 'preview-snapshot') return;
    try {
      const canvas = await html2canvas(document.documentElement, {
        width: innerWidth, height: innerHeight, x: scrollX, y: scrollY,
        scale: Math.min(2, devicePixelRatio, 2400 / Math.max(innerWidth, innerHeight)),
        logging: false, imageTimeout: 2500, useCORS: true,
        onclone(doc) {
          doc.querySelectorAll('input[type=password]').forEach(input => { input.value = ''; });
        },
      });
      reply({ png: canvas.toDataURL(), path: location.pathname });
    } catch { reply({}); }
  });
}
