import { describeCoverage } from '../util/coverage.js';
import { getClient } from './client.js';
import { config } from '../config.js';
import { logger } from '../util/logger.js';

// Model output and file names are untrusted. In lark_md, `<at id=all></at>`
// pings everyone and `[text](url)` renders a clickable link, so neutralise both
// before they reach a card. Full-width characters keep the text readable.
export function neutralizeLarkMd(text) {
  return String(text ?? '')
    .replace(/<\s*\/?\s*at\b[^>]*>/gi, '')
    .replace(/</g, '＜')
    .replace(/>/g, '＞')
    .replace(/\[([^\]]*)\]\(([^)]*)\)/g, '［$1］（$2）');
}

function escapeTitle(title) {
  return neutralizeLarkMd(title).replace(/[《》\n\r]/g, ' ').trim();
}

function larkMd(text) {
  return { tag: 'lark_md', content: String(text || '') };
}

function plainText(text) {
  return { tag: 'plain_text', content: String(text || '') };
}


const IMPORTANT_RE = /(\d{4}年\d{1,2}月\d{1,2}日(?:至\d{4}年\d{1,2}月\d{1,2}日)?|(?:人民币)?\d+(?:\.\d+)?(?:万元|万|元|美元|美金|港币)|\d+(?:\.\d+)?[%％]|\d+\s*个工作日|\d+\s*日内|\d+\s*天|\d+\s*(?:个)?月|违约金|赔偿全部损失|赔偿损失|解除协议|排他|独家|不可转授权|可分授权|可撤销|续约|终止|处置期)/g;

function highlightImportant(text) {
  let highlighted = String(text || '').replace(IMPORTANT_RE, '**$1**');
  while (/\*\*([^*]+)\*\*\*\*([^*]+)\*\*/.test(highlighted)) {
    highlighted = highlighted.replace(/\*\*([^*]+)\*\*\*\*([^*]+)\*\*/g, '**$1$2**');
  }
  return highlighted;
}

function iconForItem(text) {
  if (/金额|费用|支付|付款|违约金|赔偿|损失|元|万元/.test(text)) return '💰';
  if (/期限|期间|期满|续约|终止|解除|处置期|\d+天|\d+月|\d+年/.test(text)) return '⏳';
  if (/授权|许可|素材|知识产权|IP|品牌|商标|排他|独家/.test(text)) return '🔐';
  if (/义务|责任|不得|需|应|必须/.test(text)) return '✅';
  return '📌';
}

function notifyLine(notifyOpenIds) {
  if (!notifyOpenIds.length) return '**请审阅合同摘要。**';
  const ats = notifyOpenIds.map((openId) => '<at id=' + openId + '></at>').join(' ');
  return ats + '  **请审阅合同摘要。**';
}

export function buildSummaryCard({ title, items, notifyOpenIds, truncated = false, coverage, checks, unparsed = false }) {
  const elements = [
    {
      tag: 'div',
      text: larkMd('📄 **文档**｜' + escapeTitle(title))
    },
    {
      tag: 'column_set',
      flex_mode: 'none',
      background_style: 'grey',
      columns: [
        {
          tag: 'column',
          width: 'weighted',
          weight: 1,
          elements: [{ tag: 'div', text: larkMd('**状态**\n' + (unparsed ? '未解析' : truncated ? '仅部分审阅' : '摘要已生成')) }]
        },
        {
          tag: 'column',
          width: 'weighted',
          weight: 1,
          elements: [{ tag: 'div', text: larkMd('📌 **摘要条目**\n' + items.length + ' 条') }]
        }
      ]
    },
    { tag: 'hr' }
  ];

  if (truncated) {
    // Readers must know the model never saw the middle of the document.
    elements.push(
      {
        tag: 'div',
        text: larkMd('⚠️ **正文过长，仅审阅了开头与结尾**\n中间部分未送入模型，以下摘要可能遗漏关键条款，请人工通读全文。')
      },
      { tag: 'hr' }
    );
  }

  if (coverage) {
    elements.push({ tag:'div', text:larkMd(describeCoverage(coverage)+'\n引文仅校验文字位置，结论请人工复核。') });
  }
  if(checks) elements.push({ tag:'div', text:plainText(checks) });
  items.forEach((item, index) => {
    elements.push({
      tag: 'div',
      text: larkMd(iconForItem(item) + ' **' + (index + 1) + '.** ' + highlightImportant(neutralizeLarkMd(item)))
    });
    if (index !== items.length - 1) elements.push({ tag: 'hr' });
  });

  elements.push({
    tag: 'note',
    elements: [larkMd(notifyLine(notifyOpenIds))]
  });

  return JSON.stringify({
    config: {
      wide_screen_mode: true,
      update_multi: true
    },
    header: {
      template: 'blue',
      title: plainText('📑 合同审阅摘要 ·《' + escapeTitle(title) + '》')
    },
    elements
  });
}

