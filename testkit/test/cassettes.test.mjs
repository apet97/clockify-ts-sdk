import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

import { createRecorder, createReplay, projectEvidence } from "../cassettes.mjs";
import { createMockClockifyServer } from "../mock-clockify-server.mjs";

const workspaceId = "a".repeat(24);
const other = "b".repeat(24);
const masked = "000000000000000000000001";
const project = "000000000000000000000002";
const regular = "https://api.clockify.me/api/v1/workspaces/";
const reports = "https://reports.api.clockify.me/v1/workspaces/";
const post = (body) => ({ method: "POST", body: JSON.stringify(body) });

test("record and replay a mock project page without the server, preserving pagination and JSON snapshots", async (t) => {
    const mock = createMockClockifyServer({ workspaceId });
    t.after(() => mock.close());
    const host = await mock.listen();
    const recorder = createRecorder({ workspaceId, fetch, role: "owner", plan: "TRIAL" });
    const live = await recorder.fetch(host + "/workspaces/" + workspaceId + "/projects?page=1&page-size=1");
    assert.equal((await live.json())[0].name, "Website");
    await mock.close();
    const tape = recorder.cassette();
    assert.equal(tape.schemaVersion, 1);
    assert.match(tape.workspaceIdSha256, /^[a-f0-9]{64}$/);
    assert.equal(tape.rows[0].role, "owner");
    assert.equal(tape.rows[0].plan, "TRIAL");
    assert.equal(tape.rows[0].response[0].id, project);
    assert.equal(tape.rows[0].response[0].name, "Example");
    assert.equal(tape.rows[0].lastPage, true);
    const replay = createReplay(JSON.parse(JSON.stringify(tape)));
    tape.rows[0].response = null;
    assert.ok(recorder.cassette().rows[0].response);
    assert.equal(replay.remaining, 1);
    assert.throws(() => replay.assertDone(), /Unconsumed/);
    const response = await replay.fetch(regular + masked + "/projects?page-size=1&page=1");
    assert.equal(response.headers.get("Last-Page"), "true");
    assert.equal(response.headers.has("X-Request-Id"), false);
    assert.deepEqual(await response.json(), recorder.cassette().rows[0].response);
    replay.assertDone();
    assert.equal(replay.remaining, 0);
    await assert.rejects(replay.fetch(regular + masked), /exhausted/);
});

test("redacts unknown headers, nested credentials, user content and query values, including allowed fields echoing secrets", async () => {
    const hidden = "zz-sdk-test-hidden";
    const response = {
        id: other, workspaceId, name: hidden, description: "private text",
        workspaceSettings: { forceTasks: true, "Secret-Key": "private header", password: "private password" },
        users: [{ id: other, "api_key": "private field", email: "someone@example.invalid" }],
        roles: [{ role: "ADMIN", token: "private token" }],
    };
    const recorder = createRecorder({
        workspaceId,
        fetch(request) {
            assert.equal(request.redirect, "error");
            assert.equal(request.headers.get("X-Api-Key"), hidden);
            return Response.json(response, { status: 201, headers: { "x-unknown": "private response", "set-cookie": "private cookie" } });
        },
    });
    const body = {
        name: "zz-sdk-test-visible", description: "private body", projectId: other,
        approvalSettings: { authorization: hidden, headers: { other: "private nested" } },
        users: [{ id: other, token: hidden, name: hidden }], cookies: ["private cookies"],
    };
    const input = new Request(regular + workspaceId + "/projects?name=private&Access_Token=" + hidden + "&untrusted=private", {
        ...post(body), headers: { "X-Api-Key": hidden, "X-Unknown": "ADMIN", authorization: "Bearer private", "X-Addon-Token": "private token" },
    });
    const original = await recorder.fetch(input);
    assert.deepEqual(await original.json(), response);
    const tape = recorder.cassette();
    const text = JSON.stringify(tape);
    for (const fragment of [workspaceId, other, hidden, "private", "ADMIN", "someone", "access_token", "cookie", "authorization", "header", "secret", "x-api-key", "token", "untrusted"]) {
        assert.ok(!text.toLowerCase().includes(fragment.toLowerCase()), fragment);
    }
    const row = tape.rows[0];
    assert.equal(row.request.body.name, "zz-sdk-test-visible");
    assert.equal(row.request.body.projectId, project);
    assert.deepEqual(row.request.query, { name: "Example" });
    assert.equal(row.response.id, project);
    assert.equal(row.response.users[0].id, project);
    assert.equal(row.response.workspaceId, masked);
    assert.equal(row.response.workspaceSettings.forceTasks, true);
    const replay = createReplay(tape, { workspaceId });
    const redacted = await replay.fetch(regular + workspaceId + "/projects?name=Example", post(row.request.body));
    assert.equal(redacted.status, 201);
    assert.equal((await redacted.json()).workspaceId, workspaceId);
    replay.assertDone();
});

