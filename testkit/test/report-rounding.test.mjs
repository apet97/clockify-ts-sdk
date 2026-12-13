import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ServerResponse } from "node:http";
import { Readable } from "node:stream";
import test from "node:test";

import { seedWorkspace } from "../scenarios.mjs";

// Use the server's normal HTTP handler without opening a socket.
async function report(mock, kind, body, status = 200) {
    const req = Object.assign(Readable.from([JSON.stringify(body)]), {
        method: "POST", headers: {}, url: "/api/v1/workspaces/" + mock.workspaceId + "/reports/" + kind,
    });
    const res = new ServerResponse(req);
    const payload = await new Promise((resolve) => {
        res.end = resolve;
        mock.server.emit("request", req, res);
    });
    assert.equal(res.statusCode, status);
    return JSON.parse(payload);
}

const captures = [
    ["nearest-10", "20261213045513391", "Round to nearest"],
    ["nearest-15", "20261213044720622", "Round to nearest"],
    ["up-15", "20261213044801916", "Round up to"],
    ["down-15", "20261213044849077", "Round down to"],
];

function detail(data) {
    return new Map(data.timeentries.map(({ _id, amount, timeInterval: { start, end, duration } }) =>
        [_id, { start: Date.parse(start), end: Date.parse(end), duration, amount }]));
}

function groups(data) {
    return new Map(data.groupOne.map(({ _id, duration, amounts }) => [_id, { duration, amounts }]));
}

for (const [reportRounding, stamp, rule] of captures) {
    test(reportRounding + " reproduces observed entry times, prices and daily groups", async () => {
        const file = "../../spec/evidence/cassettes/elevation/reports-rounding-" + reportRounding + "-" + stamp + ".json";
        const { rows } = JSON.parse(readFileSync(new URL(file, import.meta.url), "utf8"));
        const project = rows.find((row) => row.case === "priced-project").response;
        const entries = rows.find((row) => row.operationId === "getWorkspacesWorkspaceIdUserUserIdTimeEntries")
            .response.filter((entry) => entry.projectId === project.id);
        assert.equal(entries.length, 7);
        const mock = seedWorkspace({
            workspaceId: project.workspaceId, userId: entries[0].userId, reportRounding,
            seed: { projects: [project], entries },
        });
        assert.deepEqual(mock.workspace.workspaceSettings.round, { round: rule, minutes: reportRounding.split("-")[1] });
        const before = structuredClone(mock.state.entries);
        for (const control of ["requested", "control", "omitted"]) {
            for (const kind of ["summary", "detailed"]) {
                const { request, response } = rows.find((row) => row.case === control + "-" + kind);
                const actual = await report(mock, kind, request.body);
                const [expected] = response.totals;
                // The evidence projector redacts the synthetic empty group ID.
                assert.deepEqual(actual.totals, [{ ...expected, _id: "" }]);
                if (kind === "detailed") assert.deepEqual(detail(actual), detail(response));
                else assert.deepEqual(groups(actual), groups(response));
            }
        }
        assert.deepEqual(mock.state.entries, before);
    });
}

const measures = JSON.parse(readFileSync(new URL(
    "../../spec/evidence/cassettes/elevation/reports-measures-20261213050121455.json", import.meta.url,
), "utf8")).rows;
const shortMeasures = JSON.parse(readFileSync(new URL(
    "../../spec/evidence/cassettes/elevation/reports-measures-rounded-20261213091208931.json", import.meta.url,
), "utf8")).rows;

function measureFixture(options = {}, rows = measures) {
    const project = rows.find((row) => row.case === "measure-project").response;
    const entries = rows.find((row) => row.case === "entry-rates" || row.case === "comparison-rates").response;
    return seedWorkspace({
        workspaceId: project.workspaceId, userId: entries[0].userId, reportRounding: "nearest-15",
        seed: { projects: [project], entries }, ...options,
    });
}

function measureControl(kind, amountShown, rows = measures, rounding = false) {
    return rows.find((row) => row.role === "owner" && row.request.path.endsWith("/reports/" + kind) &&
        row.request.body?.amountShown === amountShown && row.request.body.rounding === rounding);
}

function prices({ timeentries }) {
    return timeentries.map(({ _id, billable, rate, costRate, currency, amount, timeInterval }) =>
        ({ _id, billable, rate, costRate, currency, amount, timeInterval }));
}

