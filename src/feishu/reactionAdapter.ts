export interface HumanMessageReaction {
  messageId: string;
  userId: string;
  reactedAt: string;
}

/** EventDispatcher supplies the Feishu reaction event with top-level fields. */
export function toHumanMessageReaction(event: any): HumanMessageReaction | undefined {
  if (event?.operator_type && event.operator_type !== "user") return undefined;
  const messageId = String(event?.message_id || "").trim();
  const userId = String(event?.user_id?.open_id || event?.user_id?.user_id || "").trim();
  if (!messageId || !userId) return undefined;
  const rawTime = Number(event?.action_time);
  const milliseconds = rawTime > 0 ? (rawTime < 1e11 ? rawTime * 1_000 : rawTime) : Date.now();
  const date = new Date(milliseconds);
  if (Number.isNaN(date.getTime())) return undefined;
  return { messageId, userId, reactedAt: date.toISOString() };
}
