import { describe, expect, it } from "vitest";

import { errorCodeForMessage } from "../error-codes.js";
import { EXPENSE_PARTIAL_PAGE_WARNING, listExpensesFiltered, type ExpenseListFetcher } from "../expense-list.js";
import { RepeatedPageError } from "../iter.js";

type Expense = { id: string; date?: string };

function page(items: Expense[], lastPage?: boolean, status = 200): ReturnType<ExpenseListFetcher<Expense>> {
    const data = { expenses: { expenses: items, count: items.length } };
    const result = Promise.resolve(data) as ReturnType<ExpenseListFetcher<Expense>>;
    if (lastPage !== undefined) {
        result.withRawResponse = async () => ({
            data,
            rawResponse: new Response(null, {
                status,
                headers: { "Last-Page": String(lastPage) },
            }),
        });
    }
    return result;
}

describe("listExpensesFiltered", () => {
    it("filters matching expenses across three pages", async () => {
        const calls: number[] = [];
        const fetcher: ExpenseListFetcher<Expense> = (request) => {
            calls.push(request.page ?? 0);
            const pages: Record<number, Expense[]> = {
                1: [
                    { id: "before", date: "2026-05-31" },
                    { id: "first", date: "2026-06-01" },
                ],
                2: [
                    { id: "middle", date: "2026-06-15T12:00:00Z" },
                    { id: "after", date: "2026-07-01" },
                ],
                3: [{ id: "last", date: "2026-06-30T23:59:59Z" }],
            };
            return page(pages[request.page ?? 0] ?? [], request.page === 3);
        };

        const result = await listExpensesFiltered(
            fetcher,
            { workspaceId: "ws-1" },
            {
                start: "2026-06-01",
                end: "2026-06-30",
                pageSize: 2,
                limit: 10,
                maxPages: 5,
            },
        );

        expect(calls).toEqual([1, 2, 3]);
        expect(result.items.map((item) => item.id)).toEqual(["first", "middle", "last"]);
        expect(result.meta).toMatchObject({ pagesFetched: 3, lastPage: 3, hasMore: false });
    });

    it("warns of a page before the last one that is shorter than asked for", async () => {
        const list = (first: Expense[]) => listExpensesFiltered(
            ({ page: n }) => n === 1 ? page(first, false) : page([{ id: "last" }], true),
            { workspaceId: "ws-1" }, { pageSize: 2 },
        );
        expect((await list([{ id: "one" }])).warnings).toEqual([EXPENSE_PARTIAL_PAGE_WARNING]);
        expect((await list([{ id: "one" }, { id: "two" }])).warnings).toEqual([]);
        const marked = await listExpensesFiltered(() => page([{ id: "one" }], true, 206), { workspaceId: "ws-1" }, { pageSize: 1 });
        expect(marked.warnings).toEqual([EXPENSE_PARTIAL_PAGE_WARNING]);
    });

    it("continues after an empty intermediate page when Last-Page is false", async () => {
        const calls: number[] = [];
        const fetcher: ExpenseListFetcher<Expense> = (request) => {
            const current = request.page ?? 0;
            calls.push(current);
            if (current === 1) return page([{ id: "one", date: "2026-06-01" }], false);
            if (current === 2) return page([], false);
            return page([{ id: "three", date: "2026-06-03" }], true);
        };

        const result = await listExpensesFiltered(
            fetcher,
            { workspaceId: "ws-1" },
            {
                pageSize: 1,
                limit: 10,
                maxPages: 3,
            },
        );

        expect(calls).toEqual([1, 2, 3]);
        expect(result.items.map((item) => item.id)).toEqual(["one", "three"]);
    });

    it("uses inclusive date-only and ISO instant bounds", async () => {
        const rows = [
            { id: "date-start", date: "2026-06-01" },
            { id: "iso-start", date: "2026-06-01T12:00:00+02:00" },
            { id: "iso-end", date: "2026-06-30T23:59:59Z" },
            { id: "date-end", date: "2026-06-30" },
            { id: "too-late", date: "2026-07-01T00:00:00Z" },
            { id: "missing" },
        ];

        const dateOnly = await listExpensesFiltered(
            () => page(rows, true),
            { workspaceId: "ws-1" },
            { start: "2026-06-01", end: "2026-06-30", limit: 20, maxPages: 2 },
        );
        const iso = await listExpensesFiltered(
            () => page(rows, true),
            { workspaceId: "ws-1" },
            {
                start: "2026-06-01T10:00:00Z",
                end: "2026-06-30T23:59:59Z",
                limit: 20,
                maxPages: 2,
            },
        );

        expect(dateOnly.items.map((item) => item.id)).toEqual([
            "date-start",
            "iso-start",
            "iso-end",
            "date-end",
        ]);
        expect(iso.items.map((item) => item.id)).toEqual(["iso-start", "iso-end", "date-end"]);
    });

    it("applies the RFC3339 offset SIGN and the leap-year day count", async () => {
        const west = [{ id: "west", date: "2026-06-01T12:00:00-05:00" }];
        const included = await listExpensesFiltered(
            () => page(west, true),
            { workspaceId: "ws-1" },
            { start: "2026-06-01T17:00:00Z", end: "2026-06-01T23:59:59Z", limit: 20, maxPages: 2 },
        );
        expect(included.items.map((item) => item.id)).toEqual(["west"]);

        const excluded = await listExpensesFiltered(
            () => page(west, true),
            { workspaceId: "ws-1" },
            { start: "2026-06-01T00:00:00Z", end: "2026-06-01T16:59:59Z", limit: 20, maxPages: 2 },
        );
        expect(excluded.items.map((item) => item.id)).toEqual([]);

        const leap = await listExpensesFiltered(
            () =>
                page(
                    [
                        { id: "leap", date: "2024-02-29T00:00:00Z" },
                        { id: "fake-leap", date: "2023-02-29T00:00:00Z" },
                    ],
                    true,
                ),
            { workspaceId: "ws-1" },
            { start: "2023-01-01", end: "2024-12-31", limit: 20, maxPages: 2 },
        );
        expect(leap.items.map((item) => item.id)).toEqual(["leap"]);
    });

    it("stops when Last-Page is true even if the page is full", async () => {
        const calls: number[] = [];
        const result = await listExpensesFiltered(
            (request) => {
                calls.push(request.page ?? 0);
                return page(
                    [
                        { id: "one", date: "2026-06-01" },
                        { id: "two", date: "2026-06-02" },
                    ],
                    true,
                );
            },
            { workspaceId: "ws-1" },
            { pageSize: 2, limit: 10, maxPages: 5 },
        );

        expect(calls).toEqual([1]);
        expect(result.meta).toMatchObject({ hasMore: false, pagesFetched: 1 });
        expect(result.meta.nextPage).toBeUndefined();
    });

    it("uses a bounded fallback and reports the next page when Last-Page is absent", async () => {
        const calls: number[] = [];
        const result = await listExpensesFiltered(
            (request) => {
                const current = request.page ?? 0;
                calls.push(current);
                return page([
                    { id: `${current}-a`, date: "2026-06-01" },
                    { id: `${current}-b`, date: "2026-06-02" },
                ]);
            },
            { workspaceId: "ws-1" },
            { pageSize: 2, limit: 20, maxPages: 3 },
        );

        expect(calls).toEqual([1, 2, 3]);
        expect(result.meta).toMatchObject({
            pagesFetched: 3,
            lastPage: 3,
            hasMore: true,
            nextPage: 4,
        });
    });

    it("resumes inside a page without gaps when limit is smaller than page size", async () => {
        const rows = ["a", "b", "c", "d"].map((id) => ({ id, date: "2026-06-01" }));
        const fetcher: ExpenseListFetcher<Expense> = () => page(rows, true);

        const first = await listExpensesFiltered(
            fetcher,
            { workspaceId: "ws-1" },
            { pageSize: 4, limit: 2 },
        );
        if (first.meta.nextPage === undefined || first.meta.nextOffset === undefined) {
            throw new Error("expected an intra-page continuation");
        }
        const second = await listExpensesFiltered(
            fetcher,
            { workspaceId: "ws-1" },
            {
                page: first.meta.nextPage,
                offset: first.meta.nextOffset,
                pageSize: 4,
                limit: 2,
            },
        );

        expect(first.items.map((item) => item.id)).toEqual(["a", "b"]);
        expect(first.meta).toMatchObject({
            hasMore: true,
            nextPage: 1,
            nextOffset: 2,
        });
        expect(second.items.map((item) => item.id)).toEqual(["c", "d"]);
        expect(second.meta).toMatchObject({ hasMore: false });
        expect([...first.items, ...second.items].map((item) => item.id)).toEqual([
            "a",
            "b",
            "c",
            "d",
        ]);
    });

    it("resumes a misaligned limit across pages without gaps or duplicates", async () => {
        const fetcher: ExpenseListFetcher<Expense> = (request) => {
            const current = request.page ?? 0;
            const ids = current === 1 ? ["a", "b", "c"] : ["d", "e", "f"];
            return page(
                ids.map((id) => ({ id, date: "2026-06-01" })),
                current === 2,
            );
        };

        const first = await listExpensesFiltered(
            fetcher,
            { workspaceId: "ws-1" },
            { pageSize: 3, limit: 4 },
        );
        if (first.meta.nextPage === undefined || first.meta.nextOffset === undefined) {
            throw new Error("expected an intra-page continuation");
        }
        const second = await listExpensesFiltered(
            fetcher,
            { workspaceId: "ws-1" },
            {
                page: first.meta.nextPage,
                offset: first.meta.nextOffset,
                pageSize: 3,
                limit: 4,
            },
        );

        expect(first.items.map((item) => item.id)).toEqual(["a", "b", "c", "d"]);
        expect(first.meta).toMatchObject({ nextPage: 2, nextOffset: 1, hasMore: true });
        expect(second.items.map((item) => item.id)).toEqual(["e", "f"]);
        expect([...first.items, ...second.items].map((item) => item.id)).toEqual([
            "a",
            "b",
            "c",
            "d",
            "e",
            "f",
        ]);
    });

    it("treats total limit separately from page size", async () => {
        const requests: Array<{ page?: number; "page-size"?: number }> = [];
        const result = await listExpensesFiltered(
            (request) => {
                requests.push(request);
                const current = request.page ?? 0;
                return page(
                    [
                        { id: `${current}-a`, date: "2026-06-01" },
                        { id: `${current}-b`, date: "2026-06-02" },
                    ],
                    false,
                );
            },
            { workspaceId: "ws-1" },
            { pageSize: 2, limit: 3, maxPages: 5 },
        );

        expect(requests).toEqual([
            expect.objectContaining({ page: 1, "page-size": 2 }),
            expect.objectContaining({ page: 2, "page-size": 2 }),
        ]);
        expect(result.items).toHaveLength(3);
        expect(result.meta).toMatchObject({
            hasMore: true,
            nextPage: 2,
            nextOffset: 1,
            pageSize: 2,
            limit: 3,
        });
    });

    it("rejects invalid or unsafe page bounds before fetching", async () => {
        let calls = 0;
        const fetcher: ExpenseListFetcher<Expense> = () => {
            calls += 1;
            return page([], true);
        };
        const base = { workspaceId: "ws-1" };

        await expect(listExpensesFiltered(fetcher, base, { page: 0 })).rejects.toThrow(RangeError);
        await expect(listExpensesFiltered(fetcher, base, { pageSize: 201 })).rejects.toThrow(
            RangeError,
        );
        await expect(listExpensesFiltered(fetcher, base, { limit: 0 })).rejects.toThrow(RangeError);
        await expect(listExpensesFiltered(fetcher, base, { maxPages: 0 })).rejects.toThrow(
            RangeError,
        );
        await expect(listExpensesFiltered(fetcher, base, { offset: -1 })).rejects.toThrow(
            RangeError,
        );
        await expect(
            listExpensesFiltered(fetcher, base, { pageSize: 2, offset: 2 }),
        ).rejects.toThrow(RangeError);
        await expect(
            listExpensesFiltered(fetcher, base, {
                page: 1_000_000,
                maxPages: 2,
            }),
        ).rejects.toThrow(RangeError);
        await expect(listExpensesFiltered(fetcher, base, { start: "not-a-date" })).rejects.toThrow(
            RangeError,
        );
        await expect(
            listExpensesFiltered(fetcher, base, { start: "2026-07-01", end: "2026-06-01" }),
        ).rejects.toThrow(RangeError);
        expect(calls).toBe(0);
    });

    it("keeps near-ceiling continuation inside the supported page range", async () => {
        const calls: number[] = [];
        const fetcher: ExpenseListFetcher<Expense> = (request) => {
            calls.push(request.page ?? 0);
            return page([{ id: "row", date: "2026-06-01" }], false);
        };

        const resumable = await listExpensesFiltered(
            fetcher,
            { workspaceId: "ws-1" },
            { page: 999_999, pageSize: 1, maxPages: 1, limit: 2 },
        );
        const atCeiling = await listExpensesFiltered(
            fetcher,
            { workspaceId: "ws-1" },
            { page: 1_000_000, pageSize: 1, maxPages: 1, limit: 2 },
        );

        expect(calls).toEqual([999_999, 1_000_000]);
        expect(resumable.meta).toMatchObject({ hasMore: true, nextPage: 1_000_000 });
        expect(atCeiling.meta).toMatchObject({ hasMore: true });
        expect(atCeiling.meta.nextPage).toBeUndefined();
    });

    it("makes a limit-hit continuation runnable when its original scan bound reaches the ceiling", async () => {
        const fetcher: ExpenseListFetcher<Expense> = (request) =>
            page(
                [{ id: request.page === 999_999 ? "first" : "second", date: "2026-06-01" }],
                request.page === 1_000_000,
            );

        const first = await listExpensesFiltered(
            fetcher,
            { workspaceId: "ws-1" },
            { page: 999_999, pageSize: 1, limit: 1, maxPages: 2 },
        );
        if (first.meta.nextPage === undefined || first.meta.nextMaxPages === undefined) {
            throw new Error("expected a runnable ceiling continuation");
        }
        const second = await listExpensesFiltered(
            fetcher,
            { workspaceId: "ws-1" },
            {
                page: first.meta.nextPage,
                pageSize: 1,
                limit: 1,
                maxPages: first.meta.nextMaxPages,
            },
        );

        expect(first.meta).toMatchObject({ nextPage: 1_000_000, nextMaxPages: 1 });
        expect([...first.items, ...second.items].map((item) => item.id)).toEqual([
            "first",
            "second",
        ]);
    });

    it("rejects a stale continuation offset that exceeds the filtered page", async () => {
        const fetcher: ExpenseListFetcher<Expense> = () =>
            page([{ id: "only", date: "2026-06-01" }], true);

        await expect(
            listExpensesFiltered(fetcher, { workspaceId: "ws-1" }, { pageSize: 3, offset: 2 }),
        ).rejects.toThrow(/offset/i);
    });

    it.each([
        "06/01/2026",
        "2026-06",
        "2026-06-01T12:00:00",
        "2026-02-30",
        "2026-02-30T12:00:00Z",
        "2026-06-01 12:00:00Z",
        "2026-06-01T24:00:00Z",
        "2026-06-01T12:00:00+24:00",
    ])("rejects non-contract date boundary %s before fetching", async (boundary) => {
        let calls = 0;
        const fetcher: ExpenseListFetcher<Expense> = () => {
            calls += 1;
            return page([], true);
        };

        await expect(
            listExpensesFiltered(fetcher, { workspaceId: "ws-1" }, { start: boundary }),
        ).rejects.toThrow(RangeError);
        expect(calls).toBe(0);
    });
});

