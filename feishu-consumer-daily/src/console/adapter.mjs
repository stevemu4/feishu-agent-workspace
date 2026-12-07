import path from 'node:path';
import {startAdmin} from './runtime.mjs';
import {action,field,yesterday,day} from './protocol.mjs';
import {configuration,countToday,iso,publicError,onceDelivery,automation} from './adapter-kit.mjs';
import {consumerHealth} from './collector.mjs';
import {healthSnapshot} from '../health.js';
export function startConsumerConsole({env,getDailyReport,runManagedReport,deliveryLedger,sendReportToRecipient}){
 const rows=()=>Object.entries(deliveryLedger.load().jobs).filter(([,j])=>j.kind==='daily');
 const settings=configuration('consumer',{DAILY_REPORT_HOUR:env.dailyReportHour,DAILY_REPORT_MINUTE:env.dailyReportMinute});
 const adapter={...settings,countConsoleCompletion:r=>r.preview||r.action==='resend',
  status:async()=>{const all=rows().map(([,r])=>r),h=healthSnapshot({jobs:all}),health=consumerHealth(true,h);return {state:health.health==='healthy'?'ok':'warn',connection:health.connection,pending:all.filter(j=>!['sent','expired','needs_review'].includes(j.status)).length,todayCompleted:countToday(all,j=>j.status==='sent'&&j.deliveredAt),model:env.llmModel,uptimeSeconds:h.uptimeSeconds,headline:h.ok?'消费日报待命':'日报需要检查',detail:`定时 ${String(env.dailyReportHour).padStart(2,'0')}:${String(env.dailyReportMinute).padStart(2,'0')} · 默认上一天资讯`};},
  automations:async()=>[automation('daily','每日日报','schedule',`${env.dailyReportHour}:${String(env.dailyReportMinute).padStart(2,'0')} · 上一天资讯`,env.llmModel,countToday(rows(),([,j])=>j.status==='sent'&&j.deliveredAt)),automation('recovery','失败补发','schedule','每分钟检查 · 当天 12:00 截止'),automation('manual','操作台生成','manual','按指定资讯日期',env.llmModel)],
  runs:async limit=>rows().slice(-limit).reverse().map(([id,j])=>({id,agentId:'consumer',title:`消费日报 · ${j.date}`,source:j.consoleRequestId?'操作台':'定时/飞书',state:j.status==='sent'?'ok':['needs_review','expired','delivery_uncertain','retry_pending'].includes(j.status)?'warn':'run',createdAt:iso(j.updatedAt),finishedAt:j.deliveredAt?iso(j.deliveredAt):null})),
  resources:async()=>({queue:rows().map(([id,j])=>({id,date:j.date,state:j.status,attempts:j.attempts})),selfConfigured:!!process.env.CONSOLE_SELF_OPEN_ID}),
  actions:async()=>[
   action('generate','立即生成',{date:field('资讯日期','string',{default:yesterday(),pattern:'^\\d{4}-\\d{2}-\\d{2}$'})},{description:'默认上一天资讯。正式发送至现有日报群；与定时任务共用本期发送记录。'}),
   action('resend','重发最近一期',{target:field('接收对象','string',{enum:['original','self'],enumLabels:{original:'现有日报群',self:'本人私聊'},default:'original'})},{description:'明确重发会产生一条新消息。self 仅使用该应用预配置的本人身份。'}),
   action('retry','重跑失败任务',{jobId:field('任务编号')},{description:'仅恢复未送达的失败任务；结果不确定的任务必须先人工核验。'})
  ],
  execute:async(name,args,ctx)=>{
   if(name==='generate'){
    const date=args.date||yesterday();if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||!Number.isFinite(Date.parse(date))||iso(date).slice(0,10)!==date||date>day())publicError('资讯日期无效或晚于今天');
    ctx.progress('生成日报',`资讯日期 ${date}`);
    if(args.preview)return {text:await getDailyReport(date,{preview:true}),date};
    const outcome=await runManagedReport('daily',date,{manual:true,requestId:ctx.requestId});
    if(!['sent','already_sent'].includes(outcome))publicError(`日报任务状态：${outcome}，请核验队列`);
    ctx.progress('投递完成',outcome==='already_sent'?'本期已经发送，没有重复发送':'已发至原日报群');return {text:outcome==='already_sent'?'本期已发送，没有重复发送。':'日报已发送到原群。'};
   }
   if(name==='retry'){
    const entry=rows().find(([id])=>id===args.jobId);if(!entry)publicError('找不到此任务');const [,j]=entry;
    if(!['retry_pending','pending','expired'].includes(j.status)||j.sendingAt)publicError('此任务不允许直接重跑，请先核验送达记录');
    if(args.preview)return {text:await getDailyReport(j.date,{preview:true}),date:j.date};
    const outcome=await runManagedReport('daily',j.date,{manual:true,requestId:ctx.requestId});if(!['sent','already_sent'].includes(outcome))publicError(`任务状态：${outcome}`);return {text:'任务处理完成：'+outcome};
   }
   if(name==='resend'){
    const latest=rows().map(([,j])=>j).filter(j=>j.status==='sent'&&j.report).sort((a,b)=>b.deliveredAt-a.deliveredAt)[0];if(!latest)publicError('没有可重发的已完成日报');if(args.preview)return {text:latest.report,date:latest.date};
    const target=args.target==='self'?process.env.CONSOLE_SELF_OPEN_ID:env.dailyChatId;if(!target)publicError('该应用尚未配置本人的接收身份');
    ctx.progress('重发最近一期',args.target==='self'?'本人私聊':'原日报群');await onceDelivery(path.resolve('runtime/console-deliveries.json'),ctx.requestId,{date:latest.date,target},uuid=>sendReportToRecipient(args.target==='self'?'open_id':'chat_id',target,latest.report,latest.date,uuid));return {text:'最近一期已重发。'};
   }
   publicError('不支持的动作');
  }
 };
 try{return startAdmin({id:'consumer',adapter,directory:path.resolve('runtime/console')});}catch{console.error('console_admin_start_failed');return null;}
}
