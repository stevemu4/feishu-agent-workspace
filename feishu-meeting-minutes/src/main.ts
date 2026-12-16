import type {Source,Member} from './types.ts';
import type {ExtractOptions} from './extract.ts';
import { writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig, missingConfig } from './config.ts';
import { pausedInboxCount } from './delivery.ts';
import { Store, acquireLock } from './store.ts';
import { createClient, FeishuGateway, lark, sdkLogger, safeLog } from './feishu.ts';
import { parseEvent } from './links.ts';
import { Engine } from './engine.ts';
import { extract } from './extract.ts';
import { UsageMeter, startRuntimeMonitor } from './monitor/telemetry.mjs';

process.on('uncaughtException', () => {
  safeLog('fatal_uncaught');
  process.exit(1);
});
process.on('unhandledRejection', () => {
  safeLog('fatal_rejection');
  process.exit(1);
});
async function main() {
  const c = loadConfig(),
    missing = missingConfig(c);
  if (missing.length) {
    console.error(`缺少配置：${missing.join('、')}`);
    process.exitCode = 1;
    return;
  }
  const unlock = acquireLock(c.dataDir);
  process.on('exit', unlock);
  const store = new Store(c.dataDir),
    gateway = new FeishuGateway(createClient(c), c.maxSourceChars);
  const health: { [key: string]: unknown } = {
    startedAt: new Date().toISOString(),
    ws: 'starting',
    lastEventAt: null,
    lastJobAt: null,
  };
  let generationQueue: Promise<unknown> = Promise.resolve();
  const generate=(m:Source,w:Source,u:Member[],options:ExtractOptions={}) => {
    const task=generationQueue.then(()=>extract(c,m,w,u,options));generationQueue=task.catch(()=>undefined);return task;
  };
  const engine = new Engine({
    store,
    gateway,
    operators: c.operators,
    chats: c.chats,
    privateReplyOnly: c.privateReplyOnly,
    messageFormat: c.messageFormat,
    extract: generate,
    onEvent: event => {
      health.lastJobAt = new Date().toISOString();
      safeLog(event);
    },
  });
  health.deliveryMode = c.privateReplyOnly ? 'private' : 'group';
  health.messageFormat = c.messageFormat;
  const ws = new lark.WSClient({
    appId: c.appId,
    appSecret: c.appSecret,
    logger: sdkLogger,
    loggerLevel: lark.LoggerLevel.error,
    wsConfig: { pingTimeout: 45 },
  });
  const dispatcher = new lark.EventDispatcher({ logger: sdkLogger }).register({
    'im.message.receive_v1': async event => {
      const message = parseEvent(event, c.privateTargetChatId, c.privateReplyOnly);
      if (message) {
        engine.enqueue(message);
        health.lastEventAt = new Date().toISOString();
        void engine.tick();
      }
    },
  });
  const runtimeMonitor = startRuntimeMonitor(ws, {
    meter: new UsageMeter(join(c.dataDir, 'api-usage')),
    directory: c.dataDir,
  });
  let disconnectedAt = Date.now();
  const watchdog = setInterval(() => {
    const state = ws.getConnectionStatus().state;
    health.ws = state;
    health.checkedAt = new Date().toISOString();
    health.pausedInbox = pausedInboxCount(store.state, c.privateReplyOnly);
    health.counts = Object.values(store.state.jobs).filter(j => !!j.privateReply === c.privateReplyOnly).reduce(
      (out, j) => ((out[j.status] = (out[j.status] || 0) + 1), out),
      {} as Record<string, number>,
    );
    const file = join(c.dataDir, 'health.json');
    writeFileSync(file + '.tmp', JSON.stringify(health), { mode: 0o600 });
    renameSync(file + '.tmp', file);
    if (state === 'connected') disconnectedAt = Date.now();
    else if (Date.now() - disconnectedAt > 180000) {
      safeLog('ws_watchdog_restart');
      process.exit(75);
    }
  }, 15000);
  const timer = setInterval(() => void engine.tick(), 1000);
  for (const signal of ['SIGTERM', 'SIGINT'] as const)
    process.on(signal, () => {
      clearInterval(timer);
      clearInterval(watchdog);
      if (runtimeMonitor) clearInterval(runtimeMonitor);
      process.exit(0);
    });
  safeLog('starting');
  void engine.tick();
  await ws.start({ eventDispatcher: dispatcher });
}
main().catch(() => {
  safeLog('startup_failed');
  process.exitCode = 1;
});
