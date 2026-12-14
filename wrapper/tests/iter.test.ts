import { describe, expect, it, vi } from "vitest";

import { createClockifyClient } from "../create-client.js";
import {
    iterAll,
    iterPages,
    KNOWN_PAGINATED_METHODS,
    mapPage,
    readCompleteRecord,
    readPage,
    RepeatedPageError,
    type PaginatedRequest,
} from "../iter.js";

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
        ).rejects.toThrow(/maxPages.*Number\.MAX_SAFE_INTEGER/);
        await expect(
            collect(iterAll(fetcher, {}, { startPage: Number.MAX_SAFE_INTEGER + 1 })),
        ).rejects.toThrow(/startPage.*Number\.MAX_SAFE_INTEGER/);
        await expect(
            collect(iterAll(fetcher, {}, { startPage: Number.MAX_SAFE_INTEGER, maxPages: 2 })),
        ).rejects.toThrow(/final page.*Number\.MAX_SAFE_INTEGER/);
        expect(fetcher).not.toHaveBeenCalled();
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

    it("uses JSON identity when an item has an empty id", async () => {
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
        ).rejects.toThrow("iterPages: the next page exceeds Number.MAX_SAFE_INTEGER");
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

    it("stops on an empty page even when Last-Page: false and no maxPages is set", async () => {
        const seen: number[] = [];
        const fetcher = (req: PaginatedRequest) => {
            seen.push(req.page!);
            return fakeHttpResponsePromise([] as number[], "false");
        };
        const pages = await collect(iterPages(fetcher, {}, { pageSize: 2 }));
        expect(pages).toEqual([{ items: [], page: 1, pageSize: 2, hasNextPage: false }]);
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
                        rawResponse: { headers: { get: () => "true" } },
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

it("recognises a RepeatedPageError that another copy of the package threw", () => {
    const brand = Symbol.for("@apet97/clockify115-sdk.errors.RepeatedPageError");
    expect(Object.assign(new Error("foreign"), { [brand]: true })).toBeInstanceOf(RepeatedPageError);
    expect(new Error("unbranded")).not.toBeInstanceOf(RepeatedPageError);
});

describe("readPage and mapPage", () => {
    function withLastPage<T>(data: T, lastPage: string | null) {
        return Object.assign(Promise.resolve(data), {
            withRawResponse: () =>
                Promise.resolve({ data, rawResponse: {
                    headers: { get: (name: string) => name.toLowerCase() === "last-page" ? lastPage : null },
                } }),
        });
    }
    const ids = (page: { rows: number[] }) => page.rows;

    it("reads the Last-Page header through a mapped page", async () => {
        const mapped = mapPage(withLastPage({ rows: [1, 2] }, "true"), ids);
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
        await expect(readPage(withLastPage([4], null))).resolves.toStrictEqual({ data: [4] });
    });
});
