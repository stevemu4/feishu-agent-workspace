import { getClient } from './client.js';
import { config } from '../config.js';

export async function createSummaryRecord(record) {
  return getClient().bitable.v1.appTableRecord.create({
    path: {
      app_token: config.bitable.appToken,
      table_id: config.bitable.tableId
    },
    params: {
      client_token: record.messageId,
      user_id_type: 'open_id'
    },
    data: {
      fields: {
        时间: record.createdAt,
        文档标题: record.title,
        来源类型: record.sourceType,
        来源消息ID: record.messageId,
        来源群ID: record.chatId,
        摘要: record.items.join('\n'),
        条目数: record.items.length,
        状态: record.status
      }
    }
  });
}
