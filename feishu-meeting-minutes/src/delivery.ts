import { createHash } from 'node:crypto';

import type { InboxEntry, State } from './types.ts';

// A legacy direct message could have been captured in either mode. Never infer consent from a restart.
export function acceptsInboxEntry(entry: InboxEntry, privateOnly: boolean): boolean {
  if (entry.privateReply === undefined) return !entry.sourceChatId && !privateOnly;
  return entry.privateReply === privateOnly;
}

export function pausedInboxCount(state: State, privateOnly: boolean): number {
  return Object.values(state.inbox ?? {}).filter(entry => !acceptsInboxEntry(entry, privateOnly)).length;
}

const prefix = 'text-sha256:';

// Internal only: no identifier is appended to the message shown in Feishu.
export function textMarker(text: string): string {
  return prefix + createHash('sha256').update(text).digest('hex');
}

export function matchesDeliveryContent(content: string, marker: string): boolean {
  if (!marker.startsWith(prefix)) return !!marker && content.includes(marker);
  try {
    const body = JSON.parse(content);
    return typeof body.text === 'string' && textMarker(body.text) === marker;
  } catch {
    return false;
  }
}

export function isContentMarker(marker: string): boolean {
  return marker.startsWith(prefix);
}
