import assert from "node:assert/strict";
import { test } from "node:test";

import { createRecorder, createReplay, projectEvidence } from "../cassettes.mjs";

const workspaceId = "a".repeat(24);
const alias = "b".repeat(24);
const projectId = "c".repeat(24);
const tagId = "d".repeat(24);
const entryId = "e".repeat(24);
const url = (id, report) => `http://127.0.0.1/api/v1/workspaces/${id}/reports/${report}`;
const post = (body, headers = {}) => ({ method: "POST", headers, body: JSON.stringify(body) });
const period = {
    dateRangeType: "ABSOLUTE", dateRangeStart: "2026-03-02T05:00:00Z", dateRangeEnd: "2026-03-09T03:59:59Z",
    timeZone: "America/New_York", weekStart: "MONDAY", rounding: false,
};

test("summary replay preserves fractional subtotals by currency and the exact projected report filters", async () => {
    const totals = [{
        totalTime: 7210, totalBillableTime: 1234, entriesCount: 4, numOfCurrencies: 2, totalAmount: null,
        totalAmountByCurrency: [
            { currency: "USD", amount: 40055.555555555555 }, { currency: "EUR", amount: 0.125 },
        ],
        amounts: [
            { type: "EARNED", value: 12.3456789012345, amountByCurrency: [
                { currency: "USD", amount: 12.3456789012345 }, { currency: "EUR", amount: 0 },
            ] },
            { type: "PROFIT", value: -0.375, amountByCurrency: [{ currency: "EUR", amount: -0.375 }] },
        ],
    }];
    const body = {
        ...period, exportType: "JSON_V1", sortOrder: "DESCENDING", withoutDescription: false,
        summaryFilter: { groups: ["PROJECT", "TAG"], sortColumn: "AMOUNT" },
        projects: { ids: [projectId], contains: "CONTAINS" },
        tags: { ids: [tagId], contains: "DOES_NOT_CONTAIN", containedInTimeentry: "CONTAINS_ONLY" },
    };
    const recorder = createRecorder({
        workspaceId, feature: "reports", role: "owner", plan: "TRIAL",
        fetch: () => Response.json({ totals, groupOne: [{ _id: projectId, children: [{ id: tagId }] }] }),
    });
    await recorder.fetch(url(workspaceId, "summary"), post(body));
    const tape = JSON.parse(JSON.stringify(recorder.cassette()));
    const [row] = tape.rows;
    const projected = row.request.body;
    const [project] = projected.projects.ids;
    const [tag] = projected.tags.ids;
    assert.notEqual(project, projectId);
    assert.notEqual(tag, tagId);
    assert.notEqual(project, tag);
    assert.deepEqual(projected, {
        ...body, projects: { ...body.projects, ids: [project] }, tags: { ...body.tags, ids: [tag] },
    });
    const replay = createReplay(tape, { workspaceId: alias });
    const target = url(alias, "summary");
    await assert.rejects(replay.fetch(target, post({ ...projected, rounding: true })), /mismatch/);
    assert.equal(replay.remaining, 1);
    const response = await replay.fetch(target, post(projected));
    assert.deepEqual(await response.json(), { totals, groupOne: [{ _id: project, children: [{ id: tag }] }] });
    replay.assertDone();
});

test("detailed recording removes header echoes, personal fields and unknown keys, retaining only report data", async () => {
    const key = "zz-sdk-test-credential";
    const token = "zz-sdk-test-addon";
    const bearer = "zz-sdk-test-bearer";
    const cookie = "zz-sdk-test-cookie";
    const nested = "zz-sdk-test-nested";
    const payload = {
        timeentries: [{
            workspaceId, _id: entryId, get_id: entryId, description: token,
            userEmail: "private@example.invalid", projectName: "Private customer",
            tags: [{ name: bearer }, { name: cookie }, { name: nested }],
            hourlyRate: { amount: 12.375, currency: "USD", internalMemo: "private rate" },
            costRate: { amount: 8.125, currencyCode: "EUR", value: 90123 },
            rate: 0.25, billableAmount: 1.625, unexpected: { amount: 90234 },
        }],
        totals: [{ value: 90345, amounts: [{ type: "COST", value: 1.125, debug: "private detail" }] }],
        extra: { token: nested }, trace: "private trace",
    };
    const recorder = createRecorder({
        workspaceId, feature: "reports",
        fetch: () => Response.json(payload, { headers: {
            "Last-Page": "TRUE", "Set-Cookie": `session=${cookie}; HttpOnly`, "X-Request-Id": "private trace",
        } }),
    });
    const filter = { page: 1, pageSize: 50, sortColumn: "ZONED_DATE" };
    const original = await recorder.fetch(url(workspaceId, "detailed") + "?unrecognized=private", post({
        ...period, detailedFilter: filter, description: key, unrecognized: { id: projectId },
    }, { "X-Api-Key": key, "X-Addon-Token": token, Authorization: `Bearer ${bearer}` }));
    assert.deepEqual(await original.json(), payload);
    const serialized = JSON.stringify(recorder.cassette());
    for (const text of [workspaceId, projectId, entryId, key, token, bearer, cookie, nested]) {
        assert.equal(serialized.includes(text), false);
    }
    assert.doesNotMatch(serialized, /private|userEmail|internalMemo|unexpected|unrecognized|cookie|api-key|token|authorization/i);
    const replay = createReplay(JSON.parse(serialized), { workspaceId: alias });
    const response = await replay.fetch(url(alias, "detailed"), post({ ...period, detailedFilter: filter, description: "redacted" }));
    assert.equal(response.headers.get("Last-Page"), "true");
    assert.equal(response.headers.has("Set-Cookie"), false);
    assert.equal(response.headers.has("X-Request-Id"), false);
    const { timeentries: [entry], totals } = await response.json();
    assert.match(entry._id, /^\d{24}$/);
    assert.deepEqual(entry, {
        workspaceId: alias, _id: entry._id, get_id: entry._id, description: "redacted",
        tags: [{ name: "redacted" }, { name: "redacted" }, { name: "redacted" }],
        hourlyRate: { amount: 12.375, currency: "USD" }, costRate: { amount: 8.125, currencyCode: "EUR" },
        rate: 0.25, billableAmount: 1.625,
    });
    assert.deepEqual(totals, [{ amounts: [{ type: "COST", value: 1.125 }] }]);
    replay.assertDone();
});

