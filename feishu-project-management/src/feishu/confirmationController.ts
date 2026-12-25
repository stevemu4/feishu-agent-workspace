import { fingerprint, parseConfirmationCommand, type ConfirmationCommand, type ConfirmationItem } from "../core/confirmation.ts";
import { ConfirmationCenter, type ConfirmationScope } from "../core/confirmationCenter.ts";
import type { ChatMessage } from "../core/types.ts";
import { buildConfirmationCard, confirmationEditHelp } from "./confirmationCards.ts";

interface Presenter {
  sendGroupMessage(chatId: string,text: string,mentions?: string[]): Promise<void>;
  sendCard(chatId: string,card: Record<string,unknown>): Promise<string>;
}
export class ConfirmationController {
  private readonly center: ConfirmationCenter;
  private readonly presenter: Presenter;
  private worker?: Promise<void>;
  private scheduled?: ReturnType<typeof setTimeout>;
  constructor(center: ConfirmationCenter,presenter: Presenter) {this.center=center;this.presenter=presenter;}
  async show(item: ConfirmationItem,scope: ConfirmationScope): Promise<void> {
    await this.center.authorize(item,scope);
    let operate=true; try {await this.center.authorize(item,scope,true);} catch {operate=false;}
    const messageId=await this.presenter.sendCard(scope.chatId,buildConfirmationCard(item,operate));
    await this.center.storage.change(state=>{state.cards[messageId]={itemId:item.id,chatId:scope.chatId,actorId:scope.direct?scope.actorId:undefined,revision:item.revision,createdAt:new Date().toISOString()};});
  }
  async handleText(message: ChatMessage,direct: boolean,replyTo?: ChatMessage): Promise<boolean> {
    if(/^\/会后收录(?:\s|$)/.test(message.text.trim())){
      const scope={actorId:message.senderId,chatId:message.chatId,direct};
      try {await this.show(await this.center.fromMeeting(scope,message),scope);}
      catch(error){await this.presenter.sendGroupMessage(message.chatId,safeMessage(error));}
      return true;
    }
    let command: ConfirmationCommand | undefined;
    try {command=parseConfirmationCommand(message.text);} catch(error) {await this.presenter.sendGroupMessage(message.chatId,(error as Error).message);return true;}
    if (!command) return false;
    const scope={actorId:message.senderId,chatId:message.chatId,direct};
    try {
      if (command.action==="capture") {
        if (!replyTo) throw new Error("请回复需要保留的原消息，再发送 /待确认 收录。");
        await this.show(await this.center.capture(scope,replyTo),scope);return true;
      }
      await this.execute(command,scope);
    } catch (error) {await this.presenter.sendGroupMessage(scope.chatId,safeMessage(error),[scope.actorId]);}
    return true;
  }
  private async execute(command: ConfirmationCommand,scope: ConfirmationScope): Promise<void> {
    if (command.action==="list") {
      const items=await this.center.list(scope,command.deferred),page=Math.max(1,command.page||1),pageSize=3;
      const pages=Math.ceil(items.length/pageSize);
      const prefix=command.deferred?"/待确认 暂缓列表 ":"/待确认 ";
      const navigation=!items.length ? "暂无事项。"
        : page>pages ? `已到末页，查看第 ${pages} 页：${prefix}${pages}`
        : `第 ${page} / ${pages} 页。`+(page<pages ? `\n更多：${prefix}${page+1}` : "已到末页。");
      await this.presenter.sendGroupMessage(scope.chatId,`**${command.deferred?"暂缓事项":"待确认事项中心"}**\n共 ${items.length} 项，${navigation}`);
      for (const item of items.slice((page-1)*pageSize,page*pageSize)) await this.show(item,scope);
      return;
    }
    const id=command.id!;
    if (command.action==="view") {await this.show(await this.center.get(id,scope),scope);return;}
    if (command.action==="edit") {
      const item=await this.center.get(id,scope);await this.center.authorize(item,scope,true);
      if (!command.text) {await this.presenter.sendGroupMessage(scope.chatId,confirmationEditHelp(item));return;}
      await this.show(await this.center.edit(id,scope,command.text),scope);return;
    }
    if (["confirm","defer","restore"].includes(command.action)) await this.show(await this.center.decide(id,scope,command.action as "confirm"|"defer"|"restore",command.revision),scope);
  }
  async handleCard(raw: any): Promise<Record<string,unknown>> {
    const event=raw?.event||raw,value=event?.action?.value;
    if (!value?.confirmation_id) return {};
    try {
      const actorId=event?.operator?.open_id,chatId=event?.context?.open_chat_id||event?.open_chat_id,messageId=event?.context?.open_message_id||event?.open_message_id;
      if (typeof actorId!=="string" || typeof chatId!=="string" || typeof messageId!=="string") throw new Error("无法核验卡片来源，请使用文字指令。");
      const state=await this.center.storage.snapshot(),card=state.cards[messageId];
      if (!card || card.chatId!==chatId || (card.actorId && card.actorId!==actorId) || card.itemId!==value.confirmation_id || card.revision!==value.revision) throw new Error("卡片来源或版本无效，请重新查看事项。");
      if (!["confirm","edit","defer","restore"].includes(value.action)) throw new Error("未知操作。");
      const scope={actorId,chatId,direct:Boolean(card.actorId)},item=await this.center.get(card.itemId,scope);
      await this.center.authorize(item,scope,true);
      if (item.revision!==card.revision) throw new Error("事项已更新，请重新查看最新卡片。");
      const command: ConfirmationCommand={id:card.itemId,revision:card.revision,action:value.action};
      const requestId=fingerprint(`${messageId}:${actorId}:${card.revision}:${value.action}`);
      await this.center.storage.change(current=>{
        if (!current.requests[requestId]) current.requests[requestId]={command,...scope,status:"queued",createdAt:new Date().toISOString()};
      });
      // Persist intent before acknowledging. Network writes run outside the
      // callback's three-second response window; queued intents survive restart.
      if (this.scheduled) clearTimeout(this.scheduled);
      this.scheduled=setTimeout(()=>{void this.drain().catch(()=>console.error("confirmation queue worker failed"));},0);
      return {toast:{type:"info",content:"已收到操作，处理结果将以新卡片返回。"}};
    } catch (error) {return {toast:{type:"error",content:safeMessage(error)}};}
  }
  drain(): Promise<void> {
    if (this.scheduled) {clearTimeout(this.scheduled);this.scheduled=undefined;}
    if (this.worker) return this.worker;
    this.worker=this.runQueue().finally(()=>{this.worker=undefined;});
    return this.worker;
  }
  private async runQueue(): Promise<void> {
      while (true) {
        const entry=Object.entries((await this.center.storage.snapshot()).requests).find(([,r])=>r.status!=="done");
        if (!entry) break;
        const [id,request]=entry;await this.center.storage.change(s=>{s.requests[id].status="running";});
        try {await this.execute(request.command,request);} catch(error) {
          try {await this.presenter.sendGroupMessage(request.chatId,safeMessage(error),[request.actorId]);} catch {console.error("confirmation result delivery failed");}
        }
        await this.center.storage.change(s=>{s.requests[id].status="done";});
      }
  }
}
function safeMessage(error: unknown): string {
  const message=String((error as Error)?.message||"");
  return /[\u4e00-\u9fff]/.test(message)?message.slice(0,300):"待确认处理暂时失败，记录已保留；请稍后重新查看。";
}
