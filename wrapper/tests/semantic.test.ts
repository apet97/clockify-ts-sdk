import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

import fc from "fast-check";
import { describe, expect, expectTypeOf, it, onTestFinished, vi } from "vitest";

import { createClockifyEmulator } from "../../testkit/emulator.mjs";
import { createSQLiteChangeStore } from "../changes.js";
import { createClockifyClient } from "../create-client.js";
import { iterAll } from "../iter.js";
import { reportAmounts } from "../report-query.js";
import {
    addMoney, CurrencyMismatchError, dayOf, entryFacts, entryMetric, feedCsv, feedRow, feedRowFacts, FEED_COLUMNS, measure,
    money, presentMoney, reportMoney, reportRowFacts, SEMANTIC_CATALOG, type EntryFacts, type FeedRow, type MetricName,
} from "../semantic.js";
import type { ClockifyApi } from "../src/index.js";

type Measure = "EARNED" | "COST" | "PROFIT" | "HIDE_AMOUNT";
interface TwinRows {
    reportAmounts(seconds: number, billable: boolean, hourlyRate: number, costRate: number, measure: Measure):
        { value: number; fields: Record<string, number> };
    reportTotals(rows: readonly { value: number; seconds: number; billable: boolean }[], measure: Measure): unknown;
}
// The twin prices report rows and totals the way recorded Clockify reports do. It is an independent oracle.
const twin = (await import(new URL("../../testkit/report-rows.mjs", import.meta.url).href)) as TwinRows;

interface Work {
    id: string; userId: string; projectId: string | null; start: string; seconds: number;
    billable: boolean | null; rate: number | null; cost: number | null; currency: string | null;
}

const at = (start: string, seconds: number) => new Date(Date.parse(start) + seconds * 1000).toISOString();

/** The API and sync mirror shape: rates carry their currency. */
function apiEntry(w: Work) {
    const rate = (amount: number | null) => (amount === null ? null : { amount, ...(w.currency && { currency: w.currency }) });
    return {
        id: w.id, userId: w.userId, projectId: w.projectId, billable: w.billable,
        timeInterval: { start: w.start, end: at(w.start, w.seconds), duration: `PT${w.seconds}S` },
        hourlyRate: rate(w.rate), costRate: rate(w.cost),
    };
}

/** The detailed report shape: seconds, the row currency, and rate fields only when amounts are shown. */
function reportRow(w: Work) {
    const shown = w.rate !== null && w.cost !== null && w.billable !== null;
    const priced = shown ? twin.reportAmounts(w.seconds, w.billable!, w.rate!, w.cost!, "EARNED").fields : {};
    return {
        _id: w.id, userId: w.userId, projectId: w.projectId, billable: w.billable, currency: w.currency,
        timeInterval: { start: w.start, end: at(w.start, w.seconds), duration: w.seconds, timeZone: "America/New_York" },
        ...priced,
    };
}

function parseCsv(text: string): FeedRow[] {
    const lines = text.trimEnd().split("\r\n");
    const header = lines.shift()!.split(",");
    expect(header).toEqual([...FEED_COLUMNS]);
    const numeric = new Set(["durationSeconds", "hourlyRate", "costRate", "earned"]);
    return lines.map((line) => Object.fromEntries(line.split(",").map((cell, i) => {
        const column = header[i]!;
        const value = cell === "" ? null : column === "billable" ? cell === "true" : numeric.has(column) ? Number(cell) : cell;
        return [column, value];
    })) as unknown as FeedRow);
}

const paths = {
    api: (work: readonly Work[]) => work.map((w) => entryFacts(apiEntry(w))),
    report: (work: readonly Work[]) => work.map((w) => reportRowFacts(reportRow(w))),
    feed: (work: readonly Work[]) => parseCsv(feedCsv(work.map((w) => feedRow(entryFacts(apiEntry(w)), "America/New_York"))))
        .map(feedRowFacts),
};
const metrics: MetricName[] = ["duration", "billableDuration", "earned", "cost"];

