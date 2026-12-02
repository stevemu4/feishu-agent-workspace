import { isValidDateString } from './safety.js';
export function parseTargetDate(text, now = new Date()) {
  const normalized = text.replace(/\s+/g, ' ').trim();
  const utc8Now = new Date(now.getTime() + 8 * 60 * 60 * 1000);
  const y = utc8Now.getUTCFullYear();
  const currentMonth = utc8Now.getUTCMonth() + 1;

  if (/今天/.test(normalized)) return formatDateUTC8(utc8Now);
  if (/昨天/.test(normalized)) return formatDateUTC8(addDaysUTC(utc8Now, -1));
  if (/前天/.test(normalized)) return formatDateUTC8(addDaysUTC(utc8Now, -2));

  const iso = normalized.match(/(20\d{2})[-/.年](\d{1,2})[-/.月](\d{1,2})日?/);
  if (iso) return `${iso[1]}-${pad2(iso[2])}-${pad2(iso[3])}`;

  const md = normalized.match(/(\d{1,2})\s*月\s*(\d{1,2})\s*日?/);
  if (md) return `${y}-${pad2(md[1])}-${pad2(md[2])}`;

  const dayOnly = normalized.match(/(?:^|[^\d])(\d{1,2})\s*(?:号|日)(?:[^\d]|$)/);
  if (dayOnly) return `${y}-${pad2(currentMonth)}-${pad2(dayOnly[1])}`;

  return null;
}

export function parseDateRange(text, now = new Date()) {
  const normalized = text.replace(/\s+/g, ' ').trim();
  const utc8Now = new Date(now.getTime() + 8 * 60 * 60 * 1000);
  const y = utc8Now.getUTCFullYear();
  const currentMonth = utc8Now.getUTCMonth() + 1;

  const recent = normalized.match(/最近\s*(\d+)\s*天/);
  if (recent) {
    const days = Number(recent[1]);
    if (!Number.isSafeInteger(days) || days < 1 || days > 14) return { error: "一次支持1至14天；最近30天请拆成不超过14天的区间，不会自动缩短。" };
    return {
      startDate: formatDateUTC8(addDaysUTC(utc8Now, -(days - 1))),
      endDate: formatDateUTC8(utc8Now),
    };
  }


  const full = normalized.match(/(20\d{2})[-/.年](\d{1,2})[-/.月](\d{1,2})日?\s*(?:到|至|-|~|—)\s*(?:(20\d{2})[-/.年])?(\d{1,2})[-/.月](\d{1,2})日?/);
  if (full) {
    const startYear = full[1];
    const endYear = full[4] || startYear;
    return {
      startDate: `${startYear}-${pad2(full[2])}-${pad2(full[3])}`,
      endDate: `${endYear}-${pad2(full[5])}-${pad2(full[6])}`,
    };
  }

  const monthToMonth = normalized.match(/(\d{1,2})\s*月\s*(\d{1,2})\s*(?:日|号)?\s*(?:到|至|-|~|—)\s*(\d{1,2})\s*月\s*(\d{1,2})\s*(?:日|号)?/);
  if (monthToMonth) {
    const startMonth = Number(monthToMonth[1]);
    const endMonth = Number(monthToMonth[3]);
    const endYear = endMonth < startMonth ? y + 1 : y;
    return {
      startDate: `${y}-${pad2(startMonth)}-${pad2(monthToMonth[2])}`,
      endDate: `${endYear}-${pad2(endMonth)}-${pad2(monthToMonth[4])}`,
    };
  }

  const sameMonth = normalized.match(/(\d{1,2})\s*月\s*(\d{1,2})\s*(?:日|号)?\s*(?:到|至|-|~|—)\s*(\d{1,2})\s*(?:日|号)?/);
  if (sameMonth) {
    return {
      startDate: `${y}-${pad2(sameMonth[1])}-${pad2(sameMonth[2])}`,
      endDate: `${y}-${pad2(sameMonth[1])}-${pad2(sameMonth[3])}`,
    };
  }

  const dayOnly = normalized.match(/(\d{1,2})\s*(?:日|号)?\s*(?:到|至|-|~|—)\s*(\d{1,2})\s*(?:日|号)/);
  if (dayOnly) {
    return {
      startDate: `${y}-${pad2(currentMonth)}-${pad2(dayOnly[1])}`,
      endDate: `${y}-${pad2(currentMonth)}-${pad2(dayOnly[2])}`,
    };
  }

  if (/上周/.test(normalized)) {
    const day = utc8Now.getUTCDay() || 7;
    return { startDate: formatDateUTC8(addDaysUTC(utc8Now, -(day + 6))), endDate: formatDateUTC8(addDaysUTC(utc8Now, -day)) };
  }
  if (/本周|这周|一周|周报/.test(normalized)) {
    const day = utc8Now.getUTCDay() || 7;
    return {
      startDate: formatDateUTC8(addDaysUTC(utc8Now, -(day - 1))),
      endDate: formatDateUTC8(utc8Now),
    };
  }

  return null;
}

