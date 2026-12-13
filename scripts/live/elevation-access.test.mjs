import assert from "node:assert/strict";
import test from "node:test";

import { createClockifyClient } from "@apet97/clockify115-sdk/create-client";

import { elevationRoute, projectEvidence, roleNames } from "./elevation.mjs";
import { createOtherAccessProbe, otherAccessOptions } from "./elevation-access.mjs";
import { scopedRequestBody, workspaceOnlyFetch } from "./orchestrator.mjs";

const workspaceId = "a".repeat(24);
const prefix = "zz-sdk-test-20261213123456000-";
const projectId = "d".repeat(24);
const users = roleNames.map((role, index) => ({
    id: "b".repeat(23) + index, name: "Synthetic actor " + index, status: "ACTIVE",
    roles: role === "member" ? [] : [{ role: role === "owner" ? "WORKSPACE_OWN" : role.toUpperCase() }],
}));
const extra = { ...users[3], id: "e".repeat(24), name: "Unrelated member" };
const other = (role) => role === "owner" ? users[3] : users[0];
const denied = (name, role) => ["memberProfiles.get", "users.findUserTeamManagers"].includes(name) && role !== "owner";
const settings = {
    forceProjects: false, forceTasks: false, forceDescription: false, forceTags: false,
    lockTimeEntries: null, automaticLock: null,
};

