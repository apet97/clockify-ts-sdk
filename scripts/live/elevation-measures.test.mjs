import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { createClockifyClient } from "@apet97/clockify115-sdk/create-client";
import { operations } from "@apet97/clockify115-sdk/operations";

import { createComparisonMeasureProbe, createSubjectMeasureProbe } from "./elevation-measures.mjs";
import { elevationRoute, projectEvidence, roleNames } from "./elevation.mjs";
import { scopedRequestBody, workspaceOnlyFetch } from "./orchestrator.mjs";

const source = new URL("../../spec/evidence/cassettes/elevation/reports-measures-20261213050121455.json", import.meta.url);
const previous = JSON.parse(readFileSync(source, "utf8"));
const rates = previous.rows.find((row) => row.role === "owner" && row.case === "entry-rates").response;
const profile = previous.settings[previous.rows[0].settings];
const workspaceId = "a".repeat(24), projectId = "b".repeat(24);
const roles = ["WORKSPACE_OWN", "TEAM_MANAGER", "PROJECT_MANAGER", undefined];
const users = roles.map((role, index) => ({
    id: "c".repeat(23) + index, roles: role ? [{ role }] : [],
}));
const actor = (role) => users[roleNames.indexOf(role)].id;
const earned = { currency: "USD", amount: 7200 }, cost = { currency: "USD", amount: 4800 };

function report(kind, entry, measure, mode) {
    const price = { EARNED: 7200, COST: 4800, PROFIT: 2400 }[measure];
    const visible = price !== undefined && !(mode === "no-price" && measure === "COST");
    const billable = measure === "EARNED" || mode === "all-time" ? 3600 : 0;
    const amounts = visible ? [{ type: measure, value: price, amountByCurrency: [{ currency: "USD", amount: price }] }] : [];
    const totals = [{
        totalTime: 3600, entriesCount: 1, amounts, numOfCurrencies: 1,
        ...(mode === "missing" && measure === "COST" ? {} : { totalBillableTime: billable }),
        ...(visible && { totalAmount: price, totalAmountByCurrency: [{ currency: "USD", amount: price }] }),
    }];
    if (kind === "detailed") return { totals, timeentries: [{
        _id: mode === "wrong-row" ? projectId : entry.id, userId: entry.userId, projectId, billable: true,
        currency: "USD", timeInterval: { ...entry.timeInterval, duration: 3600 },
    }] };
    const project = { _id: projectId, duration: 3600, amounts };
    return { totals, groupOne: kind === "summary" ? [project] : [
        { _id: entry.userId, duration: 3600, children: [project], amounts },
    ] };
}

