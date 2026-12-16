import type { ConfirmationItem, ConfirmationPatch } from "../core/confirmation.ts";

const clean=(value: string)=>value.replace(/</g,"＜").replace(/>/g,"＞").replace(/([\\`*\[\]])/g,"\\$1");
const LABELS={pending:"待确认",deferred:"已暂缓",applying:"写入待核验",confirmed:"已确认"};
export function confirmationEditHelp(item: ConfirmationItem): string {
  return `请发送下面的指令，填写需要修改的字段：\n\n/待确认 修改 ${item.id} 节点=节点全名 负责人=张三 开始日期=2026-10-01 理论日期=2026-10-18\n\n只填写要变更的字段；取消某字段变更可填“不改”。修改后会先展示新草稿，仍需再次确认。`;
}
function fieldValue(item: ConfirmationItem,key: keyof ConfirmationPatch,value?: string): string {
  if (!value) return "未设置";
  if (key==="ownerId") return item.ownerNames[value] || "已设置负责人（姓名待匹配）";
  return value;
}
export function buildConfirmationCard(item: ConfirmationItem, canOperate: boolean): Record<string,unknown> {
  const elements: Record<string,unknown>[]=[];
  const markdown=(text:string)=>elements.push({tag:"div",text:{tag:"lark_md",content:text}});
  markdown(`**${clean(item.projectName)}**\n节点：${clean(item.milestoneName||"尚未选择；需要写表时请先修改指定节点")}\n编号：${item.id} · v${item.revision}\n\n${clean(item.reason)}`);
  const changes=(Object.keys(item.proposed) as Array<keyof ConfirmationPatch>).map(key=>{
    const label={ownerId:"执行负责人",startDate:"开始日期",plannedFinishAt:"理论日期"}[key];
    return `- ${label}：${clean(fieldValue(item,key,item.baseline[key]))} → **${clean(fieldValue(item,key,item.proposed[key]))}**`;
  });
  markdown(changes.length?`**拟更新内容**\n${changes.join("\n")}\n参考值来自记录时的项目数据；确认时会核验飞书当前值。`:"**暂无拟写入字段**\n确认仅表示已知悉该事项，不修改项目表。需要改表时，请先修改草稿。");
  if (item.target) markdown(`目标数据表 ${clean(item.target.tableId)} · 行 ${clean(item.target.recordId)}`);
  if (item.lastError) markdown(`**处理提示**\n${clean(item.lastError)}`);
  elements.push({tag:"hr"}); markdown("**原消息依据**");
  for (const evidence of item.evidence) markdown(`${clean(evidence.senderName||"群成员")} · ${clean(evidence.sentAt)}\n${clean(evidence.text.slice(0,750))}`);
  const last=item.history.at(-1);
  if (last) markdown(`最近处理：${{edited:"修改草稿",defer:"暂缓",restore:"恢复",confirm_requested:"请求确认",conflict:"发现数据变化",confirmed:"确认完成"}[last.action]||"更新"} · ${last.at}`);
  if (item.status!=="confirmed" && canOperate) {
    const actions=item.status==="deferred"?[button("恢复处理","restore",item)]:[
      button(item.status==="applying"?"核验并重试":changes.length?"确认更新":"确认知悉","confirm",item,"primary"),
      ...(item.status==="applying"?[]:[button("修改草稿","edit",item),button("暂不处理","defer",item)])
    ];
    elements.push({tag:"action",actions});
    const command=item.status==="deferred"?"恢复":"确认";
    markdown(`按钮不可用时，可发送：\n\`/待确认 ${command} ${item.id} v${item.revision}\`\n\`/待确认 修改 ${item.id} 理论日期=2026-10-18\`\n\`/待确认 暂缓 ${item.id} v${item.revision}\``);
  } else if (!canOperate && item.status!=="confirmed") markdown("由项目负责人或机器人管理员确认处理。普通成员可以查看本群事项。");
  return {config:{wide_screen_mode:true,update_multi:true},header:{template:item.status==="confirmed"?"green":"orange",title:{tag:"plain_text",content:`待确认事项中心 · ${LABELS[item.status]}`}},elements};
}
function button(text:string,action:string,item:ConfirmationItem,type="default") {
  return {tag:"button",text:{tag:"plain_text",content:text},type,value:{confirmation_id:item.id,revision:item.revision,action}};
}
