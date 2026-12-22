import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { createClockifyEmulator } from "../emulator.mjs";
import { MEASURED_RETRY_MS, REDELIVERY_WINDOW_MS } from "../emulator-webhooks.mjs";

const request = (e, url, method = "GET", body) => e.fetch("/workspaces/" + e.workspaceId + url, {
    method, ...(body && { body: JSON.stringify(body) }),
});
async function sample(e, path, method, body) {
    const response = await request(e, path, method, body);
    assert.ok(response.ok, await response.clone().text());
    return response.json();
}

test("read lag keeps consecutive creates, renames and deletes in order for direct and list reads", async () => {
    const e = createClockifyEmulator({ visibilityDelayMs: { clients: 1000 } });
    const client = await sample(e, "/clients", "POST", { name: "Original" });
    const path = "/clients/" + client.id;
    const observed = async () => (await sample(e, "/clients")).find((row) => row.id === client.id);
    assert.equal(e.state.clients.at(-1).name, "Original");
    const hidden = await request(e, path);
    assert.equal(hidden.status, 400);
    assert.equal(hidden.headers.get("X-Clockify-Emulator"), "synthetic");
    assert.equal((await hidden.json()).code, 501);
    await e.advance(10);
    await sample(e, path, "PUT", { name: "Renamed", archived: true });
    assert.equal(e.state.clients.at(-1).name, "Renamed");
    await e.advance(10);
    await sample(e, path, "DELETE");
    assert.equal(e.state.clients.some((row) => row.id === client.id), false);
    await e.advance(979);
    assert.equal(await observed(), undefined);
    await e.advance(1);
    assert.equal((await observed()).name, "Original");
    assert.equal((await sample(e, path)).archived, false);
    await e.advance(10);
    assert.equal((await observed()).name, "Renamed");
    assert.equal((await sample(e, path)).archived, true);
    await e.advance(10);
    assert.equal(await observed(), undefined);
});

test("independent resource delays affect projects, tasks, tags and completed time entries", async () => {
    const e = createClockifyEmulator({ visibilityDelayMs: { tags: 1, tasks: 2, projects: 3, timeEntries: 4 } });
    const tag = await sample(e, "/tags", "POST", { name: "Visible first" });
    const project = await sample(e, "/projects", "POST", { name: "Visible third", isPublic: true });
    const root = "/projects/" + e.fixtures.projects.public.id + "/tasks";
    const task = await sample(e, root, "POST", { name: "Visible second" });
    const entry = await sample(e, "/time-entries", "POST", {
        start: "2026-12-01T12:34:00Z", end: "2026-12-01T12:35:00Z", description: "Visible last",
    });
    const urls = ["/tags/" + tag.id, root + "/" + task.id, "/projects/" + project.id, "/time-entries/" + entry.id];
    for (const url of urls) {
        const missing = await request(e, url);
        assert.equal(missing.status, 400);
        await e.advance(1);
        assert.equal((await request(e, url)).status, 200);
    }
});

test("rolling quota rejects a write without touching state or webhook events, then opens on the boundary", async () => {
    const e = createClockifyEmulator({ now: "2026-12-16T12:00:00Z" });
    const start = e.now();
    for (let i = 0; i < 20; i++) assert.equal((await request(e, "/tags")).status, 200);
    const before = structuredClone(e.state.tags);
    const limit = await request(e, "/tags", "POST", { name: "Blocked" });
    assert.equal(limit.status, 429);
    assert.equal(limit.headers.get("X-Clockify-Emulator"), "synthetic");
    assert.equal(limit.headers.get("Retry-After"), null);
    assert.equal((await limit.json()).code, 429);
    await e.advance(999);
    assert.equal((await request(e, "/tags")).status, 429);
    assert.deepEqual(e.state.tags, before);
    assert.deepEqual(e.events, []);
    await e.advance(1);
    assert.equal(e.now(), start + 1000);
    assert.equal((await request(e, "/tags", "POST", { name: "Allowed" })).status, 201);
    assert.deepEqual(createClockifyEmulator({ plan: "FREE" }).rateLimit, { limit: 30, windowMs: 3600000 });
    assert.deepEqual(createClockifyEmulator({ plan: "ENTERPRISE" }).rateLimit, { limit: 50, windowMs: 1000 });
    assert.deepEqual(createClockifyEmulator({ tokenType: "addonToken" }).rateLimit, { limit: 50, windowMs: 1000 });
});

