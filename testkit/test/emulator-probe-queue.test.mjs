import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setImmediate } from "node:timers/promises";

import { createClockifyEmulator } from "../emulator.mjs";
import { probeLine } from "../emulator-probe-queue.mjs";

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
    const use = (path) => { process.env[name] = path; };
    const text = () => existsSync(file) ? readFileSync(file, "utf8") : "";
    return { twin, ask, file, folder, use, text, lines: () => text().split("\n").filter(Boolean).map((line) => JSON.parse(line)) };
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

test("a key that is an address, a name or an ID is masked in the parameter and the reason too", async (t) => {
    const { twin, ask, text, lines } = await queued(t);
    const keys = ["jane.doe@acme.test", "Private Client Ltd", "abcdefabcdefabcdefabcdef"];
    for (const key of keys) {
        assert.equal(await ask("/projects?" + new URLSearchParams({ [key]: "1" })), 501);
        assert.equal(await ask("/time-entries", { method: "POST", body: JSON.stringify({ start: "2026-12-01T08:00:00Z", [key]: 4 }) }), 501);
    }
    // The three keys have one form, so they ask one question for each operation.
    assert.deepEqual(lines().map(({ parameter, reason, query, body }) => [parameter, reason, query, body]), [
        ["query.<key>", "The twin does not answer this list with the query parameter <key>.", ["<key>"], undefined],
        ["body.<key>", "No recording of this request has the body key <key>.", [], { "<key>": "number", start: "string" }]]);
    for (const key of [...keys, twin.workspaceId]) assert.ok(!text().includes(key), key);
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

test("a question that an earlier run wrote to the file adds no second line", async (t) => {
    const { ask, file, lines, text, folder, use } = await queued(t);
    assert.equal(await ask("/projects?access=Nowhere"), 501);
    const again = join(folder, "again.jsonl");
    copyFileSync(file, again);
    use(again);
    assert.equal(await ask("/projects?access=Nowhere"), 501);
    assert.equal(readFileSync(again, "utf8"), text());
    assert.equal(lines().length, 1);
});

test("a file that cannot be written leaves the 501 as it is and gives one warning", async (t) => {
    const { ask, folder, use } = await queued(t);
    const warnings = [], keep = (warning) => warnings.push(warning.message);
    process.on("warning", keep);
    t.after(() => process.off("warning", keep));
    use(join(folder, "missing", "queue.jsonl"));
    for (const key of ["zz", "yy"]) assert.equal(await ask("/projects?" + key + "=1"), 501);
    await setImmediate();
    assert.equal(warnings.filter((text) => text.includes("CLOCKIFY_TWIN_PROBE_QUEUE")).length, 1);
});

test("a reason that quotes a value of the body loses it", () => {
    const line = JSON.parse(probeLine({ method: "POST", path: "/x", body: { note: "Private Client Ltd", parts: [{ of: "mauve" }] }, role: "owner",
        refusal: { operation: "tags.create", parameter: "body.note", reason: "No recording has Private Client Ltd or mauve here." } }));
    assert.equal(line.reason, "No recording has <value> or <value> here.");
});

test("a text with a quote, a backslash or a line break does not stand in the reason either", async (t) => {
    const { ask, text, lines } = await queued(t);
    for (const isPublic of ['Ann "Zebra" Smith', "Ann\\Zebra", "Ann\nZebra", "Ann Zebra"]) {
        assert.equal(await ask("/projects", { method: "POST", body: JSON.stringify({ name: "New", isPublic }) }), 501);
    }
    assert.deepEqual(lines().map(({ reason }) => reason), ['No recording sends the text "<value>" for isPublic.']);
    assert.ok(!text().includes("Zebra"));
});
