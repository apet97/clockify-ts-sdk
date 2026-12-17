import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createClockifyClient } from "@apet97/clockify115-sdk/create-client";
import { reportQuery } from "@apet97/clockify115-sdk/report-query";
import { createReplay } from "@apet97/clockify115-testkit";

const directory = process.argv[2] ?? fileURLToPath(new URL("../spec/evidence/cassettes/elevation/", import.meta.url));
const capture = (name) => JSON.parse(readFileSync(join(directory, "reports-" + name + ".json"), "utf8")).rows;
const id = (n) => String(n).padStart(24, "0");
const week = { from: "2026-11-29", through: "2026-12-05", timeZone: "UTC" };
const filters = { users: [id(5)], projects: [id(3)] };

async function reconcile(rows, query, measure, options) {
    const replay = createReplay({ schemaVersion: 1, rows });
    const ws = createClockifyClient({ apiKey: "offline", fetch: replay.fetch, retryPolicy: false }).workspace(id(1));
    const result = await query(ws).amounts(measure).reconcile("summary", options);
    replay.assertDone();
    return result;
}

function show(sample, measure, result) {
    const minorUnits = result.amounts.byCurrency.map(({ currency, amounts }) => ({
        currency, reported: amounts[measure],
        computed: result.computed[measure.toLowerCase()]?.find((row) => row.currency === currency)?.amount,
    }));
    console.log(JSON.stringify({
        sample, measure, entries: result.computed.entriesCount, time: result.time, money: result.money,
        minorUnits, differences: result.differences,
    }));
}

const measurements = capture("measures-comparison-20261213080752382");
const projectFilters = { users: [id(2)], projects: [id(11)] };
for (const measure of ["EARNED", "COST", "PROFIT"]) {
    const rows = measurements.filter((row) => row.case === "comparison-summary-" + measure.toLowerCase());
    const compareEarned = measure !== "EARNED";
    const result = await reconcile(rows, (ws) => reportQuery(ws, week).where(projectFilters), measure, { compareEarned });
    assert.equal(result.money, "matched");
    assert.equal(result.time, compareEarned ? "different" : "matched");
    if (compareEarned) {
        const billable = result.differences.find((item) => item.field === "billableSeconds");
        assert.equal(billable?.delta, -3600);
        assert.equal(billable.earnedBillableSeconds, 3600);
        assert.equal(billable.explanation, "matches-earned-billable-time");
    }
    show("one project", measure, result);
}

const currencies = capture("verify-20261213035909229").filter((row) => row.case === "reconcile-summary");
const mixed = await reconcile(currencies, (ws) => reportQuery(ws, week)
    .where({ users: [id(10)], projects: [id(5), id(7)] }).groupBy("PROJECT", "USER"), "EARNED");
assert.equal(mixed.money, "matched");
assert.equal(mixed.computed.earned.length, 2);
show("two currencies", "EARNED", mixed);

const nextWeek = { from: "2026-12-06", through: "2026-12-12", timeZone: "UTC" };
const roundingRuns = {
    "nearest-15": "20261213044720622", "up-15": "20261213044801916",
    "down-15": "20261213044849077", "nearest-10": "20261213045513391",
};
for (const [sample, run] of Object.entries(roundingRuns)) {
    const rows = capture("rounding-" + sample + "-" + run).filter((row) => row.case === "reconcile-requested-summary");
    const result = await reconcile(rows, (ws) => reportQuery(ws, nextWeek)
        .where(filters).groupBy("DATE").rounding(true), "EARNED");
    const earned = result.differences.find((item) => item.field === "earned");
    assert.equal(earned?.explanation, "matches-time-and-minor-rounding");
    show(sample, "EARNED", result);
}
