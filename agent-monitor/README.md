# Agent OPS 监控站 · 使用与代码交接

站点入口为 https://monitor.linlee.com.cn/ 。管理员可以在一个页面查看消费日报、项目管理、合同审阅、会议纪要四个飞书 Agent 的运行状况、服务器资源和模型费用。

## 在本机打开演示

使用 Node.js 26.2.0 和 npm。在解压后的 agent-monitor 目录运行以下命令。

```sh
cd web-app
npm ci
cd ..
node demo.mjs
```

打开 http://127.0.0.1:3218 ，使用终端打印的邮箱和临时密码登录。请保留该终端，结束时按 Ctrl+C。每次启动都会创建独立的临时目录、新密码和模拟账本。数据包括四个 Agent、一周用量、部分异常状态和历史采样缺口。演示只生成一次心跳，三分钟后能看到过期提示。重新启动即可获得一份新快照。端口 3218 需空闲。

## 日常怎么看

| 我想看什么 | 打开哪里 | 怎么读 |
| --- | --- | --- |
| 现在需要处理什么 | 交付中心 / | 首看待核对，选条目看依据和核验步骤。J、K 顺序浏览，/ 搜索。稍后核对只暂存在当前标签页。近期记录展示每个助手的最近业务结果。 |
| 服务器状态和费用 | 运行总览 /operations | 先看顶部结论和最近心跳，再看四张 Agent 卡片与 CPU、内存、磁盘。点「刷新」会重读状态和费用。 |
| 哪个 Agent 有问题 | 全部 Agent /agents | 可按状态筛选。分别看进程、飞书连接、待办、需处理数量和最近成功记录。灰色历史格表示该半小时没有心跳。 |
| 调用和费用 | 全部 Agent 的费用筛选 | 默认近 7 天，可切到近 30 天、全部或自选日期。日期按北京时间，含首尾两天。关注未计价调用、缺档和计量起点；金额是已保存记录的估算，最终结算以供应商账单为准。 |
| 数据为什么停止更新 | 接入与权限 /access | 查最近一次上报和各 Agent 的账本可读性。采集器约每 60 秒上报，网页每 30 秒刷新状态，超过 3 分钟无新心跳即标为过期。 |

首次打开正式站会进入管理员登录页。监控页提供查看、筛选和刷新功能。判断一次业务交付是否成功，还需对照该 Agent 的最近成功记录和实际产物。离线情况由看板显示，站点自身没有主动飞书告警。

## 代码从哪里读

| 目录或文件 | 职责 |
| --- | --- |
| web-app/app/(monitor)/ | 路由组 /、/operations、/agents、/access 共用一个外壳，切页时保留顶栏和已读数据。各 page 和 API 校验登录。 |
| web-app/app/monitor-provider.tsx | 唯一的数据源：状态与费用轮询（后台标签页暂停、切回或重连后补拉、首页与 /access 不拉费用）、心跳过期只在临界点唤醒、费用周期与展开状态跨页保留。 |
| web-app/app/topbar.tsx 和 dashboard.tsx | 顶栏（滑动导航线）、结论句（异常名字可点直达）、刷新按钮状态机、心跳行。 |
| web-app/app/inbox.tsx、shared/delivery.ts | 将签名心跳中的业务异常、队列汇总和近期记录整理为只读列表。 |
| web-app/app/dashboard.tsx | 总览、权限与 Agent 详情页的状态筛选与定位高亮。 |
| web-app/app/components/motion-ui.tsx | 数值动画、展开与退出确认。 |
| web-app/shared/monitor-view.ts | 纯展示逻辑（可单测）：结论句、状态色分级、真实缺口与常态说明分离、费用周期标签、相对时间、日期纠偏、过期临界点计算。 |
| web-app/app/api/ | 登录、退出、状态读取、心跳接收、用量归档和查询。 |
| web-app/shared/ | 心跳格式、Ed25519 验签、历史采样、资源和费用汇总。内置 PEM 为验签公钥。 |
| web-app/lib/ | 管理员密码校验、会话、文件存储与历史云存储适配。 |
| collector/ | 从服务状态、运行快照和本地账本提取指标，签名发送心跳，按 Agent 和月份同步用量。 |
| demo.mjs | 本次交接附带的本地演示入口，生成模拟记录并使用网站自带的登录流程。 |

**数据路径**

采集器从四个 Agent 读取指标，经签名的 POST /api/heartbeat 与 POST /api/usage/archive 写入站点。浏览器登录后通过 GET /api/status 和 GET /api/usage 读取数据。按日期查询示例为 /api/usage?range=custom&from=2026-11-01&to=2026-11-07 。

## 运行配置与排查

公司服务器部署记录采用 Nginx 转发至本机 3218，systemd 单元为 agent-monitor-web.service。网站使用 Next.js standalone 构建。环境变量 MONITOR_STORAGE=filesystem、MONITOR_DATA_DIR=/var/lib/agent-monitor/data、MONITOR_ORIGIN=https://monitor.linlee.com.cn 。浏览器登录和退出会检查 Origin，更换入口时应一并检查此配置。

文件存储中的 auth/ 管理管理员与会话，monitor/v1/state.json 保存心跳和采样历史，usage/v1/<agent>/<YYYY-MM>.json 保存逐月用量。登录后若看到「等待接入」，先核对数据目录和采集器最近一次成功上报；若状态正常但费用缺失，单独检查对应月份的归档与采集器同步结果。

采集器通过 AGENT_ROOT 定位业务目录。AGENT_LAYOUT 默认 legacy，installed 对应 Linux 服务目录，workspace 对应源码目录。若只想检查本机采集结果，可运行 node collector/collector.mjs --snapshot；在具备账本和服务的机器上才会有真实指标。正式发布流程另需采集器专用配置和签名私钥。现有采集器源码固定校验旧心跳域名 monitor.auspex-ai.cn，迁移记录曾将此域名在采集服务器本机解析到回环地址。它和管理员访问的公司域名承担不同作用；调整域名前应核对服务器实际解析和 TLS 配置。


## 验证与版本依据

```sh
cd web-app
npm test
npm run build
npm run check
node tests/standalone.mjs
cd ..
node --test collector/*.test.mjs
```

生产构建后用 tests/standalone.mjs 启动一次性本机进程，默认回环端口 3219，也可传 --port 指定空闲端口。测试只在随机临时目录内读写，覆盖两类权限、跳转、业务记录、用量、故障恢复和退出。
