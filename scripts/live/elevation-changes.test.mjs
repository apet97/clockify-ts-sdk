import assert from "node:assert/strict";
import test from "node:test";

import { createClockifyClient } from "@apet97/clockify115-sdk/create-client";
import { operations } from "@apet97/clockify115-sdk/operations";

import { projectEvidence } from "../../testkit/cassettes.mjs";
import { changesOptions, createChangesProbe } from "./elevation-changes.mjs";
import { elevationRoute, roleNames } from "./elevation.mjs";
import { scopedRequestBody, workspaceOnlyFetch } from "./orchestrator.mjs";

const workspaceId = "a".repeat(24);
const settings = { forceTags: false, automaticLock: null, lockTimeEntries: null };
const workspace = { id: workspaceId, featureSubscriptionType: "TRIAL", workspaceSettings: settings };
const methods = ["listCreated", "listUpdated", "listDeleted"];
// Deliberately vary one role by document type. A PROJECTS-only shortcut would fail.
const allowed = (role, type) => role === "owner" || (role === "team_manager" && type === "TAGS");

function sandbox({ verify = false, mode, alter, combined = false, fixture = false, deleted = false, records } = {}) {
    const { execute, beforeRequest } = createChangesProbe(verify, operations(), { combined, fixture, deleted });
    const project = projectEvidence(workspaceId);
    const rows = [];
    const predictions = [];
    let marker = { case: "workspace" };
    const fetchFor = (role) => workspaceOnlyFetch(workspaceId, async (request) => {
        const { op, url, path } = elevationRoute(request, project.path);
        const dataSent = await scopedRequestBody(request, workspaceId);
        const wire = { role, op, url: new URL(url), dataSent };
        if (marker.case === "changes-attempt" || marker.case === "changes-control") alter?.(wire);
        beforeRequest(wire);
        if (marker.case === "changes-attempt" && mode === "duplicate") beforeRequest(wire);
        assert.equal(request.method, "GET");
        assert.equal(dataSent, undefined);
        const query = project.query(url.searchParams);
        const row = { ...marker, role, operationId: op.operationId, action: op.name, request: { path, query } };
        rows.push(row);
        const respond = (data, status = 200) => {
            row.status = status;
            row.response = project.clean(data);
            return Response.json(data, { status });
        };
        if (op.name === "workspaces.get") {
            assert.equal(role, "owner");
            if (rows.length > 1 && mode === "drift") return respond({ ...workspace, workspaceSettings: { ...settings, forceTags: true } });
            return respond(workspace);
        }
        if (mode === "redacted") query.type = "redacted";
        if (mode === "other-role") row.role = "unrelated";
        if (mode === "order" && query.type[0] === "TAGS") return respond({ code: 501 }, 403);
        if (mode === "incomplete") row.lastPage = false;
        if (records) {
            const response = respond(records(op.name));
            if (mode === "after-capture") throw new Error("simulated response failure");
            return response;
        }
        if (mode === "nonempty") return respond([{ id: "b".repeat(24) }]);
        if (mode === "wrong-shape") return respond({ items: [] });
        if (typeof mode === "number") return respond({ code: 501 }, mode);
        if (!allowed(role, query.type)) return respond({ code: 501 }, 403);
        return respond([]);
    });
    const clients = Object.fromEntries(roleNames.map((role) => {
        const client = createClockifyClient({ apiKey: "offline", retryPolicy: false, maxRetries: 0, fetch: fetchFor(role) });
        const ws = client.workspace(workspaceId);
        ws.can = (action, context) => {
            assert.equal(verify, true);
            assert.equal(context.role, role);
            assert.equal(context.plan, "TRIAL");
            assert.deepEqual(context.settings, settings);
            predictions.push([role, action, context.entity.changes]);
            if (mode === "mismatch" && predictions.length === 1) return { status: "unknown" };
            return { status: allowed(role, context.entity.changes) ? "supported" : "restricted" };
        };
        return [role, { workspace(id) { assert.equal(id, workspaceId); return ws; } }];
    }));
    const run = async () => execute({
        workspaceId, workspace: await clients.owner.workspace(workspaceId).workspaces.get(), clients, project: project.clean,
        mark(name, extra = {}) { marker = { case: name, ...extra }; },
        calls: () => rows.length, last: () => rows.at(-1),
    });
    return { run, rows, predictions };
}

