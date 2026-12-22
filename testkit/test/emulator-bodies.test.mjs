import assert from "node:assert/strict";
import { test } from "node:test";

import { operations } from "@apet97/clockify115-sdk/operations";

import { createClockifyEmulator } from "../emulator.mjs";

const missing = { status: 400, code: 3002, message: "Required request body is missing." };
/** The operations whose answer to a missing body is recorded, each with its row. */
const recorded = {
    "balanceAssignment.deleteBalanceAssignment": "live-balances.json#/rows/157",
    "timeOff.list": "live-time-off-details.json#/rows/89",
    "users.removeRole": "addon-scopes-partial.json#/answers/155",
};
const bodies = { "no body": undefined, "an empty text": "", "null": "null", "a list": "[]", "a number": "5" };

test("a missing body or one of another type gets the recorded refusal or a 501 that says so, in every operation that takes a body", async () => {
    const local = createClockifyEmulator({ rateLimit: false });
    const written = [...operations().values()].filter(({ input, media }) => input.required?.includes("body") && media === "application/json");
    assert.ok(written.length > 80);
    for (const { name, method, server, path, input } of written) {
        const url = server + path.replace("{workspaceId}", local.workspaceId).replace(/\{\w+\}/g, "0000000000000000000000ff");
        for (const [kind, body] of Object.entries(bodies)) {
            const answer = await local.fetch(url, { method, body, headers: { "Content-Type": "application/json" } });
            const context = `${name} with ${kind}`, { code, message, parameter } = await answer.json().catch(() => ({}));
            if (!path.includes("{workspaceId}")) {
                assert.match(message, /The twin answers only the operations that name its workspace/, context);
            } else if (kind === "a list" && input.properties.body.type === "array") {
                assert.doesNotMatch(message ?? "", /raised an error/, context);
            } else if (!body && Object.hasOwn(recorded, name)) {
                assert.deepEqual({ status: answer.status, code, message }, missing, context);
                assert.equal(local.requests.at(-1).source, "spec/evidence/recordings/" + recorded[name], context);
            } else {
                assert.deepEqual({ status: answer.status, code, parameter }, { status: 501, code: "emulator_unknown", parameter: "body" }, context);
                assert.match(message, body ? /No recording shows .+ with (null|a list|a number) as its body\./ : /No recording shows .+ without a body\./, context);
            }
        }
    }
});

test("an error inside the twin is a 501 with the operation and the error, and never a rejected fetch", async () => {
    const local = createClockifyEmulator({ rateLimit: false });
    const member = local.asRole("member");
    local.state.tags = 5;
    for (const [caller, role] of [[local, "owner"], [member, "member"]]) {
        const answer = await caller.fetch(`/workspaces/${local.workspaceId}/tags`), { code, operation, reason } = await answer.json();
        assert.deepEqual({ status: answer.status, code, operation }, { status: 501, code: "emulator_unknown", operation: "tags.list" });
        assert.match(reason, /^The twin raised an error while it answered GET \/workspaces\/\w+\/tags: TypeError: [^\n]+\. An invalid seed record/);
        assert.equal(local.requests.at(-1).role, role);
    }
    await assert.rejects(local.fetch(`/workspaces/${local.workspaceId}/tags`, { signal: AbortSignal.abort() }), { name: "AbortError" });
});
