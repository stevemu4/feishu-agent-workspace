import { startContractConsole } from './console/adapter.mjs';
import { startRuntimeMonitor } from './monitor/telemetry.mjs';
import { config, validateConfig } from './config.js';
import { createEventDispatcher, createWsClient } from './feishu/client.js';
import { onMessage, startReviewQueue, stopReviewQueue, reviewConsole } from './handlers/onMessage.js';
import { logger } from './util/logger.js';

validateConfig();

startReviewQueue();
const wsClient = createWsClient();
startRuntimeMonitor(wsClient);
startContractConsole({review:reviewConsole});

wsClient.start({
  eventDispatcher: createEventDispatcher({
    'im.message.receive_v1': onMessage
  })
});

logger.info(
  {
    chatWhitelistSize: config.feishu.chatWhitelist.size,
    notifyCount: config.feishu.notifyOpenIds.length,
    chatNotifyRuleCount: config.feishu.chatNotifyOpenIds.size,
    llmModel: config.llm.model,
    llmThinking: config.llm.thinking,
    bitableEnabled: Boolean(config.bitable.appToken && config.bitable.tableId)
  },
  '飞书合同审阅数字员工已启动'
);

process.on('SIGINT', () => {
  logger.info('收到 SIGINT，进程退出');
  stopReviewQueue();
  process.exit(0);
});

process.on('SIGTERM', () => {
  logger.info('收到 SIGTERM，进程退出');
  stopReviewQueue();
  process.exit(0);
});

process.on('unhandledRejection', (reason) => {
  logger.error({ err: reason }, '未处理的 Promise rejection');
});
