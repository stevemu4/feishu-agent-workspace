import { normalizeMentionedDate } from "./dates.ts";
import type { ChatMessage, ExtractionResult, MilestoneRecord, MessageContext, MilestoneStatus, ProjectRecord } from "./types.ts";

const COMPLETION_RE = /(已完成|已经完成|完成了(?!吗)|做完了(?!吗)|搞定了(?!吗)|结束了(?!吗)|定稿了(?!吗)|\bdone\b)/i;
const CONFIRM_RE = /(待确认|请确认|麻烦确认|看看有没有问题)/;
const BLOCKED_RE = /(卡住|卡点|阻塞|被阻塞|等.+才能|依赖.+没|推进不了|有风险)/;
const DELAY_RE = /(延期|延后|来不及|赶不上|推迟|要晚|delay)/i;
const IN_PROGRESS_RE = /(进行中|推进中|在做|处理中|这周.+完|本周.+完|周[一二三四五六日天].+完|能.+完|预计.+完)/;
const NOT_STARTED_RE = /(未开始|还没开始|没开始)/;
const NOT_COMPLETED_RE = /(未完成|没完成|没有完成|还没做完|尚未完成)/;
const QUESTION_RE = /(吗|么|是不是|是否|有没有|完成没|好了没|什么时候|进展如何|怎么样|怎样)[？?]?$/;
const OWNER_ASSIGNMENT_RE = /(执行负责人|负责人|责任人|由|交给|是我负责|我来负责|我负责)/;
const DIRECT_PROGRESS_WORDS_RE = /(进度|节点|里程碑|未开始|进行中|推进中|在做|处理中|完成|做完|搞定|确认|延期|推迟|卡住|阻塞|计划|预计|负责人|责任人|执行负责人|由.+负责|我来负责|我负责|交给|deadline|DDL|本周|这周|下周|今天|明天|后天|\d{1,2}月\d{1,2}|周[一二三四五六日天])/i;
const OWNER_INFER_PROGRESS_WORDS_RE = /(完成|做完|搞定|确认|延期|推迟|卡住|阻塞|计划完成|预计.+完|这周.+完|本周.+完|周[一二三四五六日天].+完|能.+完|deadline|DDL)/i;

export function extractProgressUpdate(
  project: ProjectRecord,
  message: ChatMessage,
  context: MessageContext = {}
): ExtractionResult {
  const combinedText = context.replyTo ? `${context.replyTo.text}\n${message.text}` : message.text;
  const directMatch = project.milestones.find((milestone) => combinedText.includes(milestone.name));
  const milestone = directMatch ?? findOwnerMilestone(project.milestones, message.text, message.senderId);
  const hasProgressWords = directMatch
    ? DIRECT_PROGRESS_WORDS_RE.test(combinedText)
    : OWNER_INFER_PROGRESS_WORDS_RE.test(message.text);

  if (!milestone || !hasProgressWords) {
    return {
      relevant: false,
      confidence: "low",
      reason: !milestone ? "没有匹配到项目节点" : "没有进度相关表达"
    };
  }

  const owner = inferOwner(message.text, message.senderId, message.candidateUsers || []);
  const status = inferStatus(message.text);
  const plannedFinishAt = normalizeMentionedDate(message.text, new Date(message.sentAt));

  if (!status && !plannedFinishAt && !owner) {
    return {
      relevant: false,
      milestoneId: milestone.id,
      confidence: "low",
      reason: "匹配到节点但没有可写入的状态或时间"
    };
  }

  return {
    relevant: true,
    milestoneId: milestone.id,
    status,
    ownerId: owner?.id,
    ownerName: owner?.name,
    plannedFinishAt,
    note: summarize(message.text),
    confidence: status || owner ? "high" : "medium",
    reason: "匹配到节点并抽取到进度字段"
  };
}

function findOwnerMilestone(
  milestones: MilestoneRecord[],
  text: string,
  senderId: string
): MilestoneRecord | undefined {
  if (!OWNER_INFER_PROGRESS_WORDS_RE.test(text)) return undefined;

  const activeByOwner = milestones.filter(
    (milestone) => milestone.ownerId === senderId && milestone.status !== "已完成"
  );
  if (activeByOwner.length === 1) return activeByOwner[0];

  return undefined;
}

function inferStatus(text: string): MilestoneStatus | undefined {
  if (BLOCKED_RE.test(text)) return "已阻塞";
  if (DELAY_RE.test(text)) return "已延期";
  if (CONFIRM_RE.test(text)) return "待确认";
  if (NOT_STARTED_RE.test(text)) return "未开始";
  if (NOT_COMPLETED_RE.test(text)) {
    return IN_PROGRESS_RE.test(text) ? "进行中" : undefined;
  }
  if (QUESTION_RE.test(text.trim()) && !COMPLETION_RE.test(text)) return undefined;
  if (COMPLETION_RE.test(text)) return "已完成";
  if (IN_PROGRESS_RE.test(text)) return "进行中";
  return undefined;
}

export function inferOwner(
  text: string,
  senderId: string,
  candidates: Array<{ id: string; name: string }>
): { id: string; name: string } | undefined {
  if (!OWNER_ASSIGNMENT_RE.test(text)) return undefined;
  if (/[?？]|不负责|不是我|谁负责|是否|暂定/.test(text)) return undefined;
  if (/(?:我来负责|我负责|由我负责|负责人是我)/.test(text) && senderId) {
    const sender = candidates.find((item) => item.id === senderId);
    return { id: senderId, name: sender?.name || "消息发送人" };
  }

  const matches = candidates.filter(candidate => {
    if (!candidate.id || !candidate.name) return false;
    const pos = text.indexOf(candidate.name);
    if (pos < 0) return false;
    const before = text.slice(0, pos);
    const after = text.slice(pos + candidate.name.length);
    return /(?:负责人|责任人|交给|由)\s*(?:是|为|[:：])?\s*@?$/.test(before) || /^\s*(?:来)?负责/.test(after);
  });
  return matches.length === 1 ? matches[0] : undefined;
}

function summarize(text: string): string {
  return text.length > 120 ? `${text.slice(0, 117)}...` : text;
}
