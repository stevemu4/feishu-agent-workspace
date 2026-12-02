import test from "node:test";
import assert from "node:assert/strict";
import {
  formatHelp,
  formatProjectManagementConsole,
  formatWelcomeMessage,
  isProjectManagementCommand,
  parseHelpCommand
} from "../src/feishu/helpCenter.ts";
import type { ProjectRecord } from "../src/core/types.ts";

const project: ProjectRecord = {
  id: "project_1",
  name: "桃子项目",
  chatId: "chat_1",
  groupName: "桃子项目群",
  ownerId: "u_pm",
  createdAt: "2026-08-26T00:00:00.000Z",
  active: true,
  external: { bitableUrl: "https://example.feishu.cn/base/peach" },
  milestones: []
};

const runtime = {
  project,
  manageableProjects: [project],
  directChat: false,
  reminderScanIntervalMinutes: 30,
  mentionResponseReminderEnabled: true,
  mentionResponseTimeoutHours: 4,
  dailySummaryTime: "18:30",
  dailySummaryTimeZone: "Asia/Shanghai",
  
  briefingWebUrl: "https://example.com/briefing",
  helpDocumentUrl: "https://example.feishu.cn/wiki/help"
};

test("parses slash and natural-language help without hijacking ordinary messages", () => {
  assert.deepEqual(parseHelpCommand("/帮助"), { topic: "overview" });
  assert.deepEqual(parseHelpCommand("/帮助 催办"), { topic: "reminder" });
  assert.deepEqual(parseHelpCommand("text /帮助"), { topic: "overview" });
  assert.deepEqual(parseHelpCommand("text /帮助 日报"), { topic: "daily" });
  assert.deepEqual(parseHelpCommand("/help 日报"), { topic: "daily" });
  assert.deepEqual(parseHelpCommand("这个机器人能干嘛？"), { topic: "overview" });
  assert.deepEqual(parseHelpCommand("催办逻辑是什么？"), { topic: "reminder" });
  assert.equal(parseHelpCommand("桃子项目表"), undefined);
});

test("recognizes the private project-management entry precisely", () => {
  assert.equal(isProjectManagementCommand("/项目管理"), true);
  assert.equal(isProjectManagementCommand("text /项目管理"), true);
  assert.equal(isProjectManagementCommand("打开项目管理"), true);
  assert.equal(isProjectManagementCommand("项目管理时间应该改一下"), false);
});

test("confirmation help exposes draft, authorization and explicit version requirements", () => {
  assert.deepEqual(parseHelpCommand("/帮助 待确认"),{topic:"confirmation"});
  const help=formatHelp({topic:"confirmation"},runtime);
  assert.match(help,/仍须确认/);assert.match(help,/只有项目负责人或机器人管理员/);
  assert.match(help,/理论日期/);assert.match(help,/v2/);assert.match(help,/不依赖该回调/);
  assert.match(formatProjectManagementConsole([project]),/待确认/);
});

test("formats help from runtime capability and schedule data", () => {
  const overview = formatHelp({ topic: "overview" }, runtime);
  const reminder = formatHelp({ topic: "reminder" }, runtime);

  assert.match(overview, /桃子项目/);
  assert.doesNotMatch(overview, /提案|提报/);
  assert.match(formatHelp({topic:"briefing"},runtime), /https:\/\/example.com\/briefing/);
  assert.match(overview, /项目宣讲会：已迁至独立网页/);
  assert.match(overview, /查看完整使用手册/);
  assert.match(reminder, /每 30 分钟/);
  assert.match(reminder, /日期为空时不催办/);
  assert.match(reminder, /理论日期前 2 天/);
  assert.match(reminder, /最后更新时间只用于追溯/);
  assert.match(reminder, /超过 4 小时/);
  assert.match(reminder, /只提醒一次/);
  assert.match(reminder, /本人对被 @ 的原消息点表情反应/);
  assert.match(reminder, /别人点表情/);
});

test("formats a private console and group welcome with binding state", () => {
  assert.match(formatProjectManagementConsole([project]), /桃子项目群/);
  assert.match(formatProjectManagementConsole([project]), /去 某某群 催人/);
  assert.match(formatWelcomeMessage(project, runtime), /群消息监听、日报和催办已经生效/);
  assert.match(formatWelcomeMessage(undefined, runtime), /当前群尚未绑定项目/);
});