test("weekly report replay preserves dated daily buckets, nested groups and null totals", async () => {
    const days = [
        { date: "2026-03-07", duration: 0, amount: 0 },
        { date: "2026-03-08", duration: 5400, amount: 110.125 },
    ];
    const body = { ...period, exportType: "JSON", weeklyFilter: { group: "USER", subgroup: "TIME" } };
    const recorder = createRecorder({
        workspaceId, feature: "reports",
        fetch: () => Response.json({
            totals: [null], totalsByDay: days,
            groupOne: [{ name: "Private user", children: [{ days, since: period.dateRangeStart }] }],
        }, { headers: { "Last-Page": "unknown" } }),
    });
    await recorder.fetch(url(workspaceId, "weekly"), post(body));
    const replay = createReplay(recorder.cassette(), { workspaceId: alias });
    const response = await replay.fetch(url(alias, "weekly"), post(body));
    assert.equal(response.headers.has("Last-Page"), false);
    assert.deepEqual(await response.json(), {
        totals: [null], totalsByDay: days,
        groupOne: [{ name: "Example", children: [{ days, since: period.dateRangeStart }] }],
    });
    replay.assertDone();
});

test("a client-filtered reconciliation can replay active and archived project pages", async () => {
    const recorder = createRecorder({ workspaceId, fetch: () => Response.json([]), feature: "reports" });
    const clientId = "f".repeat(24);
    const request = (workspace, client, archived) =>
        "http://127.0.0.1/api/v1/workspaces/" + workspace + "/projects?clients=" + client +
        "&contains-client=true&client-status=ALL&archived=" + archived;
    for (const archived of [false, true]) await recorder.fetch(request(workspaceId, clientId, archived));
    const cassette = recorder.cassette();
    const replay = createReplay(cassette, { workspaceId: alias });
    for (const archived of [false, true]) {
        const response = await replay.fetch(request(alias, cassette.rows[0].request.query.clients, archived));
        assert.deepEqual(await response.json(), []);
    }
    replay.assertDone();
});

test("a developer recording keeps the fields of expenses, invoices and holidays, and the names that a test gave", () => {
    const { clean } = projectEvidence(workspaceId, { reports: true, testWorkspace: true });
    const kept = { categoryId: null, notes: "zz-sdk-test-notes", hasUnitPrice: true, priceInCents: 250, unit: "zz-sdk-test-unit",
        number: "zz-sdk-test-1", dueDate: "2033-01-05T00:00:00Z", taxPercent: 5, itemType: "Service", quantity: 100, unitPrice: 50,
        applyTaxes: "TAX1", datePeriod: { startDate: "2033-01-05", endDate: "2033-01-06" }, occursAnnually: false,
        allowedValues: ["zz-sdk-test-option"], recurringAssignment: { repeat: true, weeks: 2 } };
    assert.deepEqual(clean(kept), kept);
    // A text that no test wrote is private: it stays masked in every one of these fields.
    assert.deepEqual(clean({ notes: "Lunch with a client", number: "INV-7", unit: "km", subject: "Work in May", allowedValues: ["Blue"] }),
        { notes: "redacted", number: "redacted", unit: "redacted", subject: "redacted", allowedValues: ["redacted"] });
    // Every other recorder, createRecorder included, drops the fields: in a user's workspace they are real prices.
    assert.deepEqual(projectEvidence(workspaceId, { reports: true }).clean({ priceInCents: 250, unitPrice: 50, dueDate: "2033-01-05T00:00:00Z", notes: "zz-sdk-test-notes" }), {});
    // An ID inside a name could name a real record.
    assert.deepEqual(clean({ notes: "zz-sdk-test-" + "b".repeat(24) }), { notes: "redacted" });
});
