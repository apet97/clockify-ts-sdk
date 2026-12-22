import { readFileSync } from "node:fs";

import { describe, expect, it, onTestFinished } from "vitest";

import { type CassetteRow, createReplay } from "../../testkit/cassettes.mjs";
import { createClockifyClient } from "../create-client.js";
import { entryListBounds } from "../dates.js";
import { durationSeconds, reportedMinorUnits } from "../domain.js";
import { compareReport } from "../internal/report-reconciliation.js";
import { reportAmounts, reportQuery, type ReportAmountBreakdown, type ReportKind, type ReportMeasure } from "../report-query.js";
import type { ClockifyApi } from "../requests.js";

type Capture = CassetteRow & { case: string; entity?: { measure?: string } };
const id = (n: number) => String(n).padStart(24, "0");
const userId = id(5), project = id(3);
const filters = { users: [userId], projects: [project] };

function captureRows(file: string) {
    const path = new URL("../../spec/evidence/cassettes/elevation/reports-" + file + ".json", import.meta.url);
    const capture = JSON.parse(readFileSync(path, "utf8")) as { rows: Capture[] };
    return capture.rows;
}

function workspace(file: string, select: (row: Capture) => boolean) {
    const replay = createReplay({ schemaVersion: 1, rows: captureRows(file).filter(select) });
    onTestFinished(() => replay.assertDone());
    return createClockifyClient({ apiKey: "offline", fetch: replay.fetch, retryPolicy: false }).workspace(id(1));
}

async function* stream(rows: ClockifyApi.TimeEntry[]) { yield* rows; }
function unexpectedControl(): never { throw new Error("Unexpected unrounded control."); }

describe("single-currency filters in a multi-currency workspace", () => {
    it("checks the itemized EUR-only summary against the matching project and entries", async () => {
        const ws = workspace("rates-20261213035604129", (row) => row.case === "plain" ||
            row.case === "filter-clients-tags" || (row.method === "GET" && row.request.path.endsWith("/projects/" + id(7))));
        const eur = await ws.projects.get({ projectId: id(7), hydrated: true });
        expect(eur.clientId).toBe(id(6));
        const plain = await ws.timeEntries.listForUser({
            userId: id(10), description: "zz-sdk-test-20261213035604129-", hydrated: false, "page-size": 200,
            ...entryListBounds({ start: "2026-11-29T00:00:00Z", end: "2026-12-06T00:00:00Z" }),
        });
        const rows = plain.filter((row) => row.projectId === eur.id && row.tagIds?.includes(id(8)));
        const summary = await reportQuery(ws, { from: "2026-11-29", through: "2026-12-05", timeZone: "UTC" })
            .where({ clients: [id(6)], tags: [id(8)] }).groupBy("CLIENT", "PROJECT").summary();
        expect(summary.amounts.mixed).toBe(true);
        expect(await compareReport("summary", summary, stream(rows), unexpectedControl)).toMatchObject({
            time: "matched", money: "matched", differences: [], warnings: [],
            computed: { entriesCount: 2, seconds: 7200, billableSeconds: 7200, earned: [{ currency: "EUR", amount: 16000 }] },
        });
    });

    it("withholds unfiltered, unitemized, ambiguous and incomplete comparisons", async () => {
        const currency = "USD", amount = 7200;
        const item = { currency, amount };
        const earned = { type: "EARNED" as const, amountByCurrency: [item] };
        const total = { numOfCurrencies: 2, totalAmountByCurrency: [item], amounts: [earned] };
        const request = { amountShown: "EARNED", users: { ids: [userId] } };
        const totals = { entriesCount: 1, seconds: durationSeconds(3600), billableSeconds: durationSeconds(3600) };
        const base = { amountsHidden: false, request, totals, amounts: reportAmounts([total]), data: { totals: [total] } };
        const compare = (report: Parameters<typeof compareReport>[1], row = entry) =>
            compareReport("summary", report, stream([row]), unexpectedControl);
        expect((await compare(base)).money).toBe("matched");
        for (const partial of [
            { ...base, request: { amountShown: "EARNED" } },
            { ...base, totals: { ...totals, entriesCount: 2 } },
            { ...base, totals: { ...totals, seconds: durationSeconds(3599) } },
            { ...base, totals: { seconds: totals.seconds, entriesCount: 1 } },
            { ...base, data: { totals: [total], groupOne: [{ currency, children: [{ currency: "EUR" }] }] } },
            { ...base, data: { totals: [total], groupOne: [{ amounts: [{ amountByCurrency: [{ currency: "EUR" }] }] }] } },
            { ...base, data: { totals: [total], timeentries: [{ currency: "EUR" }] } },
        ]) expect((await compare(partial)).money).toBe("unknown");
        for (const raw of [
            { ...total, _id: "EUR" },
            { ...total, totalAmountByCurrency: [item, item] },
            { ...total, totalAmountByCurrency: [{ currency, amount: 7100 }] },
            { ...total, totalAmount: amount, totalAmountByCurrency: null },
            { ...total, amounts: [{ type: "EARNED" as const, value: amount }] },
            { ...total, amounts: [{ ...earned, amountByCurrency: [item, item] }] },
            { ...total, amounts: [{ ...earned, value: 7100 }] },
            { ...total, amounts: [{ ...earned, currency: "EUR" }] },
        ]) {
            const report = { ...base, amounts: reportAmounts([raw]), data: { totals: [raw] } };
            expect((await compare(report)).money).toBe("unknown");
        }
        expect((await compare(base, { ...entry, hourlyRate: { amount, currency: "EUR" } })).money).toBe("unknown");
        expect((await compare(base, { ...entry, hourlyRate: null })).money).toBe("unknown");
        const other = { ...entry, hourlyRate: { amount: 0, currency: "EUR" }, timeInterval: { ...entry.timeInterval, duration: "PT0S" } };
        const both = await compareReport("summary", { ...base, totals: { ...totals, entriesCount: 2 } },
            stream([entry, other]), unexpectedControl);
        expect(both).toMatchObject({ time: "matched", money: "unknown" });
    });
});

