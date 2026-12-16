import type {Agent} from './agent-monitor.ts';
import {projectGuides} from './history-alerts.ts';
import {taskGuides} from './task-alerts.ts';

export const names={consumer:'消费日报',project:'项目管理',contract:'合同审阅',meeting:'会议纪要'} as const;
export type Owner=keyof typeof names;
export const queues={attention:'待核对',running:'进行中',later:'稍后核对',archive:'近期记录'} as const;
export type Queue=keyof typeof queues;
export type Delivery={
 key:string; owner:Owner; queue:Queue; subject:string; reason:string; guidance:string;
 at:number|null; kind:string; ref?:string; stable?:boolean;
};
function guidance(map:Record<string,readonly [string,string]>,key:string){
 return Object.hasOwn(map,key)?map[key]:['尚未识别的告警','请核对采集与页面版本，并查看原始业务账本。'];
}
const recent={
 consumer:['消费日报','最近一次发送','请到日报群核对原消息和对应的资讯日期。'],
 project:['项目汇总','最近一次处理','无新消息的项目也会记为处理完成。请在项目群核对实际汇总。'],
 contract:['合同审阅','最近一次投递','请在原会话中核对审阅卡片。归档状态请另查原表。'],
 meeting:['会议纪要','最近一次发送','请按原会议的投递模式核对私聊或群聊中的纪要。']
} as const;
export function deliveries(agents:Agent[],later:readonly string[]=[]){
 const rows:Delivery[]=[];
 for(const a of agents){
  const owner=a.id;
  const add=(id:string,subject:string,reason:string,guidance:string,kind='运行状态',queue:Queue='attention',at:number|null=null,ref?:string,stable=false)=>{
   const key=owner+'-'+id;
   rows.push({owner,key,subject,reason,guidance,kind,queue:stable&&queue==='attention'&&later.includes(key)?'later':queue,at,ref,stable});
  };
  if(!a.running)add('offline','进程已停止','进程离线','请管理员检查最近退出日志和服务状态，恢复后再核对新心跳。');
  else if(a.connection==='disconnected')add('connection','飞书连接断开','收发中断','请先核对网络、飞书长连接日志及最近一次消息接收时间。');
  if(!a.dataReadable)add('ledger','运行账本读取不完整','结果未知','核对采集路径、权限与更新时间。当前列表可能有遗漏。');
  if(a.dailyScheduleInvalid)add('schedule','日报排程无效','上午时段以外','请管理员核对北京时间的发送时分，12 点起已超过发送窗口。');
  let detailed=0;
  for(const item of a.projectAlerts??[]){
   const [why,how]=guidance(projectGuides,item.reason);
   add('project-'+(item.ref||detailed)+'-'+item.date+'-'+item.reason,item.project+' · '+item.date+' 日报',why,how,'项目日报', 'attention',null,item.ref?.slice(0,10),!!item.ref);
   detailed++;
  }
  for(const item of a.taskAlerts??[]){
   const [why,how]=guidance(taskGuides,item.reason);
   add('task-'+(item.ref||detailed)+'-'+item.reason+'-'+(item.at??0),item.label,why,how,'业务告警','attention',item.at,item.ref,!!item.ref);
   detailed++;
  }
  const missing=(a.attention??0)-detailed;
  if(missing>0)add('rest',missing+' 项待核对记录','未附完整明细','请按最近采集时间核对原始账本，上报条数有限，未列出的任务不能视作成功。','告警汇总');
  if(a.health==='attention'&&!rows.some(x=>x.owner===owner))add('health','健康检查未通过','原因待查','打开运行详情检查连接、调度及最近的异常时段。');
  if(a.health==='limited')add('limited','当前状态尚未验证','证据不足','请核对连接、采集时间及最近业务记录。暂时无法判断交付结果。');
  if(a.pending)add('pending',a.pending+' 项业务任务进行中','等待完成','待下一次上报核对状态。该数值为业务队列汇总。','业务队列','running');
  if(a.lastSuccessAt && Number.isSafeInteger(a.lastSuccessAt) && a.lastSuccessAt>0 && a.lastSuccessAt<=8640000000000000){
   const [label,reason,guide]=recent[owner];
   const subject=owner==='consumer'&&a.lastSuccessDate?label+' · '+a.lastSuccessDate:label;
   add('latest-'+a.lastSuccessAt,subject,reason,guide,'业务记录','archive',a.lastSuccessAt);
  }
  for(const [i,item] of (a.projectHistory??[]).entries()){
   add('closed-'+(item.ref||i)+'-'+item.date+'-'+item.reason,item.project+' · '+item.date+' 日报','项目已结项','该异常已转入项目历史。结项不代表当时的送达结果已经核实。','结项记录','archive',item.closedAt,item.ref?.slice(0,10));
  }
 }
 return rows.sort((a,b)=>(b.at??0)-(a.at??0));
}
export function filterDeliveries(rows:Delivery[],queue:Queue,owner:Owner|'all',query:string){
 const term=query.trim().toLowerCase();
 return rows.filter(x=>x.queue===queue&&(owner==='all'||x.owner===owner)&&[x.subject,x.ref,x.reason,x.kind,names[x.owner]].join(' ').toLowerCase().includes(term));
}

export function assistantStatus(agent:Agent|undefined, stale:boolean){
 if(!agent)return '未收到心跳';
 if(stale)return '等待更新';
 if(!agent.running)return '进程离线';
 if(agent.connection==='disconnected')return '飞书已断开';
 if(!agent.dataReadable)return '账本不完整';
 if(agent.connection!=='connected')return '连接待验证';
 if(agent.health!=='healthy'||agent.attention||agent.dailyScheduleInvalid)return '需核对';
 return '已连接';
}
