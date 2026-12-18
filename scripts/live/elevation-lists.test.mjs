import assert from "node:assert/strict";
import test from "node:test";

import { createClockifyClient } from "@apet97/clockify115-sdk/create-client";
import { startOfDayIn } from "@apet97/clockify115-sdk/dates";
import { operations } from "@apet97/clockify115-sdk/operations";

import { createListProbe } from "./elevation-lists.mjs";
import { elevationRoute, projectEvidence } from "./elevation.mjs";
import { scopedRequestBody, workspaceOnlyFetch } from "./orchestrator.mjs";

const workspaceId = "a".repeat(24);
const owner = "b".repeat(24);
const zone = "America/Los_Angeles";
const id = (prefix, index) => prefix + index.toString(16).padStart(24 - prefix.length, "0");
const minutes = [-30, 15, 450, 495, 1350, 1395, 1905, 1925];
const fixtureEntries = ["2025-01-15", "2025-07-16"].flatMap((day, dayIndex) => minutes.map((minute, index) => ({
    id: id("e" + dayIndex, index),
    timeInterval: { start: new Date(Date.parse(day + "T00:00:00Z") + minute * 60_000).toISOString().replace(".000Z", "Z") },
})));
const listPrefix = { "timeEntries.listForUser": "1", "projects.list": "2", "clients.list": "3", "tags.list": "4" };

function wallClock(bound) {
    const instant = Date.parse(bound);
    const day = new Date(instant).toISOString().slice(0, 10);
    return Date.parse(startOfDayIn(day, zone)) + instant - Date.parse(day + "T00:00:00Z");
}

function serve(mode, url, op) {
    const query = url.searchParams;
    if (op.name === "workspaces.get") return [200, { id: workspaceId, featureSubscriptionType: "TRIAL" }];
    if (op.name === "users.list") {
        const users = [{ id: "c".repeat(24), roles: [], settings: { timeZone: "UTC" } },
            { id: owner, roles: [{ role: "WORKSPACE_OWN" }], settings: { timeZone: zone } }];
        if (mode === "two-owners") users[0].roles = [{ role: "WORKSPACE_OWN" }];
        return [200, users, true];
    }
    if (query.has("start")) {
        const [start, end] = [query.get("start"), query.get("end")];
        if (![start, end].every((bound) => /(?:Z|[+-]\d\d:\d\d)$/.test(bound))) {
            if (mode === "zoneless-200") return [200, [], true];
            return mode === "zoneless-500" ? [500, { code: 500 }] : [400, { code: 501 }];
        }
        const rows = fixtureEntries.filter(({ timeInterval }) => Date.parse(timeInterval.start) >= wallClock(start) &&
            Date.parse(timeInterval.start) <= wallClock(end));
        return [200, mode === "as-given" ? fixtureEntries.filter(({ timeInterval }) => Date.parse(timeInterval.start) >=
            Date.parse(start) && Date.parse(timeInterval.start) <= Date.parse(end)) : rows, true];
    }
    const total = { few: 150, "full-last": 400 }[mode] ?? 205;
    const all = Array.from({ length: total }, (_, index) => ({ id: id(listPrefix[op.name], index) }));
    const size = Math.min(Number(query.get("page-size")), mode === "clamp" ? 200 : Infinity);
    const from = (Number(query.get("page")) - 1) * size;
    return [200, all.slice(from, from + size), from + size >= total];
}

function listSandbox(mode) {
    const { execute, beforeRequest } = createListProbe();
    const projection = projectEvidence(workspaceId);
    const rows = [];
    const sent = [];
    let marker = { case: "workspace" };
    const fetch = workspaceOnlyFetch(workspaceId, async (request) => {
        const { op, url, path } = elevationRoute(request, projection.path);
        const dataSent = await scopedRequestBody(request, workspaceId);
        beforeRequest({ op, role: "owner", url: new URL(url), dataSent: structuredClone(dataSent) });
        sent.push(new URL(url).searchParams);
        const row = { ...marker, role: "owner", operationId: op.operationId, action: op.name,
            request: { path, query: projection.query(url.searchParams) } };
        rows.push(row);
        const [status, value, lastPage] = serve(mode, url, op);
        row.status = status;
        row.response = status < 300 ? projection.clean(value) : { code: row.code = value.code };
        if (typeof lastPage === "boolean") row.lastPage = lastPage;
        return Response.json(value, { status, headers: typeof lastPage === "boolean" ? { "Last-Page": String(lastPage) } : {} });
    });
    const client = createClockifyClient({ apiKey: "mock", fetch, retryPolicy: false, maxRetries: 0 });
    const run = async () => {
        await client.workspaces.get({ workspaceId });
        return execute({ workspaceId, clients: { owner: client }, mark(name) { marker = { case: name }; }, last: () => rows.at(-1) });
    };
    return { run, rows, sent, beforeRequest };
}

test("the read-only list lane walks four lists, reads larger pages and keeps only row counts", async () => {
    const { run, rows } = listSandbox();
    const { sizes } = await run();
    for (const name of ["timeEntries.listForUser", "projects.list", "clients.list", "tags.list"]) {
        assert.deepEqual(sizes[name], { total: 205, 201: { rows: 201, lastPage: false }, 1000: { rows: 205, lastPage: true } });
    }
    const reads = rows.filter((row) => row.case?.startsWith("page-"));
    assert.deepEqual(reads.map((row) => [row.action, row.request.query.page, row.request.query["page-size"], row.observed]),
        ["timeEntries.listForUser", "projects.list", "clients.list", "tags.list"].flatMap((name) => [
            [name, "1", "200", "rows-200"], [name, "2", "200", "rows-5"],
            [name, "1", "201", "rows-201"], [name, "1", "1000", "rows-205-all"],
        ]));
    assert.ok(reads.every((row) => Object.keys(row.response).join() === "length"));
    assert.deepEqual(rows.slice(0, 2).map((row) => [row.action, row.status]), [["workspaces.get", 200], ["users.list", 200]]);
    assert.deepEqual(rows[1].response, { length: 2 });
    assert.doesNotMatch(JSON.stringify(rows), /(?<![0-9a-f])(?!0{12})[0-9a-f]{24}(?![0-9a-f])/);
});

