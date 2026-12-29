// Follow the displayed heading, including plugin updates and language changes.
// Only read the name, never the project path or the rest of the top bar.
export function watchTabTitle(threadTitle,paneHeading,host){
  const doc=threadTitle.ownerDocument;
  const brand=host?host+' Codex Cage':'Codex Cage';
  function sync(){
    // An empty pane must not reveal the conversation hidden behind it.
    const name=(paneHeading()??threadTitle).textContent.trim();
    const title=name?name+' — '+brand:brand;
    if(doc.title!==title)doc.title=title;
  }
  new doc.defaultView.MutationObserver(sync).observe(threadTitle.parentElement,{
    childList:true,characterData:true,subtree:true
  });
  sync();
}
