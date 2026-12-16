import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";

import { createClockifyEmulator } from "../emulator.mjs";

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
        assert.equal((await request(local, "summary", "COST")).status, 501);
    }
    const local = fixture("owner");
    for (const options of [{ rounding: true }, { dateRangeEnd: "2026-12-02T23:59:59.999Z" }, { timeZone: undefined },
        { summaryFilter: { groups: ["CLIENT"] } }, { description: "Support" }, { exportType: "CSV" }]) {
        assert.equal((await request(local, "summary", "HIDE_AMOUNT", options)).status, 501);
    }
    const row = local.state.entries.find(e => e.id === entry);
    local.state.entries.push({ ...row, id: "5".repeat(24), description: description + " overlap" });
    assert.equal((await request(local, "weekly")).status, 501);
    local.state.entries.pop();
    local.workspace.currencies.push({ code: "EUR", isDefault: false });
    assert.equal((await request(local, "detailed")).status, 501);
    local.workspace.currencies.pop();
    delete local.state.users.find(user => user.id === local.userId).roles;
    assert.equal((await request(local, "summary")).status, 501);
});
