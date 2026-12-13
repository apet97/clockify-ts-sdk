import type { ClockifyApi } from "../requests.js";

import { reportedMinorUnits, type ReportedMinorUnits } from "./domain-money.js";
import { isRecord } from "./is-record.js";

export type ReportAmountType = "TOTAL" | "EARNED" | "COST" | "PROFIT" | "AMOUNT";

export interface CurrencyAmounts {
    readonly currency: string;
    /** Separate reported measures. TOTAL can describe the same money as EARNED. */
    readonly amounts: Readonly<Partial<Record<ReportAmountType, ReportedMinorUnits>>>;
}

export interface UnknownReportAmount {
    readonly type: ReportAmountType;
    readonly reason: "missing-currency" | "conflicting-currency" | "conflicting-amount" | "invalid-amount";
    readonly currency?: string;
}

export interface ReportAmountBreakdown {
    readonly byCurrency: readonly CurrencyAmounts[];
    /** Multiple codes were visible or the report declared multiple currencies. */
    readonly mixed: boolean;
    /** Measures that could not safely be attributed to one currency and category. */
    readonly unknown: readonly UnknownReportAmount[];
}

function currencyCode(value: unknown): string | undefined {
    return typeof value === "string" && /^[A-Z]{3}$/u.test(value) ? value : undefined;
}

function category(type: unknown): ReportAmountType {
    return type === "EARNED" || type === "COST" || type === "PROFIT" ? type : "AMOUNT";
}

/**
 * Read one report's totals. A page of detail rows or a hierarchy of groups may be incomplete
 * or overlap, so rows can flag additional currencies but are never added to report totals.
 * Preserve fractional wire amounts (see spec/evidence/fixtures/shared-report.data.json).
 */
export function reportAmounts(
    totals: readonly (ClockifyApi.TimeEntryReportTotals | null)[] | undefined,
    rows: readonly unknown[] = [],
): ReportAmountBreakdown {
    const codes = new Set<string>();
    const values = new Map<string, Map<ReportAmountType, ReportedMinorUnits | null>>();
    const unknown = new Map<string, UnknownReportAmount>();
    let mixed = false;
    for (const row of rows) {
        const code = isRecord(row) && currencyCode(row.currency);
        if (code) codes.add(code);
    }
    const [rowCurrency] = codes;
    const mixedRows = codes.size > 1;

    function issue(type: ReportAmountType, reason: UnknownReportAmount["reason"], currency?: string): void {
        unknown.set([type, reason, currency].join("/"), { type, reason, ...(currency && { currency }) });
    }

    // A repeated total can be echoed on several pages. Equal values are a single observation.
    // A null value permanently withholds a conflicting or malformed measure.
    function accept(type: ReportAmountType, currency: string, value: unknown): void {
        const amounts = values.get(currency) ?? new Map<ReportAmountType, ReportedMinorUnits | null>();
        values.set(currency, amounts);
        const prior = amounts.get(type);
        if (prior === null) return;
        if (typeof value !== "number" || !Number.isFinite(value) || Math.abs(value) > Number.MAX_SAFE_INTEGER) {
            amounts.set(type, null);
            issue(type, "invalid-amount", currency);
        } else if (prior !== undefined && prior !== value) {
            amounts.set(type, null);
            issue(type, "conflicting-amount", currency);
        } else {
            amounts.set(type, reportedMinorUnits(value));
        }
    }

    for (const total of totals ?? []) {
        if (!total) continue;
        const labels = new Set<string>();
        const multiple = typeof total.numOfCurrencies === "number" && total.numOfCurrencies > 1;
        mixed ||= multiple;
        let incomplete = false;

        function label(value: unknown): string | undefined {
            const code = currencyCode(value);
            if (code) {
                labels.add(code);
                codes.add(code);
            }
            return code;
        }
        label(total._id);
        if (total.currency != null && !label(total.currency)) incomplete = true;
        const labelled = labels.size > 0;

        // An explicit breakdown replaces the scalar for that measure only. A missing or
        // malformed part is not evidence that an unscoped aggregate belongs to another part.
        function breakdown(type: ReportAmountType, parts: unknown): boolean {
            if (parts == null) return false;
            if (!Array.isArray(parts)) {
                incomplete = true;
                issue(type, "invalid-amount");
                return true;
            }
            for (const part of parts) {
                const code = isRecord(part) && label(part.currency);
                if (code) accept(type, code, part.amount);
                else {
                    incomplete = true;
                    issue(type, "missing-currency");
                }
            }
            return parts.length > 0;
        }

        const scalars: { type: ReportAmountType; value: unknown }[] = [];
        if (!breakdown("TOTAL", total.totalAmountByCurrency) && total.totalAmount != null) {
            scalars.push({ type: "TOTAL", value: total.totalAmount });
        }
        const items: unknown = total.amounts ?? [];
        if (!Array.isArray(items)) issue("AMOUNT", "invalid-amount");
        for (const item of Array.isArray(items) ? items : []) {
            if (!isRecord(item)) {
                issue("AMOUNT", "invalid-amount");
                continue;
            }
            const type = category(item.type);
            if (breakdown(type, item.amountByCurrency) || item.value == null) continue;
            if (item.currency == null) {
                scalars.push({ type, value: item.value });
            } else {
                const code = label(item.currency);
                if (code) accept(type, code, item.value);
                else {
                    incomplete = true;
                    issue(type, "missing-currency");
                }
            }
        }
        const [currency] = labels;
        // A sibling breakdown may be partial. Unlike an explicitly labelled subtotal, it
        // cannot scope other measures when the rows reveal a different currency.
        const ambiguous = !labelled && currency && (mixedRows || (rowCurrency && rowCurrency !== currency));
        for (const { type, value } of scalars) {
            if (multiple || labels.size > 1 || ambiguous) issue(type, "conflicting-currency");
            else if (!currency || incomplete) issue(type, "missing-currency");
            else accept(type, currency, value);
        }
    }
    const byCurrency: CurrencyAmounts[] = [];
    for (const [currency, parts] of values) {
        const amounts: Partial<Record<ReportAmountType, ReportedMinorUnits>> = {};
        for (const [type, value] of parts) {
            if (value !== null) amounts[type] = value;
        }
        if (Object.keys(amounts).length) byCurrency.push({ currency, amounts });
    }
    return { byCurrency, mixed: mixed || codes.size > 1, unknown: [...unknown.values()] };
}