function sandbox(mode, tamper, comparison = false) {
    const workspace = {
        id: workspaceId, featureSubscriptionType: "TRIAL", currencies: [{ code: "USD", isDefault: true }],
        workspaceSettings: { ...structuredClone(profile), round: { round: "Round to nearest", minutes: "15" } },
    };
    workspace.workspaceSettings.approvalSettings.approvalRoles.reverse();
    if (mode === "profile") workspace.workspaceSettings.forceProjects = true;
    const rounded = comparison === "rounded";
    const supplement = mode?.startsWith("held-out");
    let delayed = false;
    if (supplement) workspace.workspaceSettings.isProjectPublicByDefault = false;
    const { execute, beforeRequest } = comparison ? createComparisonMeasureProbe(comparison) :
        createSubjectMeasureProbe(mode === "verify", { supplement });
    const projection = projectEvidence(workspaceId, { reports: true });
    const rows = [{ case: "workspace" }], entries = new Map();
    let project, marker;
    const send = (role) => workspaceOnlyFetch(workspaceId, async (request) => {
        const { op, url, path } = elevationRoute(request, projection.path);
        const dataSent = await scopedRequestBody(request, workspaceId);
        const wire = { op, role, url: new URL(url), dataSent: structuredClone(dataSent) };
        if (op.name.startsWith("reports.")) tamper?.(wire);
        beforeRequest(wire);
        if (mode === "retry" && op.name.startsWith("reports.")) beforeRequest(wire);
        const row = {
            ...marker, role, operationId: op.operationId, action: op.name,
            request: { path, query: projection.query(url.searchParams), body: projection.clean(dataSent) },
        };
        rows.push(row);
        const respond = (value, status = 200) => {
            row.status = status;
            row.response = projection.clean(value);
            return Response.json(value, { status });
        };
        const key = url.pathname.split("/").at(-1);
        if (row.case === "measure-source-total") {
            assert.equal(role, "owner");
            assert.equal(op.name, "reports.detailed");
            assert.equal(dataSent.amountShown, "EARNED");
            assert.equal(dataSent.users, undefined);
            assert.deepEqual(dataSent.projects, { ids: [projectId], contains: "CONTAINS" });
            const timeentries = [...entries.values()].map(entry => ({
                ...entry, _id: entry.id, type: "REGULAR", isLocked: false,
                timeInterval: { ...entry.timeInterval, duration: 3600 },
            }));
            if (mode === "held-out-substitution" && rows.filter(r => r.case === "measure-source-total").length === 2) {
                timeentries[0].userId = actor("member");
            }
            return respond({ timeentries, totals: [{ totalTime: entries.size * 3600,
                totalBillableTime: entries.size * 3600, entriesCount: entries.size }] });
        }
        if (op.name.startsWith("reports.")) {
            const selected = dataSent.users.ids[0];
            assert.deepEqual(dataSent.projects, { ids: [projectId], contains: "CONTAINS" });
            assert.deepEqual(dataSent.users, { ids: [selected], contains: "CONTAINS" });
            if (supplement && role !== "owner" && selected !== actor(role)) assert.equal(selected, actor("owner"));
            else assert.ok(selected === actor(role) || (role === "owner" && selected === actor("member")));
            assert.equal(dataSent.rounding, rounded && row.case.endsWith("-on"));
            assert.equal(dataSent.timeZone, "UTC");
            assert.equal(dataSent.dateRangeStart, "2026-11-29T00:00:00.000Z");
            assert.equal(dataSent.dateRangeEnd, "2026-12-05T23:59:59.999Z");
            const entry = [...entries.values()].find((e) => e.userId === selected);
            assert.ok(entry);
            if (comparison) {
                assert.equal(role, "owner");
                assert.equal(entries.size, 2);
                if (mode === "refused-amounts" && !dataSent.amountShown) return respond({ code: 501 }, 400);
                const tape = (measure) => structuredClone(previous.rows.find((row) => row.role === "owner" &&
                    row.case === "probe" && row.entity.measure === measure &&
                    row.request.path.endsWith("/reports/" + op.name.slice(8))).response);
                const payload = tape(dataSent.amountShown ?? "EARNED");
                const [total] = payload.totals;
                if (dataSent.amounts) {
                    total.amounts = dataSent.amounts.flatMap((type) => tape(type).totals[0].amounts);
                    for (const amount of total.amounts) amount.amountByCurrency[0].currencyId = "e".repeat(24);
                }
                if (rounded) {
                    total.totalTime = dataSent.rounding ? 2700 : 3150;
                    total.totalBillableTime = dataSent.amountShown !== "EARNED" ? 0 : dataSent.rounding ? 900 : 1349;
                }
                const control = dataSent.amountShown === "EARNED" && !row.case.endsWith("-earned");
                if (mode === "refused-control" && control) return respond({ code: 403 }, 403);
                if (mode === "changed-control" && control) total.totalBillableTime = 3599;
                if (mode === "all-time") total.totalBillableTime = 3600;
                if (mode === "missing") delete total.totalBillableTime;
                if (mode === "no-price") total.amounts = [];
                if (mode === "wrong-count") total.entriesCount = 3;
                return respond(payload);
            }
            if (role !== "owner" && dataSent.amountShown !== "HIDE_AMOUNT") return respond({ code: 403 }, 403);
            return respond(report(op.name.slice(8), entry, dataSent.amountShown, mode));
        }
        if (!["timeEntries.create", "timeEntries.listForUser"].includes(op.name)) assert.equal(role, "owner");
        switch (op.name) {
            case "workspaces.get":
                if (mode === "changed") workspace.workspaceSettings.forceTasks = true;
                return respond(workspace);
            case "webhooks.list":
                return respond({ webhooks: [], workspaceWebhookCount: mode === "listeners" ? 1 : 0 });
            case "users.list": return respond(users);
            case "projects.list": return respond(project ? [project] : []);
            case "projects.create":
                assert.deepEqual(dataSent, {
                    name: dataSent.name, isPublic: true, billable: true,
                    hourlyRate: { amount: 7200, since: "2026-01-01T00:00:00Z" },
                    costRate: { amount: 4800, since: "2026-01-01T00:00:00Z" },
                });
                project = { id: projectId, name: dataSent.name, workspaceId, public: true, archived: false,
                    billable: true, hourlyRate: earned, costRate: cost, duration: "PT0S" };
                return respond(project, 201);
            case "projects.get":
                assert.equal(key, projectId);
                if (entries.size === 1 && !delayed && ["held-out-stalled", "held-out-substitution"].includes(mode)) {
                    return respond({ ...project, duration: "PT0S" });
                }
                if (entries.size > 1 && mode === "held-out-stalled") delayed = true;
                if (entries.size === 2 && !delayed && mode === "held-out-late") {
                    delayed = true;
                    return respond({ ...project, duration: "PT1H" });
                }
                if (mode === "held-out-wrong" && entries.size === 1) return respond({ ...project, duration: "PT-2H" });
                if (mode === "held-out-unstable" && entries.size === 1 && row.case === "measure-total-confirm") {
                    return respond({ ...project, duration: "PT0S" });
                }
                return respond({ ...project, duration: entries.size ? "PT" + entries.size + "H" : "PT0S" });
            case "projects.update":
                assert.equal(entries.size, 0);
                assert.equal(key, projectId);
                assert.deepEqual(dataSent, { name: project.name, archived: true });
                project.archived = true;
                return respond(project);
            case "projects.delete":
                assert.equal(key, projectId);
                assert.equal(project.archived, true);
                if (mode !== "retained") project = undefined;
                return respond(null);
            case "timeEntries.create": {
                const { description, start, end } = dataSent;
                const billable = !comparison || entries.size === 0;
                assert.deepEqual(dataSent, { projectId, description, start, end, billable });
                const seconds = rounded ? (billable ? 1349 : 1801) : 3600;
                assert.equal(Date.parse(end) - Date.parse(start), seconds * 1000);
                const id = "d".repeat(23) + entries.size;
                const entry = { id, workspaceId, description, userId: actor(mode === "role" ? "member" : role),
                    billable, projectId, timeInterval: { start, end, duration: "PT" + seconds + "S" } };
                entries.set(id, entry);
                return respond(entry, 201);
            }
            case "timeEntries.listForUser": {
                if (comparison) {
                    assert.equal(url.searchParams.get("project"), row.case === "comparison-rates" ? projectId : null);
                    assert.equal(role, "owner");
                    const items = [...entries.values()].map((item) => {
                        const { hourlyRate, costRate } = rates.find((row) => row.billable === item.billable);
                        return { ...item, hourlyRate, costRate: mode === "hidden-owner" ? null : costRate };
                    });
                    if (mode === "wrong-nonbillable-rate") items[1].hourlyRate = earned;
                    if (mode === "wrong-billable-rate") items[0].hourlyRate = { currency: "USD", amount: 0 };
                    if (mode === "missing-nonbillable-cost") items[1].costRate = null;
                    if (mode === "wrong-row") items[0].id = items[1].id;
                    return respond(items.reverse());
                }
                assert.equal(url.searchParams.get("project"), projectId);
                const selected = url.pathname.split("/").at(-2);
                const entry = [...entries.values()].find((e) => e.userId === selected);
                assert.ok(entry);
                assert.ok(role === "owner" || selected === actor(role));
                const visible = role === "owner" && mode !== "hidden-owner";
                return respond([{ ...entry, hourlyRate: visible ? earned : null, costRate: visible ? cost : null }]);
            }
            case "timeEntries.get": return respond(entries.get(key));
            case "timeEntries.delete":
                assert.equal(entries.delete(key), true);
                return respond(null);
            default: assert.fail("unexpected operation");
        }
    });
    const clients = Object.fromEntries(roleNames.map((role) => {
        const client = createClockifyClient({ apiKey: "mock", fetch: send(role), retryPolicy: false, maxRetries: 0 });
        if (mode !== "verify") return [role, client];
        return [role, new Proxy(client, { get(target, key) {
            if (key !== "workspace") return target[key];
            return (id) => ({
                reports: target.workspace(id).reports,
                can: (_, { entity }) => ({ status: role === "owner" || entity.measure === "HIDE_AMOUNT" ? "supported" : "restricted" }),
            });
        } })];
    }));
    const run = () => execute({
        workspaceId, prefix: "zz-sdk-test-20261213091550111-", workspace: structuredClone(workspace), clients,
        project: projection.clean, mark(name, extra = {}) { marker = { case: name, ...extra }; },
        calls: () => rows.length, last: () => rows.at(-1),
        ...(supplement && { observations: () => ({ feature: "capabilities-validation" }) }),
    });
    const clean = () => {
        assert.equal(project, undefined);
        assert.equal(entries.size, 0);
        assert.ok(!/[abcd]{23}/.test(JSON.stringify(rows)));
    };
    return { rows, clean, run };
}

