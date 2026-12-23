import { deepFreeze } from "./internal/deep-freeze.js";
import type { UnbrandedNumber } from "./internal/domain-brand.js";
import { parseDuration } from "./internal/domain-duration.js";
import { isRecord } from "./internal/is-record.js";
import type { ReportAmountBreakdown, ReportAmountType } from "./internal/report-money.js";
import { localWallClock, wallClockFormatter } from "./internal/wall-clock.js";
import { brandErrorClass } from "./src/errors/brand.js";

/**
 * One semantic data layer. Report queries, sync mirrors, data feeds and add-ons extract the same
 * time entry facts, and every metric is computed from facts by the definitions below.
 */

export type UnknownReason =
    | "running" | "missing-duration" | "missing-billable" | "missing-rate" | "missing-currency" | "hidden" | "invalid"
    | "not-reported" | "conflict";

/** A value that is known, or unknown with a reason. Unknown is never read as zero. */
export type Maybe<T> = { readonly known: true; readonly value: T } | { readonly known: false; readonly reason: UnknownReason };

/** Money always carries its ISO 4217 currency. Amounts are minor units and may hold fractions until presented. */
export interface Money {
    readonly currency: string;
    readonly amount: UnbrandedNumber;
}

/** An hourly rate in whole minor units of one currency. */
export interface Rate {
    readonly currency: string;
    readonly minorPerHour: UnbrandedNumber;
}

export class CurrencyMismatchError extends Error {
    constructor(readonly currencies: readonly string[]) {
        super(`Amounts in ${currencies.join(" and ")} cannot be combined.`);
        this.name = "CurrencyMismatchError";
    }
}
brandErrorClass(CurrencyMismatchError, "CurrencyMismatchError");

const CURRENCY = /^[A-Z]{3}$/u;

export function money(amount: UnbrandedNumber, currency: string): Money {
    if (typeof currency !== "string" || !CURRENCY.test(currency)) throw new TypeError("Money needs a three-letter currency code.");
    if (typeof amount !== "number" || !Number.isFinite(amount)) throw new RangeError("Money needs a finite amount.");
    return Object.freeze({ currency, amount: amount + 0 });
}

/** Add two amounts of the same currency. Different currencies throw instead of mixing. */
export function addMoney(a: Money, b: Money): Money {
    if (a.currency !== b.currency) throw new CurrencyMismatchError([a.currency, b.currency]);
    return money(a.amount + b.amount, a.currency);
}

/** Round once, half away from zero, to whole minor units. Call this only when presenting a total. */
export function presentMoney(value: Money): Money {
    return money(Math.sign(value.amount) * Math.round(Math.abs(value.amount)) + 0, value.currency);
}

const MONTHS = /^\d{4}-\d{2}-\d{2}$/u;

/** The calendar day of an instant in an IANA time zone, as YYYY-MM-DD. Daylight saving changes are respected. */
export function dayOf(instant: string, timeZone: string): string {
    // An instant without Z or an offset would be read in the machine's own zone.
    const ms = /(?:Z|[+-]\d\d:?\d\d)$/i.test(instant) ? Date.parse(instant) : Number.NaN;
    if (!Number.isFinite(ms)) throw new RangeError("Expected an ISO instant with Z or an offset.");
    const day = new Date(localWallClock(wallClockFormatter(timeZone), ms)).toISOString().slice(0, 10);
    if (!MONTHS.test(day)) throw new RangeError("Could not format the day.");
    return day;
}

