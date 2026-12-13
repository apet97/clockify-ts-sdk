import type { ReportKind, ReportResult, ReportTimeTotals } from "../report-query.js";
import type { ClockifyApi } from "../requests.js";

import { durationSeconds, parseDuration } from "./domain-duration.js";
import { reportedMinorUnits, roundMinorUnits, type ReportedMinorUnits } from "./domain-money.js";
import type { ReportAmountBreakdown } from "./report-money.js";

type Outcome = "matched" | "different" | "unknown";
export type ReportWarning = "running-entry" | "unknown-duration" | "unknown-billability" | "missing-rate"
    | "missing-report-time" | "missing-report-amount" | "hidden-amounts" | "unsupported-measure"
    | "rounding-enabled" | "unknown-cause" | "unsafe-amount";

export interface ReportDifference {
    readonly field: keyof ReportTimeTotals | "earned";
    readonly currency?: string;
    readonly reported: number;
    readonly computed: number;
    /** Report minus the independent calculation, always within one measure and currency. */
    readonly delta: number;
    /** Same report with rounding disabled, when available. */
    readonly unrounded?: number;
    readonly explanation: "matches-without-rounding" | "matches-rounded-minor-units" | "unknown";
}

export interface ReportReconciliation {
    readonly kind: ReportKind;
    readonly time: Outcome;
    readonly money: Outcome;
    readonly reported: ReportTimeTotals;
    readonly amounts: ReportAmountBreakdown;
    readonly computed: ReportTimeTotals & {
        readonly entriesCount: number;
        /** Unrounded, prorated billable rates in minor units, possibly fractional. */
        readonly earned: readonly { currency: string; amount: ReportedMinorUnits }[];
    };
    readonly differences: readonly ReportDifference[];
    readonly warnings: readonly ReportWarning[];
}

function duration({ timeInterval: interval }: ClockifyApi.TimeEntry): number | undefined {
    if (!interval.end) return;
    if (interval.duration) {
        try { return parseDuration(interval.duration); }
        catch { return; }
    }
    const seconds = (Date.parse(interval.end) - Date.parse(interval.start ?? "")) / 1000;
    return Number.isSafeInteger(seconds) && seconds >= 0 ? seconds : undefined;
}

function prorate(units: bigint): ReportedMinorUnits | undefined {
    const magnitude = units < 0n ? -units : units;
    const limit = BigInt(Number.MAX_SAFE_INTEGER);
    // Dividing the remainder separately for a small product would round twice (for example 6000/3600).
    if (magnitude <= limit) return reportedMinorUnits(Number(units) / 3600);
    if (magnitude > limit * 3600n) return;
    // For larger products, extract the exact integer part first. The fractional part must still
    // distinguish the original rate-second from its neighbours, including near a half-cent tie.
    const whole = Number(magnitude / 3600n);
    const remainder = Number(magnitude % 3600n);
    const amount = whole + remainder / 3600;
    if (Math.round((amount - whole) * 3600) !== remainder) return;
    return reportedMinorUnits(units < 0n ? -amount : amount);
}

async function compute(entries: AsyncIterable<ClockifyApi.TimeEntry>, warnings: Set<ReportWarning>, includeRates: boolean) {
    let entriesCount = 0, seconds = 0, billableSeconds = 0;
    // Preserve exact integer rate × seconds by currency. Divide once, even with many short entries.
    const pricedSeconds = new Map<string, bigint>();
    let timed = true, billableKnown = true, priced = true;
    for await (const entry of entries) {
        entriesCount++;
        const elapsed = duration(entry);
        if (elapsed === undefined) {
            warnings.add(entry.timeInterval.end ? "unknown-duration" : "running-entry");
            timed = false;
        } else {
            seconds += elapsed;
        }
        if (typeof entry.billable !== "boolean") {
            warnings.add("unknown-billability");
            billableKnown = priced = false;
            continue;
        }
        if (!entry.billable) continue;
        if (elapsed === undefined) {
            billableKnown = priced = false;
            continue;
        }
        billableSeconds += elapsed;
        if (!includeRates) continue;
        const { currency, amount } = entry.hourlyRate ?? {};
        if (!currency || !/^[A-Z]{3}$/u.test(currency) || amount === undefined || !Number.isSafeInteger(amount)) {
            warnings.add("missing-rate");
            priced = false;
            continue;
        }
        pricedSeconds.set(currency, (pricedSeconds.get(currency) ?? 0n) + BigInt(elapsed) * BigInt(amount));
    }
    const earned = [];
    for (const [currency, units] of pricedSeconds) {
        const amount = prorate(units);
        if (amount === undefined) {
            priced = false;
            warnings.add("unsafe-amount");
        } else {
            earned.push({ currency, amount });
        }
    }
    if (!Number.isSafeInteger(seconds)) throw new RangeError("Time entry total exceeds safe integer seconds.");
    return {
        priced,
        computed: {
            entriesCount, ...(timed && { seconds: durationSeconds(seconds) }),
            ...(billableKnown && { billableSeconds: durationSeconds(billableSeconds) }),
            earned: priced ? earned : [],
        },
    };
}

