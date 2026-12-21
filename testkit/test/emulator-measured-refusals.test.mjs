import assert from "node:assert/strict";
import test from "node:test";

import { createClockifyEmulator } from "../index.mjs";
import { EMPTY_BODY_REFUSALS } from "../emulator-write-refusals.mjs";

// The role keys' measured answers (spec/evidence/recordings/write-errors-*.json, reads-*.json, effects-*.json and
// spec/evidence/samples/write-refusals-repeat-*.json), as the twin gives them.
const send = (actor, workspaceId, method, path, body) => actor.fetch("/workspaces/" + workspaceId + path, {
    method, ...(body !== undefined && { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } }) });
const answer = async response => ({ status: response.status, ...(await response.json()) });

test("a role refusal reads Access Denied with body code 501, as Clockify answers it", async () => {
    const e = createClockifyEmulator({ plan: "ENTERPRISE", decisions: "model", rateLimit: false });
    try {
        for (const role of ["team_manager", "member"]) {
            const reply = await send(e.asRole(role), e.workspaceId, "POST", "/holidays", { name: "Measured holiday" });
            assert.deepEqual(await answer(reply), { status: 403, code: 501, message: "Access Denied" }, role);
        }
    } finally {
        await e.close();
    }
});

test("an empty body is refused for every role that got the owner's answer", async () => {
    const e = createClockifyEmulator({ plan: "ENTERPRISE", decisions: "model", rateLimit: false });
    try {
        const { status, code, message, roles } = EMPTY_BODY_REFUSALS["approvals.submit"];
        assert.deepEqual(roles, ["owner", "admin", "team_manager", "project_manager", "member"]);
        for (const role of roles.slice(1)) {
            assert.deepEqual(await answer(await send(e.asRole(role), e.workspaceId, "POST", "/approval-requests", {})),
                { status, code, message }, role);
        }
    } finally {
        await e.close();
    }
});

test("a role whose empty-body sends were refused for the role gets no body refusal", async () => {
    const { roles } = EMPTY_BODY_REFUSALS["userGroups.addMembers"];
    assert.deepEqual(roles, ["owner", "admin"]);
    const e = createClockifyEmulator({ plan: "ENTERPRISE", decisions: "model", rateLimit: false });
    try {
        const group = await (await send(e, e.workspaceId, "POST", "/user-groups", { name: "Measured group" })).json();
        const reply = await answer(await send(e.asRole("member"), e.workspaceId, "POST", "/user-groups/" + group.id + "/users", {}));
        assert.notDeepEqual(reply, { status: 400, code: EMPTY_BODY_REFUSALS["userGroups.addMembers"].code,
            message: EMPTY_BODY_REFUSALS["userGroups.addMembers"].message });
    } finally {
        await e.close();
    }
});