/** The catalog: entities, dimensions and metrics with their grain, unit, currency, rounding and time-zone rules. */
export const SEMANTIC_CATALOG = deepFreeze({
    version: 1,
    entities: {
        timeEntry: {
            key: "id", grain: "one completed time entry",
            sources: ["timeEntries.listForUser and sync mirrors", "detailed report rows", "data feed rows"],
        },
        project: { key: "id" }, user: { key: "id" }, client: { key: "id" }, task: { key: "id" }, tag: { key: "id" },
    },
    dimensions: {
        day: { rule: "The calendar day of the entry start in the requested IANA time zone. measure requires the zone: pass the workspace or user zone that Clockify's reports use.", summaryGroup: "DATE" },
        project: { rule: "projectId; entries without a project group under null.", summaryGroup: "PROJECT" },
        user: { rule: "userId of the entry owner.", summaryGroup: "USER" },
        client: { rule: "clientId of the entry's project; entries without a client group under null. A summary report groups by it; measure does not, because entry facts carry no client.", summaryGroup: "CLIENT" },
        currency: { rule: "Every money metric is grouped by currency. Totals in different currencies are never added.", summaryGroup: null },
    },
    metrics: {
        entries: {
            entity: "timeEntry", unit: "count", label: "Time entries", additive: true,
            rule: "1 for each time entry, running or not.",
            rounding: "None.",
            summary: {
                amountShown: "HIDE_AMOUNT", total: "entriesCount", group: null,
                groupInstead: "No recorded summary group holds a count. Read the entries or the detailed report rows and call measure(\"entries\", facts, { groupBy }).",
            },
        },
        duration: {
            entity: "timeEntry", unit: "seconds", label: "Tracked time", additive: true,
            rule: "end minus start in whole seconds. A running entry is unknown.",
            rounding: "None. Workspace report rounding is a presentation rule.",
            summary: { amountShown: "HIDE_AMOUNT", total: "totalTime", group: "duration", groupInstead: null },
        },
        billableDuration: {
            entity: "timeEntry", unit: "seconds", label: "Billable time", additive: true,
            rule: "duration when billable is true, 0 when false, unknown when billable is unknown.",
            rounding: "None.",
            summary: {
                amountShown: "EARNED", total: "totalBillableTime", group: null,
                groupInstead: "No recorded summary group holds billable time. Read the entries or the detailed report rows and call measure(\"billableDuration\", facts, { groupBy }).",
            },
        },
        earned: {
            entity: "timeEntry", unit: "money", label: "Billable amount", currency: "the hourly rate's currency", additive: "within one currency",
            rule: "hourly rate × duration ÷ 3600 when billable. A non-billable entry adds nothing in any currency. Unknown when a billable entry's rate or its currency, the billable flag or the duration is unknown.",
            rounding: "Exact until presentation, then half away from zero once per currency total (presentMoney).",
            summary: { amountShown: "EARNED", total: "amounts", group: "amounts", groupInstead: null },
        },
        cost: {
            entity: "timeEntry", unit: "money", label: "Cost amount", currency: "the cost rate's currency", additive: "within one currency",
            rule: "cost rate × duration ÷ 3600, billable or not. Unknown when the cost rate, its currency or the duration is unknown.",
            rounding: "Exact until presentation, then half away from zero once per currency total.",
            summary: { amountShown: "COST", total: "amounts", group: "amounts", groupInstead: null },
        },
        profit: {
            entity: "timeEntry", unit: "money", label: "Profit", currency: "the shared currency of earned and cost", additive: "within one currency",
            rule: "earned minus cost. A non-billable entry's profit is minus its cost. Unknown when earned or cost is unknown, and a conflict when they are in different currencies.",
            rounding: "Exact until presentation, then half away from zero once per currency total.",
            summary: { amountShown: "PROFIT", total: "amounts", group: "amounts", groupInstead: null },
        },
    },
    summary: "Where the summary report carries each metric: request amountShown, then read the total field of totals and the group field of each group (null: groups do not carry it, and groupInstead says where the value per group comes from). amounts is the per-currency list of the amountShown type.",
    unknowns: "An unknown input makes the entry's metric unknown. A group with an unknown member has no total: it reports the known part and the unknown count separately. not-reported: the source left the value out. conflict: sources or currencies disagree.",
} as const);

export type MetricName = keyof typeof SEMANTIC_CATALOG.metrics;
export type GroupBy = "none" | "day" | "project" | "user";

/** The facts every path extracts for one time entry. */
export interface EntryFacts {
    readonly id: string;
    readonly userId: string | null;
    readonly projectId: string | null;
    readonly start: string;
    readonly seconds: Maybe<UnbrandedNumber>;
    readonly billable: Maybe<boolean>;
    readonly hourlyRate: Maybe<Rate>;
    readonly costRate: Maybe<Rate>;
}

const unknown = (reason: UnknownReason) => Object.freeze({ known: false as const, reason });
const known = <T>(value: T) => Object.freeze({ known: true as const, value });
const text = (value: unknown) => (typeof value === "string" && value ? value : null);

function rateOf(value: unknown, fallbackCurrency: unknown, field: "amount" | "rate"): Maybe<Rate> {
    const amount = isRecord(value) ? value[field] : value;
    if (amount === null || amount === undefined) return unknown("missing-rate");
    if (typeof amount !== "number" || !Number.isSafeInteger(amount) || amount < 0) return unknown("invalid");
    const currency = (isRecord(value) && typeof value.currency === "string" && value.currency) || fallbackCurrency;
    if (typeof currency !== "string" || !CURRENCY.test(currency)) return unknown("missing-currency");
    return known({ currency, minorPerHour: amount });
}

