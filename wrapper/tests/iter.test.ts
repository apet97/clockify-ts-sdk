import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

import { describe, expect, it, vi } from "vitest";

import { createClockifyClient } from "../create-client.js";
import { ClockifyResponseDecodeError } from "../errors.js";
import { pageFingerprint, pageIdentity } from "../internal/page-fingerprint.js";
import {
    IncompletePagesError,
    iterAll,
    iterPages,
    KNOWN_PAGINATED_METHODS,
    mapPage,
    MAX_WALK_PAGES,
    readCompleteRecord,
    readPage,
    RepeatedPageError,
    type PaginatedRequest,
} from "../iter.js";
import { paginatedList } from "../paginated-list.js";
import { ClockifyApiError } from "../src/errors/index.js";

async function collect<T>(iter: AsyncIterable<T>): Promise<T[]> {
    const out: T[] = [];
    for await (const item of iter) out.push(item);
    return out;
}

describe("iterAll", () => {
    it("yields items from a single page and stops on a partial page", async () => {
        const seen: Array<{ page: number; pageSize: number }> = [];
        const fetcher = async (req: PaginatedRequest) => {
            seen.push({ page: req.page!, pageSize: req["page-size"]! });
            if (req.page === 1) return [1, 2, 3];
            return [];
        };
        const items = await collect(iterAll(fetcher, {}));
        expect(items).toEqual([1, 2, 3]);
        expect(seen).toEqual([{ page: 1, pageSize: 50 }]);
    });

    it("walks multiple pages and stops on the first non-full page", async () => {
        const dataset: Record<number, readonly number[]> = { 1: [1, 2], 2: [3, 4], 3: [5] };
        const seen: number[] = [];
        const fetcher = async (req: PaginatedRequest) => {
            seen.push(req.page!);
            return dataset[req.page!] ?? [];
        };
        const items = await collect(iterAll(fetcher, {}, { pageSize: 2 }));
        expect(items).toEqual([1, 2, 3, 4, 5]);
        expect(seen).toEqual([1, 2, 3]);
    });

    it("walks until an empty page when every page is exactly pageSize", async () => {
        const dataset: Record<number, readonly number[]> = { 1: [1, 2], 2: [3, 4], 3: [] };
        const fetcher = async (req: PaginatedRequest) => dataset[req.page!] ?? [];
        const items = await collect(iterAll(fetcher, {}, { pageSize: 2 }));
        expect(items).toEqual([1, 2, 3, 4]);
    });

    it("respects maxPages and stops even when pages are still full", async () => {
        const fetcher = async (req: PaginatedRequest) => [req.page! * 10, req.page! * 10 + 1];
        const items = await collect(iterAll(fetcher, {}, { pageSize: 2, maxPages: 2 }));
        expect(items).toEqual([10, 11, 20, 21]);
    });

    it("honors startPage for resume flows", async () => {
        const fetcher = async (req: PaginatedRequest) => (req.page! < 5 ? [req.page!] : []);
        const items = await collect(iterAll(fetcher, {}, { pageSize: 1, startPage: 3 }));
        expect(items).toEqual([3, 4]);
    });

    it("propagates fetcher rejections", async () => {
        const fetcher = async (_req: PaginatedRequest) => {
            throw new Error("upstream-500");
        };
        await expect(collect(iterAll(fetcher, {}))).rejects.toThrow("upstream-500");
    });

    it("throws a typed decode error naming the request when a list answer is not a list", async () => {
        const client = createClockifyClient({
            apiKey: "test", maxRetries: 0,
            fetch: async () => Response.json({ error: "proxy", items: "none" }),
        });
        const listTags = (request: { workspaceId: string; page?: number; "page-size"?: number }) => client.tags.list(request);
        const error: unknown = await collect(iterAll(listTags, { workspaceId: "ws1" })).catch((caught: unknown) => caught);
        expect(error).toBeInstanceOf(ClockifyResponseDecodeError);
        expect(error).toBeInstanceOf(ClockifyApiError);
        expect(error).toMatchObject({ statusCode: 200, body: { error: "proxy", items: "none" } });
        expect((error as Error).message).toBe("iterPages: page 1 of listTags answered a string, not a list.\nStatus code: 200");

        const answered = (_request: PaginatedRequest) => {
            const data = { message: "Bad gateway" } as never;
            const rawResponse = { headers: new Headers(), status: 200, url: "https://api.clockify.me/api/v1/workspaces/ws1/tags?page=1" };
            return { then: (resolve: (value: never) => unknown) => resolve(data), withRawResponse: async () => ({ data, rawResponse }) } as never;
        };
        await expect(collect(iterAll(answered, {}))).rejects.toThrow(
            "iterPages: page 1 of GET /api/v1/workspaces/ws1/tags answered an object with keys message, not a list.",
        );

        await expect(collect(iterAll(async () => null as never, {}))).rejects.toThrow(/answered null, not a list\./);
    });

    it("forwards baseRequest fields on every page", async () => {
        const observed: Array<{ workspaceId: string; page: number }> = [];
        type Req = PaginatedRequest & { workspaceId: string };
        const fetcher = async (req: Req) => {
            observed.push({ workspaceId: req.workspaceId, page: req.page! });
            return req.page === 1 ? [10, 20] : [];
        };
        await collect(iterAll(fetcher, { workspaceId: "ws-1" }, { pageSize: 2 }));
        expect(observed).toEqual([
            { workspaceId: "ws-1", page: 1 },
            { workspaceId: "ws-1", page: 2 },
        ]);
    });

    it("rejects invalid pageSize / maxPages / startPage", async () => {
        const fetcher = async () => [] as number[];
        await expect(collect(iterAll(fetcher, {}, { pageSize: 0 }))).rejects.toThrow(
            /pageSize must be a positive integer/,
        );
        await expect(collect(iterAll(fetcher, {}, { maxPages: 0 }))).rejects.toThrow(
            /maxPages must be a positive integer/,
        );
        await expect(collect(iterAll(fetcher, {}, { startPage: 0 }))).rejects.toThrow(
            /startPage must be a positive integer/,
        );
    });

    it("rejects NaN and non-integer pageSize / maxPages / startPage", async () => {
        const fetcher = async () => [] as number[];
        await expect(collect(iterAll(fetcher, {}, { pageSize: NaN }))).rejects.toThrow(RangeError);
        await expect(collect(iterAll(fetcher, {}, { maxPages: NaN }))).rejects.toThrow(RangeError);
        await expect(collect(iterAll(fetcher, {}, { startPage: NaN }))).rejects.toThrow(RangeError);
        await expect(collect(iterAll(fetcher, {}, { pageSize: 2.5 }))).rejects.toThrow(
            /pageSize must be a positive integer/,
        );
        await expect(collect(iterAll(fetcher, {}, { maxPages: 2.5 }))).rejects.toThrow(
            /maxPages must be a positive integer/,
        );
        await expect(collect(iterAll(fetcher, {}, { startPage: 1.5 }))).rejects.toThrow(
            /startPage must be a positive integer/,
        );
    });

    it("rejects unsafe pagination integers before making a request", async () => {
        const fetcher = vi.fn(async () => [] as number[]);
        await expect(
            collect(iterAll(fetcher, {}, { maxPages: Number.MAX_SAFE_INTEGER + 1 })),
        ).rejects.toThrow(`maxPages must be a positive integer <= ${Number.MAX_SAFE_INTEGER}`);
        await expect(
            collect(iterAll(fetcher, {}, { startPage: Number.MAX_SAFE_INTEGER + 1 })),
        ).rejects.toThrow(`startPage must be a positive integer <= ${Number.MAX_SAFE_INTEGER}`);
        await expect(
            collect(iterAll(fetcher, {}, { startPage: Number.MAX_SAFE_INTEGER, maxPages: 2 })),
        ).rejects.toThrow(`final page must be a positive integer <= ${Number.MAX_SAFE_INTEGER}`);
        expect(fetcher).not.toHaveBeenCalled();
    });

    it("accepts the largest safe maxPages and keeps the walk within its request budget", async () => {
        const fetcher = vi.fn(async ({ page = 1 }: PaginatedRequest) => (page === 1 ? [1] : []));
        await expect(collect(iterAll(fetcher, {}, { pageSize: 1, maxPages: Number.MAX_SAFE_INTEGER }))).resolves.toEqual([1]);
        expect(fetcher).toHaveBeenCalledTimes(2);
    });

    it("rejects a pageSize above the documented API maximum of 200 (SDK-3)", async () => {
        const fetcher = async () => [] as number[];
        await expect(collect(iterAll(fetcher, {}, { pageSize: 201 }))).rejects.toThrow(
            /pageSize.*200/,
        );
        await expect(collect(iterAll(fetcher, {}, { pageSize: 200 }))).resolves.toEqual([]);
    });

    it(
        "throws instead of hanging when the server repeats the same non-empty page (SDK-2)",
        { timeout: 5000 },
        async () => {
            const stuckPage = [
                { id: "a", name: "first" },
                { id: "b", name: "second" },
            ];
            const fetcher = async (_req: PaginatedRequest) => stuckPage;
            await expect(collect(iterAll(fetcher, {}, { pageSize: 2 }))).rejects.toThrow(
                /identical|same page|repeat/i,
            );
        },
    );

    it("does not misfire the repeated-page guard on distinct full pages", async () => {
        const dataset: Record<number, readonly { id: string }[]> = {
            1: [{ id: "a" }, { id: "b" }],
            2: [{ id: "c" }, { id: "d" }],
            3: [{ id: "e" }],
        };
        const fetcher = async (req: PaginatedRequest) => dataset[req.page!] ?? [];
        const items = await collect(iterAll(fetcher, {}, { pageSize: 2 }));
        expect(items.map((item) => item.id)).toEqual(["a", "b", "c", "d", "e"]);
    });

    it("treats stable ids as the page identity when other fields change", async () => {
        const pages: Record<number, readonly { id: string; revision: number }[]> = {
            1: [
                { id: "a", revision: 1 },
                { id: "b", revision: 1 },
            ],
            2: [
                { id: "a", revision: 2 },
                { id: "b", revision: 2 },
            ],
        };
        const fetcher = async (req: PaginatedRequest) => pages[req.page!] ?? [];

        await expect(collect(iterAll(fetcher, {}, { pageSize: 2, maxPages: 2 }))).rejects.toThrow(
            "page 1 and 2, 2 items",
        );
    });

    it("keeps equal positions when an item has an empty id", async () => {
        const pages: Record<number, readonly { id: string; revision: number }[]> = {
            1: [{ id: "", revision: 1 }],
            2: [{ id: "", revision: 2 }],
        };
        const fetcher = async (req: PaginatedRequest) => pages[req.page!] ?? [];

        const items = await collect(iterAll(fetcher, {}, { pageSize: 1, maxPages: 2 }));

        expect(items.map((item) => item.revision)).toEqual([1, 2]);
    });

    it("keeps adjacent ids distinct in the repeated-page fingerprint", async () => {
        const pages: Record<number, readonly { id: string }[]> = {
            1: [{ id: "ab" }, { id: "c" }],
            2: [{ id: "a" }, { id: "bc" }],
        };
        const fetcher = async (req: PaginatedRequest) => pages[req.page!] ?? [];

        const items = await collect(iterAll(fetcher, {}, { pageSize: 2, maxPages: 2 }));

        expect(items.map((item) => item.id)).toEqual(["ab", "c", "a", "bc"]);
    });

    it("keeps ids with embedded separators distinct", async () => {
        const pages: Record<number, readonly { id: string }[]> = {
            1: [{ id: "a\u0000b,c" }, { id: "d" }],
            2: [{ id: "a" }, { id: "b,c\u0000d" }],
            3: [{ id: "a,b" }, { id: "c" }],
            4: [{ id: "a" }, { id: "b,c" }],
        };
        const fetcher = async (req: PaginatedRequest) => pages[req.page!] ?? [];

        const items = await collect(iterAll(fetcher, {}, { pageSize: 2, maxPages: 4 }));

        expect(items.map((item) => item.id)).toEqual([
            "a\u0000b,c",
            "d",
            "a",
            "b,c\u0000d",
            "a,b",
            "c",
            "a",
            "b,c",
        ]);
    });

    it("does not block pagination when id-less items cannot be serialized", async () => {
        const cyclic: { self?: unknown } = {};
        cyclic.self = cyclic;
        const fetcher = async () => [cyclic];

        const pages = await collect(iterPages(fetcher, {}, { pageSize: 1, maxPages: 2 }));

        expect(pages).toHaveLength(2);
        expect(pages[0]!.items[0]).toBe(cyclic);
        expect(pages[1]!.items[0]).toBe(cyclic);
    });

    it("accepts null items without dereferencing an id", async () => {
        const fetcher = async () => [null] as const;

        const pages = await collect(iterPages(fetcher, {}, { pageSize: 1, maxPages: 1 }));

        expect(pages).toEqual([{ items: [null], page: 1, pageSize: 1, hasNextPage: true }]);
    });

    it("does not fingerprint items after pagination has ended", async () => {
        const terminalItem = Object.defineProperty({}, "id", {
            get: () => {
                throw new Error("terminal id must not be read");
            },
        });
        const fetcher = async () => [terminalItem];

        const pages = await collect(iterPages(fetcher, {}, { pageSize: 2 }));

        expect(pages).toHaveLength(1);
        expect(pages[0]!.items[0]).toBe(terminalItem);
        expect(pages[0]!.hasNextPage).toBe(false);
    });

    it("accepts the final safe-integer page boundary", async () => {
        const fetcher = vi.fn(async () => [] as number[]);

        const pages = await collect(
            iterPages(
                fetcher,
                {},
                {
                    startPage: Number.MAX_SAFE_INTEGER - 1,
                    maxPages: 2,
                },
            ),
        );

        expect(pages).toEqual([
            {
                items: [],
                page: Number.MAX_SAFE_INTEGER - 1,
                pageSize: 50,
                hasNextPage: false,
            },
        ]);
        expect(fetcher).toHaveBeenCalledOnce();
    });

    it("rejects an unsafe next page during an unbounded walk", async () => {
        const fetcher = vi.fn(async () => ["full"]);

        await expect(
            collect(
                iterPages(
                    fetcher,
                    {},
                    {
                        pageSize: 1,
                        startPage: Number.MAX_SAFE_INTEGER,
                        maxPages: Number.POSITIVE_INFINITY,
                    },
                ),
            ),
        ).rejects.toThrow(`next page must be a positive integer <= ${Number.MAX_SAFE_INTEGER}`);
        expect(fetcher).toHaveBeenCalledOnce();
    });

    it("an EXPLICIT maxPages: Infinity still walks (the unbounded sentinel is not rejected)", async () => {
        const dataset: Record<number, readonly number[]> = { 1: [1, 2], 2: [3] };
        const fetcher = async (req: PaginatedRequest) => dataset[req.page!] ?? [];
        const items = await collect(
            iterAll(fetcher, {}, { pageSize: 2, maxPages: Number.POSITIVE_INFINITY }),
        );
        expect(items).toEqual([1, 2, 3]);
    });
});

