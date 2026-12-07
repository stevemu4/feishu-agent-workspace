import { createInterface, type Interface } from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import type { ChatMessage, MessageListener } from "../core/types.ts";

type ControlHandler = (command: string) => Promise<void>;

export class LocalCliMessageListener implements MessageListener {
  private readonly rl: Interface;
  private readonly history = new Map<string, ChatMessage>();
  private readonly chatId: string;
  private readonly handleControl: ControlHandler;

  constructor(
    chatId: string,
    handleControl: ControlHandler
  ) {
    this.chatId = chatId;
    this.handleControl = handleControl;
    this.rl = createInterface({ input, output });
  }

  getMessage(messageId: string): ChatMessage | undefined {
    return this.history.get(messageId);
  }

  async *listen(): AsyncIterable<ChatMessage> {
    this.rl.setPrompt("> ");
    this.safePrompt();

    for await (const rawLine of this.rl) {
      const line = rawLine.trim();
      if (!line) {
        this.safePrompt();
        continue;
      }
      if (line === "exit") break;

      if (line === "scan" || line === "show") {
        await this.handleControl(line);
        this.safePrompt();
        continue;
      }

      const message = parseMessage(line, this.chatId);
      if (!message) {
        console.log("Unknown command.");
        this.safePrompt();
        continue;
      }

      this.history.set(message.id, message);
      yield message;
      this.safePrompt();
    }

    this.rl.close();
  }

  private safePrompt(): void {
    try {
      this.rl.prompt();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ERR_USE_AFTER_CLOSE") throw error;
    }
  }
}

function parseMessage(line: string, chatId: string): ChatMessage | undefined {
  const parts = line.split(" ");
  const command = parts[0];
  if (command === "msg" && parts.length >= 3) {
    const senderId = parts[1];
    return {
      id: `m_${Date.now()}`,
      chatId,
      senderId,
      text: parts.slice(2).join(" "),
      sentAt: new Date().toISOString()
    };
  }

  if (command === "reply" && parts.length >= 4) {
    const senderId = parts[1];
    const replyToMessageId = parts[2];
    return {
      id: `m_${Date.now()}`,
      chatId,
      senderId,
      replyToMessageId,
      text: parts.slice(3).join(" "),
      sentAt: new Date().toISOString()
    };
  }

  return undefined;
}
