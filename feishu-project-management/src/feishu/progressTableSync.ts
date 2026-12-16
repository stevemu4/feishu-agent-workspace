import type { MilestoneRecord, ProjectRecord } from "../core/types.ts";
import { validConfirmationDate } from "../core/confirmation.ts";
import { assertTableProject } from "../core/groupCollaboration.ts";
import { getFeishuClient } from "./client.ts";

const NAME_FIELDS = ["关键任务板块", "里程碑/节点名称", "节点名称", "任务名称", "任务"];
const OWNER_FIELDS = ["执行负责人", "负责人", "责任人"];
const FINISH_FIELDS = ["实际完成日期", "实际完成时间", "实际完成"];
const PLANNED_FIELDS = ["理论日期", "计划完成时间", "计划完成日期", "截止时间"];
const STATUS_FIELDS = ["进展状态", "当前状态", "状态"];
const UNSET_PROJECT_DATE = "2099-12-31";

export function assertDeadlineRefreshSucceeded(result: { skippedReason?: string }): void {
  if (result.skippedReason) {
    const reasons: Record<string, string> = {
      project_has_no_bitable_app_token: "当前项目未绑定项目表",
      timeline_table_not_found: "无法确定唯一进度表",
      bound_table_changed: "项目表绑定已变化",
      name_deadline_owner_or_completion_not_unique: "请核对节点名称、理论日期、执行负责人和实际完成日期列，确保每项只有一列"
    };
    throw new Error(`未能核验项目表，跳过催办。${reasons[result.skippedReason] || "请核对表格字段"}。`);
  }
}

export async function refreshProjectDeadlinesFromBitable(
  project: ProjectRecord
): Promise<{ updated: number; cleared: number; skippedReason?: string; skipped?:number }> {
  assertTableProject(project);
  const appToken = project.external?.bitableAppToken;
  if (!appToken) return { updated: 0, cleared: 0, skippedReason: "project_has_no_bitable_app_token" };

  const table = await pickTimelineTable(appToken);
  if (!table?.table_id) return { updated: 0, cleared: 0, skippedReason: "timeline_table_not_found" };

  if (project.external?.tableId && project.external.tableId !== table.table_id) {
    return { updated: 0, cleared: 0, skippedReason: "bound_table_changed" };
  }
  const fields = await listFieldNames(appToken, table.table_id);
  const records = await listAllRecords(appToken, table.table_id);
  return applyLiveReminderRows(project, fields, records);
}

export function applyLiveReminderRows(project: ProjectRecord, fields: string[],
  records: Array<{record_id?: string; fields?: Record<string,unknown>}>
): {updated:number; cleared:number; skippedReason?:string; skipped?:number} {
  const name = findField(fields, NAME_FIELDS), date = findField(fields, PLANNED_FIELDS);
  const owner = findField(fields, OWNER_FIELDS), finish = findField(fields, FINISH_FIELDS);
  const status = findField(fields, STATUS_FIELDS);
  if (!name || !date || !owner || !finish) {
    return {updated:0,cleared:0,skippedReason:"name_deadline_owner_or_completion_not_unique"};
  }
  let updated=0, cleared=0, skipped=0;
  for (const node of project.milestones) {
    const key=node.name.trim();
    const matches=records.filter(row => textFromValue(row.fields?.[name])===key);
    const target=project.external?.rows?.filter(row => row.name===key);
    const row=matches[0];
    const fields=row?.fields||{};
    const people=fields[owner];
    const person=Array.isArray(people)&&people.length===1 ? people[0] : undefined;
    const ownerId=person?.id || person?.open_id;
    const planned=dateFromBitableValue(fields[date]), finished=dateFromBitableValue(fields[finish]);
    const nextStatus=status ? textFromValue(fields[status]) : undefined;
    const before=JSON.stringify(node);
    if (matches.length!==1 || !row.record_id || project.milestones.filter(m=>m.name.trim()===key).length!==1 ||
      target && (target.length!==1 || target[0].recordId!==row.record_id)) {
      node.reminderSkipReason="节点缺失、重名或绑定已变化";
    } else if (finished===undefined || finished!==null && !validConfirmationDate(finished)) {
      node.reminderSkipReason="实际完成日期无法核验";
    } else {
      node.actualFinishAt=finished ? `${finished}T00:00:00+08:00` : undefined;
      if (nextStatus && ["未开始","进行中","待确认","已完成","已延期","已阻塞"].includes(nextStatus)) {
        node.status=nextStatus as MilestoneRecord["status"];
      }
      const verifiedOwner=typeof ownerId==="string" && isRealUserId(ownerId);
      const verifiedDate=planned && validConfirmationDate(planned) && isRealDate(planned);
      const deadline=verifiedDate ? planned : UNSET_PROJECT_DATE;
      const nextOwner=verifiedOwner ? ownerId : "unknown_owner";
      if (node.ownerId!==nextOwner || node.plannedFinishAt!==deadline) {
        node.reminderCount=0; node.lastReminderAt=undefined;
      }
      if (!verifiedDate && node.plannedFinishAt!==UNSET_PROJECT_DATE) cleared++;
      node.plannedFinishAt=deadline; node.ownerId=nextOwner;
      node.reminderSkipReason=!verifiedDate ? "无有效理论日期" : !verifiedOwner ? "无唯一负责人" : undefined;
    }
    if (node.reminderSkipReason) skipped++;
    if (before!==JSON.stringify(node)) updated++;
  }
  return {updated,cleared,skipped};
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
  // Legacy integrations must never infer a bulk patch from cached milestones.
  return { updated: 0, skippedReason: "human_confirmation_required" };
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
  if (response.data?.has_more) throw new Error("项目表清单不完整，请人工核验。");
  let best: (typeof tables)[number] | undefined;
  let bestScore = -1;
  for (const table of tables) {
    if (!table.table_id) continue;
    const fields = await listFieldNames(appToken, table.table_id);
    const score = Number(Boolean(findField(fields, NAME_FIELDS))) * 3 +
      Number(Boolean(findField(fields, STATUS_FIELDS))) * 2 +
      Number(Boolean(findField(fields, PLANNED_FIELDS)));
    if (score === bestScore) best = undefined;
    if (score > bestScore) {
      best = table;
      bestScore = score;
    }
  }
  return bestScore >= 3 ? best : undefined;
}

export async function listFieldNames(appToken: string, tableId: string): Promise<string[]> {
  const response = await getFeishuClient().bitable.v1.appTableField.list({
    path: { app_token: appToken, table_id: tableId },
    params: { page_size: 100 }
  });
  assertFeishuOk(response, "读取项目表字段");
  if (response.data?.has_more) throw new Error("项目表字段清单不完整，请人工核验。");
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
  const matched=fields.filter(field => candidates.includes(field.trim()));
  return matched.length===1 ? matched[0] : undefined;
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
  return /^ou_[A-Za-z0-9_-]+$/.test(ownerId);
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