describe("iterPages", () => {
    it("yields page envelopes with hasNextPage true on full pages, false on partial", async () => {
        const dataset: Record<number, readonly number[]> = { 1: [1, 2], 2: [3] };
        const fetcher = async (req: PaginatedRequest) => dataset[req.page!] ?? [];
        const pages = await collect(iterPages(fetcher, {}, { pageSize: 2 }));
        expect(pages).toEqual([
            { items: [1, 2], page: 1, pageSize: 2, hasNextPage: true },
            { items: [3], page: 2, pageSize: 2, hasNextPage: false },
        ]);
    });

    it("emits a single empty envelope when the first page is empty", async () => {
        const fetcher = async (_req: PaginatedRequest) => [] as number[];
        const pages = await collect(iterPages(fetcher, {}, { pageSize: 5 }));
        expect(pages).toEqual([{ items: [], page: 1, pageSize: 5, hasNextPage: false }]);
    });
});

describe("iterPages — Last-Page header consumption", () => {
    function fakeHttpResponsePromise<T>(data: T, lastPageHeader: string | null) {
        const headersGet = (name: string): string | null =>
            name.toLowerCase() === "last-page" ? lastPageHeader : null;
        const promise = Promise.resolve(data);
        return Object.assign(promise, {
            withRawResponse: () =>
                Promise.resolve({
                    data,
                    rawResponse: { headers: { get: headersGet } },
                }),
        });
    }

    it("stops on Last-Page: true even when the page is exactly full", async () => {
        const seen: number[] = [];
        const fetcher = (req: PaginatedRequest) => {
            seen.push(req.page!);
            return fakeHttpResponsePromise([1, 2], "true");
        };
        const pages = await collect(iterPages(fetcher, {}, { pageSize: 2 }));
        expect(pages).toEqual([{ items: [1, 2], page: 1, pageSize: 2, hasNextPage: false }]);
        expect(seen).toEqual([1]);
    });

    it("continues past a full page when Last-Page: false, stops on next true", async () => {
        const data: Record<number, [readonly number[], string]> = {
            1: [[1, 2], "false"],
            2: [[3, 4], "true"],
        };
        const seen: number[] = [];
        const fetcher = (req: PaginatedRequest) => {
            seen.push(req.page!);
            const [items, header] = data[req.page!]!;
            return fakeHttpResponsePromise(items, header);
        };
        const pages = await collect(iterPages(fetcher, {}, { pageSize: 2 }));
        expect(pages).toEqual([
            { items: [1, 2], page: 1, pageSize: 2, hasNextPage: true },
            { items: [3, 4], page: 2, pageSize: 2, hasNextPage: false },
        ]);
        expect(seen).toEqual([1, 2]);
    });

    it("parses Last-Page case-insensitively (TRUE, True both stop)", async () => {
        const fetcher = (_req: PaginatedRequest) => fakeHttpResponsePromise([1, 2, 3], "TRUE");
        const pages = await collect(iterPages(fetcher, {}, { pageSize: 3 }));
        expect(pages).toHaveLength(1);
        expect(pages[0]!.hasNextPage).toBe(false);
    });

    it("falls back to length heuristic when Last-Page is absent (legacy server)", async () => {
        const dataset: Record<number, readonly number[]> = { 1: [1, 2], 2: [3] };
        const fetcher = (req: PaginatedRequest) =>
            fakeHttpResponsePromise(dataset[req.page!] ?? [], null);
        const pages = await collect(iterPages(fetcher, {}, { pageSize: 2 }));
        expect(pages).toEqual([
            { items: [1, 2], page: 1, pageSize: 2, hasNextPage: true },
            { items: [3], page: 2, pageSize: 2, hasNextPage: false },
        ]);
    });

    it("falls back to the length heuristic on a garbage (non-true/false) Last-Page value", async () => {
        const fullPage = (_req: PaginatedRequest) => fakeHttpResponsePromise([1, 2], "maybe");
        const fullPages = await collect(iterPages(fullPage, {}, { pageSize: 2, maxPages: 1 }));
        expect(fullPages).toEqual([{ items: [1, 2], page: 1, pageSize: 2, hasNextPage: true }]);

        const shortPage = (_req: PaginatedRequest) => fakeHttpResponsePromise([1], "maybe");
        const shortPages = await collect(iterPages(shortPage, {}, { pageSize: 2 }));
        expect(shortPages).toEqual([{ items: [1], page: 1, pageSize: 2, hasNextPage: false }]);
    });

    it("continues on a short page when Last-Page: false (server is authoritative)", async () => {
        const data: Record<number, [readonly number[], string]> = {
            1: [[1], "false"],
            2: [[2], "true"],
        };
        const seen: number[] = [];
        const fetcher = (req: PaginatedRequest) => {
            seen.push(req.page!);
            const [items, header] = data[req.page!]!;
            return fakeHttpResponsePromise(items, header);
        };
        const pages = await collect(iterPages(fetcher, {}, { pageSize: 2 }));
        expect(pages).toEqual([
            { items: [1], page: 1, pageSize: 2, hasNextPage: true },
            { items: [2], page: 2, pageSize: 2, hasNextPage: false },
        ]);
        expect(seen).toEqual([1, 2]);
        // The short page is reported, also through iterAll, because rows may be missing.
        const onPartialPage = vi.fn();
        expect(await collect(iterAll(fetcher, {}, { pageSize: 2, onPartialPage }))).toEqual([1, 2]);
        expect(onPartialPage).toHaveBeenCalledExactlyOnceWith({ page: 1, count: 1 });
        const list = paginatedList(fetcher, {}, { pageSize: 2 });
        expect(await list.collect()).toEqual({ items: [1, 2], truncated: false, partial: true });
        expect(await list.collect({ limit: 1 })).toEqual({ items: [1], truncated: false, partial: true, limited: true });
        const reported = vi.fn();
        await paginatedList(fetcher, {}, { pageSize: 2, onPartialPage: reported }).collect();
        expect(reported).toHaveBeenCalledExactlyOnceWith({ page: 1, count: 1 });
    });

    it("reports neither a full page nor a short last page", async () => {
        const onPartialPage = vi.fn();
        const fetcher = ({ page }: PaginatedRequest) =>
            page === 1 ? fakeHttpResponsePromise([1, 2], "false") : fakeHttpResponsePromise([3], "true");
        const list = paginatedList(fetcher, {}, { pageSize: 2, onPartialPage });
        expect(await list.collect()).toEqual({ items: [1, 2, 3], truncated: false });
        expect(onPartialPage).not.toHaveBeenCalled();
    });

    it("maxPages still bounds the walk when Last-Page: false never flips to true", async () => {
        const seen: number[] = [];
        const fetcher = (req: PaginatedRequest) => {
            seen.push(req.page!);
            return fakeHttpResponsePromise([req.page! * 2 - 1, req.page! * 2], "false");
        };
        const pages = await collect(iterPages(fetcher, {}, { pageSize: 2, maxPages: 3 }));
        expect(pages).toHaveLength(3);
        expect(pages.map((p) => p.page)).toEqual([1, 2, 3]);
        expect(pages[2]!.hasNextPage).toBe(true);
        expect(seen).toEqual([1, 2, 3]);
    });

    it("fails on an empty page that Last-Page: false marks as not the last", async () => {
        const seen: number[] = [];
        const partial: unknown[] = [];
        const fetcher = (req: PaginatedRequest) => {
            seen.push(req.page!);
            return fakeHttpResponsePromise([] as number[], "false");
        };
        const walk = collect(iterPages(fetcher, {}, { pageSize: 2, onPartialPage: (info) => partial.push(info) }));
        await expect(walk).rejects.toHaveProperty("reason", { kind: "skipped-page", page: 1 });
        expect(partial).toEqual([{ page: 1, count: 0 }]);
        expect(seen).toEqual([1]);
    });

    it("ignores Last-Page when fetcher returns a plain Promise (no .withRawResponse)", async () => {
        const dataset: Record<number, readonly number[]> = { 1: [1, 2], 2: [3] };
        const fetcher = async (req: PaginatedRequest) => dataset[req.page!] ?? [];
        const pages = await collect(iterPages(fetcher, {}, { pageSize: 2 }));
        expect(pages).toEqual([
            { items: [1, 2], page: 1, pageSize: 2, hasNextPage: true },
            { items: [3], page: 2, pageSize: 2, hasNextPage: false },
        ]);
    });
});

