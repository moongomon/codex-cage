// A full match yields one canonical rule. Never persist an arbitrary prompt
// fragment or turn an example, one-time request or approval into a rule.
export function durableRule(value,cwd){
  if(typeof value!=='string'||value.length>120||/[\r\n]/.test(value))return;
  const s=value.trim().replace(/[。.!！]$/,'').trim();
  const rule=(topic,text,project=false)=>({action:'add',topic,text,
    scope:project?'project':'global',target:project?cwd:''});
  const preference=s.match(/^(?:我(?:一直)?(?:偏好|习惯|更喜欢)|(?:以后|今后|往后)(?:请)?(?:都|默认|始终|一律)|请始终)\s*(.+)$/u);
  if(preference){
    const body=preference[1];
    const language=body.match(/^(?:使用|用)?(中文|简体中文|繁体中文|英语|英文|日语)(?:回答|回复|交流|沟通)?$/);
    if(language)return rule('language','默认用'+language[1].replace('英语','英文')+'回答。');
    const detail=body.match(/^(?:回答|回复)?(?:尽量|保持)?(简洁|简短|详细|精简)(?:的)?(?:回答|回复)?$/);
    if(detail)return rule('detail',detail[1]==='详细'?'默认详细回答。':'默认简洁回答。');
    if(/^(?:回答时)?先给结论(?:再给(?:原因|细节))?$/.test(body))return rule('order','回答先给结论。');
  }
  const en=s.match(/^(?:I prefer |from now on,? always (?:reply|respond) in )(English|Chinese|Japanese)(?: responses)?$/i);
  if(en)return rule('language','默认用'+({english:'英文',chinese:'中文',japanese:'日语'})[en[1].toLowerCase()]+'回答。');
  if(!cwd)return;
  const project=s.match(/^(?:本项目|这个项目|该项目|此项目|本仓库)(?:以后|今后)?(?:统一|默认|始终|一律)(?:使用|采用|用)\s*(bun|pnpm|npm|yarn)(?:\s*管理依赖)?$/i);
  if(project)return rule('packages','本项目统一使用 '+project[1].toLowerCase()+' 管理依赖。',true);
  if(/^(?:本项目|本仓库)(?:以后|今后)?(?:默认只?|只)(?:运行|跑)相关测试$/.test(s))
    return rule('testing','本项目默认只运行相关测试。',true);
}
