import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { createClockifyEmulator } from "../emulator.mjs";
import { MEASURED_RETRY_MS } from "../emulator-webhooks.mjs";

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

test("a shorter read lag shows the writes to one record in their order too", async () => {
    const e = createClockifyEmulator({ visibilityDelayMs: { tags: 5000 } });
    const names = async () => (await sample(e, "/tags")).map(row => row.name).filter(name => ["Ghost", "First", "Second"].includes(name));
    const [ghost, kept] = [await sample(e, "/tags", "POST", { name: "Ghost" }), await sample(e, "/tags", "POST", { name: "First" })];
    e.configure({ lag: { tags: 100 } });
    await sample(e, "/tags/" + kept.id, "PUT", { name: "Second" });
    assert.equal((await request(e, "/tags/" + ghost.id, "DELETE")).status, 200);
    await e.advance(4999);
    assert.deepEqual(await names(), []);
    await e.advance(1);
    assert.deepEqual(await names(), ["Second"]);
    await sample(e, "/tags/" + kept.id, "PUT", { name: "First" });
    await e.advance(100);
    assert.deepEqual(await names(), ["First"]);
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

test("a seeded webhook delivers without the fields that only a saved webhook has", async () => {
    const calls = [], seeded = { ...hookInput, id: "a".repeat(24), enabled: true, authToken: "local-token" };
    const e = createClockifyEmulator({ rateLimit: false, seed: { webhooks: [seeded, { ...seeded, id: "b".repeat(24), deliveryEnabled: false }] },
        onWebhook: event => { calls.push(event); return new Response(); } });
    await sample(e, "/tags", "POST", { name: "Support" });
    await e.advance(0);
    assert.deepEqual(e.events.map(({ webhookId, status }) => [webhookId, status]), [[seeded.id, "SUCCEEDED"]]);
    assert.equal(calls.length, 1);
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
        { id: "before", timeInterval: { start: "2026-12-07T07:59:00Z", end: "2026-12-07T08:30:00Z" } },
        { id: "at", timeInterval: { start: "2026-12-07T08:00:00Z", end: "2026-12-07T08:30:00Z" } },
    ];
    const e = createClockifyEmulator({ now: "2025-01-01", scenarios: ["locked"], lockSchedule: "weekly", seed: { entries } });
    const locked = async (id) => (await sample(e, "/time-entries/" + id)).isLocked;
    assert.equal(await locked(e.fixtures.entries.own.id), true);
    assert.equal(await locked(e.fixtures.entries.other.id), true);
    assert.equal(await locked("before"), true);
    assert.equal(await locked("at"), false);
    assert.equal(entries[0].isLocked, undefined);
    await e.advance(2 * 365 * 86400000);
    assert.equal(await locked("at"), false);
});

test("an entry is locked only while the lock date of the workspace is after its start", async () => {
    // live-settings-lock.json rows 12 and 41: the same entry reads false, and true once the lock is set.
    const time = { start: "2026-12-02T09:00:00Z", end: "2026-12-02T10:00:00Z", billable: false, description: "work" };
    const range = { dateRangeStart: "2026-12-01T00:00:00Z", dateRangeEnd: "2026-12-16T00:00:00Z", detailedFilter: {} };
    const lock = "2026-12-12T08:00:00Z";
    for (const role of ["owner", "admin"]) {
        const e = createClockifyEmulator({ role, scenarios: ["locked"], rateLimit: false });
        const create = () => sample(e, "/time-entries", "POST", time);
        const seeded = e.state.entries.map(row => row.id);
        const created = await create();
        e.configure({ settings: { lockTimeEntries: null } });
        const edited = await create(), timer = await sample(e, "/time-entries", "POST", { start: "2026-12-02T11:00:00Z", billable: false });
        e.configure({ settings: { lockTimeEntries: lock } });
        const replies = [created, await sample(e, "/time-entries/" + edited.id, "PUT", { ...time, description: "edited" }),
            await sample(e, "/user/" + e.userId + "/time-entries", "PATCH", { end: "2026-12-02T12:00:00Z" })];
        for (const reply of replies) assert.equal(reply.isLocked, true);
        assert.equal((await sample(e, "/time-entries/" + created.id)).isLocked, true);
        for (const lockTimeEntries of ["2026-01-01T00:00:00Z", null]) {
            e.configure({ settings: { lockTimeEntries } });
            for (const id of [...seeded, created.id, edited.id, timer.id]) assert.equal((await sample(e, "/time-entries/" + id)).isLocked, false, id);
            assert.equal((await sample(e, "/reports/detailed", "POST", range)).timeentries.length > 2, true);
        }
    }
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
    // Newest first, unless sortByNewest is false (live-webhooks.json rows 41, 42 and 45). The statuses: oldest first (row 54).
    assert.deepEqual(await logs(), ["Third", "Rejected", "First"]);
    assert.deepEqual(await logs({ sortByNewest: true }), ["Third", "Rejected", "First"]);
    assert.deepEqual(await logs({ sortByNewest: false }), ["First", "Rejected", "Third"]);
    assert.deepEqual(names(await sample(e, root + "/statuses")), ["First", "Rejected", "Third"]);
    assert.deepEqual(await logs({ from: "2026-12-16T12:00:00Z", to: "2026-12-16T12:00:02.000Z" }), ["Rejected"]);
    assert.deepEqual(await logs({ from: "2027-01-01T00:00:00Z" }), []);
    assert.deepEqual(await logs({ status: "FAILED" }), ["Rejected"]);
    assert.deepEqual(await logs({ status: "SUCCEEDED", sortByNewest: false }), ["First", "Third"]);
    assert.deepEqual(await logs({ status: "SUCCEEDED", sortByNewest: true }, "?page=2&size=1"), ["First"]);
    // Page 0 is page 1 (live-webhooks.json rows 47, 48, 58 and 59).
    const pages = async read => [await read("page=0&size=2"), await read("page=1&size=2"), await read("page=2&size=2"), await read("page=3&size=2")];
    assert.deepEqual(await pages(query => logs({ sortByNewest: false }, "?" + query)),
        [["First", "Rejected"], ["First", "Rejected"], ["Third"], []]);
    assert.deepEqual(await pages(async query => names(await sample(e, root + "/statuses?" + query))),
        [["First", "Rejected"], ["First", "Rejected"], ["Third"], []]);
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
        undefined, { from: true }, { to: "" },
        { statuses: "FAILED" }, { sortByNewest: 1 }, ...["from", "to", "status", "sortByNewest"].map(field => ({ [field]: null })),
    ]) assert.equal((await request(e, root + "/logs", "POST", body)).status, 501);
    for (const query of ["statuses=SUCCEEDED&statuses=RETRYING", "statuses=ALL", "page=-1"]) {
        assert.equal((await request(e, root + "/statuses?" + query)).status, 501);
    }
    assert.equal((await request(e, root, "PUT", { ...hookInput, name: "Renamed", enabled: false })).status, 501);
    assert.deepEqual(await sample(e, root), hook);
    assert.equal((await sample(e, root + "/statuses?statuses=RETRYING")).length, 1);
});

