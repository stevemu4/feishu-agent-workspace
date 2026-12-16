import { feishuConfig } from "./config.ts";
import { toDateOnly } from "../core/dates.ts";
import type { ProjectRecord, TemplateMilestone } from "../core/types.ts";
import { getFeishuClient } from "./client.ts";

export interface BitableTemplateInfo {
  appToken: string;
  title?: string;
  url?: string;
  source: string;
}

export interface CopiedBitableApp {
  appToken: string;
  name?: string;
  url?: string;
  permissionOpened?: boolean;
  permissionWarning?: string;
}

interface BitableTable {
  table_id?: string;
  name?: string;
}

const NAME_FIELDS = ["里程碑/节点名称", "节点名称", "里程碑", "关键任务板块", "任务名称", "任务"];
const OWNER_FIELDS = ["负责人", "责任人", "执行负责人", "owner"];
const DATE_FIELDS = ["计划完成时间", "计划完成日期", "理论日期", "截止时间", "deadline"];
const DEPENDENCY_FIELDS = ["依赖节点", "前置依赖", "依赖"];
const STATUS_FIELDS = ["当前状态", "进展状态", "状态"];
const NOTES_FIELDS = ["备注", "内容细则", "当前进度说明（一句话）", "进度说明"];

export async function resolveBitableTemplate(source: string): Promise<BitableTemplateInfo> {
  const direct = parseDirectBitableSource(source);
  if (direct) return direct;

  const wikiToken = parseWikiToken(source);
  if (!wikiToken) throw new Error("没有从链接里识别到 wiki token 或 bitable app_token");

  const client = getFeishuClient();
  const response = await client.wiki.v2.space.getNode({ params: { token: wikiToken } });
  assertFeishuOk(response, "解析飞书 wiki 模板");
  const node = response.data?.node;
  if (!node?.obj_token || node.obj_type !== "bitable") {
    throw new Error(`这个 wiki 节点不是多维表格，当前类型是 ${node?.obj_type || "未知"}`);
  }

  return {
    appToken: node.obj_token,
    title: node.title,
    url: node.url,
    source
  };
}

export async function copyBitableTemplate(source: string, projectName: string, chatId?: string): Promise<CopiedBitableApp> {
  const template = await resolveBitableTemplate(source);
  const response = await getFeishuClient().bitable.v1.app.copy({
    path: { app_token: template.appToken },
    data: {
      name: `${projectName}-项目进度表`,
      without_content: false,
      time_zone: "Asia/Shanghai"
    }
  });
  assertFeishuOk(response, "复制项目模板多维表格");
  const app = response.data?.app;
  if (!app?.app_token) throw new Error("飞书复制成功但没有返回新表 app_token");
  await renameCopiedTables(app.app_token, projectName);
  const permissionResult = await openBitableEditPermission(app.app_token, chatId);
  return {
    appToken: app.app_token,
    name: app.name,
    url: app.url,
    permissionOpened: permissionResult.ok,
    permissionWarning: permissionResult.warning
  };
}

type Drive = ReturnType<typeof getFeishuClient>["drive"]["v1"];
type SharingAccess = {
  permissionPublic: Pick<Drive["permissionPublic"], "get">;
  permissionMember: Pick<Drive["permissionMember"], "create" | "list">;
};

