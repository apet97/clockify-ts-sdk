import { Buffer } from "node:buffer";

import { HIDE_AMOUNT } from "@apet97/clockify115-sdk/reports";
import type { ClockifyApi } from "@apet97/clockify115-sdk/requests";

import { isCurrencyCode, isRecord, REPORTS_APP_MODEL_BYTE_LIMIT } from "./constants.js";
import {
    BUDGET_WARNINGS,
    noteReportsAppBudget,
    type ReportsAppBudget,
} from "./model-budget.js";
import type {
    ReportsAppBaseInput,
    ReportsAppLimits,
    ReportsAppPagedInput,
    ReportsAppPaging,
    ReportsAppQuery,
    ReportsAppTotals,
    RowMoney,
} from "./model-types.js";
import { canonicalReportsAppPaging } from "./paging.js";

export const REPORT_ROW_LIMIT = 50;
export const CHART_ROW_LIMIT = 12;
export const DESCRIPTION_BYTE_LIMIT = 512;

const AMOUNT_TOTAL_LIMIT = 20;
const LABEL_BYTE_LIMIT = 256;
const LISTED_CURRENCIES = 5;
const UNPROVEN_BILLABLE = new Set(["COST", "PROFIT", HIDE_AMOUNT]);

type ReportMeasure = Pick<ReportsAppBaseInput, "amountShown" | "amounts">;

/** With both sent, `amounts` decides (docs/report-query.md). */
function measures({ amountShown, amounts }: ReportMeasure): readonly string[] {
    if (amounts?.length) return amounts;
    return amountShown ? [amountShown] : [];
}

/** Clockify answers such a report with `totalAmount: 0`, which is a placeholder and not a sum. */
export function amountsHidden(request: ReportMeasure): boolean {
    const sent = measures(request);
    return sent.length > 0 && sent.every((measure) => measure === HIDE_AMOUNT);
}

export function reportQuery(
    input: ReportsAppPagedInput,
    budget: ReportsAppBudget,
): ReportsAppQuery {
    const label = (value: string): string =>
        boundedText(value, LABEL_BYTE_LIMIT, budget, BUDGET_WARNINGS.labels);
    return {
        dateRangeStart: label(input.dateRangeStart),
        dateRangeEnd: label(input.dateRangeEnd),
        ...(input.timeZone !== undefined ? { timeZone: label(input.timeZone) } : {}),
        ...(input.page !== undefined ? { page: positiveInteger(input.page, 1) } : {}),
        ...(input.pageSize !== undefined
            ? { pageSize: positiveInteger(input.pageSize, REPORT_ROW_LIMIT) }
            : {}),
    };
}

export function reportTotals(
    totals: Array<ClockifyApi.TimeEntryReportTotals | null> | undefined,
    budget: ReportsAppBudget,
    request: ReportMeasure,
): ReportsAppTotals {
    const total = totals?.find((candidate) => candidate !== null);
    const billable = finiteNumber(total?.totalBillableTime);
    const sent = measures(request);
    const unproven = sent.length > 0 && sent.every((measure) => UNPROVEN_BILLABLE.has(measure));
    const sourceAmounts = total?.amounts ?? [];
    if (sourceAmounts.length > AMOUNT_TOTAL_LIMIT) {
        noteReportsAppBudget(budget, BUDGET_WARNINGS.totals);
    }
    return {
        durationSeconds: finiteNumber(total?.totalTime),
        // Clockify reports billable time for EARNED only and answers 0 for these measures (claim data.earned-time).
        billableSeconds: billable === 0 && unproven ? null : billable,
        entriesCount: finiteNumber(total?.entriesCount),
        amounts: sourceAmounts.slice(0, AMOUNT_TOTAL_LIMIT).flatMap((amount) => {
            const value = finiteNumber(amount.value);
            return value === null
                ? []
                : [{ type: displayText(amount.type, budget, "AMOUNT"), value }];
        }),
    };
}

function record(value: unknown): Record<string, unknown> | undefined {
    return isRecord(value) ? value : undefined;
}

