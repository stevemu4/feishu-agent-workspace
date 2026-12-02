# 链接整理员代码库

这是飞书“链接收藏与每日推送”数字员工的代码库。

当前版本完成 M1-M5：

- 使用飞书长连接 WebSocket 接收 `im.message.receive_v1`。
- 支持群聊 @机器人和私聊机器人发送链接。
- 从文本或富文本消息中提取多个 URL。
- 收到链接后立即发送中文回执。
- 使用 SQLite 做事件去重、链接去重和推送状态记录。
- 使用 trafilatura 抓取网页正文，失败后使用 Jina Reader 降级。
- 微信公众号链接会优先使用 Agent Reach / OpenCLI 读取浏览器登录态内容。
- 小红书链接会优先使用 Agent Reach / OpenCLI 读取浏览器登录态内容。
- 使用 DeepSeek API 整理标题、摘要、要点、标签和阅读时长。
- 写入飞书多维表格，抓取失败也会保留记录。
- 处理完成后回复结果卡片。
- 每天固定时间把每位用户自己的未推送内容私聊汇总给本人。
- 支持私聊发送“推送/汇总/日报”，或群里 @机器人发送这些指令，立即推送本人未推送收藏。

后续里程碑：

- M6：事件去重、链接去重、重试、断线重连、日志和运行文档完善。

## 运行环境

- Python 3.11+
- 飞书自建应用
- 已开启机器人能力
- 已启用长连接模式
- 已订阅事件：`im.message.receive_v1`

## 安装

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
```

生产部署或重建本机环境时建议使用已验证锁文件：

```bash
pip install -r requirements-lock.txt
```

## 配置

复制 `.env.example` 为 `.env`，填写飞书应用信息：

```bash
cp .env.example .env
```

必填：

```env
FEISHU_APP_ID=
FEISHU_APP_SECRET=
BITABLE_APP_TOKEN=
BITABLE_TABLE_ID=
DEEPSEEK_API_KEY=
```

可选：

```env
DEEPSEEK_BASE_URL=https://api.deepseek.com
DEEPSEEK_MODEL=deepseek-v4-flash
DEEPSEEK_THINKING=disabled
DEEPSEEK_TIMEOUT_SECONDS=90
MAX_CONTENT_CHARS=32000
MAX_FETCH_BYTES=8388608
BITABLE_BASE_URL=https://feishu.cn/base
PUSH_CRON_HOUR=9
PUSH_CRON_MINUTE=0
TIMEZONE=Asia/Shanghai
DB_PATH=./data/state.db
LOG_LEVEL=INFO
BITABLE_AUTO_CREATE_FIELDS=true
MAX_WORKERS=4
```

`DEEPSEEK_THINKING=disabled` 会让 V4 Flash 以非思考模式执行结构化摘要，避免简单整理任务产生额外延迟。网页抓取只允许公网 HTTP/HTTPS 地址，并限制单页最大下载体积。

如果 `BITABLE_AUTO_CREATE_FIELDS=true`，启动时会自动检查多维表格字段，缺失字段会按文本字段创建。建议给机器人应用开通多维表格读写权限。

也可以让脚本自动创建一个新的多维表格，并把 `BITABLE_APP_TOKEN` 和 `BITABLE_TABLE_ID` 写回 `.env`：

```bash
PYTHONPATH=src python -m link_collector.setup_bitable
```

如果要把旧表头迁移成当前推荐表头，可以执行：

```bash
PYTHONPATH=src python -m link_collector.migrate_bitable_headers
```

## 启动

```bash
PYTHONPATH=src python -m link_collector.main
```

启动后，在飞书群里 @机器人并发送链接，或私聊机器人发送链接。机器人会回复：

- 单个链接：`已收到，我正在阅读并整理这个链接。`
- 多个链接：`已收到 3 个链接，我会逐个阅读并整理。`

后台处理完成后，会继续回复整理结果卡片。每天到配置时间，会把每个人自己的未推送记录私聊发给本人。

也可以手动触发推送：

- 私聊机器人发送：`推送`、`汇总`、`日报`、`未推送`
- 群里 @机器人发送：`推送`、`汇总`、`日报`、`未推送`

群聊触发时，机器人只在群里做简短确认，收藏汇总会私聊发送给本人。

测试每日推送时，可以手动执行一次：

```bash
PYTHONPATH=src python -m link_collector.push_now
```

## 多维表格字段

代码会写入这些字段：

```text
收藏人
收藏时间
来源平台
标题
摘要
关键要点
标签
阅读时长
原文链接
处理状态
推送状态
推送时间
失败原因
收藏人 open_id
来源会话类型
来源会话 ID
原始消息 ID
规范化链接
```

为了降低首次测试门槛，自动建字段时会创建为文本字段。后续可以在飞书多维表格里把“标签”调整为多选字段。

## 飞书后台配置

需要在飞书开放平台完成：

- 创建自建应用。
- 开启机器人能力。
- 使用长连接模式接收事件。
- 订阅消息事件：`im.message.receive_v1`。
- 配置发送和接收消息权限。
- 配置读写多维表格权限。
- 配置获取用户基础信息权限。
- 发布应用到企业内使用。

## 当前限制

当前已可端到端测试 M1-M5。M6 中更细的失败补偿、管理命令和运维脚本还未展开。
