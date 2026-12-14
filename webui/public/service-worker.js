// Keep account-specific responses out of shared browser caches.
self.addEventListener('fetch',event=>{
  if(event.request.mode!=='navigate'||new URL(event.request.url).origin!==self.location.origin)return;
  event.respondWith(fetch(event.request).catch(()=>new Response(
    '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Codex Cage</title><h1>暂时无法连接工作站</h1><p>请检查网络，然后重新打开会话。</p><a href="/">重新连接</a>',
    {headers:{'Content-Type':'text/html;charset=utf-8','Cache-Control':'no-store'}}
  )));
});
self.addEventListener('notificationclick',event=>{
  event.notification.close();
  event.waitUntil(self.clients.openWindow('/'));
});
