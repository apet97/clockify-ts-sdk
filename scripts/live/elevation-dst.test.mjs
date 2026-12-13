import assert from "node:assert/strict";
import test from "node:test";

import { createClockifyClient } from "@apet97/clockify115-sdk/create-client";

import { createDstProbe } from "./elevation-dst.mjs";
import { elevationRoute, projectEvidence, roleNames } from "./elevation.mjs";
import { scopedRequestBody, workspaceOnlyFetch } from "./orchestrator.mjs";

function fixture(mode) {
    const { execute, beforeRequest } = createDstProbe();
    const workspaceId = "a".repeat(24);
    const workspace = { id: workspaceId, featureSubscriptionType: "TRIAL", workspaceSettings: {
        lockTimeEntries: null, automaticLock: null, forceDescription: false, forceTags: false, forceTasks: false, forceProjects: false,
    } };
    const actors = roleNames.map((role, i) => ({
        id: "b".repeat(23) + i, roles: role === "member" ? [] : [{ role: role === "owner" ? "WORKSPACE_OWN" : role.toUpperCase() }],
    }));
    const project = projectEvidence(workspaceId);
    const entries = new Map(), writes = [], rows = [];
    function send(role, actor) {
        return workspaceOnlyFetch(workspaceId, async (request) => {
            const { op, url } = elevationRoute(request, project.path);
            const dataSent = await scopedRequestBody(request, workspaceId);
            if (mode === "rewrite" && op.name === "timeEntries.create") dataSent.start = dataSent.end;
            const wire = { op, role, url, dataSent };
            beforeRequest(wire);
            const key = url.pathname.split("/").at(-1);
            const row = { status: 200 };
            rows.push(row);
            switch (op.name) {
                case "workspaces.get": return Response.json(workspace);
                case "webhooks.list": return Response.json({ workspaceWebhookCount: mode === "hook" ? 1 : 0, webhooks: [] });
                case "users.list": return Response.json(actors);
                case "timeEntries.create": {
                    writes.push(dataSent);
                    const { start, end, description } = dataSent;
                    const duration = start.includes("-03-") ? "PT2H" : "PT1H";
                    const id = String(writes.length).padStart(24, "0");
                    const item = { id, workspaceId, userId: actor.id, description, timeInterval: { start, end, duration } };
                    entries.set(id, item);
                    row.status = 201;
                    return Response.json(item, { status: 201 });
                }
                case "timeEntries.get": {
                    const item = structuredClone(entries.get(key));
                    if (mode === "normalized" && writes.length === 2) item.timeInterval.duration = "PT0S";
                    return Response.json(item);
                }
                case "timeEntries.delete":
                    assert.equal(entries.delete(key), true);
                    if (mode === "duplicate") beforeRequest(wire);
                    return new Response(null, { status: 204 });
                case "timeEntries.listForUser": return Response.json([...entries.values()]);
                default: throw new Error("unplanned_request");
            }
        });
    }
    const clients = Object.fromEntries(roleNames.map((role, i) => [role,
        createClockifyClient({ apiKey: "offline", fetch: send(role, actors[i]), retryPolicy: false, maxRetries: 0 }),
    ]));
    const run = () => execute({
        clients, workspaceId, workspace, prefix: "zz-sdk-test-20261213000000000-",
        calls: () => rows.length, last: () => rows.at(-1), mark() {},
    });
    return { run, writes, entries };
}

test("DST probe distinguishes the first and second 01:30 and verifies both elapsed hours", async () => {
    const { run, writes, entries } = fixture();
    assert.deepEqual(await run(), { confirmed: 12, refused: 8, roles: 4 });
    assert.equal(writes.length, 12);
    for (let i = 0; i < 12; i += 3) {
        const first = writes[i + 1], second = writes[i + 2];
        assert.equal(first.end, second.start);
        assert.equal(second.start, "2026-11-01T09:30:00.000Z");
        assert.equal(Date.parse(second.end) - Date.parse(first.start), 7_200_000);
    }
    assert.equal(entries.size, 0);
});

for (const [mode, count] of [["hook", 0], ["rewrite", 0], ["normalized", 2], ["duplicate", 1]]) {
    test("DST probe stops on " + mode + " and never leaves the affected entry", async () => {
        const { run, writes, entries } = fixture(mode);
        await assert.rejects(run);
        assert.equal(writes.length, count);
        assert.equal(entries.size, 0);
    });
}