test("fails closed before dispatch for unscoped or non-JSON requests and never exposes the URL", async () => {
    let calls = 0;
    assert.throws(() => createRecorder({ workspaceId }), /transport/);
    const recorder = createRecorder({ workspaceId, fetch() { calls++; return Response.json({}); } });
    const root = regular + workspaceId;
    for (const [url, init] of [
        [regular + other + "/tags"], [regular + workspaceId + "0/projects"], ["https://api.clockify.me/api/v1/user"],
        ["https://outside.invalid/api/v1/workspaces/" + workspaceId], [root + "/projects#private"],
        [root + "/private"], [root + "/projects%2fprivate"], [root + "/users?workspaceId=" + other],
        [root + "/projects", post({ members: [{ workspaceId: other }] })],
        [root + "/tags", { method: "POST", body: "private non-JSON" }],
        [reports + workspaceId + "/projects"], [root + "/reports/summary"],
    ]) {
        await assert.rejects(recorder.fetch(url, init), (error) => {
            assert.doesNotMatch(error.message, /private|https|outside\.invalid/);
            return true;
        });
    }
    assert.equal(calls, 0);
    assert.equal(recorder.cassette().rows.length, 0);
    const foreign = createRecorder({ workspaceId, fetch: () => Response.json([{ workspaceId: other, name: "private" }]) });
    await assert.rejects(foreign.fetch(root + "/projects"), /outside/);
    assert.equal(foreign.cassette().rows[0].response, null);
});

test("a recorded request and its answer stay readable when their clones are collected", async () => {
    setFlagsFromString("--expose-gc");
    const gc = runInNewContext("gc");
    // Node before 22.21, and 23.0 to 24.6, cancels the body of the original when a clone of it is collected.
    const collect = async () => { for (let turn = 0; turn < 10; turn++) { gc(); await delay(5); } };
    const seen = [];
    const recorder = createRecorder({
        workspaceId,
        async fetch(request) {
            await collect();
            seen.push(request.headers.get("content-type").startsWith("multipart/") ? Object.fromEntries(await request.formData()) : await request.json());
            return Response.json({ code: 1003 }, { status: 403 });
        },
    });
    const expense = {
        amount: "1", billable: "false", categoryId: other, userId: other, notes: "zz-sdk-test-20260314090000000-owner-self", date: "2026-03-14T09:00:00Z",
    };
    const form = new globalThis.FormData();
    for (const [key, value] of Object.entries(expense)) form.set(key, value);
    for (const [path, init] of [
        ["/tags", { ...post({ name: "Tag" }), headers: { "content-type": "application/json" } }],
        ["/expenses", { method: "POST", body: form }],
    ]) {
        const answer = await recorder.fetch(regular + workspaceId + path, init);
        await collect();
        assert.deepEqual(await answer.json(), { code: 1003 });
    }
    assert.deepEqual(seen, [{ name: "Tag" }, expense]);
});

test("checks the full method, path, query and JSON body, preserving repeated values and not consuming mismatches", async () => {
    const recorder = createRecorder({
        workspaceId, fetch: () => Response.json({ message: "private", code: 1003 }, { status: 403 }),
    });
    const body = { start: "2026-03-14T09:00:00Z", end: "2026-03-14T10:00:00Z", billable: true };
    await recorder.fetch(regular + workspaceId + "/time-entries?status=ACTIVE&status=DONE", post(body));
    const replay = createReplay(recorder.cassette());
    const url = regular + masked + "/time-entries?status=ACTIVE&status=DONE";
    for (const [wrong, init] of [
        [url], [url.replace("time-entries", "tags"), post(body)], [url.replace("DONE", "ACTIVE"), post(body)],
        [url + "&unexpected=private", post(body)], [url, post({ ...body, description: "private" })],
        [url, post({ ...body, billable: false })], [url, { ...post(body), method: "PUT" }],
    ]) {
        await assert.rejects(replay.fetch(wrong, init), /mismatch at row 1\.$/);
        assert.equal(replay.remaining, 1);
    }
    const result = await replay.fetch(url, post({ billable: true, end: body.end, start: body.start }));
    assert.equal(result.status, 403);
    assert.deepEqual(await result.json(), { code: 1003 });
    replay.assertDone();
});

