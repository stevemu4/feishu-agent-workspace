import { getFeishuClient } from "./client.ts";

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

export async function readFeishuImage(messageId: string, imageKey: string): Promise<{
  data: Buffer;
  mimeType: string;
}> {
  const response = await getFeishuClient().im.v1.messageResource.get({
    path: {
      message_id: messageId,
      file_key: imageKey
    },
    params: { type: "image" }
  });
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of response.getReadableStream()) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > MAX_IMAGE_BYTES) throw new Error("图片超过 10MB，暂时无法识别");
    chunks.push(buffer);
  }
  const mimeType = String(response.headers?.["content-type"] || "image/jpeg").split(";")[0];
  return { data: Buffer.concat(chunks), mimeType };
}