type Report = ReportResult<{ amountShown?: string; rounding?: boolean }, unknown>;

export async function compareReport(
    kind: ReportKind, report: Report, entries: AsyncIterable<ClockifyApi.TimeEntry>,
    unrounded: () => Promise<Report>,
): Promise<ReportReconciliation> {
    const warnings = new Set<ReportWarning>();
    const { totals: reported, amounts, request } = report;
    const hidden = report.amountsHidden || request.amountShown === "HIDE_AMOUNT";
    const { computed, priced } = await compute(entries, warnings, !hidden);
    const discrepancies: Omit<ReportDifference, "explanation">[] = [];
    if (request.rounding) warnings.add("rounding-enabled");
    let time: Outcome = "matched";
    for (const field of ["entriesCount", "seconds", "billableSeconds"] as const) {
        const actual = reported[field], expected = computed[field];
        if (actual === undefined) warnings.add("missing-report-time");
        if (actual === undefined || expected === undefined) {
            if (time === "matched") time = "unknown";
        } else if (actual !== expected) {
            time = "different";
            discrepancies.push({ field, reported: actual, computed: expected, delta: actual - expected });
        }
    }

    let money: Outcome = "unknown";
    if (hidden) {
        warnings.add("hidden-amounts");
    } else if (request.amountShown && request.amountShown !== "EARNED") {
        warnings.add("unsupported-measure");
    } else if (!amounts.byCurrency.length || amounts.unknown.some((issue) => issue.type === "EARNED")) {
        warnings.add("missing-report-amount");
    } else if (priced) {
        const remaining = new Map(computed.earned.map(({ currency, amount }) => [currency, amount]));
        money = "matched";
        for (const row of amounts.byCurrency) {
            const actual = row.amounts.EARNED;
            const expected = remaining.get(row.currency) ?? 0;
            remaining.delete(row.currency);
            if (actual === undefined) {
                warnings.add("missing-report-amount");
            } else if (actual !== expected) {
                money = "different";
                discrepancies.push({ field: "earned", currency: row.currency, reported: actual, computed: expected, delta: actual - expected });
            }
        }
        if (remaining.size) warnings.add("missing-report-amount");
        if (money === "matched" && warnings.has("missing-report-amount")) money = "unknown";
    }
    // A control read identifies the effect of turning off rounding without assuming any rounding rule.
    const control = request.rounding && discrepancies.length ? await unrounded() : undefined;
    const differences = discrepancies.map((difference): ReportDifference => {
        const value = difference.field === "earned"
            ? control?.amounts.byCurrency.find((row) => row.currency === difference.currency)?.amounts.EARNED
            : control?.totals[difference.field];
        // In domain-verify-20261213041224797 TOTAL preserved half a cent while
        // EARNED matched explicit rounding. Describe the equality, never force it.
        let explanation: ReportDifference["explanation"] = "unknown";
        if (value === difference.computed) {
            explanation = "matches-without-rounding";
        } else if (difference.field === "earned" && request.amountShown === "EARNED") {
            const total = amounts.byCurrency.find((row) => row.currency === difference.currency)?.amounts.TOTAL;
            if (total !== undefined && total === difference.computed && roundMinorUnits(total) === difference.reported) {
                explanation = "matches-rounded-minor-units";
            }
        }
        if (explanation === "unknown") warnings.add("unknown-cause");
        return { ...difference, ...(value !== undefined && { unrounded: value }), explanation };
    });
    return { kind, time, money, reported, amounts, computed, differences, warnings: [...warnings] };
}