for (const [label, rows, rounding] of [
    ["two hours", measures, false], ["short entries", shortMeasures, false], ["nearest 15", shortMeasures, true],
]) {
    for (const measure of ["HIDE_AMOUNT", "EARNED", "COST", "PROFIT"]) {
        test("owner " + measure + " matches all three reports for " + label, async () => {
            const mock = measureFixture({}, rows);
            const before = structuredClone(mock.state.entries);
            for (const kind of ["summary", "detailed", "weekly"]) {
                const { request, response } = measureControl(kind, measure, rows, rounding);
                const result = await report(mock, kind, request.body);
                assert.deepEqual(result.totals, [{ ...response.totals[0], _id: "" }]);
                if (kind === "summary") assert.deepEqual(result.groupOne, response.groupOne);
                else if (kind === "weekly") {
                    // Account display names are masked by the evidence projector.
                    assert.deepEqual(result.groupOne.map((group) => ({ ...group, name: "Example" })), response.groupOne);
                } else {
                    assert.deepEqual(prices(result), prices(response));
                    for (const page of [1, 2, 3]) {
                        const slice = await report(mock, kind, { ...request.body, detailedFilter: { page, pageSize: 1 } });
                        assert.deepEqual(slice.totals, result.totals);
                        assert.deepEqual(prices(slice), prices(response).slice(page - 1, page));
                    }
                }
            }
            assert.deepEqual(mock.state.entries, before);
        });
    }
}

test("cost and profit leave unmeasured rates, periods, user scopes and rounding requests unanswered", async () => {
    for (const measure of ["COST", "PROFIT"]) {
        const { request: { body } } = measureControl("summary", measure);
        const mock = measureFixture();
        for (const patch of [
            { rounding: true }, { rounding: undefined }, { users: undefined }, { timeZone: "America/Chicago" },
            { dateRangeEnd: "2026-12-02T00:00:00Z" }, { summaryFilter: { groups: ["USER"] } },
        ]) {
            assert.equal((await report(mock, "summary", { ...body, ...patch }, 404)).code, "not_found");
        }
        const original = measures.find((row) => row.case === "entry-rates").response[0];
        const nonbillable = mock.state.entries.find((row) => row.id === original.id);
        for (const change of [
            { costRate: null }, { costRate: { amount: 4800, currency: "EUR" } },
            { hourlyRate: { amount: 7200, currency: "USD" } }, { billable: true }, { isLocked: true },
            { timeInterval: { ...original.timeInterval, end: null } },
        ]) {
            Object.assign(nonbillable, original, change);
            assert.equal((await report(mock, "summary", body, 404)).code, "not_found");
        }
        Object.assign(nonbillable, original);
        mock.state.projects.find((row) => row.id === original.projectId).archived = true;
        assert.equal((await report(mock, "summary", body, 404)).code, "not_found");
        // A measured permission denial has priority over the local fixture guard.
        await report(measureFixture({ role: "member", profile: "d" }), "summary", body, 403);
    }
});

test("the single-currency fixture does not introduce costs into historical or multi-currency reports", async () => {
    for (const options of [{ reportRounding: undefined }, { scenarios: ["multiple-currencies"] }]) {
        const mock = measureFixture(options);
        for (const measure of ["COST", "PROFIT"]) {
            const result = await report(mock, "detailed", measureControl("detailed", measure).request.body);
            assert.equal(result.totals[0].entriesCount, 2);
            assert.deepEqual(result.totals[0].amounts, []);
            assert.ok(result.timeentries.every((row) => row.costRate === undefined && row.amount === undefined));
        }
    }
});

test("weekly group amounts on hidden requests stay local to the exact owner fixture", async () => {
    const { request: { body } } = measureControl("weekly", "HIDE_AMOUNT", shortMeasures, true);
    for (const options of [
        { role: "member" }, { role: "project_manager" }, { role: "team_manager" },
        { reportRounding: "nearest-10" }, { scenarios: ["multiple-currencies"] },
    ]) {
        const result = await report(measureFixture(options, shortMeasures), "weekly", body);
        assert.deepEqual(result, { totals: [], groupOne: [] });
    }
    const owner = measureFixture({}, shortMeasures);
    for (const patch of [
        { projects: undefined }, { users: undefined }, { dateRangeEnd: "2026-12-06T23:59:59.999Z" },
        { weeklyFilter: { group: "PROJECT", subgroup: "TIME" } },
    ]) {
        assert.deepEqual(await report(owner, "weekly", { ...body, ...patch }), { totals: [], groupOne: [] });
    }
});

