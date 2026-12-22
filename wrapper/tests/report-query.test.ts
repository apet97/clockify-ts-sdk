import { readFileSync } from "node:fs";

import { describe, expect, it, onTestFinished } from "vitest";

import { type Cassette, type CassetteRow, createReplay } from "../../testkit/cassettes.mjs";
import { seedWorkspace } from "../../testkit/index.mjs";
import { createClockifyClient } from "../create-client.js";
import { reportQuery } from "../report-query.js";
import { detailedEntries } from "../reports.js";

const capture = new URL("../../spec/evidence/cassettes/elevation/reports-verify-20261213035909229.json", import.meta.url);
const period = { from: "2026-11-29", through: "2026-12-05", timeZone: "UTC" };
const id = (n: number) => String(n).padStart(24, "0");
const filters = { users: [id(10)], projects: [id(5), id(7)] };

function cases(...names: string[]) {
    const tape = JSON.parse(readFileSync(capture, "utf8")) as Cassette;
    return tape.rows.filter((row) => names.includes((row as CassetteRow & { case: string }).case));
}

function setup(rows: CassetteRow[]) {
    const replay = createReplay({ schemaVersion: 1, rows });
    onTestFinished(() => replay.assertDone());
    const ws = createClockifyClient({ apiKey: "offline", fetch: replay.fetch, retryPolicy: false }).workspace(id(1));
    const base = reportQuery(ws, period);
    const query = base.amounts("EARNED").where(filters).groupBy("PROJECT", "USER");
    return { base, query, ws, replay };
}

