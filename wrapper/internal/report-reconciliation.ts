import type { ReportKind, ReportResult, ReportTimeTotals } from "../report-query.js";
import type { ClockifyApi } from "../requests.js";

import { durationSeconds, parseDuration, type DurationSeconds } from "./domain-duration.js";
import { reportedMinorUnits, roundMinorUnits, type ReportedMinorUnits } from "./domain-money.js";
import { isRecord } from "./is-record.js";
import { canonical } from "./plan-digest.js";
import type { ReportAmountBreakdown } from "./report-money.js";

type Outcome = "matched" | "different" | "unknown";
type CalculatedAmount = { currency: string; amount: ReportedMinorUnits };
type Rate = { currency: string; amount: bigint };
const fields = { EARNED: "earned", COST: "cost", PROFIT: "profit" } as const;
type Measure = keyof typeof fields;

export type ReportWarning = "running-entry" | "unknown-duration" | "unknown-billability" | "missing-rate"
    | "missing-report-time" | "missing-report-amount" | "hidden-amounts" | "unsupported-measure"
    | "rounding-enabled" | "unknown-cause" | "unsafe-amount" | "rate-currency-mismatch";

export interface ReportDifference {
    readonly field: keyof ReportTimeTotals | (typeof fields)[Measure];
    readonly currency?: string;
    readonly reported: number;
    readonly computed: number;
    /** Report minus the independent calculation, always within one measure and currency. */
    readonly delta: number;
    /** Same report with rounding disabled, when available. */
    readonly unrounded?: number;
    /** Billable time returned by the optional EARNED comparison, when it matches the entries. */
    readonly earnedBillableSeconds?: DurationSeconds;
    readonly explanation: "matches-without-rounding" | "matches-rounded-minor-units"
        | "matches-time-and-minor-rounding" | "matches-earned-billable-time" | "unknown";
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
        readonly earned: readonly CalculatedAmount[];
        /** Prorated cost on all entries, when COST was selected and reported. */
        readonly cost?: readonly CalculatedAmount[];
        /** Billable earnings less all costs within each currency, when PROFIT was selected and reported. */
        readonly profit?: readonly CalculatedAmount[];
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
    if (magnitude > limit * 3600n) return;
    // Divide safe integers directly to avoid double rounding (e.g. 6000/3600).
    const divide = (value: bigint) => value <= limit
        ? Number(value) / 3600
        : Number(value / 3600n) + Number(value % 3600n) / 3600;
    const amount = divide(magnitude);
    const remainder = magnitude % 3600n;
    // 3600 = 225 * 16. Multiples of 225 have an exact binary fraction if
    // the integer part leaves enough bits for that fraction (e.g. 2^46 + 1/2).
    // Otherwise a non-exact quotient can round back to the input even when
    // its neighbor produces the same double.
    const recovered = (amount - Number(magnitude / 3600n)) * 3600;
    if (remainder % 225n === 0n) {
        if (recovered !== Number(remainder)) return;
    } else if (Math.round(recovered) !== Number(remainder) ||
        divide(magnitude - 1n) === amount || divide(magnitude + 1n) === amount) return;
    return reportedMinorUnits(units < 0n ? -amount : amount);
}

function rate(value: ClockifyApi.TimeEntry["hourlyRate"]): Rate | undefined {
    const { amount, currency } = value ?? {};
    if (amount === undefined || !Number.isSafeInteger(amount) || typeof currency !== "string" || !/^[A-Z]{3}$/u.test(currency)) return;
    return { currency, amount: BigInt(amount) };
}

function prices(products: Map<string, bigint>, warnings: Set<ReportWarning>) {
    const result: CalculatedAmount[] = [];
    for (const [currency, product] of products) {
        const amount = prorate(product);
        if (amount === undefined) {
            warnings.add("unsafe-amount");
            return;
        }
        result.push({ currency, amount });
    }
    return result;
}

