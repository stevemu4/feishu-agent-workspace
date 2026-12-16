// Only use the single action explicitly typed by its author. Do not fetch a report,
// resolve people or infer an assignee from a coordinator or the actor.
const command = /^\/?移交模板(?:[\s：:]|$)/;
export function isHandoffRequest(text: string): boolean {
  return command.test(text);
}

export function handoffTemplate(text: string): string {
  const input = text.replace(command, '').trim();
  const usage = '请按单行填写「移交模板 项目｜行动｜执行人｜计划日期｜必要依据」。未知项留空，保留分隔符。';
  const fields = input ? input.split(/[|｜]/).map(field => field.trim()) : ['', '', '', '', ''];
  const [project, action, actor, date, basis] = fields;
  if (input && (fields.length !== 5 || !project || !action)) return usage;
  if (input.length > 300 || /[\r\n<>@＠]|https?:|www\.|feishu\.cn|(?:ou|oc|on|om)_/i.test(input))
    return '请只写一条可分享的简短行动。不要包含链接、人员标识、提及或整份原文。';
  if (date && (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) ||
    new Date(date).toISOString().slice(0, 10) !== date))
    return '请填写有效日期 YYYY-MM-DD，或留空待确认。';

  return [
    '文字草稿仅回复本人私聊，未发群，未写表。请核对分享权限、目标群和执行人，勿用统筹人代替执行人。',
    input ? '' : usage,
    '如需交接，请自行删改下方摘要，经授权后仅分享该摘要，再回复群内原消息发送 /待确认 收录。收录后仍需项目负责人复核。',
    '\n【会后行动·待确认】',
    '项目：' + (project || '待填写'),
    '行动：' + (action || '待填写'),
    '执行人：' + (actor || '待确认'),
    '计划日期：' + (date || '待确认'),
    '必要依据：' + (basis || '待补充'),
  ].filter(Boolean).join('\n');
}
