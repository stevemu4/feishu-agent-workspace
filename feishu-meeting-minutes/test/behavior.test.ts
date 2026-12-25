import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { parseLink, linksIn, parseEvent } from '../src/links.ts';
import { docxSource, sheetsSource, transcriptSource, columnName } from '../src/documents.ts';
import { parseExtraction } from '../src/extract.ts';
import { resolveReport, resolveDeadline, sheetPeriodContains } from '../src/resolve.ts';
import { reportParts, plainReportParts } from '../src/cards.ts';
import { matchesDeliveryContent } from '../src/delivery.ts';
import { Store, acquireLock } from '../src/store.ts';
import { Engine } from '../src/engine.ts';
import { FeishuGateway } from '../src/feishu.ts';
import { loadConfig } from '../src/config.ts';
import { AgentError, type Gateway, type SourceRef, type Source, type Card, type Extraction } from '../src/types.ts';
const fixture = () => JSON.parse(readFileSync(new URL('../examples/demo.json', import.meta.url), 'utf8'));
const report = (f = fixture()) => resolveReport(parseExtraction(f.extraction), f.meeting, f.weekly, f.members);

test('只接受飞书 HTTPS 链接，拒绝伪造域名、用户名和端口', () => {
  for (const s of [
    'http://x.feishu.cn/docx/a',
    'https://feishu.cn.evil.test/docx/a',
    'https://u@x.feishu.cn/docx/a',
    'https://x.feishu.cn:999/docx/a',
    'https://x.feishu.cn/docx/a/extra',
  ])
    assert.equal(parseLink(s), undefined);
  assert.equal(parseLink('https://x.feishu.cn/docx/a?tracking=1')?.url, 'https://x.feishu.cn/docx/a');
});
test('保留电子表格页签，多个页签不混淆', () => {
  assert.equal(linksIn('https://x.feishu.cn/sheets/a?sheet=t1 https://x.feishu.cn/sheets/a?sheet=t2').length, 2);
});
test('知识库表格链接同样保留指定页签', () => {
  assert.equal(parseLink('https://x.feishu.cn/wiki/a?sheet=t1')?.sheetId, 't1');
});
test('去重同文档链接并识别妙记', () => {
  assert.equal(linksIn('https://x.feishu.cn/docx/a https://x.feishu.cn/docx/a?x=1').length, 1);
  assert.equal(parseLink('https://x.feishu.cn/minutes/' + 'a'.repeat(24))?.kind, 'minutes');
});
test('仅处理真人群消息，富文本链接不会丢失', () => {
  const e: any = {
    sender: { sender_type: 'user', sender_id: { open_id: 'ou_u' } },
    message: {
      message_id: 'm',
      chat_id: 'c',
      chat_type: 'group',
      message_type: 'post',
      content: JSON.stringify({
        zh_cn: { title: '纪要', content: [[{ tag: 'a', text: '会议', href: 'https://x.feishu.cn/docx/a' }]] },
      }),
    },
  };
  assert.match(parseEvent(e)!.text, /docx\/a/);
  e.sender.sender_type = 'app';
  assert.equal(parseEvent(e), undefined);
  e.sender.sender_type = 'user';
  e.message.chat_type = 'p2p';
  assert.equal(parseEvent(e), undefined);
});
test('新版文档重建表格行列、标题及真实人员引用', () => {
  const blocks = [
    { block_id: 'root', children: ['h', 't'] },
    { block_id: 'h', parent_id: 'root', heading1: { elements: [{ text_run: { content: '新品项目' } }] } },
    { block_id: 't', parent_id: 'root', table: { property: { column_size: 2 }, cells: ['c1', 'c2', 'c3', 'c4'] } },
    ...['c1', 'c2', 'c3', 'c4'].map((id, i) => ({ block_id: id, parent_id: 't', children: ['p' + i] })),
    ...['项目', '负责人', '新品项目', ''].map((s, i) => ({
      block_id: 'p' + i,
      parent_id: 'c' + (i + 1),
      text: { elements: i === 3 ? [{ mention_user: { user_id: 'ou_a' } }] : [{ text_run: { content: s } }] },
    })),
  ];
  const s = docxSource(parseLink('https://x.feishu.cn/docx/a')!, '标题', blocks);
  assert.equal(s.segments.length, 3);
  assert.match(s.segments[2].text, /列1=新品项目 \| 列2=@ou_a/);
  assert.equal(s.segments[2].mentions[0].id, 'ou_a');
  assert.equal(s.segments[2].heading[0], '新品项目');
});
test('电子表格仅展开 API 声明的合并区域，空白不自动填充', () => {
  const s = sheetsSource(
    { ...parseLink('https://x.feishu.cn/sheets/a?sheet=s')! },
    '周会',
    [
      ['项目', '负责人'],
      ['新品', '张三'],
      [null, '李四'],
      [null, '王五'],
    ],
    [{ start_row_index: 1, end_row_index: 3, start_column_index: 0, end_column_index: 1 }],
  );
  assert.match(s.segments[2].text, /A3=新品/);
  assert.match(s.segments[3].text, /A4=（空）/);
  assert.equal(columnName(26), 'AA');
});
test('图片单元格只标注，不编造图中文字', () => {
  const s = sheetsSource(parseLink('https://x.feishu.cn/sheets/a?sheet=s')!, '周会', [
    [[{ type: 'embed-image', id: 1 }]],
  ]);
  assert.match(s.segments[0].text, /未读取/);
});
test('妙记保留原文段落，空转写进入等待', () => {
  assert.equal(
    transcriptSource(parseLink('https://x.feishu.cn/minutes/' + 'a'.repeat(24))!, '会议', '00:00 张三\n提交稿件')
      .segments.length,
    2,
  );
  assert.throws(() => transcriptSource(parseLink('https://x.feishu.cn/docx/a')!, '会议', ''), /尚未生成/);
});
test('妙记导出的流式未就绪错误保留重试分类', async () => {
  const client: any = {
    minutes: {
      v1: {
        minute: { get: async () => ({ code: 0, data: { minute: { title: '会议' } } }) },
        minuteTranscript: {
          get: async () => {
            throw { response: { status: 400, data: Readable.from([Buffer.from('{"code":2091003}')]) } };
          },
        },
      },
    },
  };
  await assert.rejects(
    new FeishuGateway(client).read(parseLink('https://x.feishu.cn/minutes/' + 'a'.repeat(24))!),
    (e: any) => e.code === 'not_ready',
  );
});
test('妙记能读基本信息但不能导出时给出具体设置指引', async () => {
  const client: any = {
    minutes: {
      v1: {
        minute: { get: async () => ({ code: 0, data: { minute: { title: '会议' } } }) },
        minuteTranscript: {
          get: async () => {
            throw { response: { status: 403, data: Readable.from(['{"code":2091005,"msg":"private detail"}']) } };
          },
        },
      },
    },
  };
  await assert.rejects(
    new FeishuGateway(client).read(parseLink('https://x.feishu.cn/minutes/' + 'a'.repeat(24))!),
    (e: any) =>
      e.code === 'permission' &&
      e.message.includes('谁可以下载视频、导出妙记') &&
      !e.message.includes('private detail'),
  );
});
test('只读文档使用最新版，读取前后检查版本防止混合快照', async () => {
  let calls = 0,
    changed = false;
  const get = async () => ({ code: 0, data: { document: { title: '会议', revision_id: changed ? ++calls : 5 } } });
  const list = async ({ params }: any) => {
    assert.equal(params.document_revision_id, -1);
    return {
      code: 0,
      data: { items: [{ block_id: 'p', text: { elements: [{ text_run: { content: '会议内容' } }] } }] },
    };
  };
  const client: any = { docx: { v1: { document: { get }, documentBlock: { list } } } };
  const g = new FeishuGateway(client);
  assert.equal((await g.read(parseLink('https://x.feishu.cn/docx/a')!)).title, '会议');
  changed = true;
  await assert.rejects(g.read(parseLink('https://x.feishu.cn/docx/a')!), /读取期间/);
});
test('纪要临时指派优先于周会负责人', () => {
  assert.deepEqual(
    report().actions[0].owners.map(x => x.name),
    ['李明'],
  );
});
test('模型附带非引用ID时仍只按有依据的唯一姓名核对，不采用该ID', () => {
  const f = fixture();
  f.extraction.actions[0].owners[0].id = 'ou_wrong';
  assert.equal(report(f).actions[0].owners[0].id, 'ou_demo1');
});
test('同名成员不猜，事项仍保留', () => {
  const f = fixture();
  f.members.push({ id: 'ou_other', name: '李明' });
  const r = report(f);
  assert.equal(r.actions.length, 1);
  assert.equal(r.actions[0].owners.length, 0);
  assert.match(r.actions[0].concerns.join(''), /同名/);
});
test('群外成员不 @', () => {
  const f = fixture();
  f.members = [];
  assert.equal(report(f).actions[0].owners.length, 0);
});
test('人员引用优先于同名但必须来自对应原文段', () => {
  const f = fixture();
  f.members.push({ id: 'ou_other', name: '李明' });
  f.meeting.segments[0].mentions = [{ id: 'ou_demo1', name: '李明' }];
  f.extraction.actions[0].owners[0].id = 'ou_demo1';
  assert.equal(report(f).actions[0].owners[0].id, 'ou_demo1');
  f.extraction.actions[0].owners[0].id = 'ou_other';
  assert.equal(report(f).actions[0].owners.length, 0);
});
test('模糊指派不套用周会负责人', () => {
  const f = fixture();
  f.extraction.actions[0].assignment = 'uncertain';
  assert.equal(report(f).actions[0].owners.length, 0);
});
test('无指派可使用无历史周次的明确项目负责人', () => {
  const f = fixture(),
    a = f.extraction.actions[0];
  a.assignment = 'absent';
  a.owners = [];
  a.weekly = {
    project: '春季新品',
    evidence: { segmentId: 'w1', quote: '春季新品 | 项目负责人：王芳' },
    period: 'undated',
    unique: true,
    owners: [{ name: '王芳', evidence: { segmentId: 'w1', quote: '项目负责人：王芳' } }],
  };
  assert.equal(report(f).actions[0].owners[0].name, '王芳');
});
test('项目简称必须有周会对应原文支持', () => {
  const f = fixture(),
    a = f.extraction.actions[0];
  a.project = '乐刻合作';
  f.weekly.segments[0].text = 'A级乐刻联名 | 项目负责人：王芳';
  a.assignment = 'absent';
  a.owners = [];
  a.weekly = {
    project: 'A级乐刻联名',
    evidence: { segmentId: 'w1', quote: 'A级乐刻联名 | 项目负责人：王芳' },
    period: 'undated',
    unique: true,
    owners: [{ name: '王芳', evidence: { segmentId: 'w1', quote: '项目负责人：王芳' } }],
  };
  assert.equal(report(f).actions[0].owners[0].name, '王芳');
  a.project = '另一项目';
  assert.equal(report(f).actions[0].owners.length, 0);
});
test('周会跨周期不得默认为当前项目负责人', () => {
  const f = fixture(),
    a = f.extraction.actions[0];
  f.weekly.segments[0].text += ' 2026-10-12';
  a.assignment = 'absent';
  a.weekly = {
    project: '春季新品',
    evidence: { segmentId: 'w1', quote: '春季新品' },
    period: '2026-10-12',
    periodEvidence: { segmentId: 'w1', quote: '2026-10-12' },
    unique: true,
    owners: [{ name: '王芳', evidence: { segmentId: 'w1', quote: '项目负责人：王芳' } }],
  };
  assert.equal(report(f).actions[0].owners.length, 0);
});
test('指定表格页签支持跨周日期范围', () => {
  assert.equal(sheetPeriodContains('10.26-11.5（总结）', '2026-11-05'), true);
  assert.equal(sheetPeriodContains('10.26-11.5（总结）', '2026-11-06'), false);
});
test('共同负责人全有依据时可同时 @', () => {
  const f = fixture();
  f.meeting.segments[0].text += ' 李明和王芳共同负责';
  f.extraction.actions[0].owners = [
    { name: '李明', evidence: { segmentId: 'm1', quote: '李明和王芳共同负责' } },
    { name: '王芳', evidence: { segmentId: 'm1', quote: '李明和王芳共同负责' } },
  ];
  assert.equal(report(f).actions[0].owners.length, 2);
});
test('事项及结论无依据时整个结果拒绝，不发部分报告', () => {
  const f = fixture();
  f.extraction.actions[0].evidence.quote = '不存在';
  assert.throws(() => report(f), /依据/);
});
test('相对日期以会议日期换算，缺失日期不猜', () => {
  assert.equal(report().actions[0].deadline, '2026-11-06');
  assert.equal(resolveDeadline('明天').value, '明天');
  assert.match(resolveDeadline('明天').concern!, /缺少/);
  assert.equal(resolveDeadline('下周一', '2026-11-05').value, '2026-11-09');
  assert.equal(resolveDeadline('2026-02-30').value, '2026-02-30');
});
test('没有待办时不产生任何 @，保留会议结论', () => {
  const f = fixture();
  f.extraction.actions = [];
  f.extraction.conclusions = [
    { project: '会议', text: '讨论已完成', evidence: { segmentId: 'm1', quote: '2026年11月5日会议' } },
  ];
  const cards = JSON.stringify(reportParts(report(f), false));
  assert.doesNotMatch(cards, /<at /);
  assert.match(cards, /未提取到明确/);
});
test('原文伪造的 @ 标签和链接不能变成真实提及', () => {
  const f = fixture();
  f.extraction.actions[0].task = '<at id=all></at> [点我](https://evil.test)';
  const cards = JSON.stringify(reportParts(report(f), false));
  assert.doesNotMatch(cards, /<at id=all>/);
  assert.match(cards, /<at id=ou_demo1>/);
});
test('长报告分片，每片有独立幂等标识，标记更新版', () => {
  const r = report();
  r.actions = Array.from({ length: 70 }, () => ({ ...r.actions[0], task: '工作事项'.repeat(150) }));
  const p = reportParts(r, true);
  assert.ok(p.length > 1);
  assert.equal(new Set(p.map(x => x.uuid)).size, p.length);
  for (const x of p) {
    assert.ok(Buffer.byteLength(JSON.stringify(x.card)) < 28000);
    assert.match(JSON.stringify(x.card), /更新版/);
  }
});
test('模型非法结构不进入发送流程', () => {
  assert.throws(() => parseExtraction({ actions: 'text', conclusions: [] }));
});
test('模型可选字段输出空对象时保持未注明，不补猜', () => {
  const f = fixture();
  f.extraction.meetingDate = { value: '', evidence: {} };
  f.extraction.actions[0].deadline = { text: '', evidence: {} };
  f.extraction.actions[0].weekly = { project: '', evidence: {} };
  const r = report(f);
  assert.equal(r.meetingDate, undefined);
  assert.equal(r.actions[0].deadline, '未注明');
  assert.equal(r.actions[0].owners[0].name, '李明');
});

