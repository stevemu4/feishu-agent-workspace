export const CONTRACT_NAME_RE = /合同|协议/;

export function truncateText(text, maxChars) {
  if (!text) return '';
  if (text.length <= maxChars) return text;
  const marker = '\n\n[正文过长，已保留开头和结尾，省略中间部分]\n\n';
  const available = Math.max(0, maxChars - marker.length);
  const headLength = Math.ceil(available * 0.6);
  const tailLength = available - headLength;
  const tail = tailLength > 0 ? text.slice(-tailLength) : '';
  return `${text.slice(0, headLength)}${marker}${tail}`;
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
