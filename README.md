# Project Progress Agent P0

项目进度管理引擎已接入飞书长连接，同时保留本地模拟器和文件存储适配器。

## 能力

- 仅群协作模式：管理员在群内发送 `/群协作 开启`，无需表格即可独立归档、生成日报、提醒未回应的 @ 消息和私聊指定成员催办
- 从模板生成项目专属进度表
- 建立 `群聊 ID -> 项目表` 映射
- 白天归档项目群消息，晚间日报统一完成相关性判断、节点匹配、负责人和时间抽取
- 定时扫描式催办逻辑：催办前刷新飞书项目表的当前理论日期，依据理论日期、实际完成日期和依赖关系识别即将到期、已逾期与阻塞；日期为空时不催办
- 群聊 @ 待回应提醒：已绑定项目群中，被 @ 人 4 小时内没有在同群发言、也没有对被 @ 的原消息点表情时提醒一次；回应后自动关闭，不读取已读回执
- 超过阈值自动升级 @ 项目负责人
- 每个项目群独立归档消息，每天自动生成项目日报
- 日终复核高置信进展，项目表只写执行负责人、开始日期和理论日期
- 复制完整飞书多维表格模板，只在出现真实群消息依据后写入业务字段
- DeepSeek 多轮文字对话；可选 Qwen-VL 图片识别
- `/宣讲会` 打开独立的项目宣讲网页，上传资料、校对并下载可编辑 PPT
- `/帮助`、分类帮助、私聊 `/项目管理` 和机器人入群欢迎说明

## 无需表格的设计等子群

将机器人加入群后，由群主、群管理员或机器人管理员在本群发送 `/群协作 开启`。开启者成为该群负责人。此模式独立于项目表，不复制模板、不读取或写入项目表、不按节点日期催办。已使用项目表的群保持原模式，不能通过该命令覆盖现有项目。

- `/群协作 状态`：查看启用状态与规则；`/帮助 群协作`：完整帮助。
- `/群协作 关闭`：停止该群的归档、日报和催办，保留已有记录；重新开启仅处理重新开启后的消息和 @ 等待。
- 默认每天 18:30（Asia/Shanghai）总结本群讨论、决定、待办、负责人、风险与疑点。只处理本次开启以来的消息，不合并其他群；待办日期仅写入总结，不创建自动到期任务。
- 人与人 @ 超过 4 小时未回应提醒一次；本人后续在同群发言或对原消息点表情可结束等待。群内 @ 机器人说“去催人”只检查已到时的等待，不提前或重复催。
- 负责人私聊“去 设计群 催张三，让他跟进设计稿”可立即催指定成员；私聊 `/项目管理` 同时列出项目群和仅群协作群。
- 可选 `/群协作 关联 项目名称`、`/群协作 取消关联`，关联人需同时有本群管理权限和目标项目管理权限。关联仅记录管理归属，不共享消息、日报、权限或表格。
- 疑点保留在日报正文中；该模式不接入项目表待确认中心。宣讲会已迁移到独立网页，发送 `/宣讲会` 查看入口。

状态保存在原项目存储的可选 `collaboration` 字段中，旧项目无需迁移。消息、@ 等待和日报继续使用现有持久化机制。消息接收日志仅记录长度等元数据，不再输出消息正文片段。

## 运行

```bash
npm run demo
npm run sim
npm test
npm run feishu
```

当前环境如果没有 `npm`，也可以直接运行：

```bash
node --experimental-strip-types src/cli/demo.ts
node --experimental-strip-types src/cli/simulator.ts
node --test --experimental-strip-types test/*.test.ts
node --experimental-strip-types src/feishu/main.ts
```

## 飞书长连接

1. 复制 `.env.example` 为 `.env`，填入 `FEISHU_APP_SECRET` 和 `DEEPSEEK_API_KEY`。
2. 如需识图，额外填写 `QWEN_API_KEY`。文字与项目进度仍使用 DeepSeek，不需要整体切换模型。
3. 在飞书开放平台确认机器人能力、`im.message.receive_v1`、`im.chat.member.bot.added_v1`、消息读取/发送、获取群成员、获取消息内容和下载消息资源权限已开启。
4. 把机器人拉进项目群。
5. 启动：