describe("one meaning for every number", () => {
    const fixed: Work[] = [
        // Two entries either side of the 2026-03-08 New York DST change and one on the UTC day after.
        { id: "e1", userId: "u1", projectId: "p1", start: "2026-03-08T06:30:00Z", seconds: 5400, billable: true, rate: 12345, cost: 5000, currency: "USD" },
        { id: "e2", userId: "u1", projectId: "p1", start: "2026-03-08T07:30:00Z", seconds: 1800, billable: true, rate: 9999, cost: 4000, currency: "USD" },
        { id: "e3", userId: "u2", projectId: "p2", start: "2026-03-09T03:00:00Z", seconds: 3601, billable: false, rate: 8000, cost: 3000, currency: "USD" },
        { id: "e4", userId: "u2", projectId: null, start: "2026-03-09T15:00:00Z", seconds: 61, billable: true, rate: 1, cost: 0, currency: "USD" },
    ];

    it("gives the same totals through API entries, detailed report rows, a CSV feed and report totals", () => {
        for (const metric of metrics) {
            for (const groupBy of ["none", "day", "project", "user"] as const) {
                const options = { groupBy, timeZone: "America/New_York" };
                const api = measure(metric, paths.api(fixed), options);
                expect(measure(metric, paths.report(fixed), options), `${metric} by ${groupBy}`).toEqual(api);
                expect(measure(metric, paths.feed(fixed), options), `${metric} by ${groupBy}`).toEqual(api);
            }
        }
        expect(measure("duration", paths.api(fixed), { groupBy: "day", timeZone: "America/New_York" }).map((g) => [g.key, g.seconds]))
            .toEqual([["2026-03-08", 10801], ["2026-03-09", 61]]);
        expect(measure("duration", paths.api(fixed), { groupBy: "day", timeZone: "UTC" }).map((g) => [g.key, g.seconds]))
            .toEqual([["2026-03-08", 7200], ["2026-03-09", 3662]]);
        // Reports group by the workspace or user zone, so a day grouping without a zone is refused, not read as UTC.
        expect(() => measure("duration", paths.api(fixed), { groupBy: "day" } as never)).toThrow(/needs a timeZone/);
        expect(() => measure("duration", paths.api(fixed), { groupBy: "client" } as never)).toThrow(/unknown groupBy "client"/);
        expect(() => dayOf("2026-03-08T23:30:00", "UTC")).toThrow(RangeError);
        expect(measure("duration", paths.api(fixed), { groupBy: "day", timeZone: "Asia/Tokyo" }).map((g) => g.key))
            .toEqual(["2026-03-08", "2026-03-09", "2026-03-10"]);

        const priced = fixed.map((w) => ({ ...twin.reportAmounts(w.seconds, w.billable!, w.rate!, w.cost!, "EARNED"), seconds: w.seconds, billable: w.billable! }));
        const fromReport = reportMoney(reportAmounts([twin.reportTotals(priced, "EARNED")] as never), "TOTAL");
        const [earned] = measure("earned", paths.api(fixed));
        expect(fromReport.unknown).toBe(0);
        expect(fromReport.money.map(presentMoney)).toEqual(earned!.money.map(presentMoney));
        expect(earned!.money.map(presentMoney)).toEqual([money(Math.round((12345 * 5400 + 9999 * 1800 + 61) / 3600), "USD")]);
    });

    it("counts entries and gives profit as earned minus cost within one currency", () => {
        expect(measure("entries", paths.api(fixed), { groupBy: "user" }).map((g) => [g.key, g.count, g.seconds])).toEqual([["u1", 2, null], ["u2", 2, null]]);
        const running = entryFacts({ id: "r", timeInterval: { start: "2026-01-01T00:00:00Z", end: null } });
        expect(entryMetric("entries", running)).toEqual({ known: true, value: 1 });
        expect(entryMetric("profit", running)).toEqual({ known: false, reason: "running" });
        for (const groupBy of ["none", "project"] as const) {
            const api = measure("profit", paths.api(fixed), { groupBy });
            expect(measure("profit", paths.report(fixed), { groupBy })).toEqual(api);
            expect(measure("profit", paths.feed(fixed), { groupBy })).toEqual(api);
        }
        const [profit] = measure("profit", paths.api(fixed));
        const [earned] = measure("earned", paths.api(fixed));
        const [cost] = measure("cost", paths.api(fixed));
        expect(profit!.money.map(presentMoney)).toEqual([presentMoney(money(earned!.money[0]!.amount - cost!.money[0]!.amount, "USD"))]);
        expect(profit!.money[0]!.amount).toBeCloseTo(earned!.money[0]!.amount - cost!.money[0]!.amount, 9);
        // e3 is not billable: its profit is minus its cost.
        expect(entryMetric("profit", paths.api([fixed[2]!])[0]!)).toEqual({ known: true, value: money(-3000 * 3601 / 3600, "USD") });
        const mixed = entryFacts({ id: "m", billable: true, hourlyRate: { amount: 100, currency: "USD" }, costRate: { amount: 50, currency: "EUR" },
            timeInterval: { start: "2026-01-01T00:00:00Z", end: "2026-01-01T01:00:00Z" } });
        expect(entryMetric("profit", mixed)).toEqual({ known: false, reason: "conflict" });
        expect(SEMANTIC_CATALOG.metrics.profit.summary.amountShown).toBe("PROFIT");
        expect(SEMANTIC_CATALOG.dimensions.client.summaryGroup).toBe("CLIENT");
    });

    it("names only summary report fields that a recorded reply holds", () => {
        const folder = new URL("../../spec/evidence/recordings/", import.meta.url);
        type Group = Record<string, unknown> & { children?: Group[]; amounts?: { type?: string; value?: number }[] };
        const replies = readdirSync(folder).filter((name) => name.endsWith(".json"))
            .flatMap((name) => (JSON.parse(readFileSync(new URL(name, folder), "utf8")) as { rows?: {
                path?: string; status?: number; request?: { body?: { amountShown?: string } };
                response?: { totals?: (Group | null)[]; groupOne?: Group[] };
            }[] }).rows ?? [])
            .filter((row) => row.path?.endsWith("/reports/summary") && row.status === 200);
        const flat = (groups: Group[] = []): Group[] => groups.flatMap((group) => [group, ...flat(group.children)]);
        for (const [name, { summary }] of Object.entries(SEMANTIC_CATALOG.metrics)) {
            const shown = replies.filter((row) => row.request?.body?.amountShown === summary.amountShown);
            const totals = shown.flatMap((row) => row.response?.totals ?? []).filter((total) => total !== null);
            const groups = shown.flatMap((row) => flat(row.response?.groupOne));
            expect(totals.length, `${name}: recorded totals`).toBeGreaterThan(0);
            expect(groups.length, `${name}: recorded groups`).toBeGreaterThan(0);
            const holds = (rows: Group[], field: string) => rows.some((row) => Object.hasOwn(row, field) &&
                (field !== "amounts" || row.amounts?.some(({ type }) => type === summary.amountShown)));
            expect(holds(totals, summary.total), `${name}: total field ${summary.total}`).toBe(true);
            // A group field carries the metric when, in every recorded reply, its groups add up to the reply's total.
            // Each group's amount is rounded, so money may differ by less than one minor unit for each group.
            const value = (row: Group, field: string) => field === "amounts"
                ? row.amounts?.find(({ type }) => type === summary.amountShown)?.value : row[field];
            const complete = shown.filter((row) => row.response?.totals?.[0] && row.response.groupOne?.length);
            const carries = (field: string) => complete.every(({ response }) => {
                const rows = response!.groupOne!, total = value(response!.totals![0]!, summary.total);
                const sum = rows.reduce((all, row) => all + Number(value(row, field)), 0);
                return Math.abs(sum - Number(total)) < (summary.total === "amounts" ? rows.length : 1);
            });
            expect(complete.length, `${name}: recorded replies with a total and groups`).toBeGreaterThan(0);
            const carrying = [...new Set(groups.flatMap((group) => Object.keys(group)))].filter(carries);
            if (summary.group !== null) expect(carrying, `${name}: group field ${summary.group}`).toContain(summary.group);
            // A metric that no group field carries says where its value per group comes from.
            else {
                expect(carrying, `${name}: no group field`).toEqual([]);
                expect(groups.some((group) => Object.hasOwn(group, summary.total)), `${name}: ${summary.total} on a group`).toBe(false);
                expect(summary.groupInstead, name).toMatch(/measure/);
            }
        }
    });

    it("declares only group fields that a recorded report holds, and each recorded form of their ID", () => {
        const folder = new URL("../../spec/evidence/recordings/", import.meta.url);
        type Group = Record<string, unknown> & { children?: Group[] };
        const flat = (groups: Group[] = []): Group[] => groups.flatMap((group) => [group, ...flat(group.children)]);
        const groups = readdirSync(folder).filter((name) => name.endsWith(".json"))
            .flatMap((name) => (JSON.parse(readFileSync(new URL(name, folder), "utf8")) as { rows?: { path?: string; status?: number; response?: { groupOne?: Group[] } }[] }).rows ?? [])
            .filter(({ path, status }) => status === 200 && /\/reports\/(summary|weekly)$/.test(path ?? ""))
            .flatMap(({ response }) => flat(response?.groupOne));
        const recorded = new Set(groups.flatMap((group) => Object.keys(group)));
        const declared = readFileSync(new URL("../src/api/types/GroupOneDto.ts", import.meta.url), "utf8").matchAll(/^ {4}(\w+)\?:/gm);
        const names = Array.from(declared, ([, name]) => name!);
        expect(names).toContain("_id");
        expect(names.filter((name) => !recorded.has(name))).toEqual([]);
        const form = (id: unknown) => (Array.isArray(id) ? "list" : id === null ? "null" : typeof id);
        expect([...new Set(groups.filter((group) => "_id" in group).map(({ _id }) => form(_id)))].sort()).toEqual(["list", "null", "object", "string"]);
        expectTypeOf<NonNullable<ClockifyApi.GroupOneDto["_id"]>>().toEqualTypeOf<string | string[] | Record<string, string>>();
    });

    it("keeps hidden report amounts unknown instead of zero", () => {
        const hidden = Object.fromEntries(Object.entries(reportRow(fixed[0]!))
            .filter(([key]) => !["rate", "earnedRate", "costRate", "amount", "costAmount", "profitAmount"].includes(key)));
        const facts = reportRowFacts(hidden);
        expect(entryMetric("earned", facts)).toEqual({ known: false, reason: "hidden" });
        const [group] = measure("earned", [facts, ...paths.api(fixed.slice(1, 2))]);
        // An incomplete group has no money total; the known part is kept apart.
        expect(group).toMatchObject({ complete: false, unknown: 1, reasons: ["hidden"], money: [], knownMoney: [money(9999 / 2, "USD")] });
    });

    // Rows 83 to 188: four members' settings, each with the detailed report as EARNED, COST and PROFIT over the same entries.
    it.each([[83, "EARNED"], [86, "COST"], [89, "PROFIT"], [119, "COST"], [152, "COST"], [185, "COST"], [188, "PROFIT"]])(
        "gives Clockify's own amounts for recorded row %i, a detailed report with amountShown %s", (index, amountShown) => {
            const { rows } = JSON.parse(readFileSync(new URL("../../spec/evidence/recordings/live-settings-rates.json", import.meta.url), "utf8")) as {
                rows: { request: { body: unknown }; response: { timeentries: Record<string, number>[] } }[];
            };
            const { request, response: { timeentries } } = rows[index]!;
            expect(request.body).toMatchObject({ amountShown });
            const facts = timeentries.map(reportRowFacts);
            for (const [metric, field] of [["earned", "earnedAmount"], ["cost", "costAmount"], ["profit", "profitAmount"]] as const) {
                const amount = timeentries.reduce((sum, row) => sum + row[field]!, 0);
                expect(measure(metric, facts), metric).toMatchObject([{ complete: true, money: [money(amount, "USD")] }]);
            }
        });

    it("rounds once, half away from zero, and only at presentation", () => {
        expect(presentMoney(money(2.5, "EUR"))).toEqual(money(3, "EUR"));
        expect(presentMoney(money(-2.5, "EUR"))).toEqual(money(-3, "EUR"));
        expect(presentMoney(money(2.4999, "EUR"))).toEqual(money(2, "EUR"));
        // Three entries of 1/3 minor unit each total exactly one: no per-entry rounding.
        const third = (id: string): Work => ({ id, userId: "u", projectId: "p", start: "2026-01-01T00:00:00Z", seconds: 1200, billable: true, rate: 1, cost: 0, currency: "EUR" });
        expect(measure("earned", paths.api([third("a"), third("b"), third("c")]))[0]!.money).toEqual([money(1, "EUR")]);
        expect(SEMANTIC_CATALOG.metrics.earned.rounding).toContain("half away from zero");
    });

    it("refuses to add different currencies and rejects money without a currency", () => {
        expect(() => addMoney(money(1, "USD"), money(1, "EUR"))).toThrow(CurrencyMismatchError);
        expect(addMoney(money(1, "USD"), money(2.5, "USD"))).toEqual(money(3.5, "USD"));
        expect(() => money(1, "usd")).toThrow(TypeError);
        expect(entryMetric("earned", entryFacts({ id: "x", billable: true, hourlyRate: { amount: 100 },
            timeInterval: { start: "2026-01-01T00:00:00Z", end: "2026-01-01T01:00:00Z" } }))).toEqual({ known: false, reason: "missing-currency" });
        expect(entryMetric("duration", entryFacts({ id: "x", timeInterval: { start: "2026-01-01T00:00:00Z", end: null } })))
            .toEqual({ known: false, reason: "running" });
        expect(dayOf("2026-11-01T05:30:00Z", "America/New_York")).toBe("2026-11-01");
    });

    it("makes one time zone formatter for many entries", () => {
        const make = vi.spyOn(Intl, "DateTimeFormat");
        onTestFinished(() => { make.mockRestore(); });
        for (let i = 0; i < 100; i++) expect(dayOf(`2026-11-01T0${i % 10}:30:00Z`, "Asia/Kathmandu")).toBe("2026-11-01");
        expect(make).toHaveBeenCalledTimes(1);
    });
});