function billableOf(value: unknown): Maybe<boolean> {
    return typeof value === "boolean" ? known(value) : unknown("missing-billable");
}

/** The time interval of an entry or report row, and its start, which every fact needs. */
function intervalWithStart(record: Record<string, unknown>, missingStart: string) {
    const interval = isRecord(record.timeInterval) ? record.timeInterval : {};
    const start = text(interval.start);
    if (!start) throw new TypeError(missingStart);
    return { interval, start };
}

/** Facts from a Clockify time entry as the API and sync mirrors return it. A rate without a currency uses currency. */
export function entryFacts(entry: unknown, options: { currency?: string } = {}): EntryFacts {
    if (!isRecord(entry) || typeof entry.id !== "string") throw new TypeError("Expected a time entry with an id.");
    const { interval, start } = intervalWithStart(entry, "A time entry needs a start.");
    let seconds: Maybe<number>;
    if (interval.end === null || interval.end === undefined) seconds = unknown("running");
    else {
        const ms = typeof interval.end === "string" ? Date.parse(interval.end) - Date.parse(start) : Number.NaN;
        seconds = Number.isFinite(ms) && ms >= 0 ? known(Math.floor(ms / 1000)) : unknown("invalid");
    }
    return Object.freeze({
        id: entry.id, userId: text(entry.userId), projectId: text(entry.projectId), start, seconds,
        billable: billableOf(entry.billable),
        hourlyRate: rateOf(entry.hourlyRate, options.currency, "amount"),
        costRate: rateOf(entry.costRate, options.currency, "amount"),
    });
}

/**
 * Facts from a detailed report row. Rates come from earnedRate and costRate in the row currency. rate stands in for a missing
 * earnedRate: a report with amountShown COST shows the cost rate there, and one with PROFIT has no rate
 * (live-settings-rates.json rows 86 and 89).
 * A row without them (amounts hidden) has unknown rates, never zero.
 */
export function reportRowFacts(row: unknown): EntryFacts {
    if (!isRecord(row) || typeof row._id !== "string") throw new TypeError("Expected a detailed report row with an _id.");
    const { interval, start } = intervalWithStart(row, "A report row needs a start.");
    let seconds: Maybe<number> = unknown("missing-duration");
    if (typeof interval.duration === "number" && Number.isSafeInteger(interval.duration) && interval.duration >= 0) {
        seconds = known(interval.duration);
    } else if (typeof interval.duration === "string") seconds = known(parseDuration(interval.duration));
    if (interval.end === null) seconds = unknown("running");
    const hidden = (field: "earnedRate" | "rate" | "costRate") => (Object.hasOwn(row, field) ? rateOf(row[field], row.currency, "rate") : unknown("hidden"));
    return Object.freeze({
        id: row._id, userId: text(row.userId), projectId: text(row.projectId), start, seconds,
        billable: billableOf(row.billable), hourlyRate: hidden(Object.hasOwn(row, "earnedRate") ? "earnedRate" : "rate"), costRate: hidden("costRate"),
    });
}

/** One flat, JSON- and CSV-safe row per entry for data feeds. Unknown values are empty, never 0. */
export interface FeedRow {
    readonly entryId: string;
    readonly userId: string | null;
    readonly projectId: string | null;
    readonly start: string;
    readonly day: string;
    readonly durationSeconds: UnbrandedNumber | null;
    readonly billable: boolean | null;
    readonly hourlyRate: UnbrandedNumber | null;
    readonly hourlyRateCurrency: string | null;
    readonly costRate: UnbrandedNumber | null;
    readonly costRateCurrency: string | null;
    readonly earned: UnbrandedNumber | null;
    readonly earnedCurrency: string | null;
}

export const FEED_COLUMNS = Object.freeze([
    "entryId", "userId", "projectId", "start", "day", "durationSeconds", "billable",
    "hourlyRate", "hourlyRateCurrency", "costRate", "costRateCurrency", "earned", "earnedCurrency",
] as const satisfies readonly (keyof FeedRow)[]);

export function feedRow(facts: EntryFacts, timeZone: string): FeedRow {
    const value = <T>(m: Maybe<T>) => (m.known ? m.value : null);
    const earned = entryMetric("earned", facts);
    const hourlyRate = value(facts.hourlyRate), costRate = value(facts.costRate);
    return Object.freeze({
        entryId: facts.id, userId: facts.userId, projectId: facts.projectId, start: facts.start, day: dayOf(facts.start, timeZone),
        durationSeconds: value(facts.seconds), billable: value(facts.billable),
        hourlyRate: hourlyRate?.minorPerHour ?? null, hourlyRateCurrency: hourlyRate?.currency ?? null,
        costRate: costRate?.minorPerHour ?? null, costRateCurrency: costRate?.currency ?? null,
        earned: !earned.known ? null : typeof earned.value === "number" ? 0 : earned.value.amount,
        earnedCurrency: earned.known && typeof earned.value !== "number" ? earned.value.currency : null,
    });
}