describe("cost and profit from the trial capture", () => {
    it.each(["summary", "detailed", "weekly"] as const)("replays complete %s comparisons in wire order", async (kind) => {
        for (const measure of ["EARNED", "COST", "PROFIT"] as const) {
            const label = "comparison-" + kind + "-" + measure.toLowerCase();
            const ws = workspace("measures-comparison-20261213080752382", (row) => row.case === label);
            const query = reportQuery(ws, { from: "2026-11-29", through: "2026-12-05", timeZone: "UTC" })
                .where({ users: [id(2)], projects: [id(11)] }).amounts(measure).rounding(false);
            const result = await query.reconcile(kind, { compareEarned: true });
            expect(result.money).toBe("matched");
            expect(result.computed).toMatchObject({
                entriesCount: 2, seconds: 7200, billableSeconds: 3600,
                earned: [{ currency: "USD", amount: 7200 }],
            });
            const expected = { EARNED: 7200, COST: 9600, PROFIT: -2400 };
            expect(result.amounts.byCurrency).toMatchObject([{ currency: "USD", amounts: { [measure]: expected[measure] } }]);
            expect(result.time).toBe(measure === "EARNED" ? "matched" : "different");
            expect(result.differences).toEqual(measure === "EARNED" ? [] : [{
                field: "billableSeconds", reported: 0, computed: 3600, delta: -3600,
                explanation: "matches-earned-billable-time", earnedBillableSeconds: 3600,
            }]);
        }
    });

    it.each(["summary", "detailed", "weekly"] as const)("checks %s against both billable and nonbillable entries", async (kind) => {
        for (const measure of ["COST", "PROFIT"] as const) {
            const ws = workspace("measures-20261213050121455", (row) => row.role === "owner" &&
                (row.case === "entry-rates" || (row.case === "probe" && row.entity?.measure === measure &&
                    row.request.path.endsWith("/reports/" + kind))));
            const rows = await ws.timeEntries.listForUser({
                userId, project, page: 1, "page-size": 200,
                ...entryListBounds({ start: "2026-11-29T00:00:00Z", end: "2026-12-06T00:00:00Z" }),
            });
            const query = reportQuery(ws, { from: "2026-11-29", through: "2026-12-05", timeZone: "UTC" })
                .where(filters).amounts(measure);
            const run = await query[kind]();
            const asSent = { ...run, totals: { ...run.totals, billableSeconds: durationSeconds(0) } };
            const result = await compareReport(kind, asSent, stream(rows), unexpectedControl);
            expect(result).toMatchObject({
                money: "matched", time: "unknown", warnings: ["missing-report-time"],
                computed: { earned: [{ currency: "USD", amount: 7200 }], seconds: 7200 }, differences: [],
            });
            expect(result.reported).toEqual({ entriesCount: 2, seconds: 7200 });
            expect(measure === "COST" ? result.computed.cost : result.computed.profit)
                .toEqual([{ currency: "USD", amount: measure === "COST" ? 9600 : -2400 }]);
        }
    });

    function replayQuery(kind: ReportKind, measure: ReportMeasure, control?: "owner" | "member", comparesEntries = true) {
        const rows = captureRows("measures-20261213050121455");
        const report = (role: "owner" | "member", amount: ReportMeasure) => rows.find((row) =>
            row.case === "probe" && row.role === role && row.entity?.measure === amount &&
            row.request.path.endsWith("/reports/" + kind));
        const entries = rows.find((row) => row.role === "owner" && row.case === "entry-rates");
        const replay = createReplay({ schemaVersion: 1, rows: [
            report("owner", measure), ...(comparesEntries ? [entries] : []), ...(control ? [report(control, "EARNED")] : []),
        ] });
        onTestFinished(() => replay.assertDone());
        const ws = createClockifyClient({
            apiKey: "offline", retryPolicy: false,
            fetch(input, init) {
                const request = new Request(input, init);
                const url = new URL(request.url);
                if (request.method === "GET" && url.pathname.endsWith("/time-entries")) {
                    url.searchParams.set("project", project);
                    return replay.fetch(url);
                }
                return replay.fetch(request);
            },
        }).workspace(id(1));
        return reportQuery(ws, { from: "2026-11-29", through: "2026-12-05", timeZone: "UTC" })
            .where(filters).amounts(measure);
    }

    it.each(["summary", "detailed", "weekly"] as const)("checks %s billable time only on an explicit extra read", async (kind) => {
        for (const measure of ["COST", "PROFIT"] as const) {
            const result = await replayQuery(kind, measure, "owner").reconcile(kind, { compareEarned: true });
            expect(result).toMatchObject({
                kind, money: "matched", time: "different", warnings: [],
                reported: { entriesCount: 2, seconds: 7200, billableSeconds: 0 },
                computed: { entriesCount: 2, seconds: 7200, billableSeconds: 3600 },
            });
            expect(result.differences).toEqual([{
                field: "billableSeconds", reported: 0, computed: 3600, delta: -3600,
                explanation: "matches-earned-billable-time", earnedBillableSeconds: 3600,
            }]);
        }
    });

    it("gives a billable total only for the measure that reports it", async () => {
        const totals = async (measure: ReportMeasure) => (await replayQuery("summary", measure, undefined, false).summary()).totals;
        for (const measure of ["COST", "PROFIT", "HIDE_AMOUNT"] as const) {
            expect(await totals(measure)).toEqual({ entriesCount: 2, seconds: 7200 });
        }
        expect(await totals("EARNED")).toEqual({ entriesCount: 2, seconds: 7200, billableSeconds: 3600 });
    });

    it("keeps a billable total above 0 whatever the measure", async () => {
        const ws = {
            reports: { summary: async () => ({ totals: [{ entriesCount: 2, totalTime: 7200, totalBillableTime: 3600 }], groupOne: [] }) },
        } as unknown as Parameters<typeof reportQuery>[0];
        for (const measure of ["COST", "PROFIT", "HIDE_AMOUNT"] as const) {
            const { totals } = await reportQuery(ws, { from: "2026-11-29", through: "2026-12-05", timeZone: "UTC" }).amounts(measure).summary();
            expect(totals.billableSeconds).toBe(3600);
        }
    });

    it("keeps the two-read default and makes no extra request when amounts are hidden or already EARNED", async () => {
        const noOptIn = await replayQuery("summary", "PROFIT").reconcile();
        const disabled = await replayQuery("summary", "COST").reconcile(undefined, { compareEarned: false });
        const hidden = await replayQuery("summary", "HIDE_AMOUNT").reconcile("summary", { compareEarned: true });
        for (const result of [noOptIn, disabled, hidden]) {
            expect(result).toMatchObject({ time: "unknown", differences: [] });
            expect(result.reported).toEqual({ entriesCount: 2, seconds: 7200 });
            expect(result.warnings).toContain("missing-report-time");
        }
        expect((await replayQuery("summary", "EARNED").reconcile("summary", { compareEarned: true })).time).toBe("matched");
    });

    it("propagates a refused comparison without trying HIDE_AMOUNT", async () => {
        const query = replayQuery("summary", "COST", "member");
        await expect(query.reconcile("summary", { compareEarned: true })).rejects.toMatchObject({ statusCode: 403 });
    });
});

