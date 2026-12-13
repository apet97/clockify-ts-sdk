import { readFileSync } from "node:fs";

import { describe, expect, it, onTestFinished } from "vitest";

import { seedWorkspace } from "../../testkit/scenarios.mjs";
import { reportAmounts } from "../report-query.js";
import type { ClockifyApi } from "../requests.js";

describe("reportAmounts", () => {
    it("preserves the fractional USD breakdown in the captured multi-currency shared report", () => {
        const fixture = new URL("../../spec/evidence/fixtures/shared-report.data.json", import.meta.url);
        const { wire } = JSON.parse(readFileSync(fixture, "utf8")) as { wire: ClockifyApi.SummaryReportResponse };
        expect(reportAmounts(wire.totals, wire.groupOne)).toEqual({
            byCurrency: [{ currency: "USD", amounts: { TOTAL: 40055.555555555555 } }],
            mixed: true,
            unknown: [{ type: "EARNED", reason: "conflicting-currency" }],
        });
    });

    it("keeps each currency and measure separate even when pages repeat the same totals", () => {
        const mock = seedWorkspace({ scenarios: ["multiple-currencies"] });
        onTestFinished(() => mock.close());
        // Synthetic report with one billable hour per currency, plus separate cost and profit figures.
        const earned = mock.state.entries.filter(row => row.billable).map(row => row.hourlyRate);
        const total: ClockifyApi.TimeEntryReportTotals = {
            totalAmount: 17_500,
            totalAmountByCurrency: earned,
            amounts: [
                { type: "EARNED", value: 17_500, amountByCurrency: earned },
                { type: "COST", amountByCurrency: [{ currency: "EUR", amount: 8_000 }, { currency: "USD", amount: 0 }] },
                { type: "PROFIT", amountByCurrency: [{ currency: "EUR", amount: -500 }] },
            ],
        };
        expect(reportAmounts([total, null, total])).toEqual({
            byCurrency: [
                { currency: "USD", amounts: { TOTAL: 10_000, EARNED: 10_000, COST: 0 } },
                { currency: "EUR", amounts: { TOTAL: 7_500, EARNED: 7_500, COST: 8_000, PROFIT: -500 } },
            ],
            mixed: true,
            unknown: [],
        });
    });

    it("attributes each scalar only within its own unambiguous total", () => {
        const result = reportAmounts([
            { currency: "CAD", totalAmount: 0, amounts: [{ type: "EARNED", value: 0 }, { value: 3 }] },
            { _id: "JPY", totalAmount: 200 },
            { totalAmountByCurrency: [{ currency: "AUD", amount: 9 }], amounts: [{ type: "COST", value: 0.125 }] },
            { amounts: [{ type: "PROFIT", currency: "AUD", value: 8.875 }] },
        ]);
        expect(result).toEqual({
            byCurrency: [
                { currency: "CAD", amounts: { TOTAL: 0, EARNED: 0, AMOUNT: 3 } },
                { currency: "JPY", amounts: { TOTAL: 200 } },
                { currency: "AUD", amounts: { TOTAL: 9, COST: 0.125, PROFIT: 8.875 } },
            ],
            mixed: true,
            unknown: [],
        });
    });

    it("does not infer a currency or a total from partial rows, hidden amounts or workspace defaults", () => {
        const rows = [{ currency: "CAD", amount: 50 }];
        expect(reportAmounts([{ workspaceCurrencyCode: "USD", totalAmount: 50 }], rows)).toEqual({
            byCurrency: [], mixed: false, unknown: [{ type: "TOTAL", reason: "missing-currency" }],
        });
        expect(reportAmounts([null, { totalAmount: null, amounts: [] }])).toEqual({
            byCurrency: [], mixed: false, unknown: [],
        });
        expect(reportAmounts(undefined, [...rows, null, { currency: "USD", amount: 20 }])).toEqual({
            byCurrency: [], mixed: true, unknown: [],
        });
    });

    it("withholds conflicting duplicate figures without losing unrelated cost data", () => {
        const first: ClockifyApi.TimeEntryReportTotals = {
            currency: "USD", totalAmount: 10, amounts: [{ type: "COST", value: 3 }],
        };
        expect(reportAmounts([first, { currency: "USD", totalAmount: 20 }, first])).toEqual({
            byCurrency: [{ currency: "USD", amounts: { COST: 3 } }],
            mixed: false,
            unknown: [{ currency: "USD", type: "TOTAL", reason: "conflicting-amount" }],
        });
    });

    it("recognizes a partial breakdown when rows expose another currency", () => {
        expect(reportAmounts([
            { totalAmountByCurrency: [{ currency: "EUR", amount: 9 }], amounts: [{ type: "EARNED", value: 11 }] },
            { currency: "USD", totalAmount: 2 },
        ], [{ currency: "USD" }])).toEqual({
            byCurrency: [
                { currency: "EUR", amounts: { TOTAL: 9 } },
                { currency: "USD", amounts: { TOTAL: 2 } },
            ],
            mixed: true,
            unknown: [{ type: "EARNED", reason: "conflicting-currency" }],
        });
    });

    it("flags conflicting codes and incomplete breakdowns without relabelling an aggregate", () => {
        expect(reportAmounts([
            { currency: "USD", _id: "EUR", totalAmount: 10 },
            { totalAmountByCurrency: [{ currency: "EUR", amount: 9 }, { amount: 2 }],
                amounts: [{ type: "EARNED", value: 11 }, { type: "COST", currency: "eur", value: 5 }] },
        ])).toEqual({
            byCurrency: [{ currency: "EUR", amounts: { TOTAL: 9 } }],
            mixed: true,
            unknown: [
                { type: "TOTAL", reason: "conflicting-currency" },
                { type: "TOTAL", reason: "missing-currency" },
                { type: "COST", reason: "missing-currency" },
                { type: "EARNED", reason: "missing-currency" },
            ],
        });
    });

    it("does not silently substitute a scalar for malformed or unsafe wire amounts", () => {
        expect(reportAmounts([
            { currency: "USD", totalAmount: 22, totalAmountByCurrency: "bad" },
            { currency: "CAD", totalAmount: Number.MAX_SAFE_INTEGER + 1 },
            { amounts: [{ type: "COST", amountByCurrency: [{ currency: "USD", amount: "12" }] }] },
            { amounts: "bad" } as unknown as ClockifyApi.TimeEntryReportTotals,
            { amounts: [null] } as unknown as ClockifyApi.TimeEntryReportTotals,
            { currency: "USD", amounts: [{ type: "COST", value: 12 }] },
        ])).toEqual({
            byCurrency: [], mixed: true,
            unknown: [
                { type: "TOTAL", reason: "invalid-amount" },
                { currency: "CAD", type: "TOTAL", reason: "invalid-amount" },
                { currency: "USD", type: "COST", reason: "invalid-amount" },
                { type: "AMOUNT", reason: "invalid-amount" },
            ],
        });
    });
});
