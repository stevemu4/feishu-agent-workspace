import {createHash} from 'node:crypto';
import {clauseScan,compareVersions} from '../util/clauses.js';
import { AsyncLimiter } from '../util/limiter.js';
import { config } from '../config.js';
import { downloadMessageFile } from '../feishu/files.js';
import { readDocxDocument, readWikiDocument } from '../feishu/docs.js';
import {
  buildCapabilityCard, plainCard,
  buildFailureCard,
  buildSummaryCard,
  notifyOpenIdsForChat,
  sendCardToChat
} from '../feishu/messages.js';
import { buildContractReviewMessages, DeepSeekProvider, parseContractReviewJson } from '../llm/deepseek.js';
import { parseDocx } from '../parse/docx.js';
import { parsePdf } from '../parse/pdf.js';
import { saveSummaryRecord } from '../store/index.js';
import { logger } from '../util/logger.js';
import {visibleText, withEvidence, describeCoverage} from '../util/coverage.js';
import { CONTRACT_NAME_RE, isProbablyEmptyText } from '../util/text.js';
import { ReviewQueue } from '../util/reviewQueue.js';
import { parseMessageContent, getDocLinkCandidates, getExplicitContractTitle, getFileCandidate, isHelpRequest } from './messageContent.js';

const llm = new DeepSeekProvider();
let reviewQueue;
const reviewLimiter = new AsyncLimiter(config.runtime.maxConcurrentReviews);
export function startReviewQueue() {
  reviewQueue ||= new ReviewQueue({
    directory: './data/review-jobs',
    concurrency: Math.max(1, Math.floor(Number(config.runtime.maxConcurrentReviews) || 2)),
    maxPending: 100,
    handler: (event, job) => reviewLimiter.run(() => event.consoleInput ? Promise.reject(Object.assign(Error('历史任务须人工核对'),{needsReview:true})) : handleMessage(event, job)),
    onError: (error, messageId) => logger.error({ err: error, messageId }, '合同任务保留待核验；不会无限重试')
  });
  reviewQueue.kick();
  return reviewQueue;
}
export function stopReviewQueue() { reviewQueue?.stop(); }

export function onMessage(event) {
  const message = event?.message;
  if (!message?.message_id || !message.chat_id) return;
  if (shouldIgnoreEvent(event)) { logIgnored(message); return; }
  const file = getFileCandidate(message);
  const links=getDocLinkCandidates(message);
  const parsed=parseMessageContent(message);
  const post=parsed.zh_cn || parsed.en_us || parsed;
  const first=Array.isArray(post.content)?post.content.flat().find(n=>n?.tag==='text' && n.text?.trim?.()):null;
  const command=message.message_type==='post'?(post.title?.trim?.() || first?.text):parsed.text;
  const compare=['text','post'].includes(message.message_type) && /^\s*\/?版本对比(?:\s|$)/.test(command||'');
  if (!(file && CONTRACT_NAME_RE.test(file.fileName)) && !links.length && !compare && !isBotMentioned(message) && !isHelpRequest(message)) return;
  if(!compare && links.length>6 && message.chat_type!=='p2p' && !isBotMentioned(message) && !getExplicitContractTitle(message))return;
  const queue=startReviewQueue();
  if (compare || links.length>6) {
    queue.enqueue({...event,mode:compare?'compare':'overflow'});return;
  }
  if(links.length<2){queue.enqueue(event);return;}
  // Each document has a durable independent receipt. A redelivered event
  // reuses the same child IDs even if admission stopped halfway through.
  if(queue.jobs.has(message.message_id))return;
  for(const [i,link] of links.entries()){
    const key=createHash('sha256').update(JSON.stringify([message.message_id,link.type,link.token])).digest('hex').slice(0,30);
    queue.enqueue({sender:event.sender,sourceMessageId:message.message_id,part:i+1,total:links.length,
      message:{...message,message_id:'doc_'+key,message_type:'post',
        content:JSON.stringify({content:[[{tag:'a',text:link.displayText||'',href:link.url}]]})}});
  }
}

async function compareRequest(message,job,mode){
  const links=getDocLinkCandidates(message);
  let title='合同版本对比',text='',outcome='help';
  if(mode==='overflow')text='每条消息最多审阅 6 个不同链接。本次未处理，请拆分后重发。';
  else if(links.length!==2) text='请按顺序发送「版本对比 旧版链接 新版链接」，需两个不同的飞书合同链接。';
  else {
    try {
      text=await job.step('comparison',async()=>{
        const docs=await Promise.all(links.map(l=>l.type==='docx'?readDocxDocument(l.token):readWikiDocument(l.token)));
        if(docs.some(d=>!CONTRACT_NAME_RE.test(d.title)||isProbablyEmptyText(d.content)))throw Error('unreadable');
        return compareVersions(...docs);
      });
      outcome='delivered';
    }catch(error){
      if(error.needsReview)throw error;
      text='未完成对比。请核对两份文档的标题是否包含合同或协议、正文能否提取，以及机器人是否有权限。';
      outcome='failed_notified';
    }
  }
  if(mode==='overflow')title='请分批提交';
  await job.send('card',{chatId:message.chat_id,content:plainCard(title,text),
    uuid:createHash('sha256').update(message.message_id+'-compare').digest('hex').slice(0,32)},sendCardToChat);
  return {outcome};
}

