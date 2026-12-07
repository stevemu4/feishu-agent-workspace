import type { MilestoneRecord, ProjectRecord } from "../core/types.ts";
import { assertTableProject } from "../core/groupCollaboration.ts";
import { getFeishuClient } from "./client.ts";

const NAME_FIELDS = ["关键任务板块", "里程碑/节点名称", "节点名称", "任务名称", "任务"];
const OWNER_FIELDS = ["执行负责人", "负责人", "责任人"];
const START_FIELDS = ["开始日期", "实际开始", "实际开始日期"];
const PLANNED_FIELDS = ["理论日期", "计划完成时间", "计划完成日期", "截止时间"];
const STATUS_FIELDS = ["进展状态", "当前状态", "状态"];
const UNSET_PROJECT_DATE = "2099-12-31";

export function assertDeadlineRefreshSucceeded(result: { skippedReason?: string }): void {
  if (result.skippedReason) {
    throw new Error(`项目理论日期未能核验，跳过催办：${result.skippedReason}`);
  }
}

export async function refreshProjectDeadlinesFromBitable(
  project: ProjectRecord
): Promise<{ updated: number; cleared: number; skippedReason?: string }> {
  assertTableProject(project);
  const appToken = project.external?.bitableAppToken;
  if (!appToken) return { updated: 0, cleared: 0, skippedReason: "project_has_no_bitable_app_token" };

  const table = await pickTimelineTable(appToken);
  if (!table?.table_id) return { updated: 0, cleared: 0, skippedReason: "timeline_table_not_found" };

  const fields = await listFieldNames(appToken, table.table_id);
  const nameField = findField(fields, NAME_FIELDS);
  const plannedField = findField(fields, PLANNED_FIELDS);
  if (!nameField || !plannedField) {
    return { updated: 0, cleared: 0, skippedReason: "name_or_planned_field_not_found" };
  }

  const records = await listAllRecords(appToken, table.table_id);
  const rows = records
    .map((record: any) => {
      const name = textFromValue(record.fields?.[nameField])?.trim();
      if (!name) return undefined;
      return {
        name,
        plannedFinishAt: dateFromBitableValue(record.fields?.[plannedField])
      };
    })
    .filter(Boolean) as Array<{ name: string; plannedFinishAt: string | null | undefined }>;

  return applyBitableDeadlineSnapshot(project, rows);
}

export function applyBitableDeadlineSnapshot(
  project: ProjectRecord,
  rows: Array<{ name: string; plannedFinishAt: string | null | undefined }>
): { updated: number; cleared: number } {
  const deadlinesByName = new Map(rows.map((row) => [row.name.trim(), row.plannedFinishAt]));
  let updated = 0;
  let cleared = 0;

  for (const milestone of project.milestones) {
    if (!deadlinesByName.has(milestone.name.trim())) continue;
    const liveDate = deadlinesByName.get(milestone.name.trim());
    if (liveDate === undefined) continue;
    const nextDate = liveDate || UNSET_PROJECT_DATE;
    if (milestone.plannedFinishAt === nextDate) continue;
    milestone.plannedFinishAt = nextDate;
    milestone.reminderCount = 0;
    milestone.lastReminderAt = undefined;
    updated += 1;
    if (!liveDate) cleared += 1;
  }

  return { updated, cleared };
}

export async function syncProjectToBitable(project: ProjectRecord): Promise<{ updated: number; skippedReason?: string }> {
  assertTableProject(project);
  const appToken = project.external?.bitableAppToken;
  if (!appToken) return { updated: 0, skippedReason: "project_has_no_bitable_app_token" };

  const table = await pickTimelineTable(appToken);
  if (!table?.table_id) return { updated: 0, skippedReason: "timeline_table_not_found" };

  const fields = await listFieldNames(appToken, table.table_id);
  const nameField = findField(fields, NAME_FIELDS);
  if (!nameField) return { updated: 0, skippedReason: "name_field_not_found" };

  const ownerField = findField(fields, OWNER_FIELDS);
  const startField = findField(fields, START_FIELDS);
  const plannedField = findField(fields, PLANNED_FIELDS);
  const records = await listAllRecords(appToken, table.table_id);
  const milestonesByName = new Map(project.milestones.map((item) => [item.name.trim(), item]));

  const updates = records
    .map((record: any) => {
      const name = textFromValue(record.fields?.[nameField])?.trim();
      const milestone = name ? milestonesByName.get(name) : undefined;
      if (!record.record_id || !milestone) return undefined;
      const fieldsToWrite = buildFieldsToWrite(milestone, {
        ownerField,
        startField,
        plannedField
      });
      if (!Object.keys(fieldsToWrite).length) return undefined;
      return { record_id: record.record_id, fields: fieldsToWrite };
    })
    .filter(Boolean) as Array<{ record_id: string; fields: Record<string, any> }>;

  if (!updates.length) return { updated: 0 };
  const response = await getFeishuClient().bitable.v1.appTableRecord.batchUpdate({
    path: { app_token: appToken, table_id: table.table_id },
    params: { user_id_type: "open_id", ignore_consistency_check: true },
    data: { records: updates }
  });
  assertFeishuOk(response, "同步项目进度到飞书表");
  return { updated: updates.length };
}

