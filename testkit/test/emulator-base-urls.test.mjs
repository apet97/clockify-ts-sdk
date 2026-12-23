// The SDK sends the reports and the audit log to hosts of their own, and a region has other base URLs again. The twin has to know each of them.
import assert from "node:assert/strict";
import test from "node:test";

import { createClockifyClient } from "@apet97/clockify115-sdk";
import { operations } from "@apet97/clockify115-sdk/operations";
import { emulateAddon } from "../addon.mjs";
import { createClockifyEmulator } from "../emulator.mjs";

const absent = "f".repeat(24);
const twins = () => [createClockifyEmulator({ rateLimit: false }), emulateAddon({ manifest: { key: "base-urls" }, rateLimit: false })];
const routings = [undefined, ...["eu", "us", "uk", "au", "developer"].map(profile => ({ profile })),
    { profile: "subdomain", region: "eu", subdomain: "acme" }];

test("both twins know the base URL of every operation in the SDK's catalogue", async () => {
    for (const local of twins()) {
        for (const { name, method, server, path } of operations().values()) {
            const url = server + path.replace("{workspaceId}", local.workspaceId).replace(/\{\w+\}/g, absent);
            await local.fetch(url, { method, ...(!["GET", "DELETE"].includes(method) && { body: "{}" }) });
            assert.equal(local.requests.at(-1).action, name, method + " " + url);
        }
    }
});

test("the SDK's client with nothing but the twin's fetch reaches every host, in every region", async () => {
    for (const routing of routings) {
        const local = createClockifyEmulator({ role: "member" }), { workspaceId } = local, where = JSON.stringify(routing) ?? "no region";
        const client = createClockifyClient({ apiKey: "offline", fetch: local.fetch, retryPolicy: false, ...(routing && { routing }) });
        await client.timeEntries.create({ workspaceId, body: { start: "2026-03-10T09:00:00Z", end: "2026-03-10T10:00:00Z", description: "Planning" } });
        const { totals } = await client.reports.summary({ workspaceId, dateRangeStart: "2026-03-10T00:00:00Z", dateRangeEnd: "2026-03-10T23:59:59.999Z",
            amountShown: "HIDE_AMOUNT", summaryFilter: { groups: ["PROJECT"] } });
        assert.deepEqual([totals[0].totalTime, totals[0].entriesCount], [3600, 1], where);
        assert.deepEqual((await client.sharedReports.list({ workspaceId })).reports, [], where);
        // The link of a shared report is the one report path without a workspace.
        await assert.rejects(client.sharedReports.view({ sharedReportId: absent }), where);
        // On the plan TRIAL Clockify answers a search of the audit log with 401 (capabilities-access-20261213044148188.json row 3).
        await assert.rejects(client.auditLogReport.search({ workspaceId, start: "2026-03-10T00:00:00Z", end: "2026-03-11T00:00:00Z",
            actions: ["CREATE_TAG"], authors: { authorIds: ["SYSTEM"], contains: "CONTAINS" }, page: 1, "page-size": 50 }), { statusCode: 401 }, where);
        assert.deepEqual(local.requests.map(({ action }) => action),
            ["timeEntries.create", "reports.summary", "sharedReports.list", "sharedReports.view", "auditLogReport.search"], where);
    }
});

