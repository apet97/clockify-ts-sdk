import { Buffer } from "node:buffer";

import { REPORTS_APP_MODEL_BYTE_LIMIT } from "./constants.js";
import type { ReportsAppModelV1, ReportsAppView, SummaryChartRow } from "./model-types.js";

export type ReportsAppBudget = Set<string>;

export const BUDGET_WARNINGS = {
    labels: "Some labels or query fields were shortened to their UTF-8 byte limits.",
    descriptions: "Some descriptions or notes were shortened to their UTF-8 byte limits.",
    tags: "Additional tags were omitted from the bounded App view.",
    rows: "Rows beyond the bounded App limit were omitted.",
    summaryTraversal:
        "Some summary groups were omitted after the bounded traversal limit was reached.",
    chart: "Chart groups beyond the top 12 were combined into Other or omitted.",
    totals: "Additional amount totals were omitted from the bounded App view.",
    usersWithoutTime: "Additional users without time were omitted from the bounded App view.",
    weeklyDays:
        "Weekly day totals with invalid, out-of-range, duplicate, or excess entries were omitted from the bounded App view.",
    optional:
        "Optional descriptions, notes, tags, secondary labels, or attendance timestamps were pruned before rows to keep the App view below 64 KiB.",
} as const;

export function createReportsAppBudget(): ReportsAppBudget {
    return new Set<string>();
}

export function noteReportsAppBudget(budget: ReportsAppBudget, warning: string): void {
    budget.add(warning);
}

/**
 * Slack for receipt fields `syncBudgetReceipt` rewrites between exact
 * measurements: `limits.shown`/`omitted` digit counts and `truncated` can
 * shrink the serialization by a few bytes without any prune step.
 */
const RECEIPT_SLACK_BYTES = 64;

/**
 * Prune in a fixed order (optional fields, totals, ancillary groups, rows)
 * until the model serializes within the byte budget. Each prune step reports
 * an UPPER bound on the bytes it removed, so `lowerBound` never exceeds the
 * true size; the whole model is re-serialized only when that bound could be
 * within budget or a new warning grew the receipt. The result is identical to
 * measuring after every step, at O(model) instead of O(steps x model) cost
 * (adversarial escape-heavy rows took ~1100 full serializations before).
 */
export function fitReportsAppModel(
    model: ReportsAppModelV1,
    budget: ReportsAppBudget,
): ReportsAppModelV1 {
    let lowerBound = Number.POSITIVE_INFINITY;
    let measuredWarnings = -1;
    for (;;) {
        syncBudgetReceipt(model, budget);
        if (lowerBound <= REPORTS_APP_MODEL_BYTE_LIMIT || model.warnings.length !== measuredWarnings) {
            const exact = reportsAppModelBytes(model);
            if (exact <= REPORTS_APP_MODEL_BYTE_LIMIT) return model;
            lowerBound = exact - RECEIPT_SLACK_BYTES;
            measuredWarnings = model.warnings.length;
        }
        lowerBound -= pruneOneStep(model, budget);
    }
}

/** Apply the next prune step; returns an upper bound on the bytes it removed. */
function pruneOneStep(model: ReportsAppModelV1, budget: ReportsAppBudget): number {
    const optional = pruneOptional(model.view);
    if (optional !== undefined) {
        noteReportsAppBudget(budget, BUDGET_WARNINGS.optional);
        return optional;
    }
    const amount = model.totals.amounts.pop();
    if (amount !== undefined) {
        noteReportsAppBudget(budget, BUDGET_WARNINGS.totals);
        return elementBytes(amount);
    }
    const ancillary = removeAncillary(model.view);
    if (ancillary !== undefined) {
        noteReportsAppBudget(
            budget,
            ancillary.kind === "chart" ? BUDGET_WARNINGS.chart : BUDGET_WARNINGS.usersWithoutTime,
        );
        return ancillary.bytes;
    }
    const row = model.view.rows.pop();
    if (row !== undefined) {
        noteReportsAppBudget(budget, BUDGET_WARNINGS.rows);
        return elementBytes(row);
    }
    throw new Error("Reports App model could not be reduced below its 64 KiB budget.");
}

/** Serialized size of a value (an upper bound on what replacing it saves). */
function jsonBytes(value: unknown): number {
    return Buffer.byteLength(JSON.stringify(value), "utf8");
}

/** Serialized size of an array element plus its separating comma. */
function elementBytes(value: unknown): number {
    return jsonBytes(value) + 1;
}

export function reportsAppModelBytes(model: ReportsAppModelV1): number {
    return Buffer.byteLength(JSON.stringify(model), "utf8");
}

function syncBudgetReceipt(model: ReportsAppModelV1, budget: ReportsAppBudget): void {
    for (const warning of budget) {
        if (!model.warnings.includes(warning)) model.warnings.push(warning);
    }
    model.limits.shown = model.view.rows.length;
    model.limits.omitted =
        model.limits.available === null
            ? null
            : Math.max(model.limits.available - model.limits.shown, 0);
    model.limits.truncated =
        budget.size > 0 ||
        (model.limits.omitted !== null && model.limits.omitted > 0) ||
        pagedViewHasLaterPage(model);
}

