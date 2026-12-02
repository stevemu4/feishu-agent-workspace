import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';

test('paused self-media blocks preview, push and collection before jobs or network; daily stays enabled', () => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'self-media-paused-'));
  try {
    const entry=fileURLToPath(new URL('../src/index.js',import.meta.url));
    const env={PATH:process.env.PATH,HOME:dir,TMPDIR:dir,GENERATION_PROVIDER:'codex',FEISHU_APP_ID:'cli_test',FEISHU_APP_SECRET:'test-only',SELF_MEDIA_ENABLED:'false',FEISHU_SELF_MEDIA_OPEN_ID:'test-recipient',FEISHU_DAILY_CHAT_ID:'test-daily-group',CODEX_BIN:'/nonexistent/codex'};
    const run=arg=>spawnSync(process.execPath,[entry,arg,'2026-09-23'],{cwd:dir,env,encoding:'utf8',timeout:5000});
    for(const cmd of ['--preview-self-media','--push-self-media','--capture-weibo']) {
      const result=run(cmd);
      assert.equal(result.status,1);
      assert.match(result.stderr,/自媒体资讯已暂停/);
      assert.doesNotMatch(result.stdout,/task_start|report_delivery|开始预览|开始手动/);
      assert.equal(fs.existsSync(path.join(dir,'runtime/report-jobs.json')),false);
    }
    const status=run('--status');
    assert.equal(status.status,0);
    assert.match(status.stdout,/"selfMediaEnabled": false/);
    assert.match(status.stdout,/"selfMediaScheduled": false/);
    assert.match(status.stdout,/"dailyScheduled": true/);
  } finally {fs.rmSync(dir,{recursive:true,force:true});}
});