const hookInput = {
    name: "Tag observer", url: "https://never-contact.invalid/receive", webhookEvent: "NEW_TAG",
    triggerSourceType: "WORKSPACE_ID", triggerSource: [],
};

test("a rename cannot enable a disabled or incompletely recorded webhook", async () => {
    const calls = [];
    const e = createClockifyEmulator({ rateLimit: false, onWebhook: async event => {
        calls.push(event);
        return new Response();
    } });
    const hook = await sample(e, "/webhooks", "POST", hookInput);
    const path = "/webhooks/" + hook.id;
    for (const field of ["enabled", "deliveryEnabled", "planEnabled"]) {
        for (const flag of [false, undefined]) {
            const seed = { ...hook, [field]: flag };
            if (flag === undefined) delete seed[field];
            e.state.webhooks[0] = structuredClone(seed);
            assert.equal((await request(e, path, "PUT", { ...hookInput, name: "New name" })).status, 501);
            assert.deepEqual(e.state.webhooks[0], seed);
            await sample(e, "/tags", "POST", { name: field + "-" + flag });
            await e.advance(0);
            assert.equal(calls.length, 0);
        }
    }
});

test("unsupported requests stay unknown on both sides of a quota boundary", async () => {
    const rateLimit = { limit: 1, windowMs: 1000 };
    const e = createClockifyEmulator({ rateLimit });
    const { projects, tags } = structuredClone(e.state);
    const unsupported = () => request(e, "/projects", "POST", { name: "No projection", isPublic: true, extra: true });
    assert.equal((await unsupported()).status, 501);
    const hook = await sample(e, "/webhooks", "POST", hookInput);
    assert.equal((await unsupported()).status, 501);
    assert.equal((await request(e, "/tags", "POST", { name: "Not created" })).status, 429);
    assert.equal((await request(e, "/webhooks/" + hook.id + "/token", "PATCH")).status, 429);
    assert.equal((await request(e, "/webhooks/" + hook.id, "DELETE")).status, 429);
    assert.deepEqual(e.state.webhooks, [hook]);
    assert.deepEqual([e.state.projects, e.state.tags], [projects, tags]);
    assert.deepEqual(e.events, []);
    await e.advance(1000);
    await sample(e, "/tags", "POST", { name: "Now created" });
    assert.equal(e.events.length, 1);

    const member = createClockifyEmulator({ role: "member", rateLimit });
    assert.equal((await request(member, "/tags/" + member.fixtures.tag.id, "DELETE")).status, 403);
    assert.equal((await request(member, "/tags")).status, 429);
});

test("a lock schedule covers the original and supplied fixtures at their actual start times", async () => {
    const entries = [
        { id: "before", timeInterval: { start: "2026-12-07T07:59:00Z" } },
        { id: "at", timeInterval: { start: "2026-12-07T08:00:00Z" } },
    ];
    const e = createClockifyEmulator({ now: "2025-01-01", scenarios: ["locked"], lockSchedule: "weekly", seed: { entries } });
    const locked = (id) => e.state.entries.find((row) => row.id === id).isLocked;
    assert.equal(locked(e.fixtures.entries.own.id), true);
    assert.equal(locked(e.fixtures.entries.other.id), true);
    assert.equal(locked("before"), true);
    assert.equal(locked("at"), false);
    assert.equal(entries[0].isLocked, undefined);
    await e.advance(2 * 365 * 86400000);
    assert.equal(locked("at"), false);
});