/**
 * Whether the report has rows on later pages. `limits.omitted` is per page
 * (see `pageAvailable`), so a known whole-report total decides this; without
 * one, a full page is the only signal.
 */
function pagedViewHasLaterPage(model: ReportsAppModelV1): boolean {
    const view = model.view;
    if (view.kind !== "detailed" && view.kind !== "attendance" && view.kind !== "expense") {
        return false;
    }
    const total = model.totals.entriesCount;
    if (model.limits.available !== null && total !== null) {
        return view.paging.page * view.paging.pageSize < total;
    }
    return model.limits.available === null && view.paging.mayHaveNext;
}

/** Clear one optional field; returns an upper bound on the bytes removed. */
function pruneOptional(view: ReportsAppView): number | undefined {
    switch (view.kind) {
        case "summary":
            return clearLastClientName(view.rows);
        case "detailed":
            for (let index = view.rows.length - 1; index >= 0; index -= 1) {
                const row = view.rows[index];
                if (!row) continue;
                const tag = row.tags.pop();
                if (tag !== undefined) return elementBytes(tag);
                if (row.description !== "") {
                    const bytes = jsonBytes(row.description);
                    row.description = "";
                    return bytes;
                }
                if (row.user.email !== "") {
                    const bytes = jsonBytes(row.user.email);
                    row.user.email = "";
                    return bytes;
                }
            }
            return undefined;
        case "weekly": {
            const clientName = clearLastClientName(view.rows);
            if (clientName !== undefined) return clientName;
            for (let index = view.usersWithoutTime.length - 1; index >= 0; index -= 1) {
                const user = view.usersWithoutTime[index];
                if (user?.email) {
                    const bytes = jsonBytes(user.email);
                    user.email = "";
                    return bytes;
                }
            }
            return undefined;
        }
        case "attendance":
            for (let index = view.rows.length - 1; index >= 0; index -= 1) {
                const row = view.rows[index];
                if (!row) continue;
                if (row.endTime !== null) {
                    const bytes = jsonBytes(row.endTime);
                    row.endTime = null;
                    return bytes;
                }
                if (row.startTime !== null) {
                    const bytes = jsonBytes(row.startTime);
                    row.startTime = null;
                    return bytes;
                }
                if (row.date !== null) {
                    const bytes = jsonBytes(row.date);
                    row.date = null;
                    return bytes;
                }
            }
            return undefined;
        case "expense":
            for (let index = view.rows.length - 1; index >= 0; index -= 1) {
                const row = view.rows[index];
                if (!row) continue;
                if (row.receiptFileName !== null) {
                    const bytes = jsonBytes(row.receiptFileName);
                    row.receiptFileName = null;
                    return bytes;
                }
                if (row.notes !== "") {
                    const bytes = jsonBytes(row.notes);
                    row.notes = "";
                    return bytes;
                }
                if (row.categoryUnit !== null) {
                    const bytes = jsonBytes(row.categoryUnit);
                    row.categoryUnit = null;
                    return bytes;
                }
            }
            return undefined;
    }
}

function clearLastClientName(rows: Array<{ clientName: string | null }>): number | undefined {
    for (let index = rows.length - 1; index >= 0; index -= 1) {
        const row = rows[index];
        if (row && row.clientName !== null) {
            const bytes = jsonBytes(row.clientName);
            row.clientName = null;
            return bytes;
        }
    }
    return undefined;
}

export function combineSummaryChartRows(row: SummaryChartRow, other?: SummaryChartRow): SummaryChartRow {
    function sum(metric: "durationSeconds" | "amount"): number | null {
        const left = row[metric];
        const right = other === undefined ? 0 : other[metric];
        if (left === null || right === null) return null;
        const value = left + right;
        return Number.isFinite(value) ? value : null;
    }
    return { key: "other", label: "Other", durationSeconds: sum("durationSeconds"), amount: sum("amount"), aggregated: true };
}

function removeAncillary(
    view: ReportsAppView,
): { kind: "chart" | "usersWithoutTime"; bytes: number } | undefined {
    switch (view.kind) {
        case "summary": {
            const amountChart = view.amountChart ?? [];
            const chart = amountChart.length > view.chart.length ? amountChart : view.chart;
            const last = chart.pop();
            if (last === undefined) return undefined;
            const previous = chart.pop();
            if (!previous) return { kind: "chart", bytes: elementBytes(last) };
            // Fold the lowest ranked remaining group(s) into Other so pruning
            // still accounts for every known value in this cohort.
            chart.push(combineSummaryChartRows(previous, last));
            return { kind: "chart", bytes: elementBytes(last) + elementBytes(previous) };
        }
        case "attendance":
        case "expense": {
            const item = view.chart.pop();
            return item === undefined ? undefined : { kind: "chart", bytes: elementBytes(item) };
        }
        case "weekly": {
            const user = view.usersWithoutTime.pop();
            return user === undefined ? undefined : { kind: "usersWithoutTime", bytes: elementBytes(user) };
        }
        case "detailed":
            return undefined;
    }
}