for (const verify of [false, true]) test("all change-history reads in " + (verify ? "verification" : "measurement"), async () => {
    const { run, rows, predictions } = sandbox({ verify });
    assert.deepEqual(await run(), { supported: 51, restricted: 141, mismatches: 0 });
    assert.equal(rows.length, 194);
    assert.equal(rows[0].case, "workspace");
    assert.equal(rows.at(-1).case, "changes-settings-check");
    const probes = rows.filter((r) => r.case === "probe");
    assert.equal(probes.length, 192);
    assert.deepEqual(predictions, verify ? probes.map((row) => [row.role, row.action, row.entity.changes]) : []);
    for (const role of roleNames) for (const method of methods) {
        const action = "entityChangesExperimental." + method;
        const { input } = operations().get(action);
        const names = input.properties.query.properties.type.items.enum.filter((name) => name !== "PROJECTS");
        const matches = probes.filter((r) => r.role === role && r.action === action);
        assert.deepEqual(matches.map((r) => r.entity.changes).sort(), [...names].sort());
        for (const row of matches) {
            assert.deepEqual(row.request.query, {
                type: row.entity.changes, start: "2026-12-08T03:17:00Z", end: "2026-12-08T03:18:00Z", limit: "1",
            });
            assert.equal(row.status, allowed(role, row.entity.changes) ? 200 : 403);
        }
    }
    assert.ok(!JSON.stringify(rows).includes(workspaceId));
});

test("any catalog drift aborts before execution", () => {
    for (const method of methods) {
        const action = "entityChangesExperimental." + method;
        for (const change of [
            (op) => { op.input.properties.query.properties.type.items.enum.pop(); },
            (op) => { op.input.properties.query.properties.type.items.enum[0] = "OTHER"; },
            (op) => { op.input.properties.query.properties.type.type = "string"; },
            (op) => { op.method = "POST"; },
            (op) => { op.path = "/entities/created"; },
        ]) {
            const catalog = new Map(operations());
            const op = structuredClone(catalog.get(action));
            change(op);
            catalog.set(action, op);
            assert.throws(() => createChangesProbe(false, catalog), /unexpected_changes_catalog/);
        }
    }
});

test("a changed or repeated final request never gets through the wire guard", async () => {
    for (const alter of [
        (wire) => { wire.role = "member"; },
        (wire) => { wire.dataSent = {}; },
        (wire) => { wire.op = { ...wire.op, method: "POST" }; },
        (wire) => { wire.url.searchParams.append("type", "PROJECTS"); },
        (wire) => { wire.url.searchParams.set("limit", "2"); },
        (wire) => { wire.url.searchParams.delete("end"); },
        (wire) => { wire.url.pathname = wire.url.pathname.replace(workspaceId, "b".repeat(24)); },
    ]) {
        const { run, rows } = sandbox({ alter });
        await assert.rejects(run);
        assert.equal(rows.length, 1);
    }
    const { run, rows } = sandbox({ mode: "duplicate" });
    await assert.rejects(run);
    assert.equal(rows.length, 1);
});

test("unexpected HTTP results, projection errors and nonempty history remain outside the evidence", async () => {
    for (const mode of [400, 401, 402, 404, 429, 500, "redacted", "other-role", "nonempty", "wrong-shape"]) {
        const { run, rows } = sandbox({ mode });
        await assert.rejects(run);
        assert.equal(rows.length, 2);
        assert.equal(rows[1].case, "changes-attempt");
    }
});

test("settings drift or a single prediction mismatch prevents promotion of the entire run", async () => {
    for (const mode of ["drift", "mismatch"]) {
        const { run, rows } = sandbox({ mode, verify: true });
        await assert.rejects(run, mode === "drift" ? /settings_changed/ : /changes_predictions_changed/);
        assert.equal(rows.length, 194);
        assert.equal(rows.some((row) => row.case === "probe"), false);
    }
});

test("combined mode sends repeated types in both orders for every role and history endpoint", async () => {
    for (const verify of [false, true]) {
        const { run, rows, predictions } = sandbox({ combined: true, verify });
        assert.deepEqual(await run(), { supported: 6, restricted: 18, mismatches: 0 });
        assert.equal(rows.length, 26);
        const probes = rows.filter((r) => r.case === "probe");
        assert.equal(probes.length, 24);
        for (const role of roleNames) for (const method of methods) {
            const matches = probes.filter((row) => row.role === role && row.action === "entityChangesExperimental." + method);
            assert.deepEqual(matches.map((r) => r.request.query.type), [["PROJECTS", "TAGS"], ["TAGS", "PROJECTS"]]);
            for (const row of matches) {
                assert.deepEqual(row.request.query, {
                    type: row.entity.changes, start: "2026-12-08T03:17:00Z", end: "2026-12-08T03:18:00Z", limit: "1",
                });
                assert.equal(row.status, role === "owner" ? 200 : 403);
            }
        }
        assert.deepEqual(predictions, verify ? probes.map((r) => [r.role, r.action, r.request.query.type]) : []);
    }
});

