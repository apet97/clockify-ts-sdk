import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { createClockifyClient } from "@apet97/clockify115-sdk/create-client";

import { probeCalendar } from "./elevation-calendar.mjs";
import { validateElevationCassette } from "./elevation-evidence.mjs";
import { elevationRoute, projectEvidence, roleNames } from "./elevation.mjs";

// These synthetic statuses exercise the harness. Only registered observations describe permissions.
function sandbox(mode, scenario = "owner-only") {
    const reports = mode === "--reports";
    const groupOnly = mode === "--group-holiday";
    const resource = reports ? "sharedReports" : "holidays";
    let serial = 100, label, group;
    const id = () => (++serial).toString(16).padStart(24, "0");
    const workspaceId = id(), prefix = "zz-sdk-test-20261213000000000-";
    const users = roleNames.map((role) => ({ id: id(), roles: role === "member" ? [] :
        [{ role: role === "owner" ? "WORKSPACE_OWN" : role.toUpperCase() }] }));
    const entries = new Set(), records = new Map(), rows = [];
    const { clean, path, query } = projectEvidence(workspaceId);
    const clients = Object.fromEntries(roleNames.map((role, index) => [role, createClockifyClient({
        apiKey: "synthetic", retryPolicy: false, maxRetries: 0,
        fetch: async (request) => {
            const { op, url, path: route } = elevationRoute(request, path);
            assert.ok(url.pathname.includes("/workspaces/" + workspaceId + "/"));
            const body = request.body ? await request.json() : undefined;
            assert.doesNotMatch(JSON.stringify(body ?? {}), /email|address|link|url|notify|send|invite|recipient|webhook|schedule/i);
            const row = { role, ...label, operationId: op.operationId, action: op.name, method: op.method, path: op.path,
                request: { path: route, query: query(url.searchParams), ...(body && { body: clean(body) }) } };
            rows.push(row);
            const reply = (data, status = 200) => {
                row.status = status;
                row.response = clean(data);
                return status === 204 ? new Response(null, { status }) : Response.json(data, { status });
            };
            const target = url.pathname.split("/").at(-1);
            if (op.name === "users.list") return reply(users);
            if (op.name === "timeEntries.create") {
                assert.ok(body.description.startsWith(prefix + "identity-"));
                const entry = { id: id(), workspaceId, userId: users[index].id, ...body };
                entries.add(entry.id);
                return reply(entry);
            }
            if (op.name === "timeEntries.delete") {
                assert.equal(role, "owner");
                assert.ok(entries.delete(target));
                return reply(null, 204);
            }
            assert.equal(entries.size, 0);
            if (op.name.startsWith("userGroups.")) {
                assert.ok(groupOnly);
                assert.equal(role, "owner");
                const name = prefix + "nobody";
                if (op.name === "userGroups.list") {
                    assert.equal(url.searchParams.get("name"), name);
                    assert.equal(url.searchParams.get("includeTeamManagers"), "true");
                    if (records.size && scenario === "joined") group.userIds = [users[1].id];
                    if (records.size && scenario === "manager") group.teamManagers = [{ id: users[1].id }];
                    return reply(group ? [group] : []);
                }
                if (op.name === "userGroups.create") {
                    assert.deepEqual(body, { name });
                    assert.equal(group, undefined);
                    group = { id: id(), workspaceId, name, userIds: [], teamManagers: [] };
                    return reply(group, 201);
                }
                assert.equal(op.name, "userGroups.delete");
                assert.equal(target, group.id);
                assert.deepEqual([group.userIds, group.teamManagers], [[], []]);
                if (scenario !== "group-leak") group = undefined;
                return reply(null, 204);
            }
            assert.ok(op.name.startsWith(resource + "."));
            const method = op.name.split(".")[1];
            if (method === "list") {
                if (!reports) assert.equal(role, "owner");
                assert.equal(url.searchParams.get(reports ? "pageSize" : "page-size"), reports ? "50" : "200");
                const items = [...records.values()].map((item) => structuredClone(item));
                if (scenario === "incomplete") row.lastPage = false;
                if (items.length) {
                    if (scenario === "late" && rows.at(-2)?.action === "holidays.create" &&
                        rows.filter(r => r.action === "holidays.create").length === 1) return reply([]);
                    const [item] = items;
                    if (scenario === "group") item.userGroupIds = [id()];
                    if (scenario === "extra-group") item.userGroupIds.push(id());
                    if (scenario === "missing-flag") delete item.occursAnnually;
                    if (scenario === "auto") item.automaticTimeEntryCreation = { enabled: true };
                    if (scenario === "annual") item.occursAnnually = true;
                    if (scenario === "unverified") delete item.visibleToUserGroups;
                    if (scenario === "recipient") item.visibleToUsers = [{ id: id() }];
                    if (scenario === "private-list") {
                        item.userId = item.workspaceId = null;
                        item.link = "https://example.invalid/never-record";
                    }
                    if (scenario === "owner") item.userId = id();
                    if (scenario === "changed" && item.name.endsWith("-edit")) item.name = "changed";
                }
                return reply(reports ? { count: items.length, reports: items } : items);
            }
            assert.ok(["create", "update", "delete"].includes(method));
            if (groupOnly) {
                assert.equal(rows.at(-2).action, "userGroups.list");
                assert.equal(rows.at(-2).observed, "confirmed-empty-group");
            }
            if (method !== "create") {
                assert.ok(records.has(target), "a write must target the ID returned by this run");
                assert.equal(rows.at(groupOnly ? -3 : -2).action, resource + ".list");
            }
            if (method !== "delete") {
                assert.ok(body.name.startsWith(prefix));
                if (reports) {
                    assert.deepEqual(body, {
                        name: body.name, type: "SUMMARY", isPublic: false, filter: { exportType: "JSON_V1",
                            dateRangeStart: "2099-06-01T00:00:00Z", dateRangeEnd: "2099-06-08T00:00:00Z",
                            summaryFilter: { groups: ["USER"] } },
                    });
                } else {
                    const nobody = { contains: "CONTAINS", ids: [], status: "ACTIVE" };
                    assert.deepEqual(body, {
                        name: body.name, occursAnnually: false, everyoneIncludingNew: false, users: nobody,
                        userGroups: { ...nobody, ids: groupOnly ? [group.id] : [] },
                        automaticTimeEntryCreation: { enabled: false, defaultEntities: {} },
                        datePeriod: { startDate: "2099-06-01", endDate: "2099-06-01" },
                    });
                }
            }
            if (scenario === "owner-only" && role !== "owner") return reply({ code: 403 }, 403);
            if (scenario === "denied" && method === "create") return reply({ code: 501 }, 400);
            if (method === "create") {
                const record = { id: id(), workspaceId, name: body.name, ...(reports
                    ? { type: body.type, isPublic: false, userId: users[index].id, visibleToUserGroups: [], visibleToUsers: null }
                    : { datePeriod: body.datePeriod, occursAnnually: false, everyoneIncludingNew: false, userIds: [],
                        userGroupIds: body.userGroups.ids, automaticTimeEntryCreation: false }) };
                if (scenario === "public") record.isPublic = true;
                if (scenario === "link") record.link = "https://example.invalid/never-record";
                if (scenario === "delivery") record.filter = { notification: { active: true } };
                if (scenario === "anonymous") record.workspaceId = null;
                if (scenario === "assigned") record.userIds = [users[index].id];
                if (scenario === "everyone") record.everyoneIncludingNew = true;
                records.set(record.id, record);
                if (scenario === "sparse") return reply({ ...record, automaticTimeEntryCreation: undefined, occursAnnually: undefined });
                return reply(record);
            }
            const record = records.get(target);
            if (method === "update") {
                record.name = body.name;
                return reply(record);
            }
            if (scenario !== "leak") records.delete(target);
            return reply(record, reports ? 204 : 200);
        },
    })]));
    const ctx = { clients, workspaceId, prefix, project: clean, calls: () => rows.length, last: () => rows.at(-1),
        workspace: { workspaceSettings: { automaticLock: null, lockTimeEntries: null,
            forceProjects: false, forceTags: false, forceTasks: false } },
        mark: (name, extra = {}) => { label = { case: name, ...extra }; } };
    return { ctx, rows, records, entries };
}

