import assert from "node:assert/strict";
import test from "node:test";

import { createClockifyClient } from "@apet97/clockify115-sdk/create-client";
import { isExactWeeklyRange } from "@apet97/clockify115-sdk/dates";

import { probeManagerVisibility } from "./capability-manager.mjs";
import { createProbe } from "./capability-sweep.mjs";
import { elevationRoute, projectEvidence, roleNames } from "./elevation.mjs";
import { scopedRequestBody, workspaceOnlyFetch } from "./orchestrator.mjs";

function sandbox(visibility, mode) {
    let serial = 0, pending, guard, project, entry;
    const id = () => (++serial).toString(16).padStart(24, "f");
    const workspaceId = id();
    const ids = Object.fromEntries(roleNames.map((role) => [role, id()]));
    const users = roleNames.map((role) => ({ id: ids[role], name: role, roles: role === "member" ? [] :
        [{ role: role === "owner" ? "WORKSPACE_OWN" : role.toUpperCase() }] }));
    const workspace = { id: workspaceId, featureSubscriptionType: "TRIAL", workspaceSettings: {
        lockTimeEntries: null, automaticLock: null, timeTrackingMode: "DEFAULT", onlyAdminsSeeAllTimeEntries: false,
        forceProjects: mode === "required", forceTasks: false, forceTags: false, forceDescription: true,
    } };
    const projection = projectEvidence(workspaceId, { reports: true });
    const rows = [];
    const transport = (role) => workspaceOnlyFetch(workspaceId, async (request) => {
        const { op, url } = elevationRoute(request, projection.path);
        const body = await scopedRequestBody(request, workspaceId);
        const wire = { role, op, url: new URL(url), dataSent: structuredClone(body) };
        if (mode === "wrong-body" && op.name === "reports.detailed" && project) wire.dataSent.users.ids.push(ids.member);
        if (mode === "wrong-path" && op.name === "timeEntries.get" && role !== "owner") wire.url.pathname += "/" + ids.member;
        guard(wire);
        assert.notEqual(role, "member");
        if (role !== "owner") assert.equal(op.effect, "read");
        const row = { ...pending, role, action: op.name, operationId: op.operationId };
        rows.push(row);
        const reply = (data, status = 200) => {
            row.status = status;
            row.response = projection.clean(data);
            return status === 204 ? new Response(null, { status }) : Response.json(data, { status });
        };
        const terminal = url.pathname.split("/").at(-1);
        switch (op.name) {
            case "webhooks.list": return reply({ webhooks: [], workspaceWebhookCount: 0 });
            case "workspaces.get": return reply(workspace);
            case "users.findUserTeamManagers":
                assert.ok(url.pathname.includes(ids.owner));
                return reply([]);
            case "memberProfiles.get":
                assert.equal(terminal, ids.owner);
                return reply({ name: "owner", userId: mode === "wrong-profile" ? ids.member : ids.owner });
            case "holidays.listInPeriod":
                assert.equal(url.searchParams.get("assigned-to"), ids.owner);
                return reply([]);
            case "scheduling.getUserCapacity":
                assert.ok(url.pathname.includes(ids.owner));
                return reply({ userId: ids.owner });
            case "projects.create":
                project = { ...body, workspaceId, id: id(), public: body.isPublic, archived: false, duration: "PT0S", memberships: [] };
                return reply(project, 201);
            case "projects.get":
                assert.equal(terminal, project.id);
                return reply(project);
            case "projects.update":
                assert.equal(terminal, project.id);
                assert.equal(entry, undefined);
                return reply(Object.assign(project, body));
            case "projects.delete":
                assert.equal(terminal, project.id);
                assert.equal(project.archived, true);
                project = undefined;
                return reply(null, 204);
            case "timeEntries.create":
                assert.equal(entry, undefined);
                assert.equal(body.projectId, project?.id);
                entry = { id: id(), workspaceId, userId: ids.owner, description: body.description,
                    projectId: body.projectId ?? null, isLocked: false, billable: false, timeInterval: { start: body.start, end: body.end } };
                return reply(entry, 201);
            case "timeEntries.delete":
                assert.equal(terminal, entry.id);
                entry = undefined;
                return reply(null, 204);
            case "timeEntries.get":
                assert.equal(terminal, entry.id);
                return reply(entry);
            case "timeEntries.getMultipleTimeEntries":
                assert.deepEqual(body.timeEntryIds, [entry.id]);
                return reply([entry]);
            case "timeEntries.listForUser":
                assert.ok(url.pathname.includes(ids.owner));
                assert.equal(url.searchParams.get("description"), entry.description);
                return reply(mode === "hidden" && !project ? [] : [entry]);
        }
        assert.ok(op.name.startsWith("reports."));
        assert.deepEqual(body.users.ids, [ids.owner]);
        assert.equal(body.description, entry.description);
        assert.equal(body.projects?.ids[0], project?.id);
        const weekly = op.name === "reports.weekly";
        if (weekly) assert.ok(isExactWeeklyRange(body.dateRangeStart, body.dateRangeEnd));
        if (mode === "hidden" && !project) return reply({ totals: [] });
        if (mode === "hidden" && project) return reply({ code: 101 }, 403);
        const link = project?.id ?? null;
        return reply({ totals: [{ totalTime: 60, entriesCount: 1 }], timeentries: [{ ...entry, _id: entry.id }],
            groupOne: [{ _id: weekly ? ids.owner : link, duration: 60,
                children: [{ _id: weekly || !link ? link : ids.owner, duration: 60 }] }] });
    });
    const clients = Object.fromEntries(roleNames.map((role) => [role, createClockifyClient({
        apiKey: "synthetic", fetch: transport(role), retryPolicy: false, maxRetries: 0,
    })]));
    const ctx = { clients, workspace, workspaceId, users, ids, managerEntryVisibility: visibility, kiosk: false,
        prefix: "zz-sdk-test-20261213090909000-", calls: () => rows.length, last: () => rows.at(-1),
        mark(name, extra) { pending = { case: name, ...extra }; }, setGuard(value) { guard = value; } };
    ctx.probe = createProbe(ctx);
    return { run: (state = visibility) => probeManagerVisibility(ctx, state), rows, clean() {
        assert.equal(project, undefined);
        assert.equal(entry, undefined);
        assert.equal(guard, undefined);
        assert.doesNotMatch(JSON.stringify(rows), /f{18}/);
    } };
}