test("the short mixed entries compare 12 exact pairs with only the rounding flag varied", async () => {
    const { run, clean, rows } = sandbox(undefined, undefined, "rounded");
    assert.deepEqual(await run(), { reports: 24, entries: 2, seconds: 3150, billableSeconds: 1349 });
    const reports = rows.filter((row) => row.action?.startsWith("reports."));
    assert.equal(reports.length, 24);
    for (let i = 0; i < reports.length; i += 2) {
        const left = reports[i], right = reports[i + 1];
        assert.equal(left.action, right.action);
        assert.equal(left.request.body.rounding, false);
        assert.deepEqual(right.request.body, { ...left.request.body, rounding: true });
        assert.ok([left, right].every((row) => row.role === "owner" && row.case.startsWith("round-")));
    }
    clean();
});

test("the paired rounding probe refuses substituted queries, partial results and retries", async () => {
    for (const mode of ["wrong-count", "retry", "wrong-row", "listeners", "changed", "wrong-billable-rate"]) {
        const { run, clean } = sandbox(mode, undefined, "rounded");
        await assert.rejects(run());
        clean();
    }
    const { run, clean, rows } = sandbox(undefined, (wire) => { wire.dataSent.users.ids.push(actor("member")); }, "rounded");
    await assert.rejects(run(), /unexpected_measure_filter/);
    assert.ok(!rows.some((row) => row.action?.startsWith("reports.")));
    clean();
});

test("nine owner comparisons preserve six observed billable differences and check the EARNED report each time", async () => {
    const { run, clean, rows } = sandbox(undefined, undefined, "comparison");
    assert.deepEqual(await run(), { comparisons: 9, earnedChecks: 6, entries: 2, seconds: 7200, billableSeconds: 3600 });
    assert.ok(rows.slice(1).every((row) => row.role === "owner" && row.case !== "probe"));
    for (const kind of ["summary", "detailed", "weekly"]) {
        for (const measure of ["EARNED", "COST", "PROFIT"]) {
            const group = rows.filter((r) => r.case === "comparison-" + kind + "-" + measure.toLowerCase());
            assert.deepEqual(group.map((r) => r.request.body?.amountShown ?? r.action),
                [measure, "timeEntries.listForUser", ...(measure === "EARNED" ? [] : ["EARNED"])]);
            assert.match(group.at(-1).observed, measure === "EARNED" ? /billable-3600/ : /delta-minus-3600-matches-earned/);
        }
    }
    clean();
});

test("the comparison lane permits matching time without assuming zero billable time or making a redundant request", async () => {
    const { run, clean, rows } = sandbox("all-time", undefined, "comparison");
    assert.equal((await run()).earnedChecks, 0);
    assert.equal(rows.filter((row) => row.action?.startsWith("reports.")).length, 9);
    clean();
});

test("six detailed reports pair amountShown with the amounts list and keep only the totals", async () => {
    const { run, clean, rows } = sandbox(undefined, undefined, "amounts");
    assert.deepEqual(await run(), { reports: 6, entries: 2, seconds: 7200, billableSeconds: 3600 });
    const reports = rows.filter((row) => row.action?.startsWith("reports."));
    assert.deepEqual(reports.map(({ action, status, request: { body } }) => [action, status, body.amountShown, body.amounts]), [
        ["reports.detailed", 200, "EARNED", undefined], ["reports.detailed", 200, "COST", undefined],
        ["reports.detailed", 200, "PROFIT", undefined], ["reports.detailed", 200, undefined, ["EARNED", "COST"]],
        ["reports.detailed", 200, undefined, ["COST"]], ["reports.detailed", 200, "COST", ["EARNED", "COST"]],
    ]);
    const kept = ["totals", "totalTime", "totalBillableTime", "entriesCount", "amounts", "type", "value",
        "amountByCurrency", "currency", "amount", "totalAmount"];
    for (const { response } of reports) {
        assert.doesNotMatch(JSON.stringify(response, (key, value) => {
            assert.ok(/^\d*$/.test(key) || kept.includes(key), key);
            return value;
        }), /[0-9a-f]{24}/);
    }
    assert.deepEqual(reports.at(-1).response, { totals: [{ totalTime: 7200, totalBillableTime: 0, entriesCount: 2, amounts: [
        { type: "EARNED", value: 7200, amountByCurrency: [{ currency: "USD", amount: 7200 }] },
        { type: "COST", value: 9600, amountByCurrency: [{ currency: "USD", amount: 9600 }] },
    ], totalAmount: 9600 }] });
    clean();
});

test("a refused amounts request is recorded and the remaining reports still run", async () => {
    const { run, clean, rows } = sandbox("refused-amounts", undefined, "amounts");
    assert.deepEqual(await run(), { reports: 6, entries: 2, seconds: 7200, billableSeconds: 3600 });
    const reports = rows.filter((row) => row.action === "reports.detailed");
    assert.deepEqual(reports.map((row) => [row.status, row.observed]), [[200, undefined], [200, undefined],
        [200, undefined], [400, "http-400"], [400, "http-400"], [200, undefined]]);
    assert.deepEqual(reports[3].response, { code: 501 });
    clean();
});

test("the amounts lane refuses a reordered amounts list before dispatch and still removes its fixtures", async () => {
    const { run, clean, rows } = sandbox(undefined, (wire) => { wire.dataSent.amounts?.reverse(); }, "amounts");
    await assert.rejects(run(), /unexpected_measure_filter/);
    assert.equal(rows.filter((row) => row.action === "reports.detailed").length, 3);
    clean();
});

