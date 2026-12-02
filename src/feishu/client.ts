import { sdkLogger } from "../core/safeLog.ts";
import * as lark from "@larksuiteoapi/node-sdk";
import { feishuConfig } from "./config.ts";

import { installFeishuHttpDeadline } from "./httpDeadline.ts";

installFeishuHttpDeadline();

const baseConfig = {
  appId: feishuConfig.appId,
  appSecret: feishuConfig.appSecret,
  logger: sdkLogger,
  loggerLevel: lark.LoggerLevel.info
};

let client: lark.Client | undefined;

export function getFeishuClient(): lark.Client {
  if (!client) client = new lark.Client(baseConfig);
  return client;
}

export function createFeishuWsClient(): lark.WSClient {
  return new lark.WSClient(baseConfig);
}

export function createFeishuEventDispatcher(handlers: Record<string, (event: any) => any>) {
  return new lark.EventDispatcher({ logger: sdkLogger, loggerLevel: lark.LoggerLevel.info }).register(handlers);
}

export { lark };
