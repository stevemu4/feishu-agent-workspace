import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dailySchedule } from '../src/daily-timing.js';
import { healthSnapshot, markHealth, setDailySchedule } from '../src/health.js';

test('daily configuration accepts only Beijing morning schedules and reports invalid settings',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'schedule-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const env={DAILY_REPORT_HOUR:'10',DAILY_REPORT_MINUTE:'0',PATH:process.env.PATH,HOME:dir,FEISHU_DAILY_CHAT_ID:'test',FEISHU_APP_ID:'test',
    FEISHU_APP_SECRET:'test',GENERATION_PROVIDER:'codex',CODEX_BIN:'/nonexistent/codex'};
  const run=()=>{ const output=execFileSync(process.execPath,[fileURLToPath(new URL('../src/index.js',import.meta.url)),'--status'],
    {env,cwd:dir,timeout:15000,encoding:'utf8',stdio:['ignore','pipe','pipe']}); return JSON.parse(output.slice(output.indexOf('{\n  "selfMediaEnabled"'))); };
  assert.equal(run().dailyTime,'10:00');
  env.DAILY_REPORT_HOUR='15';
  const status=run();
  assert.equal(status.dailyScheduled,false);
  assert.match(status.dailyScheduleIssue,/暂停/);
  env.DAILY_REPORT_HOUR='11';env.DAILY_REPORT_MINUTE='59';
  assert.match(run().dailyScheduleIssue,/重试窗口/);
});
test('schedule detail reports next daily start and invalid configuration marks health',()=>{
  const now=Date.parse('2026-12-31T10:01:00+08:00');
  const schedule=(h,m)=>dailySchedule({dailyChatId:'test',dailyReportHour:h,dailyReportMinute:m},now);
  assert.equal(schedule(10,0).next,'2027-01-01 10:00');
  assert.equal(schedule(11,59).next,'2026-12-31 11:59');
  assert.equal(schedule(0,0).next,'2027-01-01 00:00');
  assert.equal(schedule(11,60).valid,false);
  markHealth('ws',now);markHealth('scheduler',now);
  setDailySchedule(schedule(15,0));
  assert.equal(healthSnapshot({now}).ok,false);
  setDailySchedule(schedule(10,0));
  assert.equal(healthSnapshot({now}).ok,true);
});