// The extra member makes role-based guessing ambiguous. Only a role's own POST
// can establish its identity. Use the generated client and an in-memory transport.
function sandbox(mode, tamper, visibility, publicEntry = false) {
    const verify = mode === "verify";
    const { execute, beforeRequest } = createOtherAccessProbe(verify, visibility, publicEntry);
    const workspace = { id: workspaceId, featureSubscriptionType: "TRIAL", workspaceSettings: { ...settings } };
    if (mode === "restricted") workspace.workspaceSettings.onlyAdminsSeeAllTimeEntries = true;
    const project = projectEvidence(workspaceId, { reports: true });
    const entries = new Map(), rows = [], predictions = [];
    let marker, fixture;
    const send = (role, actor) => workspaceOnlyFetch(workspaceId, async (request) => {
        const { op, url, path } = elevationRoute(request, project.path);
        const body = await scopedRequestBody(request, workspaceId);
        const wire = { op, role, url: new URL(url), dataSent: structuredClone(body) };
        if (marker.case === "other-attempt" || publicEntry) tamper?.(wire);
        beforeRequest(wire);
        if (mode === "retry" && marker.case === "other-attempt") beforeRequest(wire);
        const row = {
            ...marker, role, operationId: op.operationId, action: op.name,
            request: { path, query: project.query(url.searchParams), body: project.clean(body) },
        };
        rows.push(row);
        const respond = (data, status = 200) => {
            row.status = status;
            row.response = project.clean(data);
            return data === null ? new Response(null, { status }) : Response.json(data, { status });
        };
        const segments = url.pathname.split("/");
        const id = segments.at(-1);
        if (op.name === "webhooks.list") return respond({ webhooks: [], workspaceWebhookCount: mode === "listener" ? 1 : 0 });
        if (op.name === "users.list") return respond([mode === "ambiguous" ? { ...extra, roles: users[0].roles } : extra, ...users]);
        if (op.name === "workspaces.get") return respond(mode === "changed"
            ? { ...workspace, workspaceSettings: { ...settings, forceTags: true } } : workspace);
        if (op.name.startsWith("projects.") || op.name === "tasks.list" || op.name === "timeEntries.listInProgress") {
            assert.equal(publicEntry, true);
            assert.equal(role, "owner");
            const name = prefix + "other-project";
            if (op.name === "projects.list") {
                assert.equal(url.searchParams.get("name"), name);
                assert.equal(url.searchParams.get("page-size"), "1");
                return respond((fixture || mode === "existing") && url.searchParams.get("archived") === "true" ? [{ name }] : []);
            }
            if (op.name === "projects.create") {
                assert.deepEqual(body, { name, isPublic: true, billable: false });
                fixture = {
                    id: mode === "collision" ? users[0].id : projectId, name, workspaceId, public: true, archived: false,
                    template: false, duration: "PT0S", billable: false, clientId: "",
                    memberships: [{ userId: users[0].id, membershipStatus: "ACTIVE" }],
                };
                return respond(fixture, 201);
            }
            assert.ok(fixture);
            if (op.name === "timeEntries.listInProgress") {
                row.lastPage = true;
                return respond(mode === "running" ? [{ projectId }] : []);
            }
            if (op.name === "tasks.list") {
                assert.equal(segments.at(-2), projectId);
                return respond(mode === "task" ? [{ projectId }] : []);
            }
            assert.equal(id, projectId);
            if (op.name === "projects.get") {
                if (mode === "linked") return respond({ ...fixture, clientId: extra.id });
                return respond({ ...fixture, duration: entries.size || mode === "used" ? "PT4M" : "PT0S" });
            }
            assert.equal(entries.size, 0);
            if (op.name === "projects.update") {
                assert.deepEqual(body, { name, archived: true, isPublic: true });
                fixture.archived = true;
                return respond(mode === "archive" ? { ...fixture, id: extra.id } : fixture);
            }
            assert.equal(op.name, "projects.delete");
            assert.equal(fixture.archived, true);
            const removed = fixture;
            if (mode !== "project-retained") fixture = undefined;
            return respond(removed);
        }
        if (op.name === "timeEntries.create") {
            assert.equal(body.description, prefix + "other-" + role.replace("_", "-"));
            if (publicEntry) {
                assert.equal(body.projectId, projectId);
                assert.equal(body.billable, false);
                assert.equal(fixture.archived, false);
            }
            const entry = {
                id: "c".repeat(23) + entries.size, workspaceId, userId: mode === "duplicate" ? users[0].id : actor.id,
                description: body.description, timeInterval: { start: body.start, end: body.end, duration: "PT1M" },
                isLocked: false, projectId: body.projectId ?? null, taskId: null, billable: false,
            };
            entries.set(entry.id, entry);
            return respond(entry, 201);
        }
        if (marker.case === "other-cleanup") {
            assert.equal(role, "owner");
            if (op.name === "timeEntries.get") return respond(entries.get(id));
            if (op.name === "timeEntries.delete") {
                assert.ok(entries.has(id));
                if (mode !== "retained") entries.delete(id);
                return respond(null);
            }
            assert.equal(op.name, "timeEntries.listForUser");
            return respond([...entries.values()].filter((e) =>
                e.userId === segments.at(-2) && e.description === url.searchParams.get("description")));
        }
        assert.equal(marker.case, "other-attempt");
        assert.equal(op.effect, "read");
        const user = other(role);
        const entry = [...entries.values()].find((item) => item.userId === user.id);
        assert.ok(entry);
        assert.notEqual(actor.id, entry.userId);
        if (mode === "denied" && role === "member") return respond({ code: 501 }, 403);
        switch (op.name) {
            case "memberProfiles.get":
            case "users.findUserTeamManagers":
                assert.equal(op.name === "memberProfiles.get" ? id : segments.at(-2), user.id);
                if (denied(op.name, role)) return respond({ code: 501 }, 403);
                return respond(op.name === "memberProfiles.get" ? { name: user.name, email: "hidden@example.invalid" } : []);
            case "holidays.listInPeriod":
                assert.equal(url.searchParams.get("assigned-to"), user.id);
                return respond([]);
            case "scheduling.getUserCapacity":
                assert.equal(segments.at(-2), user.id);
                return respond(null);
            case "timeEntries.listForUser":
                assert.equal(segments.at(-2), user.id);
                assert.equal(url.searchParams.get("description"), entry.description);
                if (publicEntry) assert.equal(url.searchParams.get("project"), projectId);
                if (mode === "misdirected") return respond([{ ...entry, projectId: extra.id }]);
                return respond(mode === "sparse" ? [] : [entry]);
            case "timeEntries.get":
                assert.equal(id, entry.id);
                if (mode === "misdirected") return respond({ ...entry, timeInterval: { ...entry.timeInterval, duration: "PT2M" } });
                return mode === "not-found" ? respond({ code: 501 }, 404) : respond(entry);
            case "timeEntries.getMultipleTimeEntries":
                assert.deepEqual(body, { timeEntryIds: [entry.id] });
                if (mode === "misdirected") return respond([{ ...entry, userId: actor.id }]);
                return respond([entry]);
            default: {
                assert.ok(["reports.summary", "reports.detailed", "reports.weekly"].includes(op.name));
                assert.deepEqual(body.users, { ids: [user.id], contains: "CONTAINS", status: "ALL" });
                assert.equal(body.amountShown, "HIDE_AMOUNT");
                assert.equal(body.description, entry.description);
                if (publicEntry) assert.deepEqual(body.projects, { ids: [projectId], contains: "CONTAINS" });
                const totals = [{ totalTime: 60, entriesCount: 1, totalBillableTime: 0, amounts: [] }];
                if (op.name === "reports.detailed") return respond({ totals, timeentries: [{
                    _id: entry.id, description: entry.description, userId: mode === "sparse" ? actor.id : user.id,
                    projectId: entry.projectId, billable: false, isLocked: false,
                    timeInterval: { ...entry.timeInterval, duration: 60, ...(mode === "misdirected" && { start: body.dateRangeStart }) },
                }] });
                if (publicEntry) {
                    if (op.name === "reports.summary") {
                        assert.deepEqual(body.summaryFilter.groups, ["PROJECT", "USER"]);
                        const children = [{ _id: mode === "misdirected" ? actor.id : user.id, duration: 60 }];
                        return respond({ totals, groupOne: [{ duration: 60, _id: projectId, children }] });
                    }
                    const days = [{ date: mode === "misdirected" ? "2026-11-11" : "2026-11-12", duration: 60 }];
                    const children = [{ _id: projectId, duration: 60, days }];
                    return respond({ totals, totalsByDay: days, groupOne: [{ duration: 60, _id: user.id, days, children }] });
                }
                return respond({ totals, groupOne: [{ duration: 60, _id: op.name === "reports.summary" ? null : user.id }] });
            }
        }
    });
    const clients = Object.fromEntries(roleNames.map((role, i) => {
        const client = createClockifyClient({ apiKey: "mock", fetch: send(role, users[i]), retryPolicy: false, maxRetries: 0 });
        if (!verify) return [role, client];
        return [role, { workspace: (id) => new Proxy(client.workspace(id), {
            get(target, key) {
                if (key !== "can") return target[key];
                return (name, context) => {
                    assert.equal(context.userId, users[i].id);
                    assert.equal(context.entity.userId, other(role).id);
                    predictions.push(name);
                    return { status: denied(name, role) ? "restricted" : "supported" };
                };
            },
        }) }];
    }));
    const run = () => execute({
        workspaceId, workspace, prefix, clients, project: project.clean,
        mark(name, more = {}) { marker = { case: name, ...more }; },
        calls: () => rows.length, last: () => rows.at(-1),
    });
    const clean = () => {
        assert.equal(entries.size, 0);
        assert.equal(fixture, undefined);
        assert.ok(!/hidden@example|Synthetic actor|Unrelated member|[abcde]{23}/.test(JSON.stringify(rows)));
    };
    return { rows, run, clean, predictions };
}

