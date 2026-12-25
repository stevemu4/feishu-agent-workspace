import {attachTasks,followupCommand,handleFollowup} from './followup.ts';
import { randomUUID } from 'node:crypto';
import { AgentError, type Gateway, type Extraction, type Source, type Member, type Job } from './types.ts';
import { handoffTemplate, isHandoffRequest } from './handoff.ts';
import { acceptsInboxEntry } from './delivery.ts';
import { Store } from './store.ts';
import { linksIn, receiptCommand, sourceKey, type Incoming } from './links.ts';
import { reportParts, textParts, plainReportParts, plainTextParts } from './cards.ts';
import { resolveReport } from './resolve.ts';
import { resolveBriefReport } from './brief.ts';

export interface EngineOptions {
  store: Store;
  gateway: Gateway;
  operators: string[];
  chats: string[];
  privateReplyOnly?: boolean;
  messageFormat?: 'text' | 'interactive';
  extract: (meeting: Source, weekly: Source, members: Member[]) => Promise<Extraction>;
  now?: () => number;
  onEvent?: (event: string) => void;
}
export class Engine {
  o: EngineOptions;
  now: () => number;
  busy = false;
  private incoming = Promise.resolve();
  constructor(o: EngineOptions) {
    this.o = o;
    this.now = o.now || Date.now;
    o.store.state.inbox ||= {};
    for (const j of Object.values(o.store.state.jobs)) {
      if (j.status === 'processing') j.status = 'queued';
      if (j.status === 'sending') {
        j.status = 'uncertain';
        for (const p of j.parts) if (p.state === 'sending') p.state = 'uncertain';
      }
    }
    o.store.save();
  }
  private allowed(actorId: string, chatId: string): boolean {
    const binding = this.o.store.state.bindings[chatId];
    return this.o.operators.includes(actorId) && (!binding || binding.operators.includes(actorId));
  }
  enqueue(event: Incoming): void {
    const { store, chats, operators } = this.o;
    if (!chats.includes(event.chatId) || store.state.events[event.id] || store.state.inbox![event.id]) return;
    if (this.o.privateReplyOnly && (!event.sourceChatId || event.sourceChatId === event.chatId)) return;
    if (!this.allowed(event.actorId, event.chatId)) return;
    if (isHandoffRequest(event.text)) {
      if (!this.o.privateReplyOnly) return;
    } else if (!receiptCommand.test(event.text) && !followupCommand.test(event.text) && !linksIn(event.text).length && !/^\/?(绑定周会|重新整理|帮助|状态)(?:\s|$)/.test(event.text)) return;
    store.state.inbox![event.id] = { ...event, privateReply: !!this.o.privateReplyOnly };
    store.save();
  }
  accept(event: Incoming): Promise<void> {
    this.enqueue(event);
    return this.drainInbox();
  }
  private drainInbox(): Promise<void> {
    const task = this.incoming.then(async () => {
      for (const event of Object.values(this.o.store.state.inbox!)) {
        if (!acceptsInboxEntry(event, !!this.o.privateReplyOnly)) continue;
        await this.receive(event);
        delete this.o.store.state.inbox![event.id];
        this.o.store.save();
      }
    });
    this.incoming = task.catch(() => {});
    return task;
  }
  private notice(event: Incoming, text: string) {
    const id = randomUUID();
    const ref = { kind: 'docx' as const, token: 'notice', url: 'https://open.feishu.cn' };
    this.o.store.state.jobs[id] = {
      id,
      chatId: event.chatId,
      sourceChatId: event.sourceChatId,
      deliveryChatId: this.o.privateReplyOnly ? event.sourceChatId : event.chatId,
      privateReply: !!this.o.privateReplyOnly,
      actorId: event.actorId,
      messageId: event.id,
      ref,
      weekly: ref,
      key: `notice:${event.id}`,
      bindingRevision: 0,
      updated: false,
      createdAt: this.now(),
      nextAt: this.now(),
      status: 'ready',
      outcome: 'notice',
      parts: this.messageParts('会议总结助手', text),
    };
  }
  private async receive(e: Incoming) {
    const { store, gateway, operators, chats } = this.o;
    if (!chats.includes(e.chatId) || store.state.events[e.id]) return;
    if (this.o.privateReplyOnly && (!e.sourceChatId || e.sourceChatId === e.chatId)) return;
    const binding = store.state.bindings[e.chatId];
    if (!this.allowed(e.actorId, e.chatId)) return;
    const handoff = isHandoffRequest(e.text);
    if (handoff && !this.o.privateReplyOnly) return;
    const refs = handoff ? [] : linksIn(e.text);
    const bind = /^\/?绑定周会(?:\s|$)/.test(e.text),
      again = /^\/?重新整理(?:\s|$)/.test(e.text);
    if (!receiptCommand.test(e.text) && !followupCommand.test(e.text) && !handoff && !refs.length && !bind && !again && !/^\/?(帮助|状态)$/.test(e.text)) return;
    try {
      if (receiptCommand.test(e.text)) {
        if(!this.o.privateReplyOnly)return;
        const [,code,answer]=e.text.match(receiptCommand)!;
        const matches=Object.values(store.state.jobs).filter(j=>j.privateReply && j.actorId===e.actorId &&
          j.chatId===e.chatId && j.sourceChatId===e.sourceChatId && j.status==='uncertain' &&
          j.id.startsWith(code.toLowerCase()) && j.outcome==='report');
        const job=matches[0];
        if(matches.length!==1 || job.parts.length!==1 || job.parts[0].state!=='uncertain' || job.bindingRevision!==binding?.revision)
          throw new AgentError('review','请先发送「状态」核对编号。多段消息或绑定变更需由管理员逐条核验。');
        const part=job.parts[0];
        if(this.now()-(part.startedAt??job.createdAt)<10*60000)
          throw new AgentError('review','请至少等待 10 分钟，先由助手自动核对历史回执。');
        const received=answer==='已收到';
        job.review={at:this.now(),eventId:e.id,received};
        if(received){
          part.state='sent';job.status='sent';job.completedAt=this.now();
        } else {
          job.status='failed';job.error='本人核验未收到，请重新整理';
        }
        this.notice(e,received?'已记录本人确认收到，未重发。':'已记录本人确认未收到。请核对后发送「重新整理 纪要链接」，不会自动重发。');
      }
      else if (followupCommand.test(e.text)) this.notice(e,handleFollowup(store.state,e,!!this.o.privateReplyOnly));
      else if (handoff) this.notice(e, handoffTemplate(e.text));
      else if (/^\/?帮助$/.test(e.text))
        this.notice(
          e,
          `${this.o.privateReplyOnly ? '当前为私聊模式，结果只回复本人私聊。参考群仅用于匹配周会资料和成员。发送「移交模板」可获取会后行动文字草稿，需本人另行交接。\n' : ''}绑定周会 <飞书文档或表格链接>：设置参考周会；直接发送纪要或妙记链接：整理结果；重新整理 <链接>：发送更新版；状态：查看待核验和失败任务。会后待办：列出本人未关闭事项。完成待办 编号：标记完成。私聊可用「移交待办 编号」生成项目草稿。仅配置的操作人可触发。`,
        );
      else if (/^\/?状态$/.test(e.text)) {
        const jobs = Object.values(store.state.jobs).filter(
          j =>
            j.chatId === e.chatId &&
            !!j.privateReply === !!this.o.privateReplyOnly &&
            (!j.privateReply || (j.actorId === e.actorId && j.sourceChatId === e.sourceChatId)) &&
            j.ref.token !== 'notice',
        );
        const review=this.o.privateReplyOnly?jobs.filter(j=>j.status==='uncertain' && j.outcome==='report').slice(0,12)
          .map(j=>j.id.slice(0,8)+' · '+new Date(j.createdAt).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'})+' · '+j.parts.length+' 段'):[];
        this.notice(
          e,
          `周会：${binding ? '已绑定' : '未绑定'}\n处理中 ${jobs.filter(j => !['sent', 'failed', 'uncertain'].includes(j.status)).length}；已完成 ${jobs.filter(j => j.status === 'sent').length}；待核验 ${jobs.filter(j => j.status === 'uncertain').length}；失败 ${jobs.filter(j => j.status === 'failed' && !j.resolvedAt).length}。\n待核验任务不会自动重发，请先检查${this.o.privateReplyOnly ? '本人私聊' : '群内'}是否已收到。`+(review.length?'\n'+review.join('\n')+'\n单段纪要发出 10 分钟后，核实本人私聊记录，再发送「核验回执 编号 已收到」或「核验回执 编号 未收到」。多段请联系管理员。':''),
        );
      } else if (bind) {
        if (refs.length !== 1 || refs[0].kind === 'minutes')
          throw new AgentError('input', '绑定周会请只提供一个普通文档或电子表格链接。');
        const source = await gateway.read(refs[0]);
        store.state.bindings[e.chatId] = {
          weekly: source.ref,
          operators: binding?.operators || [e.actorId],
          revision: (binding?.revision || 0) + 1,
          updatedAt: this.now(),
        };
        const where = this.o.privateReplyOnly ? '本人私聊' : '本群';
        this.notice(e, `已绑定周会：${source.title}。以后在${where}直接发送会议纪要或妙记链接即可。`);
      } else {
        if (!binding) throw new AgentError('binding', '请先发送：绑定周会 <链接>。');
        if (!refs.length) throw new AgentError('input', '请提供会议纪要或妙记链接。');
        if (refs.length > 10) throw new AgentError('input', '每次最多提交 10 个纪要链接。');
        // Resolve every link before committing jobs: a failure never leaves a half-enqueued event.
        const resolved = await Promise.all(refs.map(r => gateway.resolve(r)));
        // Ordinary group conversation may share the weekly reference without asking for a report.
        const candidates = resolved.filter(ref => sourceKey(ref) !== sourceKey(binding.weekly));
        if (!candidates.length && (this.o.privateReplyOnly || again))
          this.notice(e, '这是周会参考资料，请另发本次纪要或妙记链接。');
        for (const ref of candidates) {
          const key = `${this.o.privateReplyOnly ? `private:${e.actorId}:${e.sourceChatId}:` : ''}${e.chatId}:${sourceKey(ref)}`;
          if (ref.kind === 'sheets') {
            this.notice(e, '电子表格用于绑定周会；会议记录请使用普通文档或妙记链接。');
            continue;
          }
          const previous = Object.values(store.state.jobs).filter(j => j.key === key);
          const pending = previous.some(j => !['failed', 'sent'].includes(j.status));
          if (pending) {
            this.notice(e, '这份纪要正在处理或等待发送核验，未重复提交。');
            continue;
          }
          if (
            !again &&
            previous.some(j => j.outcome === 'report' && (j.status === 'sent' || j.parts.some(p => p.state === 'sent')))
          ) {
            this.notice(e, '这份纪要已通知或部分通知过。如需更新，请发送：重新整理 <链接>。');
            continue;
          }
          const id = randomUUID();
          store.state.jobs[id] = {
            id,
            chatId: e.chatId,
            sourceChatId: e.sourceChatId,
            deliveryChatId: this.o.privateReplyOnly ? e.sourceChatId : e.chatId,
            privateReply: !!this.o.privateReplyOnly,
            actorId: e.actorId,
            messageId: e.id,
            ref,
            weekly: binding.weekly,
            key,
            bindingRevision: binding.revision,
            updated: again,
            createdAt: this.now(),
            nextAt: this.now(),
            status: 'queued',
            parts: [],
          };
        }
      }
    } catch (error) {
      this.notice(e, error instanceof AgentError ? error.message : '处理请求失败，请检查权限后重新提交。');
    }
    store.state.events[e.id] = this.now();
    store.save();
  }
  async tick(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      await this.drainInbox();
      // One job per group per tick; unrelated groups do not wait for a model timeout.
      const chosen = new Map<string, Job>();
      for (const j of Object.values(this.o.store.state.jobs))
        if (
          !!j.privateReply === !!this.o.privateReplyOnly &&
          !['sent', 'failed'].includes(j.status) &&
          j.nextAt <= this.now() &&
          !chosen.has(j.chatId)
        )
          chosen.set(j.chatId, j);
      await Promise.all([...chosen.values()].map(j => this.process(j)));
    } finally {
      this.busy = false;
    }
  }
  private async process(j: Job) {
    const { store, gateway } = this.o;
    // Persisted group jobs stay paused while private testing is enabled.
    if (!!j.privateReply !== !!this.o.privateReplyOnly) return;
    const delivery = j.deliveryChatId || j.chatId;
    if (j.privateReply && (!j.sourceChatId || delivery !== j.sourceChatId || delivery === j.chatId)) {
      j.status = 'failed';
      j.error = '私聊发送目标校验失败';
      store.save();
      return;
    }
    if (!this.o.chats.includes(j.chatId)) {
      j.status = 'failed';
      j.error = '目标群已停用';
      store.save();
      return;
    }
    if (!this.allowed(j.actorId, j.chatId)) {
      j.status = 'failed';
      j.error = '操作权限已取消';
      store.save();
      return;
    }
    if (['queued', 'waiting'].includes(j.status)) {
      if (j.status === 'waiting' && this.now() - j.createdAt >= 30 * 60000) {
        this.fail(j, '妙记三十分钟内仍未就绪，请转写完成后重新提交。');
      } else {
        j.status = 'processing';
        store.save();
        try {
          this.assertBinding(j);
          const [meeting, weekly, members] = await Promise.all([
            gateway.read(j.ref),
            gateway.read(j.weekly),
            gateway.members(j.chatId),
          ]);
          const raw = await this.o.extract(meeting, weekly, members);
          this.assertBinding(j);
          // Membership may change during model generation; resolve against a fresh list.
          const report = (raw.briefs ? resolveBriefReport : resolveReport)(
            raw,
            meeting,
            weekly,
            await gateway.members(j.chatId),
          );
          const followup=attachTasks(store.state,j,report);
          j.parts =
            report.briefs || j.privateReply || this.o.messageFormat === 'text'
              ? plainReportParts(report, j.updated, !j.privateReply,followup)
              : reportParts(report, j.updated,followup);
          j.status = 'ready';
          j.outcome = 'report';
          store.save();
        } catch (e) {
          if (e instanceof AgentError && e.code === 'not_ready' && this.now() - j.createdAt < 30 * 60000) {
            j.status = 'waiting';
            j.nextAt = this.now() + 120000;
            store.save();
            return;
          }
          this.fail(j, e instanceof AgentError ? e.message : '整理失败，未发送事项通知，请稍后重新提交。');
        }
      }
    }
    for (const part of j.parts) {
      if (part.state === 'sent') continue;
      if (part.state === 'uncertain' || part.state === 'sending') {
        if ((part.nextCheckAt || 0) > this.now()) return;
        try {
          const id = await gateway.findSent(delivery, part.marker, part.startedAt || j.createdAt);
          if (j.review) return;
          if (id) {
            part.state = 'sent';
            part.messageId = id;
            store.save();
            continue;
          }
        } catch {}
        if (j.review) return;
        // Absence from history does not establish failed delivery. Never blind-retry.
        part.state = 'uncertain';
        part.checks = (part.checks || 0) + 1;
        part.nextCheckAt = this.now() + Math.min(3600000, 60000 * part.checks);
        j.status = 'uncertain';
        j.nextAt = part.nextCheckAt;
        store.save();
        this.o.onEvent?.('delivery_uncertain');
        return;
      }
      if (j.outcome === 'report') {
        try {
          this.assertBinding(j);
        } catch {
          j.status = 'failed';
          j.error = '周会绑定已变化，停止发送旧通知';
          store.save();
          return;
        }
        // Frozen cards cannot @ a user who has left the target group.
        try {
          const ids = [...JSON.stringify(part.card).matchAll(/<at (?:id=|user_id=\\?")(ou_[A-Za-z0-9]+)/g)].map(
            m => m[1],
          );
          if (ids.length) {
            const current = await gateway.members(j.chatId);
            if (ids.some(id => !current.some(m => m.id === id))) {
              j.status = 'failed';
              j.error = '发送前群成员已变化，请重新整理';
              store.save();
              return;
            }
          }
        } catch {
          j.nextAt = this.now() + 60000;
          store.save();
          return;
        }
      }
      part.state = 'sending';
      part.startedAt = this.now();
      j.status = 'sending';
      store.save();
      try {
        part.messageId = await gateway.send(delivery, part.card, part.uuid, part.msgType);
        part.state = 'sent';
        store.save();
      } catch (error) {
        if(error instanceof AgentError && ['permission','rejected'].includes(error.code)){
          part.state='ready';
          j.deliveryRejected=true;
          j.status='failed';
          j.error=error.code==='permission'?'发送权限不足，恢复权限后请重新整理':'发送被明确拒绝，请核对后重新整理';
          store.save();
          this.o.onEvent?.('job_failed');
          return;
        }
        part.state = 'uncertain';
        part.nextCheckAt = this.now() + 60000;
        j.status = 'uncertain';
        j.nextAt = part.nextCheckAt;
        store.save();
        this.o.onEvent?.('delivery_uncertain');
        return;
      }
    }
    j.status = j.outcome === 'error' ? 'failed' : 'sent';
    j.completedAt = this.now();
    if(j.status==='sent' && j.outcome==='report') {
      for(const old of Object.values(store.state.jobs)) {
        if(old.key===j.key && old.actorId===j.actorId && old.sourceChatId===j.sourceChatId &&
           old.bindingRevision===j.bindingRevision && old.status==='failed' && (old.deliveryRejected || old.review?.received===false) && !old.resolvedAt)
          old.resolvedAt=j.completedAt;
      }
    }
    store.save();
    this.o.onEvent?.(j.outcome === 'error' ? 'job_failed' : 'job_sent');
  }
  private messageParts(title: string, message: string) {
    return this.o.privateReplyOnly || this.o.messageFormat === 'text'
      ? plainTextParts(title, message.replaceAll('<', '＜').replaceAll('>', '＞'))
      : textParts(title, message);
  }
  private fail(j: Job, message: string) {
    j.error = message;
    j.outcome = 'error';
    j.parts = this.messageParts('纪要处理未完成', message);
    j.status = 'ready';
    this.o.store.save();
  }
  private assertBinding(j: Job) {
    if (this.o.store.state.bindings[j.chatId]?.revision !== j.bindingRevision)
      throw new AgentError('binding_changed', '处理期间周会绑定发生变化，请重新提交纪要。');
  }
}
