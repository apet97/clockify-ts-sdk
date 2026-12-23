import assert from "node:assert/strict";
import { test } from "node:test";

import { seedWorkspace } from "../scenarios.mjs";

const period = { dateRangeStart: "2026-12-14T00:00:00Z", dateRangeEnd: "2026-12-14T23:59:59.999Z", timeZone: "UTC" };
const contains = (id) => ({ ids: [id], contains: "CONTAINS" });

async function setup(t, options) {
    const mock = seedWorkspace({ scenarios: ["multiple-currencies"], ...options });
    t.after(() => mock.close());
    const url = await mock.listen() + "/workspaces/" + mock.workspaceId + "/reports/";
    async function report(filters = {}, status = 200) {
        const response = await fetch(url + (filters.detailedFilter ? "detailed" : "summary"), {
            method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...period, ...filters }),
        });
        assert.equal(response.status, status);
        return response.json();
    }
    return { mock, report };
}

test("summary and every detail page retain separate earned subtotals for the complete period", async (t) => {
    const { report } = await setup(t);
    const summary = await report({ amountShown: "EARNED", summaryFilter: { groups: ["USER", "PROJECT"] } });
    const [total] = summary.totals;
    const expected = [{ currency: "USD", amount: 10000 }, { currency: "EUR", amount: 7500 }];
    assert.equal(total.totalTime, 7200);
    assert.equal(total.totalBillableTime, 7200);
    assert.equal(total.entriesCount, 2);
    // reports-shape-20261213035458398.json row 18: one sum of both currencies, not converted, beside the amounts of each.
    assert.equal(total.totalAmount, 17_500);
    assert.deepEqual(total.totalAmountByCurrency, expected);
    assert.deepEqual(total.amounts, [{ type: "EARNED", value: 17_500, amountByCurrency: expected }]);
    // No recording has a group with two currencies.
    const [user] = summary.groupOne;
    assert.equal(user.amount, undefined);
    assert.deepEqual(user.amounts, [{ type: "EARNED", amountByCurrency: expected }]);
    assert.deepEqual(user.children.map(({ currency, amount }) => ({ currency, amount })), expected);
    const prices = [];
    for (const page of [1, 2]) {
        const detail = await report({ detailedFilter: { page, pageSize: 1 } });
        assert.deepEqual(detail.totals, summary.totals);
        assert.equal(detail.timeentries.length, 1);
        const [{ rate, currency, amount }] = detail.timeentries;
        assert.equal(rate, amount);
        prices.push({ currency, amount });
    }
    assert.deepEqual(prices.sort((a, b) => b.currency.localeCompare(a.currency)), expected);
});

test("client and tag filters intersect before billing duration and pricing a partial hour", async (t) => {
    const { mock, report } = await setup(t);
    const { entries, projects } = mock.state;
    const euro = entries.find((entry) => entry.description === "Currency EUR");
    const usd = entries.find((entry) => entry.description === "Currency USD");
    const project = projects.find((row) => row.id === euro.projectId);
    const tag = mock.fixtures.tag.id;
    usd.tagIds = [tag];
    entries.push({
        ...euro, id: "a".repeat(24), tagIds: [tag],
        timeInterval: { start: "2026-12-14T15:00:00Z", end: "2026-12-14T15:30:00Z", duration: "PT30M" },
    });
    const result = await report({
        clients: contains(project.clientId), tags: { ...contains(tag), containedInTimeentry: "CONTAINS" },
        summaryFilter: { groups: ["CLIENT", "PROJECT"] },
    });
    const [total] = result.totals;
    assert.equal(total.entriesCount, 1);
    assert.equal(total.totalBillableTime, 1800);
    assert.equal(total.numOfCurrencies, 2);
    assert.deepEqual(total.amounts, [{ type: "EARNED", value: 3750, amountByCurrency: [{ currency: "EUR", amount: 3750 }] }]);
    assert.equal(result.groupOne[0]._id, project.clientId);
    assert.equal(result.groupOne[0].children[0].amount, 3750);
});

test("nonbillable hours count as time but do not earn even with a rate on the entry", async (t) => {
    const { mock, report } = await setup(t);
    mock.state.entries.find((entry) => entry.description === "Currency USD").billable = false;
    const [all] = (await report()).totals;
    assert.equal(all.totalTime, 7200);
    assert.equal(all.totalBillableTime, 3600);
    const [paid] = (await report({ billable: true })).totals;
    assert.equal(paid.entriesCount, 1);
    assert.deepEqual(paid.totalAmountByCurrency, [{ currency: "EUR", amount: 7500 }]);
    const free = await report({ billable: false, detailedFilter: { page: 1 } });
    assert.equal(free.totals[0].totalBillableTime, 0);
    assert.equal(free.timeentries.length, 1);
    assert.equal(free.timeentries[0].amount, 0);
    assert.equal(free.timeentries[0].rate, 0);
});

