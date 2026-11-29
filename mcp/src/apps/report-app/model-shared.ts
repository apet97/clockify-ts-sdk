import { Buffer } from "node:buffer";

import type { ClockifyApi } from "clockify-sdk-ts-115/requests";

import { isCurrencyCode, REPORTS_APP_MODEL_BYTE_LIMIT } from "./constants.js";
import {
    BUDGET_WARNINGS,
    noteReportsAppBudget,
    type ReportsAppBudget,
} from "./model-budget.js";
import type {
    ReportsAppLimits,
    ReportsAppPagedInput,
    ReportsAppPaging,
    ReportsAppQuery,
    ReportsAppTotals,
} from "./model-types.js";
import { canonicalReportsAppPaging } from "./paging.js";

export const REPORT_ROW_LIMIT = 50;
export const CHART_ROW_LIMIT = 12;
export const DESCRIPTION_BYTE_LIMIT = 512;

const AMOUNT_TOTAL_LIMIT = 20;
const LABEL_BYTE_LIMIT = 256;

export function reportQuery(
    input: ReportsAppPagedInput,
    budget: ReportsAppBudget,
): ReportsAppQuery {
    return {
        dateRangeStart: boundedText(
            input.dateRangeStart,
            LABEL_BYTE_LIMIT,
            budget,
            BUDGET_WARNINGS.labels,
        ),
        dateRangeEnd: boundedText(
            input.dateRangeEnd,
            LABEL_BYTE_LIMIT,
            budget,
            BUDGET_WARNINGS.labels,
        ),
        ...(input.dateRangeType !== undefined
            ? {
                  dateRangeType: boundedText(
                      input.dateRangeType,
                      LABEL_BYTE_LIMIT,
                      budget,
                      BUDGET_WARNINGS.labels,
                  ),
              }
            : {}),
        ...(input.timeZone !== undefined
            ? {
                  timeZone: boundedText(
                      input.timeZone,
                      LABEL_BYTE_LIMIT,
                      budget,
                      BUDGET_WARNINGS.labels,
                  ),
              }
            : {}),
        ...(input.page !== undefined ? { page: positiveInteger(input.page, 1) } : {}),
        ...(input.pageSize !== undefined
            ? { pageSize: positiveInteger(input.pageSize, REPORT_ROW_LIMIT) }
            : {}),
    };
}

export function reportTotals(
    totals: Array<ClockifyApi.TimeEntryReportTotals | null> | undefined,
    budget: ReportsAppBudget,
): ReportsAppTotals {
    const total = totals?.find((candidate) => candidate !== null);
    const sourceAmounts = total?.amounts ?? [];
    if (sourceAmounts.length > AMOUNT_TOTAL_LIMIT) {
        noteReportsAppBudget(budget, BUDGET_WARNINGS.totals);
    }
    return {
        durationSeconds: finiteNumber(total?.totalTime),
        billableSeconds: finiteNumber(total?.totalBillableTime),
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
    return value !== null && typeof value === "object" && !Array.isArray(value)
        ? value as Record<string, unknown>
        : undefined;
}

/** The reports host adds currency breakdowns beyond the declared SDK shapes. */
export function reportMoney(totals: unknown, rows: readonly unknown[] = []) {
    const records = (Array.isArray(totals) ? totals : [totals]).map(record).filter(total => total !== undefined);
    const codes = new Set<string>();
    const breakdown: ReportsAppTotals["amounts"] = [];
    let missingCode = false;
    let mixed = false;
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
        mixed ||= multipleCurrencies;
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
        // Some responses carry one total record per currency instead of a breakdown array.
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
    mixed ||= codes.size > 1;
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
    source: unknown, rows: readonly unknown[], totals: ReportsAppTotals, budget: ReportsAppBudget,
) {
    const { currency, mixed, codes, breakdown, omitted, totalAmount } = reportMoney(source, rows);
    const warnings: string[] = [];
    if (mixed) {
        const labels = [...codes].slice(0, 5).join(", ");
        warnings.push(`Totals mix currencies${labels ? ` (${labels}${codes.size > 5 ? ", …" : ""})` : ""}.`);
        totals.amounts = breakdown;
        if (omitted) noteReportsAppBudget(budget, BUDGET_WARNINGS.totals);
    } else if (!totals.amounts.length && typeof totalAmount === "number" && Number.isFinite(totalAmount)) {
        totals.amounts.push({ type: "TOTAL", value: totalAmount });
    }
    return { ...(currency && { currency }), totals, warnings };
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

/**
 * Rows this page can hold out of a whole-report `total`: `limits.omitted` is
 * shown-vs-available for THIS page, so the multi-page total must not be used
 * directly (page 3 of 150 would announce "100 rows omitted"). A total that is
 * not a non-negative safe integer is unknown (`null`), which also keeps the
 * model inside its own client validator.
 */
export function pageAvailable(total: number | null, page: number, pageSize: number): number | null {
    if (total === null || !Number.isSafeInteger(total) || total < 0) return null;
    return Math.min(Math.max(total - (page - 1) * pageSize, 0), pageSize);
}

/** `total + value`, saturated at ±Number.MAX_VALUE: two finite upstream
 *  numbers can overflow to Infinity, which JSON serializes as `null` and the
 *  widget's model validator then rejects. */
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