test("short cost and profit fixtures do not extrapolate to another rounding rule or duration", async () => {
    for (const kind of ["summary", "detailed", "weekly"]) for (const measure of ["COST", "PROFIT"]) {
        const { request: { body } } = measureControl(kind, measure, shortMeasures, true);
        const another = measureFixture({ reportRounding: "up-15" }, shortMeasures);
        assert.equal((await report(another, kind, body, 404)).code, "not_found");
        const changed = measureFixture({}, shortMeasures);
        const row = changed.state.entries.find((entry) => entry.projectId === body.projects.ids[0] && entry.billable);
        row.timeInterval.end = "2026-12-01T10:22:30Z";
        assert.equal((await report(changed, kind, body, 404)).code, "not_found");
    }
});

const hour = (hhmm) => "2026-12-14T" + hhmm + ":00Z";
const period = { dateRangeStart: hour("10:00"), dateRangeEnd: hour("12:00"), timeZone: "UTC", rounding: true };

function sample(start, currency, amount, billable = true) {
    const time = hour(start);
    return {
        billable, hourlyRate: currency ? { amount, currency } : null,
        timeInterval: { start: time, end: new Date(Date.parse(time) + 1_350_000).toISOString(), duration: "PT22M30S" },
    };
}

test("rounding precedes pagination, keeps the upper boundary exclusive and prices each currency separately", async () => {
    const mock = seedWorkspace({
        scenarios: ["multiple-currencies"], reportRounding: "up-15",
        seed: { entries: [
            sample("10:00", "USD", 901), sample("10:30", "USD", 901), sample("11:00", "EUR", 803),
            sample("11:30", "EUR", 803, false), sample("12:00", "USD", 8000),
        ] },
    });
    const single = await report(mock, "detailed", {
        ...period, amountShown: "EARNED", detailedFilter: { page: 1, pageSize: 1 },
    });
    assert.equal(single.timeentries.length, 1);
    assert.equal(single.timeentries[0].amount, 451);
    const [total] = single.totals;
    assert.equal(total.entriesCount, 4);
    assert.equal(total.totalTime, 7200);
    assert.equal(total.totalBillableTime, 5400);
    assert.equal(total.totalAmount, null);
    assert.deepEqual(total.totalAmountByCurrency, [{ currency: "USD", amount: 901 }, { currency: "EUR", amount: 401.5 }]);
    assert.deepEqual(total.amounts, [{
        type: "EARNED", amountByCurrency: [{ currency: "USD", amount: 901 }, { currency: "EUR", amount: 402 }],
    }]);
    const summary = await report(mock, "summary", { ...period, summaryFilter: { groups: ["USER"] } });
    assert.deepEqual(summary.totals, single.totals);
});

test("missing rates withhold a total and hidden reports still round time without revealing prices", async () => {
    const mock = seedWorkspace({ reportRounding: "down-15", seed: { entries: [
        sample("10:00", "USD", 901), sample("11:00"),
    ] } });
    const missing = await report(mock, "detailed", { ...period, amountShown: "EARNED" });
    assert.equal(missing.totals[0].totalTime, 1800);
    assert.deepEqual(missing.totals[0].amounts, []);
    assert.equal(missing.totals[0].totalAmountByCurrency, undefined);
    assert.equal(missing.timeentries[1].amount, undefined);
    const hidden = await report(mock, "detailed", { ...period, amountShown: "HIDE_AMOUNT" });
    assert.equal(hidden.totals[0].totalBillableTime, 1800);
    assert.deepEqual(hidden.totals[0].amounts, []);
    assert.ok(hidden.timeentries.every((row) => row.amount === undefined && row.rate === undefined));
    const restricted = seedWorkspace({ role: "member", profile: "d", reportRounding: "down-15" });
    await report(restricted, "summary", { ...period, amountShown: "EARNED" }, 403);
});

test("only an explicit, measured profile changes existing fixtures", async () => {
    for (const reportRounding of ["nearest-7", "up-10", "constructor", null]) {
        assert.throws(() => seedWorkspace({ reportRounding }), /rounding profile/);
    }
    const seed = { entries: [sample("10:00", "USD", 900)] };
    const configured = seedWorkspace({ reportRounding: "nearest-15", seed });
    const weekly = { ...period, weeklyFilter: { group: "USER", subgroup: "TIME" } };
    assert.deepEqual(await report(configured, "weekly", weekly), { totals: [], groupOne: [] });
    for (const scenarios of [[], ["multiple-currencies"]]) {
        const mock = seedWorkspace({ scenarios, seed });
        const original = await report(mock, "detailed", { ...period, rounding: false });
        const requested = await report(mock, "detailed", period);
        assert.deepEqual(requested, original);
        const sampleRow = original.timeentries.find((row) => row.timeInterval.start === hour("10:00"));
        assert.equal(sampleRow.timeInterval.duration, 1350);
        assert.equal(sampleRow.amount, scenarios.length ? 337.5 : undefined);
    }
});