export async function openBitableEditPermission(
  appToken: string, chatId?: string, drive: SharingAccess = getFeishuClient().drive.v1
): Promise<{ ok: boolean; warning?: string }> {
  if (!chatId?.trim()) return { ok: false, warning: "缺少目标群，未申请授权。" };
  const path = { token: appToken };
  const params = { type: "bitable" } as const;
  const verifySharing = async () => {
    const response = await drive.permissionPublic.get({ path, params });
    const policy = response.data?.permission_public;
    return response.code === 0 && policy?.link_share_entity === "closed" &&
      policy.external_access === false && policy.invite_external === false;
  };
  const readCollaborators = async () => {
    const response = await drive.permissionMember.list({ path, params });
    const members = response.data?.items;
    if (response.code !== 0 || !Array.isArray(members)) throw new Error("协作者列表不可核验");
    let groupGranted = false;
    for (const member of members) {
      if (member.external_label) throw new Error("副本有外部协作者");
      if (member.member_type === "openchat" && member.member_id === chatId && member.perm === "edit") {
        groupGranted = true;
        continue;
      }
      if (member.member_id && (
        (member.member_type === "appid" && member.member_id === feishuConfig.appId) ||
        (member.member_type === "openid" && member.member_id === feishuConfig.appOpenId)
      )) continue;
      throw new Error("副本有未核对的协作者");
    }
    return groupGranted;
  };
  let stage = "复制后的共享范围无法核验，未申请群授权。";
  try {
    if (!await verifySharing()) return { ok: false, warning: "新表可能继承链接或外部共享，未申请群授权。请核对副本权限。" };
    stage = "未能确认副本协作者仅有当前应用或目标群，请核对副本权限。未申请新授权。";
    if (await readCollaborators()) {
      if (await verifySharing()) return { ok: true };
      return { ok: false, warning: "共享策略已变化，请核对副本权限。" };
    }
    stage = "群授权结果不明，请核对新表协作者。";
    const grant = await drive.permissionMember.create({
      path, params: { ...params, need_notification: false },
      data: { member_type: "openchat", member_id: chatId, perm: "edit", type: "chat" }
    });
    if (grant.code !== 0) return { ok: false, warning: "当前群编辑授权未获确认，请核对新表协作者。" };
    stage = "群授权请求已受理，未能核实实际权限，请核对新表协作者和外部共享。";
    if (!await readCollaborators() || !await verifySharing()) return { ok: false, warning: stage };
    return { ok: true };
  } catch {
    return { ok: false, warning: stage };
  }
}

async function renameCopiedTables(appToken: string, projectName: string): Promise<void> {
  const response = await listTablesWhenReady(appToken);
  assertFeishuOk(response, "读取复制后的数据表列表");
  for (const table of response.data?.items || []) {
    if (!table.table_id || !table.name) continue;
    const nextName = replaceProjectPlaceholder(String(table.name), projectName);
    if (nextName !== table.name) {
      const patch = await getFeishuClient().bitable.v1.appTable.patch({
        path: { app_token: appToken, table_id: table.table_id },
        data: { name: nextName }
      });
      assertFeishuOk(patch, "替换项目表名称占位符");
    }
    await renameCopiedViews(appToken, table.table_id, projectName);
  }
}

async function renameCopiedViews(appToken: string, tableId: string, projectName: string): Promise<void> {
  const response = await getFeishuClient().bitable.v1.appTableView.list({
    path: { app_token: appToken, table_id: tableId },
    params: { page_size: 100 }
  });
  assertFeishuOk(response, "读取复制后的视图列表");
  for (const view of response.data?.items || []) {
    if (!view.view_id || !view.view_name) continue;
    const nextName = replaceProjectPlaceholder(String(view.view_name), projectName);
    if (nextName === view.view_name) continue;
    const patch = await getFeishuClient().bitable.v1.appTableView.patch({
      path: { app_token: appToken, table_id: tableId, view_id: view.view_id },
      data: { view_name: nextName }
    });
    assertFeishuOk(patch, "替换项目视图名称占位符");
  }
}

export async function readMilestonesFromBitableTemplate(
  source: string,
  _fallbackOwnerId: string
): Promise<{ template: BitableTemplateInfo; tableName?: string; tableId: string; milestones: TemplateMilestone[] }> {
  const template = await resolveBitableTemplate(source);
  const table = await pickTimelineTable(template.appToken);
  if (!table.table_id) throw new Error("模板 Base 里没有可读取的数据表");

  const records = await listAllRecords(template.appToken, table.table_id);
  const milestones = records
    .map((record: any) => toMilestone(record))
    .filter((item): item is TemplateMilestone => Boolean(item));

  if (!milestones.length) {
    throw new Error(`数据表「${table.name || table.table_id}」里没有识别到里程碑记录`);
  }

  return { template, tableId: table.table_id, tableName: table.name, milestones };
}

