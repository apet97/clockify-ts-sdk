import assert from "node:assert/strict";
import test from "node:test";

import { createClockifyClient } from "@apet97/clockify115-sdk/create-client";

import { elevationRoute, projectEvidence, roleNames } from "./elevation.mjs";
import { createBatchProbe } from "./elevation-batch.mjs";
import { scopedRequestBody, workspaceOnlyFetch } from "./orchestrator.mjs";

const workspaceId = "a".repeat(24);
const otherId = "b".repeat(24);
const prefix = "zz-sdk-test-20261213102030123-";
const users = roleNames.map((role, i) => ({
    id: (i + 1).toString().padStart(24, "f"),
    roles: role === "member" ? [] : [{ role: role === "owner" ? "WORKSPACE_OWN" : role.toUpperCase() }],
}));
const settings = {
    forceDescription: false, forceProjects: false, forceTasks: false, forceTags: false,
    lockTimeEntries: null, automaticLock: null, invoicingEnabled: true,
};

// Generated SDK + production guards, with no external transport. A non-fixture
// entry belongs to the same user and is never eligible for any write or cleanup.
function sandbox(mode, tamper) {
    const { beforeRequest, execute } = createBatchProbe();
    let stale, firstDelete = true;
    const unrelated = { id: otherId, workspaceId, userId: users[0].id, description: "private" };
    const entries = new Map([[otherId, unrelated]]);
    const project = projectEvidence(workspaceId);
    const rows = [];
    let sequence = 0;
    let marker;
    const send = (role, actor) => workspaceOnlyFetch(workspaceId, async (request) => {
        const { op, url, path } = elevationRoute(request, project.path);
        const body = await scopedRequestBody(request, workspaceId);
        const wire = { role, op, url: new URL(url), dataSent: structuredClone(body) };
        tamper?.(wire);
        beforeRequest(wire);
        const row = {
            ...marker, role, operationId: op.operationId, action: op.name,
            path, query: project.query(url.searchParams), body: project.clean(body ?? {}),
        };
        rows.push(row);
        const respond = (data, status = 200) => {
            row.status = status;
            row.response = project.clean(data);
            return Response.json(data, { status });
        };
        const userId = url.pathname.split("/")[6];
        if (op.name === "users.list") return respond(users);
        if (op.name === "timeEntries.create") {
            const id = (++sequence).toString(16).padStart(24, "e");
            const entry = {
                id, userId: actor.id, workspaceId, description: body.description, type: "REGULAR",
                timeInterval: { start: body.start, end: body.end }, billable: false, isLocked: false,
                projectId: null, taskId: null, tagIds: null, ...(mode !== "omitted" && { invoiced: false }),
            };
            if (marker.case === "batch-setup") {
                assert.equal(body.billable, false);
                assert.equal(body.projectId, undefined);
                if (mode === "foreign") return respond({ ...entry, workspaceId: otherId }, 201);
                if (mode === "wrong-user") return respond({ ...entry, userId: otherId }, 201);
                if (mode === "duplicate" && entries.size === 2) return respond({ ...entry, id: [...entries.keys()][1] }, 201);
            }
            entries.set(id, entry);
            return respond(entry, 201);
        }
        if (op.name === "timeEntries.listForUser") {
            const key = url.searchParams.get("description");
            assert.ok(key.startsWith(prefix + "batch-"));
            if (stale) {
                const rows = stale;
                stale = undefined;
                return respond(rows);
            }
            const matches = [...entries.values()].filter((e) => e.userId === userId && e.description.startsWith(key));
            if (mode === "polluted") matches.push(unrelated);
            return respond(matches.reverse());
        }
        if (op.name === "timeEntries.get") {
            const id = url.pathname.split("/").at(-1);
            assert.notEqual(id, otherId);
            return respond(entries.get(id));
        }
        if (op.name === "timeEntries.delete") {
            const id = url.pathname.split("/").at(-1);
            assert.notEqual(id, otherId);
            assert.ok(entries.get(id).description.startsWith(prefix));
            assert.ok(!entries.get(id).invoiced);
            if (mode === "stale-cleanup" && entries.get(id).description.startsWith(prefix + "batch-team-manager-other-")) {
                (stale ??= []).push(entries.get(id));
            }
            entries.delete(id);
            return respond(null);
        }
        const remove = op.name === "timeEntries.deleteMany";
        if (!remove) assert.equal(op.name, "timeEntries.markInvoiced");
        const ids = remove ? url.searchParams.getAll("time-entry-ids") : body.timeEntryIds;
        assert.equal(ids.length, 2);
        assert.equal(new Set(ids).size, 2);
        const pair = ids.map((id) => entries.get(id));
        assert.ok(pair.every((e) => e.description.startsWith(prefix + "batch-") && e.userId === pair[0].userId));
        if (remove) {
            assert.equal(pair[0].userId, userId);
            assert.ok(pair.every((e) => !e.invoiced));
            if (mode === "partial-refusal") {
                entries.delete(ids[0]);
                return respond({}, 403);
            }
            if (role !== "owner" && actor.id !== userId) return respond({}, 403);
            if (firstDelete && mode === "stale-list") stale = pair;
            firstDelete = false;
            entries.delete(ids[0]);
            if (mode !== "partial") entries.delete(ids[1]);
            if (mode === "unexpected-deleted") return respond([pair[0], unrelated]);
            return respond(mode === "partial" || mode === "short-reply" ? pair.slice(0, 1) : pair);
        }
        if (role !== "owner" && mode !== "reset-refused") return respond({}, 403);
        if (mode === "reset-refused" && !body.invoiced && role !== "owner") return respond({}, 403);
        if (mode !== "omitted") for (const e of pair) e.invoiced = body.invoiced;
        if (mode === "lost" && body.invoiced) throw new TypeError("lost_response");
        return respond(null);
    });
    const clients = Object.fromEntries(roleNames.map((role, i) => [role, createClockifyClient({
        apiKey: "synthetic", fetch: send(role, users[i]), retryPolicy: false, maxRetries: 0,
    })]));
    const ctx = {
        clients, workspaceId, prefix, workspace: { id: workspaceId, workspaceSettings: { ...settings } },
        mark(label, extra = {}) { marker = { case: label, ...extra }; }, last: () => rows.at(-1), calls: () => rows.length,
    };
    return {
        ctx, rows, run: () => execute(ctx),
        clean() {
            assert.deepEqual([...entries.values()], [unrelated]);
            assert.doesNotMatch(JSON.stringify(rows), /a{24}|b{24}|e{22}|f{23}|private/);
        },
    };
}

