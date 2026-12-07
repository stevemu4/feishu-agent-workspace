# Agent OPS 监控站 · 使用与代码交接

整理日期为 2026-11-24。站点入口为 https://monitor.linlee.com.cn/ 。管理员可以在一个页面查看消费日报、项目管理、合同审阅、会议纪要四个飞书 Agent 的运行状况、服务器资源和模型费用。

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
| 现在需要处理什么 | 运行总览 / | 先看顶部结论和最近心跳，再看四张 Agent 卡片与 CPU、内存、磁盘。点「刷新」会重读状态和费用。 |
| 哪个 Agent 有问题 | 全部 Agent /agents | 可按名称或状态筛选。分别看进程、飞书连接、待办、需处理数量和最近成功记录。灰色历史格表示该半小时没有心跳。 |
| 调用和费用 | 全部 Agent 的费用筛选 | 默认近 7 天，可切到近 30 天、全部或自选日期。日期按北京时间，含首尾两天。关注未计价调用、缺档和计量起点；金额是已保存记录的估算，最终结算以供应商账单为准。 |
| 数据为什么停止更新 | 接入与权限 /access | 查最近一次上报和各 Agent 的账本可读性。采集器约每 60 秒上报，网页每 30 秒刷新状态，超过 3 分钟无新心跳即标为过期。 |

首次打开正式站会进入管理员登录页。监控页提供查看、筛选和刷新功能。判断一次业务交付是否成功，还需对照该 Agent 的最近成功记录和实际产物。离线情况由看板显示，站点自身没有主动飞书告警。

## 代码从哪里读

| 目录或文件 | 职责 |
| --- | --- |
| web-app/app/(monitor)/ | 路由组：/、/agents、/access 共用一个外壳，切页时顶栏、结论句和已读数据都不卸载。layout 和每个 page 都各自校验登录。 |
| web-app/app/monitor-provider.tsx | 唯一的数据源：状态与费用轮询（后台标签页暂停、切回或重连后补拉、/access 不拉费用）、心跳过期只在临界点唤醒、费用周期与展开状态跨页保留。 |
| web-app/app/shell.tsx | 顶栏（滑动导航线）、结论句（异常名字可点直达）、刷新按钮状态机、心跳行。 |
| web-app/app/views.tsx | 三个页面的内容；Agent 详情页的状态筛选与定位高亮。 |
| web-app/app/motion.tsx | 全站共用的动效部件：数值滑动、内容替换淡入、高度展开、滑动指示器、分段控件、列表进出场。曲线与时长在 globals.css 顶部统一定义。 |
| web-app/shared/monitor-view.ts | 纯展示逻辑（可单测）：结论句、状态色分级、真实缺口与常态说明分离、费用周期标签、相对时间、日期纠偏、过期临界点计算。 |
| web-app/app/api/ | 登录、退出、状态读取、心跳接收、用量归档和查询。 |
| web-app/shared/ | 心跳格式、Ed25519 验签、历史采样、资源和费用汇总。内置 PEM 为验签公钥。 |
| web-app/lib/ | 管理员密码校验、会话、文件存储与历史云存储适配。 |
| collector/ | 从服务状态、运行快照和本地账本提取指标，签名发送心跳，按 Agent 和月份同步用量。 |
| console-readonly/ | 同域名下供操作台调用的只读接口，包括快照导出、会话校验代理、测试和原安装脚本。 |
| demo.mjs | 本次交接附带的本地演示入口，生成模拟记录并使用网站自带的登录流程。 |

**两条数据路径**

1. 监控网页：采集器从四个 Agent 读取指标，经签名的 POST /api/heartbeat 与 POST /api/usage/archive 写入站点。浏览器登录后通过 GET /api/status 和 GET /api/usage 读取数据。按日期查询示例为 /api/usage?range=custom&from=2026-11-01&to=2026-11-07 。
2. 操作台只读接口：导出器从已有 Agent Console 内部网关定时生成快照，Nginx 把 /api/console/ 转给本机 3219 端口的代理。代理向监控站校验会话，再返回允许读取的快照，例如 /api/console/overview 和 /api/console/web-projects 。缺少会话返回 401，快照过期或不可用返回 503。普通监控网页可以独立于该模块运行。

## 运行配置与排查

公司服务器部署记录采用 Nginx 转发至本机 3218，systemd 单元为 agent-monitor-web.service。网站使用 Next.js standalone 构建。环境变量 MONITOR_STORAGE=filesystem、MONITOR_DATA_DIR=/var/lib/agent-monitor/data、MONITOR_ORIGIN=https://monitor.linlee.com.cn 。浏览器登录和退出会检查 Origin，更换入口时应一并检查此配置。

文件存储中的 auth/ 管理管理员与会话，monitor/v1/state.json 保存心跳和采样历史，usage/v1/<agent>/<YYYY-MM>.json 保存逐月用量。登录后若看到「等待接入」，先核对数据目录和采集器最近一次成功上报；若状态正常但费用缺失，单独检查对应月份的归档与采集器同步结果。

采集器通过 AGENT_ROOT 定位业务目录。若只想检查本机采集结果，可运行 node collector/collector.mjs --snapshot；在具备账本和服务的机器上才会有真实指标。正式发布流程另需采集器专用配置和签名私钥。现有采集器源码固定校验旧心跳域名 monitor.auspex-ai.cn，迁移记录曾将此域名在采集服务器本机解析到回环地址。它和管理员访问的公司域名承担不同作用；调整域名前应核对服务器实际解析和 TLS 配置。

console-readonly/deployment/install-public-readonly.py 是历史发布安装器，依赖指定的 Linux 服务、既有网关和 Nginx 配置。发布记录中的安装布局是将 manifest.json、安装器、proxy.mjs、export_snapshot.py 放在同一暂存目录；平时查代码按包内模块目录阅读即可。本机演示只需运行上面的 demo.mjs。

## 验证与版本依据

```sh
cd web-app
npm test
npm run build
npm run check
cd ..
node --test collector/platform.test.mjs
node --test console-readonly/tests/public-readonly.test.mjs
python3 -B console-readonly/tests/test_public_snapshot.py
```

本次在 Node.js 26.2.0 下完成锁文件安装、生产构建和 TypeScript 检查。54 项网站及采集逻辑测试（含 7 项体验逻辑测试）、2 项采集器平台测试、7 项只读代理测试和 4 项快照测试通过。另用演示账号验证了实际登录、三个页面、匿名状态读取返回 401、四个 Agent 的状态和近 7 天用量。

网站源码逐文件比对了本机维护目录与 11 月 9 日公司服务器迁移发布包；这里用本说明替代了早期上线日志。采集器采用 11 月 17 日保存的服务器基线，只读扩展的三个发布脚本已按对应发布清单校验哈希。此次未登录生产服务器做逐文件比对，生产运行时配置可能有后续变化。包内仅提供源码、测试、发布清单和模拟演示，不含生产账号、会话、私钥、真实日志或业务账本。
