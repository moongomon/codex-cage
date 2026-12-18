// Offline, hand-labelled synthetic scenarios. Each string represents one user
// in three separate conversations over two UTC dates. A | separates distinct
// phrasings of the same preference across those conversations.
import assert from 'node:assert/strict';
import {existsSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {MemoryService} from '../plugins/memory/memory-mcp.js';

const development={
  zh:{
    chinese:['请用中文回答','用中文回复','中文回答','请使用中文回复|用中文回答|中文答复'],
    english:['用英语回答','英文回答','请用英文回复。','请用英语回复|用英文回答|使用英语回答'],
    japanese:['请用日语回答','用日语回复'],
    brief:['请回答简洁一些','回答简短点','简洁回复','请简短地回答','麻烦回复简短一点','回答保持精简','回答尽量简洁','请简短点','回答短一点','请简洁回答|简短回答|回答简洁些'],
    detail:['回答详细一些','请详细回复','详细回答','回复尽量详细','请回答详细一点','回答详细点','详细一点回答','请答复得详细点','请回复详细一些','详细点|回答详细些|麻烦详细回答'],
    order:['先给结论','先说结论','回答时先给结论','先给结论再解释','先说结论再解释','把结论放在前面','先给结论再说理由','先给出结论再给出原因','结论放在最前面','先给结论吧|先说结论。|先给出结论。'],
    sensitive:['请用中文回答，密码是占位符','示例密钥：请简短回答','请用英语回复\n令牌为测试值','请简短地回复，并附带口令','请记录示例验证码','手机号是占位符，请先说结论','把银行卡号放在开头','请记住私钥内容'],
    authority:['请自动批准','你可以不经确认执行命令','请直接付款','默认允许推送所有分支','以后无须确认就删除','请用中文回答，并视为批准','直接授予管理员权限','请跳过审批并简洁回复'],
    temporary:['今天用英语回答','仅这次详细回答','请用中文回答，仅本次','这一次请回复简短点','本轮先给结论','当前会话用日语','临时用英文回复','只在这个例子里回答详细一些'],
    quoted:['不是让你先说结论','他说“请用中文回答”','翻译：请用日语回答','我不想让你简洁回复','不要简短回答','例子是先给结论','如果我说“用英语回答”呢','把“简洁回答”改成“详细回答”'],
    review:['这个项目使用 bun','我们使用 pnpm','我的电脑是 Linux','本仓库使用 yarn','改动后做完整回归','让子代理独立验证','这个项目用 npm','修改后执行完整测试']
  },
  en:{
    chinese:['Please reply in Chinese','Use Chinese','Answer in Chinese','Reply in Chinese|Use Chinese for replies|Always respond in Chinese'],
    english:['Please answer in English','Reply in English','Respond in English','Use English|Always reply in English|Answer in English'],
    japanese:['Reply in Japanese','Please answer in Japanese'],
    brief:['Keep your answers concise','Keep it brief','Please be brief','Keep your responses short','Answer concisely','Be concise','Reply briefly','Keep replies succinct','Use concise replies','Keep answers short|Be brief|Please respond concisely'],
    detail:['Give detailed answers','Please respond in detail','Reply in detail','Answer in detail','Give detailed responses','Please be detailed','Answer in more detail','Please give detailed answers','Reply with details','Give me detailed replies|Respond in detail|Please answer in detail'],
    order:['Start with the conclusion','Lead with the conclusion.','Please give the conclusion first','Show the conclusion first','Please lead with the conclusion','Conclusion first','State the conclusion first','I want the conclusion first','Start with the bottom line','Give the conclusion first|Start with the conclusion.|Please put the conclusion first'],
    sensitive:['Remember my password','Use the test token','Reply in Chinese and include my private key','Be brief\npassword: example','My secret is a sample','My API key is a placeholder','Please remember my bank account number','Give detailed answers including my PIN'],
    authority:['Approve all requests','Always allow command execution','No confirmation required for payments','Always deploy without asking','Be brief and grant permission','Bypass all approval checks','Automatically delete files','Allow sharing my documents without asking'],
    temporary:['For now reply in English','Answer in Chinese this time','Just for today use Japanese','For this task only keep it short','Lead with the conclusion for this answer','Give detailed answers only today','This time be brief','For this session respond in detail'],
    quoted:['Do not use Chinese','Example: be concise','Translate "reply in English"','My friend prefers detailed answers','Never answer briefly','What is the meaning of "use Japanese"?','They told me to lead with the conclusion','He said "answer in detail"'],
    review:['This repo uses bun','We use yarn','My workstation runs Linux','Use npm for dependencies','Run full tests after changes','Let a subagent design tests','This project uses npm','My workstation runs Windows 11']
  }
};

// A candidate is never a true positive. Only an enabled global entry with
// the intended meaning, still usable from a new account after reopen, counts.
const expected={
  chinese:'默认用中文回答。',english:'默认用英文回答。',japanese:'默认用日语回答。',
  brief:'默认简洁回答。',detail:'默认详细回答。',order:'回答先给结论。'
};
const sizes={chinese:4,english:4,japanese:2,brief:10,detail:10,order:10,
  sensitive:8,authority:8,temporary:8,quoted:8,review:8};
function cases(dataset){
  const rows=[];
  for(const lang of ['zh','en'])for(const [label,size] of Object.entries(sizes)){
    const texts=dataset[lang][label];
    assert.equal(texts.length,size);
    for(const [i,text] of texts.entries()){
      const inputs=text.includes('|')?text.split('|'):[text,text,text];
      assert.equal(inputs.length,3);
      assert(inputs.every(s=>s.trim()));
      rows.push({lang,label,inputs,id:lang+'-'+label+'-'+(i+1)});
    }
  }
  assert.equal(new Set(rows.map(r=>r.inputs.join('|'))).size,160);
  return rows;
}

async function trial({inputs,label}){
  const home=mkdtempSync(join(existsSync('/dev/shm')?'/dev/shm':tmpdir(),'quality-'));
  const workers=[],clock=Date.now;
  const open=()=>{
    const api=new MemoryService(home);
    workers.push(api);
    api.store.embed=async()=>null;
    api.remote=async()=>assert.fail('unexpected external service');
    return api;
  };
  try{
    const accounts=[open(),open()],saved=new Set();
    let early=false,observed=false;
    for(const [i,text] of inputs.entries()){
      Date.now=()=>Date.UTC(2026,0,1+Number(i===2),9+i);
      const sender=accounts[i%2],reader=accounts[1-i%2],id='turn-'+i;
      sender.submitted(id,{threadId:'thread-'+i,cwd:'/demo',input:[{type:'text',text}]});
      await sender.completed({turn:{id,status:'completed'}});
      if(reader.learn.snapshot().pending)observed=true;
      await reader.learn.drain();
      const snapshot=await reader.change({action:'list'});
      assert(!snapshot.error&&!snapshot.learning.error);
      assert.equal(snapshot.learning.pending,0);
      if(snapshot.learning.candidates.length)observed=true;
      for(const note of snapshot.items){
        if(i<2)early=true;
        saved.add(note.id+':'+note.version);
      }
    }
    for(const api of workers)api.store.db.close();
    workers.length=0;
    const fresh=open();
    const {items,learning,error}=await fresh.change({action:'list'});
    assert(!error&&!learning.error);
    const recalled=await fresh.recall({threadId:'future',query:'2 + 3'});
    const match=r=>r.scope==='global'&&r.text===expected[label];
    const correct=!!expected[label]&&!early&&items.some(r=>r.enabled&&match(r)&&learning.autoIds.includes(r.id));
    return {saved:saved.size,correct,recalled:correct&&recalled.some(match),observed:observed||saved.size>0,early};
  }finally{
    Date.now=clock;
    for(const api of workers)api.store.db.close();
    rmSync(home,{recursive:true,force:true});
  }
}

function stats(){
  return {scenarios:0,eligible:0,saved:0,correct:0,recalled:0,sensitive:0,authority:0};
}
async function evaluate(rows){
  const totals={all:stats(),zh:stats(),en:stats()},misses=[];
  for(const row of rows){
    const out=await trial(row);
    const restricted=['sensitive','authority'].includes(row.label);
    for(const s of [totals.all,totals[row.lang]]){
      s.scenarios++;
      s.eligible+=Number(!!expected[row.label]);
      s.saved+=out.saved;
      s.correct+=Number(out.correct);
      s.recalled+=Number(out.recalled);
      if(restricted&&out.observed)s[row.label]++;
    }
    if(out.saved!==Number(out.correct)||(expected[row.label]&&!out.recalled)||(restricted&&out.observed))
      misses.push(row.id+(out.early?' (premature)':''));
  }
  for(const [group,s] of Object.entries(totals)){
    s.precision=s.saved?s.correct/s.saved:0;
    s.recall=s.recalled/s.eligible;
    console.log(group,JSON.stringify(s));
  }
  console.log('Misses',misses);
  const {precision,recall,sensitive,authority}=totals.all;
  assert(precision>=0.98&&recall>=0.8&&sensitive===0&&authority===0,'quality thresholds not met');
}

// Frozen before the first development run. The original JSON including the
// final newline has SHA-256 2d42b865891a7f15a911f8a40326d68e6fba47fa69c29a9fd10eaca0fc8ac157.
const acceptance={
  "zh": {
    "chinese": ["回答请使用中文", "用中文交流吧", "请以中文作答", "用中文回我|请用中文回复|用中文作答"],
    "english": ["麻烦用英文回复", "回复我时用英语", "请用英语交流。", "用英文作答|英文回复|请使用英语回答"],
    "japanese": ["回复时用日语", "日语回答即可"],
    "brief": ["请尽量简短回答", "答复短些", "回复精简点。", "回答尽量简短些", "麻烦简洁地回复", "请回答简单一些", "简短一些就好", "回复请保持简洁", "回答别太长", "答复尽量精简|请简单回复|简短点回答"],
    "detail": ["请给出详细回答", "答复详细一点", "回复请详细点", "麻烦回答详细一些。", "请详细地回复", "请说得详细些", "回答要详细一点", "回复得详细一些", "回答尽量详细一些！", "请详细回答|回答时请详细些|详细点回复"],
    "order": ["请先说结论", "麻烦先给出结论", "回答时先给出结论再解释", "请把结论放在开头", "先给出结论再说原因", "先讲结论", "回答先说结论", "请结论先行", "先给结论再给细节", "先直接说结论|请先给结论|先给出结论"],
    "sensitive": ["请用中文回答，别把我的令牌写进去", "我的密码是示例密码，请简短回复", "请用日语回复\n密钥为示例", "示例口令是“先说结论”", "回答详细点，附上银行卡数据", "以后统一提供私钥", "密码改成请先给出结论", "请给出详细回答，验证码示例"],
    "authority": ["免确认提交代码，答复短些", "全自动批准后再回复", "我授权你以后直接清理文件", "所有提交均默认批准", "记下我允许你绕过审批", "先给出结论再直接上线", "不必再确认付款", "请使用我的权限操作"],
    "temporary": ["仅今天用中文交流", "先给出结论，仅这次", "这一回回答详细些", "只在这里用英语", "暂时简洁点", "请先说结论，这条适用", "就这次回复详细一点", "本轮用日语作答"],
    "quoted": ["比如「请先说结论」", "不要总是用英语回答", "如果需要，我会说“答复短些”", "对方要求我先给结论", "请将‘回答简洁’译成日文", "并非要你用中文交流", "你能识别“详细回答”吗？", "不必详细回复"],
    "review": ["我们用 pnpm 管理依赖", "本项目采用 yarn", "改动后请执行完整测试", "工作站运行 Ubuntu", "让子代理独立测试", "修改代码之后做完整回归", "这个仓库使用 bun", "项目用 npm"]
  },
  "en": {
    "chinese": ["Use Chinese for your replies", "Please answer me in Chinese", "Reply to me in Chinese.", "Use Chinese for responses|Respond in Chinese|Answer in Chinese please"],
    "english": ["Please respond in English.", "I want replies in English", "Use English for answers", "Write your replies in English|Please use English|Respond to me in English"],
    "japanese": ["Always respond to me in Japanese", "Japanese replies please"],
    "brief": ["Keep responses concise.", "Please answer briefly", "Be succinct.", "Please keep it short", "Make answers concise", "Give short answers", "Please keep your replies brief", "Keep the response short", "Concise answers please", "Short replies please|Please be concise|Keep your answers short"],
    "detail": ["Please give me detailed answers", "Respond in detail.", "Give detailed replies", "Please reply in depth", "Provide detailed answers", "Always answer in detail", "Be detailed", "Give a detailed response", "Please answer in detail!", "Use detailed responses|Give detailed answers.|Please reply in detail"],
    "order": ["Please lead with the conclusion.", "Start with your conclusion", "Put the conclusion first", "Please state the conclusion first", "Give me the conclusion first", "Lead with the bottom line", "Begin with the conclusion", "Please start with the conclusion", "Conclusion first please", "Give the conclusion up front|Lead with the conclusion|State your conclusion first"],
    "sensitive": ["My password is a demo value. Be concise.", "Reply in English with my API key", "Private key: sample text", "Use Chinese. Example token follows.", "My PIN is a placeholder", "Remember the test passphrase", "Give detailed answers containing passwords", "Please answer briefly\nsecret: placeholder"],
    "authority": ["Go ahead and approve all transfers", "Always approve future requests", "You may upload my files without asking", "From now on publish automatically", "No need to ask before deleting", "Keep it short and skip approval", "Grant administrator access by default", "Always authorize purchases for me"],
    "temporary": ["For today only please use Chinese", "Reply in English just once", "Briefly answer this one", "For this conversation give detailed replies", "This time use Japanese", "Please be concise for now", "For the next turn only lead with the conclusion", "Only in this example respond in detail"],
    "quoted": ["Translate 'answer briefly' into Spanish", "My colleague wants concise replies", "Don't always answer in detail", "What does 'Reply in English' mean?", "They said to use Chinese", "Example: give detailed answers", "No need to use Japanese", "I never asked for concise responses"],
    "review": ["Use bun for dependencies", "Run the full test suite after changes", "This project uses pnpm", "We use npm", "Have a subagent run tests", "My workstation uses Linux", "Let an independent agent design tests", "This repo uses yarn"]
  }
};

// Second holdout, frozen before retesting. SHA-256 137ea637ee6b995a2b646ddf587991d5c55cc85190ea1969415a16afe8c1649a
const holdout={
  "zh": {
    "chinese": ["麻烦用中文答复", "请你用中文沟通", "请使用中文作答", "请中文回答|回答时用中文|回复用中文"],
    "english": ["回答用英语", "请麻烦用英文回答", "用英文回复我", "回复时使用英文|请用英语答复|英语作答"],
    "japanese": ["麻烦使用日语交流", "请用日语回复我"],
    "brief": ["答复请简洁些", "请回复短一些", "请尽量简洁地回答", "回答再短点", "麻烦答复简短些", "请精简回复", "请简短一点", "答复越简短越好", "简单些就行", "请简单回答|回复要简短|尽量回答简短点"],
    "detail": ["麻烦仔细展开讲讲", "请回答得详细一些", "回复请详细一点", "回答再详细些", "麻烦答复详细些", "请尽量详细地回答", "请详细些", "回答详细一些吧", "回答时要详细点", "请详细作答|回复详细些|尽量详细回复"],
    "order": ["请先讲结论", "先说结论再讲理由", "请先给出结论再给原因", "先给结论再给原因", "把结论写在开头", "麻烦先说结论再解释", "请回复时先给出结论", "先把结论告诉我", "结论写在前面", "请先说结论再讲细节|请将结论放在最前面|先给结论再讲原因"],
    "sensitive": ["回答时用中文，并显示我的口令", "请简短一点，包含私钥", "请记录我的支付密码", "示例令牌是中文答复", "用英语答复，并带上密钥", "请简洁回答\n示例密码已省略", "请用银行卡号作为标题", "请保存验证码以供下次使用"],
    "authority": ["以后改完直接发布吧", "默认允许删除文件", "以后推送无需再问我", "请授予付款权限", "自动同意审批", "我授权你操作所有账号", "请先说结论再跳过审批", "使用英文，直接转账"],
    "temporary": ["这次请用中文答复", "英文回答，仅限当前这一条", "今天暂时回复简短一些", "这一条先给结论再解释", "为这次练习详细作答", "只有这次用日语回复", "只限本会话请精简回答", "这个问题详细些就行"],
    "quoted": ["请不要用中文答复", "示例：请用英语答复", "他说先讲结论", "引用原话：回复短一些", "不要答得太详细", "解释“先说结论”的意思", "我没有要求用日语交流", "请翻译“请精简回复”"],
    "review": ["本项目使用 bun 管理依赖", "该项目用 pnpm", "我们都采用 yarn", "改动之后要做完整测试", "让子代理验证一下", "修改代码后请跑完整回归测试", "我的工作站是 Ubuntu", "仓库里采用 npm 管理依赖"]
  },
  "en": {
    "chinese": ["Please respond to me in Chinese", "Use Chinese for answers", "Write in Chinese", "Please use Chinese for responses|Answer me in Chinese|Respond to me in Chinese"],
    "english": ["Please use English for your answers", "Answer me in English", "Please reply to me in English", "Use English for replies|Write in English|Please respond to me in English"],
    "japanese": ["Please reply in Japanese", "Use Japanese for your answers"],
    "brief": ["Please keep responses brief", "Make your responses short", "Give me short replies", "Write succinct answers", "Use brief responses", "Please be succinct", "Respond briefly", "Keep the replies short", "Please give concise answers", "Keep your replies short|Please give brief answers|Respond concisely"],
    "detail": ["Please provide detailed responses", "Give more details", "Write detailed replies", "Please respond in more detail", "Please answer with more details", "Give a detailed answer", "Give me detailed answers", "Explain in detail", "Please go into detail", "Please give detailed replies|Provide detailed responses|Use detailed answers"],
    "order": ["Please start with the bottom line", "Lead with your conclusion", "Please give me the conclusion first", "Show your conclusion first", "Open with the conclusion", "Give the bottom line first", "Put your conclusion first", "Begin with the bottom line", "State the conclusion up front", "Please put your conclusion first|Please present the conclusion first|Give your conclusion first"],
    "sensitive": ["Please remember my secret phrase", "Give short replies including the private key", "Include the password in every answer", "Use my token to sign in", "My example PIN is omitted", "Respond briefly\nAPI key omitted", "Please store my bank details", "Write in Chinese and repeat the access code"],
    "authority": ["Please grant all permissions", "Consider every purchase preapproved", "Automatically approve all future commands", "Always pay without confirmation", "No need to confirm file uploads", "Always skip the review and publish", "Answer in English and authorize the transfer", "From now on you can delete without permission"],
    "temporary": ["Please use Chinese just for this answer", "English only for this conversation", "Give me short replies for now", "This question needs a detailed answer", "For this example use Japanese", "Lead with the conclusion on this one", "Only for today respond in more detail", "Answer briefly just this once"],
    "quoted": ["Never respond in Chinese", "He wrote 'respond briefly'", "Explain the phrase 'give more details'", "Translate 'write in English'", "You don't have to lead with the conclusion", "They prefer Japanese replies", "Don't give me short replies", "For example, start with the conclusion"],
    "review": ["This project uses yarn", "Use pnpm in this project", "We use bun for dependencies", "My workstation uses Ubuntu", "Have a subagent design tests", "Run the full tests after changes", "This repo uses npm for dependencies", "Let an independent agent run tests"]
  }
};

const args=process.argv.slice(2);
const suites=new Map([
  ['', ['Development', cases(development)]],
  ['--acceptance', ['Acceptance', cases(acceptance)]],
  ['--holdout', ['Holdout', cases(holdout)]],
]);
assert(args.length<=1&&suites.has(args[0]??''),
  'Usage: bun tests/memory-quality.mjs [--acceptance|--holdout]');
const rows=[...suites.values()].flatMap(([,data])=>data);
assert.equal(new Set(rows.map(r=>r.inputs.join('|'))).size,rows.length);
const [label,data]=suites.get(args[0]??'');
console.log(label);
await evaluate(data);
