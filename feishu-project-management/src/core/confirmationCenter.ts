import { withProjectMutation } from "./projectMutationQueue.ts";
import { assertTableProject } from "./groupCollaboration.ts";
import { FileConfirmationStore } from "../adapters/fileConfirmationStore.ts";
import { fingerprint, baselineFromMilestone, bindingKey, makeConfirmation, validConfirmationDate, type ConfirmationCandidate, type ConfirmationItem, type ConfirmationPatch } from "./confirmation.ts";
import type { ChatMessage, ChatUser, ProjectRecord, TableStore } from "./types.ts";

export interface ConfirmationScope { actorId: string; chatId: string; direct: boolean }
export interface ConfirmationBackend {
  apply(project: ProjectRecord, item: ConfirmationItem, patch: ConfirmationPatch): Promise<{ kind: "applied" | "conflict"; current?: ConfirmationPatch; target?: ConfirmationItem["target"] }>;
}
export class ConfirmationCenter {
  readonly storage: FileConfirmationStore;
  private readonly projects: TableStore;
  private readonly operators: Set<string>;
  private readonly backend: ConfirmationBackend;
  private readonly members: (chatId: string) => Promise<ChatUser[]>;
  private actionQueue: Promise<unknown> = Promise.resolve();
  constructor(deps: { storage: FileConfirmationStore; projects: TableStore; operators: Set<string>; backend: ConfirmationBackend; members: (chatId: string) => Promise<ChatUser[]> }) {
    this.storage=deps.storage; this.projects=deps.projects; this.operators=deps.operators; this.backend=deps.backend; this.members=deps.members;
  }
  private serial<T>(action: () => Promise<T>): Promise<T> { const task=this.actionQueue.then(action,action); this.actionQueue=task.catch(()=>undefined); return task; }
  private async projectFor(item: ConfirmationItem): Promise<ProjectRecord> {
    const project=await this.projects.getProjectByChatId(item.chatId);
    if (!project?.active || project.id!==item.projectId || bindingKey(project)!==item.binding) throw new Error("该事项所属项目已解绑或更换绑定，不能继续操作。");
    assertTableProject(project);
    return project;
  }
  async authorize(item: ConfirmationItem, scope: ConfirmationScope, operate=false): Promise<ProjectRecord> {
    if (!scope.actorId || !scope.chatId || (!scope.direct && scope.chatId!==item.chatId)) throw new Error("无法查看或操作该事项。");
    const project=await this.projectFor(item);
    if ((operate || scope.direct) && project.ownerId!==scope.actorId && !this.operators.has(scope.actorId)) throw new Error("只有项目负责人或机器人管理员可以处理；群成员可以查看本群待确认项。");
    return project;
  }
  async get(id: string, scope: ConfirmationScope): Promise<ConfirmationItem> {
    const item=(await this.storage.snapshot()).items[id];
    if (!item) throw new Error("未找到可访问的待确认事项。");
    await this.authorize(item,scope); return item;
  }
  async list(scope: ConfirmationScope, deferred=false): Promise<ConfirmationItem[]> {
    const items=Object.values((await this.storage.snapshot()).items).filter(i=>deferred ? i.status==="deferred" : ["pending","applying"].includes(i.status));
    const visible: ConfirmationItem[]=[];
    for (const item of items) { try { await this.authorize(item,scope); visible.push(item); } catch { /* inaccessible or obsolete binding */ } }
    return visible.sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt));
  }
  async collect(project: ProjectRecord, candidates: ConfirmationCandidate[], messages: ChatMessage[], members: ChatUser[]=[]): Promise<number> {
    assertTableProject(project);
    const current=await this.projects.getProjectByChatId(project.chatId);
    if (!current?.active || bindingKey(current)!==bindingKey(project)) throw new Error("项目绑定已变化，待确认事项未收录。");
    const now=new Date().toISOString();
    const records=candidates.map(c=>makeConfirmation(project,c,messages,members,now)).filter((i): i is ConfirmationItem=>Boolean(i));
    return this.storage.change(state=>{
      let created=0;
      for (const item of records) if (!state.items[item.id]) { state.items[item.id]=item; created++; }
      return created;
    });
  }
  // Explicit transfer only. The meeting assistant never gets project credentials or writes a table.
  async fromMeeting(scope:ConfirmationScope,source:ChatMessage):Promise<ConfirmationItem>{
    if(scope.direct || !scope.actorId || scope.chatId!==source.chatId || source.senderId!==scope.actorId)
      throw Error("请在对应项目群收录会后待办。");
    const project=await this.projects.getProjectByChatId(scope.chatId);
    if(!project?.active)throw Error("当前群未绑定有效项目。");
    assertTableProject(project);
    const fields=source.text.trim().replace(/^\/会后收录\s+/,"").split(/[｜|]/).map(s=>s.trim());
    const [code,name,action,owner,date]=fields;
    if(fields.length!==5 || !/^T[0-9A-F]{10}$/.test(code)||!action||!owner||source.text.length>650||
       /[<>@＠\r\n]|https?:|(?:ou|oc|on|om)_/i.test(source.text))
      throw Error("请粘贴会议助手生成的单条收录指令。");
    if(name!==project.name.trim())throw Error("项目名与本群不一致，请核对目标群和名称。");
    if(date!=="待确认"&&!validConfirmationDate(date))throw Error("计划日期无效，请填写真实日期或待确认。");
    const nodes=project.milestones.filter(m=>m.name.trim()&&action.includes(m.name));
    const members=owner==="待确认"?[]:await this.members(scope.chatId);
    const users=members.filter(m=>m.name===owner);
    const candidate:ConfirmationCandidate={sourceMessageIds:[source.id],milestoneId:nodes.length===1?nodes[0].id:undefined,
      proposed:{...(users.length===1?{ownerId:users[0].id}:{}),...(date!=="待确认"?{plannedFinishAt:date}:{})},
      reason:"会后行动 "+code+" · "+action+"。群成员提交，须人工核对。"+(users.length!==1?"执行人未唯一匹配。":"")};
    const item=makeConfirmation(project,candidate,[source],members,new Date().toISOString());
    if(!item)throw Error("请在当前项目绑定后重新提交。");
    item.id="Q"+fingerprint(item.binding+":meeting:"+source.senderId+":"+code).slice(0,12).toUpperCase();
    const current=await this.projects.getProjectByChatId(scope.chatId);
    if(!current?.active||bindingKey(current)!==item.binding)throw Error("项目绑定发生变化，请重新核对。");
    await this.storage.change(state=>{
      const previous=state.items[item.id];
      if(previous&&previous.evidence[0]?.text!==source.text.slice(0,1200))throw Error("此编号已收录，内容有变化，请查看原草稿 "+item.id);
      state.items[item.id]??=item;
    });
    return this.get(item.id,scope);
  }
  async capture(scope: ConfirmationScope, source: ChatMessage): Promise<ConfirmationItem> {
    if (scope.direct || source.chatId!==scope.chatId) throw new Error("请在对应项目群回复原消息，发送 /待确认 收录。");
    const project=await this.projects.getProjectByChatId(scope.chatId);
    if (!project?.active) throw new Error("当前群未绑定有效项目。");
    const matched=project.milestones.filter(m=>source.text.includes(m.name));
    const candidate: ConfirmationCandidate={sourceMessageIds:[source.id],milestoneId:matched.length===1?matched[0].id:undefined,reason:"成员手动收录，请复核原消息后决定。",proposed:{}};
    const item=makeConfirmation(project,candidate,[source],[],new Date().toISOString());
    if (!item) throw new Error("请回复当前项目绑定后的群消息。");
    await this.collect(project,[candidate],[source]);
    return this.get(item.id,scope);
  }
  async edit(id: string, scope: ConfirmationScope, text: string): Promise<ConfirmationItem> {
    return this.serial(async()=>{
      const item=await this.get(id,scope), project=await this.authorize(item,scope,true);
      if (!["pending","deferred"].includes(item.status)) throw new Error("事项已确认或正在写入，不能修改；请先核对处理状态。");
      const fields=parseEdits(text); const next=structuredClone(item);
      if (fields.节点!==undefined) {
        const matched=project.milestones.filter(m=>m.name===fields.节点);
        if (matched.length!==1) throw new Error("节点名称必须唯一且与项目表完全一致。");
        next.milestoneId=matched[0].id; next.milestoneName=matched[0].name; next.baseline=baselineFromMilestone(matched[0]); delete next.target;
      }
      const members=fields.负责人 && fields.负责人!=="不改" ? await this.members(project.chatId) : [];
      for (const [label,key] of [["负责人","ownerId"],["开始日期","startDate"],["理论日期","plannedFinishAt"]] as const) {
        const value=fields[label]; if (value===undefined) continue;
        if (value==="不改") { delete next.proposed[key]; continue; }
        if (key==="ownerId") {
          const matches=members.filter(m=>m.name===value);
          if (matches.length!==1) throw new Error("负责人必须是该群中姓名唯一的成员；同名时请先在项目表处理。");
          next.proposed.ownerId=matches[0].id; next.ownerNames[matches[0].id]=matches[0].name;
        } else {
          if (!validConfirmationDate(value)) throw new Error("日期必须是真实有效的 YYYY-MM-DD，例如 2026-10-18。");
          next.proposed[key]=value;
        }
      }
      next.status="pending"; next.revision++; next.updatedAt=new Date().toISOString(); next.lastError=undefined;
      next.history.push({at:next.updatedAt,actorId:scope.actorId,action:"edited",patch:structuredClone(next.proposed)});
      return this.storage.change(state=>{
        if (state.items[id]?.revision!==item.revision) throw new Error("事项已变化，请重新查看。");
        state.items[id]=next; return next;
      });
    });
  }
  async decide(id: string, scope: ConfirmationScope, action: "confirm" | "defer" | "restore", revision?: number): Promise<ConfirmationItem> {
    const initial=await this.get(id,scope);
    return this.serial(()=>withProjectMutation("group:"+initial.chatId,()=>withProjectMutation(initial.projectId,async()=>{
      const item=await this.get(id,scope), project=await this.authorize(item,scope,true);
      if (item.status==="confirmed") return item;
      if (revision===undefined || revision!==item.revision) throw new Error("版本已变化或未指定版本，请先 /待确认 查看 编号，再使用最新卡片或带版本号的指令。");
      if (action!=="confirm") {
        if (item.status==="applying") throw new Error("写入结果待核验，请确认重试，不能暂缓或修改。");
        return this.storage.change(state=>{
          const current=state.items[id]; current.status=action==="defer"?"deferred":"pending"; current.revision++;
          current.updatedAt=new Date().toISOString(); current.history.push({at:current.updatedAt,actorId:scope.actorId,action}); return current;
        });
      }
      if (item.status==="deferred") throw new Error("事项已暂缓，请先恢复再确认。");
      const patch=item.status==="applying"?item.approved!:item.proposed;
      if (Object.keys(patch).length && !item.milestoneId) throw new Error("请先修改并指定项目中的节点，再确认写入。");
      if (patch.ownerId && !(await this.members(project.chatId)).some(m=>m.id===patch.ownerId)) throw new Error("建议负责人已不在群成员列表中，请修改后重新确认。");
      const claimed=await this.storage.change(state=>{
        const current=state.items[id];
        current.status="applying"; current.approved=structuredClone(patch); current.decidedBy=scope.actorId;
        current.updatedAt=new Date().toISOString(); current.lastError=undefined;
        current.history.push({at:current.updatedAt,actorId:scope.actorId,action:"confirm_requested",patch:structuredClone(patch)}); return current;
      });
      try {
        await this.authorize(claimed,scope,true);
        const result=Object.keys(patch).length ? await this.backend.apply(project,claimed,patch) : {kind:"applied" as const};
        if (result.kind==="conflict") return this.storage.change(state=>{
          const current=state.items[id]; current.status="pending"; current.baseline=result.current||{}; current.revision++;
          if (result.target) current.target = result.target;
          delete current.approved; current.lastError="飞书当前值与卡片参考值不同，已刷新参考值，请复核后重新确认。";
          current.updatedAt=new Date().toISOString(); current.history.push({at:current.updatedAt,actorId:scope.actorId,action:"conflict"}); return current;
        });
        // Remote write first. If local cache persistence fails, the frozen intent
        // remains applying and a retry verifies the remote values before writing.
        if (Object.keys(patch).length) {
          const latest=await this.projectFor(claimed), milestone=latest.milestones.find(m=>m.id===claimed.milestoneId);
          if (!milestone) throw new Error("节点已不存在，请联系维护人员核对。");
          if (patch.ownerId) milestone.ownerId=patch.ownerId;
          if (patch.startDate) milestone.actualStartAt=`${patch.startDate}T00:00:00+08:00`;
          if (patch.plannedFinishAt) { milestone.plannedFinishAt=patch.plannedFinishAt; milestone.reminderCount=0; milestone.lastReminderAt=undefined; }
          milestone.recentUpdatedAt=new Date().toISOString();
          milestone.recentUpdateSource=`${claimed.id}: 人工确认；依据 ${claimed.sourceMessageIds.join(",")}`;
          await this.projects.updateProject(latest);
        }
        return this.storage.change(state=>{
          const current=state.items[id]; current.status="confirmed"; current.revision++; current.decidedAt=new Date().toISOString();
          current.updatedAt=current.decidedAt; current.lastError=undefined;
          current.history.push({at:current.updatedAt,actorId:scope.actorId,action:"confirmed",patch:structuredClone(patch)}); return current;
        });
      } catch {
        return this.storage.change(state=>{
          const current=state.items[id]; current.lastError="写入或同步结果待核验，已保留确认内容；请使用最新卡片确认重试。未记为已完成。";
          current.updatedAt=new Date().toISOString(); return current;
        });
      }
    })));
  }
}

function parseEdits(text: string): Record<string,string> {
  const matches=[...text.matchAll(/(?:^|[\s；;])([^\s=＝]+)[=＝]([\s\S]*?)(?=(?:[\s；;][^\s=＝]+[=＝])|$)/g)];
  if (!matches.length || matches.map(m=>m[0]).join("").trim()!==text.trim()) throw new Error("修改格式：节点=节点全名 负责人=张三 开始日期=2026-10-01 理论日期=2026-10-18。取消某字段变更可填“不改”。");
  const result: Record<string,string>={};
  for (const match of matches) {
    const key=match[1],value=match[2].trim();
    if (!["节点","负责人","开始日期","理论日期"].includes(key) || !value || key in result) throw new Error("只能修改节点、负责人、开始日期、理论日期，每个字段只能填写一次。");
    result[key]=value;
  }
  return result;
}