describe("IterOptions.onPage", () => {
    it("keeps the page count independent of changes made by a partial-page callback", async () => {
        const onPage = vi.fn();
        const pages = await collect(iterPages(async () => [1, 2], {}, {
            pageSize: 1, onPage, onPartialPage(info) { info.count = 0; },
        }));
        expect(pages).toHaveLength(1);
        expect(onPage).toHaveBeenCalledExactlyOnceWith({ page: 1, count: 2 });
    });

    it("fires once per page with the page number and item count", async () => {
        const dataset: Record<number, readonly number[]> = { 1: [1, 2], 2: [3, 4], 3: [5] };
        const calls: Array<{ page: number; count: number }> = [];
        const fetcher = async (req: PaginatedRequest) => dataset[req.page!] ?? [];

        await collect(iterAll(fetcher, {}, { pageSize: 2, onPage: (info) => calls.push(info) }));

        expect(calls).toEqual([
            { page: 1, count: 2 },
            { page: 2, count: 2 },
            { page: 3, count: 1 },
        ]);
    });
});

describe("IterOptions.onTruncated", () => {
    const fullPages = async (req: PaginatedRequest) => [req.page! * 10, req.page! * 10 + 1];

    it("fires with the last page walked when maxPages cuts a full walk short", async () => {
        const calls: Array<{ lastPage: number; pageSize: number }> = [];

        await collect(
            iterAll(fullPages, {}, { pageSize: 2, maxPages: 2, onTruncated: (i) => calls.push(i) }),
        );

        expect(calls).toEqual([{ lastPage: 2, pageSize: 2 }]);
    });

    it("reports the absolute last page, not the page count, when resuming", async () => {
        const calls: Array<{ lastPage: number; pageSize: number }> = [];

        await collect(
            iterPages(
                fullPages,
                {},
                { pageSize: 2, startPage: 4, maxPages: 2, onTruncated: (i) => calls.push(i) },
            ),
        );

        expect(calls).toEqual([{ lastPage: 5, pageSize: 2 }]);
    });

    it("stays silent when the walk reaches the true end inside maxPages", async () => {
        const dataset: Record<number, readonly number[]> = { 1: [1, 2], 2: [3] };
        const calls: unknown[] = [];
        const fetcher = async (req: PaginatedRequest) => dataset[req.page!] ?? [];

        await collect(
            iterAll(fetcher, {}, { pageSize: 2, maxPages: 9, onTruncated: (i) => calls.push(i) }),
        );

        expect(calls).toEqual([]);
    });

    it("stays silent when the last allowed page is also the server's last page", async () => {
        const dataset: Record<number, readonly number[]> = { 1: [1, 2], 2: [3] };
        const calls: unknown[] = [];
        const fetcher = async (req: PaginatedRequest) => dataset[req.page!] ?? [];

        await collect(
            iterAll(fetcher, {}, { pageSize: 2, maxPages: 2, onTruncated: (i) => calls.push(i) }),
        );

        expect(calls).toEqual([]);
    });

    it("stays silent on an unbounded walk", async () => {
        const dataset: Record<number, readonly number[]> = { 1: [1, 2], 2: [] };
        const calls: unknown[] = [];
        const fetcher = async (req: PaginatedRequest) => dataset[req.page!] ?? [];

        await collect(iterAll(fetcher, {}, { pageSize: 2, onTruncated: (i) => calls.push(i) }));

        expect(calls).toEqual([]);
    });

    it("over-reports on a header-less endpoint whose last page fills exactly", async () => {
        const dataset: Record<number, readonly number[]> = { 1: [1, 2], 2: [3, 4] };
        const calls: unknown[] = [];
        const fetcher = async (req: PaginatedRequest) => dataset[req.page!] ?? [];

        await collect(
            iterAll(fetcher, {}, { pageSize: 2, maxPages: 2, onTruncated: (i) => calls.push(i) }),
        );

        expect(calls).toEqual([{ lastPage: 2, pageSize: 2 }]);
    });

    it("does not fire when the consumer breaks out of the walk early", async () => {
        const calls: unknown[] = [];

        for await (const _item of iterAll(
            fullPages,
            {},
            { pageSize: 2, maxPages: 5, onTruncated: (i) => calls.push(i) },
        )) {
            break;
        }

        expect(calls).toEqual([]);
    });

    it("does not fire when Last-Page: true ends the walk exactly at the bound", async () => {
        const calls: unknown[] = [];
        const fetcher = (_req: PaginatedRequest) => {
            const data = [1, 2];
            const promise = Promise.resolve(data);
            return Object.assign(promise, {
                withRawResponse: () =>
                    Promise.resolve({
                        data,
                        rawResponse: { headers: new Headers({ "Last-Page": "true" }) },
                    }),
            });
        };

        await collect(
            iterPages(fetcher, {}, { pageSize: 2, maxPages: 1, onTruncated: (i) => calls.push(i) }),
        );

        expect(calls).toEqual([]);
    });
});

