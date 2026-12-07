import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {load,atomic} from './runtime.mjs';
import {fail,validate,day} from './protocol.mjs';
import {applyRuntime} from './collector.mjs';
export const CONFIG_FIELDS={
 consumer:{DAILY_REPORT_HOUR:{label:'日报发送小时',type:'integer',minimum:0,maximum:23},DAILY_REPORT_MINUTE:{label:'日报发送分钟',type:'integer',minimum:0,maximum:59}},
 project:{DAILY_SUMMARY_TIME:{label:'晚间汇总时间',type:'string',pattern:'^(?:[01][0-9]|2[0-3]):[0-5][0-9]$'},REMINDER_SCANNER_ENABLED:{label:'节点提醒',type:'boolean'},MENTION_RESPONSE_REMINDER_ENABLED:{label:'提及未回复提醒',type:'boolean'},LLM_TIMEOUT_MS:{label:'模型超时（毫秒）',type:'integer',minimum:1000,maximum:300000}},
 contract:{LLM_THINKING:{label:'深度思考',type:'string',enum:['disabled','enabled']},LLM_TIMEOUT_MS:{label:'模型超时（毫秒）',type:'integer',minimum:1000,maximum:300000},MAX_CONTENT_CHARS:{label:'最大正文字符数',type:'integer',minimum:1000,maximum:500000},MAX_CONCURRENT_REVIEWS:{label:'最大并行审阅',type:'integer',minimum:1,maximum:2}},
 meeting:{LLM_TIMEOUT_MS:{label:'模型超时（毫秒）',type:'integer',minimum:1000,maximum:300000},MAX_SOURCE_CHARS:{label:'最大正文字符数',type:'integer',minimum:1000,maximum:500000}}
};
export function applyOverrides(id,file=path.resolve('data/console-config.json')){
 const c=load(file,{revision:0,values:{}});for(const [k,v] of Object.entries(c.values)){const spec=CONFIG_FIELDS[id][k];if(!spec)fail('unknown_config_field');validate(spec,v,k);process.env[k]=String(v);}return c;
}
export function configuration(id,current,file=path.resolve('data/console-config.json')){
 return {
 config:async()=>{const c=load(file,{revision:0,values:{}});return {revision:c.revision,restartRequired:Object.keys(c.values).some(k=>String(current[k])!==String(c.values[k])),fields:Object.entries(CONFIG_FIELDS[id]).map(([key,s])=>({...s,key,value:c.values[key]??current[key]??(s.type==='boolean'?false:s.type==='integer'?0:'')})),secrets:Object.fromEntries(Object.entries(process.env).filter(([k])=>/(SECRET|TOKEN|API_KEY|PASSWORD)/.test(k)).map(([k,v])=>[k,v?'已设置':'未设置']))};},
 setConfig:async({revision,values})=>{validate({type:'object',properties:CONFIG_FIELDS[id]},values);const old=load(file,{revision:0,values:{}});if(revision!==old.revision)fail('config_revision_conflict',409);const next={revision:old.revision+1,values:{...old.values,...values}};atomic(file,next);return {revision:next.revision,restartRequired:true};}
 };
}
export function telemetryStatus({directory='data',pending=0,attention=0,todayCompleted=null,model='—',headline='等待任务',detail=''}){
 const agent={running:true,health:'limited',connection:'unknown',attention,dataReadable:true};
 const snapshot=load(path.join(directory,'monitor-runtime.json'),null);applyRuntime(agent,snapshot,{pid:process.pid});
 return {state:attention?'warn':agent.health==='healthy'?(pending?'run':'ok'):'warn',connection:agent.connection,pending,todayCompleted,model,headline,detail,uptimeSeconds:Math.floor(process.uptime()),lastSuccessAt:null};
}
export const countToday=(rows,getTime)=>rows.filter(r=>{const t=getTime(r);return t&&day(new Date(t))===day()}).length;
export const iso=t=>{try{return new Date(t).toISOString();}catch{return new Date(0).toISOString();}};
export function readJSONDirectory(dir){try{return fs.readdirSync(dir).filter(n=>/^[\w.-]+\.json$/.test(n)).map(n=>load(path.join(dir,n),null)).filter(Boolean);}catch(e){if(e.code==='ENOENT')return [];throw e;}}
export function publicError(message){const e=new Error('action_failed');e.publicMessage=message;throw e;}
export async function onceDelivery(file,id,body,send){
 const rows=load(file,{}),hash=createHash('sha256').update(JSON.stringify(body)).digest('hex');const old=rows[id];
 if(old){if(old.hash!==hash)publicError('原请求内容已改变，请核验后提交新的操作');if(old.state==='sent')return old.messageId;publicError('此前发送结果待核验，禁止自动重复发送');}
 rows[id]={hash,state:'sending',at:Date.now()};atomic(file,rows);
 try{const messageId=await send(id);if(!messageId)throw Error();rows[id]={...rows[id],state:'sent',messageId,completedAt:Date.now()};atomic(file,rows);return messageId;}catch{rows[id]={...rows[id],state:'uncertain'};atomic(file,rows);publicError('发送结果待核验，请检查飞书，勿重复发送');}
}
export function automation(id,name,trigger,condition,model='—',todayCount=null,state='off'){return {id,name,trigger,condition,model,todayCount,state};}
