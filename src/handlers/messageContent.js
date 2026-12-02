import { extractFeishuDocLinks } from '../feishu/docs.js';
import { CONTRACT_NAME_RE } from '../util/text.js';

const SUPPORTED_FILE_RE = /\.(pdf|docx)$/i;
const LEGACY_DOC_RE = /\.doc$/i;

export function parseMessageContent(message) {
  try {
    return JSON.parse(message.content || '{}');
  } catch {
    return {};
  }
}

export function isHelpRequest(message) {
  if (message.message_type !== 'text') return false;
  const text = parseMessageContent(message).text;
  return typeof text === 'string' && /^(?:\/?帮助|\/?help)$/i.test(text.trim());
}

export function getFileCandidate(message) {
  if (message.message_type !== 'file') return null;
  const content = parseMessageContent(message);
  const fileName = content.file_name || content.name || '';
  const fileKey = content.file_key || content.fileKey;

  if (!fileName || !fileKey) return null;
  if (LEGACY_DOC_RE.test(fileName)) {
    return { unsupported: true, reason: '.doc 旧二进制格式暂不支持', fileName, fileKey };
  }
  if (!SUPPORTED_FILE_RE.test(fileName)) return null;

  return {
    fileName,
    fileKey,
    extension: fileName.toLowerCase().endsWith('.pdf') ? 'pdf' : 'docx'
  };
}

export function getTextForLinkDetection(message) {
  const content = parseMessageContent(message);
  const chunks = [];
  collectStringsAndLinks(content, chunks);
  return chunks.join('\n');
}

export function getDocLinkCandidates(message) {
  if (!['text', 'post'].includes(message.message_type)) return [];
  const content = parseMessageContent(message);
  const linkedTextCandidates = getLinkedTextCandidates(content);
  const allText = getTextForLinkDetection(message);
  const links = [];
  const seen = new Set();

  for (const candidate of linkedTextCandidates) {
    for (const link of extractFeishuDocLinks(candidate.url)) {
      const key = `${link.type}:${link.token}`;
      if (!seen.has(key)) {
        seen.add(key);
        links.push({ ...link, displayText: candidate.displayText });
      }
    }
  }

  for (const link of extractFeishuDocLinks(allText)) {
    const key = `${link.type}:${link.token}`;
    if (!seen.has(key)) {
      seen.add(key);
      links.push(link);
    }
  }

  return links;
}

export function getExplicitContractTitle(message) {
  const file = getFileCandidate(message);
  if (file && CONTRACT_NAME_RE.test(file.fileName)) return file.fileName;
  return getDocLinkCandidates(message).find((link) =>
    link.displayText && CONTRACT_NAME_RE.test(link.displayText)
  )?.displayText;
}

function collectStringsAndLinks(value, chunks) {
  if (value == null) return;
  if (typeof value === 'string') {
    chunks.push(value);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item) => collectStringsAndLinks(item, chunks));
    return;
  }
  if (typeof value === 'object') {
    for (const key of ['text', 'href', 'url', 'link', 'title', 'content']) {
      if (typeof value[key] === 'string') chunks.push(value[key]);
    }
    Object.values(value).forEach((item) => collectStringsAndLinks(item, chunks));
  }
}

function getLinkedTextCandidates(value, candidates = []) {
  if (value == null) return candidates;
  if (Array.isArray(value)) {
    value.forEach((item) => getLinkedTextCandidates(item, candidates));
    return candidates;
  }
  if (typeof value !== 'object') return candidates;

  const urls = ['href', 'url', 'link']
    .map((key) => value[key])
    .filter((item) => typeof item === 'string');
  if (urls.length) {
    const displayText = ['text', 'title', 'content', 'name']
      .map((key) => value[key])
      .filter((item) => typeof item === 'string' && !/^https?:\/\//i.test(item))
      .join(' ')
      .trim();
    urls.forEach((url) => candidates.push({ url, displayText }));
  }

  Object.values(value).forEach((item) => getLinkedTextCandidates(item, candidates));
  return candidates;
}