test("both recorded hours retain costs but only the billable hour has positive earnings", async () => {
    for (const mode of ["wrong-nonbillable-rate", "wrong-billable-rate", "missing-nonbillable-cost"]) {
        const { run, clean, rows } = sandbox(mode, undefined, "comparison");
        await assert.rejects(run(), /unconfirmed_measure_rates/);
        assert.ok(rows.every((row) => !row.action?.startsWith("reports.")));
        clean();
    }
});

test("comparison refuses wrong time, prices, actors and controls without hidden retries", async () => {
    for (const mode of ["missing", "wrong-count", "wrong-row", "no-price", "role", "hidden-owner", "listeners",
        "changed-control", "refused-control", "changed", "retry"]) {
        const { run, clean, rows } = sandbox(mode, undefined, "comparison");
        await assert.rejects(run());
        assert.ok(!rows.some((row) => row.request?.body?.amountShown === "HIDE_AMOUNT"));
        clean();
    }
});

test("comparison rejects altered readers or report filters before dispatch and still removes its fixtures", async () => {
    for (const tamper of [
        (wire) => { wire.role = "member"; },
        (wire) => { wire.dataSent.projects.ids.push("f".repeat(24)); },
        (wire) => { wire.dataSent.rounding = true; },
    ]) {
        const { run, clean, rows } = sandbox(undefined, tamper, "comparison");
        await assert.rejects(run(), /unexpected_measure_(reader|filter)/);
        assert.ok(!rows.some((row) => row.action?.startsWith("reports.")));
        clean();
    }
});

test("four own-entry readers and the owner reading the member get 60 explicit trials with no fallback", async () => {
    const { rows, run, clean } = sandbox();
    assert.deepEqual(await run(), { supported: 33, restricted: 27, unknown: 0, mismatches: 0 });
    const probes = rows.filter((r) => r.case === "probe");
    assert.equal(probes.length, 60);
    assert.equal(rows.filter((r) => r.action === "timeEntries.create").length, 4);
    assert.equal(rows.filter((r) => r.case === "entry-rates").length, 7);
    for (const role of roleNames) {
        for (const subject of role === "owner" ? ["self", "other"] : ["self"]) {
            const selected = probes.filter((r) => r.role === role && r.entity.subject === subject);
            assert.equal(selected.length, 12);
            assert.equal(new Set(selected.map((r) => r.action + r.entity.measure)).size, 12);
            const entry = rows.find((r) => r.action === "timeEntries.create" && r.role === (subject === "self" ? role : "member"));
            for (const row of selected) {
                assert.deepEqual(row.request.body.users.ids, [entry.response.userId]);
                assert.deepEqual(row.request.body.projects.ids, [entry.response.projectId]);
                if (row.status === 200) assert.match(row.observed, row.entity.measure === "EARNED" ? /billable-3600/ : /billable-0-/);
            }
        }
    }
    clean();
});

test("a changed billable result is observable and verification never emits training cases", async () => {
    for (const mode of ["all-time", "verify"]) {
        const { run, rows, clean } = sandbox(mode);
        assert.equal((await run()).supported, 33);
        const priced = rows.filter((r) => r.entity?.measure === "COST" && r.status === 200);
        assert.equal(priced.length, 6);
        if (mode === "all-time") assert.ok(priced.every((r) => r.observed.includes("billable-3600")));
        else assert.equal(rows.filter((r) => r.case === "measure-verified").length, 60);
        clean();
    }
});

test("missing totals, absent prices and wrong detail IDs cannot establish support", async () => {
    for (const mode of ["missing", "no-price", "wrong-row"]) {
        const { run, rows, clean } = sandbox(mode);
        const unknown = mode === "wrong-row" ? 11 : 6;
        assert.equal((await run()).unknown, unknown);
        assert.equal(rows.filter((r) => r.case === "unconfirmed-report").length, unknown);
        clean();
    }
});

test("disallow an extra reader, project, date, fallback or retry before report dispatch", async () => {
    for (const tamper of [
        (wire) => { wire.role = "member"; },
        (wire) => { wire.dataSent.users.ids.push(actor("member")); },
        (wire) => { wire.dataSent.projects.ids = []; },
        (wire) => { wire.dataSent.dateRangeStart = "2026-01-01"; },
        (wire) => { wire.dataSent.amountShown = "EARNED"; },
        undefined,
    ]) {
        const { run, rows, clean } = sandbox(tamper ? undefined : "retry", tamper);
        await assert.rejects(run());
        assert.ok(rows.every((r) => !r.action?.startsWith("reports.")));
        clean();
    }
});

test("wrong identity, listeners, profile drift, unconfirmed owner rates and failed cleanup withhold all observations", async () => {
    for (const mode of ["profile", "listeners", "role", "hidden-owner", "retained", "changed"]) {
        const { rows, run, clean } = sandbox(mode);
        await assert.rejects(run());
        assert.ok(rows.every((r) => r.case !== "probe"));
        if (!["retained", "changed"].includes(mode)) assert.ok(rows.every((r) => !r.action?.startsWith("reports.")));
        if (mode !== "retained") clean();
    }
});


test("the held-out report panel includes every subject, measure, report type and actor", async () => {
    const { run, rows, clean } = sandbox("held-out");
    await run();
    const probes = rows.filter((row) => row.case === "probe");
    assert.equal(probes.length, 96);
    for (const role of roleNames) for (const subject of ["self", "other"]) {
        const calls = probes.filter((row) => row.role === role && row.entity.subject === subject);
        assert.equal(new Set(calls.map((r) => r.action + r.entity.measure)).size, 12);
        for (const row of calls) {
            const own = rows.find((r) => r.action === "timeEntries.create" && r.role === role);
            assert.equal(row.request.body.users.ids[0] === own.response.userId, subject === "self");
        }
    }
    clean();
});

test("wait for the previous aggregate to change without repeating a write or a report", async () => {
    const { run, rows, clean } = sandbox("held-out-late");
    await run();
    assert.equal(rows.filter(row => row.action === "timeEntries.create").length, 4);
    assert.equal(rows.filter(row => row.action === "timeEntries.delete").length, 4);
    assert.equal(rows.filter(row => row.case === "probe").length, 96);
    assert.deepEqual(rows.filter(row => row.action === "projects.get").map(row => row.response.duration),
        ["PT0S", "PT1H", "PT1H", "PT1H", "PT2H", "PT2H", "PT3H", "PT3H", "PT4H", "PT4H",
            "PT3H", "PT3H", "PT2H", "PT2H", "PT1H", "PT1H", "PT0S", "PT0S", "PT0S"]);
    clean();
});

