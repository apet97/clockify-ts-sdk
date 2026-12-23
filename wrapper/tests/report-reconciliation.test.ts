import { describe, expect, it } from "vitest";

import { createClockifyEmulator } from "../../testkit/emulator.mjs";
import { createClockifyClient } from "../create-client.js";
import { durationSeconds, reportedMinorUnits } from "../domain.js";
import { compareReport } from "../internal/report-reconciliation.js";
import { reportQuery } from "../report-query.js";
import type { ClockifyApi } from "../requests.js";
import type { Workspace } from "../scoped-client.js";

const workspaceId = "1".repeat(24);
const userId = "2".repeat(24);
const start = "2026-11-01T08:00:00Z";
const end = "2026-11-01T09:00:00Z";
const entry: ClockifyApi.TimeEntry = {
    workspaceId, userId, id: "3".repeat(24), type: "REGULAR", isLocked: false, description: "",
    billable: true, timeInterval: { start, end }, hourlyRate: { currency: "EUR", amount: 1234 },
};

function reconcile(rows: ClockifyApi.TimeEntry[], amountShown?: "EARNED" | "COST" | "HIDE_AMOUNT", earned = 1234, total?: number) {
    return compareReport("summary", {
        totals: { entriesCount: rows.length, seconds: durationSeconds(3600), billableSeconds: durationSeconds(3600) }, request: amountShown ? { amountShown } : {},
        amountsHidden: false, data: {},
        amounts: { mixed: false, unknown: [], byCurrency: [{ currency: "EUR", amounts: { EARNED: reportedMinorUnits(earned), ...(total !== undefined && { TOTAL: reportedMinorUnits(total) }) } }] },
    }, (async function* () { yield* rows; })(), () => { throw new Error("unexpected control read"); });
}

