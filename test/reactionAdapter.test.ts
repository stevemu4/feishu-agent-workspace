import test from "node:test";
import assert from "node:assert/strict";
import { toHumanMessageReaction } from "../src/feishu/reactionAdapter.ts";

test("parses a Feishu human reaction with top-level message and user ids", () => {
  assert.deepEqual(toHumanMessageReaction({
    message_id: "om_source",
    user_id: { open_id: "ou_target" },
    operator_type: "user",
    reaction_type: { emoji_type: "OK" },
    action_time: "1788224400000"
  }), {
    messageId: "om_source",
    userId: "ou_target",
    reactedAt: new Date(1788224400000).toISOString()
  });
});

test("ignores app reactions and malformed reaction events", () => {
  assert.equal(toHumanMessageReaction({ message_id: "om_source", operator_type: "app", user_id: { open_id: "ou_target" } }), undefined);
  assert.equal(toHumanMessageReaction({ message_id: "om_source", operator_type: "user" }), undefined);
  assert.equal(toHumanMessageReaction({ user_id: { open_id: "ou_target" } }), undefined);
});