test("a foreign total ends the measurement and still removes the verified entry", async () => {
    const { run, rows, clean } = sandbox("held-out-wrong");
    await assert.rejects(run(), /changed_measure_project/);
    assert.equal(rows.filter(row => row.action === "timeEntries.create").length, 1);
    assert.equal(rows.filter(row => row.action === "timeEntries.delete").length, 1);
    assert.ok(!rows.some(row => row.action?.startsWith("reports.")));
    clean();
});

test("a report total that changes again before the next write cannot confirm setup", async () => {
    const { run, rows, clean } = sandbox("held-out-unstable");
    await assert.rejects(run(), /unstable_measure_total/);
    assert.equal(rows.filter(row => row.action === "timeEntries.create").length, 1);
    assert.equal(rows.filter(row => row.action === "timeEntries.delete").length, 1);
    assert.ok(!rows.some(row => row.action?.startsWith("reports.")));
    clean();
});

test("a stalled project total is checked against the saved entry and two billable totals", async () => {
    const { run, rows, clean } = sandbox("held-out-stalled");
    await run();
    assert.equal(rows.filter(row => row.case === "measure-source-total").length, 2);
    assert.equal(rows.filter(row => row.case === "probe").length, 96);
    assert.equal(rows.filter(row => row.action === "timeEntries.create").length, 4);
    clean();
});

test("a second report for another user cannot confirm the fixture even if its seconds agree", async () => {
    const { run, rows, clean } = sandbox("held-out-substitution");
    await assert.rejects(run(), /changed_measure_source/);
    assert.equal(rows.filter(row => row.action === "timeEntries.create").length, 1);
    assert.equal(rows.filter(row => row.action === "timeEntries.delete").length, 1);
    assert.equal(rows.filter(row => row.case === "probe").length, 0);
    clean();
});

const names = { [actor("owner")]: "Zed", [actor("member")]: "Amy" };

function orderSandbox(mode, tamper) {
    const workspace = {
        id: workspaceId, featureSubscriptionType: "TRIAL", currencies: [{ code: "USD", isDefault: true }],
        workspaceSettings: { ...structuredClone(profile), round: { round: "Round to nearest", minutes: "15" } },
    };
    const { execute, beforeRequest } = createComparisonMeasureProbe("summary-order");
    const projection = projectEvidence(workspaceId, { reports: true });
    const rows = [{ case: "workspace" }], projects = new Map(), entries = new Map();
    const seconds = ({ timeInterval: { start, end } }) => (Date.parse(end) - Date.parse(start)) / 1000;
    const price = (entry, measure) => {
        const earned = entry.billable ? seconds(entry) * 7200 / 3600 : 0, spent = seconds(entry) * 4800 / 3600;
        return { EARNED: earned, COST: spent, PROFIT: earned - spent }[measure];
    };
    const group = (id, name, items, measure, children) => ({
        _id: id, name, duration: items.reduce((sum, entry) => sum + seconds(entry), 0),
        ...(measure !== "HIDE_AMOUNT" && { amount: items.reduce((sum, entry) => sum + price(entry, measure), 0) }),
        ...(children && { children }),
    });
    let marker;
    const send = (role) => workspaceOnlyFetch(workspaceId, async (request) => {
        const { op, url, path } = elevationRoute(request, projection.path);
        const dataSent = await scopedRequestBody(request, workspaceId);
        const wire = { op, role, url: new URL(url), dataSent: structuredClone(dataSent) };
        if (op.name.startsWith("reports.")) tamper?.(wire);
        beforeRequest(wire);
        if (mode === "retry" && op.name.startsWith("reports.")) beforeRequest(wire);
        const row = {
            ...marker, role, operationId: op.operationId, action: op.name,
            request: { path, query: projection.query(url.searchParams), body: projection.clean(dataSent) },
        };
        rows.push(row);
        const respond = (value, status = 200) => {
            row.status = status;
            row.response = status < 300 ? projection.clean(value) : { code: row.code = value.code };
            return Response.json(value, { status });
        };
        const key = url.pathname.split("/").at(-1);
        const logged = (id) => [...entries.values()].filter((entry) => entry.projectId === id);
        switch (op.name) {
            case "workspaces.get":
                if (mode === "changed") workspace.workspaceSettings.forceTasks = true;
                return respond(workspace);
            case "webhooks.list": return respond({ webhooks: [], workspaceWebhookCount: mode === "listeners" ? 1 : 0 });
            case "users.list": return respond(users.map((user) => ({ ...user, name: names[user.id] ?? "Other" })));
            case "projects.list":
                return respond([...projects.values()].filter((project) => project.name === url.searchParams.get("name") &&
                    String(project.archived) === url.searchParams.get("archived")));
            case "projects.create": {
                assert.deepEqual(dataSent, {
                    name: dataSent.name, isPublic: true, billable: true,
                    hourlyRate: { amount: 7200, since: "2026-01-01T00:00:00Z" },
                    costRate: { amount: 4800, since: "2026-01-01T00:00:00Z" },
                });
                const id = "b".repeat(23) + (mode === "id-order" ? [3, 1, 0, 2] : [0, 1, 2, 3])[projects.size];
                projects.set(id, { id, name: dataSent.name, workspaceId, public: true, archived: false, billable: true,
                    hourlyRate: earned, costRate: cost, duration: "PT0S" });
                return respond(projects.get(id), 201);
            }
            case "projects.get": return respond({ ...projects.get(key), duration: logged(key).length ? "PT1H" : "PT0S" });
            case "projects.update":
                assert.equal(logged(key).length, 0);
                assert.deepEqual(dataSent, { name: projects.get(key).name, archived: true });
                projects.get(key).archived = true;
                return respond(projects.get(key));
            case "projects.delete":
                assert.equal(projects.get(key).archived, true);
                if (mode !== "retained") projects.delete(key);
                return respond(null);
            case "timeEntries.create": {
                const { projectId: project, description, billable, start, end } = dataSent;
                assert.deepEqual(dataSent, { projectId: project, description, billable, start, end });
                assert.ok(projects.has(project) && ["owner", "member"].includes(role));
                const id = "d".repeat(23) + entries.size;
                entries.set(id, {
                    id, workspaceId, description, projectId: project, billable: (mode === "billable" && role === "member") || billable,
                    userId: actor(mode === "role" && role === "member" ? "project_manager" : role),
                    timeInterval: { start, end, duration: "PT" + (Date.parse(end) - Date.parse(start)) / 1000 + "S" },
                });
                return respond(entries.get(id), 201);
            }
            case "timeEntries.listForUser": {
                const author = url.pathname.split("/").at(-2), member = author === actor("member");
                const hourly = mode === "member-rate" && member ? 9000 : 7200;
                return respond(logged(url.searchParams.get("project")).filter((entry) => entry.userId === author).map((entry) => ({
                    ...entry, hourlyRate: { currency: "USD", amount: entry.billable ? hourly : 0 },
                    costRate: mode === "member-cost" && member ? { currency: "USD", amount: 6000 } : cost,
                })));
            }
            case "timeEntries.get": return respond(entries.get(key));
            case "timeEntries.delete":
                assert.equal(entries.delete(key), true);
                return respond(null);
            case "reports.summary": {
                const { amountShown: measure, projects: { ids }, summaryFilter: { groups } } = dataSent;
                if (mode === "partial" && measure === "PROFIT" && groups.length > 1) return respond({ code: 501 }, 400);
                const lag = mode === "partial" && !rows.some((item) => item !== row && item.action === "reports.summary");
                const visible = [...entries.values()].slice(0, lag ? -1 : undefined);
                return respond({ totals: [], groupOne: ids.map((id) => {
                    const listed = visible.filter((entry) => entry.projectId === id);
                    const children = groups.length > 1 && [actor("member"), actor("owner")].map((user) =>
                        group(user, names[user], listed.filter((entry) => entry.userId === user), measure));
                    return group(id, projects.get(id).name, listed, measure, children);
                }).sort((a, b) => b.name.localeCompare(a.name)) });
            }
            default: assert.fail("unexpected operation");
        }
    });
    const clients = Object.fromEntries(roleNames.map((role) => [role,
        createClockifyClient({ apiKey: "mock", fetch: send(role), retryPolicy: false, maxRetries: 0 })]));
    const run = () => execute({
        workspaceId, prefix: "zz-sdk-test-20261218000000000-", workspace: structuredClone(workspace), clients,
        project: projection.clean, mark(name, extra = {}) { marker = { case: name, ...extra }; },
        calls: () => rows.length, last: () => rows.at(-1),
    });
    const clean = () => {
        assert.equal(projects.size, 0);
        assert.equal(entries.size, 0);
        assert.doesNotMatch(JSON.stringify(rows), /[abcd]{23}|Amy|Zed/);
    };
    return { rows, clean, run };
}