test("the currency scenario preserves role restrictions and hides monetary fields on a hidden-amount request", async (t) => {
    const { mock, report } = await setup(t, { role: "member", profile: "d" });
    const own = mock.state.entries.find((row) => row.description === "Currency EUR");
    mock.state.entries.push({ ...own, id: "c".repeat(24), userId: mock.fixtures.otherUserId });
    await report({ amountShown: "EARNED" }, 403);
    const hidden = await report({ amountShown: "HIDE_AMOUNT", detailedFilter: { page: 1 } });
    assert.equal(hidden.totals[0].entriesCount, 2);
    assert.equal(hidden.totals[0].totalBillableTime, 7200);
    assert.deepEqual(hidden.totals[0].amounts, []);
    assert.equal(hidden.totals[0].totalAmountByCurrency, undefined);
    for (const row of hidden.timeentries) {
        assert.equal(row.userId, mock.userId);
        assert.equal(row.amount, undefined);
        assert.equal(row.rate, undefined);
    }
});

test("a missing entry rate never produces a partial total or borrows the project rate", async (t) => {
    const { mock, report } = await setup(t);
    mock.state.entries.find((row) => row.description === "Currency EUR").hourlyRate = null;
    const detail = await report({ detailedFilter: { page: 1 } });
    assert.equal(detail.totals[0].totalBillableTime, 7200);
    assert.deepEqual(detail.totals[0].amounts, []);
    assert.equal(detail.totals[0].totalAmountByCurrency, undefined);
    assert.equal(detail.timeentries.find((row) => row.description === "Currency EUR").amount, undefined);
});

test("ordinary fixtures do not acquire a synthetic currency or rate", async (t) => {
    const { report } = await setup(t, { scenarios: [] });
    const result = await report({ dateRangeEnd: "2026-12-15T23:59:59Z" });
    assert.deepEqual(result.totals, [{ _id: "", totalTime: 7200, totalBillableTime: 0, entriesCount: 2, totalAmount: null, amounts: [] }]);
});

test("empty-description reports leave out priced entries with text", async (t) => {
    const { mock, report } = await setup(t);
    const euro = mock.state.entries.find((row) => row.description === "Currency EUR");
    euro.description = "";
    const summary = await report({ withoutDescription: true, billable: true, summaryFilter: { groups: ["PROJECT"] } });
    assert.equal(summary.totals[0].entriesCount, 1);
    assert.deepEqual(summary.totals[0].totalAmountByCurrency, [{ currency: "EUR", amount: 7500 }]);
});

test("an excluded project, task, client or tag leaves its entries out of a report", async (t) => {
    // report-surface-detailed.json rows 66 (clients), 70 (projects), 76 (tasks), 83 and 85 (tags).
    const { mock, report } = await setup(t), { entries, projects } = mock.state, [first, second] = ["a", "b"].map((id) => id.repeat(24));
    const [usd, eur] = ["USD", "EUR"].map((code) => entries.find((entry) => entry.description === "Currency " + code)), client = projects.find(({ id }) => id === usd.projectId).clientId;
    Object.assign(usd, { taskId: first, tagIds: [first] });
    const both = { ...structuredClone(eur), id: "c".repeat(24), description: "Both tags", tagIds: [first, second] };
    entries.push(both);
    const not = (id) => ({ ids: [id], contains: "DOES_NOT_CONTAIN" }), left = [eur.id, both.id];
    for (const [filter, expected] of [[{ projects: not(usd.projectId) }, left], [{ tasks: not(first) }, left], [{ clients: not(client) }, left], [{ tags: not(first) }, left],
        [{ tags: { ids: [first], containedInTimeentry: "DOES_NOT_CONTAIN" } }, [eur.id]], [{ projects: contains(usd.projectId) }, [usd.id]]]) {
        const { timeentries, totals: [total] } = await report({ ...filter, detailedFilter: { page: 1, pageSize: 50 } });
        assert.deepEqual(timeentries.map((row) => row._id).toSorted(), expected.toSorted(), JSON.stringify(filter));
        assert.equal(total.entriesCount, expected.length);
    }
});

test("a running timer is in no report", async (t) => {
    // report-surface-edges.json rows 144 to 149.
    const { mock, report } = await setup(t);
    mock.state.entries.push({ ...structuredClone(mock.state.entries.at(-1)), id: "d".repeat(24), timeInterval: { start: "2026-12-14T15:00:00Z", end: null, duration: null } });
    for (const filter of [{ detailedFilter: { page: 1, pageSize: 50 } }, { summaryFilter: { groups: ["PROJECT"] } }]) {
        const { totals: [total] } = await report(filter);
        assert.deepEqual([total.entriesCount, total.totalTime], [2, 7200]);
    }
});

test("a summary by a group that the mock does not have is no summary by project", async (t) => {
    const { report } = await setup(t);
    for (const groups of [["TAG"], ["USER_GROUP"], ["WEEK"], ["MONTH"], ["BANANA"], ["PROJECT", "TIMEENTRY"]]) {
        assert.equal((await report({ summaryFilter: { groups } }, 404)).code, "not_found", groups.join());
    }
    // report-surface-summary-weekly.json rows 36 and 43.
    for (const group of ["TASK", "TIMEENTRY"]) {
        assert.deepEqual(await report({ summaryFilter: { groups: [group] } }, 400), { code: 501, message: "First group cannot be null, DESCRIPTION or TASK" });
    }
    assert.equal((await report({ summaryFilter: { groups: ["PROJECT", "TASK"] } })).groupOne.length, 2);
});