test("other-user reads bind all four actors, retain the target in the tape and never fall back after refusal", async () => {
    const { run, rows, clean } = sandbox();
    assert.deepEqual(await run(), { supported: 34, restricted: 6, unknown: 0, mismatches: 0 });
    for (const role of roleNames) {
        const probes = rows.filter((r) => r.case === "probe" && r.role === role);
        assert.equal(probes.length, 10);
        assert.equal(new Set(probes.map((row) => row.action)).size, 10);
        assert.ok(probes.every((r) => r.entity.subject === "other"));
        const target = rows.find((row) => row.case === "other-identity" && row.role === (role === "owner" ? "member" : "owner"));
        const read = (name) => probes.find((row) => row.action === name);
        assert.equal(read("holidays.listInPeriod").request.query["assigned-to"], target.response.userId);
        assert.deepEqual(read("timeEntries.getMultipleTimeEntries").request.body.timeEntryIds, [target.response.id]);
        assert.equal(read("scheduling.getUserCapacity").observed, "empty-body");
        for (const row of probes.filter((r) => r.action.startsWith("reports."))) {
            assert.equal(row.entity.measure, "HIDE_AMOUNT");
            assert.deepEqual(row.request.body.users.ids, [target.response.userId]);
        }
    }
    assert.equal(rows.filter((row) => row.action === "timeEntries.delete").length, 4);
    clean();
});