```bash
npm install
npm run feishu
```

群里可用命令：

```text
@项目进程管理 扫描
@项目进程管理 去催人
@项目进程管理 可以催人吗
@项目进程管理 项目表
@项目进程管理 我是项目负责人
@项目进程管理 绑定项目表 https://.../base/...
/帮助
/帮助 催办
```

私聊机器人可以作为跨项目控制台：

```text
列出项目群
去 AI测试群 催人
催一下 中秋项目群
去 AI测试群 催郭乐，让他跟进设计
/项目管理
```

`催人` 会先读取飞书项目表当前的理论日期，再依据理论日期、实际完成日期和依赖关系扫描目标项目，并 `@` 表内负责人；理论日期为空时不催办，最后更新时间只用于追溯，不参与催办。如果飞书表读取失败，该项目本轮催办会跳过，避免使用旧缓存误催。`催姓名，让他/她做事项` 会在目标群中直接 `@` 唯一匹配的成员。群名、项目名或成员姓名不唯一时，机器人只在私聊要求补充信息，不会猜测发送。默认仅项目负责人可操作，也可通过 `REMINDER_OPERATOR_IDS` 配置管理员。

已绑定项目群中的人与人 @ 会进入独立的待回应队列。被 @ 人之后只要在同一群发送任意真人消息，或本人对这条原消息点表情反应，就视为已回应；其他人点表情或本人对别的消息点表情不算。如果超过 4 小时仍未回应，机器人会 @ 对方提醒一次。它不依赖项目节点日期、不读取已读状态、不重复催促，也不会写入项目表。可通过 `MENTION_RESPONSE_*` 环境变量关闭或调整等待和扫描时间。

## 机器人内帮助

发送 `/帮助` 查看实时能力总览，也可以发送 `/帮助 项目表`、`/帮助 绑定`、`/帮助 催办`、`/帮助 日报` 或 `/帮助 宣讲会`。自然语言“你能做什么”“这个机器人能干嘛”“催办逻辑是什么”同样可以触发确定性帮助，不会交给大模型临时编写。

负责人私聊发送 `/项目管理` 可查看自己能管理的项目群和跨群操作示例。机器人被加入群聊时会根据当前绑定状态发送一次欢迎说明；该能力需要在飞书开放平台订阅 `im.chat.member.bot.added_v1`。

完整手册位于 `docs/飞书项目管理Agent使用说明.md`。将手册发布到飞书后，可以配置 `HELP_DOCUMENT_URL`，机器人会在帮助卡片底部显示文档入口。

## 独立项目宣讲网页

项目提案功能已移除，旧 `/提案` 命令仅返回停用提示。

发送 `/宣讲会` 打开项目宣讲台，由网页处理资料整理、内容生成和 PPT 下载。网页入口通过 `BRIEFING_WEB_URL` 配置，Agent 不再加载提案或宣讲会生成 Skill，也不再为这两个命令调用模型。群消息归档、日报、催办、建表和待确认中心保持独立。

私聊仍支持 DeepSeek 文字对话；已绑定项目群的普通消息按归档和日报路径处理。可选图片识别仍需要配置视觉模型。

## 每日群聊总结

本次统计期间没有新的群消息（0 条）时，自动跳过日报，不生成总结、不发送空日报；有新消息时按原规则总结。仅群协作和项目表模式均适用。

机器人会从启用后开始持久化记录已绑定项目群的消息。默认每天 `18:30`（`Asia/Shanghai`）逐群执行：

1. 汇总当天的已确认进展、风险与阻塞、待确认事项和下一步。
2. 只接受同时指向“已有节点 + 原始消息”的候选更新。
3. 只有 `high` 置信更新会写入本地项目记录并同步飞书多维表格。
4. 较早消息不能覆盖节点更晚的进展；模糊信息进入待确认事项中心，人工确认前不改表。
5. 总结完成后，把日报发送回该项目对应的群聊；不同项目群互不混用消息。
6. 日报卡片只保留一个项目/date 标题，正文分区使用飞书可直接显示的粗体样式，不输出 `##`、`###` 或 `---`。