test("four roles measure both requested flags and delete only verified pairs for self and other", async () => {
    const { run, rows, clean } = sandbox();
    assert.deepEqual(await run(), { supported: 9, restricted: 15, unknown: 0, mismatches: 0 });
    for (const role of roleNames) for (const subject of ["self", "other"]) {
        const group = rows.filter((r) => r.role === role && r.case === "probe" && r.entity.subject === subject);
        assert.deepEqual(group.map((r) => r.entity.invoiced), [true, false, false]);
        const ids = group[0].body.timeEntryIds;
        assert.equal(ids.length, 2);
        assert.deepEqual(ids, group[1].body.timeEntryIds);
        assert.deepEqual(group[2].query["time-entry-ids"], ids);
    }
    assert.equal(rows.filter((r) => r.case === "batch-undo").length, 0);
    clean();
});

test("the owner can confirm a delayed bulk removal without resending it", async () => {
    const { run, rows, clean } = sandbox("stale-list");
    assert.deepEqual(await run(), { supported: 9, restricted: 15, unknown: 0, mismatches: 0 });
    const deletes = rows.filter((r) => r.action === "timeEntries.deleteMany");
    assert.equal(deletes.length, 8);
    assert.equal(deletes[0].observed, "both-entries-absent-returned-2");
    clean();
});

test("a stale pair after two cleanup acknowledgements is confirmed by reads alone", async () => {
    const { run, rows, clean } = sandbox("stale-cleanup");
    assert.deepEqual(await run(), { supported: 9, restricted: 15, unknown: 0, mismatches: 0 });
    const removed = rows.filter(row => row.case === "batch-cleanup");
    assert.equal(removed.length, 6);
    assert.equal(new Set(removed.map(row => row.path)).size, 6);
    const after = rows.indexOf(removed[1]) + 1;
    assert.equal(rows[after].response.length, 2);
    assert.equal(rows[after + 1].observed, "batch-cleanup-confirmed");
    assert.deepEqual(rows[after + 1].response, []);
    clean();
});