export function reportMoney(totals: unknown, rows: readonly unknown[] = []) {
    const records = (Array.isArray(totals) ? totals : [totals]).map(record).filter(total => total !== undefined);
    const codes = new Set<string>();
    const breakdown: ReportsAppTotals["amounts"] = [];
    let missingCode = false;
    let workspaceMixes = false;
    let omitted = false;

    function readBreakdown(values: unknown, type: string, include: boolean) {
        if (!Array.isArray(values)) return;
        for (const item of values) {
            const part = record(item);
            if (!isCurrencyCode(part?.currency)) {
                missingCode = true;
                continue;
            }
            codes.add(part.currency);
            if (include && typeof part.amount === "number" && Number.isFinite(part.amount)) {
                if (breakdown.length < AMOUNT_TOTAL_LIMIT) {
                    breakdown.push({ type, currency: part.currency, value: part.amount });
                } else {
                    omitted = true;
                }
            }
        }
    }

    for (const total of records) {
        const multipleCurrencies = typeof total.numOfCurrencies === "number" && total.numOfCurrencies > 1;
        workspaceMixes ||= multipleCurrencies;
        const code = isCurrencyCode(total.currency) ? total.currency : total._id;
        const direct = total.totalAmountByCurrency;
        const hasDirect = Array.isArray(direct) && direct.length > 0;
        if (isCurrencyCode(code)) codes.add(code);
        readBreakdown(direct, "TOTAL", true);
        const amounts = Array.isArray(total.amounts) ? total.amounts : [];
        for (const item of amounts) {
            const amount = record(item);
            const type = amount?.type;
            readBreakdown(
                amount?.amountByCurrency,
                type === "EARNED" || type === "COST" || type === "PROFIT" ? type : "AMOUNT",
                !hasDirect,
            );
        }
        if (records.length > 1 && !multipleCurrencies && !hasDirect && !amounts.length && isCurrencyCode(code)) {
            readBreakdown([{ currency: code, amount: total.totalAmount }], "TOTAL", true);
        }
    }
    const hasTotalCode = codes.size > 0;
    for (const row of rows) {
        const code = record(row)?.currency;
        if (isCurrencyCode(code)) codes.add(code);
        else if (!hasTotalCode) missingCode = true;
    }
    // numOfCurrencies counts the currencies of the workspace, not those of the report (settings-one.json row 154). A complete breakdown decides.
    const mixed = codes.size > 1 || (workspaceMixes && (breakdown.length === 0 || missingCode));
    const [first] = codes;
    const currency = !mixed && !missingCode ? first : undefined;
    const total = records.length === 1 && !mixed ? records[0] : undefined;
    const amounts = total?.amounts;
    const soleValue = Array.isArray(amounts) && amounts.length === 1 ? record(amounts[0])?.value : undefined;
    const soleSubtotal = breakdown.length === 1 && !missingCode ? breakdown[0]?.value : undefined;
    const totalAmount = total && (total.totalAmount ?? soleValue ?? soleSubtotal);
    return { currency, mixed, codes, breakdown, omitted, totalAmount };
}

export function appMoney(
    source: unknown, rows: readonly unknown[], totals: ReportsAppTotals, budget: ReportsAppBudget, request: ReportMeasure = {},
) {
    if (amountsHidden(request)) {
        return { mixed: false, money: { totals: { ...totals, amounts: [] }, warnings: ["Amounts are hidden in this report."] } };
    }
    const { currency, mixed, codes, breakdown, omitted, totalAmount } = reportMoney(source, rows);
    const warnings: string[] = [];
    if (mixed) {
        const labels = [...codes].slice(0, LISTED_CURRENCIES).join(", ");
        warnings.push(`Totals mix currencies${labels ? ` (${labels}${codes.size > LISTED_CURRENCIES ? ", …" : ""})` : ""}.`);
        totals.amounts = breakdown;
        if (omitted) noteReportsAppBudget(budget, BUDGET_WARNINGS.totals);
    } else if (!totals.amounts.length && typeof totalAmount === "number" && Number.isFinite(totalAmount)) {
        totals.amounts.push({ type: "TOTAL", value: totalAmount });
    }
    return { mixed, money: { ...(currency && { currency }), totals, warnings } };
}

