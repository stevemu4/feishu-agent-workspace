import { Readable } from 'node:stream';
import { getClient } from './client.js';
import { config } from '../config.js';

export async function streamToBuffer(stream, maxBytes = config.runtime.maxFileBytes) {
  const chunks = [];
  let total = 0;
  for await (const chunk of stream) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buffer.length;
    if (total > maxBytes) throw new Error(`文件超过大小限制（${maxBytes} 字节）`);
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}

export async function downloadMessageFile({ messageId, fileKey }) {
  const resource = await getClient().im.v1.messageResource.get({
    params: { type: 'file' },
    path: {
      message_id: messageId,
      file_key: fileKey
    }
  });

  const stream = resource.getReadableStream();
  if (!(stream instanceof Readable) && typeof stream?.[Symbol.asyncIterator] !== 'function') {
    throw new Error('飞书资源下载返回了不可读取的流');
  }
  return streamToBuffer(stream);
}