test("webhook logs apply exclusive time bounds and status before sorting and paging", async () => {
    const e = createClockifyEmulator({ webhookRetryMs: [], rateLimit: false,
        async onWebhook(input) {
            return new Response("{}", { status: (await input.json()).name === "Rejected" ? 503 : 200 });
        },
    });
    const hook = await sample(e, "/webhooks", "POST", hookInput);
    const root = "/webhooks/" + hook.id;
    const names = (rows) => rows.map((r) => JSON.parse(r.requestBody).name);
    const logs = async (body = {}, query = "") => names(await sample(e, root + "/logs" + query, "POST", body));
    for (const name of ["First", "Rejected", "Third"]) {
        await sample(e, "/tags", "POST", { name });
        await e.advance(1000);
    }
    assert.deepEqual(await logs(), ["Third", "Rejected", "First"]);
    assert.deepEqual(await logs({ from: "2026-12-16T12:00:00Z", to: "2026-12-16T12:00:02.000Z" }), ["Rejected"]);
    assert.deepEqual(await logs({ from: "2027-01-01T00:00:00Z" }), []);
    assert.deepEqual(await logs({ status: "FAILED" }), ["Rejected"]);
    assert.deepEqual(await logs({ status: "SUCCEEDED", sortByNewest: false }), ["First", "Third"]);
    assert.deepEqual(await logs({ status: "SUCCEEDED", sortByNewest: true }, "?page=2&size=1"), ["First"]);
    assert.deepEqual(names(await sample(e, root + "/statuses?statuses=FAILED")), ["Rejected"]);
    await e.advance(7 * 86400000 - 1500);
    assert.deepEqual(await logs(), ["Third"]);
    assert.deepEqual(names(await sample(e, root + "/statuses")), ["Third"]);
    await e.advance(1000);
    assert.deepEqual(await logs(), []);
    assert.equal(e.events.length, 3);
});

test("invalid hook filters and unmeasured edits abstain instead of returning unfiltered results", async () => {
    const e = createClockifyEmulator({ rateLimit: false });
    const hook = await sample(e, "/webhooks", "POST", hookInput);
    const root = "/webhooks/" + hook.id;
    await sample(e, "/tags", "POST", { name: "Retrying" });
    await e.advance(0);
    for (const body of [
        undefined, { from: "2026-02-30T00:00:00Z" }, { to: "not a date" },
        { statuses: "FAILED" }, { sortByNewest: "false" },
    ]) assert.equal((await request(e, root + "/logs", "POST", body)).status, 501);
    for (const query of ["statuses=SUCCEEDED&statuses=RETRYING", "statuses=ALL", "page=-1"]) {
        assert.equal((await request(e, root + "/statuses?" + query)).status, 501);
    }
    assert.equal((await request(e, root, "PUT", { ...hookInput, name: "Renamed", enabled: false })).status, 501);
    assert.deepEqual(await sample(e, root), hook);
    assert.equal((await sample(e, root + "/statuses?statuses=RETRYING")).length, 1);
});

test("local delivery retries with a distinct attempt key, keeps the original payload and reports the last status", async () => {
    const calls = [];
    const e = createClockifyEmulator({ async onWebhook(request) {
        calls.push({
            at: e.now(), body: await request.json(), url: request.url,
            signature: request.headers.get("Clockify-Signature"),
            event: request.headers.get("Clockify-Webhook-Event-Type"), key: request.headers.get("Idempotency-Key"),
        });
        return new Response("{}", { status: calls.length === 1 ? 503 : 200 });
    } });
    const created = await sample(e, "/webhooks", "POST", hookInput);
    const path = "/webhooks/" + created.id;
    const now = e.now();
    const tag = await sample(e, "/tags", "POST", { name: "First" });
    await sample(e, "/tags/" + tag.id, "PUT", { name: "Changed" });
    assert.equal(calls.length, 0);
    assert.equal(e.events[0].status, "PENDING");
    await e.advance(0);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].event, "NEW_TAG");
    assert.equal(calls[0].signature, created.authToken);
    assert.notEqual(calls[0].url, hookInput.url);
    assert.deepEqual(calls[0].body, tag);
    const retrying = await sample(e, path + "/statuses?statuses=RETRYING&page=0&size=10");
    assert.equal(retrying.length, 1);
    assert.equal(retrying[0].statusCode, 503);
    assert.equal(retrying[0].retryCount, 0);
    const [first] = MEASURED_RETRY_MS;
    await e.advance(first - 1);
    assert.equal(calls.length, 1);
    await e.advance(1);
    assert.deepEqual(calls.map((call) => call.at), [now, now + first]);
    assert.deepEqual(calls[1].body, tag);
    assert.ok(calls[0].key && calls[1].key && calls[0].key !== calls[1].key);
    const success = (await sample(e, path + "/statuses?statuses=SUCCEEDED&page=0"))[0];
    assert.equal(success.statusCode, 200);
    assert.equal(success.id, retrying[0].id);
    const logs = await sample(e, path + "/logs?page=0&size=10", "POST", {});
    assert.deepEqual(logs.map(row => [row.id, row.webhookEventStatusId, row.statusCode, row.responseBody]),
        [[success.webhookLogId, success.id, 200, "{}"], [retrying[0].webhookLogId, success.id, 503, "{}"]]);
    assert.notEqual(logs[0].id, success.id);
    assert.deepEqual(JSON.parse(logs[0].requestBody), tag);
    // No recording shows which of these two attempts a search by status lists.
    assert.equal((await (await request(e, path + "/logs", "POST", { status: "FAILED" })).json()).parameter, "body.status");
});

