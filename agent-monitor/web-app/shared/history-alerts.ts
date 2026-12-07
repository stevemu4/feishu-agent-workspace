import type {Agent,ProjectAlert} from './agent-monitor.ts';
import {taskGuides,type TaskAlert} from './task-alerts.ts';

export const projectGuides = {
 bot_outside_chat: ['机器人不在绑定的飞书群，日报未完成', '仍在用原群，请群管理员在「群设置 → 群机器人」加回项目管理机器人。已换群，请更新项目绑定。项目已结束，请负责人或机器人管理员私聊项目管理 Agent，发送 /项目管理 → 选择结项项目 → 确认结项。需要当日日报时，请管理员恢复后单独补跑。'],
 delivery_unconfirmed: ['日报送达结果待核对', '先在项目群搜索当天的群聊日报。已收到，请管理员核对并补记送达结果。确认缺失后再安排补发，以免群里收到两份。'],
 retry_exhausted: ['日报处理已停止自动重试，具体原因待核实', '请管理员按项目名和日期检查日报错误日志，修复后核对群内记录，再决定是否补跑。'],
} satisfies Record<ProjectAlert['reason'],[string,string]>;
const systemGuides = {
 process:['进程已停止','请管理员检查服务退出日志，恢复服务后确认收到新心跳。'],
 connection:['飞书连接已断开','请管理员检查网络和飞书长连接日志，重连后确认机器人能接收消息。'],
 ledger:['运行记录未能完整读取','请管理员检查任务账本的路径、读取权限和最近更新时间。'],
 health:['日报健康检查异常','请管理员核对日报健康接口、最近调度时间和飞书连接记录。'],
} as const;

type Issue =
 | ({kind:'project'} & ProjectAlert)
 | ({kind:'task'} & TaskAlert)
 | {kind:'system';reason:keyof typeof systemGuides};
export type HistoryState={id:string;health:string;issues?:Issue[];incomplete?:boolean;legacy?:boolean};
export const HISTORY_BUCKET_MS=1800000;
const severity:Record<string,number>={healthy:0,limited:1,attention:2,down:3};
const alerted=(health:string)=>health==='attention'||health==='down';

function issuesFor(agent:Agent):Issue[]{
 const rows:Issue[]=[];
 if(!agent.running)rows.push({kind:'system',reason:'process'});
 if(agent.connection==='disconnected')rows.push({kind:'system',reason:'connection'});
 if(!agent.dataReadable)rows.push({kind:'system',reason:'ledger'});
 for(const row of agent.projectAlerts??[])rows.push({kind:'project',...row});
 for(const row of agent.taskAlerts??[])rows.push({kind:'task',...row});
 if(agent.id==='consumer'&&agent.health==='attention'&&!rows.length&&agent.attention===0)
   rows.push({kind:'system',reason:'health'});
 return rows;
}

// Keep observations from the whole slot, including different diagnoses for the same task.
function evidenceKey(row:Issue){
 if(row.kind==='system')return row.reason;
 if(row.kind==='project')return JSON.stringify([row.ref??row.project,row.date,row.reason]);
 return JSON.stringify([row.ref||[row.label,row.at],row.reason]);
}
export function recordHistory(agent:Agent,old?:HistoryState):HistoryState{
 const health=old&&severity[old.health]>severity[agent.health]?old.health:agent.health;
 if(!alerted(agent.health))return old&&alerted(old.health)?old:{id:agent.id,health};
 const incoming=issuesFor(agent);
 const rows=new Map((old?.issues??[]).map(row=>[evidenceKey(row),row]));
 for(const row of incoming)rows.set(evidenceKey(row),row);
 const count=(agent.projectAlerts?.length??0)+(agent.taskAlerts?.length??0);
 const incomplete=old?.incomplete||!incoming.length||(agent.attention??0)>count||rows.size>32;
 const legacy=old?.legacy||(old&&alerted(old.health)&&!old.issues);
 return {id:agent.id,health,issues:[...rows.values()].slice(0,32),...(incomplete?{incomplete:true}:{}),...(legacy?{legacy:true}:{})};
}

export function issueGuide(row:Issue){
 return row.kind==='project'?projectGuides[row.reason]:row.kind==='task'?taskGuides[row.reason]:systemGuides[row.reason];
}
export function issueStatus(row:Issue,agent?:Agent):{text:string;action?:string}{
 const unknown={text:'现在待核实。',action:'请刷新监控站，等最新心跳同步后再核对。'};
 if(!agent)return unknown;
 const open=(current:Issue)=>({text:'现在仍需处理。'+(current.reason!==row.reason?'最新情况为「'+issueGuide(current)[0]+'」。':''),action:issueGuide(current)[1]});
 if(row.kind==='system'){
   const current=issuesFor(agent).find(x=>x.kind==='system'&&x.reason===row.reason);
   if(current)return open(current);
   if(row.reason==='connection'&&agent.connection==='unknown'||row.reason==='health'&&agent.health!=='healthy')return unknown;
   return {text:'最新心跳显示该项已恢复，无需处理。'};
 }
 if(row.kind==='project'&&row.ref&&agent.projectHistory?.some(x=>x.ref===row.ref&&x.date===row.date))
   return {text:'项目已结项，此项已归入历史，无需处理。'};
 const current=issuesFor(agent).find(x=>row.ref&&x.kind===row.kind&&(
   x.kind==='project'&&row.kind==='project'?x.ref===row.ref&&x.date===row.date:
   x.kind==='task'&&x.ref===row.ref
 ));
 if(current)return open(current);
 const detailed=agent.projectAlerts??agent.taskAlerts??[];
 if(!agent.running||!agent.dataReadable||agent.attention===null||agent.attention>detailed.length||
   (agent.attention>0&&(!row.ref||detailed.some(x=>!x.ref))))
   return {text:'当前记录不足，无法确认这件事是否仍需处理。',action:'请管理员按这条记录核对对应任务账本。'};
 return {text:'当前待处理清单中已无此项，无需按此告警操作。'};
}