describe("rounding controls from the trial captures", () => {
    it.each([
        ["nearest-15-20261213044720622", 9900, 2475],
        ["up-15-20261213044801916", 12600, 3150],
        ["down-15-20261213044849077", 7200, 1800],
        ["nearest-10-20261213045513391", 9000, 2250],
    ] as const)("accounts for both time and minor-unit differences in %s", async (file, seconds, earned) => {
        const ws = workspace("rounding-" + file, (row) => row.case === "reconcile-requested-summary");
        const result = await reportQuery(ws, { from: "2026-12-06", through: "2026-12-12", timeZone: "UTC" })
            .where(filters).groupBy("DATE").amounts("EARNED").rounding(true).reconcile();
        expect(result).toMatchObject({
            money: "different", time: "different", warnings: ["rounding-enabled"],
            computed: { entriesCount: 7, earned: [{ currency: "USD", amount: 2265.25 }] },
            differences: [
                { field: "seconds", reported: seconds, unrounded: 9061, explanation: "matches-without-rounding" },
                { field: "billableSeconds", reported: seconds, unrounded: 9061, explanation: "matches-without-rounding" },
                { field: "earned", reported: earned, unrounded: 2265, explanation: "matches-time-and-minor-rounding" },
            ],
        });
    });
});

const entry: ClockifyApi.TimeEntry = {
    id: id(6), workspaceId: id(1), userId, type: "REGULAR", isLocked: false, description: "",
    timeInterval: { start: "2026-12-02T10:00:00Z", end: "2026-12-02T11:00:00Z" },
    billable: true, hourlyRate: { currency: "USD", amount: 7200 }, costRate: { currency: "USD", amount: 4800 },
};