class Fake implements Gateway {
  sent: { chat: string; card: Card; uuid: string; msgType?: string }[] = [];
  ready = true;
  throwAfterSend = false;
  history = true;
  reads = 0;
  async resolve(ref: SourceRef) {
    return ref.kind === 'wiki'
      ? { ...ref, kind: 'docx' as const, token: 'demo', url: 'https://example.feishu.cn/docx/demo' }
      : ref;
  }
  async read(ref: SourceRef): Promise<Source> {
    this.reads++;
    if (!this.ready && ref.kind === 'minutes') throw new AgentError('not_ready', '等待转写');
    const f = fixture();
    return { ...(ref.token === 'weekly' ? f.weekly : f.meeting), ref };
  }
  async members(_chat: string) {
    return fixture().members;
  }
  async send(chat: string, card: Card, uuid: string, msgType?: 'interactive' | 'text') {
    this.sent.push({ chat, card, uuid, msgType });
    if (this.throwAfterSend) throw new Error('timeout');
    return 'om_' + this.sent.length;
  }
  async findSent(_chat: string, marker: string) {
    return this.history && this.sent.some(s => matchesDeliveryContent(JSON.stringify(s.card), marker)) ? 'om_found' : undefined;
  }
}
function setup(t: any) {
  const dir = mkdtempSync(join(tmpdir(), 'meeting-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new Store(dir),
    gateway = new Fake();
  let now = 1000000;
  const options = {
    store,
    gateway,
    operators: ['ou_operator'],
    chats: ['c1', 'c2'],
    extract: async () => parseExtraction(fixture().extraction),
    now: () => now,
  };
  store.state.bindings.c1 = { weekly: fixture().weekly.ref, operators: ['ou_operator'], revision: 1, updatedAt: now };
  store.state.bindings.c2 = { ...store.state.bindings.c1 };
  store.save();
  return {
    dir,
    store,
    gateway,
    options,
    engine: new Engine(options),
    advance: (n: number) => {
      now += n;
    },
    event: (id = 'm1', text = 'https://example.feishu.cn/docx/demo', chatId = 'c1') => ({
      id,
      text,
      chatId,
      actorId: 'ou_operator',
    }),
  };
}
test('同一事件重复投递只生成一份事项通知', async t => {
  const s = setup(t);
  await s.engine.accept(s.event());
  await s.engine.accept(s.event());
  await s.engine.tick();
  assert.equal(s.gateway.sent.length, 1);
  assert.equal(Object.values(s.store.state.jobs).length, 1);
});
test('同群重复链接不会重复 @，重新整理可发更新版', async t => {
  const s = setup(t);
  await s.engine.accept(s.event());
  await s.engine.tick();
  await s.engine.accept(s.event('m2'));
  await s.engine.tick();
  assert.equal(s.gateway.sent.filter(x => JSON.stringify(x.card).includes('<at ')).length, 1);
  await s.engine.accept(s.event('m3', '重新整理 https://example.feishu.cn/docx/demo'));
  await s.engine.tick();
  assert.equal(s.gateway.sent.filter(x => JSON.stringify(x.card).includes('<at ')).length, 2);
  assert.match(JSON.stringify(s.gateway.sent.at(-1)), /更新版/);
});
test('跨群状态隔离，通知只发到提交群', async t => {
  const s = setup(t);
  await s.engine.accept(s.event('a', undefined, 'c1'));
  await s.engine.accept(s.event('b', undefined, 'c2'));
  await s.engine.tick();
  assert.deepEqual(s.gateway.sent.map(x => x.chat).sort(), ['c1', 'c2']);
});
test('非操作人和未允许群完全忽略', async t => {
  const s = setup(t);
  await s.engine.accept({ ...s.event(), actorId: 'ou_other' });
  await s.engine.accept(s.event('b', undefined, 'c3'));
  await s.engine.tick();
  assert.equal(s.gateway.reads, 0);
  assert.equal(s.gateway.sent.length, 0);
});
test('从配置移除操作人后，旧绑定不会保留其发送权限', async t => {
  const s = setup(t);
  await s.engine.accept(s.event());
  s.options.operators = [];
  await s.engine.tick();
  assert.equal(s.gateway.sent.length, 0);
  assert.equal(Object.values(s.store.state.jobs)[0].status, 'failed');
});
test('周会链接本身不触发纪要通知', async t => {
  const s = setup(t);
  await s.engine.accept(s.event('m', fixture().weekly.ref.url));
  await s.engine.tick();
  assert.equal(s.gateway.sent.length, 0);
});
test('同时提交多个链接分别建任务', async t => {
  const s = setup(t);
  await s.engine.accept(s.event('m', 'https://x.feishu.cn/docx/a https://x.feishu.cn/docx/b'));
  await s.engine.tick();
  await s.engine.tick();
  assert.equal(s.gateway.sent.length, 2);
});
test('妙记每两分钟重试、三十分钟后终止', async t => {
  const s = setup(t);
  s.gateway.ready = false;
  await s.engine.accept(s.event('m', 'https://x.feishu.cn/minutes/' + 'a'.repeat(24)));
  await s.engine.tick();
  const j = Object.values(s.store.state.jobs)[0];
  assert.equal(j.status, 'waiting');
  const reads = s.gateway.reads;
  s.advance(119000);
  await s.engine.tick();
  assert.equal(s.gateway.reads, reads);
  s.advance(1000);
  await s.engine.tick();
  assert.ok(s.gateway.reads > reads);
  s.advance(30 * 60000);
  await s.engine.tick();
  assert.equal(j.status, 'failed');
  assert.doesNotMatch(JSON.stringify(s.gateway.sent), /<at /);
});
test('读取或模型失败不发送部分事项', async t => {
  const s = setup(t);
  s.options.extract = async () => {
    throw new AgentError('model', '模型失败');
  };
  await s.engine.accept(s.event());
  await s.engine.tick();
  assert.equal(Object.values(s.store.state.jobs)[0].status, 'failed');
  assert.doesNotMatch(JSON.stringify(s.gateway.sent), /<at /);
});
test('发送超时但实际成功：核验历史后完成，不重发', async t => {
  const s = setup(t);
  s.gateway.throwAfterSend = true;
  await s.engine.accept(s.event());
  await s.engine.tick();
  assert.equal(Object.values(s.store.state.jobs)[0].status, 'uncertain');
  s.advance(60000);
  await s.engine.tick();
  assert.equal(Object.values(s.store.state.jobs)[0].status, 'sent');
  assert.equal(s.gateway.sent.length, 1);
});
test('发送结果无法核验：保持待核验，禁止强制重复整理', async t => {
  const s = setup(t);
  s.gateway.throwAfterSend = true;
  s.gateway.history = false;
  await s.engine.accept(s.event());
  await s.engine.tick();
  s.advance(60000);
  await s.engine.tick();
  await s.engine.accept(s.event('m2', '重新整理 https://example.feishu.cn/docx/demo'));
  assert.equal(Object.values(s.store.state.jobs).filter(j => j.outcome === 'report').length, 1);
  assert.equal(s.gateway.sent.length, 1);
});
test('重启后恢复已持久化收件箱', async t => {
  const s = setup(t);
  s.engine.enqueue(s.event());
  const newStore = new Store(s.dir),
    newEngine = new Engine({ ...s.options, store: newStore });
  await newEngine.tick();
  assert.equal(s.gateway.sent.length, 1);
  assert.equal(Object.keys(newStore.state.inbox!).length, 0);
});
test('重启后 sending 只核验，已发送记录不会重发', async t => {
  const s = setup(t);
  await s.engine.accept(s.event());
  await s.engine.tick();
  const job = Object.values(s.store.state.jobs)[0];
  job.status = 'sending';
  job.parts[0].state = 'sending';
  s.store.save();
  const e = new Engine({ ...s.options, store: new Store(s.dir) });
  await e.tick();
  assert.equal(s.gateway.sent.length, 1);
});
test('部分已发送后失败，再次丢相同链接不会重复已发送通知', async t => {
  const s = setup(t);
  await s.engine.accept(s.event());
  await s.engine.tick();
  Object.values(s.store.state.jobs)[0].status = 'failed';
  s.store.save();
  await s.engine.accept(s.event('m2'));
  await s.engine.tick();
  assert.equal(s.gateway.sent.filter(x => JSON.stringify(x.card).includes('<at ')).length, 1);
});
test('生成期间更换周会绑定会停止旧通知', async t => {
  const s = setup(t);
  s.options.extract = async () => {
    s.store.state.bindings.c1.revision++;
    return parseExtraction(fixture().extraction);
  };
  await s.engine.accept(s.event());
  await s.engine.tick();
  assert.doesNotMatch(JSON.stringify(s.gateway.sent), /<at /);
  assert.equal(Object.values(s.store.state.jobs)[0].status, 'failed');
});
test('发送前已离群的人员不会被 @', async t => {
  const s = setup(t);
  let n = 0;
  s.gateway.members = async () => (++n >= 3 ? [] : fixture().members);
  await s.engine.accept(s.event());
  await s.engine.tick();
  assert.equal(s.gateway.sent.length, 0);
});
test('状态文件损坏拒绝启动，禁止清空去重记录', t => {
  const s = setup(t);
  writeFileSync(join(s.dir, 'state.json'), 'broken');
  assert.throws(() => new Store(s.dir));
});
test('独占进程锁阻止双实例', t => {
  const s = setup(t);
  const unlock = acquireLock(s.dir);
  assert.throws(() => acquireLock(s.dir), /另一个/);
  unlock();
  const again = acquireLock(s.dir);
  again();
});

const privateEvent = (id = 'dm1', text = 'https://example.feishu.cn/docx/demo', actorId = 'ou_operator') => ({
  sender: { sender_type: 'user', sender_id: { open_id: actorId } },
  message: {
    message_id: id,
    chat_id: 'private_chat',
    chat_type: 'p2p',
    message_type: 'text',
    content: JSON.stringify({ text }),
  },
});
test('私聊入口默认关闭，启用后仅路由到固定目标群并记录来源', () => {
  assert.equal(parseEvent(privateEvent()), undefined);
  const e = parseEvent(privateEvent('dm1', '发到 c2 https://example.feishu.cn/docx/demo'), 'c1')!;
  assert.equal(e.chatId, 'c1');
  assert.equal(e.sourceChatId, 'private_chat');
  const bot = privateEvent();
  bot.sender.sender_type = 'app';
  assert.equal(parseEvent(bot, 'c1'), undefined);
  assert.equal(parseEvent(privateEvent('b', '绑定周会 https://example.feishu.cn/docx/weekly'), 'c1'), undefined);
});
test('私聊富文本和文档分享同样识别链接，群消息目标保持不变', () => {
  const e = privateEvent();
  e.message.message_type = 'post';
  e.message.content = JSON.stringify({
    zh_cn: { content: [[{ tag: 'a', href: 'https://example.feishu.cn/docx/demo' }]] },
  });
  assert.equal(parseEvent(e, 'c1')?.chatId, 'c1');
  e.message.message_type = 'share_doc';
  e.message.content = JSON.stringify({ doc_url: 'https://example.feishu.cn/docx/demo' });
  assert.match(parseEvent(e, 'c1')!.text, /docx\/demo/);
  e.message.chat_type = 'group';
  e.message.chat_id = 'c2';
  assert.equal(parseEvent(e, 'c1')?.chatId, 'c2');
});
test('私聊任务重启恢复后使用目标群周会和成员，真实提及只发目标群', async t => {
  const s = setup(t);
  const e = parseEvent(privateEvent(), 'c1')!;
  s.engine.enqueue(e);
  const store = new Store(s.dir);
  const engine = new Engine({ ...s.options, store });
  await engine.tick();
  const j = Object.values(store.state.jobs)[0];
  assert.equal(j.sourceChatId, 'private_chat');
  assert.equal(j.weekly.token, s.store.state.bindings.c1.weekly.token);
  assert.equal(s.gateway.sent.length, 1);
  assert.equal(s.gateway.sent[0].chat, 'c1');
  assert.match(JSON.stringify(s.gateway.sent[0].card), /<at /);
});
test('非操作人的私聊和停用目标群不读取来源也不发通知', async t => {
  const s = setup(t);
  await s.engine.accept(parseEvent(privateEvent('a', undefined, 'ou_other'), 'c1')!);
  await s.engine.accept(parseEvent(privateEvent('b'), 'disabled')!);
  await s.engine.tick();
  assert.equal(s.gateway.reads, 0);
  assert.equal(s.gateway.sent.length, 0);
});
test('私聊与群内提交共享去重，重新整理仍可从私聊触发更新', async t => {
  const s = setup(t);
  await s.engine.accept(s.event());
  await s.engine.tick();
  await s.engine.accept(parseEvent(privateEvent(), 'c1')!);
  await s.engine.tick();
  assert.equal(s.gateway.sent.filter(x => JSON.stringify(x.card).includes('<at ')).length, 1);
  await s.engine.accept(parseEvent(privateEvent('dm2', '重新整理 https://example.feishu.cn/docx/demo'), 'c1')!);
  await s.engine.tick();
  assert.equal(s.gateway.sent.filter(x => JSON.stringify(x.card).includes('<at ')).length, 2);
  assert.ok(s.gateway.sent.every(x => x.chat === 'c1'));
  assert.match(JSON.stringify(s.gateway.sent.at(-1)), /更新版/);
});
test('私聊先提交后群内重复也不再提及，多个链接独立处理', async t => {
  const s = setup(t);
  await s.engine.accept(
    parseEvent(
      privateEvent('dm1', 'https://example.feishu.cn/docx/demo https://example.feishu.cn/docx/another'),
      'c1',
    )!,
  );
  await s.engine.tick();
  await s.engine.tick();
  await s.engine.accept(s.event('group1'));
  await s.engine.tick();
  assert.equal(s.gateway.sent.filter(x => JSON.stringify(x.card).includes('<at ')).length, 2);
  assert.ok(s.gateway.sent.every(x => x.chat === 'c1'));
});
test('私聊目标配置必须属于允许群，配置不会默认选择第一个群', t => {
  const s = setup(t);
  writeFileSync(join(s.dir, '.env'), 'ALLOWED_CHAT_IDS=oc_test\nPRIVATE_TARGET_CHAT_ID=oc_other\n');
  assert.throws(() => loadConfig(s.dir), /PRIVATE_TARGET_CHAT_ID/);
  writeFileSync(join(s.dir, '.env'), 'ALLOWED_CHAT_IDS=oc_test\n');
  assert.equal(loadConfig(s.dir).privateTargetChatId, undefined);
});

test('private test mode ignores group input but accepts private status and links', () => {
  const e = privateEvent();
  e.message.chat_type = 'group';
  assert.equal(parseEvent(e, 'c1', true), undefined);
  assert.equal(parseEvent(privateEvent('status', '状态'), 'c1', true)?.sourceChatId, 'private_chat');
});
test('private text report has names and links without cards or live mentions', () => {
  const r = report();
  r.actions[0].task += '<at user_id="all">bad</at>';
  const parts = plainReportParts(r, false, false);
  for (const p of parts) {
    assert.equal(p.msgType, 'text');
    assert.deepEqual(Object.keys(p.card), ['text']);
    assert.doesNotMatch(String(p.card.text), /<at|lark_md|\*\*/);
  }
  assert.match(String(parts[0].card.text), /李明/);
  assert.ok(String(parts[0].card.text).includes(r.sourceUrl));
});
test('plain text chunks fit JSON payload limit without broken Unicode', () => {
  const r = report();
  r.actions = Array.from({ length: 60 }, () => ({ ...r.actions[0], task: '长文本😀'.repeat(600) }));
  const p = plainReportParts(r, false, false);
  assert.ok(p.length > 1);
  for (const part of p) {
    assert.ok(Buffer.byteLength(JSON.stringify(part.card)) < 16000);
    assert.doesNotMatch(
      String(part.card.text),
      /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/,
    );
  }
});
test('private replies use group context but send only text to original private conversation', async t => {
  const s = setup(t);
  const e = new Engine({ ...s.options, privateReplyOnly: true });
  const memberChats: string[] = [];
  s.gateway.members = async chat => {
    memberChats.push(chat);
    return fixture().members;
  };
  await e.accept(parseEvent(privateEvent(), 'c1', true)!);
  await e.tick();
  assert.ok(memberChats.every(c => c === 'c1'));
  assert.equal(s.gateway.sent[0].chat, 'private_chat');
  assert.equal(s.gateway.sent[0].msgType, 'text');
  assert.doesNotMatch(JSON.stringify(s.gateway.sent), /<at /);
});
test('private mode pauses old group jobs and still processes new private work after restart', async t => {
  const s = setup(t);
  await s.engine.accept(s.event());
  const old = Object.values(s.store.state.jobs)[0];
  const e = new Engine({ ...s.options, store: new Store(s.dir), privateReplyOnly: true });
  await e.accept(parseEvent(privateEvent(), 'c1', true)!);
  await e.tick();
  assert.equal(s.gateway.sent.length, 1);
  assert.equal(s.gateway.sent[0].chat, 'private_chat');
  assert.equal(e.o.store.state.jobs[old.id].status, 'queued');
  await e.accept(s.event('group-new'));
  await e.tick();
  assert.equal(s.gateway.sent.length, 1);
});
test('private delivery deduplication is separate from historical group delivery', async t => {
  const s = setup(t);
  await s.engine.accept(s.event());
  await s.engine.tick();
  const e = new Engine({ ...s.options, privateReplyOnly: true });
  await e.accept(parseEvent(privateEvent(), 'c1', true)!);
  await e.tick();
  await e.accept(parseEvent(privateEvent('dm2'), 'c1', true)!);
  await e.tick();
  assert.equal(s.gateway.sent.filter(m => m.chat === 'private_chat').length, 2);
  assert.equal(s.gateway.sent.filter(m => m.chat === 'c1').length, 1);
  assert.equal(Object.values(s.store.state.jobs).filter(j => j.privateReply && j.outcome === 'report').length, 1);
});
test('private errors and duplicate notices stay plain text in private conversation', async t => {
  const s = setup(t);
  const e = new Engine({
    ...s.options,
    privateReplyOnly: true,
    extract: async () => {
      throw new AgentError('model', '模型失败');
    },
  });
  await e.accept(parseEvent(privateEvent(), 'c1', true)!);
  await e.tick();
  assert.equal(s.gateway.sent[0].chat, 'private_chat');
  assert.equal(s.gateway.sent[0].msgType, 'text');
  assert.match(String(s.gateway.sent[0].card.text), /模型失败/);
});
test('uncertain private sends verify private history without resending', async t => {
  const s = setup(t);
  s.gateway.throwAfterSend = true;
  const queried: string[] = [];
  s.gateway.findSent = async chat => {
    queried.push(chat);
    return 'om_found';
  };
  const e = new Engine({ ...s.options, privateReplyOnly: true });
  await e.accept(parseEvent(privateEvent(), 'c1', true)!);
  await e.tick();
  s.advance(60000);
  const restarted = new Engine({ ...s.options, store: new Store(s.dir), privateReplyOnly: true });
  await restarted.tick();
  assert.deepEqual(queried, ['private_chat']);
  assert.equal(s.gateway.sent.length, 1);
  assert.equal(Object.values(restarted.o.store.state.jobs)[0].status, 'sent');
});
test('gateway sends regular text using text message type and content', async () => {
  let request: any;
  const client: any = {
    im: {
      v1: {
        message: {
          create: async (r: any) => {
            request = r;
            return { code: 0, data: { message_id: 'om_text' } };
          },
        },
      },
    },
  };
  await new FeishuGateway(client).send('private_chat', { text: 'ordinary message' }, 'uuid', 'text');
  assert.equal(request.data.msg_type, 'text');
  assert.deepEqual(JSON.parse(request.data.content), { text: 'ordinary message' });
  assert.equal(request.data.receive_id, 'private_chat');
});

test('compact project grouping keeps distinct task owners attached to their own tasks', () => {
  const r = report();
  r.title = '智能纪要：组会';
  r.conclusions = [{ project: '新品项目', text: '样品已到。' }];
  r.actions = [
    {
      ...r.actions[0],
      project: 'A级新品',
      task: '提交设计稿',
      owners: [{ id: 'ou_a', name: '甲' }],
      concerns: [],
      deadline: '2026-11-06',
    },
    {
      ...r.actions[0],
      project: '新品项目',
      task: '审核报价',
      owners: [{ id: 'ou_b', name: '乙' }],
      concerns: [],
      deadline: '未注明',
    },
  ];
  const text = String(plainReportParts(r, false, false)[0].card.text);
  assert.match(text, /【周会】1105核心会议纪要/);
  assert.equal((text.match(/\d+\. 新品：/g) || []).length, 1);
  assert.match(text, /提交设计稿（11月6日）（甲）/);
  assert.match(text, /审核报价（乙）/);
  assert.doesNotMatch(text, /截止时间|会议结论：|未注明|甲、乙/);
});
test('compact summaries retain unresolved owners and dates instead of borrowing another task owner', () => {
  const r = report();
  r.actions[0].owners = [];
  r.actions[0].ownerLabel = '待确认';
  r.actions[0].deadline = '下个月';
  r.actions[0].concerns = ['截止时间保留原文，具体日期待确认', '负责人待确认'];
  const text = String(plainReportParts(r, false, false)[0].card.text);
  assert.match(text, /负责人待确认/);
  assert.match(text, /下个月/);
  assert.match(text, /具体日期待确认/);
  assert.doesNotMatch(text, /<at /);
});

test('私聊状态只统计同参考群、同操作者且同来源会话的任务，群状态仍按全群统计', async t => {
  const s = setup(t);
  s.options.operators.push('ou_other');
  s.store.state.bindings.c1.operators.push('ou_other');
  const engine = new Engine({ ...s.options, privateReplyOnly: true });
  const submit = async (id: string, text: string, actor: string, source: string) => {
    const event = privateEvent(id, text, actor);
    event.message.chat_id = source;
    await engine.accept(parseEvent(event, 'c1', true)!);
    await engine.tick();
  };
  s.gateway.throwAfterSend = true;
  await submit('report', fixture().meeting.ref.url, 'ou_other', 'dm2');
  s.gateway.throwAfterSend = false;
  for (const [actor, source, expected] of [
    ['ou_operator', 'dm1', 0],
    ['ou_operator', 'dm2', 0],
    ['ou_other', 'dm1', 0],
    ['ou_other', 'dm2', 1],
  ] as const) {
    await submit('status-' + actor + source, '状态', actor, source);
    const response = s.gateway.sent.at(-1)!;
    assert.equal(response.chat, source);
    assert.match(String(response.card.text), new RegExp('待核验 ' + expected));
    assert.match(String(response.card.text), /本人私聊/);
    assert.doesNotMatch(String(response.card.text), /群内|本群/);
  }
  await s.engine.accept({ ...s.event('group-report'), actorId: 'ou_other' });
  await s.engine.tick();
  await s.engine.accept(s.event('group-status', '状态'));
  await s.engine.tick();
  assert.match(JSON.stringify(s.gateway.sent.at(-1)?.card), /已完成 1.*待核验 0.*群内/);
});

test('私聊绑定与帮助解释参考群，单独重复发周会资料只回复一次，混合提交不多发提醒', async t => {
  const s = setup(t);
  const engine = new Engine({ ...s.options, privateReplyOnly: true });
  const submit = async (id: string, text: string) => {
    await engine.accept(parseEvent(privateEvent(id, text), 'c1', true)!);
    await engine.tick();
    return String(s.gateway.sent.at(-1)?.card.text);
  };
  const weekly = fixture().weekly.ref.url;
  assert.match(await submit('bind', '绑定周会 ' + weekly), /本人私聊/);
  assert.match(await submit('help', '帮助'), /参考群/);
  assert.match(await submit('repeat', weekly), /周会参考资料.*本次纪要/);
  await submit('repeat', weekly);
  assert.equal(s.gateway.sent.length, 3);
  assert.equal(s.gateway.reads, 1);
  await submit('mixed', weekly + ' ' + fixture().meeting.ref.url);
  await engine.tick();
  assert.equal(s.gateway.sent.length, 4);
  assert.ok(s.gateway.sent.every(m => m.chat === 'private_chat' && m.msgType === 'text'));
  assert.equal(Object.values(s.store.state.jobs).filter(j => j.outcome === 'report').length, 1);
});

test('模式切换不把收件箱里的私聊消息投到群里，切回后只回复本人一次', async t => {
  const s = setup(t);
  const privateEngine = new Engine({ ...s.options, privateReplyOnly: true });
  privateEngine.enqueue(parseEvent(privateEvent(), 'c1', true)!);
  const group = new Engine({ ...s.options, store: new Store(s.dir), privateReplyOnly: false });
  await group.tick();
  assert.equal(s.gateway.reads, 0);
  assert.equal(s.gateway.sent.length, 0);
  assert.ok(group.o.store.state.inbox?.dm1);
  const restored = new Engine({ ...s.options, store: new Store(s.dir), privateReplyOnly: true });
  await restored.tick();
  await restored.tick();
  assert.deepEqual(s.gateway.sent.map(m => m.chat), ['private_chat']);
});

test('群模式私聊入口提交的工作暂停至恢复群模式，未知模式的旧私聊收件不猜测目标', async t => {
  const s = setup(t);
  s.engine.enqueue(parseEvent(privateEvent('queued'), 'c1')!);
  s.store.state.inbox!.legacy = parseEvent(privateEvent('legacy'), 'c1')!;
  s.store.save();
  const privateEngine = new Engine({ ...s.options, store: new Store(s.dir), privateReplyOnly: true });
  await privateEngine.tick();
  assert.equal(s.gateway.sent.length, 0);
  const restored = new Engine({ ...s.options, store: new Store(s.dir), privateReplyOnly: false });
  await restored.tick();
  assert.deepEqual(s.gateway.sent.map(m => m.chat), ['c1']);
  assert.ok(restored.o.store.state.inbox?.legacy);
});

test('仅本人可请求会后移交模板，按输入生成单项草稿，不读纪要、不查成员、不转发', async t => {
  const s = setup(t);
  const engine = new Engine({ ...s.options, privateReplyOnly: true });
  const calls: string[] = [];
  s.gateway.members = async () => { calls.push('unexpected members'); return []; };
  s.gateway.resolve = async ref => { calls.push('unexpected resolve'); return ref; };
  engine.o.extract = async () => { calls.push('unexpected extract'); return parseExtraction(fixture().extraction); };
  const submit = async (id: string, text: string, actor?: string) => {
    const event = parseEvent(privateEvent(id, text, actor), 'c1', true)!;
    assert.ok(event);
    await engine.accept(event);
    await engine.tick();
    return String(s.gateway.sent.at(-1)?.card.text);
  };
  assert.match(await submit('empty', '移交模板'), /会后行动.*待确认/);
  const draft = await submit('manual', '/移交模板 春见柑｜确认打样｜李明｜｜周会讨论');
  assert.match(draft, /行动：确认打样\n执行人：李明\n计划日期：待确认/);
  assert.match(draft, /未发群.*未写表/);
  assert.doesNotMatch(draft, /http|ou_|oc_|<at/);
  await submit('manual', '/移交模板 春见柑｜确认打样｜李明｜｜周会讨论');
  await submit('other', '移交模板', 'ou_other');
  assert.equal(s.gateway.sent.length, 2);
  assert.ok(s.gateway.sent.every(m => m.chat === 'private_chat' && m.msgType === 'text'));
  assert.ok(Object.values(s.store.state.jobs).every(j => j.outcome === 'notice'));
  assert.equal(s.gateway.reads, 0);
  assert.deepEqual(calls, []);
});

test('群模式拒绝移交命令，带私聊链接或错误日期的草稿不能触发纪要处理', async t => {
  const s = setup(t);
  const engine = new Engine({ ...s.options, privateReplyOnly: true });
  const linked = '移交模板 项目|行动|同事|2027-01-19|' + fixture().meeting.ref.url;
  const event = privateEvent('p', linked);
  assert.equal(parseEvent(event, 'c1', false), undefined);
  event.message.chat_type = 'group';
  assert.equal(parseEvent(event, 'c1', false), undefined);
  await s.engine.accept(s.event('group-direct', linked));
  await s.engine.tick();
  assert.equal(s.gateway.sent.length, 0);
  for (const [id, input] of [['badlink',linked],['baddate','移交模板 项目|行动|同事|2027-02-29|周会']]) {
    await engine.accept(parseEvent(privateEvent(id, input), 'c1', true)!);
    await engine.tick();
    const text = String(s.gateway.sent.at(-1)?.card.text);
    assert.doesNotMatch(text, /http|2027-02-29|会后行动/);
    assert.match(text, /请/);
  }
  assert.equal(s.gateway.sent.length, 2);
  assert.equal(s.gateway.reads, 0);
});

test('brackets and punctuation around links are not swallowed',()=>{
  assert.equal(linksIn('【https://example.feishu.cn/docx/demo】、（https://example.feishu.cn/docx/demo2）').length,2);
});
test('permission rejection releases duplicate lock and permits a fresh submit',async t=>{
  const s=setup(t),send=s.gateway.send.bind(s.gateway);
  s.gateway.send=async()=>{throw new AgentError('permission','denied')};
  await s.engine.accept(s.event());await s.engine.tick();
  assert.equal(Object.values(s.store.state.jobs)[0].status,'failed');
  s.gateway.send=send;
  await s.engine.accept(s.event('m2','重新整理 https://example.feishu.cn/docx/demo'));await s.engine.tick();
  assert.equal(s.gateway.sent.length,1);
  assert.match(JSON.stringify(s.gateway.sent[0]),/更新版/);
  assert.ok(Object.values(s.store.state.jobs)[0].resolvedAt);
});
test('private followup survives restart, scopes, handoff and explicit completion',async t=>{
  const s=setup(t),e=new Engine({...s.options,privateReplyOnly:true});
  const submit=async(engine:Engine,id:string,text:string,source='dm')=>{
    await engine.accept({...s.event(id,text),sourceChatId:source});await engine.tick();
    return String(s.gateway.sent.at(-1)?.card.text);
  };
  await submit(e,'one',fixture().meeting.ref.url);
  const restarted=new Engine({...s.options,store:new Store(s.dir),privateReplyOnly:true});
  const list=await submit(restarted,'list','会后待办');
  const code=list.match(/T[A-F0-9]{10}/)?.[0];assert.ok(code);
  assert.doesNotMatch(await submit(restarted,'other','会后待办','other'),new RegExp(code));
  assert.match(await submit(restarted,'two','https://example.feishu.cn/docx/another'),/上次|延续/);
  const draft=await submit(restarted,'draft','移交待办 '+code);
  assert.match(draft,/\/会后收录/);assert.doesNotMatch(draft,/https|ou_|oc_|<at/);
  assert.match(await submit(restarted,'done','完成待办 '+code),/已完成/);
  assert.doesNotMatch(await submit(restarted,'after','会后待办'),new RegExp(code));
  assert.ok(s.gateway.sent.every(m=>m.chat==='dm'||m.chat==='other'));
});
test('private receipt review is scoped, waits for history and never triggers delivery of a second report',async t=>{
  const s=setup(t),e=new Engine({...s.options,privateReplyOnly:true});
  s.gateway.throwAfterSend=true;
  const submit=async(id:string,text:string,source='dm')=>e.accept({...s.event(id,text),sourceChatId:source});
  await submit('a',fixture().meeting.ref.url);await e.tick();
  const job=Object.values(s.store.state.jobs)[0];
  const cmd='核验回执 '+job.id.slice(0,8)+' 已收到';
  assert.ok(parseEvent(privateEvent('check',cmd),'c1',true));
  await submit('b',cmd);assert.equal(job.status,'uncertain');
  s.advance(11*60000);
  await submit('c',cmd,'elsewhere');assert.equal(job.status,'uncertain');
  await submit('d',cmd);assert.equal(job.status,'sent');
  assert.equal(job.review?.eventId,'d');assert.equal(s.gateway.sent.length,1);
});
