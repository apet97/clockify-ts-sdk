import { describe, expect, it } from "vitest";

import { seedWorkspace } from "../../testkit/index.mjs";
import { reportPages } from "../internal/report-pages.js";
import { IncompletePagesError, RepeatedPageError } from "../iter.js";
import { detailedEntries, detailedFilter, type DetailedReportResponse } from "../reports.js";

const rows = (...ids: string[]) => ids.map((id) => ({ id }));
const total = (entriesCount: number) => [{ entriesCount }];

function source(...responses: DetailedReportResponse[]) {
    const calls: number[][] = [];
    return {
        calls,
        read: async (page: number, pageSize: number) => {
            calls.push([page, pageSize]);
            const data = responses[page - 1];
            if (!data) throw new Error("Unexpected extra request");
            return { page, data };
        },
    };
}

async function consume(pages: AsyncIterable<unknown>) {
    let count = 0;
    for await (const _page of pages) count++;
    return count;
}

describe("streaming detailed report pages", () => {
    it("fetches the two seeded DST entries on demand and stops at an exact page boundary", async () => {
        const mock = seedWorkspace({ scenarios: ["dst"] });
        const base = await mock.listen();
        try {
            const pages = reportPages(async (page, pageSize) => {
                const body = {
                    description: "DST", amountShown: "HIDE_AMOUNT",
                    dateRangeStart: "2026-01-01T00:00:00Z", dateRangeEnd: "2026-12-31T23:59:59Z",
                    detailedFilter: detailedFilter({ page, pageSize }),
                };
                const response = await fetch(base + "/workspaces/" + mock.workspaceId + "/reports/detailed", {
                    method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json" },
                });
                expect(response.status).toBe(200);
                return { data: await response.json() as DetailedReportResponse, request: body };
            }, { pageSize: 1, maxPages: 2 });
            expect(mock.requests).toHaveLength(0);
            const descriptions = [];
            for (const page of [1, 2]) {
                const result = await pages.next();
                if (result.done) throw new Error("Missing report page");
                expect(mock.requests).toHaveLength(page);
                expect(result.value.request.detailedFilter).toEqual({ page, pageSize: 1 });
                descriptions.push(...detailedEntries(result.value.data).map((row) => row.description));
            }
            expect(descriptions.sort()).toEqual(["DST fall back", "DST spring forward"]);
            expect((await pages.next()).done).toBe(true);
            expect(mock.requests).toHaveLength(2);
        } finally {
            await mock.close();
        }
    });

    it("counts actual rows across short pages, retaining receipt data and accepting both payload spellings", async () => {
        const src = source(
            { timeentries: rows("a"), totals: total(4) },
            { timeEntries: rows("b", "c") },
            { timeentries: rows("d"), totals: total(4) },
        );
        const ids = [];
        for await (const { data } of reportPages(src.read, { pageSize: 3 })) {
            ids.push(...detailedEntries(data).map((entry) => entry.id));
        }
        expect(ids).toEqual(["a", "b", "c", "d"]);
        expect(src.calls).toEqual([[1, 3], [2, 3], [3, 3]]);
    });

    it("never adds per-currency counts or treats the first currency as the whole report", async () => {
        const totals = [{ currency: "USD", entriesCount: 1 }, { currency: "EUR", entriesCount: 1 }];
        const src = source(
            { timeentries: rows("a"), totals }, { timeentries: rows("b"), totals },
            { timeentries: rows("c"), totals: total(1) }, { timeentries: [], totals: [] },
        );
        expect(await consume(reportPages(src.read, { pageSize: 1 }))).toBe(3);
        expect(src.calls).toEqual([[1, 1], [2, 1], [3, 1], [4, 1]]);
    });

    it("probes after full pages without a usable count and omits the empty end probe", async () => {
        const src = source(
            { timeentries: rows("a"), totals: total(-1) },
            { timeentries: rows("b"), totals: total(1.5) },
            { timeEntries: rows("c") }, { timeEntries: [] },
        );
        expect(await consume(reportPages(src.read, { pageSize: 1 }))).toBe(3);
        expect(await consume(reportPages(source({ totals: total(0), timeentries: [] }).read))).toBe(0);
    });

    it("rejects rows after a short page unless entriesCount accounts for them", async () => {
        const totals = [{ currency: "USD", entriesCount: 3 }, { currency: "EUR", entriesCount: 1 }];
        const lost = source({ timeentries: rows("a"), totals }, { timeentries: rows("b", "c"), totals });
        await expect(consume(reportPages(lost.read, { pageSize: 2 }))).rejects.toThrow("page 1 is short");
        const counted = source({ timeentries: rows("a"), totals: total(3) }, { timeentries: rows("b", "c"), totals: total(3) });
        expect(await consume(reportPages(counted.read, { pageSize: 2 }))).toBe(2);
    });

    it("honours early return and does not prefetch the next page", async () => {
        const src = source({ timeEntries: rows("one"), totals: total(2) });
        const pages = reportPages(src.read);
        await pages.next();
        await pages.return();
        expect(src.calls).toEqual([[1, 50]]);
    });

    it("raises an incomplete-scan error when maxPages prevents confirming the end", async () => {
        const src = source({ timeEntries: rows("one") });
        const pages = reportPages(src.read, { maxPages: 1 });
        expect((await pages.next()).done).toBe(false);
        await expect(pages.next()).rejects.toThrow(/maxPages/);
        expect(src.calls).toHaveLength(1);
    });

    it.each([
        { pageSize: 0 }, { pageSize: 1.5 }, { pageSize: 1001 },
        { maxPages: -1 }, { maxPages: Infinity }, { maxPages: 2 ** 31 },
    ])("rejects invalid bounds before reading %#", async (options) => {
        const src = source();
        await expect(reportPages(src.read, options).next()).rejects.toThrow(RangeError);
        expect(src.calls).toHaveLength(0);
    });

    it("accepts more than ten thousand pages without an arbitrary cap", async () => {
        const count = 10_001;
        const pages = reportPages(async (page) => ({
            data: { timeEntries: rows(String(page)), totals: total(count) },
        }), { pageSize: 1 });
        expect(await consume(pages)).toBe(count);
    });

    it("stops before another request and before yielding a result when aborted in flight", async () => {
        const controller = new AbortController();
        const options = { signal: controller.signal };
        const reason = new Error("cancelled");
        const src = source({ timeEntries: rows("one") });
        const pending = reportPages(async (page, size) => {
            const result = await src.read(page, size);
            controller.abort(reason);
            return result;
        }, options);
        await expect(pending.next()).rejects.toBe(reason);
        await expect(reportPages(src.read, options).next()).rejects.toBe(reason);
        expect(src.calls).toHaveLength(1);
    });

    it("detects identical pages before yielding duplicate rows, including alternate ID fields and ID-less rows", async () => {
        const repeated = source(
            { timeentries: [{ _id: "a" }, { get_id: "b" }] }, { timeEntries: rows("a", "b") },
        );
        const pages = reportPages(repeated.read);
        await pages.next();
        const duplicate = pages.next();
        await expect(duplicate).rejects.toBeInstanceOf(IncompletePagesError);
        await expect(duplicate).rejects.toMatchObject({
            name: "RepeatedPageError", page: 2, itemCount: 2,
            reason: { kind: "repeated-page", page: 2, firstSeenAt: 1 },
        });
        const anonymous = { timeEntries: [{ description: "No ID" }] };
        await expect(consume(reportPages(source(anonymous, anonymous).read))).rejects.toBeInstanceOf(RepeatedPageError);
    });

    it("distinguishes anonymous report rows by their content", async () => {
        const src = source(
            { timeentries: [{ description: "first" }] },
            { timeentries: [{ description: "second" }] },
            { timeentries: [] },
        );
        expect(await consume(reportPages(src.read, { pageSize: 1 }))).toBe(2);
    });

    it.each([["a", "b", "a"], ["a", "b", "c", "d", "e", "c", "d"]])(
        "detects cycles including those beginning after the first page %#", async (...ids) => {
            const src = source(...ids.map((id) => ({ timeEntries: rows(id) })));
            await expect(consume(reportPages(src.read, { pageSize: 1 }))).rejects.toThrow(/cycling/);
        },
    );

    it("refuses an overlapping offset or a changed count instead of claiming complete results", async () => {
        const first = { timeEntries: rows("a", "b"), totals: total(4) };
        for (const [last, reason] of [
            [{ timeEntries: rows("b", "c") }, /overlap/],
            [{ timeEntries: rows("c", "c") }, /duplicate/i],
            [{ timeEntries: rows("c"), totals: total(3) }, /changed/],
            [{ timeEntries: rows() }, /ended before/],
            [{ timeEntries: rows("c", "d", "e") }, /more rows/],
        ] as const) {
            await expect(consume(reportPages(source(first, last).read))).rejects.toThrow(reason);
        }
    });

    it("fails on malformed response data", async () => {
        const circular: Record<string, unknown> = {};
        circular.self = circular;
        for (const data of [{ timeentries: {} }, { totals: {} }, { timeentries: [null] }, { timeentries: [circular] }]) {
            await expect(consume(reportPages(source(data as DetailedReportResponse).read))).rejects.toThrow(TypeError);
        }
    });
});
