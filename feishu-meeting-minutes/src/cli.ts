import { readFileSync } from 'node:fs';
import { loadConfig, missingConfig } from './config.ts';
import { createClient, FeishuGateway } from './feishu.ts';
import { pausedInboxCount } from './delivery.ts';
import { Store } from './store.ts';
import { parseLink } from './links.ts';
import { resolveReport } from './resolve.ts';
import { reportParts } from './cards.ts';
import { parseExtraction } from './extract.ts';
async function main() {
  const c = loadConfig();
  const command = process.argv[2] || 'doctor';
  if (command === 'doctor') {
    const state = new Store(c.dataDir).state;
    console.log(
      JSON.stringify(
        {
          ready: missingConfig(c).length === 0,
          missing: missingConfig(c),
          model: c.model,
          allowedGroups: c.chats.length,
          operators: c.operators.length,
          weeklyBindings: Object.keys(state.bindings).length,
          deliveryMode: c.privateReplyOnly ? 'private' : 'group',
          pausedInbox: pausedInboxCount(state, c.privateReplyOnly),
          jobs: Object.values(state.jobs).filter(j => !!j.privateReply === c.privateReplyOnly).reduce(
            (a, j) => ((a[j.status] = (a[j.status] || 0) + 1), a),
            {} as Record<string, number>,
          ),
          note: '本地检查不证明飞书权限、事件订阅或真实消息已通过。',
        },
        null,
        2,
      ),
    );
  } else if (command === 'members') {
    const chat = process.argv[3];
    if (!chat || !/^oc_[A-Za-z0-9]+$/.test(chat)) throw new Error('用法：npm run members -- oc_xxx');
    console.log(JSON.stringify(await new FeishuGateway(createClient(c)).members(chat), null, 2));
  } else if (command === 'demo') {
    const sample = JSON.parse(readFileSync(new URL('../examples/demo.json', import.meta.url), 'utf8'));
    const report = resolveReport(parseExtraction(sample.extraction), sample.meeting, sample.weekly, sample.members);
    console.log(JSON.stringify({ report, cards: reportParts(report, false).map(p => p.card) }, null, 2));
  } else if (command === 'read') {
    const ref = parseLink(process.argv[3] || '');
    if (!ref) throw new Error('需要有效飞书链接');
    const source = await new FeishuGateway(createClient(c), c.maxSourceChars).read(ref);
    console.log(
      JSON.stringify({
        title: source.title,
        segments: source.segments.length,
        characters: JSON.stringify(source).length,
      }),
    );
  } else throw new Error('支持 doctor、members、demo、read');
}
main().catch(e => {
  console.error(e instanceof Error ? e.message : '命令失败');
  process.exitCode = 1;
});