test("eight owner summaries keep only the order keys of four projects and two users whose candidate orders all differ", async () => {
    const { run, rows, clean } = orderSandbox();
    assert.deepEqual(await run(), { reports: 8, complete: 8, incomplete: 0, refused: 0 });
    assert.deepEqual(rows.slice(1).filter((row) => row.role !== "owner").map((row) => row.action), Array(4).fill("timeEntries.create"));
    const reports = rows.filter((row) => row.action === "reports.summary");
    assert.deepEqual(reports.map((row) => row.case), ["project", "project-user"].flatMap((groups) =>
        ["hide_amount", "earned", "cost", "profit"].map((measure) => "order-" + groups + "-" + measure)));
    const created = rows.filter((row) => row.action === "projects.create").map((row) => row.response.id);
    const filter = [2, 0, 1, 3].map((index) => created[index]);
    for (const { status, observed, request: { body } } of reports) {
        assert.deepEqual([status, observed, body.users, body.projects.ids], [200, "complete", undefined, filter]);
    }
    const kept = ["groupOne", "rank", "nameRank", "idRank", "amount", "duration", "children"];
    for (const { response } of reports) {
        JSON.stringify(response, (key, value) => {
            assert.ok(/^\d*$/.test(key) || kept.includes(key), key);
            assert.notEqual(typeof value, "string");
            return value;
        });
    }
    const [hidden, earnedGroups, , profitGroups, nestedHidden, nestedEarned] = reports.map((row) => row.response.groupOne);
    assert.deepEqual(hidden.map(({ rank, nameRank, idRank, amount }) => [rank, nameRank, idRank, amount]),
        [[1, 4, 3, null], [2, 3, 1, null], [3, 2, 4, null], [4, 1, 2, null]]);
    const order = (groups, key, sign) => groups.toSorted((a, b) => sign * (a[key] - b[key])).map((g) => g.idRank).join("");
    const orders = [1, -1].flatMap((sign) => [order(hidden, "idRank", sign), order(hidden, "nameRank", sign),
        order(hidden, "duration", sign), order(earnedGroups, "amount", sign), order(profitGroups, "amount", sign)]);
    assert.deepEqual(orders, ["1234", "2413", "2314", "1243", "1423", "4321", "3142", "4132", "3421", "3241"]);
    assert.equal(new Set(orders).size, orders.length);
    const leaders = (groups, key, sign) => groups.toSorted((a, b) => a.idRank - b.idRank)
        .map((group) => group.children.toSorted((a, b) => sign * (a[key] - b[key]))[0].idRank).join("");
    assert.deepEqual([leaders(nestedHidden, "idRank", 1), leaders(nestedHidden, "nameRank", 1),
        leaders(nestedHidden, "duration", -1), leaders(nestedEarned, "amount", -1)], ["1111", "2222", "1211", "2212"]);
    clean();
});

test("a lagging or refused summary stays in the cassette with its status and the remaining summaries still run", async () => {
    const { run, rows, clean } = orderSandbox("partial");
    assert.deepEqual(await run(), { reports: 8, complete: 6, incomplete: 1, refused: 1 });
    const reports = rows.filter((row) => row.action === "reports.summary");
    assert.deepEqual(reports.map((row) => [row.status, row.observed]),
        [[200, "incomplete"], ...Array(6).fill([200, "complete"]), [400, "http-400"]]);
    assert.deepEqual(reports[0].response.groupOne.map((group) => group.duration), [4800, 6000, 4200, 3600]);
    assert.deepEqual(reports.at(-1).response, { code: 501 });
    clean();
});

test("a member or project-member rate that overrides the seeded rates stops the run before any summary", async () => {
    for (const mode of ["member-rate", "member-cost"]) {
        const { run, rows, clean } = orderSandbox(mode);
        await assert.rejects(run(), /unconfirmed_measure_rates/);
        assert.ok(!rows.some((row) => row.action === "reports.summary"));
        clean();
    }
});

