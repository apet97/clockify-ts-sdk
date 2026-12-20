import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";

import { createClockifyEmulator } from "../emulator.mjs";
import { MOCK_ROLE_FIXTURES } from "../mock-clockify-server.mjs";

const measured = existsSync(new URL("../../spec/evidence/cassettes/elevation/" +
    "capabilities-sweep-full-baseline-20261214001756817.json", import.meta.url));
const project = "1".repeat(24), task = "2".repeat(24), tag = "3".repeat(24), entry = "4".repeat(24);
const description = "Support rotation";
const zero = { amount: 0, currency: "USD" };

function fixture(role, linked = false, changes = {}) {
    const record = {
        id: entry, description, type: "REGULAR", isLocked: false, billable: false, tagIds: [tag],
        projectId: linked ? project : null, taskId: linked ? task : null,
        timeInterval: { start: "2026-12-01T10:00:00Z", end: "2026-12-01T10:01:00Z", duration: "PT1M", timeZone: "Europe/Belgrade" },
        ...(role === "owner" && { costRate: zero, hourlyRate: zero }), ...changes,
    };
    return createClockifyEmulator({
        role, rateLimit: false, seed: {
            projects: [{ id: project, name: "Billing", public: true, archived: false }],
            tasks: [{ id: task, name: "Review", status: "ACTIVE", projectId: project }],
            tags: [{ id: tag, name: "Follow-up", archived: false }],
            entries: [record],
        },
    });
}

function request(local, kind, amountShown = "HIDE_AMOUNT", overrides = {}) {
    const linked = local.state.entries.find((e) => e.id === entry).projectId;
    const week = kind === "weekly";
    const filters = { summary: { groups: ["PROJECT", linked ? "USER" : "TASK"] },
        weekly: { group: "USER", subgroup: "TIME" }, detailed: { page: 1, pageSize: 5 } };
    const body = {
        amountShown, description, exportType: "JSON", rounding: false, timeZone: "UTC",
        dateRangeStart: week ? "2026-11-29T00:00:00.000Z" : "2026-12-01T00:00:00Z",
        dateRangeEnd: week ? "2026-12-05T23:59:59.999Z" : "2026-12-01T23:59:59.999Z",
        users: { ids: [local.userId], contains: "CONTAINS", status: "ALL" },
        ...(linked && { projects: { ids: [project], contains: "CONTAINS" } }),
        [kind + "Filter"]: filters[kind], ...overrides,
    };
    return local.fetch("/workspaces/" + local.workspaceId + "/reports/" + kind, {
        method: "POST", body: JSON.stringify(body),
    });
}

test("one seeded minute retains its task, timezone and filtered report groups across all four roles", async () => {
    for (const role of ["owner", "team_manager", "project_manager", "member"]) {
        for (const linked of [false, true]) {
            const local = fixture(role, linked);
            const before = structuredClone(local.state.entries);
            const summary = await request(local, "summary");
            const detailed = await request(local, "detailed");
            const weekly = await request(local, "weekly");
            for (const result of [summary, detailed, weekly]) {
                assert.equal(result.status, measured ? 200 : 501);
                assert.equal(result.headers.get("X-Clockify-Emulator"), measured ? "observed" : "unknown");
            }
            assert.deepEqual(local.state.entries, before);
            if (!measured) continue;
            const group = (await summary.json()).groupOne[0];
            assert.equal(group._id, linked ? project : null);
            assert.equal(group.children[0]._id, linked ? local.userId : null);
            assert.equal(group.children[0].duration, 60);
            assert.deepEqual(group.amounts, []);
            assert.equal(detailed.headers.get("Last-Page"), "true");
            const detail = (await detailed.json()).timeentries[0];
            assert.equal(detail._id, entry);
            assert.equal(detail.taskId, linked ? task : null);
            assert.equal(detail.timeInterval.duration, 60);
            assert.equal(detail.timeInterval.timeZone, "Europe/Belgrade");
            assert.equal(detail.tags[0]._id, tag);
            assert.ok(!("rate" in detail) && !("costRate" in detail) && !("amount" in detail));
            const week = await weekly.json();
            assert.equal(week.totals[0].entriesCount, 1);
            assert.equal(week.totals[0].totalBillableTime, 0);
            assert.equal(week.totals[0].totalTime, 60);
            assert.deepEqual(week.totalsByDay.map(d => d.duration), [0, 0, 60, 0, 0, 0, 0]);
            assert.equal(week.totalsByDay[2].amountByCurrency[0].currency, role === "owner" ? "USD" : null);
            assert.equal(Object.hasOwn(week.groupOne[0], "amount"), role === "owner");
        }
    }
});

