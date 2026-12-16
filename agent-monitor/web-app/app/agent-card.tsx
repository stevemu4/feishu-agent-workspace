import Link from 'next/link';
import Ribbon from './history-ribbon';
import {projectGuides as alertGuides} from '../shared/history-alerts';
import UsagePanel from './usage-panel';
import {coverageIssues,labels} from '../shared/monitor-view';
import {type UsageHistoryResult} from '../shared/usage-history-client';
import type {Agent,Sample,ProjectAlert} from '../shared/agent-monitor';
import {taskGuides} from '../shared/task-alerts';
import {usageAmount} from '../shared/usage';
export type AgentMeta={id:string;name:string;tag:string;scope:string};
type Archive=UsageHistoryResult["agents"]["consumer"];
const count=(n:number)=>n>=100000?'100,000+':n.toLocaleString('zh-CN');
const time=(t:number|null|undefined)=>t?new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}).format(t):'暂无记录';
const NOTES:Record<string,string>={
 consumer:'检查飞书连接、调度器和日报送达。暂停的自媒体任务不计入告警。',
 project:'检查连接、消息归档、汇总重试及送达。归档消息数不等于模型调用次数；进程在运行，也不代表所有提醒都已送达。',
 contract:'连接、队列与审阅记录分别采集。审阅生成不代表人工审核通过；队列完成也可能是说明或失败回执。',
 meeting:'检查连接、当前模式的任务和纪要送达。旧记录没保存送达时间时显示「暂无记录」；模型用量从接入后开始统计。',
};

