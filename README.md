# 飞书 Agent 与操作台

四个飞书 Agent 和操作台在下表。配套监控站在 `agent-monitor/`，历史链接整理员在 `link-organizer/`。 [历史改动说明](./CHANGELOG.md)

本仓库统一维护操作台与四个飞书 Agent 的源码。进入对应目录可查看各项目的 README、运行脚本和测试。

| 项目目录 | 职责 | 合并时的源提交 |
| --- | --- | --- |
| [操作台](./agent-console/) | 查看运行状态、任务与日志，提供管理入口。 | [`ab9991a`](https://github.com/stevemu4/feishu-agent-workspace/commit/ab9991abf09694d6c5d8ad0ad066bc9afca27f9a) |
| [消费日报](./feishu-consumer-daily/) | 采集消费资讯，生成飞书日报。 | [`ea6c313`](https://github.com/stevemu4/feishu-agent-workspace/commit/ea6c31334404822b6fbca7f8d3f293f5634e248a) |
| [合同审阅](./feishu-contract-review/) | 处理合同审阅请求，返回审阅意见。 | [`007ad12`](https://github.com/stevemu4/feishu-agent-workspace/commit/007ad1294ace585f4e60f6c0c9960705dbe9bcbb) |
| [会议纪要](./feishu-meeting-minutes/) | 整理会议内容，生成纪要。 | [`de8d09a`](https://github.com/stevemu4/feishu-agent-workspace/commit/de8d09ad1daddf3e3fe5dec7112135485dd6fd76) |
| [项目管理](./feishu-project-management/) | 跟踪项目进度、待办和提醒。 | [`a678ac2`](https://github.com/stevemu4/feishu-agent-workspace/commit/a678ac29b9e8a25628beaee0b316fa7c303ace01) |

## 获取代码

```sh
git clone https://github.com/stevemu4/feishu-agent-workspace.git
cd feishu-agent-workspace
```

五个项目各自保留依赖、配置和运行入口。请在对应项目目录中安装依赖和执行命令。