function logIgnored(message) {
  logger.info(
    {
      messageId: message.message_id,
      chatId: message.chat_id,
      chatType: message.chat_type,
      messageType: message.message_type,
      fileName: getFileCandidate(message)?.fileName
    },
    '消息被白名单或防环规则忽略'
  );
}

async function handleMessage(event, job) {
  const message = event.message;

  if(event.mode==='compare'||event.mode==='overflow')return compareRequest(message,job,event.mode);
  const prefix=event.part?'（'+event.part+'/'+event.total+'）':'';
  let target = null;
  const explicitContractTitle = getExplicitContractTitle(message);
  try {
    if (isHelpRequest(message)) {
      await job.send('card', {
        chatId: message.chat_id,
        content: buildCapabilityCard(),
        uuid: `${message.message_id}-capability`
      }, sendCardToChat);
      return {outcome:'help'};
    }

    target = await job.step('target', () => resolveTarget(message));
    if (!target) {
      if((event.part || getDocLinkCandidates(message).length) && (message.chat_type==='p2p'||isBotMentioned(message))) {
        await job.send('card',{chatId:message.chat_id,content:plainCard(prefix+'未审阅','未匹配合同标题或无法读取，请核对文档及权限。'),uuid:message.message_id+'-skip'},sendCardToChat);
        return {outcome:'ignored'};
      }
      if (isBotMentioned(message)) {
        await job.send('card', {
          chatId: message.chat_id,
          content: buildCapabilityCard(),
          uuid: `${message.message_id}-capability`
        }, sendCardToChat);
        return {outcome:'help'};
      }
      return {outcome:'ignored'};
    }

    const extracted = await job.step('extracted', () => readTargetContent(target, message));
    const recordBase = {
      createdAt: new Date().toISOString(),
      chatId: message.chat_id,
      messageId: message.message_id,
      originalMessageId:event.sourceMessageId,
      sourceType: target.sourceType,
      title: extracted.title
    };

    if (extracted.scannedOrEmpty) {
      const items = ['原文为扫描件/无可提取文本，未能解析'];
      await job.send('card', {
        chatId: message.chat_id,
        content: buildSummaryCard({
          title: prefix+extracted.title,
          items, unparsed:true,
          notifyOpenIds: notifyOpenIdsForMessage(message)
        }),
        uuid: `${message.message_id}-scan`
      }, sendCardToChat);
      const archive = await job.once('record', () => saveSummaryRecord({ ...recordBase, items, status: 'unparsed_scanned' }));
      return {outcome:'unparsed',archive};
    }

    const summary = await job.step('summary', () => reviewExtracted(extracted));
    requireCitations(summary);
    const finalTitle = extracted.title;

    await job.send('card', {
      chatId: message.chat_id,
      content: buildSummaryCard({
        title: prefix+finalTitle,
        checks:summary.checks,
        items: summary.items,
        notifyOpenIds: notifyOpenIdsForMessage(message),
        truncated: summary.truncated, coverage: summary.coverage
      }),
      uuid: `${message.message_id}-summary`
    }, sendCardToChat);

    const archive = await job.once('record', () => saveSummaryRecord({
      ...recordBase,
      title: finalTitle,
      items: summary.items,
      status: 'summarized', checks:summary.checks,
      truncated: summary.truncated, coverage: summary.coverage
    }));
    return {outcome:'delivered',archive};
  } catch (error) {
    if (error.needsReview) throw error;
    logger.error(
      {
        err: error,
        messageId: message.message_id,
        chatId: message.chat_id,
        target: target
          ? {
              sourceType: target.sourceType,
              title: target.title,
              fileName: target.fileName,
              linkType: target.link?.type
            }
          : null
      },
      '合同审阅流水线失败'
    );
    if (target || explicitContractTitle || event.part || message.chat_type==='p2p' || isBotMentioned(message)) {
      await notifyFailure(
        message.chat_id,
        prefix+(target?.title || target?.fileName || explicitContractTitle || '合同文档'),
        publicFailureReason(error),
        message.message_id, job
      );
      return {outcome:'failed_notified'};
    }
    return {outcome:'failure'};
  }
}

function publicFailureReason(error) {
  if (error?.publicMessage) return error.publicMessage;
  const message = String(error?.message || '');
  if (/\.doc 旧二进制格式|扫描件|无可提取文本|无阅读权限|文件超过大小限制/.test(message)) {
    return message.slice(0, 200);
  }
  return '处理过程中发生错误，请稍后重试；详细原因已写入本地日志。';
}

