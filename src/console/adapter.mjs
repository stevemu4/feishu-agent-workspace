import {startAdmin,load} from './runtime.mjs';
import {action,field} from './protocol.mjs';
import {configuration,telemetryStatus,countToday,iso,publicError,automation} from './adapter-kit.mjs';
import {withProjectMutation} from '../core/projectMutationQueue.ts';
export function startProjectConsole({config,store,archive,runner}){
 const projects=()=>store.listActiveProjects();
 const adapter={countConsoleCompletion:()=>true,...configuration('project',{DAILY_SUMMARY_TIME:config.dailySummaryTime,REMINDER_SCANNER_ENABLED:config.reminderScannerEnabled,MENTION_RESPONSE_REMINDER_ENABLED:config.mentionResponseReminderEnabled,LLM_TIMEOUT_MS:config.llmTimeoutMs}),
  status:async()=>{const p=await projects();const a=load(config.dailySummaryArchiveFile,{dailySummaryRuns:{}});const rows=Object.values(a.dailySummaryRuns||{});const retries=load('data/daily-summary-retries.json',{entries:[]}).entries;const pending=retries.filter(([,v])=>v.count<3&&v.nextAt>Date.now()).length;const attention=retries.filter(([key,v])=>(key.endsWith(':'+new Date().toLocaleDateString('en-CA',{timeZone:'Asia/Shanghai'}))&&v.count>=3)||(v.delivery&&Date.now()-v.delivery.startedAt>=50*60000)).length;return telemetryStatus({pending,attention,model:config.deepseekModel,todayCompleted:countToday(rows,j=>j.completedAt&&j.messageCount>0&&j.completedAt),headline:`${config.dailySummaryTime} 跑晚间汇总`,detail:`在管 ${p.length} 个项目群 · 手动汇总不占用定时任务`});},
  automations:async()=>[automation('commands','群内指令','event','群内 @ 机器人',config.deepseekModel),automation('reminders','节点提醒','schedule',config.reminderScannerEnabled?`每 ${config.reminderScanIntervalMinutes} 分钟检查`:'已暂停'),automation('summary','晚间汇总','schedule',config.dailySummaryEnabled?`每天 ${config.dailySummaryTime}`:'已暂停',config.deepseekModel),automation('mention','未回复提醒','schedule',config.mentionResponseReminderEnabled?`提及后 ${config.mentionResponseTimeoutHours} 小时`:'已暂停')],
  resources:async()=>({projects:(await projects()).map(p=>({id:p.id,name:p.name,groupName:p.groupName||p.name,owner:p.ownerId,table:p.external?.bitableUrl||'',remindersPaused:!!p.consoleRemindersPaused,active:p.active}))}),
  actions:async()=>{const p=await projects();const projectId=field('项目','string',{enum:p.map(p=>p.id),enumLabels:Object.fromEntries(p.map(p=>[p.id,p.groupName||p.name]))});return [action('summary','跑一次汇总',{projectId},{available:!!runner,unavailableReason:runner?undefined:'汇总模型或定时汇总能力未配置',description:'临时汇总不占用晚间任务。正式执行沿用原流程，可能按原规则更新项目表和待确认中心；预览不写入。'}),action('pause','暂停项目提醒',{projectId},{preview:false,description:'暂停节点提醒和未回复提醒，继续归档消息和晚间汇总。'}),action('resume','恢复项目提醒',{projectId},{preview:false,description:'恢复后按原有到期规则检查提醒。'})];},
  runs:async limit=>{const a=load(config.dailySummaryArchiveFile,{dailySummaryRuns:{}});return Object.entries(a.dailySummaryRuns||{}).slice(-limit).reverse().map(([id,r])=>({id,agentId:'project',title:r.messageCount?'晚间汇总':'无新消息 · 静默跳过',source:'定时',state:'ok',createdAt:iso(r.completedAt),finishedAt:iso(r.completedAt)}));},
  execute:async(name,args,ctx)=>{
   const p=(await projects()).find(p=>p.id===args.projectId);if(!p)publicError('项目不存在或已停用');
   if(name==='summary'){if(!runner)publicError('汇总功能未配置');ctx.progress('读取项目消息',p.groupName||p.name);const result=await runner.runManual(p.id,{preview:args.preview,requestId:ctx.requestId});ctx.progress(args.preview?'生成预览':'正式汇总完成',args.preview?'没有发送或写表':'晚间任务仍保留');return {text:result.text||result.status};}
   if(args.preview) return {text:`将${name==='pause'?'暂停':'恢复'} ${p.name} 的提醒`};
   return withProjectMutation(p.id,async()=>{const current=await store.getProject(p.id);if(!current?.active||current.chatId!==p.chatId)publicError('项目绑定已变化');current.consoleRemindersPaused=name==='pause';await store.updateProject(current);return {text:`已${name==='pause'?'暂停':'恢复'}项目提醒`};});
  }
 };
 try{return startAdmin({id:'project',adapter});}catch{console.error('console_admin_start_failed');return null;}
}
