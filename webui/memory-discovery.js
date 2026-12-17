// Full sentences only. Only canonical outputs, never free-form fragments, reach storage.
export function discover(value,cwd){
  if(typeof value!=='string'||value.length>160||/[\r\n]/.test(value))return;
  const raw=value.trim().normalize('NFKC').toLowerCase().replace(/[。.!]$/,'').trim();
  const correction=/^(?:我说过了?|已经说过了?|再强调一次|纠正一下|as i said|again)[, ]*/;
  const corrected=+correction.test(raw);
  const s=raw.replace(correction,'').replace(/^(?:请你?(?:麻烦)?|麻烦|please )\s*/,'').replace(/\s+/g,' ')
    .replace(/(?:吧|哦|即可|就好|就行|,? please)$/,'')
    .replace(/^(?:always |by default,? |from now on,? |默认|尽量|以后请|以后|今后)/,'')
    .replace(/(?:作答|答复|回复我|回答我|回我|应答|回应)/g,'回答')
    .replace(/^以(?=简体中文|繁体中文|中文|日语|英语|英文)/,'用')
    .replace(/^((?:回答|回复)时?)请/,'$1')
    .replace(/^请?(?:给我|给出|提供)(?=简洁|简短|详细|详尽)/,'')
    .replace(/^(?:讲|说|解释)得/,'回答得')
    .replace(/^(?:回答|回复)?越(简短|简洁|详细|详尽)越好$/,'回答$1')
    .replace(/^(?:仔细|详细)?展开(?:讲讲|说说|解释)$/,'详细回答')
    .replace(/^先(?:把|将)结论(?:告诉我|说出来|列出来)$/,'先说结论')
    .replace(/^先直接/,'先')
    .replace(/^(?:回答|回复)(?:别|不要)太长$/,'回答简短')
    .replace(/^(?:make|keep) /,'keep ')
    .replace(/\b(?:my|your|the) (answers?|repl(?:y|ies)|responses?)\b/g,'$1')
    .replace(/\b(?:a |an )?(answer|reply|response)$/,(word,noun,offset)=>offset?({answer:'answers',reply:'replies',response:'responses'})[noun]:word);
  const rule=(topic,text,safe=false,project=false)=>{
    if(project&&(!cwd?.startsWith('/')||cwd.length>1024))return;
    return {scope:project?'project':'global',target:project?cwd:'',topic,text,safe:+safe,corrected};
  };
  const lang=s.match(/^(?:(?:回答|回复|答复)(?:时)?(?:使用|用)|(?:使用|用))\s*(简体中文|繁体中文|中文|英语|英文|日语|日文)(?:回答|回复|交流|沟通|回覆|解答)?$/)
    ||s.match(/^(简体中文|繁体中文|中文|英语|英文|日语|日文)(?:回答|回复|交流|沟通|回覆|解答)$/)
    ||s.match(/^(?:(?:answer|reply|respond|write)(?: (?:to )?me)? in |use |(?:(?:i want|write|give) )?(?:answers|responses|replies) in )(english|chinese|japanese)(?: for (?:all )?(?:answers|replies|responses))?$/)
    ||s.match(/^(?:i want |i prefer )?(english|chinese|japanese) (?:answers|replies|responses)$/);
  if(lang)return rule('language','默认用'+({英语:'英文',日文:'日语',english:'英文',chinese:'中文',japanese:'日语'}[lang[1]]||lang[1])+'回答。',true);

  // Separate style from its position in the sentence. Never strip negations,
  // conditions, quoted content or time restrictions.
  const style=s.match(/^(?:回答|回复|答复|回答时|回复时)(?:得|请|尽量|要|保持|能否)?(?:更|再)?(精简|简单|简洁|简短|短|详细|详尽|具体)(?:一点|一些|点|些)?$/)
    ||s.match(/^(精简|简单|简洁|简短|详细|详尽)(?:一点|一些|点|些)?(?:地|的)?(?:回答|回复|答复)?$/)
    ||s.match(/^(?:keep (?:it|(?:your |the )?(?:answers?|responses?|repl(?:y|ies))) |be |(?:answer|reply|respond) (?:more )?)(short|brief|concise|succinct|detailed|thorough)(?:ly)?$/)
    ||s.match(/^(?:(?:give|provide|use|write|i prefer|i want)(?: me)? )?(?:more |a )?(short|brief|concise|succinct|detailed|thorough) (?:answers|replies|responses)$/);
  if(style)return rule('detail',/^(?:详细|详尽|具体|detailed|thorough)$/.test(style[1])?'默认详细回答。':'默认简洁回答。',true);
  if(/^(?:(?:answer|respond|reply|explain) (?:in (?:more |greater )?(?:detail|depth)|with (?:more )?details)|go into (?:more )?detail|give (?:me )?more details)$/.test(s))
    return rule('detail','默认详细回答。',true);
  if(/^(?:(?:回答时|回复时|回答|回复)?先(?:给出?|说|讲|列出|写出?)结论(?:,?再(?:解释|(?:给出?|说|讲)?(?:原因|理由|细节|过程)))?|(?:把|将)?结论(?:放在?|写在?)?(?:最?前面?|开头|优先|先说|先行)|(?:start|lead|begin|open) with (?:the |your )?(?:conclusion|bottom line|answer|result)|(?:(?:give|show|state|present|put|provide|tell me|i want) (?:me )?)?(?:the |your )?(?:conclusion|bottom line|answer|result) (?:first|up front))$/.test(s))
    return rule('order','回答先给结论。',true);
  const pkg=s.match(/^(?:我们(?:一直)?|本项目|本仓库|这个项目|该项目|此项目|这个仓库|项目)(?:一直|都)?(?:使用|采用|用) ?(bun|npm|pnpm|yarn)(?: ?管理依赖)?$/)
    ||s.match(/^(?:we use |(?:this project|this repo) uses |use )(bun|npm|pnpm|yarn)(?: (?:in this project|for dependencies))?$/);
  if(pkg)return rule('packages','本项目统一使用 '+pkg[1]+' 管理依赖。',false,true);
  if(/^(?:(?:修复|修改|改动)(?:代码)?(?:以|之)?后(?:记得|请|要)?(?:做|跑|执行|进行)?完整(?:回测|回归测试|回归|测试)|run (?:the )?full (?:tests|test suite) after changes)$/.test(s))
    return rule('regression','修改后运行完整回归测试。',false,true);
  if(/^(?:(?:以后)?(?:都)?(?:让|由|找个?)(?:子代理|子 ?agent|独立 ?agent) ?(?:独立)?(?:设计测试|验证一下|验证|测试)|(?:have|let) (?:an independent agent|a subagent) (?:design|run) tests)$/.test(s))
    return rule('independent','由独立子代理设计并验证测试。',false,true);
  const os=s.match(/^(?:(?:我的)?(?:工作站|电脑|系统)(?:运行|使用|是|用的是)|my workstation (?:runs|uses)) ?(windows(?: 1[01])?|macos|linux|ubuntu)$/);
  if(os)return rule('workstation','工作站系统为 '+os[1]+'。');
}
