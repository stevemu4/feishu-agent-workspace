# 消费资讯助手 v20

当前生产线路：本地 Node.js + 飞书长连接 + DeepSeek API。日报和区间报告共用 DeepSeek Search → 读取原文 → 事实摘录校验 → 独立总结，不启动 Codex，不需要桌面客户端保持打开。主模型 `deepseek-flash`，思考模式启用。历史 Codex/Tavily 模块保留兼容，但当前日报、周报不经过它们。

完整使用说明见 [docs/消费资讯助手-v20.md](docs/消费资讯助手-v20.md)。独立离线监控接入见 [docs/离线监控接入.md](docs/离线监控接入.md)。

## 运行

复制 `.env.example` 并填写飞书应用与 DeepSeek Key。若有 `bot-config.env`，它比 `.env` 优先；进程已有环境变量优先级最高。生产由现有 macOS LaunchAgent 保活，不要另启一份重复服务。

```sh
npm install
npm start
npm test
node src/index.js --status
node src/index.js --preview-daily 2026-10-19 --refresh
node src/index.js --preview-range 2026-10-12 2026-10-19 --refresh
node src/index.js --usage 2026-10-01
```

`--preview-*` 不连接飞书长连接、不发送消息；`--push-daily` 才会走原定时任务账本投递。`npm test` 已限定 `test/*.test.js`，不会扫描历史部署备份。

每天10:00推送昨天日报，按20分钟总预算提前21分钟准备。最晚当天12:00停止补发，已成功发送的日期不重发。保持自媒体采集、生成、推送暂停。电脑需登录、可运行并联网；本地保活不能代替独立离线监控。

## 数据与安全边界

- `runtime/report-jobs.json`：成功投递、固定正文、重试与UUID；也用于提取近7天已发事件。不要删除账本来解除任务状态。
- `runtime/reports/*.v20.*.json`：成稿、已选原文、校验结果、补搜与跨日去重结果。当前日期报告30分钟、历史日期7天有效。
- `runtime/articles/`：核验原文；显式刷新及当前日期报告重建会重新读取文章。
- `runtime/preferences/`：会话偏好；群内需要核验群主/管理员身份。可配置 `FEISHU_PREFERENCE_MANAGER_OPEN_IDS` 作为明确授权的管理者。
- `runtime/conversations/`：最近一次报告/链接/图片识别文字，按会话及用户隔离，7天过期，写入时清理旧文件；不保存图片二进制。定时群报告另存群内可追问的已发送事实。
- `runtime/usage/`：本Agent调用计数、接口usage、耗时、状态及价格快照，不记录Key、图片、请求正文或聊天内容。缺失用量/未知模型未估价；费用不是共享Key总账单。
- 本机状态看板 `http://127.0.0.1:8766/`；仅回环地址监听，无公共网络访问。`HEALTH_PORT=0` 可关闭。

飞书需要原有消息收发权限；图片读取使用 `im.v1.messageResource.get`，群设置权限检查使用 `im.v1.chat.get`。如果开放平台未授予相应读取权限，功能会失败或拒绝群设置修改，不会绕过权限。私聊偏好无需群权限。

## 定时发送

定时发送仅支持北京时间 00:00–11:59。设置无效时会暂停定时发送。修正配置后重启，通过 `--status` 查看 dailyTime、dailyScheduleIssue 和 nextScheduledAtBeijing。建议预留重试时间，过午不会自动补发。遇到送达结果不明的任务，先核实原群消息，避免重复发送。
