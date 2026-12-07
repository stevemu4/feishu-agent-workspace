import { meteredFetch } from "../monitor/telemetry.mjs";
import { extractProgressUpdate } from "../core/extractor.ts";
import type { ChatMessage, ExtractionResult, MessageContext, MilestoneStatus, ProjectRecord } from "../core/types.ts";

interface DeepSeekExtractorConfig {
  apiKey: string;
  baseUrl: string;
  model: string;
  timeoutMs: number;
  mode: "llm" | "hybrid";
}

const STATUSES = new Set<MilestoneStatus>(["未开始", "进行中", "待确认", "已完成", "已延期", "已阻塞"]);

export function createDeepSeekProgressExtractor(config: DeepSeekExtractorConfig) {
  return async (
    project: ProjectRecord,
    message: ChatMessage,
    context: MessageContext = {}
  ): Promise<ExtractionResult> => {
    const ruleResult = extractProgressUpdate(project, message, context);

    if (
      config.mode === "hybrid" &&
      ruleResult.relevant &&
      ruleResult.confidence === "high" &&
      !looksLikeProgressQuestion(message.text)
    ) {
      return ruleResult;
    }

    try {
      const llmResult = await extractWithDeepSeek(config, project, message, context);
      if (llmResult.relevant) return llmResult;
      return config.mode === "hybrid" ? ruleResult : llmResult;
    } catch (error) {
      if (config.mode === "hybrid") return ruleResult;
      return {
        relevant: false,
        confidence: "low",
        reason: `LLM 抽取失败：${(error as Error).message}`
      };
    }
  };
}

async function extractWithDeepSeek(
  config: DeepSeekExtractorConfig,
  project: ProjectRecord,
  message: ChatMessage,
  context: MessageContext
): Promise<ExtractionResult> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), config.timeoutMs);

  try {
    const response = await meteredFetch(`${config.baseUrl.replace(/\/$/, "")}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${config.apiKey}`
      },
      body: JSON.stringify({
        model: config.model,
        temperature: 0,
        response_format: { type: "json_object" },
        thinking: { type: "disabled" },
        messages: [
          {
            role: "system",
            content:
              "你是项目进度管理 Agent 的信息抽取器。只输出 JSON，不要解释。需要判断群消息是否与项目进度有关，并抽取节点、状态、日期和备注。"
          },
          {
            role: "user",
            content: buildPrompt(project, message, context)
          }
        ]
      }),
      signal: controller.signal
    });

    if (!response.ok) {
      throw new Error(`DeepSeek HTTP ${response.status}`);
    }

    const payload = await response.json() as any;
    const content = payload?.choices?.[0]?.message?.content;
    if (!content) throw new Error("DeepSeek 返回为空");
    return normalizeLlmResult(JSON.parse(content), project, message);
  } finally {
    clearTimeout(timeout);
  }
}

function buildPrompt(project: ProjectRecord, message: ChatMessage, context: MessageContext): string {
  return JSON.stringify({
    today: message.sentAt.slice(0, 10),
    project: {
      id: project.id,
      name: project.name,
      milestones: project.milestones.map((item) => ({
        id: item.id,
        name: item.name,
        ownerId: item.ownerId,
        plannedFinishAt: item.plannedFinishAt,
        status: item.status,
        dependencyIds: item.dependencyIds
      }))
    },
    message: {
      id: message.id,
      senderId: message.senderId,
      text: message.text,
      sentAt: message.sentAt,
      replyToText: context.replyTo?.text,
      candidateUsers: message.candidateUsers || []
    },
    outputSchema: {
      relevant: "boolean",
      milestoneId: "string | null，必须来自 milestones.id",
      status: "未开始 | 进行中 | 待确认 | 已完成 | 已延期 | 已阻塞 | null",
      ownerId: "string | null，只能来自 candidateUsers.id 或 senderId",
      ownerName: "string | null",
      plannedFinishAt: "YYYY-MM-DD | null，相对日期要按 today 归一化",
      note: "string | null，简短保留原始依据",
      confidence: "low | medium | high",
      reason: "string"
    },
    rules: [
      "闲聊、感谢、天气、表情、纯寒暄不是进度更新。",
      "只有能对应到某个节点，且出现完成、延期、阻塞、预计时间、计划变更、待确认等含义时才 relevant=true。",
      "如果消息来自节点负责人，可以结合 ownerId 推断节点；否则优先使用消息里明确提到的节点名。",
      "询问进度、询问是否完成不是状态更新，例如“完成了吗”不能标记为已完成。",
      "否定表达不是完成，例如“还没完成”不能标记为已完成。",
      "只有明确指派负责人时才输出 ownerId，而且 ownerId 必须来自 candidateUsers.id 或 senderId，不能编造。",
      "不要编造节点。无法确认节点时 relevant=false。"
    ]
  });
}

function normalizeLlmResult(raw: any, project: ProjectRecord, message: ChatMessage): ExtractionResult {
  if (isPureProgressQuestion(message.text)) {
    return {
      relevant: false,
      confidence: "high",
      reason: "消息是在询问进度，不是状态更新"
    };
  }
  const milestoneId = typeof raw.milestoneId === "string" ? raw.milestoneId : undefined;
  const milestoneExists = milestoneId ? project.milestones.some((item) => item.id === milestoneId) : false;
  const status = STATUSES.has(raw.status) ? raw.status as MilestoneStatus : undefined;
  const allowedUsers = new Map(
    (message.candidateUsers || []).map((item) => [item.id, item.name])
  );
  if (message.senderId) allowedUsers.set(
    message.senderId,
    allowedUsers.get(message.senderId) || "消息发送人"
  );
  const ownerId = typeof raw.ownerId === "string" && allowedUsers.has(raw.ownerId)
    ? raw.ownerId
    : undefined;
  const ownerName = ownerId ? allowedUsers.get(ownerId) : undefined;
  const plannedFinishAt = /^\d{4}-\d{2}-\d{2}$/.test(String(raw.plannedFinishAt || ""))
    ? String(raw.plannedFinishAt)
    : undefined;
  const confidence = ["low", "medium", "high"].includes(raw.confidence) ? raw.confidence : "medium";

  if (
    !raw.relevant ||
    !milestoneExists ||
    confidence === "low" ||
    (!status && !plannedFinishAt && !ownerId)
  ) {
    return {
      relevant: false,
      milestoneId: milestoneExists ? milestoneId : undefined,
      confidence,
      reason: String(raw.reason || "LLM 判断为无有效项目进度更新")
    };
  }

  return {
    relevant: true,
    milestoneId,
    status,
    ownerId,
    ownerName,
    plannedFinishAt,
    note: typeof raw.note === "string" && raw.note.trim() ? raw.note.trim() : message.text,
    confidence,
    reason: String(raw.reason || "LLM 抽取到项目进度更新")
  };
}

function looksLikeProgressQuestion(text: string): boolean {
  const trimmed = text.trim();
  return /(吗|么|是不是|是否|有没有|完成没|好了没|什么时候|进展如何|怎么样|怎样)[？?]?$/.test(trimmed);
}

function isPureProgressQuestion(text: string): boolean {
  return looksLikeProgressQuestion(text) &&
    !/(已完成|已经完成|完成了(?!吗)|做完了(?!吗)|进行中|推进中|延期了|推迟了|卡住了|已阻塞)/.test(text);
}
