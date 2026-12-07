import { sdkLogger } from '../util/logger.js';
import * as lark from '@larksuiteoapi/node-sdk';
import { config } from '../config.js';

const baseConfig = {
  appId: config.feishu.appId,
  appSecret: config.feishu.appSecret,
  logger: sdkLogger,
  loggerLevel: lark.LoggerLevel.info
};

let client;

export function getClient() {
  if (!client) {
    client = new lark.Client(baseConfig);
  }
  return client;
}

export function createWsClient() {
  return new lark.WSClient(baseConfig);
}

export function createEventDispatcher(handlers) {
  return new lark.EventDispatcher({ logger: sdkLogger, loggerLevel: lark.LoggerLevel.info }).register(handlers);
}

export { lark };
