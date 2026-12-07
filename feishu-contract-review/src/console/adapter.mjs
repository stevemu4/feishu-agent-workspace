import {startAdmin,load} from './runtime.mjs';
import {action,field} from './protocol.mjs';
import {configuration,telemetryStatus,readJSONDirectory,countToday,iso,publicError,automation} from './adapter-kit.mjs';
import {config} from '../config.js';
import {getClient} from '../feishu/client.js';
export function recipients(){
 let rows=[];try{rows=JSON.parse(process.env.CONSOLE_RECIPIENTS_JSON||'[]');}catch{}
 if(process.env.CONSOLE_SELF_OPEN_ID)rows.unshift({name:'本人',id:process.env.CONSOLE_SELF_OPEN_ID});
 return rows.filter(r=>typeof r.name==='string'&&r.name.length<80&&/^ou_[A-Za-z0-9]+$/.test(r.id));
}
export async function sendToPerson({recipient,content,uuid}){
 const response=await getClient().im.v1.message.create({params:{receive_id_type:'open_id'},data:{receive_id:recipient,msg_type:'interactive',content:JSON.stringify(content),uuid}});
 if(response.code||!response.data?.message_id)throw Error('delivery_uncertain');return response.data.message_id;
}
export function startContractConsole({review}){
 const jobs=()=>readJSONDirectory('data/review-jobs');
 const adapter={...configuration('contract',{LLM_THINKING:config.llm.thinking,LLM_TIMEOUT_MS:config.runtime.llmTimeoutMs,MAX_CONTENT_CHARS:config.runtime.maxContentChars,MAX_CONCURRENT_REVIEWS:config.runtime.maxConcurrentReviews}),
  status:async()=>{const rows=jobs();return telemetryStatus({pending:rows.filter(j=>['pending','running'].includes(j.status)).length,attention:rows.filter(j=>['failed','needs_review'].includes(j.status)).length,todayCompleted:countToday(rows,j=>j.status==='done'&&j.updatedAt),model:config.llm.model,headline:'合同审阅',detail:'DOCX / PDF · 正文只交给原有 DeepSeek'});},
  automations:async()=>[automation('review','合同审阅','event','收到合同文件或合同文档链接',config.llm.model),automation('console-review','操作台审阅','manual','拖入 DOCX / PDF',config.llm.model)],
  actions:async()=>[
   action('review','开始审阅',{recipient:field('发送给','string',{enum:recipients().length?recipients().map(r=>r.name):['尚未配置接收人'],default:recipients()[0]?.name||'尚未配置接收人'})},{acceptsFile:true,description:'沿用现有合同要点提取流程。只预览不会发送卡片或写入审阅记录；正式发送仅限已配置的接收人。'}),
   action('replay','从飞书任务重跑',{messageId:field('原任务编号'),recipient:field('发送给','string',{enum:recipients().map(r=>r.name)})},{description:'只读取仍保留来源的原任务；已清除来源的成功任务需要重新上传。'})
  ],
  runs:async limit=>jobs().sort((a,b)=>b.updatedAt-a.updatedAt).slice(0,limit).map(j=>({id:j.id,agentId:'contract',title:j.event?.consoleInput?.filename||'合同审阅',source:j.id.startsWith('console-')?'操作台':'飞书',state:j.status==='done'?'ok':['failed','needs_review'].includes(j.status)?'warn':'run',createdAt:iso(j.createdAt||j.updatedAt),finishedAt:j.status==='done'?iso(j.updatedAt):null})),
  resources:async()=>({recipients:recipients().map(r=>({name:r.name}))}),
  execute:async(name,args,ctx)=>{
   let source;
   if(name==='review'){if(!ctx.upload||ctx.upload.data.length>config.runtime.maxFileBytes)publicError('请上传不超过限制的 DOCX 或 PDF');source={filename:ctx.upload.filename,buffer:ctx.upload.data};}
   else {const old=jobs().find(j=>j.id===args.messageId);if(!old?.event?.message||old.status==='running')publicError('原任务来源不可用或正在运行，请重新上传');source={event:old.event};}
   const target=recipients().find(r=>r.name===args.recipient);if(!args.preview&&!target)publicError('请先配置并核验接收人');
   return review(source,{preview:args.preview,recipient:target?.id,requestId:ctx.requestId,progress:ctx.progress});
  }
 };
 try{return startAdmin({id:'contract',adapter});}catch{console.error('console_admin_start_failed');return null;}
}
