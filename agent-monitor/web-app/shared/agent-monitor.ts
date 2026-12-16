import {recordHistory,HISTORY_BUCKET_MS,type HistoryState} from './history-alerts.ts';
export {HISTORY_BUCKET_MS};
import {validUsage,type Usage} from './usage.ts';
import {validResources,type Resources} from './resources.ts';
import { verify } from 'node:crypto';
import {taskGuides,type TaskAlert} from './task-alerts.ts';
export type ProjectAlert={ref?:string;project:string;date:string;reason:'bot_outside_chat'|'delivery_unconfirmed'|'retry_exhausted'};
export type Agent = {id:'consumer'|'project'|'contract'|'meeting';running:boolean;health:'healthy'|'attention'|'limited'|'down';connection:'connected'|'disconnected'|'unknown';pending:number|null;attention:number|null;lastSuccessAt:number|null;lastSuccessDate:string|null;taskScope:'daily'|'queue'|'summary';dataReadable:boolean;deliveryMode?:'private'|'group';dailyTime?:string;dailyScheduleInvalid?:true;usage:Usage|null;projectAlerts?:ProjectAlert[];projectHistory?:Array<ProjectAlert & {closedAt:number}>;projectHistoryCount?:number;taskAlerts?:TaskAlert[];activity?:{kind:'messages'|'reviews'|'meetings';count:number;lastAt:number|null}};
export type Packet={observedAt:number;agents:Agent[];resources?:Resources};
export type Sample={at:number;states:HistoryState[]};
export type MonitorState={packet:Packet;receivedAt:number;history:Sample[]};
export const STALE_MS=180000;
export function freshness(at:number|null,now=Date.now()){return at===null?'missing':now-at>STALE_MS?'stale':'fresh'}
const object=(v:unknown):v is Record<string,unknown>=>typeof v==='object'&&v!==null&&!Array.isArray(v);
const keys=(v:Record<string,unknown>,allowed:string[])=>Object.keys(v).every(k=>allowed.includes(k));
const count=(n:unknown):n is number=>typeof n==='number'&&Number.isSafeInteger(n)&&n>=0&&n<=100000;
const validRef=(v:unknown)=>v===undefined || typeof v==='string' && /^[0-9a-f]{24}$/.test(v);
const time=(n:unknown)=>typeof n==='number'&&Number.isSafeInteger(n)&&n>0;
export function parsePacket(value:unknown):Packet {
 const fail=()=>{throw new Error('invalid_packet')};
 if(!object(value)||!keys(value,['observedAt','agents','website','resources'])||!time(value.observedAt)||!Array.isArray(value.agents)||![3,4].includes(value.agents.length))return fail();
 const ids=new Set();
 for(const a of value.agents){
  if(!object(a)||!keys(a,['id','running','health','connection','pending','attention','lastSuccessAt','lastSuccessDate','taskScope','dataReadable','usage','activity','projectAlerts','taskAlerts','projectHistory','projectHistoryCount','deliveryMode','dailyTime','dailyScheduleInvalid']))return fail();
  if(!['consumer','project','contract','meeting'].includes(String(a.id))||ids.has(a.id))return fail();ids.add(a.id);
  if(typeof a.running!=='boolean'||typeof a.dataReadable!=='boolean'||!['healthy','attention','limited','down'].includes(String(a.health))||!['connected','disconnected','unknown'].includes(String(a.connection))||!['daily','queue','summary'].includes(String(a.taskScope)))return fail();
  if(!(a.pending===null||count(a.pending))||!(a.attention===null||count(a.attention))||!(a.lastSuccessAt===null||time(a.lastSuccessAt))||!(a.lastSuccessDate===null||typeof a.lastSuccessDate==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(a.lastSuccessDate)))return fail();
  if(a.deliveryMode!==undefined&&(a.id!=='meeting'||(a.deliveryMode!=='private'&&a.deliveryMode!=='group')))return fail();
  if(a.dailyTime!==undefined&&(a.id!=='consumer'||typeof a.dailyTime!=='string'||!/^(?:0[0-9]|1[01]):[0-5][0-9]$/.test(a.dailyTime)))return fail();
  if(a.dailyScheduleInvalid!==undefined&&(a.id!=='consumer'||a.dailyScheduleInvalid!==true||a.dailyTime!==undefined))return fail();
  if(a.taskAlerts!==undefined){
   const prefix={consumer:'daily_',contract:'contract_',meeting:'meeting_'}[String(a.id) as 'consumer'|'contract'|'meeting'];
   if(!prefix||!Array.isArray(a.taskAlerts)||!count(a.attention)||a.taskAlerts.length>Math.min(6,a.attention))return fail();
   for(const x of a.taskAlerts){
    if(!object(x)||!keys(x,['label','ref','at','reason'])||typeof x.label!=='string'||!x.label.trim()||x.label.length>60||
       typeof x.ref!=='string'||!/^([a-f0-9]{8,10})?$/.test(x.ref)||!(x.at===null||time(x.at)&&Number(x.at)<=8640000000000000)||
       typeof x.reason!=='string'||!x.reason.startsWith(prefix)||!Object.hasOwn(taskGuides,x.reason))return fail();
   }
  }
  if(a.projectHistory!==undefined || a.projectHistoryCount!==undefined){
   if(a.id!=='project'||!count(a.projectHistoryCount)||!Array.isArray(a.projectHistory)||a.projectHistory.length>Math.min(12,a.projectHistoryCount))return fail();
   for(const row of a.projectHistory)if(!object(row)||!keys(row,['project','date','reason','closedAt','ref'])||!validRef(row.ref)||typeof row.project!=='string'||!row.project.trim()||row.project.length>80||typeof row.date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(row.date)||!time(row.closedAt)||Number(row.closedAt)>8640000000000000||!['bot_outside_chat','delivery_unconfirmed','retry_exhausted'].includes(String(row.reason)))return fail();
  }
  if(a.projectAlerts!==undefined){
   if(a.id!=='project'||!Array.isArray(a.projectAlerts)||!count(a.attention)||a.projectAlerts.length>Math.min(12,a.attention))return fail();
   for(const x of a.projectAlerts)if(!object(x)||!keys(x,['project','date','reason','ref'])||!validRef(x.ref)||typeof x.project!=='string'||!x.project.trim()||x.project.length>80||typeof x.date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(x.date)||!['bot_outside_chat','delivery_unconfirmed','retry_exhausted'].includes(String(x.reason)))return fail();
  }
  if(a.activity!==undefined){const x=a.activity;if(!object(x)||!keys(x,['kind','count','lastAt'])||!['messages','reviews','meetings'].includes(String(x.kind))||!count(x.count)||!(x.lastAt===null||time(x.lastAt)))return fail();}
  if(a.usage!==null&&!validUsage(a.usage))return fail();
 }
 if(!['consumer','project','contract'].every(id=>ids.has(id)))return fail();
 if(value.website!==undefined){const w=value.website;if(!object(w)||!keys(w,['ok','checkedAt','httpStatus'])||typeof w.ok!=='boolean'||!time(w.checkedAt)||!(w.httpStatus===null||count(w.httpStatus)&&w.httpStatus>=100&&w.httpStatus<=599))return fail();}
 if(value.resources!==undefined&&!validResources(value.resources,value.observedAt as number))return fail();
 // Accept the old optional website field during migration, but never retain it.
 return {observedAt:value.observedAt,agents:value.agents,...(value.resources!==undefined?{resources:value.resources}:{})} as Packet;
}
// Bind a signature to this one purpose, not a general request or session.
export const signingMessage=(body:string)=>Buffer.from('auspex-agent-monitor:v1\n'+body);
export function validSignature(body:string,signature:string|null,key:string){
 if(!signature||!/^[A-Za-z0-9_-]{86}$/.test(signature))return false;
 try{return verify(null,signingMessage(body),key,Buffer.from(signature,'base64url'))}catch{return false}
}
export function updateState(previous:MonitorState|null,packet:Packet,now=Date.now()):MonitorState {
 if(packet.observedAt>now+30000||now-packet.observedAt>120000)throw new Error('clock_out_of_range');
 if(previous&&previous.packet.observedAt>=packet.observedAt)return previous;
 // Preserve the specific diagnosis a previous heartbeat observed before the project closed.
 const project=packet.agents.find(a=>a.id==='project');
 if(project?.projectHistory?.length){
   const prev=previous?.packet.agents.find(a=>a.id==='project');
   const known=new Set([...(prev?.projectHistory??[]),...(prev?.projectAlerts??[])]
     .filter(row=>row.ref && row.reason==='bot_outside_chat').map(row=>row.ref+':'+row.date));
   project.projectHistory=project.projectHistory.map(row=>row.reason==='retry_exhausted' && known.has(row.ref+':'+row.date)
     ? {...row,reason:'bot_outside_chat'} : row);
 }
 // Replay cannot extend freshness: signed observation time bounds the receipt.
 const receivedAt=Math.min(now,packet.observedAt);
 // One sample per half hour that keeps the WORST state seen in it, so a recovered outage stays visible.
 const bucket=Math.floor(receivedAt/HISTORY_BUCKET_MS);
 const kept=(previous?.history??[]).filter(x=>x.at>now-86400000);
 const same=kept.find(x=>Math.floor(x.at/HISTORY_BUCKET_MS)===bucket);
 const states=new Map(same?.states.map(state=>[state.id,state]));
 for(const agent of packet.agents)states.set(agent.id,recordHistory(agent,states.get(agent.id)));
 const history=kept.filter(x=>x!==same);
 history.push({at:receivedAt,states:[...states.values()]});
 return{packet,receivedAt,history:history.slice(-48)};
}
