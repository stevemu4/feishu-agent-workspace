# 飞书会议总结助手

独立飞书机器人：接收操作人在允许群或私聊中提交的纪要链接，读取目标群周会资料，整理并发送会议结论、待办、真实 @ 负责人、截止时间与来源链接。群内提交回原群；启用私聊入口后，私聊提交固定发到配置的目标群。

## 使用

当前部署为私聊测试模式：`PRIVATE_REPLY_ONLY=true`、`MESSAGE_FORMAT=text`。只接收操作人的私聊，结果、失败和重复提示均用普通文本回复原私聊。负责人显示核验后的姓名，不实际 @。群内输入被忽略，旧群发任务暂停，绝不向参考群发消息。`PRIVATE_TARGET_CHAT_ID` 在此模式仅决定使用哪个群的周会绑定与成员名单。

普通文本采用紧凑项目简报：如 `【周会】1105核心会议纪要`，每个项目一条编号段落，合并进展、决定和待办，负责人放句末。正文保留具体执行人，段尾单独显示项目或模块统筹，二者独立核验；未注明的截止时间不显示空字段，明确日期和待确认依据保留。不重复“会议结论 / 负责人 / 截止时间”标签，不在每条之间插空行。

私聊中可直接发送纪要链接，或发送 `重新整理 <链接>`、`绑定周会 <链接>`、`状态`、`帮助`。测试记录与正式群发去重分开，之前群里已经发过的纪要仍可拿来私聊测试。只有用户明确要求恢复群发后，才把 `PRIVATE_REPLY_ONLY` 改为 `false` 并重启；普通文本格式保持不变。

以下为正常群发模式（`PRIVATE_REPLY_ONLY=false`）的行为：

- `绑定周会 <链接>`：支持飞书 docx、指向 docx/电子表格的 wiki、飞书电子表格。表格有多个页签时必须带 `?sheet=页签ID`。
- 直接发送会议纪要或妙记链接：逐份处理，直接发回原群，不必 @ 机器人。
- 私聊机器人直接发送纪要链接：启用 `PRIVATE_TARGET_CHAT_ID` 后，结果固定发送到该群；操作人权限、周会资料和群成员均按目标群校验。私聊与目标群提交共用去重记录。处理失败和重复提交提示也在目标群查看。
- `重新整理 <链接>`：针对修改后的纪要发送标记为“更新版”的报告；支持群内或私聊提交。
- `状态`：查看本群处理中、失败和待核验任务数量。
- `帮助`：显示上述用法。

`绑定周会`、`状态`、`帮助`仍在目标群使用。私聊仅接收纪要链接及重新整理请求。`PRIVATE_TARGET_CHAT_ID` 必须属于 `ALLOWED_CHAT_IDS`，留空则关闭私聊入口；不会根据消息文字改变目标群。

仅配置的操作人可以绑定和提交，机器人消息不会触发处理。重复事件、同群同一来源和仍在处理的更新请求会去重。发送结果不明时核验群消息，不盲目重发。不同群的绑定、通知和去重隔离。

## 本地启动

需要 Node.js 22.18+（本机已验证 Node.js 26.2）和 npm。

```sh
npm ci
cp .env.example .env
# 填写新应用凭据、OPERATOR_OPEN_IDS、ALLOWED_CHAT_IDS 与模型配置
chmod 600 .env
npm run doctor
npm test
npm run typecheck
npm start
```

`MODEL_ENV_FILE` 可指定现有本地 `.env`，仅借用 `DEEPSEEK_API_KEY`/`DS_API_KEY`、`DEEPSEEK_BASE_URL`、`DEEPSEEK_MODEL`。飞书凭据、操作人、数据均保持独立。`.env` 显式填写的模型配置优先。不会把源配置复制到报告或日志。

`npm run members -- oc_xxx` 只读列出本群姓名与新应用对应的 open_id，选择明确的操作人后写入 `.env`。不同应用的 open_id 不应直接混用。

## 飞书配置

创建企业自建应用并启用机器人。机器人加入目标群。发布所需权限与事件订阅；SDK 使用长连接，无需公网回调。

必要能力：

- 接收事件 `im.message.receive_v1`，允许接收用户发给机器人的单聊消息，以及群内普通用户消息（只授权 @ 消息无法实现丢链接自动触发）。
- 查看群成员 `im:chat.members:read`，发送机器人消息，读取群消息历史（核验超时投递）。
- 读取新版文档正文、元信息；读取知识库节点用于解析 wiki。
- 读取电子表格元信息、指定工作表与单元格值。
- 获取妙记元信息、导出妙记文字记录。新应用使用“导出妙记文字记录”权限；源妙记仍需允许应用访问/导出。