async function compute(entries: AsyncIterable<ClockifyApi.TimeEntry>, warnings: Set<ReportWarning>, measure?: Measure) {
    let entriesCount = 0, seconds = 0, billableSeconds = 0;
    // Preserve exact integer rate × seconds by currency. Divide once, even with many short entries.
    const revenues = new Map<string, bigint>(), costOrProfit = new Map<string, bigint>();
    let timed = true, billableKnown = true, earningsKnown = true, costsKnown = true;
    let uniformRate: Rate | null | undefined;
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
            billableKnown = earningsKnown = costsKnown = false;
            continue;
        }
        if (elapsed === undefined) {
            if (entry.billable) billableKnown = earningsKnown = false;
            continue;
        }
        if (entry.billable) billableSeconds += elapsed;
        if (!measure) continue;
        const hourly = entry.billable ? rate(entry.hourlyRate) : undefined;
        if (entry.billable && !hourly) {
            if (measure !== "COST") warnings.add("missing-rate");
            earningsKnown = false;
        }
        if (hourly) {
            const { currency, amount } = hourly;
            revenues.set(currency, (revenues.get(currency) ?? 0n) + BigInt(elapsed) * amount);
            if (uniformRate === undefined) uniformRate = hourly;
            else if (uniformRate?.currency !== currency || uniformRate.amount !== amount) uniformRate = null;
        } else {
            uniformRate = null;
        }
        if (measure === "EARNED") continue;
        // reports-measures-20261213050121455 includes the cost of nonbillable time.
        // PROFIT subtracts that cost too. Do the subtraction before any division.
        const cost = rate(entry.costRate);
        if (!cost) {
            warnings.add("missing-rate");
            costsKnown = false;
        } else if (measure === "PROFIT" && hourly && hourly.currency !== cost.currency) {
            warnings.add("rate-currency-mismatch");
            costsKnown = false;
        } else {
            const amount = measure === "COST" ? cost.amount : (hourly?.amount ?? 0n) - cost.amount;
            costOrProfit.set(cost.currency, (costOrProfit.get(cost.currency) ?? 0n) + BigInt(elapsed) * amount);
        }
    }
    if (!Number.isSafeInteger(seconds)) throw new RangeError("Time entry total exceeds safe integer seconds.");
    const earned = earningsKnown ? prices(revenues, warnings) : undefined;
    const complete = timed && costsKnown && (measure === "COST" || (measure === "PROFIT" && earningsKnown));
    const selected = measure === "EARNED" ? earned : complete ? prices(costOrProfit, warnings) : undefined;
    return {
        selected, uniformRate,
        computed: {
            entriesCount, ...(timed && { seconds: durationSeconds(seconds) }),
            ...(billableKnown && { billableSeconds: durationSeconds(billableSeconds) }),
            earned: earned ?? [],
            ...(measure === "COST" && { cost: selected ?? [] }),
            ...(measure === "PROFIT" && { profit: selected ?? [] }),
        },
    };
}

type Report = ReportResult<{ amountShown?: string; rounding?: boolean }, unknown>;

function selectedMeasure({ request, amounts }: Report): Measure | undefined {
    const measure = request.amountShown ?? "EARNED";
    if (measure === "EARNED") return measure;
    if ((measure === "COST" || measure === "PROFIT") &&
        (amounts.byCurrency.some((row) => row.amounts[measure] !== undefined) ||
            amounts.unknown.some((issue) => issue.type === measure))) return measure;
    return;
}

