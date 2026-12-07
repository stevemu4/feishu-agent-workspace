import { getClient } from './client.js';
import { normalizeText } from '../util/text.js';

const DOCX_LINK_RE = /https?:\/\/[^\s"'<>]*(?:feishu|larksuite)\.cn\/docx\/([A-Za-z0-9]+)/gi;
const WIKI_LINK_RE = /https?:\/\/[^\s"'<>]*(?:feishu|larksuite)\.cn\/wiki\/([A-Za-z0-9]+)/gi;

export function extractFeishuDocLinks(text) {
  const links = [];
  const seen = new Set();

  for (const match of text.matchAll(DOCX_LINK_RE)) {
    const key = `docx:${match[1]}`;
    if (!seen.has(key)) {
      seen.add(key);
      links.push({ type: 'docx', token: match[1], url: match[0] });
    }
  }

  for (const match of text.matchAll(WIKI_LINK_RE)) {
    const key = `wiki:${match[1]}`;
    if (!seen.has(key)) {
      seen.add(key);
      links.push({ type: 'wiki', token: match[1], url: match[0] });
    }
  }

  return links;
}

export async function readDocxDocument(documentId) {
  const info = await getClient().docx.v1.document.get({
    path: { document_id: documentId }
  });
  assertFeishuOk(info, '读取 docx 文档信息失败');

  const raw = await getClient().docx.v1.document.rawContent({
    path: { document_id: documentId }
  });
  assertFeishuOk(raw, '读取 docx 文档正文失败');

  return {
    title: info.data?.document?.title || documentId,
    content: normalizeText(raw.data?.content || ''),
    objectType: 'docx',
    objectToken: documentId
  };
}

export async function readWikiDocument(wikiToken) {
  const nodeRes = await getClient().wiki.v2.space.getNode({
    params: {
      token: wikiToken,
      obj_type: 'wiki'
    }
  });
  assertFeishuOk(nodeRes, '读取 wiki 节点失败');

  const node = nodeRes.data?.node;
  if (!node) throw new Error('wiki 节点不存在或应用无阅读权限');
  if (node.obj_type !== 'docx') {
    throw new Error(`暂不支持读取 wiki 节点类型：${node.obj_type}`);
  }

  const raw = await getClient().docx.v1.document.rawContent({
    path: { document_id: node.obj_token }
  });
  assertFeishuOk(raw, '读取 wiki 对应 docx 正文失败');

  return {
    title: node.title || node.obj_token,
    content: normalizeText(raw.data?.content || ''),
    objectType: node.obj_type,
    objectToken: node.obj_token,
    wikiToken
  };
}

function assertFeishuOk(res, message) {
  if (typeof res?.code === 'number' && res.code !== 0) {
    throw new Error(`${message}: ${res.msg || res.code}`);
  }
}