export async function updateCopiedProjectDates(appToken: string, project: ProjectRecord): Promise<number> {
  const table = await pickTimelineTable(appToken);
  if (!table.table_id) return 0;
  const fields = await listFieldNames(appToken, table.table_id);
  const nameField = findField(fields, NAME_FIELDS);
  const dateField = findField(fields, DATE_FIELDS);
  const statusField = findField(fields, STATUS_FIELDS);
  if (!nameField || !dateField) return 0;

  const records = await listAllRecords(appToken, table.table_id);
  const milestonesByName = new Map(project.milestones.map((item) => [item.name.trim(), item]));
  const updates = records
    .map((record: any) => {
      const name = textFromValue(record.fields?.[nameField])?.trim();
      const milestone = name ? milestonesByName.get(name) : undefined;
      if (!record.record_id || !milestone) return undefined;
      if (!isRealTemplateDate(milestone.plannedFinishAt)) return undefined;
      return {
        record_id: record.record_id,
        fields: {
          [dateField]: new Date(`${milestone.plannedFinishAt}T00:00:00+08:00`).getTime(),
          ...(statusField ? { [statusField]: "待开始" } : {})
        }
      };
    })
    .filter(Boolean) as Array<{ record_id: string; fields: Record<string, string | number> }>;

  if (!updates.length) return 0;
  const response = await getFeishuClient().bitable.v1.appTableRecord.batchUpdate({
    path: { app_token: appToken, table_id: table.table_id },
    params: { user_id_type: "open_id", ignore_consistency_check: true },
    data: { records: updates }
  });
  assertFeishuOk(response, "更新项目进度表日期");
  return updates.length;
}

async function pickTimelineTable(appToken: string): Promise<BitableTable> {
  const response = await listTablesWhenReady(appToken);
  assertFeishuOk(response, "读取模板数据表列表");
  const tables = response.data?.items || [];
  if (!tables.length) throw new Error("模板 Base 里没有数据表");

  if (response.data?.has_more) throw new Error("表清单不完整，请人工核对。");
  let best: BitableTable | undefined;
  let bestScore = -1;
  for (const table of tables) {
    if (!table.table_id) continue;
    const fields = await listFieldNames(appToken, table.table_id);
    const score = scoreTimelineFields(fields);
    if (score === bestScore) best = undefined;
    if (score > bestScore) {
      best = table;
      bestScore = score;
    }
  }
  if (!best) throw new Error("进度表不唯一，请人工核对。");
  return best;
}

async function listTablesWhenReady(appToken: string): Promise<any> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= 12; attempt += 1) {
    try {
      return await getFeishuClient().bitable.v1.appTable.list({
        path: { app_token: appToken },
        params: { page_size: 100 }
      });
    } catch (error) {
      if (!isBitableCopying(error) || attempt === 12) throw error;
      lastError = error;
      await sleep(2500);
    }
  }
  throw lastError;
}

async function listFieldNames(appToken: string, tableId: string): Promise<string[]> {
  const response = await getFeishuClient().bitable.v1.appTableField.list({
    path: { app_token: appToken, table_id: tableId },
    params: { page_size: 100 }
  });
  assertFeishuOk(response, "读取模板字段");
  if (response.data?.has_more) throw new Error("字段清单不完整，请人工核对。");
  return (response.data?.items || []).map((field: any) => String(field.field_name || ""));
}

async function listAllRecords(appToken: string, tableId: string): Promise<any[]> {
  const items: any[] = [];
  let pageToken: string | undefined;
  do {
    const response = await getFeishuClient().bitable.v1.appTableRecord.list({
      path: { app_token: appToken, table_id: tableId },
      params: {
        page_size: 500,
        page_token: pageToken,
        user_id_type: "open_id"
      }
    });
    assertFeishuOk(response, "读取模板记录");
    items.push(...(response.data?.items || []));
    pageToken = response.data?.page_token;
  } while (pageToken);
  return items;
}

function toMilestone(record: any): TemplateMilestone | undefined {
  const fields = record.fields || {};
  const name = textFromFirst(fields, NAME_FIELDS);
  if (!name) return undefined;

  const plannedFinishAt = dateFromFirst(fields, DATE_FIELDS) || "2099-12-31";
  const ownerId = ownerFromFirst(fields, OWNER_FIELDS) || "unknown_owner";
  const dependencyIds = dependencyIdsFromFirst(fields, DEPENDENCY_FIELDS);
  const notes = textFromFirst(fields, NOTES_FIELDS);

  return {
    id: record.record_id || stableId(name),
    name,
    ownerId,
    plannedFinishAt,
    dependencyIds,
    notes
  };
}