// reports-rates-20261213035604129, filter-clients-tags: the workspace declares
// two currencies even though both explicit breakdowns contain only the filtered
// EUR entries. Never infer this exception from a scalar or partial page alone.
function filteredCurrencyMatch(
    { request, data, amounts }: Report, time: Outcome, measure: Measure, selected?: readonly CalculatedAmount[],
): boolean {
    const row = amounts.byCurrency[0], calculated = selected?.[0];
    if (time !== "matched" || measure !== "EARNED" || amounts.unknown.length || !row || !calculated ||
        selected.length !== 1 || calculated.currency !== row.currency || row.amounts.TOTAL !== calculated.amount ||
        row.amounts.EARNED !== calculated.amount || !isRecord(data) ||
        !Array.isArray(data.totals) || data.totals.length !== 1) return false;
    const filters: Record<string, unknown> = request;
    const filtered = ["projects", "clients", "users", "tags", "tasks"].some((field) => {
        const filter = filters[field];
        return isRecord(filter) && Array.isArray(filter.ids) && filter.ids.length > 0;
    });
    const total: unknown = data.totals[0];
    if (!filtered || !isRecord(total) || typeof total.numOfCurrencies !== "number" ||
        !Number.isSafeInteger(total.numOfCurrencies) || total.numOfCurrencies < 2 ||
        !Array.isArray(total.amounts) || total.amounts.length !== 1) return false;
    const { currency, amount } = calculated;
    if (typeof total._id === "string" && /^[A-Z]{3}$/u.test(total._id) && total._id !== currency) return false;
    const item: unknown = total.amounts[0];
    const sole = (parts: unknown) => Array.isArray(parts) && parts.length === 1 &&
        isRecord(parts[0]) && parts[0].currency === currency && parts[0].amount === amount;
    // Up to three group levels, each with possible measure and currency children.
    const consistent = (items: unknown, depth = 5): boolean => items == null ||
        (Array.isArray(items) && items.every((part: unknown) => depth > 0 && isRecord(part) &&
            (part.currency == null || part.currency === currency) && consistent(part.children, depth - 1) &&
            consistent(part.amounts, depth - 1) && consistent(part.amountByCurrency, depth - 1)));
    return isRecord(item) && item.type === measure && (item.currency == null || item.currency === currency) &&
        (total.currency == null || total.currency === currency) && (item.value == null || item.value === amount) &&
        (total.totalAmount == null || total.totalAmount === amount) &&
        sole(total.totalAmountByCurrency) && sole(item.amountByCurrency) &&
        consistent(data.groupOne) && consistent(data.timeentries) && consistent(data.timeEntries);
}

function safeDelta(actual: number, expected: number): boolean {
    const difference = actual - expected;
    if (Math.abs(difference) > Number.MAX_SAFE_INTEGER) return false;
    // Recover the rounding error of the sum (FastTwoSum, larger magnitude
    // first). Allow normal binary noise, but not a lost half rate-second.
    const [large, small] = Math.abs(actual) >= Math.abs(expected) ? [actual, -expected] : [-expected, actual];
    return (small === 0 || difference !== large) && Math.abs(small - (difference - large)) < 0.5 / 3600;
}

/** A single rate lets us check both totals without guessing how individual entries were rounded. */
function matchesCombinedRounding(
    report: Report, control: Report, computed: ReportReconciliation["computed"], hourly: Rate,
): boolean {
    if (!report.request.rounding || control.request.rounding !== false ||
        computed.seconds === undefined || control.totals.seconds !== computed.seconds ||
        report.totals.seconds === computed.seconds) return false;
    // In reports-rounding-nearest-15-20261213044720622 the control had fractional TOTAL
    // and integral EARNED. Require both equalities in each report with no residual.
    for (const run of [control, report]) {
        const { totals, amounts } = run;
        const [row] = amounts.byCurrency;
        if (run.amountsHidden || run.request.amountShown !== "EARNED" || amounts.mixed || amounts.unknown.length ||
            amounts.byCurrency.length !== 1 || row?.currency !== hourly.currency ||
            totals.entriesCount !== computed.entriesCount || totals.seconds === undefined ||
            totals.seconds !== totals.billableSeconds) return false;
        const { TOTAL, EARNED } = row.amounts;
        if (TOTAL === undefined || TOTAL !== prorate(BigInt(totals.seconds) * hourly.amount) ||
            EARNED !== roundMinorUnits(TOTAL)) return false;
    }
    return true;
}

// reports-measures-20261213050121455 returned zero billable seconds for COST and
// PROFIT. Check the same query with EARNED before describing that specific equality.
async function earnedComparison(
    report: Report, computed: ReportReconciliation["computed"], read: () => Promise<Report>,
): Promise<DurationSeconds | undefined> {
    const { request, totals } = report;
    if ((request.amountShown !== "COST" && request.amountShown !== "PROFIT") ||
        request.rounding !== false || totals.entriesCount !== computed.entriesCount ||
        computed.seconds === undefined || totals.seconds !== computed.seconds ||
        totals.billableSeconds !== 0 || computed.billableSeconds === undefined || computed.billableSeconds <= 0) return;
    const control = await read();
    if (control.amountsHidden || control.request.amountShown !== "EARNED" ||
        !control.amounts.byCurrency.length || control.amounts.byCurrency.some((row) => row.amounts.EARNED === undefined) ||
        control.amounts.unknown.some((issue) => issue.type === "EARNED") ||
        canonical(control.request) !== canonical({ ...request, amountShown: "EARNED" }) ||
        control.totals.entriesCount !== computed.entriesCount || control.totals.seconds !== computed.seconds ||
        control.totals.billableSeconds !== computed.billableSeconds) return;
    return control.totals.billableSeconds;
}

