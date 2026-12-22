import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { createClockifyEmulator } from "../emulator.mjs";

/** A twin whose refusals go to a queue file of its own. */
async function queued(t) {
    const name = "CLOCKIFY_TWIN_PROBE_QUEUE";
    const folder = mkdtempSync(join(tmpdir(), "probe-queue-"));
    const file = join(folder, "queue.jsonl"), before = process.env[name];
    process.env[name] = file;
    const twin = createClockifyEmulator();
    t.after(async () => {
        if (before === undefined) delete process.env[name];
        else process.env[name] = before;
        await twin.close();
        rmSync(folder, { recursive: true });
    });
    const ask = async (tail, init) => (await twin.fetch("/workspaces/" + twin.workspaceId + tail, init)).status;
    const text = () => existsSync(file) ? readFileSync(file, "utf8") : "";
    return { twin, ask, text, lines: () => text().split("\n").filter(Boolean).map((line) => JSON.parse(line)) };
}

test("a refusal writes one line with the form of the question and no value of it", async (t) => {
    const { twin, ask, text, lines } = await queued(t);
    const secret = "Private Client Ltd", other = "abcdefabcdefabcdefabcdef";
    const send = () => ask("/user/" + twin.userId + "/time-entries?colour=mauve", { method: "POST", body: JSON.stringify(
        { start: "2026-12-01T08:00:00Z", billable: false, projectId: twin.fixtures.projects.public.id, note: secret, parts: [1, 2, { of: secret, [other]: null }] }) });
    assert.equal(await send(), 501);
    assert.deepEqual(lines().map(({ reason, parameter, ...line }) => line), [{ operation: "timeEntries.createForUser", method: "POST",
        path: "/workspaces/{workspaceId}/user/{userId}/time-entries", query: ["colour"], role: "owner",
        body: { billable: "boolean", note: "string", parts: ["number", { "<key>": "null", of: "string" }], projectId: "string", start: "string" } }]);
    assert.equal(lines()[0].parameter, "body.note");
    assert.ok(lines()[0].reason.length > 10);
    for (const value of [secret, other, "mauve", "2026-12-01", twin.workspaceId, twin.userId, twin.fixtures.projects.public.id]) assert.ok(!text().includes(value), value);
    assert.equal(await send(), 501);
    assert.equal(lines().length, 1);
});

test("a reason that quotes the request loses the quoted value, so two values ask one question", async (t) => {
    const { ask, lines } = await queued(t);
    for (const zone of ["Nowhere", "Elsewhere"]) assert.equal(await ask("/projects?access=" + zone), 501);
    assert.deepEqual(lines().map(({ parameter, reason }) => [parameter, reason]),
        [["query.access", "No recording shows this list with access=<value>."]]);
    assert.equal(await ask("/no/such/" + "abcdefabcdefabcdefabcdef"), 501);
    assert.equal(lines()[1].reason, "No operation of the Clockify API matches GET <value>.");
    assert.equal(lines()[1].path, null);
});

test("an answered request and a twin without the variable write nothing", async (t) => {
    const { ask, text } = await queued(t);
    assert.equal(await ask("/tags"), 200);
    delete process.env.CLOCKIFY_TWIN_PROBE_QUEUE;
    assert.equal(await ask("/projects?access=Nowhere"), 501);
    assert.equal(text(), "");
});