describe("report queries against the multi-currency trial capture", () => {
    it("streams the complete result, retaining each page's global currency breakdown", async () => {
        const { query, replay } = setup(cases("stream"));
        const stream = query.pages({ pageSize: 2 });
        expect(replay.remaining).toBe(3);
        const pageSizes = [];
        const seen = new Set<unknown>();
        for await (const page of stream) {
            const entries = detailedEntries(page.data);
            pageSizes.push(entries.length);
            entries.forEach((entry) => seen.add(entry._id));
            expect(page.totals).toEqual({ seconds: 14700, billableSeconds: 13500, entriesCount: 5 });
            expect(page.amounts.byCurrency).toEqual(expect.arrayContaining([
                { currency: "USD", amounts: { EARNED: 21000, TOTAL: 21000 } },
                { currency: "EUR", amounts: { EARNED: 16000, TOTAL: 16000 } },
            ]));
        }
        expect(pageSizes).toEqual([2, 2, 1]);
        expect(seen.size).toBe(5);
    });

    it.each(["summary", "detailed", "weekly"] as const)("checks %s against the same independent list", async (kind) => {
        const { query } = setup(cases("reconcile-" + kind));
        const comparison = await query.reconcile(kind);
        expect(comparison).toMatchObject({
            time: "matched", money: "matched", differences: [], warnings: [],
            computed: { entriesCount: 5, seconds: 14700, billableSeconds: 13500 },
        });
        expect(comparison.computed.earned).toEqual(expect.arrayContaining([
            { currency: "USD", amount: 21000 }, { currency: "EUR", amount: 16000 },
        ]));
    });

    it("uses wall bounds for a local day containing an entry on the following UTC date", async () => {
        const { ws } = setup(cases("los-angeles"));
        const result = await reportQuery(ws, { from: "2026-12-01", through: "2026-12-01", timeZone: "UTC" })
            .timeZone("America/Los_Angeles").where({ tags: [id(8)], users: [id(10)] }).reconcile();
        expect(result.computed).toMatchObject({ entriesCount: 3, seconds: 8100 });
        expect(result.time).toBe("matched");
    });

    it("merges successive calls, copies IDs and leaves the original query unchanged", async () => {
        const { query } = setup(cases("billable-client").concat(cases("stream").slice(0, 1)));
        const clients = [id(6), id(6)];
        const derived = query.where({ clients, billable: true }).rounding(true);
        clients.pop();
        clients[0] = id(20);
        const result = await derived.summary();
        expect(result.totals).toMatchObject({ entriesCount: 2, seconds: 7200 });
        expect(result.amounts.byCurrency).toEqual([{ currency: "EUR", amounts: { EARNED: 16000, TOTAL: 16000 } }]);
        const entries = query.entries({ pageSize: 2 });
        expect((await entries.next()).value).toMatchObject({ billable: false });
        await entries.return();
    });

    it("refuses invalid ranges and empty filters before I/O", async () => {
        const { ws, base } = setup([]);
        expect(() => reportQuery(ws, { ...period, from: "2026-02-29" })).toThrow(RangeError);
        expect(() => reportQuery(ws, { ...period, through: "2025-01-01" })).toThrow(RangeError);
        expect(() => base.timeZone("")).toThrow(TypeError);
        expect(() => base.timeZone("Bad/Zone")).toThrow(RangeError);
        expect(() => base.where({ clients: [] })).toThrow(RangeError);
        expect(() => base.where({ projects: ["project"] })).toThrow(RangeError);
        expect(() => base.where({ description: "text", withoutDescription: true })).toThrow(TypeError);
        expect(() => base.groupBy("PROJECT", "PROJECT")).toThrow(RangeError);
        await expect(reportQuery(ws, { ...period, through: period.from }).weekly()).rejects.toThrow(RangeError);
        await expect(base.detailed({ page: -1 })).rejects.toThrow(RangeError);
        await expect(base.detailed({ pageSize: 0 })).rejects.toThrow(RangeError);
    });

    it("makes a single implicit amount fallback and reuses it across pages", async () => {
        const stream = cases("stream");
        const first = structuredClone(stream[0]!);
        delete (first.request.body as { amountShown?: string }).amountShown;
        first.status = 403;
        first.response = {};
        for (const row of stream) {
            (row.request.body as { amountShown: string }).amountShown = "HIDE_AMOUNT";
            (row.response as { totals: unknown[] }).totals = [{ entriesCount: 5, totalTime: 14700, totalBillableTime: 0 }];
        }
        const { base } = setup([first, ...stream]);
        const hidden = [];
        for await (const page of base.where(filters).pages({ pageSize: 2 })) {
            hidden.push(page.amountsHidden);
            expect(page.totals).toEqual({ entriesCount: 5, seconds: 14700 });
        }
        expect(hidden).toEqual([true, true, true]);
    });

    it("surfaces a refusal for an explicit measure", async () => {
        const row = cases("stream")[0]!;
        row.status = 403;
        row.response = {};
        await expect(setup([row]).query.detailed({ pageSize: 2 })).rejects.toMatchObject({ statusCode: 403 });
    });

    it("can halt immediately after a row, without another remote read", async () => {
        const { query } = setup(cases("stream").slice(0, 1));
        const controller = new AbortController();
        const entries = query.entries({ pageSize: 2, signal: controller.signal });
        await entries.next();
        controller.abort();
        await expect(entries.next()).rejects.toMatchObject({ name: "AbortError" });
    });

    it("streams synthetic testkit entries over the scoped HTTP client", async () => {
        const mock = seedWorkspace({ scenarios: ["dst"] });
        onTestFinished(() => mock.close());
        const ws = createClockifyClient({ apiKey: "offline", baseUrl: await mock.listen() }).workspace(mock.workspaceId);
        const query = reportQuery(ws, { from: "2026-01-01", through: "2026-12-31", timeZone: "UTC" })
            .where({ description: "DST" }).amounts("HIDE_AMOUNT");
        const descriptions = [];
        for await (const entry of query.entries({ pageSize: 1 })) descriptions.push(entry.description);
        expect(descriptions.sort()).toEqual(["DST fall back", "DST spring forward"]);
    });

    it.each(["summary", "detailed"] as const)("reconciles a fresh two-currency testkit %s", async (kind) => {
        const mock = seedWorkspace({ scenarios: ["multiple-currencies"] });
        onTestFinished(() => mock.close());
        const ws = createClockifyClient({ apiKey: "offline", baseUrl: await mock.listen() }).workspace(mock.workspaceId);
        const query = reportQuery(ws, { from: "2026-12-14", through: "2026-12-14", timeZone: "UTC" })
            .where({ users: [mock.userId], billable: true });
        const comparison = await query.reconcile(kind);
        expect(comparison).toMatchObject({
            time: "matched", money: "matched", computed: { entriesCount: 2, seconds: 7200, billableSeconds: 7200 },
        });
        expect(comparison.computed.earned).toEqual(expect.arrayContaining([
            { currency: "USD", amount: 10000 }, { currency: "EUR", amount: 7500 },
        ]));
    });
});