const recordedRows = (file, ...rows) => {
    const recording = JSON.parse(readFileSync(new URL("../../spec/evidence/recordings/" + file, import.meta.url), "utf8"));
    return rows.map(row => recording.rows[row].response);
};
const keys = rows => [...new Set(rows.flatMap(Object.keys))].sort();

/** What holds between the log of a webhook, oldest first, and its statuses. */
function oneRowForEachAttempt(statuses, log) {
    const times = rows => rows.map(({ respondedAt }) => respondedAt);
    assert.deepEqual(times(log), times(log).toSorted());
    assert.deepEqual(times(statuses), times(statuses).toSorted());
    assert.deepEqual([...new Set(log.map(row => row.webhookEventStatusId))].sort(), statuses.map(({ id }) => id).sort());
    for (const { id, status, retryCount, webhookLogId, ...latest } of statuses) {
        const attempts = log.filter(row => row.webhookEventStatusId === id);
        assert.equal(status, "RETRYING");
        assert.equal(retryCount, attempts.length - 1);
        assert.deepEqual({ ...latest, id: webhookLogId, webhookEventStatusId: id }, attempts.at(-1));
    }
}

test("the log has one row for each attempt and the statuses one for each event, as recorded", async () => {
    const recorded = [
        ...[[2, 3], [5, 6], [8, 9], [11, 12]].map(rows => recordedRows("webhook-redelivery.json", ...rows)),
        recordedRows("live-webhooks.json", 54, 41),
    ];
    for (const [statuses, log] of recorded) oneRowForEachAttempt(statuses, log);
    const [[unanswered, unansweredLog]] = recorded;

    let status = 0;
    const e = createClockifyEmulator({ rateLimit: false, onWebhook: () => status ? new Response("Refused", { status }) : undefined });
    const root = "/webhooks/" + (await sample(e, "/webhooks", "POST", hookInput)).id;
    const read = async () => [await sample(e, root + "/statuses"), await sample(e, root + "/logs", "POST", { sortByNewest: false })];
    await sample(e, "/tags", "POST", { name: "First" });
    await e.advance(MEASURED_RETRY_MS[0]);
    await sample(e, "/tags", "POST", { name: "Second" });
    await e.advance(0);
    let [statuses, log] = await read();
    oneRowForEachAttempt(statuses, log);
    assert.deepEqual(statuses.map(({ retryCount }) => retryCount), [1, 0]);
    assert.deepEqual([keys(statuses), keys(log)], [keys(unanswered), keys(unansweredLog)]);
    // A search for FAILED lists the refused attempts of a delivery that is still in retry (live-webhooks.json rows 43 and 44).
    assert.deepEqual(await sample(e, root + "/logs", "POST", { sortByNewest: false, status: "FAILED" }), log);
    assert.deepEqual(await sample(e, root + "/logs", "POST", { status: "SUCCEEDED" }), []);

    // The second event overtakes the first: the order of the statuses is that of the latest answers.
    status = 503;
    await e.advance(MEASURED_RETRY_MS[0]);
    [statuses, log] = await read();
    oneRowForEachAttempt(statuses, log);
    assert.deepEqual(statuses.map(({ requestBody }) => JSON.parse(requestBody).name), ["First", "Second"]);
    await e.advance(MEASURED_RETRY_MS[1]);
    [statuses, log] = await read();
    oneRowForEachAttempt(statuses, log);
    assert.deepEqual(statuses.map(({ retryCount }) => retryCount), [2, 2]);
    assert.deepEqual(log.map(({ responseBody }) => responseBody), log.map(({ statusCode }) => statusCode === 0 ? null : "Refused"));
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
    const retrying = await sample(e, path + "/statuses?statuses=RETRYING&page=1&size=10");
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
    const success = (await sample(e, path + "/statuses?statuses=SUCCEEDED&page=1"))[0];
    assert.equal(success.statusCode, 200);
    assert.equal(success.id, retrying[0].id);
    assert.equal(success.retryCount, 1);
    const logs = await sample(e, path + "/logs?page=1&size=10", "POST", {});
    assert.deepEqual(logs.map(({ statusCode }) => statusCode), [200, 503]);
    assert.deepEqual(logs.map(({ webhookEventStatusId }) => webhookEventStatusId), [success.id, success.id]);
    assert.deepEqual(logs.map(({ id }) => id), [success.webhookLogId, retrying[0].webhookLogId]);
    for (const row of logs) assert.deepEqual(JSON.parse(row.requestBody), tag);
    // No recording has an event with a refused and an accepted attempt.
    for (const status of ["FAILED", "SUCCEEDED"]) {
        assert.equal((await request(e, path + "/logs", "POST", { status })).status, 501);
    }
});

