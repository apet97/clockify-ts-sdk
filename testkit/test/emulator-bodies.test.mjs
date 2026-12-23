import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { operations } from "@apet97/clockify115-sdk/operations";

import { emulateAddon } from "../addon.mjs";
import { createClockifyEmulator } from "../emulator.mjs";
import { only } from "../emulator-values.mjs";

const missing = { status: 400, code: 3002, message: "Required request body is missing." };
/** The operations whose answer to a missing body is recorded, each with the row that the twin names to an owner. */
const recorded = {
    "balanceAssignment.deleteBalanceAssignment": "live-balances.json#/rows/157",
    "timeOff.list": "live-time-off-details.json#/rows/89",
    "users.removeRole": "addon-scopes-partial.json#/answers/155",
};
const absent = "0000000000000000000000ff";
const bodies = { "no body": undefined, "an empty text": "", "null": "null", "a list": "[]", "a number": "5" };

test("a missing body or one of another type gets the recorded refusal or a 501 that says so, in every operation that takes a body", async () => {
    const local = createClockifyEmulator({ rateLimit: false });
    const written = [...operations().values()].filter(({ input, media }) => input.required?.includes("body") && media === "application/json");
    assert.ok(written.length > 80);
    for (const { name, method, server, path, input } of written) {
        const url = server + path.replace("{workspaceId}", local.workspaceId).replace(/\{\w+\}/g, absent);
        for (const [kind, body] of Object.entries(bodies)) {
            const answer = await local.fetch(url, { method, body, headers: { "Content-Type": "application/json" } });
            const context = `${name} with ${kind}`, { code, message, parameter } = await answer.json().catch(() => ({}));
            if (!path.includes("{workspaceId}")) {
                assert.match(message, /The twin answers only the operations that name its workspace|No recording creates a workspace/, context);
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

test("the refusal of a missing body says that it is inferred for each caller that no recording shows", async () => {
    const removal = `/users/${absent}/roles`, shown = [
        ["DELETE", `/time-off/balance/assignment/${absent}/user/${absent}/policy/${absent}`, ["owner"]],
        ["POST", "/time-off/requests", ["owner", "admin", "team_manager", "member"]],
        ["DELETE", removal, []],
    ];
    const evidence = async (local, method, path, headers) => {
        const answer = await local.fetch("/workspaces/" + local.workspaceId + path, { method, headers });
        return [answer.status, answer.headers.get("X-Clockify-Emulator-Evidence")];
    };
    for (const role of ["owner", "admin", "team_manager", "project_manager", "member"]) {
        const local = createClockifyEmulator({ role });
        for (const [method, path, roles] of shown) {
            assert.deepEqual(await evidence(local, method, path), [400, roles.includes(role) ? null : "inferred"], `${role} ${method} ${path}`);
        }
    }
    // The recorded deletion of a role had an installation token.
    const addon = emulateAddon({ manifest: { key: "no-body", scopes: ["USER_WRITE"] } });
    assert.deepEqual(await evidence(addon, "DELETE", removal, { "X-Addon-Token": addon.authToken }), [400, null]);
    assert.deepEqual(await evidence(addon, "DELETE", removal), [400, "inferred"]);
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

test("an error that quotes a value of the request names it in the answer and not in the probe queue", async (t) => {
    const folder = mkdtempSync(join(tmpdir(), "twin-queue-")), queue = join(folder, "queue.jsonl"), before = process.env.CLOCKIFY_TWIN_PROBE_QUEUE;
    t.after(() => {
        if (before === undefined) delete process.env.CLOCKIFY_TWIN_PROBE_QUEUE;
        else process.env.CLOCKIFY_TWIN_PROBE_QUEUE = before;
        rmSync(folder, { recursive: true });
    });
    process.env.CLOCKIFY_TWIN_PROBE_QUEUE = queue;
    const local = createClockifyEmulator();
    Object.defineProperty(local.state, "tags", { get() { throw new RangeError("No tag Secret."); } });
    const answer = await local.fetch(`/workspaces/${local.workspaceId}/tags`, { method: "POST", body: JSON.stringify({ name: "Secret" }) });
    assert.match((await answer.json()).reason, /: RangeError: No tag Secret\. An invalid seed record/);
    const line = readFileSync(queue, "utf8");
    assert.match(line, /"operation":"tags\.create".+The twin raised an error while it answered/);
    assert.doesNotMatch(line, /Secret/);
});

test("with model decisions, new templates without a body keep the refusal that the behaviour model predicts", async () => {
    for (const role of ["owner", "admin", "team_manager", "project_manager", "member"]) {
        const local = createClockifyEmulator({ role, decisions: "model" });
        const answer = await local.fetch(`/workspaces/${local.workspaceId}/templates`, { method: "POST" });
        assert.deepEqual([answer.status, answer.headers.get("X-Clockify-Emulator")], [400, "synthetic"], role);
    }
});

test("only an object without other keys passes the check that all modules of the twin share", () => {
    assert.equal(only({}, ["name"]), true);
    assert.equal(only({ name: undefined }, ["name"]), true);
    assert.equal(only({ name: "A", color: "B" }, ["name"]), false);
    for (const value of [undefined, null, [], ["name"], "", "name", 0, 5, true]) assert.equal(only(value, ["name", "0"]), false, JSON.stringify(value));
});