/** Facts back from a feed row, for consumers and for checking that a feed preserves meaning. */
export function feedRowFacts(row: FeedRow): EntryFacts {
    const rate = (amount: number | null, currency: string | null): Maybe<Rate> =>
        amount === null ? unknown("missing-rate") : currency === null ? unknown("missing-currency") : known({ currency, minorPerHour: amount });
    return Object.freeze({
        id: row.entryId, userId: row.userId, projectId: row.projectId, start: row.start,
        seconds: row.durationSeconds === null ? unknown("missing-duration") : known(row.durationSeconds),
        billable: row.billable === null ? unknown("missing-billable") : known(row.billable),
        hourlyRate: rate(row.hourlyRate, row.hourlyRateCurrency), costRate: rate(row.costRate, row.costRateCurrency),
    });
}

function cell(value: string | number | boolean | null): string {
    if (value === null) return "";
    // Only text can carry a formula; a negative number stays a number.
    if (typeof value !== "string") return String(value);
    const s = value;
    return /[",\r\n]/u.test(s) || /^[=+\-@\t\r]/u.test(s) ? `"${(/^[=+\-@\t\r]/u.test(s) ? "'" : "") + s.replaceAll('"', '""')}"` : s;
}

/** RFC 4180 CSV with a header row. Formula-like text is prefixed so spreadsheets do not evaluate it. */
export function feedCsv(rows: readonly FeedRow[]): string {
    return [FEED_COLUMNS.join(","), ...rows.map((row) => FEED_COLUMNS.map((column) => cell(row[column])).join(","))].join("\r\n") + "\r\n";
}

/** Exact rated amount in minor-unit seconds, so sums do not depend on order. */
function rated(rate: Rate, seconds: number): bigint {
    return BigInt(rate.minorPerHour) * BigInt(seconds);
}

type Exact =
    | { kind: "seconds"; value: bigint } | { kind: "count"; value: bigint }
    | { kind: "money"; currency: string; value: bigint } | { kind: "nothing" };

function exactMetric(metric: MetricName, facts: EntryFacts): Maybe<Exact> {
    const { seconds, billable } = facts;
    if (metric === "entries") return known({ kind: "count", value: 1n });
    if (!seconds.known) return seconds;
    switch (metric) {
        case "duration": return known({ kind: "seconds", value: BigInt(seconds.value) });
        case "billableDuration":
            if (!billable.known) return billable;
            return known({ kind: "seconds", value: billable.value ? BigInt(seconds.value) : 0n });
        case "earned": {
            if (!billable.known) return billable;
            if (!billable.value) return known({ kind: "nothing" });
            const rate = facts.hourlyRate;
            if (!rate.known) return rate;
            return known({ kind: "money", currency: rate.value.currency, value: rated(rate.value, seconds.value) });
        }
        case "cost": {
            const rate = facts.costRate;
            if (!rate.known) return rate;
            return known({ kind: "money", currency: rate.value.currency, value: rated(rate.value, seconds.value) });
        }
        case "profit": {
            const earned = exactMetric("earned", facts);
            if (!earned.known) return earned;
            const cost = exactMetric("cost", facts);
            if (!cost.known) return cost;
            if (cost.value.kind !== "money") return unknown("invalid");
            if (earned.value.kind !== "money") return known({ ...cost.value, value: -cost.value.value });
            if (earned.value.currency !== cost.value.currency) return unknown("conflict");
            return known({ kind: "money", currency: cost.value.currency, value: earned.value.value - cost.value.value });
        }
    }
}

function fromExact(exact: Exact): UnbrandedNumber | Money {
    switch (exact.kind) {
        case "seconds": case "count": return Number(exact.value);
        case "money": return money(Number(exact.value) / 3600, exact.currency);
        case "nothing": return 0;
    }
}

/**
 * One entry's metric: seconds for durations, Money for amounts, or unknown. A non-billable entry
 * earns nothing: its earned value is the plain number 0, which adds no amount in any currency.
 */
export function entryMetric(metric: MetricName, facts: EntryFacts): Maybe<UnbrandedNumber | Money> {
    const exact = exactMetric(metric, facts);
    return exact.known ? known(fromExact(exact.value)) : exact;
}

export interface MetricGroup {
    readonly key: string | null;
    /** Seconds for a duration metric. Null when any member is unknown or for money and count metrics. */
    readonly seconds: UnbrandedNumber | null;
    /** Entries counted, for the entries metric. Null for every other metric. */
    readonly count: UnbrandedNumber | null;
    /** One unrounded total per currency, sorted by code, only when every member is known (else empty). Present every total with presentMoney. */
    readonly money: readonly Money[];
    /** The known part of the money totals per currency, for display beside the unknown count. Equals money when complete. */
    readonly knownMoney: readonly Money[];
    /** Members whose value is unknown. When above zero there is no complete total. */
    readonly unknown: UnbrandedNumber;
    readonly reasons: readonly UnknownReason[];
    /** True only when every member is known. */
    readonly complete: boolean;
    /** The known part of a duration total, for display beside the unknown count. */
    readonly knownSeconds: UnbrandedNumber;
}

const GROUP_BY: ReadonlySet<string> = new Set<GroupBy>(["none", "day", "project", "user"]);

/**
 * Aggregate one metric by a dimension. Currencies stay separate and unknown members are counted, never added as zero.
 * Grouping by day needs `timeZone` (the workspace or user zone that Clockify's reports use); without it this throws.
 */
export function measure(
    metric: MetricName, entries: Iterable<EntryFacts>,
    options: { groupBy?: Exclude<GroupBy, "day">; timeZone?: string } | { groupBy: "day"; timeZone: string } = {},
): readonly MetricGroup[] {
    const { groupBy = "none", timeZone } = options;
    if (!GROUP_BY.has(groupBy)) throw new TypeError(`measure: unknown groupBy ${JSON.stringify(groupBy)}; use none, day, project or user.`);
    if (groupBy === "day" && (typeof timeZone !== "string" || timeZone === "")) {
        throw new TypeError("measure: groupBy \"day\" needs a timeZone, the workspace or user zone that Clockify's reports use.");
    }
    const groups = new Map<string | null, { seconds: bigint; count: bigint; money: Map<string, bigint>; unknown: number; reasons: Set<UnknownReason> }>();
    for (const facts of entries) {
        const key = groupBy === "none" ? null : groupBy === "day" ? dayOf(facts.start, timeZone!)
            : groupBy === "project" ? facts.projectId : facts.userId;
        let group = groups.get(key);
        if (!group) groups.set(key, group = { seconds: 0n, count: 0n, money: new Map(), unknown: 0, reasons: new Set() });
        const value = exactMetric(metric, facts);
        if (!value.known) {
            group.unknown++;
            group.reasons.add(value.reason);
        } else if (value.value.kind === "seconds") group.seconds += value.value.value;
        else if (value.value.kind === "count") group.count += value.value.value;
        else if (value.value.kind === "money") group.money.set(value.value.currency, (group.money.get(value.value.currency) ?? 0n) + value.value.value);
    }
    const isDuration = SEMANTIC_CATALOG.metrics[metric].unit === "seconds";
    return [...groups].sort(([a], [b]) => String(a).localeCompare(String(b))).map(([key, group]) => Object.freeze({
        key,
        seconds: isDuration && group.unknown === 0 ? Number(group.seconds) : null,
        count: metric === "entries" ? Number(group.count) : null,
        knownSeconds: Number(group.seconds),
        ...moneyTotals(group.money, group.unknown === 0),
        unknown: group.unknown,
        reasons: Object.freeze([...group.reasons].sort()),
        complete: group.unknown === 0,
    }));
}

function moneyTotals(sums: Map<string, bigint>, complete: boolean): { money: readonly Money[]; knownMoney: readonly Money[] } {
    const knownMoney = Object.freeze([...sums].sort(([a], [b]) => a.localeCompare(b))
        .map(([currency, value]) => money(Number(value) / 3600, currency)));
    return { money: complete ? knownMoney : Object.freeze([]), knownMoney };
}

/**
 * Totals of one measure from a report, per currency, in the same Money shape. Measures the report
 * could not attribute to one currency are listed as unknown, never folded into a total.
 */
export function reportMoney(breakdown: ReportAmountBreakdown, type: ReportAmountType): { money: readonly Money[]; unknown: UnbrandedNumber } {
    const totals = breakdown.byCurrency.flatMap(({ currency, amounts }) => {
        const amount = amounts[type];
        return amount === undefined ? [] : [money(Number(amount), currency)];
    }).sort((a, b) => a.currency.localeCompare(b.currency));
    return { money: Object.freeze(totals), unknown: breakdown.unknown.filter((item) => item.type === type).length };
}
