import { visibleText } from './coverage.js';
export const CONTRACT_NAME_RE = /合同|协议/;

export function truncateText(text, maxChars) {
  return visibleText(text || '', maxChars).content;
}

export function normalizeText(text) {
  return String(text || '')
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function isProbablyEmptyText(text) {
  return normalizeText(text).replace(/\s/g, '').length < 20;
}