可通过 `.env` 调整：

```text
DAILY_SUMMARY_ENABLED=true
DAILY_SUMMARY_TIME=18:30
DAILY_SUMMARY_TIME_ZONE=Asia/Shanghai
DAILY_SUMMARY_RETENTION_DAYS=30
DAILY_SUMMARY_MAX_MESSAGES=300

MENTION_RESPONSE_REMINDER_ENABLED=true
MENTION_RESPONSE_TIMEOUT_HOURS=4
MENTION_RESPONSE_SCAN_INTERVAL_MINUTES=5
MENTION_RESPONSE_DATA_FILE=./data/mention-response-reminders.json
```

消息归档默认位于 `data/message-archive.json`，保留 30 天；日报状态也会持久化，服务重启后不会重复发送同一天的总结。

## CLI 模拟器

```text
msg <userId> <message>
reply <userId> <replyToMessageId> <message>
scan
show
exit
```

示例：

```text
msg u_zhang 启动会做完了，请确认
msg u_li 方案定稿这周五能弄完
scan
show
```

## 待确认事项中心（2026-09-06）

晚间 18:30 日报把不确定或互相冲突的节点信息收进持久化队列，保存原消息、发送者、时间、拟修改字段、版本和处理记录。普通群聊仍只归档；人工确认是即时写入的明确入口。

- 查看：在项目群或私聊发送 `/待确认`；每页 3 项，下一页 `/待确认 2`。
- 主动收录：在绑定项目群回复原消息，发送 `/待确认 收录`。此操作先留存证据，不自动猜测负责人和日期。
- 查看详情：`/待确认 查看 QXXXXXXXXXXXX`。
- 修改草稿：`/待确认 修改 QXXXXXXXXXXXX 节点=设计稿 负责人=张三 理论日期=2026-10-18`。只填要修改的字段；还支持开始日期，填“不改”撤销某字段的拟议变更。修改后必须确认新版本。
- 确认：`/待确认 确认 QXXXXXXXXXXXX v2`。
- 暂缓：`/待确认 暂缓 QXXXXXXXXXXXX v2`；列表入口 `/待确认 暂缓列表`。
- 恢复：`/待确认 恢复 QXXXXXXXXXXXX v3`。
- 编号和版本均需替换成实际卡片显示的值。完整帮助：`/帮助 待确认`。

群成员可以查看、收录本群事项。仅项目负责人或 REMINDER_OPERATOR_IDS 配置的机器人管理员可以修改、确认、暂缓、恢复；私聊仅显示自己可管理项目。更换项目绑定后，旧事项不可继续操作。

确认只更新选定节点的执行负责人、开始日期、理论日期，不写状态、实际完成、进度说明或最后更新时间。没有拟议字段时，“确认知悉”仅留处理记录，不改表。日期须为真实 YYYY-MM-DD，负责人须匹配本群唯一姓名。

确认前重新读取飞书当前值；参考值已过期时刷新草稿并要求再次确认。写入结果不明时保持“写入待核验”，冻结已确认内容，重试会先查表。旧卡片、重复点击和跨群转发不能越权写表。同项目的确认、晚间更新及催办刷新串行处理。

队列默认保存于 data/confirmations.json，可通过 CONFIRMATION_DATA_FILE 覆盖。未处理及暂缓事项持续保留；已确认事项及已结束回调记录保留 90 天。历史日报不会自动回填，新日报和手动收录开始使用此功能。

卡片按钮使用飞书新版 card.action.trigger 回调和长连接方式。文字指令与卡片调用同一套权限及版本检查，不依赖按钮回调。回调先持久化操作并返回提示，再异步处理；重启恢复未完成的回调操作。


## 2026-09-20 日志和可靠性修复

2026-09-20 修复：保留 9 月 18 日富文本/日报卡片修复。新增严格 TypeScript 类型检查，修正帮助分支、可选外部字段和消息角色类型。异常日志采用固定诊断字段，并在飞书 Client、WSClient、EventDispatcher 统一接入脱敏 logger；不序列化请求体、headers 或 Axios config。补全 .gitignore，未初始化/提交 Git。

