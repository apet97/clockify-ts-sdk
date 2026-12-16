import { describe, expect, it, vi } from "vitest";

import { createClockifyClient } from "../create-client.js";
import { IncompletePagesError, mapPage, RepeatedPageError } from "../iter.js";
import { paginatedList, PaginatedList } from "../paginated-list.js";

describe("PaginatedList", () => {
    it("yields items across multiple pages via for-await", async () => {
        const pages = [["a", "b", "c"], ["d", "e", "f"], ["g"]];
        const fetcher = vi.fn(async (req: { page?: number; "page-size"?: number }) => {
            const i = (req.page ?? 1) - 1;
            return pages[i] ?? [];
        });
        const list = paginatedList(fetcher, {}, { pageSize: 3 });
        const collected: string[] = [];
        for await (const item of list) collected.push(item);
        expect(collected).toEqual(["a", "b", "c", "d", "e", "f", "g"]);
        expect(fetcher).toHaveBeenCalledTimes(3);
    });

    it("toArray({ limit }) stops early and avoids extra fetches", async () => {
        const pages = [["a", "b", "c"], ["d", "e", "f"], ["g", "h", "i"], ["j"]];
        const fetcher = vi.fn(async (req: { page?: number; "page-size"?: number }) => {
            const i = (req.page ?? 1) - 1;
            return pages[i] ?? [];
        });
        const list = paginatedList(fetcher, {}, { pageSize: 3 });
        const first4 = await list.toArray({ limit: 4 });
        expect(first4).toEqual(["a", "b", "c", "d"]);
        expect(fetcher).toHaveBeenCalledTimes(2);
    });

    it("toArray({ limit: 0 }) returns [] and performs no fetch", async () => {
        const pages = [["a", "b", "c"], ["d", "e", "f"], ["g"]];
        const fetcher = vi.fn(async (req: { page?: number; "page-size"?: number }) => {
            const i = (req.page ?? 1) - 1;
            return pages[i] ?? [];
        });
        const list = paginatedList(fetcher, {}, { pageSize: 3 });
        expect(await list.toArray({ limit: 0 })).toEqual([]);
        expect(fetcher).toHaveBeenCalledTimes(0);
    });

    it.each([-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
        "rejects invalid toArray limit %s",
        async (limit) => {
            const list = paginatedList(async () => ["a"], {});
            await expect(list.toArray({ limit })).rejects.toThrow(/limit.*non-negative finite integer/i);
        },
    );

    it("toArray() with no limit walks until the last page", async () => {
        const pages = [["a", "b"], ["c"]];
        const fetcher = vi.fn(async (req: { page?: number; "page-size"?: number }) => {
            const i = (req.page ?? 1) - 1;
            return pages[i] ?? [];
        });
        const list = paginatedList(fetcher, {}, { pageSize: 2 });
        expect(await list.toArray()).toEqual(["a", "b", "c"]);
    });

    it("pages() yields per-page envelopes", async () => {
        const pages = [["x", "y"], ["z"]];
        const fetcher = async (req: { page?: number; "page-size"?: number }) => {
            const i = (req.page ?? 1) - 1;
            return pages[i] ?? [];
        };
        const list = paginatedList(fetcher, {}, { pageSize: 2 });
        const envelopes = [];
        for await (const env of list.pages()) envelopes.push(env);
        expect(envelopes).toEqual([
            { items: ["x", "y"], page: 1, pageSize: 2, hasNextPage: true },
            { items: ["z"], page: 2, pageSize: 2, hasNextPage: false },
        ]);
    });

    it("is a PaginatedList instance (for instanceof checks)", () => {
        const list = paginatedList(async () => [], {});
        expect(list).toBeInstanceOf(PaginatedList);
    });

    it("propagates fetcher errors", async () => {
        const fetcher = async () => {
            throw new Error("boom");
        };
        const list = paginatedList(fetcher, {});
        await expect(list.toArray()).rejects.toThrow("boom");
    });

    it("does not collect a mapped page from another offset or report truncation", async () => {
        const onPartialPage = vi.fn();
        const onTruncated = vi.fn();
        const fetcher = ({ page }: { page?: number }) =>
            mapPage(Promise.resolve({ page: page === 1 ? 1 : 3, rows: [page] }), data => data.rows);
        const list = paginatedList(fetcher, {}, { pageSize: 1, maxPages: 2, onPartialPage, onTruncated });
        const result = list.collect();
        await expect(result).rejects.toBeInstanceOf(IncompletePagesError);
        await expect(result).rejects.not.toBeInstanceOf(RepeatedPageError);
        await expect(result).rejects.toMatchObject({
            reason: { kind: "skipped-page", page: 2, requested: 2, received: 3 },
        });
        expect(onPartialPage).toHaveBeenCalledExactlyOnceWith({ page: 2, count: 1 });
        expect(onTruncated).not.toHaveBeenCalled();
    });

    it("unwraps numbered page envelopes and rejects a skipped number before yielding its rows", async () => {
        const fetcher = async ({ page }: { page?: number }) => ({
            page: page === 5 ? 5 : 7,
            items: [{ id: String(page) }],
        });
        const pages = paginatedList(fetcher, {}, { startPage: 5, pageSize: 1 }).pages();
        await expect(pages.next()).resolves.toEqual({
            done: false, value: { page: 5, pageSize: 1, items: [{ id: "5" }], hasNextPage: true },
        });
        await expect(pages.next()).rejects.toMatchObject({
            kind: "incomplete", reason: { kind: "skipped-page", page: 6, requested: 6, received: 7 },
        });
    });

    it("starts a separate page history for each walk and respects an item limit at a page boundary", async () => {
        const fetcher = vi.fn(async ({ page }: { page?: number }) => [{ id: page === 2 ? "b" : "a" }]);
        const onTruncated = vi.fn();
        const list = paginatedList(fetcher, {}, { pageSize: 1, maxPages: 3, onTruncated });
        await expect(list.collect({ limit: 2 })).resolves.toStrictEqual({
            items: [{ id: "a" }, { id: "b" }], limited: true, truncated: false,
        });
        expect(fetcher).toHaveBeenCalledTimes(2);
        await expect(list.toArray()).rejects.toMatchObject({
            reason: { kind: "repeated-page", firstSeenAt: 1, page: 3 },
        });
        expect(fetcher).toHaveBeenCalledTimes(5);
        expect(onTruncated).not.toHaveBeenCalled();
    });

    it("rejects invalid pageSize / maxPages / startPage at iteration time", async () => {
        const fetcher = async () => [];
        await expect(paginatedList(fetcher, {}, { pageSize: 0 }).toArray()).rejects.toThrow(
            /pageSize must be a positive integer/,
        );
        await expect(paginatedList(fetcher, {}, { maxPages: -1 }).toArray()).rejects.toThrow(
            /maxPages must be a positive integer/,
        );
        await expect(paginatedList(fetcher, {}, { startPage: 0 }).toArray()).rejects.toThrow(
            /startPage must be a positive integer/,
        );
    });

    describe("collect()", () => {
        it("returns { items, truncated: false } for a walk that reaches the last page", async () => {
            const pages = [["a", "b"], ["c"]];
            const fetcher = vi.fn(async (req: { page?: number; "page-size"?: number }) => {
                const i = (req.page ?? 1) - 1;
                return pages[i] ?? [];
            });
            const list = paginatedList(fetcher, {}, { pageSize: 2 });
            expect(await list.collect()).toEqual({ items: ["a", "b", "c"], truncated: false });
        });

        it("returns truncated: true when maxPages stops a walk with more pages available", async () => {
            const pages = [["a", "b"], ["c", "d"], ["e", "f"]];
            const fetcher = vi.fn(async (req: { page?: number; "page-size"?: number }) => {
                const i = (req.page ?? 1) - 1;
                return pages[i] ?? [];
            });
            const list = paginatedList(fetcher, {}, { pageSize: 2, maxPages: 2 });
            expect(await list.collect()).toEqual({ items: ["a", "b", "c", "d"], truncated: true });
        });

        it("a limit-based early stop is NOT truncation: truncated stays false and limited says the caller stopped it", async () => {
            const pages = [["a", "b", "c"], ["d", "e", "f"], ["g", "h", "i"], ["j"]];
            const fetcher = vi.fn(async (req: { page?: number; "page-size"?: number }) => {
                const i = (req.page ?? 1) - 1;
                return pages[i] ?? [];
            });
            const list = paginatedList(fetcher, {}, { pageSize: 3 });
            expect(await list.collect({ limit: 4 })).toEqual({
                items: ["a", "b", "c", "d"],
                truncated: false,
                limited: true,
            });
            expect(fetcher).toHaveBeenCalledTimes(2);
        });

        it("a limit reached on the last item of the last page leaves limited unset", async () => {
            const fetcher = vi.fn(async (req: { page?: number }) => ((req.page ?? 1) === 1 ? ["a", "b"] : []));
            const list = paginatedList(fetcher, {}, { pageSize: 3 });
            expect(await list.collect({ limit: 2 })).toEqual({ items: ["a", "b"], truncated: false });
        });

        it("a limit the walk never reaches leaves limited unset", async () => {
            const pages = [["a", "b", "c"], ["d"]];
            const fetcher = vi.fn(async (req: { page?: number }) => pages[(req.page ?? 1) - 1] ?? []);
            const list = paginatedList(fetcher, {}, { pageSize: 3 });
            expect(await list.collect({ limit: 10 })).toEqual({ items: ["a", "b", "c", "d"], truncated: false });
        });

        it("collect({ limit: 0 }) returns { items: [], truncated: false } and performs no fetch", async () => {
            const fetcher = vi.fn(async () => ["a"]);
            const list = paginatedList(fetcher, {});
            expect(await list.collect({ limit: 0 })).toEqual({ items: [], truncated: false, limited: true });
            expect(fetcher).toHaveBeenCalledTimes(0);
        });

        it("still invokes an onTruncated callback passed to paginatedList — additive, not a replacement", async () => {
            const pages = [["a", "b"], ["c", "d"]];
            const fetcher = vi.fn(async (req: { page?: number; "page-size"?: number }) => {
                const i = (req.page ?? 1) - 1;
                return pages[i] ?? [];
            });
            const onTruncated = vi.fn();
            const list = paginatedList(fetcher, {}, { pageSize: 2, maxPages: 1, onTruncated });
            const result = await list.collect();
            expect(result).toEqual({ items: ["a", "b"], truncated: true });
            expect(onTruncated).toHaveBeenCalledWith({ lastPage: 1, pageSize: 2 });
        });

        it.each([-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
            "rejects invalid collect limit %s",
            async (limit) => {
                const list = paginatedList(async () => ["a"], {});
                await expect(list.collect({ limit })).rejects.toThrow(/limit.*non-negative finite integer/i);
            },
        );
    });
});

it("refuses an identical terminal page before counting or yielding it", async () => {
    let requests = 0;
    const client = createClockifyClient({ apiKey: crypto.randomUUID(), fetch: async () =>
        Response.json([{ id: "one" }], { headers: { "Last-Page": String(++requests === 2) } }) });
    const onPage = vi.fn();
    const list = paginatedList(client.tags.list.bind(client.tags), { workspaceId: crypto.randomUUID() }, { pageSize: 1, onPage });
    const result = list.collect();
    await expect(result).rejects.toThrow(/identical non-empty page/);
    await expect(result).rejects.toMatchObject({ name: "RepeatedPageError", page: 2, itemCount: 1 });
    expect(onPage).toHaveBeenCalledTimes(1);
    expect(requests).toBe(2);
});