API 权限不等于具体文档访问权限。每份会议纪要、周会资料及妙记都需要授予应用读取权限。程序不会自动扩大分享范围。妙记还单独限制“谁可以下载视频、导出妙记”：仅授予可阅读权限，不一定允许转写导出。需所有者确认相应导出权限；该设置同时影响视频下载，请按组织要求配置。权限问题只提示失败，不回退浏览器抓取。

## 内容简报与人工校正

模型按项目/模块生成有原文证据的整段简报，跨模块产品信息归回对应项目；内容、媒介、PR 保留模块层次，跨项目事项与下周总结单列。每段独立提取统筹身份，不能用任务执行人冒充项目统筹。普通文本发送仍经过原有持久化、幂等和私聊目标校验。

`data/operator-review.json` 只由维护者录入操作人明确提供的校正，模型和资料文档不能自行创建它。校正绑定会议与周会页签的完整内容指纹，只对完全相同的来源快照生效，资料更新或更换来源后自动不使用。它包含可选的明确版式 layout（项目及分组），遗漏/重复版式项目会拒绝发送。此文件可能含真实会议内容，不打包、不提交版本控制。它是人工校正资料，不代表机器人从原文独立推断出了这些事实。

私聊仅显示有依据的名字，姓名不在参考群也可作为普通文字保留；以后若明确启用群发，群外/同名等人员仍无法真实 @。括号昵称只在姓名唯一对应时允许规范化，角色群体永远不扩展成 @所有人。

## 匹配规则与局限

周会表格若能识别表头行（如 项目 | 统筹 | 策划），段尾统筹只能取统筹/负责人类列，策划、内容、媒介等执行列的人只留在正文；项目匹配只看项目列。模型上下文会移除已识别周会表格的历史进度/计划等内容，但保留完整来源用于核验。长说明表头不影响项目和角色列识别。识别不到表头时沿用原规则。纪要明确指派优先，未指派时才参考周会项目负责人；有指派歧义时不以周会强行覆盖。姓名准确匹配本群唯一成员，文档人员引用则校验对应 open_id。多个共同负责人只有全部可核验才进行 @。模型判断仍需通过原文引用、群成员、日期和目标群校验，不具备人工审阅的绝对准确性。

周会表格保留单元格坐标、表头和合并单元格，仅读取绑定页签。页签有明确日期范围时以范围判断本次会议是否适用，超出范围则负责人待确认；换周需要重新绑定新页签。文档型周会按明确日期证据核对周次。历史待办不会被当作本次新任务。

日期以明确会议日期为基准。支持完整日期、今天/明天/后天、本周/下周星期、明确月日；其他写法保留原文并待确认。没有会议日期不使用链接提交时间推算。未注明截止时间保持未注明。

不读取图片/OCR、附件内容或文档插件中的隐藏内容。普通文档指向的其他文档不会自动展开。妙记只读取现有文字记录；未转写完成每 2 分钟重试，最多等待 30 分钟。不做录音上传或额外语音转写。超长资料拒绝处理，不截断后发送。

## 离线评估（不带人工校正）

`npm run eval -- --snapshot 快照.json [--response 模型返回.json] [--expected 人工版.txt] [--out 目录]`

- 快照为 `{"meeting": Source, "weekly": Source, "members": [...]}`；旧快照缺表头时自动从行文本恢复。
- `--response` 重放已存模型返回（如 `last-model-response.json` 的副本），不调用模型；不给则调用一次已配置模型。
- 始终不加载人工校正到生成上下文，不读写 `state.json`，不发飞书消息；`--expected` 可使用人工版文本或含 layout/segments 的校正 JSON，仅在生成之后做对照。
- 输出 `report.txt`（将发送的正文）、`uncited.txt`（没有被任何段落引用的会议原文）、`briefs.json`、`compare.json`（与人工版按项目对照：缺失、多余、分组错误、统筹不符）。未引用段计数包括部分标题；项目机械对照不是语义准确率。文件含会议内容，0600 权限写入 `eval-output/`（已忽略版本控制）。

## 自启动、数据与排障

```sh
npm run launchd:install
launchctl print gui/$(id -u)/com.fiora.meeting-minutes-agent
cat data/health.json
npm run launchd:remove
```

服务独占 `data/process.lock`，状态原子写入 `data/state.json`。收件箱在事件确认前落盘，发送前冻结每片卡片及幂等 UUID。发送超时或发送后崩溃只核验历史；无法证明成功时保留 `uncertain`，不重复 @。`data/health.json` 记录连接状态、更新时间与任务计数；日志不包含原文、密钥或原始 SDK 错误对象。`data/last-model-response.json` 以 0600 权限保存最近一次模型响应用于排错，可能含会议内容；它与通知历史一样属于私有数据。