test("the log shows the text that a receiver answered with, and leaves the field out for an answer without a text or without an end", async () => {
    for (const [body, shown] of [["{}", ["{}"]], [null, []], ["", []], [new globalThis.ReadableStream({}), []]]) {
        const e = createClockifyEmulator({ rateLimit: false, onWebhook: () => new Response(body) }), { id } = await sample(e, "/webhooks", "POST", hookInput);
        await sample(e, "/tags", "POST", { name: "Silent" });
        await e.advance(0);
        assert.equal(e.events[0].status, "SUCCEEDED");
        for (const [row] of [await sample(e, `/webhooks/${id}/logs`, "POST", {}), await sample(e, `/webhooks/${id}/statuses`)]) {
            assert.deepEqual(Object.entries(row).filter(([key]) => key === "responseBody").map(([, text]) => text), shown);
        }
    }
});

// Measured: the first three gaps (webhook-redelivery.json). Documented: a fourth and last retry 72 hours later (claim delivery.redelivery-window).
const SECOND = 1_000, MINUTE = 60 * SECOND, HOUR = 60 * MINUTE;
test("by default a refused delivery is repeated four times, the last time after 72 hours, and then fails", async () => {
    const calls = [];
    const e = createClockifyEmulator({ rateLimit: false, onWebhook() {
        calls.push(e.now());
        return new Response(null, { status: 500 });
    } });
    await sample(e, "/webhooks", "POST", hookInput);
    await sample(e, "/tags", "POST", { name: "Refused" });
    await e.advance(24 * HOUR);
    assert.equal(calls.length, 4);
    assert.equal(e.events[0].status, "RETRYING");
    await e.advance(30 * 24 * HOUR);
    assert.deepEqual(calls.slice(1).map((at, i) => at - calls[i]), [60 * SECOND, 11 * MINUTE, 31 * MINUTE, 72 * HOUR]);
    assert.equal(e.events[0].status, "FAILED");
});

