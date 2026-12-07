import test from "node:test";
import assert from "node:assert/strict";
import { canManageProjectInGroup } from "../src/feishu/privateReminder.ts";
import type { ProjectRecord } from "../src/core/types.ts";

const project = { ownerId: "ou_owner" } as ProjectRecord;
const operators = new Set(["ou_admin"]);

test("ordinary group member cannot claim or rebind a project from the group", () => {
  assert.equal(canManageProjectInGroup(project, "ou_member", operators, { ownerId: "ou_group_owner", managerIds: ["ou_mgr"] }), false);
  assert.equal(canManageProjectInGroup(undefined, "ou_member", operators, { ownerId: "ou_group_owner" }), false);
});

test("project owner, group owner/manager and bot operators keep access", () => {
  assert.equal(canManageProjectInGroup(project, "ou_owner", operators), true);
  assert.equal(canManageProjectInGroup(project, "ou_group_owner", operators, { ownerId: "ou_group_owner" }), true);
  assert.equal(canManageProjectInGroup(project, "ou_mgr", operators, { managerIds: ["ou_mgr"] }), true);
  assert.equal(canManageProjectInGroup(project, "ou_admin", operators), true);
});

test("placeholder owner never matches and lookup failure denies", () => {
  assert.equal(canManageProjectInGroup({ ownerId: "unknown_owner" } as ProjectRecord, "unknown_owner", new Set()), false);
  assert.equal(canManageProjectInGroup(project, "", operators, { ownerId: "" }), false);
});