export function buildFailureCard({ title, reason }) {
  return JSON.stringify({
    config: {
      wide_screen_mode: true,
      update_multi: true
    },
    header: {
      template: 'red',
      title: plainText('⚠️ 合同审阅失败' + (title ? ' ·《' + escapeTitle(title) + '》' : ''))
    },
    elements: [
      {
        tag: 'div',
        text: larkMd('未能完成自动审阅：' + reason)
      }
    ]
  });
}

export function buildCapabilityCard() {
  return JSON.stringify({
    config: {
      wide_screen_mode: true,
      update_multi: true
    },
    header: {
      template: 'blue',
      title: plainText('📑 合同汇报助手 · 使用帮助')
    },
    elements: [
      {
        tag: 'div',
        text: larkMd('我会读取合同，整理 4–6 条关键摘要，并附上原文依据。')
      },
      {
        tag: 'div',
        text: larkMd('**怎么使用**\n直接发送文件名包含“合同”或“协议”的 **PDF / DOCX** 文件，或发送标题包含“合同”或“协议”的 **飞书云文档 / 知识库链接**，并确保机器人有阅读权限。一次最多 6 个不同链接，分别审阅。普通文字发送「版本对比 旧版链接 新版链接」可检查两份合同的文本差异。可在私聊或已授权的群内使用。\n\n**暂不支持**\n旧版 .doc 文件、扫描件或图片识别；不修改、编辑或审批合同原文。\n\n发送 **帮助**、**/帮助**、**help** 或 **/help** 可再次查看本说明。')
      }
    ]
  });
}

export async function sendCardToChat({ chatId, content, uuid }) {
  return withRetry(async () => {
    const response = await getClient().im.v1.message.create({
      params: {
        receive_id_type: 'chat_id'
      },
      data: {
        receive_id: chatId,
        msg_type: 'interactive',
        content,
        uuid
      }
    });
    if (response.code !== 0 || !response.data?.message_id) {
      const error = new Error(`飞书发送未确认（code=${response.code ?? 'missing'}）`);
      error.definiteFailure = typeof response.code === 'number' && response.code !== 0;
      throw error;
    }
    return response.data.message_id;
  });
}

export function notifyOpenIdsForChat(chatId) {
  return config.feishu.chatNotifyOpenIds.get(chatId) || config.feishu.notifyOpenIds;
}

async function withRetry(action) {
  let lastError;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return await action();
    } catch (error) {
      lastError = error;
      if (!isRetryableFeishuError(error) || attempt === 2) break;
      const delayMs = 800 * 2 ** attempt;
      logger.warn({ err: error, attempt, delayMs }, '发送飞书消息失败，准备重试');
      await sleep(delayMs);
    }
  }
  throw lastError;
}

function isRetryableFeishuError(error) {
  const status = error?.response?.status || error?.status;
  return status === 429 || status >= 500 || ['ECONNRESET', 'ETIMEDOUT', 'ECONNABORTED'].includes(error?.code);
}

function sleep(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export function plainCard(title,text) {
  return JSON.stringify({config:{wide_screen_mode:true},header:{template:'blue',title:plainText(title)},
    elements:[{tag:'div',text:plainText(text)}]});
}