function scoreTimelineFields(fields: string[]): number {
  return (
    hasAny(fields, NAME_FIELDS) * 4 +
    hasAny(fields, DATE_FIELDS) * 3 +
    hasAny(fields, STATUS_FIELDS) * 2 +
    hasAny(fields, OWNER_FIELDS) +
    hasAny(fields, NOTES_FIELDS)
  );
}

function hasAny(fields: string[], candidates: string[]): number {
  return fields.some((field) => candidates.some((candidate) => sameField(field, candidate))) ? 1 : 0;
}

function findField(fields: string[], candidates: string[]): string | undefined {
  return fields.find((field) => candidates.some((candidate) => sameField(field, candidate)));
}

function textFromFirst(fields: Record<string, unknown>, candidates: string[]): string | undefined {
  const value = valueFromFirst(fields, candidates);
  return textFromValue(value);
}

function ownerFromFirst(fields: Record<string, unknown>, candidates: string[]): string | undefined {
  const value = valueFromFirst(fields, candidates);
  if (Array.isArray(value)) {
    const first = value[0] as Record<string, unknown> | undefined;
    return textFromValue(first?.id || first?.open_id || first?.user_id || first?.name);
  }
  return textFromValue(value);
}

function dateFromFirst(fields: Record<string, unknown>, candidates: string[]): string | undefined {
  const value = valueFromFirst(fields, candidates);
  if (typeof value === "number") return toDateOnly(new Date(value));
  const text = textFromValue(value);
  if (!text) return undefined;
  const iso = text.match(/(20\d{2})[-/.年](\d{1,2})[-/.月](\d{1,2})/);
  if (iso) return toDateOnly(new Date(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3])));
  return undefined;
}

function dependencyIdsFromFirst(fields: Record<string, unknown>, candidates: string[]): string[] {
  const value = valueFromFirst(fields, candidates);
  if (!value) return [];
  if (Array.isArray(value)) {
    return value.map((item) => textFromValue(item)).filter((item): item is string => Boolean(item));
  }
  const text = textFromValue(value);
  return text ? text.split(/[,，、\s]+/).map((item) => item.trim()).filter(Boolean) : [];
}

function valueFromFirst(fields: Record<string, unknown>, candidates: string[]): unknown {
  const key = Object.keys(fields).find((field) => candidates.some((candidate) => sameField(field, candidate)));
  return key ? fields[key] : undefined;
}

function textFromValue(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === "string") return value.trim() || undefined;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) return value.map((item) => textFromValue(item)).filter(Boolean).join("").trim() || undefined;
  if (typeof value === "object") {
    const object = value as Record<string, unknown>;
    return textFromValue(object.text || object.name || object.id || object.open_id || object.user_id);
  }
  return undefined;
}

function sameField(left: string, right: string): boolean {
  return left.trim().toLowerCase() === right.trim().toLowerCase();
}

function stableId(name: string): string {
  return `node_${Buffer.from(name).toString("base64url").slice(0, 24)}`;
}

function replaceProjectPlaceholder(value: string, projectName: string): string {
  return value
    .replace(/XX项目/g, `${projectName}项目`)
    .replace(/xx项目/g, `${projectName}项目`)
    .replace(/XX/g, projectName)
    .replace(/xx/g, projectName);
}

function parseDirectBitableSource(source: string): BitableTemplateInfo | undefined {
  const match = source.match(/(?:\/base\/|[?&]app_token=)([A-Za-z0-9]+)/) || source.match(/\b([A-Za-z0-9]*bsc[A-Za-z0-9]+)\b/);
  if (!match) return undefined;
  return { appToken: match[1], source };
}

function parseWikiToken(source: string): string | undefined {
  return source.match(/\/wiki\/([A-Za-z0-9]+)/)?.[1] || source.match(/\b(wikcn[A-Za-z0-9]+)\b/)?.[1] || undefined;
}

function assertFeishuOk(response: { code?: number; msg?: string }, action: string): void {
  if (response.code && response.code !== 0) {
    throw new Error(`${action}失败：${response.msg || response.code}`);
  }
}

function isRealTemplateDate(value: string): boolean {
  return /^20\d{2}-\d{2}-\d{2}$/.test(value) && !value.startsWith("2099");
}

function isBitableCopying(error: unknown): boolean {
  const data = (error as any)?.response?.data;
  return data?.code === 1254036 || /Bitable is copying/i.test(String(data?.msg || (error as Error).message));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
