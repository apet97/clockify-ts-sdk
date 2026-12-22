import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

import { callerOf, confirmedCallers } from "./money-probe.mjs";

const id = digit => digit.repeat(24);
const users = { owner: id("1"), admin: id("2"), team_manager: id("3"), second_member: id("5"), member: id("6") };
const roster = Object.values(users).map((userId, index) => ({ id: userId, roles: [["WORKSPACE_OWN"], ["WORKSPACE_ADMIN"], ["TEAM_MANAGER"], [], []][index].map(role => ({ role })) }));

test("the probe stops when the workspace gives a caller another role than the probe says", () => {
    assert.equal(confirmedCallers(users, roster), users);
    const holding = (userId, roles) => roster.map(user => user.id === userId ? { ...user, roles: roles.map(role => ({ role })) } : user);
    assert.throws(() => confirmedCallers(users, holding(users.second_member, ["PROJECT_MANAGER"])), /second_member the role member/);
    assert.throws(() => confirmedCallers(users, holding(users.team_manager, [])), /team_manager the role team_manager/);
    assert.throws(() => confirmedCallers(users, roster.slice(1)), /owner the role owner/);
});

test("a row names the role that the workspace gave, and the user when two callers share it", () => {
    assert.deepEqual(callerOf("member", users), { role: "member" });
    assert.deepEqual(callerOf("second_member", users), { role: "member", user: users.second_member });
    const folder = new URL("../../spec/evidence/recordings/", import.meta.url);
    for (const file of readdirSync(folder).filter(name => name.startsWith("money-"))) {
        const { context, rows } = JSON.parse(readFileSync(new URL(file, folder), "utf8"));
        const known = Object.keys(context.users).map(name => JSON.stringify(callerOf(name, context.users)));
        for (const { role, user } of rows) assert.ok(known.includes(JSON.stringify({ role, user })), file);
    }
});
