import {startAdmin} from './runtime.mjs';
import {action,field} from './protocol.mjs';
import {configuration,telemetryStatus,countToday,iso,publicError,automation} from './adapter-kit.mjs';
import {summarizeMeeting} from './collector.mjs';
import {parseLink,sourceKey} from '../links.ts';
import {parseModelContent} from '../extract.ts';
import {resolveBriefReport} from '../brief.ts';
import {resolveReport} from '../resolve.ts';
import {plainReportParts} from '../cards.ts';
import {compareWithExpected,parseExpected,uncitedSegments,withColumns} from '../evaluate.ts';
export function startMeetingConsole({c,store,gateway,engine,generate}){
 const rows=()=>Object.values(store.state.jobs).filter(j=>j.privateReply);
 const self=()=>{
  const actor=process.env.CONSOLE_SELF_OPEN_ID||(c.operators.length===1?c.operators[0]:null);
  const record=rows().filter(j=>j.actorId===actor&&j.sourceChatId&&j.sourceChatId!==j.chatId).sort((a,b)=>b.createdAt-a.createdAt)[0];
  return actor&&c.operators.includes(actor)&&record?{actorId:actor,sourceChatId:record.sourceChatId}:null;
 };
 const fields={meetingUrl:field('会议文档链接'),weeklyUrl:field('周会表链接')};
 const adapter={...configuration('meeting',{LLM_TIMEOUT_MS:c.llmTimeoutMs,MAX_SOURCE_CHARS:c.maxSourceChars}),
  status:async()=>{const h=summarizeMeeting(store.state,true);return telemetryStatus({directory:c.dataDir,pending:h.pending,attention:h.attention,todayCompleted:countToday(rows(),j=>j.status==='sent'&&j.outcome==='report'&&j.completedAt),model:c.model,headline:c.privateReplyOnly?'会议纪要 · 仅本人私聊':'当前模式不允许操作台发送',detail:'原文依据校验 · 保留待确认统筹'});},
  automations:async()=>[automation('meeting','会后事项','event','授权操作人私聊提交会议',c.model),automation('evaluation','离线评估','manual','不使用人工修正 · 不发飞书',c.model)],
  runs:async limit=>rows().sort((a,b)=>b.createdAt-a.createdAt).slice(0,limit).map(j=>({id:j.id,agentId:'meeting',title:j.consoleSubmission?'操作台会议':'会议纪要',source:j.consoleSubmission?'操作台':'飞书',state:j.status==='sent'?'ok':['failed','uncertain'].includes(j.status)?'warn':'run',createdAt:iso(j.createdAt),finishedAt:j.completedAt?iso(j.completedAt):null})),
  resources:async()=>({selfVerified:!!self(),pendingCoordinators:rows().filter(j=>j.status==='sent').flatMap(j=>j.parts.filter(p=>/待确认/.test(p.card?.text||'')).map(()=>({id:j.id,title:'会议结果中有待确认统筹',createdAt:iso(j.createdAt)}))).slice(-20)}),
  actions:async()=>[
   action('process','处理会议',fields,{description:'只预览不写入正式任务；正式结果只发给已核验的本人私聊，保留原纯文本格式。'}),
   action('evaluate','运行离线评估',{...fields,expectedText:field('人工对照文本（可选）','string',{maxLength:100000}),responseJson:field('重放模型 JSON（可选）','string',{maxLength:200000})},{description:'复用原离线评估逻辑，不应用人工修正，不发送。未提供模型 JSON 时会调用一次现有模型。'})
  ],
  execute:async(name,args,ctx)=>{
   const m=parseLink(args.meetingUrl),w=parseLink(args.weeklyUrl);if(!m||!w||w.kind==='minutes')publicError('请提供有效的会议链接与周会表链接');
   if(name==='process'&&!args.preview){
    const owner=self();if(!c.privateReplyOnly||c.messageFormat!=='text'||!owner)publicError('尚未核验本人私聊。请由配置的操作人先私聊机器人，再重试');
    const [meeting,weekly]=await Promise.all([gateway.resolve(m),gateway.resolve(w)]);
    const id=engine.submitConsole({meeting,weekly,chatId:c.privateTargetChatId,...owner,requestId:ctx.requestId});ctx.progress('处理会议','原持久化任务引擎 · 私聊纯文本');
    for(let n=0;n<1800;n++){await engine.tick();const j=store.state.jobs[id];if(j.status==='sent')return {text:j.parts.map(p=>p.card.text||'').join('\n\n')};if(['failed','uncertain'].includes(j.status))publicError('会议任务失败或投递需要核验，请查看原任务');await new Promise(r=>setTimeout(r,1000));}
    publicError('服务器仍在处理，请稍后查看运行记录');
   }
   ctx.progress('读取会议与周会表');const [meeting,rawWeekly,members]=await Promise.all([gateway.read(m),gateway.read(w),gateway.members(c.privateTargetChatId)]);const weekly=withColumns(rawWeekly);
   ctx.progress(name==='evaluate'?'离线提取评估':'生成预览','不发送、不写入正式状态');
   const extraction=args.responseJson?parseModelContent(args.responseJson):await generate(meeting,weekly,members,{useOperatorReview:name!=='evaluate',writeDiagnostics:false});
   const report=(extraction.briefs?resolveBriefReport:resolveReport)(extraction,meeting,weekly,members);const text=plainReportParts(report,false,false).map(p=>p.card.text).join('\n\n');
   if(name!=='evaluate')return {text};
   const expected=args.expectedText?parseExpected(args.expectedText):[];const comparison=expected.length?compareWithExpected(report,expected):null;
   return {text:text+'\n\n【离线评估】\n'+JSON.stringify({paragraphs:report.briefs?.length??report.actions.length,uncitedSegments:uncitedSegments(extraction,meeting).length,comparison},null,2)};
  }
 };
 try{return startAdmin({id:'meeting',adapter,directory:c.dataDir+'/console',env:{...process.env,DEEPSEEK_API_KEY:c.apiKey,FEISHU_APP_SECRET:c.appSecret}});}catch{console.error('console_admin_start_failed');return null;}
}