test("combined mode rejects altered filters, disagreement, truncated reads and unexpected records", async () => {
    for (const alter of [
        ({ url }) => url.searchParams.set("type", "PROJECTS,TAGS"),
        ({ url }) => url.searchParams.set("type", "PROJECTS"),
        ({ url }) => url.searchParams.append("type", "USER"),
        ({ url }) => url.searchParams.set("start", "2026-12-13T00:00:00Z"),
    ]) for (const fixture of [false, true]) {
        const { run, rows } = sandbox({ combined: true, fixture, alter });
        await assert.rejects(run);
        assert.equal(rows.length, 1);
    }
    for (const mode of ["order", "incomplete", "nonempty", "mismatch", "drift", "redacted", 400]) {
        const { run, rows } = sandbox({ combined: true, mode, verify: true });
        await assert.rejects(run);
        assert.ok(!rows.some((r) => r.case === "probe"));
        if (mode === "nonempty") assert.equal(rows[1].response, null);
    }
});

const projectRecord = {
    id: "b".repeat(24), name: "zz-sdk-test-20261213065831388-timer-project", workspaceId, documentCode: "PROJECTS",
    amount: 991234, description: "zz-sdk-test-unrelated", auditMetadata: { createdAt: "2026-12-13T06:58:47Z" },
};
const tagRecord = { id: "c".repeat(24), name: "zz-sdk-test-20261213065831388-timer-tag", documentCode: "TAGS" };

test("the separate earlier-fixture control keeps only synthetic references confirmed by name in this run", async () => {
    const { run, rows } = sandbox({ combined: true, fixture: true, records(action) {
        if (action.endsWith("listCreated")) return [projectRecord, tagRecord];
        if (action.endsWith("listUpdated")) return [projectRecord];
        return [tagRecord, projectRecord].map(({ id, documentCode }) => ({ id, documentCode }));
    } });
    assert.deepEqual(await run(), { verifiedRecords: 5, empty: 0, unknown: 0, restricted: 0 });
    assert.equal(rows.length, 5);
    assert.ok(rows.every((r) => r.role === "owner" && r.case !== "probe"));
    const controls = rows.filter((r) => r.case === "changes-control");
    assert.equal(controls.length, 3);
    for (const row of controls) {
        const setup = row.action.endsWith("listCreated");
        assert.deepEqual(row.request.query, {
            type: ["PROJECTS", "TAGS"], start: setup ? "2026-12-13T06:58:31Z" : "2026-12-13T07:00:45Z",
            end: setup ? "2026-12-13T06:58:57Z" : "2026-12-13T07:01:25Z", limit: "2",
        });
        assert.equal(row.observed, "fixture-history");
        for (const record of row.response) {
            assert.deepEqual(Object.keys(record).sort(), ["documentCode", "id"]);
            assert.match(record.id, /^0{20}\d{4}$/);
        }
    }
    assert.deepEqual(controls[0].response, [...controls[2].response].reverse());
    assert.deepEqual(controls[1].response, controls[0].response.slice(0, 1));
    assert.doesNotMatch(JSON.stringify(rows), /[abc]{24}|991234|zz-sdk-test-|auditMetadata/);
});

test("unverified or private records are discarded even after a late request failure", async () => {
    for (const records of [
        [{ ...projectRecord, name: undefined }], [{ ...projectRecord, name: "zz-sdk-test-unrelated" }],
        [{ ...projectRecord, id: workspaceId }], [{ ...projectRecord, workspaceId: tagRecord.id }],
        [{ ...projectRecord, documentCode: "USER" }], [projectRecord, projectRecord],
        [projectRecord, { ...tagRecord, id: projectRecord.id }], [projectRecord, tagRecord, tagRecord],
        { items: [projectRecord] },
    ]) {
        const { run, rows } = sandbox({ combined: true, fixture: true, records: () => records });
        assert.deepEqual(await run(), { verifiedRecords: 0, empty: 0, unknown: 3, restricted: 0 });
        assert.ok(rows.slice(1, -1).every((r) => r.response === null && r.observed === "unconfirmed-history"));
        assert.doesNotMatch(JSON.stringify(rows), /991234|zz-sdk-test-/);
    }
    for (const mode of ["after-capture", "other-role"]) {
        const { run, rows } = sandbox({ combined: true, fixture: true, mode, records: () => [projectRecord] });
        await assert.rejects(run);
        assert.equal(rows[1].response, null);
        assert.doesNotMatch(JSON.stringify(rows), /991234|zz-sdk-test-/);
    }
});

test("the prior-fixture control cannot be verified or retried as a permission probe", async () => {
    for (const flags of [["--fixture"], ["--verify", "--combined", "--fixture"], ["--combined", "--combined"], ["--all"]]) {
        assert.throws(() => changesOptions(flags), /invalid_changes_arguments/);
    }
    assert.deepEqual(changesOptions(["--combined", "--verify"]), { combined: true, fixture: false, verify: true });
    const { run, rows } = sandbox(changesOptions(["--combined", "--fixture"]));
    assert.deepEqual(await run(), { verifiedRecords: 0, empty: 3, unknown: 0, restricted: 0 });
    assert.ok(rows.slice(1, -1).every((r) => r.observed === "empty-history" && r.case === "changes-control"));
});