describe("KNOWN_PAGINATED_METHODS", () => {
    const client = createClockifyClient({ apiKey: "drift-check" });

    for (const { resource, method } of KNOWN_PAGINATED_METHODS) {
        it(`${resource}.${method} exists on the client`, () => {
            const resourceClient = (client as unknown as Record<string, Record<string, unknown>>)[
                resource
            ];
            expect(resourceClient).toBeDefined();
            expect(typeof resourceClient?.[method]).toBe("function");
        });
    }

    it("has exactly 14 entries", () => {
        expect(KNOWN_PAGINATED_METHODS.length).toBe(14);
    });

    it("excludes envelope-returning and unpaginated methods", () => {
        const names = new Set(KNOWN_PAGINATED_METHODS.map((m) => `${m.resource}.${m.method}`));
        expect(names.has("balances.getForUser")).toBe(false);
        expect(names.has("balances.listForPolicy")).toBe(false);
        expect(names.has("customFields.listForProject")).toBe(false);
        expect(names.has("customFields.listForWorkspace")).toBe(false);
        expect(names.has("holidays.list")).toBe(false);
    });
});

describe("iterAll over a body-paginated operation (auditLogReport.search)", () => {
    const entries = Array.from({ length: 45 }, (_, index) => ({ id: `log-${index + 1}` }));
    const window = { actions: [], authors: {}, start: "2026-01-01T00:00:00Z", end: "2026-02-01T00:00:00Z" };

    function auditLogServer() {
        const bodies: Record<string, unknown>[] = [];
        const fetchImpl = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
            const request = input instanceof Request && init === undefined ? input : new Request(input, init);
            const body = JSON.parse(await request.text()) as Record<string, unknown>;
            bodies.push(body);
            const page = typeof body.page === "number" ? body.page : 1;
            const size = typeof body["page-size"] === "number" ? body["page-size"] : 20;
            return new Response(JSON.stringify(entries.slice((page - 1) * size, page * size)), {
                status: 200,
                headers: { "content-type": "application/json" },
            });
        }) as typeof fetch;
        return { bodies, client: createClockifyClient({ apiKey: "test", fetch: fetchImpl }) };
    }

    async function collect(request: Record<string, unknown>, pageSize: number) {
        const { bodies, client } = auditLogServer();
        const search = client.auditLogReport.search.bind(client.auditLogReport);
        const ids: string[] = [];
        for await (const entry of iterAll(search, request as never, { pageSize })) {
            ids.push((entry as { id: string }).id);
        }
        return { ids, bodies };
    }

    it("walks every page when the request uses the body-envelope arm", async () => {
        const { ids, bodies } = await collect({ workspaceId: "ws1", body: window }, 20);
        expect(ids).toEqual(entries.map((entry) => entry.id));
        expect(bodies).toEqual([
            { ...window, page: 1, "page-size": 20 },
            { ...window, page: 2, "page-size": 20 },
            { ...window, page: 3, "page-size": 20 },
        ]);
    });

    it("walks every page with the flattened arm too", async () => {
        const { ids } = await collect({ workspaceId: "ws1", ...window }, 20);
        expect(ids).toHaveLength(45);
    });

    it("leaves an ordinary envelope call's body untouched", async () => {
        const { bodies, client } = auditLogServer();
        await client.auditLogReport.search({ workspaceId: "ws1", body: { ...window, page: 2, "page-size": 5 } });
        expect(bodies).toEqual([{ ...window, page: 2, "page-size": 5 }]);
    });
});

