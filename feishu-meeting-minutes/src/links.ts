import {followupCommand} from './followup.ts';
import { isHandoffRequest } from './handoff.ts';
import type { SourceRef } from './types.ts';
export function parseLink(input: string): SourceRef | undefined {
  try {
    const u = new URL(input);
    if (u.protocol !== 'https:' || u.username || u.password || u.port || !/(^|\.)feishu\.cn$/.test(u.hostname)) return;
    const match = u.pathname.match(/^\/(docx|wiki|minutes|sheets)\/([A-Za-z0-9]+)\/?$/);
    if (!match || (match[1] === 'minutes' && match[2].length !== 24)) return;
    const sheetId = ['sheets', 'wiki'].includes(match[1]) ? u.searchParams.get('sheet') || undefined : undefined;
    if (sheetId && !/^[A-Za-z0-9]+$/.test(sheetId)) return;
    return {
      kind: match[1] as SourceRef['kind'],
      token: match[2],
      sheetId,
      url: `${u.origin}/${match[1]}/${match[2]}${sheetId ? `?sheet=${sheetId}` : ''}`,
    };
  } catch {
    return;
  }
}
export function linksIn(text: string): SourceRef[] {
  const found = new Map<string, SourceRef>();
  for (const match of text.matchAll(/https:\/\/[^\s<>"'，。！？；）】》」』、【（《「『)\]]+/g)) {
    const ref = parseLink(match[0].replace(/[.,;!]+$/,''));
    if (ref) found.set(sourceKey(ref), ref);
  }
  return [...found.values()];
}
export function sourceKey(ref: SourceRef): string {
  return `${ref.kind}:${ref.token}${ref.sheetId ? ':' + ref.sheetId : ''}`;
}

export const receiptCommand=/^\/?核验回执\s+([a-f0-9]{8})\s+(已收到|未收到)$/i;
export interface Incoming {
  id: string;
  chatId: string;
  actorId: string;
  text: string;
  sourceChatId?: string;
}
export function parseEvent(event: any, privateTargetChatId?: string, privateReplyOnly = false): Incoming | undefined {
  const m = event?.message,
    sender = event?.sender;
  if (
    !m?.message_id ||
    !m.chat_id ||
    !['group', 'p2p'].includes(m.chat_type) ||
    sender?.sender_type !== 'user' ||
    !sender.sender_id?.open_id
  )
    return;
  if (m.chat_type === 'p2p' && !privateTargetChatId) return;
  if (privateReplyOnly && m.chat_type !== 'p2p') return;
  let content: any;
  try {
    content = JSON.parse(m.content || '{}');
  } catch {
    return;
  }
  let text = '';
  if (m.message_type === 'text') text = typeof content.text === 'string' ? content.text : '';
  else if (m.message_type === 'post') {
    const post = content.content ? content : content.zh_cn || content.en_us;
    text = [
      post?.title || '',
      ...(post?.content || [])
        .flat()
        .map((x: any) => (x.tag === 'a' ? `${x.text || ''} ${x.href || ''}` : x.tag === 'text' ? x.text || '' : '')),
    ].join(' ');
  } else if (m.message_type === 'share_doc') text = content.doc_url || '';
  else return;
  // Only verified mention keys are stripped; human free text is never parsed as an identity.
  for (const mention of m.mentions || []) if (typeof mention.key === 'string') text = text.replaceAll(mention.key, ' ');
  text = text.trim();
  const handoff = isHandoffRequest(text);
  // A pasted reference inside a draft must never trigger the normal link processor.
  if (handoff && !privateReplyOnly) return;
  if (m.chat_type === 'p2p') {
    // Private submissions use an operator-configured group, never a target from text/model.
    // Administrative commands remain in the group where the binding is visible.
    const command = receiptCommand.test(text) || followupCommand.test(text) || /^\/?(?:绑定周会|重新整理|帮助|状态)(?:\s|$)/.test(text);
    if (
      privateReplyOnly
        ? !handoff && !linksIn(text).length && !command
        : (!linksIn(text).length || followupCommand.test(text)) || /^\/?(?:绑定周会|帮助|状态)(?:\s|$)/.test(text)
    )
      return;
    return {
      id: m.message_id,
      chatId: privateTargetChatId!,
      sourceChatId: m.chat_id,
      actorId: sender.sender_id.open_id,
      text,
    };
  }
  return { id: m.message_id, chatId: m.chat_id, actorId: sender.sender_id.open_id, text };
}
