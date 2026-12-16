import { createHash } from 'node:crypto';
import { config, hasBitableConfig } from '../config.js';
import { logger } from '../util/logger.js';
import { createSummaryRecord, findSummaryRecord } from '../feishu/bitable.js';
import { JsonlStore } from './jsonl.js';

const jsonlStore = new JsonlStore();
const destination = () => createHash('sha256')
  .update(JSON.stringify([config.bitable.appToken, config.bitable.tableId])).digest('hex');

async function writeRecord(record) {
  const response = await createSummaryRecord(record);
  const recordId = response?.data?.record?.record_id;
  if (response?.code !== 0 || !recordId) throw Error('未取得多维表写入凭据');
  return recordId;
}

export async function saveSummaryRecord(record) {
  if (!hasBitableConfig()) {
    const archive = { backend: 'jsonl' };
    await jsonlStore.save({ ...record, archive });
    return archive;
  }

  const target = destination();
  let recordId;
  try {
    recordId = await writeRecord(record);
  } catch (error) {
    logger.error({ err: error, messageId: record.messageId }, '多维表写入未确认，已转本地待核验流程');
    const archive = { backend:'jsonl', degraded:true, target };
    await jsonlStore.save({ ...record, archive });
    return archive;
  }
  // No second copy of a remote summary. A local I/O error here must halt
  // the queue as uncertain, not be misreported as a remote write failure.
  const archive = { backend:'bitable', target, recordId };
  const {messageId,createdAt,status,coverage} = record;
  await jsonlStore.save({messageId,createdAt,status,coverage,archive});
  return archive;
}

export async function repairArchive(id, {queue,preview}) {
  const job = queue.jobs.get(id);
  if (!job || job.status!=='done') throw Error('任务不可用');
  if (job.archive?.backend==='bitable') return {text:'已有多维表回执，无需补写。'};
  const target = destination();
  if (!hasBitableConfig() || !job.archive?.degraded || job.archive.target!==target) {
    throw Error('没有待补表记录，或归档目标已变');
  }
  const record = await jsonlStore.pending(id,target);
  if (preview) return {text:'已找到原始待补表记录。正式操作先按来源核对原表，缺失时仅补表，不重发卡片。'};
  // The queue is single-writer. Re-read remote state even after a timeout:
  // a previous request may have committed despite its missing response.
  const existing = await findSummaryRecord(id);
  if (target!==destination()) throw Error('归档目标已变');
  const recordId = existing || await writeRecord(record);
  const archive = {backend:'bitable',target,recordId,reconciledAt:new Date().toISOString()};
  queue.confirmArchive(job,archive);
  return {text: (existing ? '已匹配原表记录' : '已补写多维表')+'，未重发卡片。',archive};
}