默认进程 TZ 与 DAILY_SUMMARY_TIME_ZONE 一致，显式 TZ 仍优先；无效时区启动即报错。补充 UTC 跨日、相对日期、旧日期和夏令时测试。现有群隔离、三字段写表、确认中心、提醒和 Skills 路由不变。

验证：Node 26.2.0；隔离副本 96 项测试、tsc --noEmit 通过。SDK 错误使用实际 SDK 加假 HTTP 客户端，零真实测试消息/业务写表。旧日志里的历史凭证不会因本次代码修复消失；本次不改业务数据。实际部署和连接状态见本次交付报告。

开发静态检查：先 `npm ci` 安装锁定依赖，再运行 `npm run typecheck`。测试范围是 node:test 模拟，不等于真实飞书端到端验收。


2026-09-20 本次部署验证：正式目录测试 96/96 通过；LaunchAgent 重启后进程 30360 为 running，新增日志出现 ws client ready，检查时新增 stderr 0 字节；项目管理两项 Skills 已加载。没有发送验收消息或写业务表格，真实新业务链路仍待事件验收。


## 2026-09-20 第二轮评审修复

群内建表、换绑、认领负责人仅允许当前项目负责人、群主、群管理员或机器人管理员；全局模板仅机器人管理员可改。自动创建开启时也核验群身份，普通首发消息不会授予负责人权限。
日报失败后等待 10、20 分钟，当天最多尝试 3 次；计数持久化在 data/daily-summary-retries.json。发送前保存固定正文和 uuid，重试不重复生成这份正文；不确定发送超过 50 分钟停止自动重发。历史未完成投递保留待核验，不能直接删账本再重发。推理/写表期间更细粒度的断点仍是后续工作。
项目组隔离、确认中心、仅写执行负责人/开始日期/理论日期三字段的边界保持。新增权限、持久化重试、模拟休眠、冻结正文和损坏状态测试。隔离全量测试 106 项与 strict TypeScript 通过。

部署状态以第二轮修复落实报告为准；本段测试为隔离副本验证。


### 延迟任务处理

日报任务跨日或执行超过 50 分钟时停止后续处理，不补发过期日报；未覆盖消息在下一次日报继续汇总。已提交的远端请求无法撤销，发送结果不明时保留待核验。催办扫描未结束时不重复排队，同一节点从实际发送完成时间起至少间隔 12 小时。


私人监控：本机 data/api-usage 为开始计量后的 API 账本，data/monitor-runtime.json 为实时连接与汇总；不含正文和凭证，历史 Token 无法补录。费用估算不等于服务商账单。


群协作开启指令可直接发送 `/群协作 开启`，也可先 @ 机器人再发送同一指令；不需要先绑定项目。未知子命令会返回固定帮助。


## 2026-11-17 Agent Console deployment

Current maintenance source: /Users/fiora/Documents/Codex/2026-11-17/hey/work/agent-console. Deployed 55 source/test changes to the existing four server services; no .env, data, runtime, logs or node_modules replacement. Each service-account isolated regression suite and project/meeting TypeScript checks passed before installation. Production hashes match 55/55. All four services are active and connected; read APIs and redacted logs work; unauthenticated gateway returns 401; ports 8790-8794 bind loopback only. Dedicated nologin account has exact four-unit restart and bounded log-helper permissions. Rollback backup: /var/backups/agent-console/20261117-123424.

Mac build and synthetic preview verified. Production SSH tunnel and actual business acceptance remain pending; no real test messages were sent. Gateway credential remains root-only on server, not yet imported into Mac Keychain. See workspace README.md and docs/ACCEPTANCE.md for limits and next steps.

## 私聊项目结项

负责人或机器人管理员在飞书私聊发送 `/项目管理`，点「选择结项项目」，按项目和群名选中目标，再点「确认结项」。取消或等待卡片过期均保留原状态。结项成功后，本项目停止日报、节点催办和 @ 待回应提醒，原项目表和记录保留。监控站在项目管理卡的「已结项项目的历史告警」展示此前的日报异常。仅群协作继续使用原群的 `/群协作 关闭`。
