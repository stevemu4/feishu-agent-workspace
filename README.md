# 飞书四助手与监控站

在飞书会话中使用助手，在[监控站](https://monitor.linlee.com.cn/)查看运行状态、待核对事项和用量。网站只读，收到异常提示时请回到对应的飞书会话核对。

| 模块 | 用途 |
| --- | --- |
| [消费日报](feishu-consumer-daily/) | 汇总资讯并按日发送 |
| [项目管理](feishu-project-management/) | 跟进群内项目、进度表与每日汇总 |
| [合同审阅](feishu-contract-review/) | 审阅合同并返回审阅结果 |
| [会议纪要](feishu-meeting-minutes/) | 整理会议内容并投递纪要 |
| [监控站](agent-monitor/) | 接收签名心跳，展示业务记录、服务状态和费用 |

## 本地验证

使用 Node.js 26.2.0 和 npm，在仓库根目录执行以下命令。测试和演示应使用独立的临时数据，不要连接生产机器人。

```sh
set -e
for dir in feishu-* agent-monitor/web-app; do
  (cd "$dir" && npm ci && npm test)
done
node --test agent-monitor/collector/*.test.mjs
(cd agent-monitor/web-app && npm run build && npm run check && node tests/standalone.mjs --port 3427)
```

[网站演示及采集说明](agent-monitor/README.md)中列出了模拟数据的启动方式。部署时单独配置各服务的凭据、签名密钥和数据目录。不要将生产配置、消息内容或运行账本提交到仓库。