test("the log has each attempt of an event, and the statuses have its last one", async () => {
    const { rows } = JSON.parse(readFileSync(new URL("../../spec/evidence/recordings/webhook-redelivery.json", import.meta.url), "utf8"));
    /** The recorded relation of the two lists: an event names its last attempt and counts the attempts before it. */
    const related = (statuses, logs) => {
        for (const [index, { id, retryCount, webhookLogId, respondedAt, statusCode, status }] of statuses.entries()) {
            const attempts = logs.filter(log => log.webhookEventStatusId === id), last = attempts.at(-1);
            assert.deepEqual([retryCount, webhookLogId, respondedAt, statusCode, status], [attempts.length - 1, last.id, last.respondedAt, last.statusCode, "RETRYING"]);
            assert.ok(index === 0 || statuses[index - 1].respondedAt <= respondedAt);
        }
        assert.deepEqual(logs.map(log => log.respondedAt), logs.map(log => log.respondedAt).sort());
    };
    for (const index of [2, 5, 8, 11]) related(rows[index].response, rows[index + 1].response);
    const e = createClockifyEmulator({ rateLimit: false, onWebhook: () => new Response("{}", { status: 500 }) });
    const { id } = await sample(e, "/webhooks", "POST", hookInput), root = "/webhooks/" + id;
    for (const name of ["First", "Second"]) {
        await sample(e, "/tags", "POST", { name });
        await e.advance(1000);
    }
    await e.advance(MEASURED_RETRY_MS[0] + MEASURED_RETRY_MS[1]);
    const statuses = await sample(e, root + "/statuses"), logs = await sample(e, root + "/logs", "POST", { sortByNewest: false });
    related(statuses, logs);
    assert.deepEqual(statuses.map(row => row.retryCount), [2, 2]);
    assert.deepEqual([Object.keys(statuses[0]), Object.keys(logs[0])].map(keys => keys.sort()), [rows[5], rows[6]].map(({ response: [row] }) => Object.keys(row).sort()));
});

test("the log of a receiver that answers without a text or without an end is refused with a reason", async () => {
    for (const body of [null, "", new globalThis.ReadableStream({})]) {
        const e = createClockifyEmulator({ rateLimit: false, onWebhook: () => new Response(body) }), { id } = await sample(e, "/webhooks", "POST", hookInput);
        await sample(e, "/tags", "POST", { name: "Silent" });
        await e.advance(0);
        assert.equal(e.events[0].status, "SUCCEEDED");
        for (const [path, method, input] of [["/logs", "POST", {}], ["/statuses", "GET"]]) {
            const reply = await request(e, `/webhooks/${id}${path}`, method, input);
            assert.deepEqual([reply.status, (await reply.json()).parameter], [501, "onWebhook"]);
        }
    }
});

test("by default a refused delivery follows the measured gaps and stops 24 hours after the first attempt", async () => {
    const calls = [];
    const e = createClockifyEmulator({ rateLimit: false, onWebhook() {
        calls.push(e.now());
        return new Response(null, { status: 500 });
    } });
    await sample(e, "/webhooks", "POST", hookInput);
    await sample(e, "/tags", "POST", { name: "Refused" });
    await e.advance(0);
    const start = calls[0];
    await e.advance(REDELIVERY_WINDOW_MS + MEASURED_RETRY_MS.at(-1));
    const gaps = calls.slice(1).map((at, i) => at - calls[i]);
    assert.deepEqual(gaps.slice(0, MEASURED_RETRY_MS.length), [...MEASURED_RETRY_MS]);
    assert.ok(gaps.slice(MEASURED_RETRY_MS.length).every((gap) => gap === MEASURED_RETRY_MS.at(-1)));
    assert.ok(calls.at(-1) - start <= REDELIVERY_WINDOW_MS);
    assert.ok(calls.at(-1) + MEASURED_RETRY_MS.at(-1) - start > REDELIVERY_WINDOW_MS);
    assert.equal(e.events[0].status, "FAILED");
});

