// A saved setting may outlive a catalog. Validate its wire format here and
// check support against the actual execution worker before dispatch.
export const validEffort=value=>typeof value==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(value);
export const validModel=value=>typeof value==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/.test(value);

export function roomModels(data){
  const models=new Map();
  for(const item of Array.isArray(data)?data:[]){
    if(!validModel(item?.model)||models.has(item.model))continue;
    const efforts=new Set();
    if(Array.isArray(item.supportedReasoningEfforts)){
      for(const option of item.supportedReasoningEfforts)
        if(validEffort(option?.reasoningEffort))efforts.add(option.reasoningEffort);
    }
    models.set(item.model,{
      model:item.model,displayName:typeof item.displayName==='string'?item.displayName:'',
      isDefault:item.isDefault===true,efforts:[...efforts]
    });
  }
  return [...models.values()];
}

export function memberModel(models,model){
  return model?models.find(m=>m.model===model):models.find(m=>m.isDefault)??models[0];
}

export function supportsMember(data,{model,effort}){
  const selected=memberModel(roomModels(data),model);
  return !!selected&&(!effort||selected.efforts.includes(effort));
}
