import test from "node:test";
import assert from "node:assert/strict";
import {
  extractDocumentReferences,
  extractDocumentReferencesFromText,
  extractImageKey,
  isBindProjectTableCommand,
  isManualScanCommand,
  isPlanProjectCommand,
  isBriefingCommand,
  isRetiredProposalCommand,
  isReminderCapabilityQuestion,
  parseBriefingCommand,
  parseBindProjectTableCommand,
  toChatMessage
} from "../src/feishu/messageAdapter.ts";

test("recognizes plan project command inside Feishu document card text", () => {
  const event = feishuEvent({
    title: "【品牌部】9月A级-中秋上新营销方案",
    extra: {
      text: "阅读方案，给我项目进度表",
      url: "https://mwfj9dzk2cm.feishu.cn/wiki/Example33239499ea87b082fba7"
    }
  });

  const message = toChatMessage(event);

  assert.match(message.text, /阅读方案/);
  assert.equal(isPlanProjectCommand(message.text), true);
  assert.equal(extractDocumentReferences(event)[0]?.token, "Example33239499ea87b082fba7");
});

test("extracts Feishu image resources for the optional vision adapter", () => {
  const event = feishuEvent({ image_key: "img_123" });
  event.message.message_type = "image";

  const message = toChatMessage(event);

  assert.equal(message.imageKey, "img_123");
  assert.equal(extractImageKey(event), "img_123");
});

test("extracts real human mentions for response tracking and excludes the bot", () => {
  const event = feishuEvent({ text: "@_user_1 请确认排期" });
  event.message.mentions = [
    { id: { open_id: "ou_zhang" }, name: "张三" },
    { id: { open_id: "ou_bot" }, name: "项目进度管理" }
  ];

  assert.deepEqual(toChatMessage(event).candidateUsers, [{ id: "ou_zhang", name: "张三" }]);
});

test("removes structured bot placeholder from a text command while preserving human keys and targets", () => {
  const event = feishuEvent({ text: "@_user_1 /群协作 开启" });
  event.message.mentions = [{ key: "@_user_1", id: { open_id: "test_bot" }, name: "项目进程管理" }];
  assert.equal(toChatMessage(event).text, "/群协作 开启");
  event.message.content = JSON.stringify({ text: "@_user_1 请 @_user_10 确认" });
  event.message.mentions.push({ key: "@_user_10", id: { open_id: "test_human" }, name: "设计师" });
  assert.equal(toChatMessage(event).text, "请 @_user_10 确认");
  assert.deepEqual(toChatMessage(event).candidateUsers, [{ id: "test_human", name: "设计师" }]);
});

test("unverified mention placeholders are not silently stripped from messages", () => {
  const event = feishuEvent({ text: "@_user_1 /群协作 开启" });
  assert.equal(toChatMessage(event).text, "@_user_1 /群协作 开启");
});

test("keeps only visible text from Feishu rich-text posts", () => {
  const event = feishuEvent({
    zh_cn: {
      title: "",
      content: [[
        { tag: "img", image_key: "img_v3_bad", width: 1410, height: 181 },
        { tag: "at", user_id: "ou_target", user_name: "胡晓宏" },
        { tag: "text", text: "老师，第二批线上物料（美团外卖）设计需求已下单，辛苦安排" },
        { tag: "emotion", emoji_type: "YouAreTheBest" }
      ]]
    }
  });
  event.message.message_type = "post";
  event.message.mentions = [{ id: { open_id: "ou_target" }, name: "胡晓宏" }];

  const message = toChatMessage(event);

  assert.equal(message.text, "老师，第二批线上物料（美团外卖）设计需求已下单，辛苦安排");
  assert.deepEqual(message.candidateUsers, [{ id: "ou_target", name: "胡晓宏" }]);
  assert.doesNotMatch(message.text, /img_v3|emotion|YouAreTheBest|1410|181/);
});

test("parses an existing-project Bitable rebind command", () => {
  const text = "绑定项目表 https://example.feishu.cn/base/Example00922abbd91";
  assert.equal(isBindProjectTableCommand(text), true);
  assert.equal(parseBindProjectTableCommand(text)?.source, "https://example.feishu.cn/base/Example00922abbd91");
});

test("distinguishes reminder capability questions from reminder commands", () => {
  assert.equal(isReminderCapabilityQuestion("现在可以催人吗？"), true);
  assert.equal(isManualScanCommand("现在可以催人吗？"), false);
  assert.equal(isReminderCapabilityQuestion("我的意思你去催人"), false);
  assert.equal(isManualScanCommand("我的意思你去催人"), true);
  assert.equal(isManualScanCommand("帮我催一下负责人"), true);
});

test("recognizes retired proposal commands for a deterministic removal notice", () => {
  assert.equal(isRetiredProposalCommand("/提案 文档"), true);
  assert.equal(isRetiredProposalCommand("/proposal help"), true);
  assert.equal(isRetiredProposalCommand("讨论提案修改"), false);
});

test("parses the briefing slash command without requiring a bot mention", () => {
  assert.equal(isBriefingCommand("/宣讲会 https://example.feishu.cn/wiki/AbCdEf123"), true);
  assert.equal(parseBriefingCommand("/宣讲会 帮助")?.help, true);
  assert.equal(parseBriefingCommand("/briefing 重点整理门店陈列")?.instruction, "重点整理门店陈列");
  assert.equal(isBriefingCommand("桃子项目方案 /宣讲会"), true);
  assert.equal(parseBriefingCommand("帮我写宣讲会"), undefined);
});

test("extracts a proposal document reference from reply text", () => {
  const refs = extractDocumentReferencesFromText(
    "方案：https://example.feishu.cn/wiki/Example00922abbd91?from=copy",
    "桃子方案"
  );
  assert.equal(refs[0]?.token, "Example00922abbd91");
  assert.equal(refs[0]?.title, "桃子方案");
});

function feishuEvent(content: Record<string, unknown>) {
  return {
    sender: {
      sender_id: {
        open_id: "ou_user"
      }
    },
    message: {
      message_id: "om_1",
      chat_id: "oc_chat",
      create_time: String(Date.parse("2026-07-24T12:00:00.000Z")),
      content: JSON.stringify(content),
      message_type: "text"
    }
  };
}