it("compares all nine fractional digits across offsets and date-only bounds", async () => {
    const dates = ["1969-12-31", "1969-12-31T00:00:00.000001Z",
        "1969-12-31T23:59:59.999999999Z", "1970-01-01"];
    const fetchPage = () => page(dates.map((date) => ({ id: date, date })), true);
    const request = { workspaceId: crypto.randomUUID() };
    const start = "1969-12-31T01:00:00.000001000+01:00";
    const day = await listExpensesFiltered(fetchPage, request, { start, end: "1969-12-31" });
    expect(day.items.map(item => item.date)).toEqual(dates.slice(1, 3));
    const before = await listExpensesFiltered(fetchPage, request, { end: "1969-12-31T00:00:00.000000999Z" });
    expect(before.items.map(item => item.date)).toEqual(dates.slice(0, 1));
});

describe("listExpensesFiltered on a repeated page", () => {
    const request = { workspaceId: crypto.randomUUID() };
    const scan = (pages: Array<{ ids: string[]; last: boolean }>, calls: number[] = []) =>
        listExpensesFiltered<Expense>(
            (req) => {
                calls.push(req.page as number);
                const { ids, last } = pages[calls.length - 1]!;
                return page(ids.map((id) => ({ id, date: `2026-01-0${calls.length}` })), last);
            },
            request,
            { pageSize: 2 },
        );

    it.each([
        ["the last page", [{ ids: ["a"], last: false }, { ids: ["a"], last: true }], 2],
        ["a page in the middle", [{ ids: ["a"], last: false }, { ids: ["b"], last: false }, { ids: ["b"], last: false }, { ids: ["c"], last: true }], 3],
    ])("throws the iterators' error on %s instead of counting it twice", async (_label, pages, at) => {
        const calls: number[] = [];
        const error = await scan(pages, calls).then(() => undefined, (cause: unknown) => cause);

        expect(error).toBeInstanceOf(RepeatedPageError);
        expect(error).toMatchObject({ page: at, itemCount: 1 });
        expect((error as Error).message).toMatch(/^listExpensesFiltered: /);
        expect(calls).toHaveLength(at);
    });

    it.each([
        ["shares some rows with its predecessor", [["a", "b"], ["b", "c"]], ["a", "b", "b", "c"]],
        ["has the same rows in another order", [["a", "b"], ["b", "a"]], ["a", "b", "b", "a"]],
        ["is empty", [[], []], []],
    ])("keeps a page that %s", async (_label, ids, expected) => {
        const result = await scan([{ ids: ids[0]!, last: false }, { ids: ids[1]!, last: true }]);

        expect(result.items.map(({ id }) => id)).toEqual(expected);
    });

    it("names iterPages in the iterators' own message", () => {
        expect(new RepeatedPageError(2, 1).message).toMatch(/^iterPages: /);
    });

    it("does not read as a cancellation or a retryable failure to the message classifier", () => {
        expect(errorCodeForMessage(new RepeatedPageError(2, 1).message)).toBe("error");
    });
});
