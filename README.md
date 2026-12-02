# 操作台与四个飞书 Agent

操作台、消费日报、合同审阅、会议纪要和项目管理是五个独立项目。每个项目有自己的源码仓库、提交历史和发布节奏。

把它们放在同一个入口，是为了以后需要联动时，能从这里找到涉及的项目，并记录一起联调的版本。操作台已有状态查看和管理接口。以后新增的跨项目业务流程，仍需在相关项目中分别实现、测试和发布。

| 独立仓库 | 职责 | 本入口引用的提交 |
| --- | --- | --- |
| [操作台](https://github.com/stevemu4/agent-console) | 查看运行状态、任务与日志，提供管理入口。 | [`ab9991a`](https://github.com/stevemu4/agent-console/commit/ab9991abf09694d6c5d8ad0ad066bc9afca27f9a) |
| [消费日报](https://github.com/stevemu4/feishu-consumer-daily) | 采集消费资讯，生成飞书日报。 | [`ea6c313`](https://github.com/stevemu4/feishu-consumer-daily/commit/ea6c31334404822b6fbca7f8d3f293f5634e248a) |
| [合同审阅](https://github.com/stevemu4/feishu-contract-review) | 处理合同审阅请求，返回审阅意见。 | [`007ad12`](https://github.com/stevemu4/feishu-contract-review/commit/007ad1294ace585f4e60f6c0c9960705dbe9bcbb) |
| [会议纪要](https://github.com/stevemu4/feishu-meeting-minutes) | 整理会议内容，生成纪要。 | [`de8d09a`](https://github.com/stevemu4/feishu-meeting-minutes/commit/de8d09ad1daddf3e3fe5dec7112135485dd6fd76) |
| [项目管理](https://github.com/stevemu4/feishu-project-management) | 跟踪项目进度、待办和提醒。 | [`a678ac2`](https://github.com/stevemu4/feishu-project-management/commit/a678ac29b9e8a25628beaee0b316fa7c303ace01) |

表中的项目名称指向各仓库首页。下面的五个子模块各自固定到表中的提交，便于取回同一组代码。单独维护一个项目时，直接进入它自己的仓库即可。

需要同时取回五个项目时，运行以下命令。

```sh
git clone --recurse-submodules https://github.com/stevemu4/feishu-agent-workspace.git
```