it("recognises page errors from another copy or version of the package by their registry keys, and nothing else", async () => {
    expect({ [Symbol.for("@apet97/clockify115-sdk.errors.IncompletePagesError")]: true }).toBeInstanceOf(IncompletePagesError);
    expect({ [Symbol.for("@apet97/clockify115-sdk.errors.RepeatedPageError")]: true }).toBeInstanceOf(RepeatedPageError);
    vi.resetModules();
    const other = await import("../iter.js");
    expect(other.IncompletePagesError).not.toBe(IncompletePagesError);
    const repeated = new other.RepeatedPageError(2, 1);
    const incomplete = new other.IncompletePagesError({ kind: "page-limit", limit: 1 });
    expect([repeated instanceof RepeatedPageError, repeated instanceof IncompletePagesError]).toEqual([true, true]);
    expect([incomplete instanceof RepeatedPageError, incomplete instanceof IncompletePagesError]).toEqual([false, true]);
    for (const value of [new Error("unbranded"), {}, null, undefined] as unknown[]) {
        expect([value instanceof IncompletePagesError, value instanceof RepeatedPageError]).toEqual([false, false]);
    }
});

it("preserves the legacy repeated-page constructor and the identity of subclasses", () => {
    class CustomRepeat extends RepeatedPageError {}
    const error = new RepeatedPageError(9, 3, "customList");
    expect(error).toBeInstanceOf(IncompletePagesError);
    expect(error).not.toBeInstanceOf(CustomRepeat);
    expect(error.reason.firstSeenAt).toBe(8);
    expect(error.message).toMatch(/^customList: .*page 8 and 9, 3 items/);
});