export function buildFieldsToWrite(
  milestone: MilestoneRecord,
  fields: {
    ownerField?: string;
    startField?: string;
    plannedField?: string;
  }
): Record<string, any> {
  const output: Record<string, any> = {};
  if (!hasProgressEvidence(milestone)) return output;
  if (fields.ownerField && isRealUserId(milestone.ownerId)) {
    output[fields.ownerField] = [{ id: milestone.ownerId }];
  }
  if (fields.startField && milestone.actualStartAt) {
    output[fields.startField] = new Date(milestone.actualStartAt).getTime();
  }
  if (fields.plannedField && isRealDate(milestone.plannedFinishAt)) {
    output[fields.plannedField] = toBitableDate(milestone.plannedFinishAt);
  }
  return output;
}

function hasProgressEvidence(milestone: MilestoneRecord): boolean {
  return Boolean(
      milestone.recentUpdatedAt ||
      milestone.recentUpdateSource ||
      milestone.status !== "未开始"
  );
}

export async function pickTimelineTable(appToken: string): Promise<{ table_id?: string; name?: string } | undefined> {
  const response = await getFeishuClient().bitable.v1.appTable.list({
    path: { app_token: appToken },
    params: { page_size: 100 }
  });
  assertFeishuOk(response, "读取项目数据表列表");
  const tables = response.data?.items || [];
  let best = tables[0];
  let bestScore = -1;
  for (const table of tables) {
    if (!table.table_id) continue;
    const fields = await listFieldNames(appToken, table.table_id);
    const score = Number(Boolean(findField(fields, NAME_FIELDS))) * 3 +
      Number(Boolean(findField(fields, STATUS_FIELDS))) * 2 +
      Number(Boolean(findField(fields, PLANNED_FIELDS)));
    if (score > bestScore) {
      best = table;
      bestScore = score;
    }
  }
  return best;
}

export async function listFieldNames(appToken: string, tableId: string): Promise<string[]> {
  const response = await getFeishuClient().bitable.v1.appTableField.list({
    path: { app_token: appToken, table_id: tableId },
    params: { page_size: 100 }
  });
  assertFeishuOk(response, "读取项目表字段");
  return (response.data?.items || []).map((field: any) => String(field.field_name || ""));
}

export async function listAllRecords(appToken: string, tableId: string): Promise<any[]> {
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
    assertFeishuOk(response, "读取项目表记录");
    items.push(...(response.data?.items || []));
    pageToken = response.data?.page_token;
  } while (pageToken);
  return items;
}

function findField(fields: string[], candidates: string[]): string | undefined {
  return fields.find((field) => candidates.some((candidate) => field.trim().toLowerCase() === candidate.trim().toLowerCase()));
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

function dateFromBitableValue(value: unknown): string | null | undefined {
  if (
    value === undefined ||
    value === null ||
    value === "" ||
    (Array.isArray(value) && value.length === 0)
  ) {
    return null;
  }
  const timestamp = typeof value === "number"
    ? value
    : typeof value === "string" && /^\d{10,13}$/.test(value.trim())
      ? Number(value)
      : undefined;
  if (timestamp !== undefined) {
    const milliseconds = timestamp < 10_000_000_000 ? timestamp * 1000 : timestamp;
    const date = new Date(milliseconds);
    return Number.isNaN(date.getTime()) ? undefined : dateOnlyInShanghai(date);
  }
  const text = textFromValue(value);
  const matched = text?.match(/(20\d{2})[-/.年](\d{1,2})[-/.月](\d{1,2})/);
  if (!matched) return undefined;
  return `${matched[1]}-${String(Number(matched[2])).padStart(2, "0")}-${String(Number(matched[3])).padStart(2, "0")}`;
}

function dateOnlyInShanghai(date: Date): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(date);
  const value = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${value.year}-${value.month}-${value.day}`;
}

function isRealUserId(ownerId: string): boolean {
  return /^ou_[A-Za-z0-9]+$/.test(ownerId);
}

function isRealDate(value: string): boolean {
  return /^20\d{2}-\d{2}-\d{2}$/.test(value) && !value.startsWith("2099");
}

function toBitableDate(dateOnly: string): number {
  return new Date(`${dateOnly}T00:00:00+08:00`).getTime();
}

function assertFeishuOk(response: { code?: number; msg?: string }, action: string): void {
  if (response.code && response.code !== 0) {
    throw new Error(`${action}失败：${response.msg || response.code}`);
  }
}
