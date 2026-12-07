import { meteredFetch } from "../monitor/telemetry.mjs";
import { toDateOnly } from "../core/dates.ts";

export interface PlanSchedule {
  projectName?: string;
  launchStart?: string;
  launchEnd?: string;
  summary?: string;
}

interface PlanExtractorConfig {
  apiKey?: string;
  baseUrl: string;
  model: string;
  timeoutMs: number;
}

export class DeepSeekPlanExtractor {
  private readonly config: PlanExtractorConfig;

  constructor(config: PlanExtractorConfig) {
    this.config = config;
  }

  async extract(input: { messageText: string; documentTitle?: string; documentText: string; baseDate: Date }): Promise<PlanSchedule> {
    const fallback = extractByRules(input.messageText, input.documentTitle, input.documentText, input.baseDate);
    if (!this.config.apiKey) return fallback;

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.config.timeoutMs);
    try {
      const response = await meteredFetch(`${this.config.baseUrl.replace(/\/$/, "")}/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${this.config.apiKey}`
        },
        body: JSON.stringify({
          model: this.config.model,
          temperature: 0.1,
          thinking: { type: "disabled" },
          messages: [
            {
              role: "system",
              content:
                "你是项目排期信息抽取器。只输出 JSON，不要解释。字段：projectName, launchStart, launchEnd, summary。日期必须是 YYYY-MM-DD；没有就省略字段。"
            },
            {
              role: "user",
              content:
                `当前日期：${toDateOnly(input.baseDate)}\n` +
                `消息：${input.messageText}\n` +
                `文档标题：${input.documentTitle || ""}\n` +
                `文档正文：\n${input.documentText.slice(0, 12000)}`
            }
          ]
        }),
        signal: controller.signal
      });
      if (!response.ok) throw new Error(`DeepSeek HTTP ${response.status}`);
      const payload = await response.json() as any;
      const raw = String(payload?.choices?.[0]?.message?.content || "").trim();
      const parsed = JSON.parse(raw.replace(/^```json\s*|\s*```$/g, ""));
      return normalizeSchedule(parsed, fallback);
    } catch {
      return fallback;
    } finally {
      clearTimeout(timeout);
    }
  }
}

export function extractByRules(messageText: string, documentTitle = "", documentText: string, baseDate: Date): PlanSchedule {
  const combined = `${messageText}\n${documentTitle}\n${documentText}`;
  const range = combined.match(/(\d{1,2})月(\d{1,2})[日号]?\s*[-~至到—–]\s*(?:(\d{1,2})月)?(\d{1,2})[日号]?/);
  const projectName =
    documentTitle.match(/【[^】]+】\s*(.+?)(?:阅读|方案|$)/)?.[1]?.trim() ||
    messageText.match(/【[^】]+】\s*(.+?)(?:阅读|方案|$)/)?.[1]?.trim() ||
    documentTitle.trim() ||
    undefined;

  if (!range) return { projectName, summary: "未从方案中识别到明确上线时间" };

  const year = baseDate.getFullYear();
  const startMonth = Number(range[1]);
  const startDay = Number(range[2]);
  const endMonth = Number(range[3] || range[1]);
  const endDay = Number(range[4]);

  return {
    projectName,
    launchStart: toDateOnly(new Date(year, startMonth - 1, startDay)),
    launchEnd: toDateOnly(new Date(year, endMonth - 1, endDay)),
    summary: `上线日期 ${startMonth}月${startDay}日-${endMonth}月${endDay}日`
  };
}

function normalizeSchedule(value: any, fallback: PlanSchedule): PlanSchedule {
  return {
    projectName: stringValue(value.projectName) || fallback.projectName,
    launchStart: dateValue(value.launchStart) || fallback.launchStart,
    launchEnd: dateValue(value.launchEnd) || fallback.launchEnd,
    summary: stringValue(value.summary) || fallback.summary
  };
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function dateValue(value: unknown): string | undefined {
  const text = stringValue(value);
  if (!text || !/^20\d{2}-\d{2}-\d{2}$/.test(text)) return undefined;
  return text;
}