test("an inferred admin report uses the owner's HTTP recording and honors page faults", async () => {
    const owner = fixture("owner", true);
    const admin = fixture("admin", true, { hourlyRate: zero, costRate: zero });
    const expected = await request(owner, "detailed");
    const result = await request(admin, "detailed");
    assert.equal(result.status, 200);
    assert.equal(result.headers.get("Last-Page"), "true");
    assert.deepEqual(await result.json(), await expected.json());
    const { source, httpSource } = admin.requests.at(-1);
    assert.equal(source, "spec/evidence/capability-roles.json#/admin");
    assert.equal(httpSource, owner.requests.at(-1).source);
    admin.inject({ kind: "skip-page", operation: "reports.detailed", page: 1, remaining: 1 });
    const skipped = await request(admin, "detailed");
    assert.equal(skipped.headers.get("Last-Page"), "false");
    assert.deepEqual((await skipped.json()).timeentries, []);
    assert.equal((await request(admin, "detailed")).headers.get("Last-Page"), "true");
});

test("explicit zero USD controls retain the weekly child minute and omit the PROFIT detail rate", async () => {
    const local = fixture("owner", true);
    for (const measure of ["EARNED", "COST", "PROFIT"]) {
        const summary = await request(local, "summary", measure);
        const detailed = await request(local, "detailed", measure);
        const weekly = await request(local, "weekly", measure);
        for (const result of [summary, detailed, weekly]) assert.equal(result.status, measured ? 200 : 501);
        if (!measured) continue;
        const [total] = (await summary.json()).totals;
        assert.equal(total.totalTime, 60);
        assert.equal(total.amounts[0].type, measure);
        assert.equal(total.amounts[0].value, 0);
        const detail = (await detailed.json()).timeentries[0];
        assert.equal(detail.costRate, 0);
        assert.equal(Object.hasOwn(detail, "rate"), measure !== "PROFIT");
        const week = await weekly.json();
        assert.equal(week.totals[0].totalTime, 60);
        assert.equal(week.totalsByDay[2].duration, 0);
        assert.equal(week.groupOne[0].days[2].duration, 0);
        assert.equal(week.groupOne[0].children[0].days[2].duration, 60);
    }
});

test("no inferred rates, people, currency, duplicate descriptions or alternate report shapes", async () => {
    for (const change of [{ hourlyRate: null }, { costRate: undefined }, { hourlyRate: { amount: 20, currency: "USD" } },
        { costRate: { amount: 0, currency: "EUR" } }, { billable: true }, { isLocked: true }, { type: "BREAK" },
        { approvalStatus: "APPROVED" }, { customFieldValues: [{ value: "Other" }] }]) {
        const local = fixture("owner", true, change);
        // Outside the minute control the request is a general, description-filtered report computed from
        // state, or a 501 that names the missing fact. It never reuses the control's recorded answer.
        const response = await request(local, "summary", "COST");
        assert.ok([200, 501].includes(response.status), String(response.status));
    }
    const local = fixture("owner");
    for (const options of [{ rounding: true }, { dateRangeEnd: "2026-12-02T23:59:59.999Z" }, { timeZone: undefined },
        { summaryFilter: { groups: ["CLIENT"] } }, { exportType: "CSV" }]) {
        assert.equal((await request(local, "summary", "HIDE_AMOUNT", options)).status, 501);
    }
    const row = local.state.entries.find(e => e.id === entry);
    local.state.entries.push({ ...row, id: "5".repeat(24), description: description + " overlap" });
    assert.equal((await request(local, "weekly")).status, 501);
    local.state.entries.pop();
    // A second workspace currency leaves the minute control and prices each currency separately.
    local.workspace.currencies.push({ code: "EUR", isDefault: false });
    assert.equal((await request(local, "detailed")).status, 200);
    local.workspace.currencies.pop();
    delete local.state.users.find(user => user.id === local.userId).roles;
    assert.equal((await request(local, "summary")).status, 501);
});

