import test from "node:test";
import assert from "node:assert/strict";
import type { ProjectRecord } from "../src/core/types.ts";
import {
  canOperateProject,
  isListProjectGroupsCommand,
  parsePrivateProjectTableBindCommand,
  parsePrivateReminderCommand,
  resolveTargetGroup,
  resolveTargetProject
} from "../src/feishu/privateReminder.ts";

const projects: ProjectRecord[] = [
  project("p1", "桃子上新", "AI测试群", "u_owner"),
  project("p2", "中秋上新营销方案", "中秋项目群", "u_other")
];

test("parses a private cross-group reminder command", () => {
  assert.deepEqual(parsePrivateReminderCommand("去 AI测试群 催人"), { target: "AI测试" });
  assert.deepEqual(parsePrivateReminderCommand("催一下 中秋项目群"), { target: "中秋" });
  assert.deepEqual(parsePrivateReminderCommand("去AI测试群催郭乐叫设计"), {
    target: "AI测试",
    personName: "郭乐",
    task: "设计"
  });
  assert.deepEqual(parsePrivateReminderCommand("去 AI测试群 催郭乐，让他跟进设计稿"), {
    target: "AI测试",
    personName: "郭乐",
    task: "跟进设计稿"
  });
  assert.deepEqual(parsePrivateReminderCommand("去AI测试群催郭乐做设计"), {
    target: "AI测试",
    personName: "郭乐",
    task: "设计"
  });
  assert.equal(parsePrivateReminderCommand("去催人"), undefined);
});

test("resolves a target by group name or project name", () => {
  const byGroup = resolveTargetProject(projects, "AI测试");
  assert.equal(byGroup.kind, "matched");
  if (byGroup.kind === "matched") assert.equal(byGroup.project.id, "p1");

  const byProject = resolveTargetProject(projects, "中秋上新营销方案");
  assert.equal(byProject.kind, "matched");
  if (byProject.kind === "matched") assert.equal(byProject.project.id, "p2");
});

test("resolves a new joined group that does not have a project mapping yet", () => {
  const resolution = resolveTargetGroup([
    { chatId: "chat_matcha", name: "10月抹茶（魔兽）项目上线沟通群", ownerId: "u_owner" },
    { chatId: "chat_other", name: "其他项目群", ownerId: "u_other" }
  ], "10月抹茶（魔兽）项目上线沟通群");
  assert.equal(resolution.kind, "matched");
  if (resolution.kind === "matched") assert.equal(resolution.group.chatId, "chat_matcha");
});

test("limits private reminder control to project owners or configured operators", () => {
  assert.equal(canOperateProject(projects[0], "u_owner", new Set()), true);
  assert.equal(canOperateProject(projects[0], "u_admin", new Set(["u_admin"])), true);
  assert.equal(canOperateProject(projects[0], "u_stranger", new Set()), false);
});

test("recognizes project-group listing requests", () => {
  assert.equal(isListProjectGroupsCommand("列出项目群"), true);
  assert.equal(isListProjectGroupsCommand("我能管理哪些项目群"), true);
});

test("parses a private project-table binding command with a target group", () => {
  const source = "https://example.feishu.cn/base/base_token?table=table_token";
  assert.deepEqual(parsePrivateProjectTableBindCommand(`绑定 AI测试群 项目表 ${source}`), {
    target: "AI测试群",
    source
  });
  assert.deepEqual(parsePrivateProjectTableBindCommand(`/绑定项目表 中秋项目群 ${source}`), {
    target: "中秋项目群",
    source
  });
  assert.deepEqual(parsePrivateProjectTableBindCommand(`把项目表 ${source} 绑定到 AI测试群`), {
    target: "AI测试群",
    source
  });
  assert.deepEqual(
    parsePrivateProjectTableBindCommand(
      "绑定 10月抹茶（魔兽）项目上线沟通群 项目表 抹茶（魔兽）项目-全流程的文档总览",
      source
    ),
    {
      target: "10月抹茶（魔兽）项目上线沟通群",
      source
    }
  );
  assert.equal(parsePrivateProjectTableBindCommand(`绑定项目表 ${source}`), undefined);
});

function project(id: string, name: string, groupName: string, ownerId: string): ProjectRecord {
  return {
    id,
    name,
    groupName,
    chatId: `chat_${id}`,
    ownerId,
    createdAt: "2026-08-13T00:00:00.000Z",
    active: true,
    milestones: []
  };
}
