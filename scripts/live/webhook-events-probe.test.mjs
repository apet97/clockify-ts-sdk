import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";

import { deliveriesOf, redactor } from "./webhook-events-probe.mjs";
import { STEPS, TOPICS, session } from "./webhook-events-steps.mjs";

const workspace = "a".repeat(24), one = "b".repeat(24), two = "c".repeat(24);

test("the redactor replaces IDs, people, addresses and texts, and keeps what has a form", () => {
    const clean = redactor(workspace, new Map([["A Person", "fixture-member"]]));
    const first = clean({ workspaceId: workspace, id: one, tasks: [{ id: two, parent: one }], user: { name: "A Person", email: "a.person@company.test" } });
    assert.equal(first.workspaceId, "0123456789abcdef01234567");
    assert.equal(first.tasks[0].parent, first.id);
    assert.notEqual(first.tasks[0].id, first.id);
    assert.deepEqual(first.user, { name: "fixture-member", email: "zz@example.com" });
    assert.doesNotMatch(JSON.stringify(first), /aaaaaaaa|bbbbbbbb|cccccccc|Person|company/);
    const known = { status: "ACTIVE", start: "2023-10-11T08:00:00Z", duration: "PT1H", color: "#03A9F4", description: "zz-entry", note: "", amount: 12, active: true, end: null };
    assert.deepEqual(clean(known), known);
    assert.deepEqual(clean({ note: "Call the bank", name: "Phase 2", other: { name: "Phase 2" } }), { note: "fixture-text", name: "fixture-name-1", other: { name: "fixture-name-1" } });
    assert.equal(clean({ id: one }).id, first.id);
});

test("a delivery belongs to the change before it, and only its first attempt counts", () => {
    const at = Date.parse("2026-12-22T01:00:00Z"), row = (id, ms, body) => ({ webhookEventStatusId: id, respondedAt: new Date(at + ms).toISOString(), requestBody: JSON.stringify({ body }) });
    const steps = [{ action: "one", at }, { action: "two", at: at + 5_000 }, { action: "three", at: at + 10_000 }];
    const logs = [
        { event: "TASK_UPDATED", rows: [row("a", 100, 1), row("a", 6_000, 1), row("b", 5_100, 2)] },
        { event: "PROJECT_UPDATED", rows: [row("c", 90, 3)] },
    ];
    assert.deepEqual(deliveriesOf(steps, logs).map(({ action, deliveries }) => [action, deliveries.map(({ event, afterMs }) => event + " " + afterMs)]), [
        ["one", ["PROJECT_UPDATED 90", "TASK_UPDATED 100"]], ["two", ["TASK_UPDATED 100"]], ["three", []],
    ]);
});

test("each topic has its steps, and a session keeps what the run must still remove", async () => {
    assert.deepEqual(Object.keys(TOPICS).sort(), Object.keys(STEPS).sort());
    const run = session(async () => ({ ok: true, status: 201, data: { id: one } }));
    await run.change("tags.create", "", "owner", "POST", "/tags?x=1", { name: run.name("tag") });
    assert.deepEqual(run.steps.map(({ action, path, status }) => [action, path, status]), [["tags.create", "/tags", 201]]);
    run.made("/tags/1");
    run.made("/tags/2");
    run.gone("/tags/1");
    assert.deepEqual(run.removals.map(({ tail }) => tail), ["/tags/2"]);
});

test("the stored runs are redacted, and each holds the changes of its topic", () => {
    // A person made the changes of page.json on Clockify's page, so no topic of the script has them.
    const folder = new URL("../../spec/evidence/webhook-log/", import.meta.url);
    const topics = readdirSync(folder).map((file) => file.replace(/\.json$/, ""));
    assert.deepEqual(topics.sort(), [...Object.keys(TOPICS), "page"].sort());
    for (const topic of topics) {
        const text = readFileSync(new URL(topic + ".json", folder), "utf8");
        const { steps, events } = JSON.parse(text);
        if (TOPICS[topic]) assert.deepEqual(events, TOPICS[topic]);
        for (const { event } of steps.flatMap(({ deliveries }) => deliveries)) assert.ok(events.includes(event), topic + " " + event);
        assert.doesNotMatch(text, /https?:|\beyJ/);
        // A name or a free text is a replacement or one that the recorder wrote.
        for (const [, key, value] of JSON.stringify(steps, null, 1).matchAll(/"(name|userName|clientName|description|notes?|email|timeZone|placeholder)": "([^"]*)"/g)) {
            assert.match(value, /^(?:fixture-[\w-]+(?:@example\.com)?|zz[ -][\w .-]*|zz@example\.com|Etc\/UTC|)$/, topic + " " + key);
        }
        for (const id of text.match(/\b[0-9a-f]{24}\b/g)) assert.match(id, /^(?:0123456789abcdef01234567|65f7c3a4b8e8a3000000[0-9a-f]{4})$/);
        assert.doesNotMatch(text, /@(?!example\.com)/);
        for (const { action, status, deliveries } of steps) {
            assert.match(action, /^\w+\.\w+$/);
            if (status >= 400) assert.deepEqual(deliveries, []);
        }
    }
});