const client = "6".repeat(24), internal = "7".repeat(24), other = MOCK_ROLE_FIXTURES.otherUserId;
const usd = (amount) => ({ amount, currency: "USD" });
const paid = {
    id: "8".repeat(24), description: "Paid", projectId: project, taskId: null, tagIds: [tag], billable: true,
    type: "REGULAR", isLocked: false, hourlyRate: usd(7200), costRate: usd(4800),
    timeInterval: { start: "2026-12-01T10:00:00Z", end: "2026-12-01T10:22:29Z", duration: "PT22M29S", timeZone: "America/Los_Angeles" },
};
const unpaid = {
    id: "9".repeat(24), userId: other, description: "Unpaid", projectId: internal, taskId: null, tagIds: null, billable: false,
    type: "REGULAR", isLocked: false, hourlyRate: usd(0), costRate: usd(4800),
    timeInterval: { start: "2026-12-02T10:00:00Z", end: "2026-12-02T10:30:01Z", duration: "PT30M1S", timeZone: "Europe/Belgrade" },
};

function seeded(options = {}, entries = [paid, unpaid]) {
    return createClockifyEmulator({ rateLimit: false, ...options, seed: {
        clients: [{ id: client, name: "Acme" }],
        projects: [{ id: project, name: "Billing", public: true, clientId: client },
            { id: internal, name: "Internal", public: true, clientId: null }],
        tags: [{ id: tag, name: "Follow-up" }], entries,
    } });
}

async function report(local, changes = {}, status = 200, kind = status === 501 ? "unknown" : "observed") {
    const verb = changes.summaryFilter ? "summary" : "detailed";
    const response = await local.fetch("/workspaces/" + local.workspaceId + "/reports/" + verb, {
        method: "POST", body: JSON.stringify({
            dateRangeStart: "2026-11-29T00:00:00.000Z", dateRangeEnd: "2026-12-05T23:59:59.999Z", timeZone: "UTC",
            amountShown: "HIDE_AMOUNT", ...(verb === "detailed" && { detailedFilter: { page: 1, pageSize: 50 } }), ...changes,
        }),
    });
    assert.equal(response.status, status);
    assert.equal(response.headers.get("X-Clockify-Emulator"), kind);
    return { page: response.headers.get("Last-Page"), body: await response.json() };
}

const rows = {
    unpaid: {
        _id: unpaid.id, description: "Unpaid", userId: other, billable: false, projectId: internal, taskId: null,
        timeInterval: { start: "2026-12-02T10:00:00Z", end: "2026-12-02T10:30:01Z", duration: 1801, timeZone: "Europe/Belgrade" },
        tagIds: null, approvalRequestId: null, type: "REGULAR", isLocked: false, currency: "USD",
    },
    paid: {
        _id: paid.id, description: "Paid", userId: "0".repeat(23) + "2", billable: true, projectId: project, taskId: null,
        timeInterval: { start: "2026-12-01T10:00:00Z", end: "2026-12-01T10:22:29Z", duration: 1349, timeZone: "America/Los_Angeles" },
        tags: [{ _id: tag, name: "Follow-up" }], approvalRequestId: null, type: "REGULAR", isLocked: false, currency: "USD",
        clientId: client,
    },
};
const hidden = { _id: "", totalTime: 3150, totalBillableTime: 0, entriesCount: 2, amounts: [], numOfCurrencies: 1, totalAmount: 0, totalAmountByCurrency: {} };