test("the summary order lane refuses another reader, a filter, a sort, a project order or a retry before dispatch", async () => {
    for (const tamper of [
        (wire) => { wire.role = "member"; },
        (wire) => { wire.dataSent.users = { ids: [actor("owner")], contains: "CONTAINS" }; },
        (wire) => { wire.dataSent.summaryFilter.sortColumn = "DURATION"; },
        (wire) => { wire.dataSent.projects.ids.sort(); },
        undefined,
    ]) {
        const { run, rows, clean } = orderSandbox(tamper ? undefined : "retry", tamper);
        await assert.rejects(run(), /unexpected_measure_(reader|filter)/);
        assert.ok(!rows.some((row) => row.action === "reports.summary"));
        clean();
    }
});

test("a wrong member, a listener, a leftover project or changed settings withholds the summary order", async () => {
    for (const mode of ["role", "listeners", "retained", "changed"]) {
        const { run, rows, clean } = orderSandbox(mode);
        await assert.rejects(run(), /wrong_measure_actor|unexpected_measure_listener|measure_project_present|settings_changed/);
        if (["role", "listeners"].includes(mode)) assert.ok(!rows.some((row) => row.action === "reports.summary"));
        if (mode !== "retained") clean();
    }
});

test("a member entry saved with another billable flag stops the run and stays for review", async () => {
    const { run, rows } = orderSandbox("billable");
    await assert.rejects(run(), /measure_entry_cleanup_failed/);
    assert.ok(!rows.some((row) => row.action === "reports.summary"));
    assert.equal(rows.filter((row) => row.action === "timeEntries.delete").length, 5);
});

test("ID ranks follow the returned IDs when they differ from the creation order", async () => {
    const { run, rows, clean } = orderSandbox("id-order");
    await run();
    assert.deepEqual(rows.find((row) => row.case === "order-project-hide_amount").response.groupOne.map((g) => g.idRank), [1, 4, 3, 2]);
    clean();
});

function readOnlySandbox(probe, reply) {
    const { execute, beforeRequest } = createComparisonMeasureProbe(probe);
    const projection = projectEvidence(workspaceId, { reports: true });
    const rows = [{ case: "workspace" }];
    let marker;
    const fetch = workspaceOnlyFetch(workspaceId, async (request) => {
        const { op, url, path } = elevationRoute(request, projection.path);
        const dataSent = await scopedRequestBody(request, workspaceId);
        beforeRequest({ op, role: "owner", url: new URL(url), dataSent: structuredClone(dataSent) });
        const row = { ...marker, role: "owner", operationId: op.operationId, action: op.name,
            request: { path, query: projection.query(url.searchParams), body: projection.clean(dataSent) } };
        rows.push(row);
        const [status, value] = reply(dataSent);
        row.status = status;
        row.response = status < 300 ? projection.clean(value) : { code: row.code = value.code };
        return Response.json(value, { status });
    });
    const workspace = {
        id: workspaceId, featureSubscriptionType: "TRIAL", currencies: [{ code: "USD", isDefault: true }],
        workspaceSettings: { ...structuredClone(profile), round: { round: "Round to nearest", minutes: "15" } },
    };
    const owner = createClockifyClient({ apiKey: "mock", fetch, retryPolicy: false, maxRetries: 0 });
    const run = () => execute({
        workspaceId, prefix: "zz-sdk-test-20261218000000000-", workspace, clients: { owner }, project: projection.clean,
        mark(name) { marker = { case: name }; }, calls: () => rows.length, last: () => rows.at(-1),
    });
    return { run, rows, beforeRequest };
}

const amountsReply = (mode) => (body) => {
    if (mode === "refused" && body.amounts?.[0] === "PROFIT") return [400, { code: 501 }];
    if (body.dateRangeStart.startsWith("2019")) return [200, { totals: [null], timeentries: [] }];
    const shown = body.amounts ?? [body.amountShown];
    const amounts = shown.filter((type) => type !== "HIDE_AMOUNT").map((type) => ({
        type, value: 1, amountByCurrency: [{ currency: "USD", amount: 1, currencyId: "e".repeat(24) }],
    }));
    const billable = shown.includes("EARNED") && mode !== "zero-total" ? 3600 : 0;
    return [200, {
        totals: [{ _id: "redacted", totalTime: 7200, totalBillableTime: billable, entriesCount: 2, amounts, totalAmount: 1 }],
        timeentries: [{ _id: "d".repeat(24), billable: true, costRate: mode === "no-cost" ? 0 : 4800, rate: 7200,
            timeInterval: { start: "2026-11-20T10:00:00Z", end: "2026-11-20T11:00:00Z", duration: 3600 } }],
        groupOne: [],
    }];
};

test("the read-only amounts lane reads 17 reports of existing entries and keeps only their totals", async () => {
    const { run, rows } = readOnlySandbox("amounts-readonly", amountsReply());
    const week = { dateRangeStart: "2026-11-14T00:00:00.000Z", dateRangeEnd: "2026-11-20T23:59:59.999Z" };
    assert.deepEqual(await run(), { reports: 17, week });
    const reports = rows.slice(1);
    const page = { page: 1, pageSize: 50 }, past = ["2026-01-01T00:00:00.000Z", "2026-11-30T23:59:59.999Z"];
    const grouped = [["COST"], [undefined, ["COST"]], [undefined, ["EARNED", "COST"]]];
    assert.deepEqual(reports.map(({ action, request: { body } }) => [action, body.dateRangeStart, body.dateRangeEnd,
        body.amountShown, body.amounts, body.detailedFilter ?? body.summaryFilter ?? body.weeklyFilter]), [
        ...[["EARNED"], ["COST"], ["PROFIT"], ["HIDE_AMOUNT"], [undefined, ["EARNED", "COST"]], [undefined, ["COST", "EARNED"]],
            [undefined, ["COST"]], [undefined, ["PROFIT"]], [undefined, ["EARNED", "COST", "PROFIT"]], ["COST", ["EARNED", "COST"]],
        ].map(([shown, list]) => ["reports.detailed", ...past, shown, list, page]),
        ...grouped.map(([shown, list]) => ["reports.summary", ...past, shown, list, { groups: ["PROJECT"] }]),
        ...grouped.map(([shown, list]) => ["reports.weekly", ...Object.values(week), shown, list, { group: "USER", subgroup: "TIME" }]),
        ["reports.detailed", "2019-01-07T00:00:00.000Z", "2019-01-13T23:59:59.999Z", "EARNED", undefined, page],
    ]);
    assert.ok(reports.every(({ request: { body } }) => !body.users && !body.projects && body.rounding === false && body.timeZone === "UTC"));
    const kept = ["totals", "totalTime", "totalBillableTime", "entriesCount", "amounts", "type", "value",
        "amountByCurrency", "currency", "amount", "totalAmount"];
    for (const { response } of reports) {
        assert.doesNotMatch(JSON.stringify(response, (key, value) => {
            assert.ok(/^\d*$/.test(key) || kept.includes(key), key);
            return value;
        }), /[0-9a-f]{24}/);
    }
    assert.deepEqual(reports.at(-1).response, { totals: [null] });
});