describe("billable time comparison limits", () => {
    const hour = durationSeconds(3600);
    const zero = durationSeconds(0);
    const totals = { entriesCount: 1, seconds: hour, billableSeconds: zero };
    const request = { amountShown: "COST", rounding: false, timeZone: "UTC" };
    const base = {
        request, totals, data: {}, amountsHidden: false,
        amounts: reportAmounts([{ currency: "USD", amounts: [{ type: "COST", value: 4800 }] }]),
    };
    const control = {
        ...base, request: { ...request, amountShown: "EARNED" }, totals: { ...totals, billableSeconds: hour },
        amounts: reportAmounts([{ currency: "USD", amounts: [{ type: "EARNED", value: 7200 }] }]),
    };

    it("does not request a comparison on hidden, rounded, incomplete or nonmatching inputs", async () => {
        for (const report of [
            { ...base, amountsHidden: true },
            { ...base, request: { amountShown: "COST" } },
            { ...base, request: { ...request, rounding: true } },
            { ...base, amounts: reportAmounts([]) },
            { ...base, amounts: control.amounts },
            { ...base, totals: { seconds: hour, billableSeconds: zero } },
            { ...base, totals: { ...totals, entriesCount: 2 } },
            { ...base, totals: { entriesCount: 1, billableSeconds: zero } },
            { ...base, totals: { ...totals, seconds: durationSeconds(3601) } },
            { ...base, totals: { entriesCount: 1, seconds: hour } },
            { ...base, totals: { ...totals, billableSeconds: durationSeconds(1) } },
        ]) {
            const result = await compareReport("summary", report, stream([entry]), async () => base, unexpectedControl);
            expect(result.differences.every((row) => row.earnedBillableSeconds === undefined)).toBe(true);
            expect(result.reported.billableSeconds).not.toBe(0);
        }
        const nonbillable = await compareReport("summary", base, stream([{ ...entry, billable: false }]),
            unexpectedControl, unexpectedControl);
        expect(nonbillable).toMatchObject({ time: "unknown", differences: [], warnings: ["missing-report-time"] });
    });

    it("requires the same request, a visible EARNED result, and all three matching time totals", async () => {
        for (const candidate of [
            { ...control, amountsHidden: true },
            { ...control, request: { ...control.request, amountShown: "HIDE_AMOUNT" } },
            { ...control, request: { ...control.request, timeZone: "America/New_York" } },
            { ...control, request: { ...control.request, rounding: true } },
            { ...control, amounts: base.amounts },
            { ...control, amounts: reportAmounts([]) },
            { ...control, totals: { ...control.totals, entriesCount: 2 } },
            { ...control, totals: { ...control.totals, seconds: durationSeconds(3601) } },
            { ...control, totals: { ...control.totals, billableSeconds: durationSeconds(3599) } },
            { ...control, totals: { entriesCount: 1, seconds: hour } },
        ]) {
            const result = await compareReport("summary", base, stream([entry]), unexpectedControl, async () => candidate);
            expect(result).toMatchObject({ time: "unknown", differences: [], warnings: ["missing-report-time"] });
            expect(result.reported).toEqual({ entriesCount: 1, seconds: 3600 });
        }
    });

    it("leaves an unrelated cost difference unexplained even when EARNED confirms billable seconds", async () => {
        const changed = { ...base, amounts: reportAmounts([{ currency: "USD", amounts: [{ type: "COST", value: 4900 }] }]) };
        const result = await compareReport("summary", changed, stream([entry]), unexpectedControl, async () => control);
        expect(result).toMatchObject({
            money: "different", time: "different", warnings: ["unknown-cause"],
            differences: [
                { field: "billableSeconds", earnedBillableSeconds: 3600, explanation: "matches-earned-billable-time" },
                { field: "cost", delta: 100, explanation: "unknown" },
            ],
        });
    });
});

