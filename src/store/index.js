import { hasBitableConfig } from '../config.js';
import { logger } from '../util/logger.js';
import { createSummaryRecord } from '../feishu/bitable.js';
import { JsonlStore } from './jsonl.js';

const jsonlStore = new JsonlStore();

export async function saveSummaryRecord(record) {
  if (!hasBitableConfig()) {
    await jsonlStore.save(record);
    return { backend: 'jsonl' };
  }

  try {
    const response = await createSummaryRecord(record);
    if (typeof response?.code === 'number' && response.code !== 0) {
      throw new Error(response.msg || `Bitable code ${response.code}`);
    }
    return { backend: 'bitable' };
  } catch (error) {
    logger.error({ err: error, messageId: record.messageId }, 'Bitable 写入失败，降级写入本地 JSONL');
    await jsonlStore.save({ ...record, bitableError: error.message });
    return { backend: 'jsonl', degraded: true };
  }
}