test("an owner's detailed report filters, sorts and pages the seeded entries with totals for every page", { skip: !measured }, async () => {
    const local = seeded();
    const before = structuredClone(local.state.entries);
    assert.deepEqual(await report(local), { page: "true", body: { totals: [hidden], timeentries: [rows.unpaid, rows.paid] } });
    assert.deepEqual(local.state.entries, before);
    const only = (filter) => ({ ids: [filter], contains: "CONTAINS" });
    for (const [filter, row] of [[{ projects: only(project) }, rows.paid], [{ clients: only(client) }, rows.paid],
        [{ users: only(other) }, rows.unpaid], [{ users: { ...only(other), status: "ALL" } }, rows.unpaid]]) {
        const { totals: [total], timeentries } = (await report(local, filter)).body;
        assert.deepEqual(timeentries, [row]);
        assert.equal(total.totalTime, row.timeInterval.duration);
    }
    for (const [page, row, last] of [[1, rows.unpaid, "false"], [2, rows.paid, "true"]]) {
        const result = await report(local, { detailedFilter: { page, pageSize: 1 } });
        assert.deepEqual(result, { page: last, body: { totals: [hidden], timeentries: [row] } });
    }
    assert.match((await report(local, { detailedFilter: { page: 3, pageSize: 1 } }, 501)).body.message, /page past the last entry/);
    local.inject({ kind: "repeat-page", operation: "reports.detailed", page: 2, remaining: 1 });
    const repeated = await report(local, { detailedFilter: { page: 2, pageSize: 1 } }, 200, "synthetic");
    assert.deepEqual(repeated, { page: "false", body: { totals: [hidden], timeentries: [rows.unpaid] } });
    for (const amountShown of ["HIDE_AMOUNT", "EARNED", undefined]) {
        const empty = (await report(local, { amountShown, dateRangeEnd: "2026-11-30T23:59:59.999Z" })).body;
        assert.deepEqual(empty, { totals: [null], timeentries: [] });
    }
    assert.match(local.requests.at(-1).source, /^spec\/evidence\/cassettes\/elevation\/.+#rows\/\d+$/);
});

test("measures, rounding and the requested time zone follow the recorded report rules", { skip: !measured }, async () => {
    const local = seeded();
    const cost = { costRate: 4800, costAmount: 2401.3333333333335, profitAmount: -2401.3333333333335 };
    const income = { costRate: 4800, costAmount: 1798.6666666666667, profitAmount: 899.3333333333333 };
    const expected = {
        EARNED: [{ amount: 0, rate: 0, ...cost }, { amount: 2698, rate: 7200, ...income }, 2698, 1349],
        COST: [{ amount: 2401, rate: 4800, ...cost }, { amount: 1799, rate: 4800, ...income }, 4200, 0],
        PROFIT: [{ amount: -2401, ...cost }, { amount: 899, ...income }, -1502.0000000000002, 0],
    };
    for (const [amountShown, [first, second, sum, billable]] of Object.entries(expected)) {
        const { totals: [total], timeentries } = (await report(local, { amountShown })).body;
        assert.deepEqual(timeentries, [{ ...rows.unpaid, ...first }, { ...rows.paid, ...second }]);
        assert.deepEqual(total, { ...hidden, totalBillableTime: billable, totalAmount: sum,
            amounts: [{ type: amountShown, value: sum, amountByCurrency: [{ currency: "USD", amount: Math.round(sum) }] }],
            totalAmountByCurrency: [{ currency: "USD", amount: sum }] });
    }
    assert.deepEqual((await report(local, { amountShown: undefined })).body.totals[0].totalAmount, 2698);
    const rounded = (await report(local, { amountShown: "EARNED", rounding: true })).body;
    assert.deepEqual(rounded.timeentries.map(({ timeInterval: { end, duration }, amount }) => [end, duration, amount]),
        [["2026-12-02T10:30:00Z", 1800, 0], ["2026-12-01T10:15:00Z", 900, 1800]]);
    assert.deepEqual([rounded.totals[0].totalTime, rounded.totals[0].totalBillableTime, rounded.totals[0].totalAmount], [2700, 900, 1800]);
    const day = { dateRangeStart: "2026-12-01T00:00:00Z", dateRangeEnd: "2026-12-01T23:59:59.999Z" };
    assert.deepEqual((await report(local, day)).body.timeentries, [rows.paid]);
    assert.deepEqual((await report(local, { ...day, timeZone: "Pacific/Pago_Pago" })).body.timeentries, [rows.unpaid]);
});

test("an owner's summary groups one project, or one project and user, with the detailed totals", { skip: !measured }, async () => {
    const shared = { ...unpaid, projectId: project, id: "a".repeat(24) };
    const local = seeded({}, [paid, shared]);
    const owner = local.state.users.find((user) => user.id === rows.paid.userId);
    const groups = (...names) => ({ summaryFilter: { groups: names } });
    const billing = { currency: "USD", _id: project, name: "Billing" };
    assert.deepEqual((await report(local, groups("PROJECT"))).body,
        { totals: [hidden], groupOne: [{ ...billing, duration: 3150, amounts: [] }] });
    const earned = { amounts: [{ type: "EARNED", value: 2698, amountByCurrency: [{ currency: "USD", amount: 2698 }] }], amount: 2698 };
    const own = { users: { ids: [owner.id], contains: "CONTAINS" }, amountShown: "EARNED" };
    const { totals: [total], groupOne } = (await report(local, { ...groups("PROJECT", "USER"), ...own })).body;
    assert.deepEqual(groupOne, [{ ...billing, duration: 1349, ...earned, children: [{ duration: 1349, ...earned, _id: owner.id, name: owner.name }] }]);
    assert.deepEqual([total.totalTime, total.totalBillableTime, total.totalAmount], [1349, 1349, 2698]);
    assert.deepEqual((await report(local, { ...groups("PROJECT"), dateRangeEnd: "2026-11-30T23:59:59.999Z" })).body,
        { totals: [], groupOne: [] });
    // An empty summary with amounts is unrecorded; model decisions answer it with the recorded empty shape.
    const empty = { ...groups("PROJECT", "USER"), amountShown: "EARNED", dateRangeEnd: "2026-11-30T23:59:59.999Z" };
    assert.match((await report(local, empty, 501)).body.message, /empty report/);
    assert.deepEqual((await report(seeded({ decisions: "model" }), empty)).body, { totals: [], groupOne: [] });
    const loose = seeded({}, [{ ...paid, projectId: null, tagIds: null }]);
    assert.match((await report(loose, groups("PROJECT"), 501)).body.message, /without a project/);
    assert.match((await report(local, { ...groups("PROJECT"), amountShown: "EARNED", amounts: ["EARNED"] }, 501)).body.message, /amounts/);
    for (const filter of [{ groups: ["USER"] }, { groups: ["PROJECT"], sortColumn: "GROUP" }]) {
        assert.match((await report(local, { summaryFilter: filter }, 501)).body.message, /summaryFilter/);
    }
});

test("a summary orders projects and users by descending name and refuses two groups with one name", { skip: !measured }, async () => {
    const local = seeded({}, [paid, unpaid, { ...unpaid, projectId: project, id: "a".repeat(24) }]);
    const owner = rows.paid.userId, named = (table, id, name) => { local.state[table].find((row) => row.id === id).name = name; };
    const order = async (status) => {
        const { body } = await report(local, { summaryFilter: { groups: ["PROJECT", "USER"] } }, status);
        return status ? body.message : body.groupOne.map(({ _id, duration, children }) =>
            [_id, duration, children.map((child) => [child._id, child.duration])]);
    };
    named("projects", project, "Zeta");
    named("users", other, "Adam");
    assert.deepEqual(await order(), [[project, 3150, [[owner, 1349], [other, 1801]]], [internal, 1801, [[other, 1801]]]]);
    named("users", other, "Mock User");
    assert.match(await order(501), /share a name/);
    named("users", other, "Adam");
    named("projects", internal, "Zeta");
    assert.match(await order(501), /share a name/);
});

test("a report reads entries through the time entry visibility delay", { skip: !measured }, async () => {
    const local = seeded({ visibilityDelayMs: { timeEntries: 2000 } }, []);
    const created = await local.fetch("/workspaces/" + local.workspaceId + "/time-entries", { method: "POST", body: JSON.stringify({
        start: "2026-12-01T12:34:00Z", end: "2026-12-01T12:35:00Z", description: "Late", billable: false,
    }) });
    assert.equal(created.status, 201);
    const { id } = await created.json();
    assert.deepEqual((await report(local)).body, { totals: [null], timeentries: [] });
    await local.advance(2000);
    const { timeentries: [row] } = (await report(local)).body;
    assert.deepEqual([row._id, row.timeInterval], [id, { start: "2026-12-01T12:34:00Z", end: "2026-12-01T12:35:00Z", duration: 60, timeZone: "UTC" }]);
});

test("a created entry takes zero or project USD rates, which write replies omit and members read as null", { skip: !measured }, async () => {
    const path = local => "/workspaces/" + local.workspaceId + "/time-entries";
    async function rates(local, start, end, changes) {
        const created = await local.fetch(path(local), { method: "POST", body: JSON.stringify({ start, end, ...changes }) });
        assert.equal(created.status, 201);
        const reply = await created.json();
        assert.deepEqual([reply.hourlyRate, reply.costRate], [undefined, undefined]);
        const read = await (await local.fetch(path(local) + "/" + reply.id)).json();
        return [read.hourlyRate, read.costRate];
    }
    const local = seeded({}, []);
    Object.assign(local.state.projects.find(row => row.id === internal), { hourlyRate: usd(7200), costRate: usd(4800) });
    assert.deepEqual(await rates(local, "2026-12-01T09:00:00Z", "2026-12-01T10:00:00Z", { description: "Plain" }), [usd(0), usd(0)]);
    const internalWork = { description: "Internal", projectId: internal };
    assert.deepEqual(await rates(local, "2026-12-01T11:00:00Z", "2026-12-01T12:00:00Z", internalWork), [usd(0), usd(4800)]);
    const { totals: [total], timeentries } = (await report(local, { amountShown: "EARNED" })).body;
    assert.deepEqual(timeentries.map(row => [row.description, row.amount, row.costAmount]), [["Internal", 0, 4800], ["Plain", 0, 0]]);
    assert.equal(total.totalAmount, 0);
    local.workspace.hourlyRate = usd(5000);
    const unknown = { description: "Workspace rate" };
    assert.deepEqual(await rates(local, "2026-12-02T09:00:00Z", "2026-12-02T10:00:00Z", unknown), [undefined, undefined]);
    const member = seeded({ role: "member" }, []);
    assert.deepEqual(await rates(member, "2026-12-01T09:00:00Z", "2026-12-01T10:00:00Z", { description: "Own" }), [null, null]);
});

test("roles without rate access are refused amounts and see only their own rows", { skip: !measured }, async () => {
    const local = seeded({ role: "member" }, [{ ...unpaid, userId: undefined }]);
    const own = { ids: [local.userId], contains: "CONTAINS" };
    assert.equal((await report(local, { amountShown: "EARNED", users: own }, 403)).body.code, 403);
    const { timeentries } = (await report(local, { users: own })).body;
    assert.deepEqual(timeentries.map((row) => row.userId), [local.userId]);
    assert.match((await report(local, {}, 501)).body.message, /other users/);
    const summary = (await report(local, { users: own, summaryFilter: { groups: ["PROJECT"] } })).body;
    assert.deepEqual(summary.groupOne.map((group) => [group._id, group.duration, group.amount]), [[internal, 1801, undefined]]);
});

test("report requests and entries outside the recordings stay unknown and name the missing fact", { skip: !measured }, async () => {
    const cases = [
        [{ timeZone: undefined }, [], /timeZone/],
        [{ timeZone: "Mars/Olympus" }, [], /timeZone/],
        [{ dateRangeStart: "2026-12-06T00:00:00Z" }, [], /dateRange/],
        [{ amountShown: "COST", dateRangeEnd: "2026-11-30T23:59:59.999Z" }, [], /empty/],
        [{ amountShown: "PROFIT", dateRangeEnd: "2026-11-30T23:59:59.999Z" }, [], /empty/],
        [{ projects: { ids: [project], contains: "DOES_NOT_CONTAIN" } }, [], /projects/],
        [{ projects: { ids: [project], contains: "CONTAINS", status: "ACTIVE" } }, [], /"status" key of the projects filter/],
        [{ projects: { ids: [project], contains: "CONTAINS", "": 1 } }, [], /"" key of the projects filter/],
        [{ "": "x" }, [], /report field ""/],
        ...[{ amountShown: "EARNED", amounts: ["EARNED"] }, { amounts: ["COST", "EARNED"] }].map((change) => [change, [], /group and per-currency/]),
        [{}, [{ ...paid, id: "a".repeat(24), timeInterval: { ...paid.timeInterval, end: null } }], /running/],
        [{}, [{ ...paid, id: "a".repeat(24), timeInterval: { start: "2026-11-28T23:00:00Z", end: "2026-11-29T01:00:00Z" } }], /range/],
        [{}, [{ ...paid, id: "a".repeat(24), timeInterval: { ...unpaid.timeInterval } }], /same instant/],
        [{}, [{ ...unpaid, id: "a".repeat(24), type: "BREAK", timeInterval: { start: "2026-12-03T10:00:00Z", end: "2026-12-03T11:00:00Z" } }], /BREAK/],
        [{ amountShown: "EARNED" }, [{ ...unpaid, id: "a".repeat(24), hourlyRate: null, timeInterval: { start: "2026-12-03T10:00:00Z", end: "2026-12-03T11:00:00Z" } }], /hourlyRate/],
    ];
    for (const [changes, extra, reason] of cases) {
        const local = seeded({}, [paid, unpaid, ...extra]);
        const { body } = await report(local, changes, 501);
        assert.equal(body.code, "emulator_unknown");
        assert.match(body.message, reason);
    }
    // Measured refusals (spec/evidence/recordings/reports.json) answer instead of abstaining.
    const measuredRefusals = [
        [{ detailedFilter: undefined }, { code: 501, message: "Please provide detailed filter." }],
        [{ detailedFilter: { page: 1, pageSize: 1001 } }, { code: 400, message: "Maximum page size is 1,000" }],
    ];
    for (const [changes, expected] of measuredRefusals) {
        assert.deepEqual((await report(seeded({}, [paid, unpaid]), changes, 400, "observed")).body, expected);
    }
    const euro = seeded();
    euro.workspace.currencies.push({ id: "b".repeat(24), code: "EUR", isDefault: false });
    assert.equal((await report(euro, {})).body.totals[0].numOfCurrencies, 2);
    const custom = seeded({ settings: { ...seeded().settings, round: { round: "Round to nearest", minutes: "7" } } });
    assert.match((await report(custom, { rounding: true }, 501)).body.message, /round/);
});