function check(measure: "COST" | "PROFIT", rows: ClockifyApi.TimeEntry[], values: Record<string, number>,
    unknown: ReportAmountBreakdown["unknown"] = []) {
    const byCurrency = Object.entries(values).map(([currency, amount]) => ({
        currency, amounts: { [measure]: reportedMinorUnits(amount), TOTAL: reportedMinorUnits(500) },
    }));
    const seconds = durationSeconds(rows.length * 3600);
    return compareReport("summary", {
        request: { amountShown: measure }, data: {}, amountsHidden: false,
        amounts: { unknown, mixed: byCurrency.length > 1, byCurrency },
        totals: { entriesCount: rows.length, seconds, billableSeconds: seconds },
    }, stream(rows), unexpectedControl);
}

describe("incomplete and mixed prices", () => {
    it("uses cost independently, withholds any incomplete profit and never fills missing rates with zero", async () => {
        const missing = { ...entry, hourlyRate: null };
        expect((await check("COST", [missing], { USD: 4800 })).money).toBe("matched");
        expect(await check("PROFIT", [entry, missing], { USD: 2400 })).toMatchObject({
            money: "unknown", computed: { profit: [], earned: [] }, warnings: ["missing-rate"],
        });
        expect(await check("COST", [entry, { ...entry, costRate: null }], { USD: 4800 })).toMatchObject({
            money: "unknown", computed: { cost: [] }, warnings: ["missing-rate"],
        });
    });

    it("rejects a profit calculation across currencies, missing codes and missing breakdowns", async () => {
        const hourlyRate = { amount: 7200, currency: "EUR" };
        expect(await check("PROFIT", [{ ...entry, hourlyRate }], { USD: 2400 })).toMatchObject({
            money: "unknown", warnings: ["rate-currency-mismatch"], computed: { profit: [] },
        });
        expect((await check("COST", [{ ...entry, costRate: { amount: 4800 } }], { USD: 4800 })).money).toBe("unknown");
        expect((await check("PROFIT", [entry], { EUR: 2400 })).money).toBe("unknown");
        expect((await check("COST", [entry], { USD: 4800 }, [{ type: "COST", reason: "missing-currency" }])).money).toBe("unknown");
    });

    it("preserves a residual per currency even if their numerical sum cancels", async () => {
        const euro = { ...entry, hourlyRate: { currency: "EUR", amount: 800 }, costRate: { currency: "EUR", amount: 1200 } };
        expect(await check("PROFIT", [entry, euro], { USD: 2401, EUR: -401 })).toMatchObject({
            money: "different", warnings: ["unknown-cause"],
            differences: [
                { field: "profit", currency: "USD", computed: 2400, delta: 1 },
                { field: "profit", currency: "EUR", computed: -400, delta: -1 },
            ],
        });
        expect((await check("COST", [entry, euro], { USD: 4800 })).money).toBe("unknown");
    });

    it.each([
        [7_916_483_719_987_201, 1],
        [7_916_483_719_987_202, -1],
    ])("rejects the ambiguous rate-second %i even when it rounds back to itself", async (amount, offset) => {
        const oneSecond = { ...entry, timeInterval: { ...entry.timeInterval, duration: "PT1S" },
            costRate: { currency: "USD", amount } };
        const roundedNeighbor = (amount + offset) / 3600;
        expect(amount / 3600).toBe(roundedNeighbor);
        expect(await check("COST", [oneSecond], { USD: roundedNeighbor })).toMatchObject({
            money: "unknown", computed: { cost: [] }, warnings: expect.arrayContaining(["unsafe-amount"]),
        });
        const loss = { ...oneSecond, hourlyRate: { currency: "USD", amount: 0 } };
        expect(await check("PROFIT", [loss], { USD: -roundedNeighbor })).toMatchObject({
            money: "unknown", computed: { profit: [] }, warnings: expect.arrayContaining(["unsafe-amount"]),
        });
    });

    it.each([[225, 48], [450, 49], [900, 50], [1800, 51]])(
        "keeps a binary fraction of %i rate-seconds only while it fits with the integer part", async (amount, power) => {
            const fraction = { ...entry, timeInterval: { ...entry.timeInterval, duration: "PT1S" },
                costRate: { currency: "USD", amount } };
            for (const sign of [-1, 1]) {
                const base = sign * 2 ** power;
                const whole = { ...entry, costRate: { currency: "USD", amount: base } };
                const extra = { ...fraction, costRate: { currency: "USD", amount: sign * amount } };
                const expected = base + sign * amount / 3600;
                expect(expected).not.toBe(base);
                expect(await check("COST", [whole, extra], { USD: expected })).toMatchObject({
                    money: "matched", computed: { cost: [{ currency: "USD", amount: expected }] },
                });
                const larger = { ...whole, costRate: { currency: "USD", amount: base * 2 } };
                const lost = await check("COST", [larger, extra], { USD: base * 2 });
                expect(lost.money).toBe("unknown");
                expect(lost.warnings).toContain("unsafe-amount");
            }
        },
    );

    it("accepts an exact whole minor-unit value at the upper limit", async () => {
        const amount = Number.MAX_SAFE_INTEGER;
        const whole = { ...entry, costRate: { currency: "USD", amount } };
        expect(await check("COST", [whole], { USD: amount })).toMatchObject({
            money: "matched", computed: { cost: [{ currency: "USD", amount }] }, warnings: [],
        });
    });

    it("subtracts exact rate products before division and withholds an unsafe delta", async () => {
        const high = { ...entry, hourlyRate: { currency: "USD", amount: Number.MAX_SAFE_INTEGER } };
        const second = {
            ...high, timeInterval: { ...entry.timeInterval, duration: "PT1S" },
            costRate: { currency: "USD", amount: Number.MAX_SAFE_INTEGER - 1 },
        };
        expect(await check("PROFIT", [second], { USD: 1 / 3600 })).toMatchObject({
            money: "matched", computed: { profit: [{ currency: "USD", amount: 1 / 3600 }] },
        });
        expect(await check("PROFIT", [high], { USD: -Number.MAX_SAFE_INTEGER })).toMatchObject({
            money: "unknown", differences: [], warnings: ["unsafe-amount"],
        });
    });

    it("withholds a lost signed fraction even when the rounded difference is a safe integer", async () => {
        for (const sign of [1, -1]) {
            const half = { ...entry, timeInterval: { ...entry.timeInterval, duration: "PT30M" },
                hourlyRate: { currency: "USD", amount: 2 }, costRate: { currency: "USD", amount: 2 + sign } };
            const unsafe = await check("PROFIT", [half], { USD: sign * 2 ** 52 });
            expect(unsafe.money).toBe("unknown");
            expect(unsafe.warnings).toContain("unsafe-amount");
            expect(unsafe.differences.some((d) => d.field === "profit")).toBe(false);
            const safe = await check("PROFIT", [half], { USD: sign * 2 ** 46 });
            expect(safe.differences.find((d) => d.field === "profit")?.delta).toBe(sign * (2 ** 46 + 0.5));
        }
    });

    it("retains ordinary differences after dividing one rate-second", async () => {
        const oneSecond = { ...entry, timeInterval: { ...entry.timeInterval, duration: "PT1S" },
            costRate: { currency: "USD", amount: 1 } };
        const result = await check("COST", [oneSecond], { USD: 1 });
        expect(result.money).toBe("different");
        expect(result.warnings).not.toContain("unsafe-amount");
        expect(result.differences.find((d) => d.field === "cost")?.delta).toBe(1 - 1 / 3600);
    });

    it("withholds a small reported fraction that disappears entirely in a large delta", async () => {
        const high = { ...entry, costRate: { currency: "USD", amount: 2 ** 46 } };
        expect(await check("COST", [high], { USD: 0.00001 })).toMatchObject({
            money: "unknown", warnings: ["unsafe-amount"], differences: [],
        });
    });
});