export function isValidDateRange(range) {
  if (!range || range.error) return false;
  if (!isValidDateString(range.startDate) || !isValidDateString(range.endDate)) return false;
  const start = new Date(`${range.startDate}T00:00:00.000Z`);
  const end = new Date(`${range.endDate}T00:00:00.000Z`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return false;
  const days = Math.round((end - start) / 86400000) + 1;
  return days >= 1 && days <= 14;
}


const pad2 = value => String(value).padStart(2,'0');
function addDaysUTC(date, days) { const result = new Date(date); result.setUTCDate(result.getUTCDate()+days); return result; }
function formatDateUTC8(date) { return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth()+1)}-${pad2(date.getUTCDate())}`; }
export const HELP_TEXT = `消费资讯助手
• 日报／来一份日报：默认昨天；今天日报、10月19日日报、刷新昨天日报
• 同日期、同偏好的日报默认返回同一期定稿；明确说“刷新／重新生成”才重新采集，并标注新版次
• 本周周报：本周一至今天（周一也可）；上周周报：上周一至周日
• 最近7天简报／2026-10-01到2026-10-14简报：一次1至14天，超限明确提示
• 关注品牌 喜茶、瑞幸／取消关注品牌 喜茶／查看偏好
• 偏好来源 foodaily.com／屏蔽来源 example.com／取消屏蔽来源 example.com／取消偏好来源 foodaily.com／清空偏好
• 直接发新闻链接：读原文分析；直接发图片：识别图片内容（群内请@我或用带图片的富文本消息）
• 追问 茶饮第1条 …／追问 快消第2条 …／追问 …：基于本会话最近收到的报告、链接或图片
• 状态／用量／本月用量：查看运行情况及本机调用估算
偏好按会话保存；群内修改仅群主、群管理员或配置的管理者可用。私聊偏好不改变群日报。
没有足够原文就少写，不凑条数。自媒体热点已暂停。`;
export function parseReportCommand(text, now = new Date()) {
  if (!/(日报|周报|简报|消费|茶饮|快消|生成|生产|来一个|来一份|跑一下|补一份|指定日期|重新|重跑|刷新|最近|本周|这周|上周)/.test(text)) return null;
  const range = parseDateRange(text, now);
  if (range?.error) return range;
  if (range) return isValidDateRange(range) ? { kind:'range', ...range } : { error:'日期区间无效。请使用真实日期、开始不晚于结束、总计1至14天。' };
  const targetDate = parseTargetDate(text, now) || formatDateUTC8(addDaysUTC(new Date(now.getTime()+8*3600000),-1));
  if (!isValidDateString(targetDate)) return { error:'日期不存在，请使用真实日期。' };
  return { kind:'daily', targetDate };
}