const currency = fc.constantFrom("USD", "EUR", "JPY");
const work = fc.record({
    id: fc.uuid(), userId: fc.constantFrom("u1", "u2"), projectId: fc.constantFrom("p1", "p2", null),
    start: fc.integer({ min: Date.parse("2026-01-01T00:00:00Z"), max: Date.parse("2026-12-31T00:00:00Z") })
        .map((ms) => new Date(ms - (ms % 1000)).toISOString()),
    seconds: fc.integer({ min: 0, max: 86_400 }),
    billable: fc.option(fc.boolean(), { freq: 5 }),
    rate: fc.option(fc.integer({ min: 0, max: 1_000_000 }), { freq: 4 }),
    cost: fc.option(fc.integer({ min: 0, max: 1_000_000 }), { freq: 4 }),
    currency: fc.option(currency, { freq: 8 }),
});
const ledger = fc.uniqueArray(work, { selector: (w) => w.id, maxLength: 40 });

/** An independent reference for earned: integer minor-unit seconds per currency, unknowns counted. */
function reference(rows: readonly Work[]) {
    const sums = new Map<string, bigint>();
    let unknown = 0;
    for (const w of rows) {
        if (w.billable === null) unknown++;
        else if (!w.billable) continue;
        else if (w.rate === null || w.currency === null) unknown++;
        else sums.set(w.currency, (sums.get(w.currency) ?? 0n) + BigInt(w.rate) * BigInt(w.seconds));
    }
    return { unknown, money: [...sums].sort(([a], [b]) => a.localeCompare(b)).map(([c, v]) => money(Number(v) / 3600, c)) };
}