export async function compareReport(
    kind: ReportKind, report: Report, entries: AsyncIterable<ClockifyApi.TimeEntry>,
    unrounded: () => Promise<Report>, earned?: () => Promise<Report>,
): Promise<ReportReconciliation> {
    const warnings = new Set<ReportWarning>();
    const { totals: reported, amounts, request } = report;
    const hidden = report.amountsHidden || request.amountShown === "HIDE_AMOUNT";
    const measure = hidden ? undefined : selectedMeasure(report);
    const { computed, selected, uniformRate } = await compute(entries, warnings, measure);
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
    } else if (!measure) {
        warnings.add("unsupported-measure");
    } else if (!amounts.byCurrency.length || (amounts.mixed && amounts.byCurrency.length === 1 &&
        !filteredCurrencyMatch(report, time, measure, selected)) ||
        amounts.unknown.some((issue) => issue.type === measure)) {
        warnings.add("missing-report-amount");
    } else if (selected) {
        const remaining = new Map(selected.map(({ currency, amount }) => [currency, amount]));
        money = "matched";
        for (const row of amounts.byCurrency) {
            const actual = row.amounts[measure];
            const expected = remaining.get(row.currency) ?? (measure === "EARNED" ? 0 : undefined);
            remaining.delete(row.currency);
            if (actual === undefined || expected === undefined) {
                warnings.add("missing-report-amount");
            } else if (!safeDelta(actual, expected)) {
                warnings.add("unsafe-amount");
                if (money === "matched") money = "unknown";
            } else if (actual !== expected) {
                money = "different";
                discrepancies.push({ field: fields[measure], currency: row.currency, reported: actual, computed: expected, delta: actual - expected });
            }
        }
        if (remaining.size) warnings.add("missing-report-amount");
        if (money === "matched" && warnings.has("missing-report-amount")) money = "unknown";
    }
    // A control read identifies the effect of turning off rounding without assuming any rounding rule.
    const control = request.rounding && discrepancies.length ? await unrounded() : undefined;
    const earnedBillableSeconds = earned && money !== "unknown" && !warnings.has("missing-report-amount")
        ? await earnedComparison(report, computed, earned) : undefined;
    const differences = discrepancies.map((difference): ReportDifference => {
        const { field, currency } = difference;
        if (field === "billableSeconds" && earnedBillableSeconds !== undefined) {
            return { ...difference, earnedBillableSeconds, explanation: "matches-earned-billable-time" };
        }
        let value: number | undefined;
        if (field === "earned" || field === "cost" || field === "profit") {
            if (control && !control.amountsHidden && measure && selectedMeasure(control) === measure &&
                !control.amounts.unknown.some((issue) => issue.type === measure)) {
                value = control.amounts.byCurrency.find((row) => row.currency === currency)?.amounts[measure];
            }
        } else {
            value = control?.totals[field];
        }
        // In domain-verify-20261213041224797 TOTAL preserved half a cent while
        // EARNED matched explicit rounding. Describe the equality, never force it.
        let explanation: ReportDifference["explanation"] = "unknown";
        if (value === difference.computed) {
            explanation = "matches-without-rounding";
        } else if (field === "earned" && request.amountShown === "EARNED") {
            const total = amounts.byCurrency.find((row) => row.currency === currency)?.amounts.TOTAL;
            if (total !== undefined && total === difference.computed && roundMinorUnits(total) === difference.reported) {
                explanation = "matches-rounded-minor-units";
            } else if (control && uniformRate && matchesCombinedRounding(report, control, computed, uniformRate)) {
                explanation = "matches-time-and-minor-rounding";
            }
        }
        if (explanation === "unknown") warnings.add("unknown-cause");
        return { ...difference, ...(value !== undefined && { unrounded: value }), explanation };
    });
    return { kind, time, money, reported, amounts, computed, differences, warnings: [...warnings] };
}