test("a full last page ends the walk by its Last-Page header", async () => {
    const { run, rows } = listSandbox("full-last");
    const { sizes } = await run();
    assert.deepEqual(sizes["clients.list"], { total: 400, 201: { rows: 201, lastPage: false }, 1000: { rows: 400, lastPage: true } });
    assert.equal(rows.filter((row) => row.case === "page-walk-clients").length, 2);
});

test("a server that cuts the page to 200 is recorded, not corrected", async () => {
    const { sizes } = await listSandbox("clamp").run();
    assert.deepEqual(sizes["tags.list"], { total: 205, 201: { rows: 200, lastPage: false }, 1000: { rows: 200, lastPage: false } });
});

test("each window is compared with the bounds as given and as the wall clock of their UTC time", async () => {
    const { run, rows, sent } = listSandbox();
    assert.deepEqual((await run()).windows, {
        "2025-01-15Z": "wall-clock-of-utc", "2025-01-15+02:00": "wall-clock-of-utc", "2025-01-15-08:00": "wall-clock-of-utc",
        "2025-01-15": "http-400",
        "2025-07-16Z": "wall-clock-of-utc", "2025-07-16+02:00": "wall-clock-of-utc", "2025-07-16-07:00": "wall-clock-of-utc",
        "2025-07-16": "http-400",
    });
    const windows = rows.filter((row) => row.case === "bounds-window");
    assert.deepEqual(windows.slice(0, 3).map((row) => [row.request.query.start, row.request.query.end, row.response.starts]), [
        ["2025-01-15T00:00:00Z", "2025-01-15T23:59:59Z",
            ["2025-01-15T08:15:00Z", "2025-01-15T22:30:00Z", "2025-01-15T23:15:00Z", "2025-01-16T07:45:00Z"]],
        ["2025-01-15T00:00:00+02:00", "2025-01-15T23:59:59+02:00",
            ["2025-01-15T07:30:00Z", "2025-01-15T08:15:00Z", "2025-01-15T22:30:00Z", "2025-01-15T23:15:00Z"]],
        ["2025-01-15T00:00:00-08:00", "2025-01-15T23:59:59-08:00",
            ["2025-01-15T22:30:00Z", "2025-01-15T23:15:00Z", "2025-01-16T07:45:00Z", "2025-01-16T08:05:00Z"]],
    ]);
    const zoneless = rows.flatMap((row, index) => row.case === "bounds-zoneless"
        ? [[row.status, row.code, sent[index].get("start"), sent[index].get("end")]] : []);
    assert.deepEqual(zoneless, [[400, 501, "2025-01-15T00:00:00", "2025-01-15T23:59:59"],
        [400, 501, "2025-07-16T00:00:00", "2025-07-16T23:59:59"]]);
    assert.equal(rows.filter((row) => row.case === "bounds-reference").length, 2);
    assert.ok(rows.slice(1).every((row) => ["length", "starts", "code"].includes(Object.keys(row.response).join())));
});

test("bounds read as given are named as such", async () => {
    const { windows } = await listSandbox("as-given").run();
    assert.equal(windows["2025-01-15Z"], "as-given");
    assert.equal(windows["2025-01-15-08:00"], "as-given");
});

test("a zoneless window keeps its answer, and only a 400 counts as a refusal", async () => {
    const { windows } = await listSandbox("zoneless-200").run();
    assert.equal(windows["2025-01-15"], "accepted");
    await assert.rejects(listSandbox("zoneless-500").run(), (error) => error?.statusCode === 500);
});

test("an unconfirmed owner or too few rows stop the lane before it reads a larger page", async () => {
    for (const [mode, reason] of [["two-owners", /unconfirmed_list_owner/], ["few", /too_few_list_rows/]]) {
        const { run, rows } = listSandbox(mode);
        await assert.rejects(run(), reason);
        assert.ok(!rows.some((row) => row.request?.query?.["page-size"] === "201"));
    }
});

test("the lane refuses any write, other caller, other read or other query before it is sent", () => {
    const { beforeRequest } = createListProbe();
    const url = (query = "") => new URL("https://api.clockify.me/api/v1/workspaces/" + workspaceId + "/tags" + query);
    const wire = (role, name, query, dataSent) => ({ role, op: operations().get(name), url: url(query), dataSent });
    beforeRequest(wire("owner", "tags.list", "?page=1&page-size=201"));
    beforeRequest(wire("owner", "workspaces.get"));
    for (const [role, name, query, body] of [["owner", "tags.create", "", { name: "x" }], ["member", "tags.list", ""],
        ["owner", "webhooks.list", ""], ["owner", "approvals.list", ""], ["owner", "tags.list", "?name=x"],
        ["owner", "tags.list", "", {}], ["owner", "reports.detailed", ""]]) {
        assert.throws(() => beforeRequest(wire(role, name, query, body)), /unexpected_list_request/);
    }
});
