import { createHash } from 'node:crypto';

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