describe("readPage and mapPage", () => {
    function withHeaders<T>(data: T, headers: Record<string, string>) {
        return Object.assign(Promise.resolve(data), {
            withRawResponse: async () => ({ data, rawResponse: { headers: new Headers(headers) } }),
        });
    }
    const ids = (page: { rows: number[] }) => page.rows;

    it("reads the Last-Page header through a mapped page", async () => {
        const mapped = mapPage(withHeaders({ rows: [1, 2] }, { "Last-Page": "true" }), ids);
        await expect(mapped).resolves.toEqual([1, 2]);
        await expect(readPage(mapped)).resolves.toStrictEqual({ data: [1, 2], lastPageHeader: true });
    });

    it("refuses a ranged detail when a custom transport only implements headers.get", async () => {
        const data = { id: "one" };
        const headers = { get: (name: string) => name.toLowerCase() === "content-range" ? "bytes 0-25/100" : null };
        const request = Object.assign(Promise.resolve(data), {
            withRawResponse: async () => ({ data, rawResponse: { headers, status: 200 } }),
        });
        await expect(readCompleteRecord(request)).rejects.toThrow("incomplete record");
    });

    it("maps a plain promise without inventing a raw response", async () => {
        await expect(readPage(mapPage(Promise.resolve({ rows: [3] }), ids))).resolves.toStrictEqual({ data: [3] });
    });

    it("leaves lastPageHeader out when the header is missing", async () => {
        await expect(readPage(withHeaders([4], {}))).resolves.toStrictEqual({ data: [4] });
    });

    it.each(["X-Page", "X-Page-Number"])("rejects a mismatched %s before a final page is visible", async (header) => {
        const onPage = vi.fn();
        const fetcher = () => withHeaders([1], { [header]: " 8 ", "Last-Page": "true" });
        const pages = iterPages(fetcher, {}, { startPage: 7, onPage });
        await expect(pages.next()).rejects.toMatchObject({
            name: "IncompletePagesError", reason: { kind: "skipped-page", page: 7, requested: 7, received: 8 },
        });
        expect(onPage).not.toHaveBeenCalled();
    });

    it("checks each reported number even when another number matches", async () => {
        const fetcher = () => mapPage(withHeaders({ page: 3, rows: [1] }, {
            "X-Page": "3", "X-Page-Number": "2",
        }), ids);
        await expect(collect(iterAll(fetcher, {}, { startPage: 3 }))).rejects.toMatchObject({
            reason: { kind: "skipped-page", page: 3, requested: 3, received: 2 },
        });
    });

    it.each([true, false])("preserves a mapped envelope's page number with raw headers %s", async (raw) => {
        const data = { page: 0, rows: [1] };
        const fetcher = () => mapPage(raw ? withHeaders(data, { "X-Page": "1" }) : Promise.resolve(data), ids);
        await expect(collect(iterAll(fetcher, {}))).rejects.toMatchObject({
            reason: { kind: "skipped-page", page: 1, requested: 1, received: 0 },
        });
    });

    it("checks a numbered array before nested selectors can replace its position", async () => {
        const data = Object.assign([1], { page: 2 });
        const selected = () => mapPage(Promise.resolve(data), rows => rows.slice());
        const nested = () => mapPage(mapPage(selected(), rows => Object.assign(rows.slice(), { page: 1 })), rows => rows.slice());
        for (const fetcher of [selected, nested]) {
            await expect(iterPages(fetcher, {}, { startPage: 1 }).next()).rejects.toMatchObject({
                reason: { kind: "skipped-page", requested: 1, received: 2 },
            });
        }
    });

    it("accepts matching numbers on a mapped page and ignores row-level page fields", async () => {
        const rows = [{ id: "one", page: 5 }];
        const fetcher = () => mapPage(withHeaders({ page: 2, rows }, {
            "X-Page": "2", "X-Page-Number": " 2 ", "Last-Page": "true",
        }), (body) => body.rows);
        await expect(collect(iterAll(fetcher, {}, { startPage: 2, pageSize: 1 }))).resolves.toEqual(rows);
    });

    it.each(["unknown", "", "   "])("treats a nonnumeric page header %j as missing", async header => {
        const unnumbered = () => withHeaders([1], { "X-Page": header, "Last-Page": "true" });
        await expect(collect(iterAll(unnumbered, {}, { pageSize: 1 }))).resolves.toEqual([1]);
    });

    it.each(["8.5", "1e0", "-1", "9007199254740992", "bad", "+1", "0x1"])(
        "rejects invalid positions in either page header %j", async (value) => {
            for (const name of ["X-Page", "X-Page-Number"]) {
                const fetcher = () => withHeaders([1], { [name]: value });
                await expect(iterPages(fetcher, {}).next()).rejects.toMatchObject({
                    reason: { kind: "skipped-page", page: 1 },
                });
            }
        },
    );

    it.each(["8.5", "9007199254740992", true, "1e0", "1", "", null, 1.5, Number.MAX_SAFE_INTEGER + 1])(
        "checks both supplied JSON positions even on mapped pages, rejecting %j", async (value) => {
            for (const [page, reported] of [[value, 1], [1, value]]) {
                const data = { page, items: [1] };
                const fetcher = () => Object.assign(Promise.resolve(data), {
                    withRawResponse: async () => ({ page: reported, data }),
                });
                const onPage = vi.fn();
                for (const source of [fetcher, () => mapPage(fetcher(), (body) => body.items)]) {
                    await expect(iterPages(source, {}, { onPage }).next()).rejects.toMatchObject({
                        reason: { kind: "skipped-page", page: 1 },
                    });
                }
                expect(onPage).not.toHaveBeenCalled();
            }
        },
    );

    it("checks an explicit page zero", async () => {
        const zero = () => withHeaders([1], { "X-Page-Number": "0" });
        await expect(collect(iterAll(zero, {}))).rejects.toMatchObject({
            reason: { kind: "skipped-page", page: 1, requested: 1, received: 0 },
        });
    });

    it("lets a caller reject a partial result with its own error before any page is counted", async () => {
        const onPage = vi.fn();
        const error = new Error("Incomplete lookup");
        const fetcher = () => withHeaders([], { "Last-Page": "false" });
        const pages = iterPages(fetcher, {}, { onPage, onPartialPage() { throw error; } });
        await expect(pages.next()).rejects.toBe(error);
        expect(onPage).not.toHaveBeenCalled();
    });
});