describe("entry facts", () => {
    const interval = { start: "2026-02-01T10:00:00.000Z", end: "2026-02-01T10:00:01.900Z" };
    it("counts whole elapsed seconds and never rounds a partial second up", () => {
        expect(entryFacts({ id: "e", timeInterval: interval }).seconds).toEqual({ known: true, value: 1 });
    });

    it("uses a rate's own currency, and the fallback only when the rate has none", () => {
        const facts = entryFacts({ id: "e", timeInterval: interval,
            hourlyRate: { amount: 100, currency: "EUR" }, costRate: { amount: 50 } }, { currency: "USD" });
        expect(facts.hourlyRate).toEqual({ known: true, value: { currency: "EUR", minorPerHour: 100 } });
        expect(facts.costRate).toEqual({ known: true, value: { currency: "USD", minorPerHour: 50 } });
    });
});

describe("the CSV feed", () => {
    it("guards formula-like text but keeps a negative number a number", () => {
        const row = feedRow(entryFacts({ id: "=cmd", userId: "u", timeInterval: { start: "2026-02-01T10:00:00Z", end: "2026-02-01T11:00:00Z" } }), "UTC");
        const [, line] = feedCsv([{ ...row, durationSeconds: -5 }]).split("\r\n");
        expect(line!.split(",")[0]).toBe(`"'=cmd"`);
        expect(line!.split(",")[5]).toBe("-5");
    });
});