连续断线 3 分钟进程退出，launchd 自动重新启动。电脑休眠、关机或断网期间不保证即时接收，恢复后应在群中检查 `状态`，必要时重新发送链接。

`uncertain` 任务需要运维核验群中“纪要通知编号”。若已送达，恢复历史读取权限后自动识别；若长期无法确认，请勿清空状态或强制重发。状态损坏会阻止启动，应从完整备份恢复。单机单实例部署；不支持多个进程共同读写同一状态目录。

备份 `.env` 与 `data/` 到受控位置，保持 0600 权限，勿加入版本控制或公开压缩包。停服务后再备份/恢复状态，恢复后优先核验发送中任务。卸载自启动不会删除配置和历史。

## 测试

`npm test` 覆盖文档表格、电子表格合并、人员引用、同名、群外人员、临时改派、共同负责、周次、日期、伪造提及、群隔离、权限失败、重复事件、发送超时、重启恢复及进程锁。`npm run demo` 使用虚构资料展示输出，不访问网络、不发送消息。

上线验收需另外验证真实文档、妙记、真人消息事件及真实 @ 投递；本地测试与 `running` 进程状态均不能替代实际验收。


# 2026-11-06 会议纪要助手服务器迁移

现行生产位置：brand-marketing-tools-01（172.16.100.108），`/opt/feishu-agents/meeting-minutes`，`feishu-meeting-minutes.service`。Node.js 26.2.0，独立系统用户 `agent-meeting-minutes`，开机启动及异常退出自动重启。Mac 原 `com.fiora.meeting-minutes-agent` 已停止并 disabled；原代码和数据保留为切换时备份，不会自动同步。

保持 PRIVATE_REPLY_ONLY=true、MESSAGE_FORMAT=text，只回复已授权操作人的原私聊，群发关闭。迁移时复制 6 个配置和状态文件，逐文件 SHA-256 核验。独立保存解析后的模型配置，不再读取 Mac MODEL_ENV_FILE；有效配置逐项比对一致。保留周会绑定、操作人限制、人工校正、去重、失败记录和冻结的待发送内容。历史群任务迁移后逐项一致，无新群投递。

迁移工作副本：`/Users/fiora/Documents/Codex/2026-11-06/wo-m-2/work/meeting-migration/agent`。代码改动只增加安全用量账本、带 PID/时间的连接快照、未来任务完成时间。未改变提取提示词、事实验证和群隔离规则。用量从本次接入起记录，过去未采集的费用无法回补；历史任务没有完成时间时不猜测送达时间。

监控采集器：`/opt/feishu-agents/monitor`，沿用唯一的 `feishu-agent-monitor.timer`、签名和目的站。第四个 agent ID 为 meeting。后台与页面同时支持四个 agent，兼容迁移前的三 agent 数据包；保留鉴权、字段白名单和签名时效验证。暂停的旧群任务不计入当前私聊告警；当前失败或不确定投递仍报关注，不清空记录。上报只含状态、数量、时间和用量，不上传会议正文、人员标识、原始日志或密钥。

验证：本地与 Linux 正式目录各 108/108 测试、严格 TypeScript 检查通过；监控站 22/22 测试、类型检查和生产构建通过。新 PID 连接 connected、快照新鲜，模型 /models 返回 200。监控已成功接收四 agent 签名心跳和会议助手首次用量归档。真实私聊消息验收状态以本次最终报告为准，连接状态不能替代实际回复。

回退代码和切换快照：`/var/backups/feishu-agents/meeting-migration-20261106`（root-only）。需要回退时先停止服务器实例，导出服务器最新 data，再核对恢复本机；禁止两端同时运行。监控页面回退至只接受三 agent 的旧版本前，要先恢复旧采集器；不要删除云端用量历史。此目录是迁移时点备份，不是持续或异地备份。


## 2026-11-17 Agent Console deployment

Current maintenance source: /Users/fiora/Documents/Codex/2026-11-17/hey/work/agent-console. Deployed 55 source/test changes to the existing four server services; no .env, data, runtime, logs or node_modules replacement. Each service-account isolated regression suite and project/meeting TypeScript checks passed before installation. Production hashes match 55/55. All four services are active and connected; read APIs and redacted logs work; unauthenticated gateway returns 401; ports 8790-8794 bind loopback only. Dedicated nologin account has exact four-unit restart and bounded log-helper permissions. Rollback backup: /var/backups/agent-console/20261117-123424.

Mac build and synthetic preview verified. Production SSH tunnel and actual business acceptance remain pending; no real test messages were sent. Gateway credential remains root-only on server, not yet imported into Mac Keychain. See workspace README.md and docs/ACCEPTANCE.md for limits and next steps.