for (const mode of ["--holidays", "--reports", "--group-holiday"]) {
    test(mode + " uses four independent fixtures and verifies cleanup after refused operations", async () => {
        const { ctx, rows, records, entries } = sandbox(mode);
        assert.deepEqual(await probeCalendar(ctx, mode), { supported: 3, restricted: 9, unknown: 0, removed: 4 });
        const probes = rows.filter((row) => row.case === "probe");
        assert.equal(new Set(probes.filter((row) => row.action.endsWith(".delete")).map((row) => row.request.path)).size, 4);
        for (const role of roleNames) {
            const actions = probes.filter((row) => row.role === role);
            assert.deepEqual(actions.map((row) => row.action.split(".")[1]), ["create", "update", "delete"]);
            const [created, edited] = actions;
            if (mode === "--reports") {
                assert.deepEqual(created.entity, { visibility: "private" });
                assert.equal(edited.entity.subject, role === "owner" ? "self" : "other");
                assert.equal(edited.request.body.isPublic, false);
            } else if (mode === "--group-holiday") {
                const [setup] = rows.filter((row) => row.action === "userGroups.create");
                const alias = setup.response.id;
                assert.match(alias, /^0{20}\d{4}$/);
                for (const row of actions) assert.deepEqual(row.entity, { empty: true, groupOnly: true });
                for (const row of [created, edited]) assert.deepEqual(row.request.body.userGroups.ids, [alias]);
                if (role === "owner") assert.deepEqual(created.response.userGroupIds, [alias]);
                assert.equal(rows.filter((row) => row.action === "userGroups.create").length, 1);
                assert.equal(rows.at(-1).observed, "verified-group-absence");
            } else {
                assert.deepEqual(edited.entity, { empty: true });
                assert.deepEqual(created.request.body.userGroups.ids, []);
            }
        }
        assert.equal(records.size + entries.size, 0);
        const pin = new URL("../../spec/evidence/live-sandbox-fingerprint.json", import.meta.url);
        const { workspaceIdSha256 } = JSON.parse(readFileSync(pin, "utf8"));
        validateElevationCassette({
            schemaVersion: 1, workspaceIdSha256, feature: "capabilities", recordedAt: "2026-01-01T00:00:00Z",
            settings: { synthetic: ctx.workspace.workspaceSettings },
            rows: rows.map(({ action: _action, ...row }) => ({
                ...row, plan: "TRIAL", settings: "synthetic", region: "global", tokenType: "apiKey",
            })),
        });
    });

    test(mode + " exercises successful role-owned cases and preserves unresolved refusals", async () => {
        const own = sandbox(mode, "accepted");
        assert.equal((await probeCalendar(own.ctx, mode)).supported, 12);
        assert.equal(own.records.size, 0);
        const denied = sandbox(mode, "denied");
        assert.equal((await probeCalendar(denied.ctx, mode)).unknown, 12);
        assert.equal(denied.rows.filter((row) => row.case === "probe").length, 4);
    });

    test(mode + " stops at a changed fixture, incomplete list or unconfirmed deletion", async () => {
        for (const flag of ["incomplete", "changed", "leak"]) {
            const { ctx, rows } = sandbox(mode, flag);
            await assert.rejects(probeCalendar(ctx, mode), /incomplete_calendar_list|unconfirmed|calendar_fixture_present/);
            assert.equal(rows.filter((row) => row.case === "probe").length, 0);
            assert.equal(rows.filter((row) => ["holidays.delete", "sharedReports.delete"].includes(row.action)).length,
                flag === "leak" ? 1 : 0);
        }
    });
}