describe("page integrity", () => {
    const ids = (...values: string[]) => values.map((id) => ({ id }));
    const serve = (pages: readonly (readonly unknown[])[]) => async (req: PaginatedRequest) => pages[req.page! - 1] ?? [];

    async function walk(pages: readonly (readonly unknown[])[], pageSize: number) {
        const items: unknown[] = [];
        let failure: unknown;
        try {
            for await (const item of iterAll(serve(pages), {}, { pageSize })) items.push(item);
        } catch (error) {
            failure = error;
        }
        return { items, failure };
    }

    it("finds a repeated page that is not next to its first copy", async () => {
        const { items, failure } = await walk([ids("a", "b"), ids("c", "d"), ids("e", "f"), ids("a", "b")], 2);
        expect(items).toEqual(ids("a", "b", "c", "d", "e", "f"));
        expect(failure).toBeInstanceOf(RepeatedPageError);
        expect(failure).toBeInstanceOf(IncompletePagesError);
        expect(failure).toMatchObject({
            kind: "incomplete", page: 4, itemCount: 2, reason: { kind: "repeated-page", page: 4, firstSeenAt: 1 },
            message: expect.stringContaining("page 1 and 4, 2 items") as unknown,
        });
    });

    it("finds a repeated last page that is short", async () => {
        const pages = [[ids("a"), "false"], [ids("b"), "false"], [ids("a"), "true"]] as const;
        const fetcher = (req: PaginatedRequest) => {
            const [data, last] = pages[req.page! - 1]!;
            return Object.assign(Promise.resolve(data), {
                withRawResponse: async () => ({ data, rawResponse: { headers: new Headers({ "Last-Page": last }) } }),
            });
        };
        await expect(collect(iterPages(fetcher, {}, { pageSize: 2 }))).rejects.toMatchObject({
            reason: { kind: "repeated-page", page: 3, firstSeenAt: 1 },
        });
    });

    it("compares the whole page, not only its count, first ID and last ID", async () => {
        const { items, failure } = await walk([ids("a", "b", "z"), ids("a", "c", "z"), ids("a")], 3);
        expect(failure).toBeUndefined();
        expect(items).toHaveLength(7);
    });

    it("accepts equal pages when no row has an ID", async () => {
        const day = { capacity: "PT8H" };
        const { items, failure } = await walk([[day, day], [day, day], [day]], 2);
        expect(failure).toBeUndefined();
        expect(items).toHaveLength(5);
    });

    it("identifies a mixed page by the IDs that it has and their positions", async () => {
        const repeated = await walk([[{ id: "a" }, { note: 1 }], [{ id: "a" }, { note: 2 }]], 2);
        expect(repeated.failure).toBeInstanceOf(RepeatedPageError);
        const moved = await walk([[{ id: "a" }, { note: 1 }], [{ note: 1 }, { id: "a" }]], 2);
        expect(moved.failure).toBeUndefined();
    });

    it("identifies approval rows by the ID of their approval request", async () => {
        const row = { approvalRequest: { id: "a" }, total: "PT1H" };
        const { failure } = await walk([[row], [{ ...row, total: "PT2H" }]], 1);
        expect(failure).toBeInstanceOf(RepeatedPageError);
    });

    it("does not treat an empty last page as a repeat", async () => {
        const pages = await collect(iterPages(serve([ids("a"), ids("b"), []]), {}, { pageSize: 1 }));
        expect(pages.map(({ items }) => items.length)).toEqual([1, 1, 0]);
    });

    it.each([{}, { maxPages: Number.POSITIVE_INFINITY }])(
        "fails at MAX_WALK_PAGES when the caller sets no finite bound %j", async (options) => {
            let requests = 0;
            const truncated = vi.fn();
            const fetcher = async () => [requests++];
            const drain = async () => {
                for await (const page of iterPages(fetcher, {}, { pageSize: 1, onTruncated: truncated, ...options })) {
                    expect(page.hasNextPage).toBe(true);
                }
            };
            await expect(drain()).rejects.toMatchObject({ reason: { kind: "page-limit", limit: MAX_WALK_PAGES } });
            expect(requests).toBe(MAX_WALK_PAGES);
            expect(truncated).not.toHaveBeenCalled();
        }, 30_000,
    );

    it("does not hold the rows of earlier pages", async () => {
        setFlagsFromString("--expose-gc");
        const collectGarbage = runInNewContext("gc") as () => void;
        const pageCount = 201;
        const walked: WeakRef<object>[] = [];
        const fetcher = async (req: PaginatedRequest) => {
            const rows = ids(...Array.from({ length: 200 }, (_, index) => `${req.page}-${index}`));
            walked.push(new WeakRef(rows));
            return req.page === pageCount ? [] : rows;
        };
        let peak = 0;
        for await (const { page } of iterPages(fetcher, {}, { pageSize: 200 })) {
            if (page % 10 !== 0) continue;
            await new Promise((resolve) => setImmediate(resolve));
            collectGarbage();
            peak = Math.max(peak, walked.filter((ref) => ref.deref() !== undefined).length);
        }
        expect(walked).toHaveLength(pageCount);
        expect(peak).toBeLessThanOrEqual(2);
    });

    it("keeps a page identity of the same size for each page size", () => {
        const id = (index: number) => index.toString(16).padStart(24, "0");
        const size = (count: number) => pageIdentity(ids(...Array.from({ length: count }, (_, index) => id(index))))!.length;
        expect(size(1)).toBe(8);
        expect(size(200) - size(1)).toBeLessThanOrEqual(16);
    });

    it("keeps the count, both endpoint keys and the ordered digest in separate words", () => {
        const words = (...keys: string[]) => {
            const value = pageIdentity(ids(...keys))!;
            return [0, 2, 4, 6].map(offset => value.slice(offset, offset + 2));
        };
        const [count, first, last, order] = words("a", "b", "c", "z");
        const reordered = words("a", "c", "b", "z");
        expect(count).toBe(String.fromCharCode(0, 4));
        expect(first).toBe(words("a")[1]);
        expect(last).toBe(words("z")[2]);
        expect(reordered.slice(0, 3)).toEqual([count, first, last]);
        expect(reordered[3]).not.toBe(order);
        expect(pageFingerprint(ids('{"x":1}'))).not.toBe(pageFingerprint([{ x: 1 }]));
    });

    it("keeps distinct IDs with equal endpoint hashes separate", async () => {
        const left = ids(String.fromCharCode(189, 1, 63));
        const right = ids(String.fromCharCode(189, 65475, 61693));
        expect(pageIdentity(left)).not.toBe(pageIdentity(right));
        expect(pageFingerprint(left)).not.toBe(pageFingerprint(right));
        const { items, failure } = await walk([left, right, left], 1);
        expect(items).toEqual([...left, ...right]);
        expect(failure).toMatchObject({ reason: { kind: "repeated-page", firstSeenAt: 1, page: 3 } });
    });

    it("fails before evicting the oldest identity even with a larger finite limit", async () => {
        let calls = 0;
        const fetcher = async () => ids(String(++calls === MAX_WALK_PAGES + 2 ? 1 : calls));
        await expect(collect(iterAll(fetcher, {}, { pageSize: 1, maxPages: 1_000_000 }))).rejects.toMatchObject({
            reason: { kind: "page-limit", limit: MAX_WALK_PAGES },
        });
        expect(calls).toBe(MAX_WALK_PAGES);
    });

    it("omits empty and anonymous identities and includes anonymous row positions in mixed pages", () => {
        expect(pageIdentity([])).toBeUndefined();
        expect(pageIdentity([null, {}, { id: 1 }, { id: "" }])).toBeUndefined();
        expect(pageIdentity([{ id: "a" }, {}])).not.toBe(pageIdentity(ids("a")));
        expect(pageIdentity([{ id: "", approvalRequest: { id: "a" } }])).toBe(pageIdentity(ids("a")));
        expect(pageIdentity([{ id: 42, approvalRequest: { id: "a" } }])).toBe(pageIdentity(ids("a")));
        expect(pageIdentity([{ id: "a", approvalRequest: { id: "b" } }])).toBe(pageIdentity(ids("a")));
        for (const identify of [pageIdentity, pageFingerprint]) {
            expect(identify(ids("a".repeat(100_000)))!.length).toBe(identify(ids("a"))!.length);
        }
    });

    it("finishes normally when the last allowed request proves the end", async () => {
        let count = 0;
        const fetcher = async () => ++count === MAX_WALK_PAGES ? [] : [count];
        expect(await collect(iterAll(fetcher, {}, { pageSize: 1 }))).toHaveLength(MAX_WALK_PAGES - 1);
        expect(count).toBe(MAX_WALK_PAGES);
    });

    it("applies the walk limit to anonymous pages without reporting caller truncation", async () => {
        const onTruncated = vi.fn();
        const maxPages = MAX_WALK_PAGES + 1;
        const fetcher = async () => [0];
        await expect(collect(iterPages(fetcher, {}, { startPage: 3, pageSize: 1, maxPages, onTruncated }))).rejects.toMatchObject({
            reason: { kind: "page-limit", limit: MAX_WALK_PAGES },
        });
        expect(onTruncated).not.toHaveBeenCalled();
    });
});

it("leaves records behind when the loop deletes what it reads, so the README reads the whole list first", async () => {
    const left = async (first: boolean) => {
        const rows = Array.from({ length: 9 }, (_, index) => ({ id: `t${index}` }));
        const fetcher = async (request: { page?: number; "page-size"?: number }) =>
            rows.slice((request.page! - 1) * request["page-size"]!, request.page! * request["page-size"]!);
        const walk = iterAll(fetcher, {}, { pageSize: 3 });
        for await (const row of first ? await collect(walk) : walk) rows.splice(rows.indexOf(row), 1);
        return rows.length;
    };
    expect([await left(false), await left(true)]).toEqual([3, 0]);
});
