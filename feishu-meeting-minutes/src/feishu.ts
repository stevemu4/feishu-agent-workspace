import * as lark from '@larksuiteoapi/node-sdk';
import type { Config } from './config.ts';
import { AgentError, type Gateway, type SourceRef, type Source, type Member, type Card } from './types.ts';
import { docxSource, transcriptSource, sheetsSource, columnName } from './documents.ts';
import { StringDecoder } from 'node:string_decoder';
import { isContentMarker, matchesDeliveryContent } from './delivery.ts';

// Never dump SDK error objects: they can carry Authorization and websocket URLs.
export function safeLog(event: string, code = '') {
  console.log(JSON.stringify({ time: new Date().toISOString(), event, code }));
}
export const sdkLogger = {
  error: (..._args: unknown[]) => safeLog('feishu_sdk_error'),
  warn: (..._args: unknown[]) => safeLog('feishu_sdk_warn'),
  info: (..._args: unknown[]) => {},
  debug: (..._args: unknown[]) => {},
  trace: (..._args: unknown[]) => {},
};
let deadlineInstalled = false;
export function createClient(c: Config) {
  if (!deadlineInstalled) {
    lark.defaultHttpInstance.interceptors.request.use(request => {
      request.timeout = 30000;
      request.signal = request.signal
        ? AbortSignal.any([request.signal as AbortSignal, AbortSignal.timeout(30000)])
        : AbortSignal.timeout(30000);
      return request;
    });
    deadlineInstalled = true;
  }
  return new lark.Client({
    appId: c.appId,
    appSecret: c.appSecret,
    logger: sdkLogger,
    loggerLevel: lark.LoggerLevel.error,
  });
}
export function feishuError(error: any): AgentError {
  if (error instanceof AgentError) return error;
  const code = error?.response?.data?.code ?? error?.code;
  if (Number(code) === 2091003) return new AgentError('not_ready', '妙记仍在转写，稍后重试。');
  if ([2091002, 2091004].includes(Number(code))) return new AgentError('deleted', '妙记不存在或已删除，请检查链接。');
  if (
    [2091005, 99991672, 99991663, 1770032, 91403, 131006].includes(Number(code)) ||
    [401, 403].includes(error?.response?.status)
  )
    return new AgentError('permission', '读取或发送权限不足，请检查应用权限、发布状态和文档访问授权。');
  return new AgentError('api', '飞书接口调用失败，请检查权限或稍后重新提交。');
}
function check<T extends { code?: number; msg?: string }>(response: T): T {
  if (response.code) throw feishuError({ code: response.code });
  return response;
}
// Export endpoints return streams even for JSON errors; retain the service code
// so an unfinished transcript retries instead of becoming a generic failure.
async function transcriptError(error: any): Promise<AgentError> {
  let data = error?.response?.data;
  if (data && typeof data[Symbol.asyncIterator] === 'function') {
    const stream = data;
    let body = '';
    try {
      for await (const chunk of stream) {
        body += String(chunk);
        if (body.length > 8192) {
          stream.destroy?.();
          body = '';
          break;
        }
      }
      data = JSON.parse(body);
    } catch {
      data = undefined;
    }
  }
  const mapped = feishuError({ code: data?.code ?? error?.code, response: { status: error?.response?.status } });
  if (mapped.code === 'permission')
    return new AgentError(
      'permission',
      '妙记文字导出权限不足：请检查应用的文字导出权限，以及该妙记“谁可以下载视频、导出妙记”的设置。',
    );
  return mapped;
}
export class FeishuGateway implements Gateway {
  client: lark.Client;
  maxChars: number;
  constructor(client: lark.Client, maxChars = 180000) {
    this.client = client;
    this.maxChars = maxChars;
  }
  async resolve(ref: SourceRef): Promise<SourceRef> {
    if (ref.kind !== 'wiki') return ref;
    try {
      const node = check(await this.client.wiki.v2.space.getNode({ params: { token: ref.token } })).data?.node;
      if (!node?.obj_token || !['docx', 'sheet', 'sheets'].includes(node.obj_type))
        throw new AgentError('format', '知识库链接必须指向新版文档或电子表格。');
      const kind = node.obj_type === 'docx' ? 'docx' : 'sheets';
      const sheetId = kind === 'sheets' ? ref.sheetId : undefined;
      return {
        kind,
        token: node.obj_token,
        sheetId,
        url: `${new URL(ref.url).origin}/${kind}/${node.obj_token}${sheetId ? '?sheet=' + sheetId : ''}`,
      };
    } catch (e) {
      throw feishuError(e);
    }
  }
  async read(input: SourceRef): Promise<Source> {
    try {
      const ref = await this.resolve(input);
      let source: Source;
      if (ref.kind === 'minutes') {
        const meta = check(
          await this.client.minutes.v1.minute.get({
            path: { minute_token: ref.token },
            params: { user_id_type: 'open_id' },
          }),
        );
        const result = await this.client.minutes.v1.minuteTranscript
          .get({
            path: { minute_token: ref.token },
            params: { need_speaker: true, need_timestamp: true, file_format: 'txt' },
          })
          .catch(async e => {
            throw await transcriptError(e);
          });
        let text = '';
        const stream = result.getReadableStream();
        const decoder = new StringDecoder('utf8');
        for await (const chunk of stream) {
          text += Buffer.isBuffer(chunk) ? decoder.write(chunk) : String(chunk);
          if (text.length > this.maxChars) {
            stream.destroy();
            throw new AgentError('too_large', '妙记文字过长，请拆分后提交。');
          }
        }
        text += decoder.end();
        source = transcriptSource(ref, meta.data?.minute?.title || '会议妙记', text);
      } else if (ref.kind === 'sheets') source = await this.readSheet(ref);
      else {
        const meta = check(await this.client.docx.v1.document.get({ path: { document_id: ref.token } }));
        const blocks: any[] = [];
        let page: string | undefined;
        do {
          // Readers can access latest (-1); explicit historical revision IDs can require broader access.
          const result = check(
            await this.client.docx.v1.documentBlock.list({
              path: { document_id: ref.token },
              params: { page_size: 500, page_token: page, user_id_type: 'open_id', document_revision_id: -1 },
            }),
          );
          blocks.push(...(result.data?.items || []));
          if (blocks.length > 20000) throw new AgentError('too_large', '文档块数过多，请拆分后提交。');
          page = result.data?.has_more ? result.data.page_token : undefined;
        } while (page);
        const after = check(await this.client.docx.v1.document.get({ path: { document_id: ref.token } }));
        if (after.data?.document?.revision_id !== meta.data?.document?.revision_id)
          throw new AgentError('changed', '读取期间纪要发生修改，请保存完成后重新提交。');
        source = docxSource(ref, meta.data?.document?.title || '会议纪要', blocks);
      }
      source.segments.unshift({ id: 'source:title', text: source.title, heading: [], mentions: [] });
      if (JSON.stringify(source).length > this.maxChars)
        throw new AgentError('too_large', '文档内容过长，请拆分会议或缩小周会范围后提交。');
      return source;
    } catch (e) {
      throw feishuError(e);
    }
  }
  private async readSheet(ref: SourceRef): Promise<Source> {
    const sheets =
      check(await this.client.sheets.v3.spreadsheetSheet.query({ path: { spreadsheet_token: ref.token } })).data
        ?.sheets || [];
    const visible = sheets.filter(s => !s.hidden);
    const selected = ref.sheetId
      ? sheets.find(s => s.sheet_id === ref.sheetId)
      : visible.length === 1
        ? visible[0]
        : undefined;
    if (!selected?.sheet_id) throw new AgentError('sheet_selection', '请提供包含 ?sheet=页签ID 的周会表格链接。');
    const detail = check(
      await this.client.sheets.v3.spreadsheetSheet.get({
        path: { spreadsheet_token: ref.token, sheet_id: selected.sheet_id },
      }),
    ).data?.sheet;
    const height = detail?.grid_properties?.row_count || 0,
      width = detail?.grid_properties?.column_count || 0;
    if (!height || !width || height > 20000 || width > 256 || height * width > 1000000)
      throw new AgentError('too_large', '周会工作表范围过大或无法读取，请使用较小的独立页签。');
    const rows: any[][] = [];
    let revision: number | undefined;
    for (let start = 1; start <= height; start += 200) {
      const range = `${selected.sheet_id}!A${start}:${columnName(width - 1)}${Math.min(height, start + 199)}`;
      const result: any = check(
        await this.client.request({
          method: 'GET',
          url: `/open-apis/sheets/v2/spreadsheets/${ref.token}/values/${encodeURIComponent(range)}`,
          params: { valueRenderOption: 'ToString', dateTimeRenderOption: 'FormattedString' },
        }),
      );
      const current = result.data?.revision;
      if (revision !== undefined && current !== undefined && current !== revision)
        throw new AgentError('changed', '读取期间周会表格发生修改，请稍后重新提交。');
      revision = current ?? revision;
      const values = result.data?.valueRange?.values;
      if (!Array.isArray(values)) throw new AgentError('format', '周会表格读取返回不完整。');
      for (let i = 0; i < values.length; i++) rows[start - 1 + i] = values[i];
      if (JSON.stringify(rows).length > this.maxChars)
        throw new AgentError('too_large', '周会表格文字过长，请拆分历史记录。');
    }
    const actual = {
      ...ref,
      sheetId: selected.sheet_id,
      url: `${new URL(ref.url).origin}/sheets/${ref.token}?sheet=${selected.sheet_id}`,
    };
    return sheetsSource(actual, detail?.title || selected.title || '周会工作表', rows, detail?.merges || []);
  }
  async members(chatId: string): Promise<Member[]> {
    try {
      const users: Member[] = [];
      let page: string | undefined;
      do {
        const result = check(
          await this.client.im.v1.chatMembers.get({
            path: { chat_id: chatId },
            params: { member_id_type: 'open_id', page_size: 100, page_token: page },
          }),
        );
        for (const item of result.data?.items || [])
          if (item.member_id && item.name) users.push({ id: item.member_id, name: item.name });
        page = result.data?.has_more ? result.data.page_token : undefined;
      } while (page);
      return users;
    } catch (e) {
      throw feishuError(e);
    }
  }
  async send(
    chatId: string,
    card: Card,
    uuid: string,
    msgType: 'interactive' | 'text' = 'interactive',
  ): Promise<string> {
    const result = await this.client.im.v1.message.create({
        params: { receive_id_type: 'chat_id' },
        data: { receive_id: chatId, msg_type: msgType, content: JSON.stringify(card), uuid },
      }).catch((error:unknown)=>{
        const failure=feishuError(error);
        if(failure.code==='permission')throw failure;
        const code=(error as {response?:{data?:{code?:number}}})?.response?.data?.code;
        if([230001,230002,230006].includes(Number(code)))throw new AgentError('rejected','消息发送被拒绝');
        throw error;
      });
    if(result.code){
      const error=feishuError(result);
      if(error.code==='permission')throw error;
      if([230001,230002,230006].includes(Number(result.code)))throw new AgentError('rejected','消息发送被拒绝');
      throw error;
    }
    if (!result.data?.message_id) throw new AgentError('uncertain', '飞书未返回消息编号，发送结果待核验。');
    return result.data.message_id;
  }
  async findSent(chatId: string, marker: string, since: number): Promise<string | undefined> {
    let page: string | undefined;
    for (let n = 0; n < 100; n++) {
      const result = check(
        await this.client.im.v1.message.list({
          params: {
            container_id_type: 'chat',
            container_id: chatId,
            start_time: String(Math.floor((since - 60000) / 1000)),
            sort_type: 'ByCreateTimeDesc',
            page_size: 50,
            page_token: page,
          },
        }),
      );
      for (const item of result.data?.items || [])
        if (
          item.sender?.sender_type === 'app' &&
          item.body?.content &&
          matchesDeliveryContent(item.body.content, marker) &&
          // An older identical report is not evidence that this send succeeded.
          (!isContentMarker(marker) || Number(item.create_time) >= since) &&
          item.message_id
        )
          return item.message_id;
      if (!result.data?.has_more) return undefined;
      page = result.data.page_token;
    }
    throw new AgentError('uncertain', '消息历史过多，暂时无法确认发送结果。');
  }
}
export { lark };
