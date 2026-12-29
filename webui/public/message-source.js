// Codex persists clientUserMessageId as clientId on the individual item.
// A shared transcript carries only the source, never the original identifier.
const marker=/^cage-supervisor-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const supervisorMessageId=()=>'cage-supervisor-'+crypto.randomUUID();
export const supervisorId=id=>typeof id==='string'&&marker.test(id);
export const isSupervisorMessage=item=>item?.type==='userMessage'&&
  (item.sharedHistory===true?item.cageSource==='supervisor':supervisorId(item.clientId));

export function supervisorLabel(){
  const label=document.createElement('span');
  label.textContent='Supervisor';
  return label;
}

export function markSupervisor(article){
  if(article.classList.contains('supervisor-turn'))return;
  article.classList.add('supervisor-turn');
  article.setAttribute('aria-label','Supervisor');
  const label=supervisorLabel();
  label.className='supervisor-label';
  article.querySelector('.user-bubble').prepend(label);
}