describe("report discrepancy explanations", () => {
    it("divides the total once for non-terminating fractional earnings", async () => {
        const result = await reconcile([{
            ...entry, timeInterval: { start, end, duration: "PT6S" }, hourlyRate: { amount: 1000, currency: "EUR" },
        }], undefined, 5 / 3);
        expect(result.money).toBe("matched");
        expect(result.computed.earned).toEqual([{ currency: "EUR", amount: 5 / 3 }]);
    });

    it.each([
        [Number.MAX_SAFE_INTEGER, 1], [2 ** 46, 1799], [-(2 ** 46), -1799],
    ])("does not turn lost rate precision into a valid result (%s, %s)", async (hour, extra) => {
        const result = await reconcile([
            { ...entry, hourlyRate: { currency: "EUR", amount: hour } },
            { ...entry, timeInterval: { start, end, duration: "PT1S" }, hourlyRate: { currency: "EUR", amount: extra } },
        ], undefined, hour + extra / 3600);
        expect(result.money).toBe("unknown");
        expect(result.warnings).toContain("unsafe-amount");
    });

    it("keeps a representable fractional total even for a large intermediate product", async () => {
        const hour = 2 ** 46;
        const result = await reconcile([
            { ...entry, hourlyRate: { currency: "EUR", amount: hour } },
            { ...entry, timeInterval: { start, end, duration: "PT1S" }, hourlyRate: { currency: "EUR", amount: 1800 } },
        ], undefined, hour + 0.5);
        expect(result.money).toBe("matched");
    });

    it.each([undefined, "EARNED"] as const)("explains a half cent that EARNED rounds and TOTAL keeps (amountShown: %s)", async (amountShown) => {
        // The amounts of domain-verify-20261213041422811.json: 75 minutes at 1,234 minor units an hour.
        const half = { ...entry, timeInterval: { start, end, duration: "PT1H15M" } };
        const result = await reconcile([half], amountShown, 1543, 1542.5);
        expect(result.differences).toContainEqual({
            field: "earned", currency: "EUR", reported: 1543, computed: 1542.5, delta: 0.5, explanation: "matches-rounded-minor-units",
        });
    });

    it("identifies what matches with rounding disabled and leaves a residual currency difference unexplained", async () => {
        const reads: boolean[] = [];
        const ws = {
            workspaceId,
            reports: {
                summary: async ({ rounding }: { rounding: boolean }) => {
                    reads.push(rounding);
                    return { totals: [{
                        entriesCount: 1, totalTime: rounding ? 3900 : 3600, totalBillableTime: rounding ? 3900 : 3600,
                        amounts: [{ type: "EARNED", amountByCurrency: [{ currency: "EUR", amount: 1300 }] }],
                    }] };
                },
            },
            timeEntries: { listForUser: async () => [entry] },
        } as unknown as Workspace;
        const result = await reportQuery(ws, { from: "2026-11-01", through: "2026-11-01", timeZone: "America/Los_Angeles" })
            .where({ users: [userId] }).rounding(true).reconcile();
        expect(reads).toEqual([true, false]);
        expect(result).toMatchObject({
            time: "different", money: "different", warnings: ["rounding-enabled", "unknown-cause"],
            differences: [
                { field: "seconds", delta: 300, explanation: "matches-without-rounding", unrounded: 3600 },
                { field: "billableSeconds", delta: 300, explanation: "matches-without-rounding", unrounded: 3600 },
                { field: "earned", currency: "EUR", delta: 66, explanation: "unknown", unrounded: 1300 },
            ],
        });
    });

    it("prorates before rounding, including zero durations", async () => {
        const rows = ["PT1S", "PT3599S", "PT0S"].map((duration) => ({ ...entry, timeInterval: { start, end, duration } }));
        const result = await reconcile(rows);
        expect(result).toMatchObject({ time: "matched", money: "matched", computed: { earned: [{ currency: "EUR", amount: 1234 }] } });
    });

    it("withholds inconclusive comparisons for malformed intervals", async () => {
        const result = await reconcile([{ ...entry, timeInterval: { start, end, duration: "broken" } }]);
        expect(result).toMatchObject({ time: "unknown", money: "unknown", differences: [], warnings: ["unknown-duration"] });
        expect(result.computed).toEqual({ entriesCount: 1, earned: [] });
    });

    // report-surface-edges.json rows 144 to 149: detailed, summary and weekly reports have no row for a running entry.
    it.each(["summary", "detailed", "weekly"] as const)("names a running timer and leaves it out of the comparison: %s", async (kind) => {
        const local = createClockifyEmulator({ rateLimit: false });
        const ws = createClockifyClient({ apiKey: "offline", fetch: local.fetch }).workspace(local.workspaceId);
        await ws.timeEntries.create({ start: "2099-12-15T09:00:00Z", end: "2099-12-15T10:00:00Z", billable: true });
        await ws.timeEntries.create({ start: "2099-12-16T11:00:00Z", billable: true });
        const result = await reportQuery(ws, { from: "2099-12-14", through: "2099-12-20", timeZone: "UTC" }).reconcile(kind);
        expect(result).toMatchObject({ time: "matched", money: "matched", differences: [], computed: { entriesCount: 1, seconds: 3600 } });
        expect(result.warnings).toEqual(["running-entry"]);
    });

    it("does not report an unpriced entry as free or expose a partial sum", async () => {
        const result = await reconcile([{ ...entry, hourlyRate: null }]);
        expect(result).toMatchObject({ time: "matched", money: "unknown", warnings: ["missing-rate"], computed: { earned: [] } });
    });

    it("withholds amounts explicitly hidden on a report, even with rates in the list", async () => {
        const result = await reconcile([entry], "HIDE_AMOUNT");
        expect(result).toMatchObject({ money: "unknown", warnings: ["hidden-amounts"], computed: { earned: [] } });
    });

    it("never compares cost to earned", async () => {
        const result = await reconcile([entry], "COST");
        expect(result).toMatchObject({ money: "unknown", warnings: ["unsupported-measure"] });
    });

    it("preserves a visible difference within one currency with no fictitious exchange rate", async () => {
        const result = await reconcile([{ ...entry, hourlyRate: { amount: 1234, currency: "USD" } }]);
        expect(result).toMatchObject({
            money: "different", time: "matched", warnings: ["missing-report-amount", "unknown-cause"],
            differences: [{ currency: "EUR", delta: 1234, explanation: "unknown" }],
        });
    });

    it("refuses inexact integer overflow in prorated sums", async () => {
        const result = await reconcile([{ ...entry, timeInterval: { start, end, duration: "PT2H" },
            hourlyRate: { amount: Number.MAX_SAFE_INTEGER, currency: "EUR" } }]);
        expect(result.money).toBe("unknown");
        expect(result.warnings).toContain("unsafe-amount");
    });
});
