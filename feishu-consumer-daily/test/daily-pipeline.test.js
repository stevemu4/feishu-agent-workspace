import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';

function previewProcess(args, {cwd,env,timeout=15000}) {
  return execFileSync(process.execPath,args,{cwd,env,timeout,encoding:'utf8'});
}

test('real preview entry sequences discovery, evidence and offline editing; refresh reruns discovery', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'daily-pipeline-'));
  try {
    const date = '2026-09-21';
    const url = 'https://example.com/articles/tea-launch';
    const hash = createHash('sha256').update(url).digest('hex');
    const sourceId = `E${hash.slice(0, 10)}`;
    const article = { schema: 3, title: '瑞幸发布新品', url, publishedAt: date, fetchedAt: Date.now(), body: '9月21日，瑞幸宣布在中国内地门店推出桂花拿铁。' };
    fs.mkdirSync(path.join(dir, 'runtime/articles'), { recursive: true });
    fs.writeFileSync(path.join(dir, `runtime/articles/${hash}.json`), JSON.stringify(article));
    const discovery = JSON.stringify({ status: 'ok', candidates: [{ title: article.title, url, publishedAt: date, category: 'tea' }] });
    const selection = JSON.stringify({ items: [{ sourceId, brand: '瑞幸', category: 'tea', action: '新品上新', productName:'桂花拿铁', quoteId: 'Q1', eventDate: date, dateQuote: article.body }], focusId: sourceId, followupIds: [sourceId] });
    const summary = JSON.stringify(Object.fromEntries(Object.entries({ focus: '瑞幸在中国内地推出咖啡新品，可关注新品如何在门店呈现。', observation: '本期咖啡新品已在内地门店推出，现有材料未披露具体配方。', idea: '可尝试比较新品菜单信息的呈现方式，测试顾客能否理解产品特点。', followup: '继续核实桂花拿铁售价和活动持续时间，补齐决策信息。' }).map(([key, text]) => [key, { text, sources: [sourceId] }])));
    const calls = path.join(dir, 'calls.jsonl');
    const executable = path.join(dir, 'fake-codex.cjs');
    fs.writeFileSync(executable, `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
const prompt = fs.readFileSync(0, 'utf8');
fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify(args) + '\\n');
if (args.includes('--search')) {
  console.log(JSON.stringify({type:'item.completed',item:{type:'web_search'}}));
  console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:${JSON.stringify(discovery)}}}));
} else console.log(prompt.includes('你负责消费日报的总结编辑') ? ${JSON.stringify(summary)} : ${JSON.stringify(selection)});
`, { mode: 0o700 });
    const env = {
      PATH: process.env.PATH, HOME: dir, TMPDIR: dir,
      FEISHU_APP_ID: 'cli_test', FEISHU_APP_SECRET: 'test-only-no-network',
      GENERATION_PROVIDER: 'codex', CODEX_BIN: executable,
      DAILY_CODEX_MODEL: 'gpt-6-astra', CODEX_TIMEOUT_MS: '5000',
      REPORT_TOTAL_TIMEOUT_MS: '10000',
    };
    const entry = fileURLToPath(new URL('../src/index.js', import.meta.url));
    const preview = refresh => previewProcess([entry, '--preview-daily', date, ...(refresh ? ['--refresh'] : [])], {cwd:dir,env});
    const output = preview(false);
    assert.match(output, /daily_discovery_web_search/);
    assert.match(output, /daily_edit_start/);
    assert.match(output, /【瑞幸】新品上新/);
    assert.doesNotMatch(output, /daily_discovery_fallback|daily_api_fallback|report_delivery_complete/);
    let recorded = fs.readFileSync(calls, 'utf8').trim().split('\n').map(JSON.parse);
    assert.equal(recorded.length, 3);
    assert.ok(recorded[0].includes('--search'));
    assert.ok(recorded[1].includes('web_search="disabled"'));
    assert.ok(recorded[2].includes('web_search="disabled"'));
    assert.match(output, /daily_summary_start/);
    assert.ok(fs.readdirSync(path.join(dir, 'runtime/reports'))[0].includes('v22.gpt-first-v1.gpt-6-astra'));
    assert.equal(fs.existsSync(path.join(dir, 'runtime/report-jobs.json')), false);
    preview(false);
    assert.equal(fs.readFileSync(calls, 'utf8').trim().split('\n').length, 3);
    preview(true);
    recorded = fs.readFileSync(calls, 'utf8').trim().split('\n').map(JSON.parse);
    assert.equal(recorded.length, 6);
    assert.ok(recorded[3].includes('--search'));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('offline CLI harness still fails a hung preview at its timeout',()=>{
  assert.throws(()=>previewProcess(['--eval','setInterval(()=>{},1000)'],
    {timeout:100,env:{}}),error=>error.code==='ETIMEDOUT');
});
