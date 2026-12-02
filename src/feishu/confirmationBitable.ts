import type { ConfirmationBackend } from "../core/confirmationCenter.ts";
import { assertTableProject } from "../core/groupCollaboration.ts";
import { validConfirmationDate, type ConfirmationItem, type ConfirmationPatch } from "../core/confirmation.ts";
import type { ProjectRecord } from "../core/types.ts";
import { getFeishuClient } from "./client.ts";
import { listAllRecords, listFieldNames, pickTimelineTable } from "./progressTableSync.ts";

const NAMES={ownerId:"执行负责人",startDate:"开始日期",plannedFinishAt:"理论日期"} as const;
export function buildConfirmedFields(patch: ConfirmationPatch): Record<string,unknown> {
  if (Object.keys(patch).some(k=>!(k in NAMES))) throw new Error("包含不允许更新的字段。");
  const fields: Record<string,unknown>={};
  if (patch.ownerId) fields[NAMES.ownerId]=[{id:patch.ownerId}];
  for (const key of ["startDate","plannedFinishAt"] as const) if (patch[key]!==undefined) {
    if (!validConfirmationDate(patch[key])) throw new Error("日期格式无效。");
    fields[NAMES[key]]=Date.parse(`${patch[key]}T00:00:00+08:00`);
  }
  return fields;
}
function readDate(value: unknown): string | undefined {
  if (value===null || value===undefined || value==="") return undefined;
  if (validConfirmationDate(value)) return value;
  const milliseconds=typeof value==="number" ? value : /^\d+$/.test(String(value)) ? Number(value) : NaN;
  if (!Number.isFinite(milliseconds)) throw new Error("飞书日期字段无法核验。");
  const day=new Date(milliseconds).toLocaleDateString("sv-SE",{timeZone:"Asia/Shanghai"});
  if (!validConfirmationDate(day)) throw new Error("飞书日期字段无法核验。"); return day;
}
export function snapshotConfirmedFields(fields: Record<string,unknown>): ConfirmationPatch {
  const owners=fields[NAMES.ownerId];
  if (owners!=null && !Array.isArray(owners)) throw new Error("负责人字段无法核验。");
  const ids=(owners as any[]||[]).map(x=>String(x.id||x.open_id||"")).filter(Boolean).sort();
  if (Array.isArray(owners) && ids.length!==owners.length) throw new Error("负责人字段无法核验。");
  return { ...(ids.length?{ownerId:ids.join(",")}:{}),startDate:readDate(fields[NAMES.startDate]),plannedFinishAt:readDate(fields[NAMES.plannedFinishAt]) };
}
export function compareConfirmation(current: ConfirmationPatch, baseline: ConfirmationPatch, desired: ConfirmationPatch): "already_applied" | "write" | "conflict" {
  const keys=Object.keys(desired) as Array<keyof ConfirmationPatch>;
  if (keys.every(k=>current[k]===desired[k])) return "already_applied";
  return keys.every(k=>current[k]===baseline[k] || current[k]===desired[k])?"write":"conflict";
}
interface BitableAccess {
  pickTable: typeof pickTimelineTable;
  fields: typeof listFieldNames;
  rows: typeof listAllRecords;
  update: (request: any) => Promise<{code?: number}>;
}
export class ConfirmationBitable implements ConfirmationBackend {
  private readonly access: BitableAccess;
  constructor(access?: BitableAccess) { this.access=access || {pickTable:pickTimelineTable,fields:listFieldNames,rows:listAllRecords,update:request=>getFeishuClient().bitable.v1.appTableRecord.update(request)}; }

  async apply(project: ProjectRecord,item: ConfirmationItem,patch: ConfirmationPatch) {
    assertTableProject(project);
    const appToken=project.external?.bitableAppToken;
    const milestone=project.milestones.find(m=>m.id===item.milestoneId);
    if (!appToken || !milestone) throw new Error("项目未绑定有效飞书表或节点。");
    const table=await this.access.pickTable(appToken);
    if (!table?.table_id) throw new Error("没有找到项目进度表。");
    const names=await this.access.fields(appToken,table.table_id);
    const nameField=["关键任务板块","里程碑/节点名称","节点名称","任务名称","任务"].find(n=>names.includes(n));
    if (!nameField || Object.keys(patch).some(k=>!names.includes(NAMES[k as keyof ConfirmationPatch]))) throw new Error("项目表缺少需要核验的字段。");
    const rows=(await this.access.rows(appToken,table.table_id)).filter(row=>{
      const raw=row.fields?.[nameField]; const text=Array.isArray(raw)?raw.map(x=>x?.text||"").join(""):String(raw||"");
      return text.trim()===milestone.name.trim();
    });
    if (rows.length!==1 || !rows[0].record_id) throw new Error("节点行不存在或重名，请先在项目表核对。");
    const row=rows[0],current=snapshotConfirmedFields(row.fields||{});
    const decision=compareConfirmation(current,item.baseline,patch);
    if (decision==="conflict") return {kind:"conflict" as const,current};
    if (decision==="write") {
      const response=await this.access.update({
        path:{app_token:appToken,table_id:table.table_id,record_id:row.record_id},
        params:{user_id_type:"open_id"},data:{fields:buildConfirmedFields(patch) as any}
      });
      if (response.code!==0) throw new Error("飞书未确认写入成功。");
    }
    return {kind:"applied" as const};
  }
}