describe("the sync engine shares the layer", () => {
    it("gives the same totals from a synced mirror as from listing entries in the twin", async () => {
        const local = createClockifyEmulator({ rateLimit: false });
        const ws = createClockifyClient({ apiKey: "offline", fetch: local.fetch, retryPolicy: false }).workspace(local.workspaceId);
        const projectId = String(local.state.projects[2]!.id);
        for (const [hour, minutes] of [[9, 30], [23, 45]] as const) {
            const start = `2026-02-01T${String(hour).padStart(2, "0")}:00:00Z`;
            await ws.timeEntries.create({ start, end: at(start, minutes * 60), projectId, description: "work" });
        }
        const db = new DatabaseSync(":memory:");
        const feed = ws.changes({ storage: createSQLiteChangeStore(db, "semantic") });
        onTestFinished(async () => { await feed.close(); db.close(); });
        await feed.reconcile();
        const mirrored = (await feed.snapshot()).records.filter((r) => r.kind === "timeEntries" && r.data.userId === local.userId).map((r) => entryFacts(r.data));
        const listed: EntryFacts[] = [];
        for await (const row of iterAll((request: object) => ws.timeEntries.listForUser({ userId: local.userId, ...request }), {})) {
            listed.push(entryFacts(row));
        }
        expect(mirrored.length).toBeGreaterThanOrEqual(2);
        for (const metric of ["duration", "billableDuration", "earned"] as const) {
            const options = { groupBy: "day" as const, timeZone: "America/Los_Angeles" };
            expect(measure(metric, mirrored, options)).toEqual(measure(metric, listed, options));
        }
    });
});