test("a path that starts with no base URL of Clockify gets a 501 in both twins that says so and names the right start", async () => {
    for (const local of twins()) {
        const workspace = "/workspaces/" + local.workspaceId;
        const cases = [
            ["https://api.clockify.me/v1" + workspace + "/tags", "GET", "tags.list", "/api/v1"],
            ["https://api.clockify.me/api" + workspace + "/tags", "GET", "tags.list", "/api/v1"],
            ["https://euc1.clockify.me/report/v1/user", "GET", "users.getCurrentUser", "/api/v1"],
            ["https://euc1.clockify.me/report" + workspace + "/reports/summary", "POST", "reports.summary", "/v1 or /report/v1"],
            ["https://euc1.clockify.me/report/v1" + workspace + "/audit-log", "POST", "auditLogReport.search", "/v1"],
            // A client whose base URL is given twice. Only one of the two may be cut off.
            ["https://api.clockify.me/api/v1/api/v1" + workspace + "/tags", "GET", "tags.list", "/api/v1"],
            ["https://api.clockify.me/api/v1/v1" + workspace + "/reports/summary", "POST", "reports.summary", "/v1 or /report/v1"],
            ["https://api.clockify.me/api/v1/v1" + workspace + "/audit-log", "POST", "auditLogReport.search", "/v1"],
            ["https://api.clockify.me/api/v1/report/v1" + workspace + "/reports/summary", "POST", "reports.summary", "/v1 or /report/v1"],
        ];
        for (const [url, method, operation, base] of cases) {
            const response = await local.fetch(url, { method }), { message } = await response.json(), { pathname } = new URL(url);
            assert.equal(response.status, 501, url);
            assert.equal(message, `No base URL of Clockify explains the start of ${method} ${pathname}. The base URL of ${operation} ends in ${base}.`);
        }
        const nowhere = await local.fetch("https://api.clockify.me/v1" + workspace + "/nonexistent");
        assert.match((await nowhere.json()).message, /^No operation of the Clockify API matches GET \/v1\/workspaces\/\w+\/nonexistent\.$/);
    }
});

test("a request to a host of Clockify that does not have the operation gets a 501 in both twins that names the right base URL", async () => {
    const reports = "https://reports.api.clockify.me/v1, or /report/v1 on the host of a region or a subdomain";
    const main = "https://api.clockify.me/api/v1, or /api/v1 on the host of a region or a subdomain";
    const cases = [
        ["https://api.clockify.me/api/v1", "/reports/summary", "POST", "reports.summary", reports],
        ["https://api.clockify.me/v1", "/reports/summary", "POST", "reports.summary", reports],
        ["https://api.clockify.me/report/v1", "/reports/detailed", "POST", "reports.detailed", reports],
        ["https://reports.api.clockify.me/report/v1", "/shared-reports", "GET", "sharedReports.list", reports],
        ["https://developer.clockify.me/api/v1", "/reports/summary", "POST", "reports.summary", reports],
        ["https://euc1.clockify.me/v1", "/reports/weekly", "POST", "reports.weekly", reports],
        ["https://api.clockify.me/api/v1", "/audit-log", "POST", "auditLogReport.search", "https://auditlog-api.api.clockify.me/v1"],
        ["https://reports.api.clockify.me/api/v1", "/tags", "GET", "tags.list", main],
    ];
    for (const local of twins()) {
        for (const [base, path, method, operation, right] of cases) {
            const response = await local.fetch(`${base}/workspaces/${local.workspaceId}${path}`, { method, ...(method === "POST" && { body: "{}" }) });
            assert.equal(response.status, 501, base + path);
            assert.equal((await response.json()).message, `Clockify does not have ${operation} at ${base}. Its base URL is ${right}.`);
        }
    }
});

test("one local address takes every operation behind /api/v1", async () => {
    const local = createClockifyEmulator({ rateLimit: false }), url = await local.listen();
    try {
        const response = await fetch(`${url}/workspaces/${local.workspaceId}/reports/summary`, { method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ dateRangeStart: "2026-03-10T00:00:00Z", dateRangeEnd: "2026-03-10T23:59:59Z", summaryFilter: { groups: ["PROJECT"] } }) });
        assert.equal(response.status, 200);
    } finally {
        await local.close();
    }
});

test("the token exchange answers only behind the two addresses that are recorded", async () => {
    // addon-user-tokens.json: a token behind /api/addon, a 404 behind /api/v1/addon. No recording shows /api/v1/api/addon.
    const local = emulateAddon({ manifest: { key: "base-urls" } }), headers = { "X-Addon-Token": local.authToken };
    for (const [start, status] of [["/api", 200], ["/api/v1", 404], ["/api/v1/api", 501], ["/v1/api", 501]]) {
        const url = `https://api.clockify.me${start}/addon/user/${local.userId}/token`;
        assert.equal((await local.fetch(url, { method: "POST", headers })).status, status, url);
    }
});