test("manager scope is required for restricted visibility and retained only on manager observations", async () => {
    assert.throws(() => createOtherAccessProbe(false, "anyone"), /unexpected_manager_visibility/);
    await assert.rejects(sandbox("restricted").run(), /unconfirmed_manager_visibility/);
    for (const value of ["all", "public", "own"]) {
        const { run, rows, clean } = sandbox("restricted", undefined, value);
        await run();
        const probes = rows.filter((r) => r.case === "probe");
        assert.equal(probes.length, 40);
        for (const row of probes) assert.equal(row.entity.managerEntryVisibility,
            row.role.endsWith("_manager") ? value : undefined);
        clean();
    }
});

test("other-user verification compares real actor and subject IDs without creating new training rows", async () => {
    const { run, rows, clean, predictions } = sandbox("verify");
    assert.equal((await run()).mismatches, 0);
    assert.equal(predictions.length, 40);
    assert.equal(rows.filter((r) => r.case === "other-verified").length, 40);
    assert.ok(rows.every((r) => r.case !== "probe"));
    clean();
});

test("missing entries, misdirected report rows and 404 responses stay unknown", async () => {
    for (const mode of ["sparse", "not-found"]) {
        const { run, rows, clean } = sandbox(mode);
        const unknown = mode === "sparse" ? 8 : 4;
        assert.equal((await run()).unknown, unknown);
        assert.equal(rows.filter((r) => r.case === "other-attempt").length, unknown);
        clean();
    }
});

test("a changed target, unexpected reader, expanded batch, revealed amount or repeated request is rejected before dispatch", async () => {
    for (const tamper of [
        (wire) => { wire.role = "member"; },
        (wire) => { if (wire.op.name === "holidays.listInPeriod") wire.url.searchParams.set("assigned-to", extra.id); },
        (wire) => { if (wire.op.name === "timeEntries.getMultipleTimeEntries") wire.dataSent.timeEntryIds.push(extra.id); },
        (wire) => { if (wire.op.name === "reports.weekly") wire.dataSent.amountShown = "EARNED"; },
        undefined,
    ]) {
        const { run, rows, clean } = sandbox(tamper ? undefined : "retry", tamper);
        await assert.rejects(run(), /unexpected_other_request/);
        assert.ok(rows.every((r) => r.case !== "probe"));
        clean();
    }
});

test("unverified identity, listeners, settings changes and retained entries withhold the entire run", async () => {
    for (const mode of ["duplicate", "listener", "changed", "retained"]) {
        const { run, rows, clean } = sandbox(mode);
        await assert.rejects(run());
        assert.ok(rows.every((r) => r.case !== "probe"));
        if (mode === "listener" || mode === "duplicate") assert.ok(rows.every((r) => r.case !== "other-attempt"));
        if (mode !== "retained") clean();
    }
});