test("preserves detailed report pages and separate currencies without personal fields", async () => {
    const recorder = createRecorder({
        workspaceId, feature: "reports",
        async fetch(request) {
            const { page } = (await request.json()).detailedFilter;
            return Response.json({
                timeentries: [{ id: other, userEmail: "private", timeInterval: { duration: 900 } }],
                totals: [{ totalTime: 900, amounts: [{ currency: "USD", value: 400 }, { currency: "EUR", value: 500 }] }],
            }, { headers: { "Last-Page": String(page === 2) } });
        },
    });
    const body = (page) => ({ detailedFilter: { page, pageSize: 1 }, dateRangeStart: "2026-03-01T00:00:00Z", amountShown: "HIDE_AMOUNT" });
    for (const page of [1, 2]) await recorder.fetch(reports + workspaceId + "/reports/detailed", post(body(page)));
    const replay = createReplay(recorder.cassette());
    const url = reports + masked + "/reports/detailed";
    await assert.rejects(replay.fetch(url, post(body(2))), /mismatch/);
    for (const page of [1, 2]) {
        const res = await replay.fetch(url, post(body(page)));
        assert.equal(res.headers.get("last-page"), String(page === 2));
        const json = await res.json();
        assert.equal(json.timeentries[0].userEmail, undefined);
        assert.deepEqual(json.totals[0].amounts, [{ currency: "USD", value: 400 }, { currency: "EUR", value: 500 }]);
    }
    replay.assertDone();
});

test("replays failed transports, no-content deletes and elevation-style observations without headers", async () => {
    const recorder = createRecorder({
        workspaceId,
        fetch(request) {
            if (request.method === "GET") throw new Error("private URL");
            return new Response(null, { status: 204 });
        },
    });
    const target = regular + workspaceId + "/tags/" + other;
    await assert.rejects(recorder.fetch(target), /^TypeError: Cassette transport failed\.$/);
    await recorder.fetch(target, { method: "DELETE" });
    const tape = recorder.cassette();
    tape.rows.unshift({
        operationId: "getWorkspaceInfo", role: "owner", plan: "TRIAL", method: "GET", status: 200,
        request: { path: "/workspaces/" + masked, query: {} }, response: { id: masked },
    });
    const replay = createReplay(tape);
    const root = regular + masked;
    assert.deepEqual(await (await replay.fetch(root)).json(), { id: masked });
    await assert.rejects(replay.fetch(root + "/tags/" + project), /Recorded transport failure/);
    const result = await replay.fetch(root + "/tags/" + project, { method: "DELETE" });
    assert.equal(result.status, 204);
    assert.equal(await result.text(), "");
    replay.assertDone();
});

test("accepts all three historical single-operation fixture shapes and rejects unsupported formats", async () => {
    const workspaceId = masked;
    for (const [operationId, request, route, init] of [
        ["getWorkspaceProjects", { workspaceId, "page-size": 50 }, "/projects?page-size=50"],
        ["getInvoice", { workspaceId, invoiceId: project }, "/invoices/" + project],
        ["getTimeOffRequests", { workspaceId, statuses: ["ALL"], page: 1, pageSize: 50 }, "/time-off/requests", post({ pageSize: 50, page: 1, statuses: ["ALL"] })],
    ]) {
        const replay = createReplay({ operationId, request, response: { id: project } });
        assert.deepEqual(await (await replay.fetch(regular + workspaceId + route, init)).json(), { id: project });
        replay.assertDone();
    }
    assert.throws(() => createReplay({ schemaVersion: 2, rows: [] }), /Invalid/);
    assert.throws(() => createReplay({ operationId: "unknown", request: { workspaceId } }), /Invalid/);
    assert.throws(() => createReplay({ schemaVersion: 1, rows: [{ method: "GET", status: 200 }] }), /Invalid/);
});

test("shares one ID projection across scoped routes, query parameters and nested fields", () => {
    const { clean, path, query } = projectEvidence(workspaceId);
    assert.equal(path("/workspaces/" + workspaceId + "/projects/" + other), "/workspaces/" + masked + "/projects/" + project);
    assert.deepEqual(clean({ workspaceId, projectId: other, users: [], email: "private" }), { workspaceId: masked, projectId: project });
    assert.deepEqual(query(new URLSearchParams({ project: other, "token": "private", page: "2" })), { project, page: "2" });
    assert.throws(() => path(regular + workspaceId + "?token=private"), /outside/);
});
