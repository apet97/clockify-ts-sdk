import assert from "node:assert/strict";
import test from "node:test";
import { callers, checkCallers, labelOf } from "./directory-callers.mjs";

const held = { owner: ["WORKSPACE_OWN"], admin: ["WORKSPACE_ADMIN"], team_manager: ["TEAM_MANAGER"], second_member: [], member: [] };
const ids = Object.fromEntries(Object.keys(callers).map((caller, at) => [caller, String(at + 1).padStart(24, "0")]));
const users = Object.entries(held).map(([caller, roles]) => ({ id: ids[caller], roles: roles.map(role => ({ role })) }));

test("a row holds the role of the caller in the workspace, not the name of its key", () => {
    assert.equal(callers.second_member.key, "project_manager");
    assert.deepEqual(labelOf("second_member"), { role: "member", caller: "second_member" });
    assert.deepEqual(labelOf("team_manager"), { role: "team_manager" });
});

test("the run stops when the workspace shows another role for a caller, or none", () => {
    checkCallers(users, ids);
    const manager = users.map(user => user.id === ids.second_member ? { ...user, roles: [{ role: "PROJECT_MANAGER" }] } : user);
    assert.throws(() => checkCallers(manager, ids), /role member for the caller second_member/);
    assert.throws(() => checkCallers(users, { ...ids, team_manager: undefined }), /caller team_manager/);
    assert.throws(() => checkCallers({ message: "Access Denied" }, ids), /caller owner/);
});
