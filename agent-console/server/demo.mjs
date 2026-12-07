import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {AGENTS,action,field,yesterday,fail} from '../shared/protocol.mjs';
import {startAdmin} from '../shared/runtime.mjs';
import {createGateway} from './gateway.mjs';
const token=process.env.GATEWAY_TOKEN;if(!token)throw Error('Set GATEWAY_TOKEN');
const directory=fs.mkdtempSync(path.join(os.tmpdir(),'agent-console-demo-'));
const names={consumer:['每日日报','资讯抓取','失败补发'],project:['群内指令','节点提醒','晚间汇总','写多维表格'],contract:['合同审阅','结果卡片'],meeting:['会后事项','周会表核对']};
const actions={consumer:[action('generate','立即生成',{date:field('资讯日期','string',{default:yesterday()})}),action('resend','重发最近一期',{target:field('发送对象','string',{enum:['self','original'],default:'self'})})],project:[action('summary','跑一次汇总',{projectId:field('项目','string',{enum:['demo-project'],default:'demo-project'})}),action('pause','暂停提醒',{}, {preview:false}),action('resume','恢复提醒',{}, {preview:false})],contract:[action('review','开始审阅',{}, {acceptsFile:true}),action('replay','从飞书消息重跑',{messageId:field('原任务编号')})],meeting:[action('process','处理会议',{meetingUrl:field('会议文档链接'),weeklyUrl:field('周会表链接')}),action('evaluate','运行离线评估',{meetingUrl:field('会议文档链接'),weeklyUrl:field('周会表链接')},{preview:true})]};
const registry=[];const listeners=[];
const managed=process.env.CONSOLE_MANAGED_DEMO==='1';
function closeDemo(){
 for(const server of listeners)server.close();
 fs.rmSync(directory,{recursive:true,force:true});
 process.exit(0);
}
for(const signal of ['SIGINT','SIGTERM'])process.once(signal,closeDemo);
if(managed){process.stdin.once('end',closeDemo);process.stdin.resume();}
for(let i=0;i<AGENTS.length;i++){
 const meta=AGENTS[i],agentToken=randomBytes(32).toString('hex'),port=managed?0:Number(process.env.DEMO_AGENT_BASE||18791)+i;
 let values={model:'DeepSeek · 演示',timeoutSeconds:120};let revision=0;
 const handle=startAdmin({id:meta.id,token:agentToken,port,directory:path.join(directory,meta.id),adapter:{
  status:async()=>({state:'ok',connection:'connected',headline:'演示环境 · 等待操作',detail:'示例数据，不连接飞书或模型',todayCompleted:0,pending:0,model:'DeepSeek · 演示',uptimeSeconds:Math.floor(process.uptime())}),
  automations:async()=>names[meta.id].map((name,j)=>({id:`${meta.id}-${j}`,name,trigger:j===0?'event':'schedule',condition:'演示触发条件',model:'—',todayCount:0,state:'off'})),
  actions:async()=>actions[meta.id],config:async()=>({revision,fields:[field('模型','string',{key:'model',value:values.model}),field('超时（秒）','integer',{key:'timeoutSeconds',value:values.timeoutSeconds})],secrets:{apiKey:'未设置（演示）'}}),
  setConfig:async args=>{if(args.revision!==revision)fail('config_revision_conflict',409);values={...values,...args.values};revision++;return {revision,restartRequired:true};},
  resources:async()=>({projects:meta.id==='project'?[{id:'demo-project',name:'示例项目',owner:'演示负责人',active:true}]:[],pendingCoordinators:[]}),
  execute:async(name,args,{progress,upload})=>{progress('读取输入',upload?.filename||'本地演示');await new Promise(r=>setTimeout(r,600));progress('生成结果','不调用真实模型');await new Promise(r=>setTimeout(r,600));progress('完成',args.preview?'仅预览':'演示发送；未发出消息');return {text:`${meta.name} · ${actions[meta.id].find(item => item.name === name)?.label ?? name}\n\n这是演示结果，用于验证界面与任务流程。\n${args.preview?'仅预览':'模拟发送'}：没有向飞书发送消息，没有读取业务文档。`};}
 }});listeners.push(handle.server);
 await once(handle.server,'listening');
 registry.push({...meta,token:agentToken,port:handle.server.address().port});
}
const gateway=createGateway({token,agents:registry,directory:path.join(directory,'gateway'),port:managed?0:Number(process.env.PORT||18790),demo:true,canRestart:true,system:async()=>({ActiveState:'active',MainPID:String(process.pid),NRestarts:'0',ActiveEnterTimestamp:new Date().toISOString()})});
const address=await gateway.listen();
listeners.push(gateway.server);
if(managed)process.stdout.end(String(address.port)+'\n');
else console.log('demo_ready');