describe("properties of the semantic layer", () => {
    it("never mixes currencies: each currency total is that currency's own sum", () => {
        fc.assert(fc.property(ledger, (rows) => {
            const [group] = measure("earned", paths.api(rows));
            const expected = reference(rows);
            if (!rows.length) return;
            expect(group!.knownMoney).toEqual(expected.money);
            expect(group!.money).toEqual(expected.unknown ? [] : expected.money);
            expect(new Set(group!.knownMoney.map((m) => m.currency)).size).toBe(group!.knownMoney.length);
            expect(group!.unknown).toBe(expected.unknown);
        }), { numRuns: 300 });
    });

    it("never sums an unknown as zero: unknown members leave known totals unchanged and the group incomplete", () => {
        const unknownRow = work.map((w) => ({ ...w, billable: true, rate: null }));
        fc.assert(fc.property(ledger, fc.array(unknownRow, { minLength: 1, maxLength: 5 }), (rows, extra) => {
            const known = rows.filter((w) => w.billable !== null && (!w.billable || (w.rate !== null && w.currency !== null)));
            const extended = [...known, ...extra.map((w, i) => ({ ...w, id: `unknown-${i}` }))];
            const [base] = measure("earned", paths.api(known));
            const [mixed] = measure("earned", paths.api(extended));
            expect(mixed!.money).toEqual([]);
            expect(mixed!.knownMoney).toEqual(base?.money ?? []);
            expect(mixed!.complete).toBe(false);
            expect(mixed!.unknown).toBe(extra.length);
            const [duration] = measure("billableDuration", paths.api(extended.map((w) => ({ ...w, billable: null }))));
            expect(duration!.seconds).toBeNull();
            expect(duration!.unknown).toBe(extended.length);
        }), { numRuns: 200 });
    });

    it("computes the same metric through the API, report and feed paths", () => {
        // Report rows show amounts only with a known billable flag and both rates, so generate those.
        const priced = work.chain((w) => fc.record({
            billable: fc.boolean(), rate: fc.integer({ min: 0, max: 1_000_000 }), cost: fc.integer({ min: 0, max: 1_000_000 }),
            currency,
        }).map((known) => ({ ...w, ...known })));
        fc.assert(fc.property(fc.uniqueArray(priced, { selector: (w) => w.id, maxLength: 30 }), fc.constantFrom(...metrics),
            fc.constantFrom("none", "day", "project", "user" as const), (rows, metric, groupBy) => {
                const options = { groupBy, timeZone: "Europe/Berlin" };
                const api = measure(metric, paths.api(rows), options);
                const viaReport: EntryFacts[] = paths.report(rows);
                expect(measure(metric, viaReport, options)).toEqual(api);
                expect(measure(metric, paths.feed(rows), options)).toEqual(api);
            }), { numRuns: 200 });
    });
});
