import fs from 'node:fs';
import { runCodexReport } from '../src/codex-provider.js';
import { buildEvidencePrompt, parseSelection, renderEvidenceReport } from '../src/evidence-editor.js';
import { atomicJson } from '../src/job-ledger.js';
import { DISCOVERY_VERSION, DEFAULT_DISCOVERY_MODEL } from '../src/daily-discovery.js';
const model = process.argv[2];
const date = process.argv[3] || '2026-09-05';
if (!['gpt-5.6-sol','gpt-6-astra'].includes(model)) throw new Error('指定待比较模型');
const profile = `${DISCOVERY_VERSION}.${process.env.DAILY_DISCOVERY_MODEL || DEFAULT_DISCOVERY_MODEL}`.replace(/[^a-zA-Z0-9._-]/g, '_');
const packetPath = process.argv[4] || `runtime/evidence/${date}.${profile}.json`;
const { evidence } = JSON.parse(fs.readFileSync(packetPath));
const started = Date.now();
let result;
try {
  const raw = await runCodexReport(buildEvidencePrompt(date, evidence), { model, timeoutMs: 120000, webSearch: false, outputFormat: 'json' });
  const selection = parseSelection(raw);
  const report = renderEvidenceReport(selection, evidence, date);
  result = { model, date, elapsedMs: Date.now() - started, passed: true, items: selection.items.length, selection, report };
} catch (error) { result = { model, date, elapsedMs: Date.now() - started, passed: false, error: error.message }; }
atomicJson(`runtime/evaluation/${date}.${model}.json`, result);
console.log(JSON.stringify({ ...result, report: undefined, selection: undefined }));
