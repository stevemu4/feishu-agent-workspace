import { createHash } from 'node:crypto';
import { resultText } from '../util/coverage.js';
import { getClient } from './client.js';
import { config } from '../config.js';

// The SDK expects a UUID-shaped client_token. Keep it stable across a
// timeout and later compensation of the same original message.
function clientToken(id) {
  const hash = createHash('sha256').update('contract:'+id).digest('hex');
  return [hash.slice(0,8),hash.slice(8,12),'4'+hash.slice(13,16),'a'+hash.slice(17,20),hash.slice(20,32)].join('-');
}

export async function createSummaryRecord(record) {
  return getClient().bitable.v1.appTableRecord.create({
    path: {
      app_token: config.bitable.appToken,
      table_id: config.bitable.tableId
    },
    params: {
      client_token: clientToken(record.messageId),
      user_id_type: 'open_id'
    },
    data: {
      fields: {
        时间: record.createdAt,
        文档标题: record.title,
        来源类型: record.sourceType,
        来源消息ID: record.messageId,
        来源群ID: record.chatId,
        摘要: (record.originalMessageId ? '原消息 '+record.originalMessageId+'\n' : '') + (record.coverage ? resultText(record) : record.items.join('\n')),
        条目数: record.items.length,
        状态: record.status
      }
    }
  });
}

export async function findSummaryRecord(messageId) {
  const result = await getClient().bitable.v1.appTableRecord.search({
    path: { app_token: config.bitable.appToken, table_id: config.bitable.tableId },
    params: { page_size: 2 },
    data: {
      field_names: ['来源消息ID'],
      filter: { conjunction:'and',conditions:[{field_name:'来源消息ID',operator:'is',value:[messageId]}] }
    }
  });
  const rows = result?.data?.items;
  if (result?.code!==0 || !Array.isArray(rows) || result.data.has_more || rows.length>1) {
    throw Error('多维表来源查询不完整或重复');
  }
  if (!rows.length) return null;
  const raw = rows[0].fields?.['来源消息ID'];
  const source = Array.isArray(raw) ? raw.map(part=>part.text).join('') : raw;
  if (source!==messageId || !rows[0].record_id) throw Error('多维表来源不匹配');
  return rows[0].record_id;
}