describe("residuals on reports with rounding enabled", () => {
    function run(rounding: boolean, total: number, earned: number) {
        const seconds = durationSeconds(rounding ? 8 : 3);
        const amounts = { TOTAL: reportedMinorUnits(total), EARNED: reportedMinorUnits(earned) };
        return {
            request: { amountShown: "EARNED", rounding }, data: {}, amountsHidden: false,
            amounts: { byCurrency: [{ currency: "USD", amounts }], mixed: false, unknown: [] },
            totals: { entriesCount: 2, seconds, billableSeconds: seconds },
        };
    }
    function short(amount: number, duration: string) {
        return { ...entry, hourlyRate: { currency: "USD", amount }, timeInterval: { ...entry.timeInterval, duration } };
    }
    it.each([
        ["rounded TOTAL does not match the reported seconds at this rate", 900, 900, 2.25, 2, 0.75],
        ["EARNED differs from rounded TOTAL", 900, 900, 2, 3, 0.75],
        ["control TOTAL differs from the independent estimate", 900, 900, 2, 2, 0.625],
        ["same weighted average but two distinct rates", 1800, 450, 2, 2, 0.75],
    ])("leaves unexplained cents unknown when %s (%s, %s, %s, %s, %s)", async (_case, first, second, total, earned, control) => {
        const rows = [short(first, "PT1S"), short(second, "PT2S")];
        const result = await compareReport("summary", run(true, total, earned), stream(rows), async () => run(false, control, 1));
        expect(result.differences.find(({ field }) => field === "earned")).toMatchObject({
            computed: 0.75, unrounded: 1, explanation: "unknown",
        });
        expect(result.warnings).toContain("unknown-cause");
    });
});
