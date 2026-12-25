import {createHash} from 'node:crypto';
import type {Job, Report,State} from './types.ts';
import type {Incoming} from './links.ts';

export interface Followup { id:string; project:string; task:string; owner:string; date:string; done?:boolean }
type Scope=Pick<Incoming,'chatId'|'actorId'|'sourceChatId'>;
const clean=(s:string)=>s.replace(/https?:\/\/\S+|(?:ou|oc|on|om)_[\w-]+/ig,'').replace(/[|｜<>＠@\r\n]/g,' ').replace(/\s+/gu,' ').trim();
const same=(a:string,b:string)=>a.normalize('NFKC').replace(/\s/g,'')===b.normalize('NFKC').replace(/\s/g,'');
export const followupCommand=/^\/?(会后待办|完成待办|移交待办)(?:\s+([A-Za-z0-9]+))?$/;
export function openTasks(state:State,who:Scope,privateOnly:boolean) {
  const active=new Map<string,Followup>();
  for(const job of Object.values(state.jobs)){
    if(job.status!=='sent'||job.outcome!=='report'||job.chatId!==who.chatId||job.actorId!==who.actorId||
       Boolean(job.privateReply)!==privateOnly || job.sourceChatId!==who.sourceChatId ||
       job.bindingRevision!==state.bindings[who.chatId]?.revision) continue;
    for(const entry of job.followups||[]) {
      if(entry.done)active.delete(entry.id);
      else active.set(entry.id,entry);
    }
  }
  return active;
}
export function attachTasks(state:State,job:Job,report:Report) {
  const previous=openTasks(state,job,!!job.privateReply);
  // Brief owners coordinate the project. They are never substituted for task executors.
  const extracted=report.actions.map(a=>({project:a.project,task:a.task,owner:a.owners.map(o=>o.name).join('、'),date:a.deadline}));
  if(report.briefs)for(const b of report.briefs)if(b.actionable && b.section!=='next'&&!extracted.some(a=>same(a.project,b.project)))
    extracted.push({project:b.project,task:b.text,owner:'',date:''});
  const closed=Object.values(state.jobs).filter(old=>old.status==='sent' && old.key===job.key &&
    old.actorId===job.actorId && old.sourceChatId===job.sourceChatId && old.bindingRevision===job.bindingRevision)
    .flatMap(old=>old.followups||[]).filter(t=>t.done);
  const tasks:Followup[]=[];
  for(const action of extracted) {
    const project=clean(action.project),task=clean(action.task);
    if(!project||!task||tasks.some(t=>same(t.project,project)&&same(t.task,task)))continue;
    const match=[...previous.values()].find(t=>same(t.project,project)&&same(t.task,task));
    if(!match && closed.some(t=>same(t.project,project)&&same(t.task,task)))continue;
    const id=match?.id||'T'+createHash('sha256').update(job.id+':'+tasks.length).digest('hex').slice(0,10).toUpperCase();
    tasks.push({id,project,task,owner:clean(action.owner),date:/^\d{4}-\d{2}-\d{2}$/.test(action.date)?action.date:''});
  }
  job.followups=tasks;
  const lines=tasks.map(t=>t.id+' '+t.project.slice(0,24)+(previous.has(t.id)?' · 延续':''));
  const earlier=[...previous.values()].filter(old=>!tasks.some(t=>t.id===old.id));
  const projects=[...tasks.map(t=>t.project),...(report.briefs||[]).map(b=>clean(b.project)),...report.conclusions.map(c=>clean(c.project))];
  const relevant=earlier.filter(t=>projects.some(name=>same(name,t.project)));
  const recap=relevant.slice(0,4).map(t=>'上次待确认 · '+describe(t));
  if(!lines.length&&!recap.length)return '';
  return ['会后跟进 · '+lines.length+' 项',...lines.slice(0,8),...recap,
    '发送「会后待办」查看未关闭项，核实后用「完成待办 编号」。'+(job.privateReply?'「移交待办 编号」生成项目收录草稿。':'')].join('\n');
}
function describe(t:Followup){
  return [t.id,t.project.slice(0,32),t.task.slice(0,100),t.owner||'执行人待确认',t.date].filter(Boolean).join(' · ');
}
export function handleFollowup(state:State,who:Incoming,privateOnly:boolean):string {
  const [,command,arg]=who.text.match(followupCommand)!;
  const tasks=openTasks(state,who,privateOnly);
  if(command==='会后待办'){
    const page=Number(arg||'1'),all=[...tasks.values()];
    if(!Number.isSafeInteger(page)||page<1||page>Math.max(1,Math.ceil(all.length/12)))return '请发送「会后待办 页码」查看有效页。';
    return ['尚未标记完成 '+all.length+' 项',...all.slice((page-1)*12,page*12).map(describe),
      page*12<all.length?'下一页 · 会后待办 '+(page+1):''].filter(Boolean).join('\n');
  }
  const task=tasks.get(arg?.toUpperCase());
  if(!task)return '未找到本人当前周会的待办，请发送「会后待办」核对编号。';
  if(command==='完成待办'){task.done=true;return task.id+' 已完成。仅更新会议跟进清单，未修改项目表。';}
  if(!privateOnly)return '请在本人私聊模式生成移交草稿。';
  if(task.project.length>60||task.task.length>360||task.owner.length>60)return '内容过长，请用「移交模板」手动摘录单条任务。';
  return ['仅本人可见。核对分享权限和执行人，再将下一行复制给目标项目群的项目管理助手。未发群，未写表。',
    '/会后收录 '+[task.id,task.project,task.task,task.owner||'待确认',task.date||'待确认'].join('｜')].join('\n');
}
