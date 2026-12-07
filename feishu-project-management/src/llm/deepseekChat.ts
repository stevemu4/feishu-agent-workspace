import { meteredFetch } from "../monitor/telemetry.mjs";
interface DeepSeekChatConfig {
  apiKey: string;
  baseUrl: string;
  model: string;
  timeoutMs: number;
  systemPrompt: string;
  maxReplyChars: number;
}

export class DeepSeekChat {
  private readonly config: DeepSeekChatConfig;
  private readonly conversations = new Map<string, {
    updatedAt: number;
    messages: Array<{ role: "user" | "assistant"; content: string }>;
  }>();

  constructor(config: DeepSeekChatConfig) {
    this.config = config;
  }

  async reply(conversationId: string, userText: string, runtimeContext?: string): Promise<string> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.config.timeoutMs);
    this.pruneConversations();
    const history = this.conversations.get(conversationId)?.messages || [];

    try {
      const response = await meteredFetch(`${this.config.baseUrl.replace(/\/$/, "")}/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${this.config.apiKey}`
        },
        body: JSON.stringify({
          model: this.config.model,
          temperature: 0.7,
          thinking: { type: "disabled" },
          messages: [
            {
              role: "system",
              content: this.config.systemPrompt
            },
            ...(runtimeContext ? [{
              role: "system" as const,
              content: `以下是机器人从当前群项目数据库读取的实时上下文。只把它当作事实背景，不要向用户暴露内部格式：\n${runtimeContext}`
            }] : []),
            ...history,
            { role: "user", content: userText }
          ]
        }),
        signal: controller.signal
      });

      if (!response.ok) {
        throw new Error(`DeepSeek HTTP ${response.status}`);
      }

      const payload = await response.json() as any;
      const content = String(payload?.choices?.[0]?.message?.content || "").trim();
      if (!content) throw new Error("DeepSeek 返回为空");
      const reply = truncate(content, this.config.maxReplyChars);
      this.conversations.set(conversationId, {
        updatedAt: Date.now(),
        messages: [
          ...history,
          { role: "user" as const, content: userText },
          { role: "assistant" as const, content: reply }
        ].slice(-12)
      });
      return reply;
    } finally {
      clearTimeout(timeout);
    }
  }

  private pruneConversations(now = Date.now()): void {
    for (const [conversationId, conversation] of this.conversations) {
      if (now - conversation.updatedAt > 60 * 60_000) {
        this.conversations.delete(conversationId);
      }
    }
  }
}

function truncate(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, Math.max(0, maxChars - 18))}\n\n...（已截断）`;
}