function ProjectWarnings({agent,previous}:{agent:Agent;previous:boolean}){
 const alerts=agent.projectAlerts??[];
 const missing=(agent.attention??0)-alerts.length;
 return <section className="projectWarnings" aria-label="项目日报告警">
   {previous&&<small>上次同步的告警</small>}
   {(Object.keys(alertGuides) as ProjectAlert['reason'][]).map(reason=>{
     const rows=alerts.filter(a=>a.reason===reason);
     if(!rows.length)return null;
     const [problem,action]=alertGuides[reason];
     return <div key={reason}><strong>{problem}</strong>
       <ul>{rows.map((row,i)=><li key={i}>{row.project} <small>· {row.date} 日报</small></li>)}</ul>
       <p>{action}</p></div>;
   })}
   {missing>0&&<p>还有 {missing} 项日报告警，当前心跳未提供项目明细。请管理员核对日报重试记录。</p>}
 </section>;
}
function TaskWarnings({agent,previous}:{agent:Agent;previous:boolean}){
 const alerts=agent.taskAlerts??[];
 const reasons=[...new Set(alerts.map(item=>item.reason))];
 const missing=(agent.attention??0)-alerts.length;
 const ledger=agent.id==='consumer'?'日报任务账本':agent.id==='contract'?'审阅队列':'纪要任务账本';
 return <section className="projectWarnings" aria-label="任务告警">
   {previous&&<small>上次同步的告警</small>}
   {reasons.map(reason=><div key={reason}><strong>{taskGuides[reason][0]}</strong>
     <ul>{alerts.filter(item=>item.reason===reason).map((item,i)=><li key={i}>{item.label}
       <small>{item.at?' · '+(agent.id==='meeting'?'提交于 ':'更新于 ')+time(item.at):''}{item.ref?' · 编号 '+item.ref:''}</small></li>)}</ul>
     <p>{taskGuides[reason][1]}</p></div>)}
   {missing>0&&<p>另有 {missing} 项待核对。请管理员查看{ledger}中其余异常任务和最近一次处理记录。</p>}
 </section>;
}
export default function AgentCard({costTitle,href,meta,agent:a,status,currentAvailable,pageStale,history,historyNow=0,archive,range,usageBusy,usageError,variant='compact'}:{costTitle:string;href:string;meta:AgentMeta;agent?:Agent;status:string;currentAvailable:boolean;pageStale:boolean;history:Sample[];historyNow?:number;archive?:Archive;range?:{from?:string|null;to?:string};usageBusy?:boolean;usageError?:boolean;variant?:'compact'|'full'}){
 const stale=status==='stale';
 const recentAt=meta.id==='contract'?(a?.activity?.lastAt??a?.lastSuccessAt):a?.lastSuccessAt;
 const recentLabel=meta.id==='consumer'?'最近日报送达':meta.id==='project'?'最近汇总处理':meta.id==='meeting'?'最近纪要送达':a?.activity?.lastAt?'最近审阅生成':'最近队列完成';
 const recentNote=a?.lastSuccessDate?`对应 ${a.lastSuccessDate} 日报`:a?.activity?`共 ${count(a.activity.count)} ${a.activity.kind==='reviews'?'份审阅':a.activity.kind==='meetings'?'份纪要':'条归档消息'}`:'';
 const feishu=stale?'已过期':!a?'—':a.connection==='connected'?'已连接':a.connection==='disconnected'?'已断开':'待验证';
 const feishuTone=stale||a?.connection==='disconnected'?'bad':a?.connection==='connected'?'ok':'';
 const proc=stale?'已过期':!a?'—':a.running?'运行中':'已停止';
 const u=archive?.usage;const issues=coverageIssues(archive,range,usageError);const warn=issues.length>0;
 return <li id={variant==='full'?meta.id:undefined} tabIndex={-1} className={'lane status-'+status+(status==='loading'?'':' loaded')+(variant==='full'?' full':'')}>
  <div className="laneId">
   <h3>{variant==='compact'?<Link className="cardLink" href={href}>{meta.name}<span aria-hidden="true"> ↗</span></Link>:meta.name}</h3>
   <p className="tag">{meta.tag}</p>
   <p key={status} className={'state s-'+status} data-previous={pageStale}><i aria-hidden="true"/>{pageStale&&'上次：'}{labels[status]??status}</p>
  </div>
  <div className="laneBody">
   <Ribbon agent={a} currentAvailable={currentAvailable} name={meta.name} pageStale={pageStale} history={history} now={historyNow} id={meta.id}/>
   <dl className="facts">
    <div><dt>进程</dt><dd className={stale||a&&!a.running?'bad':''}>{proc}</dd></div>
    <div><dt>飞书</dt><dd className={feishuTone}>{feishu}</dd></div>
    <div><dt>需处理</dt><dd className={(a?.attention??0)>0?'warn':''}>{a?.attention==null?'—':count(a.attention)+' 项'}</dd></div>
    <div><dt>进行中</dt><dd>{a?.pending==null?'—':count(a.pending)+' 项'}</dd></div>
    <div className="wide"><dt>{recentLabel}</dt><dd>{time(recentAt)}{recentNote&&<small>{recentNote}</small>}</dd></div>
   </dl>
   {a?.id==='project'&&!!a.attention&&<ProjectWarnings agent={a} previous={stale||pageStale}/>}
   {a?.id==='project' && !!a.projectHistoryCount && <details className="projectHistory">
     <summary>已结项项目的历史告警（{a.projectHistoryCount} 项）</summary>
     <ul>{a.projectHistory?.map((row,i)=><li key={i}>{row.project} · {row.date} 日报
       <small> · {row.reason==='delivery_unconfirmed'?'当时送达结果待核对':row.reason==='bot_outside_chat'?'当时机器人不在绑定群':'当时重试未完成'} · {time(row.closedAt)} 结项</small></li>)}</ul>
     {(a.projectHistory?.length??0)<a.projectHistoryCount && <p>当前展示最近 {a.projectHistory?.length??0} 项。</p>}
   </details>}
   {a&&a.id!=='project' &&!!a.attention&&<TaskWarnings agent={a} previous={stale||pageStale}/>}
   {a&&!stale&&!pageStale&&!a.running&&<p className="laneAlert">{meta.name}进程已停止。请管理员检查服务退出日志，恢复服务后确认新心跳。</p>}
   {a?.running&&!stale&&!pageStale&&a.connection==='disconnected'&&<p className="laneAlert">飞书连接已断开。请管理员检查网络与飞书长连接日志，重连后确认消息接收恢复。</p>}
   {a?.id==='consumer'&&status==='attention'&&!pageStale&&!a.attention&&a.running&&a.dataReadable&&a.connection!=='disconnected'&&<p className="laneAlert">日报健康检查未通过。请管理员检查健康接口、最近调度时间与飞书连接记录。</p>}
   {a&&!a.dataReadable&&<p className="laneAlert">运行记录未能完整读取。请管理员核对最近的采集记录、账本路径、读取权限和更新日期。</p>}
  </div>
  {variant==='compact'&&<div className="laneCost" aria-busy={usageBusy}>
   <span className="costLabel">{costTitle}</span>
   <strong className={warn?'warn':''}>{!u?(usageBusy?'读取中':'—'):usageAmount(u)}</strong>
   <small>{!u?(usageError?'读取失败':'等待同步'):u.calls?`${count(u.calls)} 次调用`:'这段时间没有记录'}</small>{warn&&<small className="warnText">{issues[0]}</small>}
  </div>}
  {variant==='full'&&<div className="laneMore">
   <UsagePanel usage={u} kind={meta.id} stale={stale} archive={archive} range={range} loading={usageBusy} error={usageError}/>
   <section className="scope" aria-label="监测范围">
    <h4>监测范围</h4>
    <p className="scopeLine">{a?.id==='meeting'&&a.deliveryMode?(a.deliveryMode==='private'?'私聊回复':'群内回复') : a?.id==='consumer'&&a.dailyScheduleInvalid?'日报排程无效，请核对上午时段':a?.id==='consumer'&&a.dailyTime?'日报计划时间 '+a.dailyTime+'（北京时间）':meta.scope}</p>
    <p>{NOTES[meta.id]}</p>
    {a?.activity&&<p className="muted">最近一次记录 {time(a.activity.lastAt)}</p>}
   </section>
  </div>}
 </li>;
}