test("explicit manager visibility survives an unrestricted member setting on every other-user read", async () => {
    for (const state of ["all", "public", "own"]) {
        const { rows, run, clean } = sandbox(state);
        assert.deepEqual(await run(), { probes: 68, unconfirmed: 0 });
        clean();
        const probes = rows.filter((r) => r.case === "probe");
        assert.equal(probes.length, 68);
        assert.ok(probes.every((r) => r.entity.subject === "other" && r.entity.managerEntryVisibility === state));
        for (const actor of ["team_manager", "project_manager"]) {
            const actorCalls = probes.filter((r) => r.role === actor);
            assert.equal(actorCalls.length, 34);
            for (const project of [true, false]) for (const name of ["summary", "weekly", "detailed"]) {
                const reports = actorCalls.filter((r) => r.action === "reports." + name && Boolean(r.entity.project) === project);
                assert.deepEqual(reports.map((r) => r.entity.measure), ["HIDE_AMOUNT", "EARNED", "COST", "PROFIT"]);
            }
            assert.equal(actorCalls.filter((r) => r.response === null).length, 4);
        }
    }
});

test("empty entry lists, hidden reports and mismatched profiles stay unconfirmed", async () => {
    for (const [mode, count] of [["hidden", 26], ["wrong-profile", 2]]) {
        const { rows, run, clean } = sandbox("public", mode);
        assert.equal((await run()).unconfirmed, count);
        clean();
        const hidden = rows.filter((r) => r.case === "core-unconfirmed");
        assert.equal(hidden.length, count);
        assert.ok(hidden.every((r) => r.observed === "fixture-not-visible" && r.response === null && r.status === 200));
        if (mode === "hidden") assert.equal(rows.filter((r) => r.status === 403 && r.case === "probe").length, 24);
    }
});

test("incompatible settings and changes on the final wire block the manager request", async () => {
    for (const mode of ["required", "wrong-body", "wrong-path", "different-toggle"]) {
        const { rows, run, clean } = sandbox("all", mode);
        await assert.rejects(run(mode === "different-toggle" ? "public" : "all"), /unexpected_manager_(request|profile)/);
        if (["required", "different-toggle"].includes(mode)) assert.equal(rows.length, 0);
        clean();
    }
});
