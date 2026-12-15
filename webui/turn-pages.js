export async function turnPage(request,params){
  try{return await request('thread/turns/list',params)}
  catch(error){
    if(!params.cursor&&/not materialized yet.*before first user message/i.test(error.message))return {data:[],nextCursor:null};
    throw error;
  }
}

export async function recentThread(request,threadId){
  const {thread,readState}=await request('thread/read',{threadId,includeTurns:false});
  const page=await turnPage(request,{threadId,limit:20,sortDirection:'desc',itemsView:'full'});
  return {readState,thread:{...thread,turns:page.data.slice().reverse(),olderCursor:page.nextCursor}};
}

export async function alreadySent(request,threadId,id){
  let cursor;
  const seen=new Set();
  do{
    const page=await turnPage(request,{threadId,cursor,limit:20,sortDirection:'desc',itemsView:'full'});
    if(page.data.some(turn=>turn.items.some(item=>item.type==='userMessage'&&item.clientId===id)))return true;
    cursor=page.nextCursor;
    if(cursor&&seen.has(cursor))throw Error('分页游标重复');
    seen.add(cursor);
  }while(cursor);
  return false;
}