const deletedOptions = changesOptions(["--combined", "--fixture", "--deleted"]);
const deletedTag = {
    id: "d".repeat(24), documentCode: "TAGS", deletedAt: "2026-12-13T07:01:02Z",
    document: { ...tagRecord, workspaceId, amount: 991234 },
};

test("the deleted control makes one owner history read and retains only verified types", async () => {
    const { run, rows } = sandbox({ ...deletedOptions, records: () => [projectRecord, deletedTag] });
    assert.deepEqual(await run(), { verifiedRecords: 2, empty: 0, unknown: 0, restricted: 0, observed: "fixture-history" });
    assert.deepEqual(rows.map((r) => r.case), ["workspace", "changes-control", "changes-settings-check"]);
    assert.ok(rows.every((r) => r.role === "owner"));
    assert.equal(rows[1].action, "entityChangesExperimental.listDeleted");
    assert.deepEqual(rows[1].request.query, {
        start: "2026-12-13T07:00:45Z", end: "2026-12-13T07:01:25Z", type: ["PROJECTS", "TAGS"], limit: "2",
    });
    assert.deepEqual(rows[1].response, [{ documentCode: "PROJECTS" }, { documentCode: "TAGS" }]);
    assert.doesNotMatch(JSON.stringify(rows), /[abcd]{24}|991234|zz-sdk-test-|auditMetadata|deletedAt/);
});

test("a single unconfirmed deletion discards the entire result without exposing record contents", async () => {
    for (const [record, reason] of [
        [tagRecord, "workspace"], [{ ...deletedTag, workspaceId: tagRecord.id }, "workspace"],
        [{ ...deletedTag, document: { ...tagRecord, workspaceId: projectRecord.id } }, "workspace"],
        [{ ...deletedTag, name: "zz-sdk-test-other" }, "name"],
        [{ ...deletedTag, document: { workspaceId } }, "name"],
        [{ ...deletedTag, document: { ...tagRecord, workspaceId, name: projectRecord.name } }, "name"],
        [{ ...deletedTag, document: { ...tagRecord, workspaceId, documentCode: "PROJECTS" } }, "type"],
        [{ ...deletedTag, documentCode: "OTHER" }, "type"],
        [{ ...deletedTag, deletedAt: "2026-12-13T07:01:26Z" }, "time"],
        [{ ...deletedTag, id: workspaceId }, "reference"],
        [{ ...deletedTag, id: projectRecord.id }, "reference"],
        [{ ...deletedTag, document: "zz-sdk-test-unrelated" }, "shape"], [projectRecord, "duplicate"],
    ]) {
        const { run, rows } = sandbox({ ...deletedOptions, records: () => [projectRecord, record] });
        const observed = "unconfirmed-history-" + reason;
        assert.deepEqual(await run(), { verifiedRecords: 0, empty: 0, unknown: 1, restricted: 0, observed });
        assert.equal(rows[1].observed, observed);
        assert.equal(rows[1].response, null);
        assert.doesNotMatch(JSON.stringify(rows), /[abcd]{24}|991234|zz-sdk-test-|auditMetadata|deletedAt/);
    }
    const { run, rows } = sandbox({ ...deletedOptions, mode: "incomplete", records: () => [projectRecord] });
    assert.equal((await run()).observed, "unconfirmed-history-page");
    assert.equal(rows[1].response, null);
});

test("deleted control cannot broaden its scope or act as a new permission probe", async () => {
    for (const flags of [
        ["--deleted"], ["--combined", "--deleted"], ["--fixture", "--deleted"],
        ["--combined", "--fixture", "--deleted", "--verify"], ["--combined", "--fixture", "--deleted", "--deleted"],
    ]) assert.throws(() => changesOptions(flags), /invalid_changes_arguments/);
    assert.throws(() => sandbox({ deleted: true }), /invalid_changes_arguments/);
    for (const alter of [
        ({ url }) => url.searchParams.set("start", "2026-12-13T07:00:44Z"),
        ({ url }) => { url.pathname = url.pathname.replace("deleted", "updated"); },
        (wire) => { wire.role = "member"; },
    ]) {
        const { run, rows } = sandbox({ ...deletedOptions, alter });
        await assert.rejects(run);
        assert.equal(rows.length, 1);
    }
    const { run, rows } = sandbox({ ...deletedOptions, mode: "after-capture", records: () => [deletedTag] });
    await assert.rejects(run);
    assert.equal(rows[1].response, null);
});
