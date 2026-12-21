import assert from "node:assert/strict";
import test from "node:test";
import { importRow, pageSummary } from "./reads-import.mjs";
import { matchesSharedView } from "../model/recorded-path.mjs";

const ws = "69bda6b317a0c5babe34b4ff";
const row = (host, status, body) => ({ op: "getWorkspacesWorkspaceIdTagsTagId", role: "member", note: "",
    request: { method: "GET", path: "/v1/workspaces/{workspaceId}/tags/6a0000000000000000000001", host, body: null },
    response: { status, body: JSON.stringify(body) } });

test("only developer-host answers import; text is masked and nulls are kept", () => {
    assert.equal(importRow(row("api.clockify.me", 401, { message: "Api key does not exist", code: 4003 }), ws), null);
    const imported = importRow(row("developer.clockify.me", 200, { id: "6a0000000000000000000001", name: "secret", color: null, archived: false }), ws);
    assert.equal(imported.path, "/workspaces/{workspaceId}/tags/{tagId}");
    assert.equal(imported.request.path, `/workspaces/${ws}/tags/6a0000000000000000000001`);
    assert.deepEqual(imported.response, { id: "6a0000000000000000000001", name: "redacted", color: null, archived: false });
    const email = row("developer.clockify.me", 200, [{ id: "6a0000000000000000000002", email: "person@example.com" }]);
    email.op = "getWorkspacesWorkspaceIdTags";
    email.request.path = "/v1/workspaces/{workspaceId}/tags?name=person@example.com&page-size=50&archived=false";
    const masked = importRow(email, ws);
    assert.deepEqual(masked.request.query, { name: "redacted", "page-size": "50", archived: "false" });
    assert.deepEqual(masked.response, [{ id: "6a0000000000000000000002", email: "redacted" }]);
    // Effect workers store the body as an object; the route, not the worker's op name, decides the operation.
    const parsed = row("developer.clockify.me", 201, null);
    parsed.op = "alias";
    parsed.response.body = { id: "6a0000000000000000000001", color: null };
    assert.deepEqual(importRow(parsed, ws).response, { id: "6a0000000000000000000001", color: null });
    assert.equal(importRow(parsed, ws).operationId, "getWorkspacesWorkspaceIdTagsTagId");
    const audit = row("developer.clockify.me", 405, {});
    audit.request = { method: "POST", path: "/workspaces/{workspaceId}/audit-log", body: {} };
    assert.equal(importRow(audit, ws), null);
    const hostless = row(undefined, 200, {});
    hostless.request.path = "/api" + hostless.request.path;
    assert.equal(importRow(hostless, ws).path, "/workspaces/{workspaceId}/tags/{tagId}");
    const named = row("developer.clockify.me", 403, { code: 403 });
    named.request.path = "/api/v1/workspaces/{workspaceId}/tags/{tagId}";
    assert.match(importRow(named, ws).request.path, /^\/workspaces\/69bda6b317a0c5babe34b4ff\/tags\/fff\d{21}$/);
});

test("the shared report view imports from the reports host, and --paging keeps the page summary", () => {
    const shared = { op: "getSharedReportsSharedReportId", role: "member", note: "detailed",
        request: { method: "GET", path: "/report/v1/shared-reports/{sharedReportId}?exportType=JSON&page=1&pageSize=50", host: "developer.clockify.me", body: null },
        response: { status: 200, body: JSON.stringify({ totals: [{ _id: "" }], timeentries: [{ _id: "6a0000000000000000000003", projectId: null }] }) } };
    const imported = importRow(shared, ws);
    assert.equal(imported.path, "/shared-reports/{sharedReportId}");
    assert.match(imported.request.path, /^\/shared-reports\/fff\d{21}$/);
    assert.deepEqual(imported.request.query, { exportType: "JSON", page: "1", pageSize: "50" });
    assert.equal(imported.response.timeentries[0].projectId, null);
    assert.deepEqual(importRow(shared, ws, { paging: true }).response, { count: 1, firstId: "6a0000000000000000000003" });
    assert.deepEqual(pageSummary({ totals: {}, expenses: [{ id: "a" }, { id: "b" }] }), { count: 2, firstId: "a" });
    assert.equal(pageSummary({ totals: {} }), null);
    assert.equal(matchesSharedView("/shared-reports/{sharedReportId}", "/shared-reports/000000000000000000000026"), true);
    assert.equal(matchesSharedView("/shared-reports/{sharedReportId}", "/shared-reports/6a0000000000000000000003"), false);
    assert.equal(matchesSharedView("/workspaces/{workspaceId}/shared-reports", "/shared-reports/000000000000000000000026"), false);
});