function shouldIgnoreEvent(event) {
  const sender = event.sender || {};
  const senderType = sender.sender_type;
  const senderOpenId = sender.sender_id?.open_id;
  const message = event.message || {};
  const chatId = message.chat_id;

  if (senderType === 'app' || senderType === 'bot') return true;
  if (config.feishu.appOpenId && senderOpenId === config.feishu.appOpenId) return true;
  if (isGroupChat(message) && config.feishu.chatWhitelist.size > 0 && !config.feishu.chatWhitelist.has(chatId)) {
    return true;
  }
  return false;
}

function isGroupChat(message) {
  return ['group', 'chat'].includes(message.chat_type);
}

function notifyOpenIdsForMessage(message) {
  if (!isGroupChat(message)) return [];
  return notifyOpenIdsForChat(message.chat_id);
}

function isBotMentioned(message) {
  return (message.mentions || []).some((mention) => {
    const mentionedOpenId = mention.id?.open_id;
    const mentionedName = String(mention.name || '').trim();

    if (config.feishu.appOpenId && mentionedOpenId === config.feishu.appOpenId) {
      return true;
    }

    return config.feishu.botMentionNames.some((name) => mentionedName === name);
  });
}

async function resolveTarget(message) {
  const file = getFileCandidate(message);
  if (file?.unsupported && CONTRACT_NAME_RE.test(file.fileName)) {
    return {
      sourceType: 'file',
      title: file.fileName,
      ...file
    };
  }
  if (file && CONTRACT_NAME_RE.test(file.fileName)) {
    return {
      sourceType: 'file',
      title: file.fileName,
      ...file
    };
  }

  const links = getDocLinkCandidates(message);
  for (const link of links) {


    let doc;
    try {
      doc = link.type === 'docx' ? await readDocxDocument(link.token) : await readWikiDocument(link.token);
    } catch (error) {
      if (message.chat_type==='p2p'||isBotMentioned(message)||(link.displayText && CONTRACT_NAME_RE.test(link.displayText))) {
        throw Object.assign(new Error('文档不可读'),{publicMessage:'未能读取文档，请核对链接和机器人阅读权限后重新提交这份文档。'});
      }
      logger.warn(
        {
          err: error,
          messageId: message.message_id,
          linkType: link.type,
          hasDisplayText: Boolean(link.displayText)
        },
        '未确认命中合同/协议的云文档读取失败，已静默跳过'
      );
      continue;
    }

    if (CONTRACT_NAME_RE.test(doc.title)) {
      return {
        sourceType: link.type,
        link,
        title: doc.title,
        doc
      };
    }
  }

  return null;
}

async function readTargetContent(target, message) {
  if (target.sourceType === 'file') {
    if (target.unsupported) {
      throw new Error(target.reason);
    }

    const buffer = await downloadMessageFile({
      messageId: message.message_id,
      fileKey: target.fileKey
    });

    if (target.extension === 'pdf') {
      const parsed = await parsePdf(buffer);
      return {
        title: target.fileName,
        content: parsed.text,
        scannedOrEmpty: parsed.isScanned
      };
    }

    const parsed = await parseDocx(buffer);
    return {
      title: target.fileName,
      content: parsed.text,
      scannedOrEmpty: isProbablyEmptyText(parsed.text)
    };
  }

  return {
    title: target.doc.title,
    content: target.doc.content,
    scannedOrEmpty: isProbablyEmptyText(target.doc.content)
  };
}

async function extractSummaryWithRetry({ title, content }) {
  let lastError;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    // Transport errors are already retried inside llm.chat(); retrying them
    // here again multiplied a slow upstream into up to 6 x timeout.
    const text = await llm.chat(buildContractReviewMessages({ title, content }));
    try {
      return parseContractReviewJson(text);
    } catch (error) {
      lastError = error;
      logger.warn({ err: error, title, attempt }, 'LLM 摘要输出不合格，准备重试');
    }
  }
  throw lastError;
}

async function notifyFailure(chatId, title, reason, messageId, job) {
  try {
    await job.send('card', {
      chatId,
      content: buildFailureCard({ title, reason }),
      uuid: `${messageId}-failure`
    }, sendCardToChat);
  } catch (error) {
    logger.error({ err: error, chatId, messageId }, '发送失败提示失败');
    throw error;
  }
}

export async function reviewExtracted(extracted) {
  const {content,coverage} = visibleText(extracted.content,config.runtime.maxContentChars);
  const parsed = await extractSummaryWithRetry({title:extracted.title,content});
  return {...withEvidence(parsed,extracted.content,coverage),checks:clauseScan(extracted.content)};
}

function requireCitations(summary) {
  // A pre-upgrade checkpoint may already have a pending outbound message.
  if (!summary?.coverage || !summary.citations) throw Object.assign(Error('旧版摘要须人工核对'),{needsReview:true});
  if (summary.citations.some(hits=>!hits.length)) {
    const publicMessage='引文无法在已读正文定位，未发送摘要，请人工核对。'+describeCoverage(summary.coverage);
    throw Object.assign(Error('invalid_citation'),{publicMessage});
  }
}