test("a receiver that is down for two hours gets the event only with the fourth retry", async () => {
    let up = false, received = 0;
    const e = createClockifyEmulator({ rateLimit: false, onWebhook() {
        if (up) received++;
        return new Response(null, { status: up ? 200 : 503 });
    } });
    await sample(e, "/webhooks", "POST", hookInput);
    await sample(e, "/tags", "POST", { name: "Late" });
    await e.advance(2 * HOUR);
    up = true;
    await e.advance(48 * HOUR);
    assert.equal(received, 0);
    await e.advance(24 * HOUR);
    assert.equal(received, 1);
    assert.equal(e.events[0].status, "SUCCEEDED");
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

test("a deleted field and a new rate reach the delayed reads of the entries that they change", async () => {
    const since = "2026-11-01T00:00:00Z", e = createClockifyEmulator({ rateLimit: false, visibilityDelayMs: { timeEntries: 500 } });
    const field = await sample(e, "/custom-fields", "POST", { name: "Code", type: "TXT", entityType: "TIMEENTRY", status: "VISIBLE" });
    const project = await sample(e, "/projects", "POST", { name: "Delayed", billable: true, isPublic: true });
    const { id } = await sample(e, "/time-entries", "POST", { start: "2026-12-01T08:00:00Z", end: "2026-12-01T09:00:00Z", projectId: project.id, billable: true,
        customFields: [{ customFieldId: field.id, value: "B" }] });
    await e.advance(500);
    const read = async () => {
        const { hourlyRate, customFieldValues } = await sample(e, "/time-entries/" + id);
        return [hourlyRate.amount, customFieldValues.map(({ value }) => value)];
    };
    const settles = async (before, after) => {
        assert.deepEqual(await read(), before);
        await e.advance(500);
        assert.deepEqual(await read(), after);
    };
    assert.deepEqual(await read(), [0, ["B"]]);
    await sample(e, `/projects/${project.id}`, "PUT", { name: "Delayed", hourlyRate: { amount: 5000, since } });
    await settles([0, ["B"]], [5000, ["B"]]);
    await request(e, "/custom-fields/" + field.id, "DELETE");
    await settles([5000, ["B"]], [5000, []]);
});