test("the read-only lane records a refused report, needs costed billable time and refuses any other request", async () => {
    const refused = readOnlySandbox("amounts-readonly", amountsReply("refused"));
    assert.equal((await refused.run()).reports, 17);
    assert.deepEqual(refused.rows.slice(1).filter((row) => row.status !== 200).map((row) => [row.request.body.amounts, row.observed]),
        [[["PROFIT"], "http-400"]]);
    for (const mode of ["no-cost", "zero-total"]) {
        const unconfirmed = readOnlySandbox("amounts-readonly", amountsReply(mode));
        await assert.rejects(unconfirmed.run(), /unconfirmed_readonly_range/);
        assert.equal(unconfirmed.rows.length, 2);
    }
    const { beforeRequest } = refused;
    const url = new URL("https://api.clockify.me/api/v1/workspaces/" + workspaceId);
    const wire = (role, name) => ({ role, op: operations().get(name), url, dataSent: undefined });
    beforeRequest(wire("owner", "workspaces.get"));
    for (const [role, name] of [["owner", "timeEntries.create"], ["owner", "webhooks.list"], ["owner", "projects.list"],
        ["owner", "reports.attendance"], ["owner", "reports.detailed"], ["member", "workspaces.get"]]) {
        assert.throws(() => beforeRequest(wire(role, name)), /unexpected_measure_(reader|request)/);
    }
});

const orderReply = (refuse) => ({ amountShown: measure, summaryFilter: { groups } }) => {
    if (refuse && measure === "PROFIT" && groups.length > 1) return [400, { code: 501 }];
    const amount = measure !== "HIDE_AMOUNT" && { EARNED: [20, 10, 30], COST: [5, 15, 10], PROFIT: [15, -5, 20] }[measure];
    const users = [[["c".repeat(24), "Bob", 60], ["b".repeat(24), "Amy", 40]], [["c".repeat(24), "Bob", 10], ["b".repeat(24), "Amy", 90]]];
    const group = (_id, name, duration, index, children) => ({ _id, name, duration, ...(amount && { amount: amount[index] }),
        ...(children && { children }) });
    const names = refuse ? ["Mid", "Zeta", "Alpha"] : ["Zeta", "Mid", "Alpha"];
    return [200, { totals: [], groupOne: [["a".repeat(23) + "2", names[0], 100], ["a".repeat(23) + "0", names[1], 300],
        ["a".repeat(23) + "1", names[2], 200]].map(([id, name, duration], index) => group(id, name, duration, index, groups.length > 1 &&
            users[index % 2].map(([user, label, seconds]) => group(user, label, seconds, index))))
    }];
};

test("the read-only summary order lane names every candidate key that the existing groups follow and keeps only ranks", async () => {
    const { run, rows } = readOnlySandbox("summary-order-readonly", orderReply());
    const both = "nameRank-desc-children-idRank-desc+nameRank-desc";
    assert.deepEqual(await run(), {
        "readonly-order-project-hide_amount": "nameRank-desc", "readonly-order-project-earned": "nameRank-desc",
        "readonly-order-project-cost": "nameRank-desc", "readonly-order-project-profit": "nameRank-desc",
        "readonly-order-project-user-hide_amount": both, "readonly-order-project-user-earned": both + "+amount-asc+amount-desc",
        "readonly-order-project-user-cost": both + "+amount-asc+amount-desc", "readonly-order-project-user-profit": both + "+amount-asc+amount-desc",
    });
    const reports = rows.slice(1);
    assert.deepEqual(reports.map(({ action, case: mark, request: { body } }) => [action, mark, body.dateRangeStart, body.dateRangeEnd,
        body.amountShown, body.summaryFilter.groups]), ["project", "project-user"].flatMap((groups) =>
        ["hide_amount", "earned", "cost", "profit"].map((measure) => ["reports.summary", "readonly-order-" + groups + "-" + measure,
            "2026-01-01T00:00:00.000Z", "2026-11-30T23:59:59.999Z", measure.toUpperCase(), groups === "project" ? ["PROJECT"] : ["PROJECT", "USER"]])));
    assert.ok(reports.every(({ request: { body } }) => !body.users && !body.projects && !body.summaryFilter.sortColumn));
    const kept = ["groupOne", "rank", "nameRank", "idRank", "amount", "duration", "children"];
    for (const { response } of reports) {
        JSON.stringify(response, (key, value) => {
            assert.ok(/^\d*$/.test(key) || kept.includes(key), key);
            assert.notEqual(typeof value, "string");
            return value;
        });
    }
    assert.deepEqual(reports[1].response.groupOne.map(({ rank, nameRank, idRank, amount, duration }) =>
        [rank, nameRank, idRank, amount, duration]), [[1, 3, 3, 20, 100], [2, 2, 1, 10, 300], [3, 1, 2, 30, 200]]);
});

test("a refused read-only summary keeps its status, the rest still run and an order that no key follows is named none", async () => {
    const { run, rows } = readOnlySandbox("summary-order-readonly", orderReply(true));
    const orders = await run();
    assert.equal(Object.keys(orders).length, 8);
    assert.equal(orders["readonly-order-project-earned"], "none");
    assert.equal(orders["readonly-order-project-user-earned"], "none-children-idRank-desc+nameRank-desc+amount-asc+amount-desc");
    assert.equal(orders["readonly-order-project-user-profit"], "http-400");
    assert.deepEqual(rows.at(-1).response, { code: 501 });
});