/** The money of one row. In a report that mixes currencies Clockify's `amount` of a row adds them up, so a row in several currencies has one value for each. */
export function rowMoney(source: unknown, mixed: boolean): RowMoney {
    const row = record(source) ?? {};
    const amount = finiteNumber(row.amount as number | null | undefined);
    if (!mixed || amount === null) return { amount };
    if (isCurrencyCode(row.currency)) return { amount, currency: row.currency };
    const measures: unknown[] = Array.isArray(row.amounts) ? row.amounts : [];
    const parts = row.amountByCurrency ?? (measures.length === 1 ? record(measures[0])?.amountByCurrency : undefined);
    const amounts = (Array.isArray(parts) ? parts : []).map(record).flatMap((part) =>
        isCurrencyCode(part?.currency) && typeof part.amount === "number" && part.amount !== 0
            ? [{ currency: part.currency, value: part.amount }]
            : []);
    const [sole] = amounts;
    if (amounts.length === 1 && sole) return { amount: sole.value, currency: sole.currency };
    return amounts.length > 1 ? { amount: null, amounts } : { amount: amount === 0 ? 0 : null };
}

export function requiredReportsAppPaging(
    input: ReportsAppPagedInput,
): ReturnType<typeof canonicalReportsAppPaging> {
    const paging = canonicalReportsAppPaging(input.page, input.pageSize);
    if (input.page !== paging.page || input.pageSize !== paging.pageSize) {
        throw new Error("report App rows require an exact 50-row paging window");
    }
    return paging;
}

export function reportPaging(
    page: number | undefined,
    pageSize: number,
    returned: number,
    total: number | null = null,
): ReportsAppPaging {
    return {
        page: positiveInteger(page, 1),
        pageSize,
        returned,
        mayHaveNext: total !== null && Number.isSafeInteger(total) && total >= 0
            ? positiveInteger(page, 1) * pageSize < total
            : returned >= pageSize,
    };
}

export function pageAvailable(total: number | null, page: number, pageSize: number): number | null {
    if (total === null || !Number.isSafeInteger(total) || total < 0) return null;
    return Math.min(Math.max(total - (page - 1) * pageSize, 0), pageSize);
}

export function addFinite(total: number, value: number): number {
    const sum = total + value;
    return Number.isFinite(sum) ? sum : Math.sign(sum) * Number.MAX_VALUE;
}

export function reportLimits(shown: number, available: number | null): ReportsAppLimits {
    const omitted = available === null ? null : Math.max(available - shown, 0);
    return {
        byteLimit: REPORTS_APP_MODEL_BYTE_LIMIT,
        shown,
        available,
        omitted,
        truncated: omitted !== null && omitted > 0,
    };
}

export function boundedText(
    value: string,
    maxBytes: number,
    budget: ReportsAppBudget,
    warning: string,
): string {
    if (Buffer.byteLength(value, "utf8") <= maxBytes) return value;
    noteReportsAppBudget(budget, warning);
    const suffix = "…";
    const contentLimit = Math.max(maxBytes - Buffer.byteLength(suffix, "utf8"), 0);
    let out = "";
    let bytes = 0;
    for (const character of value) {
        const size = Buffer.byteLength(character, "utf8");
        if (bytes + size > contentLimit) break;
        out += character;
        bytes += size;
    }
    return out + suffix;
}

export function optionalText(
    value: string | null | undefined,
    budget: ReportsAppBudget,
): string | null {
    return typeof value === "string" && value.length > 0
        ? boundedText(value, LABEL_BYTE_LIMIT, budget, BUDGET_WARNINGS.labels)
        : null;
}

/** Clockify sends a list for a group of tags or user groups and an object for a group of entries: neither is one ID. */
export function groupId(group: ClockifyApi.GroupOneDto, budget: ReportsAppBudget): string | null {
    return typeof group._id === "string" ? optionalText(group._id, budget) : null;
}

export function displayText(
    value: string | null | undefined,
    budget: ReportsAppBudget,
    fallback = "",
): string {
    return optionalText(value, budget) ?? fallback;
}

export function optionalBoolean(value: boolean | undefined): boolean | null {
    return typeof value === "boolean" ? value : null;
}

export function finiteNumber(value: number | null | undefined): number | null {
    return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function positiveInteger(value: number | undefined, fallback: number): number {
    return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : fallback;
}