test("public entries measure just six reads per actor and bind each to the verified project", async () => {
    for (const visibility of [undefined, "public", "own", "all"]) {
        const { run, rows, clean } = sandbox(visibility && "restricted", undefined, visibility, true);
        assert.deepEqual(await run(), { supported: 24, restricted: 0, unknown: 0, mismatches: 0 });
        const id = rows.find((r) => r.action === "projects.create").response.id;
        assert.equal(rows.filter((r) => r.action === "timeEntries.create" && r.response.projectId === id).length, 4);
        for (const role of roleNames) {
            const probes = rows.filter((r) => r.case === "probe" && r.role === role);
            assert.deepEqual(probes.map((r) => r.action), [
                "timeEntries.listForUser", "timeEntries.get", "timeEntries.getMultipleTimeEntries",
                "reports.summary", "reports.detailed", "reports.weekly",
            ]);
            const target = rows.find((r) => r.case === "other-identity" && r.role === (role === "owner" ? "member" : "owner")).response;
            assert.equal(probes[0].request.query.project, id);
            assert.equal(probes[1].request.path.split("/").at(-1), target.id);
            assert.deepEqual(probes[2].request.body.timeEntryIds, [target.id]);
            for (const row of probes) {
                const report = row.action.startsWith("reports.");
                assert.deepEqual(row.entity, {
                    subject: "other", project: true, visibility: "public", archived: false,
                    ...(report && { measure: "HIDE_AMOUNT" }),
                    ...(row.action.startsWith("timeEntries.get") && { locked: false, approved: false }),
                    ...(role.endsWith("_manager") && visibility && { managerEntryVisibility: visibility }),
                });
                if (report) {
                    assert.deepEqual(row.request.body.projects.ids, [id]);
                    assert.deepEqual(row.request.body.users.ids, [target.userId]);
                    assert.equal(row.request.body.description, target.description);
                }
            }
        }
        assert.equal(rows.filter((r) => r.action === "timeEntries.delete").length, 4);
        assert.equal(rows.filter((r) => r.action === "projects.delete").length, 1);
        assert.deepEqual(rows.slice(-3).map((r) => r.action), ["projects.list", "projects.list", "workspaces.get"]);
        clean();
    }
});

test("public-entry verification, an explicit refusal and a mismatched response stay distinct", async () => {
    for (const mode of ["verify", "denied", "misdirected"]) {
        const { run, rows, clean, predictions } = sandbox(mode, undefined, undefined, true);
        const restricted = mode === "denied" ? 6 : 0, unknown = mode === "misdirected" ? 24 : 0;
        assert.deepEqual(await run(), { supported: 24 - unknown - restricted, restricted, unknown, mismatches: 0 });
        assert.equal(predictions.length, mode === "verify" ? 24 : 0);
        assert.equal(rows.filter((r) => r.case === "probe").length, mode === "denied" ? 24 : 0);
        assert.equal(rows.filter((r) => r.case === "other-attempt").length, unknown);
        clean();
    }
});

test("public-entry guard rejects widened filters, extra writes and invalid flag combinations", async () => {
    for (const flags of [["--public-entry"], ["--other", "--public-entry", "--audit"], ["--other", "--manager-public", "--manager-own"]]) {
        assert.throws(() => otherAccessOptions(flags), /invalid_other_flags/);
    }
    assert.deepEqual(otherAccessOptions(["--other", "--public-entry", "--manager-public", "--verify"]),
        { publicEntry: true, managerVisibility: "public", check: true });
    for (const [action, change] of [
        ["projects.create", (wire) => { wire.dataSent.clientId = extra.id; }],
        ["projects.create", (wire) => { wire.role = "member"; }],
        ["timeEntries.create", (wire) => { wire.dataSent.projectId = extra.id; }],
        ["reports.summary", (wire) => { wire.dataSent.projects.ids.push(extra.id); }],
        ["reports.weekly", (wire) => { delete wire.dataSent.description; }],
        ["projects.update", (wire) => { wire.dataSent.isPublic = false; }],
        ["projects.delete", (wire) => { wire.url.pathname = wire.url.pathname.replace(projectId, extra.id); }],
    ]) {
        const { run, rows } = sandbox(undefined, (wire) => { if (wire.op.name === action) change(wire); }, undefined, true);
        await assert.rejects(run(), /unexpected_other_request/);
        assert.ok(rows.every((r) => r.action !== action && r.case !== "probe"));
    }
});

test("a linked, retained or changed project never yields permission evidence", async () => {
    for (const mode of ["ambiguous", "existing", "collision", "linked", "running", "task", "used", "archive", "project-retained", "retained"]) {
        const { run, rows } = sandbox(mode, undefined, undefined, true);
        await assert.rejects(run());
        assert.ok(rows.every((r) => r.case !== "probe"));
        if (["ambiguous", "existing"].includes(mode)) assert.ok(rows.every((r) => r.action !== "projects.create"));
        if (mode !== "project-retained") assert.ok(rows.every((r) => r.action !== "projects.delete"));
    }
});
