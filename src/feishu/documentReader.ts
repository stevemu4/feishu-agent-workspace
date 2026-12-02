import type { DocumentReference } from "./messageAdapter.ts";
import { getFeishuClient } from "./client.ts";

export interface ReadDocumentResult {
  title?: string;
  text: string;
}

export async function readFeishuDocument(reference: DocumentReference): Promise<ReadDocumentResult> {
  const resolved = await resolveDocument(reference);
  if (resolved.type !== "docx") {
    throw new Error(`暂时只支持读取新版文档 docx，当前文档类型是 ${resolved.type}`);
  }

  const blocks = await listDocxBlocks(resolved.token);
  const text = blocks
    .map((block) => textFromAny(block))
    .map((item) => item.trim())
    .filter(Boolean)
    .join("\n");

  if (!text) throw new Error("方案文档读取成功，但没有提取到正文文本");
  return {
    title: resolved.title || reference.title,
    text
  };
}

async function resolveDocument(reference: DocumentReference): Promise<{ type: string; token: string; title?: string }> {
  const token = reference.token || tokenFromUrl(reference.url || "");
  if (!token) throw new Error("没有识别到方案文档 token");

  if (/(?:\/wiki\/|^wikcn)/.test(reference.url || token)) {
    const response = await getFeishuClient().wiki.v2.space.getNode({ params: { token } });
    assertFeishuOk(response, "解析方案 wiki 链接");
    const node = response.data?.node;
    if (!node?.obj_token) throw new Error("wiki 节点没有返回文档 token");
    return {
      type: node.obj_type,
      token: node.obj_token,
      title: node.title
    };
  }

  const url = reference.url || "";
  if (/\/docx\//.test(url)) return { type: "docx", token, title: reference.title };
  if (/\/doc\//.test(url) || /^doxcn/.test(token)) return { type: "doc", token, title: reference.title };
  return { type: "docx", token, title: reference.title };
}

async function listDocxBlocks(documentId: string): Promise<any[]> {
  const client = getFeishuClient() as any;
  const items: any[] = [];
  let pageToken: string | undefined;
  do {
    const response = await client.docx.v1.documentBlock.list({
      path: { document_id: documentId },
      params: {
        page_size: 500,
        page_token: pageToken,
        user_id_type: "open_id"
      }
    });
    assertFeishuOk(response, "读取方案文档正文");
    items.push(...(response.data?.items || []));
    pageToken = response.data?.page_token;
  } while (pageToken);
  return items;
}

function textFromAny(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) return value.map((item) => textFromAny(item)).filter(Boolean).join("");
  if (typeof value === "object") {
    const object = value as Record<string, unknown>;
    const direct = object.content || object.text || object.title || object.name;
    const directText = direct && (typeof direct !== "object" || Array.isArray(direct)) ? textFromAny(direct) : "";
    const childrenText = Object.entries(object)
      .filter(([key]) => !["block_id", "parent_id", "children", "style", "text_element_style"].includes(key))
      .map(([, item]) => textFromAny(item))
      .filter(Boolean)
      .join("");
    return directText || childrenText;
  }
  return "";
}

function tokenFromUrl(value: string): string | undefined {
  return value.match(/\/(?:wiki|docx|docs|doc)\/([A-Za-z0-9]+)/)?.[1];
}

function assertFeishuOk(response: { code?: number; msg?: string }, action: string): void {
  if (response.code && response.code !== 0) {
    throw new Error(`${action}失败：${response.msg || response.code}`);
  }
}