test("missing invoice flags never imply a confirmed state, including on successful PATCH", async () => {
    const { run, rows, clean } = sandbox("omitted");
    await run();
    assert.equal(rows.filter((r) => r.observed === "accepted-flag-not-exposed").length, 4);
    assert.ok(rows.filter((r) => r.action === "timeEntries.deleteMany").every((r) => !("invoiced" in r.entity)));
    clean();
});

test("partial effects after 2xx or 403 are inconclusive and only the remaining ID is cleaned", async () => {
    for (const [mode, count] of [["partial", 5], ["partial-refusal", 8]]) {
        const { run, rows, clean } = sandbox(mode);
        assert.equal((await run()).unknown, count);
        const partial = rows.filter((r) => r.observed === "partial-or-conflicting-readback");
        assert.equal(partial.length, count);
        assert.ok(partial.every((r) => r.case !== "probe"));
        clean();
    }
    const { run, rows, clean } = sandbox("short-reply");
    await run();
    assert.equal(rows.filter((r) => r.observed === "both-entries-absent-returned-1").length, 5);
    clean();
});

test("a response naming an unrelated entry cannot direct cleanup", async () => {
    const { run, rows, clean } = sandbox("unexpected-deleted");
    await assert.rejects(run(), /unexpected_deleted_ids/);
    assert.equal(rows.filter((r) => r.case === "batch-cleanup").length, 0);
    clean();
});

test("owner undo is limited to an ambiguous or accepted mark and is never another measured grant", async () => {
    for (const [mode, count] of [["lost", 1], ["reset-refused", 6]]) {
        const { run, rows, clean } = sandbox(mode);
        if (mode === "lost") await assert.rejects(run());
        else await run();
        const undo = rows.filter((r) => r.case === "batch-undo");
        assert.equal(undo.length, count);
        assert.ok(undo.every((r) => r.body.invoiced === false && r.body.timeEntryIds.length === 2 && r.role === "owner"));
        clean();
    }
});

test("foreign workspace, user, duplicate ID or untrusted listing blocks batch mutations", async () => {
    for (const [mode, reason] of [
        ["foreign", /unexpected_batch_entry/], ["wrong-user", /unexpected_batch_entry/],
        ["duplicate", /unverified_batch_fixture/], ["polluted", /unexpected_batch_id/],
    ]) {
        const { run, rows, clean } = sandbox(mode);
        await assert.rejects(run(), reason);
        assert.equal(rows.filter((r) => r.case?.startsWith("batch-") && r.action === "timeEntries.deleteMany").length, 0);
        assert.equal(rows.filter((r) => r.action === "timeEntries.markInvoiced").length, 0);
        clean();
    }
    const { ctx, run, rows } = sandbox();
    ctx.workspace.id = otherId;
    await assert.rejects(run(), /batch_baseline_required/);
    assert.equal(rows.length, 0);
});

test("the final wire check blocks wider URLs, bodies, actors, cross-workspace paths and unarmed calls", async () => {
    const { beforeRequest } = createBatchProbe();
    assert.throws(() => beforeRequest({ op: { name: "timeEntries.deleteMany" } }), /unverified_batch_request/);
    for (const edit of [
        (w) => { w.url.search = ""; }, (w) => { w.url.searchParams.append("time-entry-ids", otherId); },
        (w) => { w.url.pathname = w.url.pathname.replace(workspaceId, otherId); },
        (w) => { w.role = "member"; }, (w) => { w.url.searchParams.append("extra", "1"); },
        (w) => { w.dataSent = { timeEntryIds: [otherId] }; },
    ]) {
        const { run, rows, clean } = sandbox(undefined, (w) => { if (w.op.name === "timeEntries.deleteMany") edit(w); });
        await assert.rejects(run());
        assert.equal(rows.filter((r) => r.action === "timeEntries.deleteMany").length, 0);
        clean();
    }
    const { run, rows, clean } = sandbox(undefined, (w) => {
        if (w.op.name === "timeEntries.markInvoiced" && w.dataSent.invoiced) w.dataSent.timeEntryIds[0] = otherId;
    });
    await assert.rejects(run());
    assert.equal(rows.filter((r) => r.action === "timeEntries.markInvoiced").length, 0);
    clean();
});
