import { meteredFetch } from "../monitor/telemetry.mjs";
interface QwenVisionConfig {
  apiKey: string;
  baseUrl: string;
  model: string;
  timeoutMs: number;
  maxReplyChars: number;
}

export class QwenVision {
  private readonly config: QwenVisionConfig;

  constructor(config: QwenVisionConfig) {
    this.config = config;
  }

  async analyze(input: { prompt: string; image: Buffer; mimeType: string }): Promise<string> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.config.timeoutMs);
    try {
      const dataUrl = `data:${input.mimeType};base64,${input.image.toString("base64")}`;
      const response = await meteredFetch(`${this.config.baseUrl.replace(/\/$/, "")}/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${this.config.apiKey}`
        },
        body: JSON.stringify({
          model: this.config.model,
          stream: false,
          enable_thinking: false,
          messages: [
            {
              role: "user",
              content: [
                {
                  type: "text",
                  text: input.prompt || "请识别图片里的文字、表格和关键信息，并用中文简洁说明。不要猜测看不清的内容。"
                },
                {
                  type: "image_url",
                  image_url: { url: dataUrl }
                }
              ]
            }
          ]
        }),
        signal: controller.signal
      });
      if (!response.ok) throw new Error(`Qwen Vision HTTP ${response.status}`);
      const payload = await response.json() as any;
      const content = String(payload?.choices?.[0]?.message?.content || "").trim();
      if (!content) throw new Error("Qwen Vision 返回为空");
      return truncate(content, this.config.maxReplyChars);
    } finally {
      clearTimeout(timeout);
    }
  }
}

function truncate(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, Math.max(0, maxChars - 18))}\n\n...（已截断）`;
}
