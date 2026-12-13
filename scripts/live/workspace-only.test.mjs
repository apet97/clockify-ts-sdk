import assert from "node:assert/strict";
import test from "node:test";

import { workspaceOnlyFetch } from "./orchestrator.mjs";

const id = "0".repeat(24);
const foreign = "1".repeat(24);
const api = "https://api.clockify.me/api/v1";
const reports = "https://reports.api.clockify.me/v1";
const root = api + "/workspaces/" + id;
const json = (value) => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(value) });

test("only scoped Clockify calls can reach the transport, with redirects disabled", async () => {
    const seen = [];
    const scoped = workspaceOnlyFetch(id, async (request) => {
        seen.push([request.url, request.redirect]);
        return new Response("ok");
    });
    const report = reports + "/workspaces/" + id + "/reports/summary";
    await scoped(root);
    await scoped(new Request(report, json({ workspaceId: id })));
    for (const url of [
        api + "/user", api + "/workspaces", api + "/workspaces/" + foreign,
        root + "a", root + "/workspaces/" + foreign, root + "/%2e%2e/" + foreign,
        root + "/%252e%252e/" + foreign, root + "?workspaceId=" + id + "&workspaceId=" + foreign,
        root.replace("https:", "http:"), root.replace("api.", "other."), root + "/settings#x",
    ]) await assert.rejects(scoped(url), /live_route_outside_workspace/);
    await assert.rejects(scoped(root, json({ data: [{ workspaceId: foreign }] })), /live_route_outside_workspace/);
    await assert.rejects(scoped(root, { method: "POST", body: "x" }), /live_route_outside_workspace/);
    assert.deepEqual(seen, [[root, "error"], [report, "error"]]);
});

test("the audit service accepts only the catalogued workspace search route", async () => {
    const base = "https://auditlog-api.api.clockify.me/v1/workspaces/" + id;
    const path = base + "/audit-log";
    const sent = [];
    const scoped = workspaceOnlyFetch(id, (request) => { sent.push(request.url); return new Response("[]"); });
    for (const url of [base, path + "/export", path.replace(id, foreign), path + "?workspaceId=" + foreign, base + "/users"]) {
        await assert.rejects(scoped(url, json({})), /live_route_outside_workspace/);
    }
    await assert.rejects(scoped(path), /live_route_outside_workspace/);
    await assert.rejects(scoped(path, json({ workspaceId: foreign })), /live_route_outside_workspace/);
    await scoped(path, json({ actions: ["CREATE_TAG"] }));
    assert.deepEqual(sent, [path]);
});
