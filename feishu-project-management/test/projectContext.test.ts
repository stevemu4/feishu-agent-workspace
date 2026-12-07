import test from "node:test";
import assert from "node:assert/strict";
import type { ProjectRecord } from "../src/core/types.ts";
import { buildModelProjectContext, formatProjectContext, isProjectContextQuestion } from "../src/feishu/projectContext.ts";

const project: ProjectRecord = {
  id: "project_1",
  name: "桃子项目",
  chatId: "chat_1",
  ownerId: "u_pm",
  createdAt: "2026-08-12T00:00:00.000Z",
  active: true,
  external: { bitableUrl: "https://example.feishu.cn/base/base_1" },
  milestones: [
    {
      id: "m1",
      name: "方案提报",
      ownerId: "unknown_owner",
      plannedFinishAt: "2099-12-31",
      dependencyIds: [],
      status: "未开始",
      reminderCount: 0
    }
  ]
};

test("recognizes questions about the source of project nodes", () => {
  assert.equal(isProjectContextQuestion("你说的61个节点是哪个表？"), true);
  assert.equal(isProjectContextQuestion("当前群绑定了什么项目表"), true);
  assert.equal(isProjectContextQuestion("今天天气怎么样"), false);
});

test("answers project-source questions from real stored context", () => {
  const answer = formatProjectContext(project, {
    title: "项目模板",
    tableName: "项目时间线"
  });
  assert.match(answer, /桃子项目/);
  assert.match(answer, /项目时间线/);
  assert.match(answer, /1 个节点/);
  assert.match(answer, /项目表：https:\/\/example\.feishu\.cn/);
});

test("provides grounded runtime context to general chat", () => {
  const context = buildModelProjectContext(project, { tableName: "项目时间线" });
  assert.match(context, /节点数：1/);
  assert.match(context, /缺负责人：1/);
  assert.match(context, /不要声称无法访问飞书/);
});