test("a delayed holiday requires a fresh list and the same empty group before editing", async () => {
    const { ctx, rows, records } = sandbox("--group-holiday", "late");
    await probeCalendar(ctx, "--group-holiday");
    const index = rows.findIndex(row => row.action === "holidays.create");
    assert.deepEqual(rows.slice(index, index + 5).map(row => row.action),
        ["holidays.create", "holidays.list", "holidays.list", "userGroups.list", "holidays.update"]);
    assert.equal(records.size, 0);
});

test("a sparse holiday write requires an explicit disabled flag on the independent owner read", async () => {
    const { ctx, rows } = sandbox("--group-holiday", "sparse");
    assert.equal((await probeCalendar(ctx, "--group-holiday")).supported, 12);
    const created = rows.find((row) => row.action === "holidays.create");
    assert.equal(Object.hasOwn(created.response, "occursAnnually"), false);
    const check = rows.find((row) => row.observed === "only-empty-group-no-automatic-entries");
    assert.equal(check.response[0].occursAnnually, false);
    assert.deepEqual(check.response[0].userGroupIds, created.request.body.userGroups.ids);
});

test("group-only holidays stop on membership, assignment or disabled-flag drift before the next write", async () => {
    for (const flag of ["joined", "manager", "group", "extra-group", "missing-flag", "assigned", "annual", "auto"]) {
        const { ctx, rows } = sandbox("--group-holiday", flag);
        await assert.rejects(probeCalendar(ctx, "--group-holiday"), /unconfirmed/);
        assert.equal(rows.some((row) => ["holidays.update", "holidays.delete"].includes(row.action)), false);
        assert.equal(rows.some((row) => row.case === "probe"), false);
    }
    const leak = sandbox("--group-holiday", "group-leak");
    await assert.rejects(probeCalendar(leak.ctx, "--group-holiday"), /group_cleanup_failed/);
    assert.equal(leak.rows.some((row) => row.case === "probe"), false);
});

test("a verified private report may omit both identities and have a link in its list representation", async () => {
    const { ctx, rows, records } = sandbox("--reports", "private-list");
    await probeCalendar(ctx, "--reports");
    assert.equal(records.size, 0);
    assert.doesNotMatch(JSON.stringify(rows), /never-record/);
    const list = rows.find((row) => row.observed === "private-no-recipients");
    assert.equal(list.response.reports[0].isPublic, false);
    assert.equal("workspaceId" in list.response.reports[0], false);
});

test("no update or delete on a public, assigned, linked or unverifiable result", async () => {
    for (const [mode, flags] of [
        ["--holidays", ["assigned", "group", "auto", "annual", "everyone"]],
        ["--reports", ["recipient", "public", "link", "owner", "unverified", "delivery", "anonymous"]],
    ]) {
        for (const flag of flags) {
            const { ctx, rows } = sandbox(mode, flag);
            await assert.rejects(probeCalendar(ctx, mode), /unconfirmed/);
            assert.match(rows.at(-1).observed, /^unknown-/);
            assert.equal(rows.some((row) => row.action !== "timeEntries.delete" && /\.(update|delete)$/.test(row.action)), false);
            assert.doesNotMatch(JSON.stringify(rows), /never-record/);
        }
    }
});
