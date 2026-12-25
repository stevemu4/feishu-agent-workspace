import {retrospective} from "../core/retrospective.ts";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { bindingKey } from "../core/confirmation.ts";
import { withProjectMutation } from "../core/projectMutationQueue.ts";
import type { ProjectRecord, TableStore } from "../core/types.ts";
import { canOperateProject } from "./privateReminder.ts";

type Alert = NonNullable<ProjectRecord["closure"]>["alerts"][number];
export function snapshotRetryAlerts(file: string, projectId: string, now: number): Alert[] {
  let text: string;
  try { text = readFileSync(file, "utf8"); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; }
  const ledger = JSON.parse(text);
  if (ledger.version !== 1 || !Array.isArray(ledger.entries)) throw Error("日报重试记录读取失败");
  const alerts: Alert[] = [];
  for (const [key, row] of ledger.entries) {
    const cut = key.lastIndexOf(":");
    if (key.slice(0, cut) !== projectId) continue;
    const date = key.slice(cut + 1);
    if (/^\d{4}-\d{2}-\d{2}$/.test(date) && (row.reason==="bot_outside_chat" || row.count >= 3 || (row.delivery && now-row.delivery.startedAt >= 50*60_000))) {
      alerts.push({date, reason:row.delivery ? "delivery_unconfirmed" : row.reason === "bot_outside_chat" ? "bot_outside_chat" : "retry_exhausted"});
    }
  }
  return alerts;
}

type Target = { id: string; chatId: string; binding: string; name: string };
type Action = { kind: "choose" | "confirm"; target: Target } | { kind: "list"; page: number } | {kind:"cancel"};
type Session = { chat: string; actor: string; expires: number; actions: Action[]; message: string };
type SendCard = (chat: string, card: Record<string,unknown>) => Promise<string>;
const plain = (content: string) => ({tag:"plain_text",content});
const pageSize = 6;

export class ProjectClosure {
  private sessions = new Map<string,Session>();
  constructor(privateStore: TableStore, operators: Set<string>, send: SendCard, snapshot: (id:string, now:number)=>Alert[]) {
    this.store=privateStore; this.operators=operators; this.send=send; this.snapshot=snapshot;
  }
  private store: TableStore;
  private operators: Set<string>;
  private send: SendCard;
  private snapshot: (id:string, now:number)=>Alert[];

  private async card(chat:string, actor:string, title:string, content:Record<string,unknown>[], choices:{label:string; action:Action}[]) {
    const nonce=randomUUID(), now=Date.now();
    for(const [key,entry] of this.sessions) if(entry.expires<=now) this.sessions.delete(key);
    const buttons=choices.map(({label,action},i)=>({tag:"button",text:plain(label),type:action.kind==="confirm"?"danger":"default",value:{project_closure:nonce,index:i}}));
    const elements=[...content];
    for(let i=0;i<buttons.length;i+=3) elements.push({tag:"action",actions:buttons.slice(i,i+3)});
    const message=await this.send(chat,{header:{title:plain(title),template:"blue"},elements});
    if(choices.length) this.sessions.set(nonce,{chat,actor,expires:now+15*60_000,actions:choices.map(c=>c.action),message});
  }

  async console(chat:string, actor:string, markdown:string, hasProjects:boolean) {
    await this.card(chat,actor,"项目管理",[{tag:"div",text:{tag:"lark_md",content:markdown}}],
      hasProjects?[{label:"选择结项项目",action:{kind:"list",page:0}}]:[]);
  }

  private async list(session:Session,page:number) {
    const projects=(await this.store.listActiveProjects()).filter(p=>this.eligible(p,session.actor));
    const start=Math.min(page*pageSize,Math.max(0,Math.floor((projects.length-1)/pageSize)*pageSize));
    const choices:{label:string;action:Action}[]=projects.slice(start,start+pageSize).map(p=>({
      label:p.name+(p.groupName && p.groupName!==p.name?" · "+p.groupName:""),
      action:{kind:"choose",target:{id:p.id,chatId:p.chatId,name:p.name,binding:bindingKey(p)}}
    }));
    if(start>0) choices.push({label:"上一页",action:{kind:"list",page:start/pageSize-1}});
    if(start+pageSize<projects.length) choices.push({label:"下一页",action:{kind:"list",page:start/pageSize+1}});
    await this.card(session.chat,session.actor,"选择结项项目",[{tag:"div",text:plain(projects.length?"请选择项目，下一步核对影响。":"目前没有可结项的项目。")}],choices);
  }

  private eligible(p:ProjectRecord|undefined,actor:string):p is ProjectRecord {
    return !!actor && !!p?.active && !p.collaboration && canOperateProject(p,actor,this.operators);
  }

  async handle(raw:any) {
    const event=raw?.event||raw, value=event?.action?.value;
    const token=value?.project_closure, session=this.sessions.get(token);
    const expired={toast:{type:"error",content:"卡片已失效或不属于当前私聊。请重新发送 /项目管理。"}};
    if(!session || session.actor!==event.operator?.open_id || session.chat!==(event.context?.open_chat_id||event.open_chat_id) ||
      session.message!==(event.context?.open_message_id||event.open_message_id) || Date.now()>=session.expires || !Number.isInteger(value.index)) return expired;
    const action=session.actions[value.index];
    if(!action) return expired;
    if(action.kind==="confirm" || action.kind==="cancel") this.sessions.delete(token);
    if(action.kind==="cancel") return {toast:{type:"info",content:"已取消本次结项。"}};
    // Return the callback promptly even when a running report holds the project lock.
    void this.execute(session,action).catch(async()=>{
      await this.card(session.chat,session.actor,"结项操作未能确认",[{tag:"div",text:plain("请重新发送 /项目管理 核对项目状态。")}],[]).catch(()=>console.error("project_closure_reply_failed"));
    });
    return {toast:{type:"info",content:action.kind==="confirm"?"正在核对，结果将发到本私聊。":"请查看私聊中的下一张卡片。"}};
  }

  private async execute(session:Session,action:Exclude<Action,{kind:"cancel"}>) {
    if(action.kind==="list") return this.list(session,action.page);
    const {target}=action;
    const result=await withProjectMutation("group:"+target.chatId,()=>withProjectMutation(target.id,async()=>{
      const p=await this.store.getProjectByChatId(target.chatId);
      if(!this.eligible(p,session.actor) || p.id!==target.id || bindingKey(p)!==target.binding || p.name!==target.name) return undefined;
      if(action.kind==="confirm"){
        const now=Date.now();
        p.closure={at:now,by:session.actor,alerts:this.snapshot(p.id,now)};
        p.active=false;
        await this.store.updateProject(p);
      }
      return p;
    }));
    if(!result) return this.card(session.chat,session.actor,"项目状态已变化",[{tag:"div",text:plain("请重新发送 /项目管理 查看当前有权管理的项目。")}],[]);
    const identity="项目："+result.name+"\n项目群："+(result.groupName||"群名未记录");
    if(action.kind==="choose") return this.card(session.chat,session.actor,"确认项目结项",[{tag:"div",text:plain(identity+"\n确认后将停止本项目的日报、节点催办和群内 @ 待回应提醒，保留项目表与已有记录。此前的日报告警将归入历史。")}],
      [{label:"确认结项",action:{kind:"confirm",target}},{label:"取消",action:{kind:"cancel"}}]);
    await this.card(session.chat,session.actor,"项目已结项",[{tag:"div",text:plain(identity+"\n已停止本项目的日报和催办。项目表与历史记录已保留。\n"+retrospective(result,new Date(Date.now()+8*3600000).toISOString().slice(0,10)))}],[]);
  }
}
