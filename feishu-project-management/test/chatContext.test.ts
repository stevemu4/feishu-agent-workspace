import test from "node:test";
import assert from "node:assert/strict";
import { selectChatMembersByName } from "../src/feishu/chatContext.ts";

test("selects a group member by exact display name before fuzzy matching", () => {
  const users = [
    { id: "u1", name: "郭乐" },
    { id: "u2", name: "郭乐乐" }
  ];
  assert.deepEqual(selectChatMembersByName(users, "郭乐"), [{ id: "u1", name: "郭乐" }]);
  assert.deepEqual(selectChatMembersByName(users, "乐乐"), [{ id: "u2", name: "郭乐乐" }]);
});