test("a local receiver failure cannot undo the tag or leak the exception, and deleting the hook cancels retries", async () => {
    let attempts = 0;
    const e = createClockifyEmulator({
        webhookRetryMs: [10, 15],
        onWebhook() { attempts++; throw new Error("private receiver detail"); },
    });
    const hook = await sample(e, "/webhooks", "POST", hookInput);
    const path = "/webhooks/" + hook.id;
    const rotated = await sample(e, path + "/token", "PATCH");
    assert.notEqual(rotated.authToken, hook.authToken);
    const tag = await sample(e, "/tags", "POST", { name: "Persisted" });
    await e.advance(25);
    assert.equal(attempts, 3);
    assert.equal(e.events[0].status, "FAILED");
    assert.equal((await sample(e, "/tags/" + tag.id)).name, tag.name);
    await sample(e, "/tags", "POST", { name: "Cancellation" });
    await e.advance(0);
    assert.equal((await request(e, path, "DELETE")).status, 200);
    assert.equal(e.events[1].status, "CANCELLED");
    await e.advance(100);
    assert.equal(attempts, 4);
    assert.equal(e.events[1].status, "CANCELLED");
    assert.doesNotMatch(JSON.stringify(e.events), /private receiver detail/);
});

test("a partial hook cannot send an unsigned delivery and removing a pending hook cancels it immediately", async () => {
    let delivered = 0;
    const e = createClockifyEmulator({ onWebhook() { delivered++; return new Response(); } });
    const hook = await sample(e, "/webhooks", "POST", hookInput);
    const projection = { ...hook, id: "projection" };
    delete projection.authToken;
    e.state.webhooks.push(projection);
    await sample(e, "/tags", "POST", { name: "Before removal" });
    assert.equal(e.events.length, 1);
    assert.equal(e.events[0].status, "PENDING");
    assert.equal((await request(e, "/webhooks/" + hook.id, "DELETE")).status, 200);
    assert.equal(e.events[0].status, "CANCELLED");
    await e.advance(34000);
    assert.equal(delivered, 0);
    assert.equal(e.events[0].attempts.length, 0);
});

test("deleting the subscription during local delivery preserves the attempt and suppresses its retry", async () => {
    let hook, removed;
    const e = createClockifyEmulator({ async onWebhook() {
        removed = await request(e, "/webhooks/" + hook.id, "DELETE");
        return new Response(null, { status: 503 });
    } });
    hook = await sample(e, "/webhooks", "POST", hookInput);
    await sample(e, "/tags", "POST", { name: "Only once" });
    await e.advance(0);
    assert.equal(removed.status, 200);
    assert.equal(e.events[0].status, "CANCELLED");
    await e.advance(34000);
    assert.deepEqual(e.events[0].attempts.map(attempt => attempt.statusCode), [503]);
});

test("invalid clock, quota and webhook settings fail before a simulated request", async () => {
    for (const options of [
        { rateLimit: { limit: 2, windowMs: -5 } }, { rateLimit: { limit: 0, windowMs: 5 } },
        { visibilityDelayMs: { tags: 0.5 } }, { visibilityDelayMs: { anything: 1 } }, { webhookRetryMs: [0] },
        { webhookRetryMs: new Array(1) },
    ]) assert.throws(() => createClockifyEmulator(options), TypeError);
    const e = createClockifyEmulator();
    const now = e.now();
    await assert.rejects(e.advance(-1), RangeError);
    await assert.rejects(e.advance(Number.POSITIVE_INFINITY), RangeError);
    assert.equal(e.now(), now);
});

test("the default redelivery gaps stay within the measured recording", async () => {
    const { readFile } = await import("node:fs/promises");
    const recording = JSON.parse(await readFile(new URL("../../spec/evidence/recordings/webhook-redelivery.json", import.meta.url), "utf8"));
    MEASURED_RETRY_MS.forEach((ms, i) => {
        const seen = recording.serverSchedule.map((s) => s.gapsSeconds[i]).filter(Number.isInteger);
        assert.ok(seen.length > 0, "gap " + i + " was measured");
        assert.ok(ms / 1000 >= Math.min(...seen) && ms / 1000 <= Math.max(...seen) + 1, "gap " + i + " is in the measured range");
    });
});
