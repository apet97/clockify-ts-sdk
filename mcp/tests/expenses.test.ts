import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";

import type { Context } from "../src/client.js";
import { buildServer } from "../src/server.js";

import { callGuarded } from "./guarded-call.js";

let teardown: () => Promise<void> = async () => {};
const CATEGORY_ID = "000000000000000000000101";

afterEach(async () => {
    await teardown();
});

function expensesContext(captured: Record<string, unknown>): Context {
    return {
        workspaceId: "ws-1",
        client: {
            users: { getCurrentUser: async () => ({ id: "user-1" }) },
            expenses: {
                create: async (req: unknown) => {
                    captured.create = req;
                    return { id: "exp-1" };
                },
                update: async (req: unknown) => {
                    captured.update = req;
                    return { id: "exp-1" };
                },
                get: async (req: unknown) => {
                    captured.get = req;
                    return { id: "exp-1" };
                },
            },
            expenseCategories: {
                create: async (req: unknown) => {
                    captured.categoryCreate = req;
                    return { id: CATEGORY_ID, name: "Mileage" };
                },
                archive: async (req: unknown) => {
                    captured.categoryArchive = req;
                    return { id: CATEGORY_ID, archived: true };
                },
                list: async () => [
                    {
                        id: CATEGORY_ID,
                        name: "Travel",
                        unit: "",
                        priceInCents: 0,
                        hasUnitPrice: false,
                    },
                ],
                update: async (req: unknown) => {
                    captured.categoryUpdate = req;
                    return { id: CATEGORY_ID };
                },
            },
        } as never,
    };
}

async function connect(ctx: Context): Promise<Client> {
    const server = buildServer(ctx, { statelessToolGroups: "all" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    const client = new Client({ name: "test-harness", version: "0.0.0" });
    await client.connect(clientTransport);
    teardown = async () => {
        await client.close();
        await server.close();
    };
    return client;
}

function envelope(res: unknown): Record<string, unknown> {
    const text = (res as { content: Array<{ text: string }> }).content[0]?.text ?? "{}";
    return JSON.parse(text) as Record<string, unknown>;
}

function responseAware<T>(data: T, lastPage: boolean) {
    const promise = Promise.resolve(data) as Promise<T> & {
        withRawResponse(): Promise<{ data: T; rawResponse: { headers: Headers } }>;
    };
    promise.withRawResponse = async () => ({
        data,
        rawResponse: { headers: new Headers({ "Last-Page": String(lastPage) }) },
    });
    return promise;
}

describe("expense create/update tools", () => {
    it("clockify_expenses_create defaults the user to the API-key owner and pins the workspace", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(expensesContext(captured));
        const res = await callGuarded(client, {
            name: "clockify_expenses_create",
            arguments: {
                amount: 42.5,
                categoryId: CATEGORY_ID,
                projectId: "proj-1",
                date: "2026-06-01T00:00:00Z",
                notes: "Taxi",
            },
        });
        expect(res.isError).toBeFalsy();
        expect(captured.create).toEqual({
            workspaceId: "ws-1",
            userId: "user-1",
            amount: 42.5,
            categoryId: CATEGORY_ID,
            projectId: "proj-1",
            date: "2026-06-01T00:00:00Z",
            notes: "Taxi",
        });
        expect(envelope(res).ok).toBe(true);
    });

    it("clockify_expenses_create promotes a date-only date to RFC3339 (wire requires it)", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(expensesContext(captured));
        const res = await callGuarded(client, {
            name: "clockify_expenses_create",
            arguments: {
                amount: 5,
                categoryId: CATEGORY_ID,
                projectId: "proj-1",
                date: "2026-06-01",
                userId: "user-9",
            },
        });
        expect(res.isError).toBeFalsy();
        // A bare YYYY-MM-DD 400s "invalid value for field: [date]" on the wire
        // (live-verified); the tool promotes it to midnight UTC.
        expect((captured.create as { date: string }).date).toBe("2026-06-01T00:00:00Z");
    });

    it.each(["2026-02-30", "2026-02-30T00:00:00Z"])(
        "clockify_expenses_create rejects impossible calendar prefix %s before the wire",
        async (date) => {
            const captured: Record<string, unknown> = {};
            const client = await connect(expensesContext(captured));
            const res = await callGuarded(client, {
                name: "clockify_expenses_create",
                arguments: {
                    amount: 5,
                    categoryId: CATEGORY_ID,
                    projectId: "proj-1",
                    date,
                    userId: "user-9",
                },
            });
            expect(res.isError).toBe(true);
            expect((envelope(res).error as { code: string }).code).toBe("invalid_request");
            expect(captured.create).toBeUndefined();
        },
    );

    it.each(["2026-13-01", "2026-13-01T00:00:00Z"])(
        "clockify_expenses_update rejects impossible calendar prefix %s before the wire",
        async (date) => {
            const captured: Record<string, unknown> = {};
            const client = await connect(expensesContext(captured));
            const res = await callGuarded(client, {
                name: "clockify_expenses_update",
                arguments: {
                    expenseId: "exp-1",
                    amount: 5,
                    categoryId: CATEGORY_ID,
                    date,
                },
            });
            expect(res.isError).toBe(true);
            expect(captured.update).toBeUndefined();
        },
    );

    it("clockify_expenses_create classifies an unresolvable current user as invalid_request", async () => {
        const captured: Record<string, unknown> = {};
        const ctx = expensesContext(captured);
        (ctx.client as unknown as { users: { getCurrentUser: () => Promise<unknown> } }).users = {
            getCurrentUser: async () => ({}),
        };
        const client = await connect(ctx);
        const res = await callGuarded(client, {
            name: "clockify_expenses_create",
            arguments: { amount: 5, categoryId: CATEGORY_ID, projectId: "proj-1", date: "2026-06-01" },
        });
        expect(res.isError).toBe(true);
        // The message names the caller's own fix ("provide userId"), so the
        // stable code an agent pattern-matches on must be invalid_request, not
        // the maintainer-facing catch-all `error`.
        expect((envelope(res).error as { code: string }).code).toBe("invalid_request");
        expect(captured.create).toBeUndefined();
    });

    it("clockify_expenses_create honors an explicit userId", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(expensesContext(captured));
        await callGuarded(client, {
            name: "clockify_expenses_create",
            arguments: {
                amount: 5,
                categoryId: CATEGORY_ID,
                projectId: "proj-1",
                date: "d",
                userId: "user-9",
            },
        });
        expect((captured.create as { userId?: string }).userId).toBe("user-9");
    });

    it("clockify_expenses_create resolves an exact category name before writing", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(expensesContext(captured));
        const res = await callGuarded(client, {
            name: "clockify_expenses_create",
            arguments: {
                amount: 12,
                categoryId: "Travel",
                projectId: "proj-1",
                date: "2026-06-01T00:00:00Z",
            },
        });
        expect(res.isError).toBeFalsy();
        expect((captured.create as { categoryId?: string }).categoryId).toBe(CATEGORY_ID);
    });

    it("clockify_expenses_create rejects an unknown category name before writing", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(expensesContext(captured));
        const res = await callGuarded(client, {
            name: "clockify_expenses_create",
            arguments: {
                amount: 12,
                categoryId: "Not a category",
                projectId: "proj-1",
                date: "2026-06-01T00:00:00Z",
            },
        });
        expect(res.isError).toBe(true);
        expect(captured.create).toBeUndefined();
    });

    it("clockify_expenses_update derives changeFields from supplied fields", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(expensesContext(captured));
        const res = await callGuarded(client, {
            name: "clockify_expenses_update",
            arguments: {
                expenseId: "exp-1",
                amount: 10,
                categoryId: CATEGORY_ID,
                date: "2026-06-01T00:00:00Z",
                billable: true,
                file: "receipt-ref",
            },
        });
        expect(res.isError).toBeFalsy();
        const update = captured.update as {
            body: Record<string, unknown> & { changeFields: string[] };
        };
        expect(update).toMatchObject({ workspaceId: "ws-1", expenseId: "exp-1" });
        expect(update.body).toMatchObject({
            file: "receipt-ref",
            userId: "user-1",
            amount: 10,
            categoryId: CATEGORY_ID,
            date: "2026-06-01T00:00:00Z",
            billable: true,
        });
        expect(new Set(update.body.changeFields)).toEqual(
            new Set(["AMOUNT", "DATE", "CATEGORY", "BILLABLE", "FILE"]),
        );
        const json = envelope(res);
        expect(json.ok).toBe(true);
        expect((json.meta as { expenseId?: string }).expenseId).toBe("exp-1");
    });

    it("clockify_expenses_update resolves an exact category name before writing", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(expensesContext(captured));
        const res = await callGuarded(client, {
            name: "clockify_expenses_update",
            arguments: {
                expenseId: "exp-1",
                amount: 10,
                categoryId: "Travel",
                date: "2026-06-01T00:00:00Z",
                file: "receipt-ref",
            },
        });
        expect(res.isError).toBeFalsy();
        const update = captured.update as {
            body: Record<string, unknown> & { changeFields: string[] };
        };
        expect(update.body.categoryId).toBe(CATEGORY_ID);
        expect(update.body.changeFields).toContain("CATEGORY");
    });

    it("dispatches a validated no-file update through the corrected optional file type", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(expensesContext(captured));
        const res = await callGuarded(client, {
            name: "clockify_expenses_update",
            arguments: {
                expenseId: "exp-1",
                amount: 10,
                categoryId: CATEGORY_ID,
                date: "2026-06-01T00:00:00Z",
            },
        });
        expect(res.isError).toBeFalsy();
        expect(captured.update).toEqual({
            workspaceId: "ws-1",
            expenseId: "exp-1",
            body: {
                amount: 10,
                categoryId: CATEGORY_ID,
                changeFields: ["AMOUNT", "DATE", "CATEGORY"],
                date: "2026-06-01T00:00:00Z",
                userId: "user-1",
            },
        });
    });

    it("rejects arbitrary request properties before an expense update", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(expensesContext(captured));
        const res = await callGuarded(client, {
            name: "clockify_expenses_update",
            arguments: {
                expenseId: "exp-1",
                amount: 10,
                categoryId: CATEGORY_ID,
                date: "2026-06-01T00:00:00Z",
                file: "receipt-ref",
                extra: { injected: true, workspaceId: "evil", amount: 999, file: "evil-file" },
            },
        });
        expect(res.isError).toBe(true);
        expect(captured.update).toBeUndefined();
    });

    it("clockify_expenses_categories_list unwraps the {categories,count} envelope", async () => {
        const ctx: Context = {
            workspaceId: "ws-1",
            client: {
                expenseCategories: {
                    list: async () => ({
                        categories: [
                            { id: "cat-1", name: "Travel" },
                            { id: "cat-2", name: "Meals" },
                        ],
                        count: 2,
                    }),
                },
            } as never,
        };
        const client = await connect(ctx);
        const res = await client.callTool({
            name: "clockify_expenses_categories_list",
            arguments: {},
        });
        expect(res.isError).toBeFalsy();
        const json = envelope(res);
        expect(json.ok).toBe(true);
        expect((json.meta as { count?: number }).count).toBe(2);
        expect(Array.isArray(json.data)).toBe(true);
        expect((json.data as unknown[]).length).toBe(2);
    });

    it("clockify_expenses_categories_list stops empty pages despite Last-Page false", async () => {
        const ctx: Context = {
            workspaceId: "ws-1",
            client: {
                expenseCategories: {
                    list: () => responseAware({ categories: [], count: 0 }, false),
                },
            } as never,
        };
        const client = await connect(ctx);
        const res = await client.callTool({
            name: "clockify_expenses_categories_list",
            arguments: { page: 3, pageSize: 50 },
        });

        expect(res.isError).toBeFalsy();
        expect(envelope(res).meta).toMatchObject({
            count: 0,
            page: 3,
            pageSize: 50,
            hasMore: false,
            lastPageHeader: false,
        });
    });

    it("clockify_expenses_categories_list rejects a malformed envelope", async () => {
        const captured: Record<string, unknown> = {};
        const ctx: Context = {
            workspaceId: "ws-1",
            client: {
                expenseCategories: {
                    list: () => responseAware({ count: 1 }, false),
                    update: async (request: unknown) => {
                        captured.categoryUpdate = request;
                        return { id: CATEGORY_ID };
                    },
                },
            } as never,
        };
        const client = await connect(ctx);
        const res = await client.callTool({
            name: "clockify_expenses_categories_list",
            arguments: {},
        });
        const json = envelope(res);

        expect(res.isError).toBe(true);
        expect((json.data as { confirm_token?: unknown } | undefined)?.confirm_token).toBeUndefined();
        expect(captured.categoryUpdate).toBeUndefined();
    });
});

describe("expense category full-replacement update", () => {
    it("list-scans current state and preserves empty, zero, and false fields", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(expensesContext(captured));
        const res = await callGuarded(client, {
            name: "clockify_expenses_categories_update",
            arguments: { categoryId: CATEGORY_ID, name: "Travel costs" },
        });
        expect(res.isError).toBeFalsy();
        expect(captured.categoryUpdate).toEqual({
            workspaceId: "ws-1",
            categoryId: CATEGORY_ID,
            body: { name: "Travel costs", unit: "", priceInCents: 0, hasUnitPrice: false },
        });
    });

    it("rejects a no-op before mutation", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(expensesContext(captured));
        const res = await callGuarded(client, {
            name: "clockify_expenses_categories_update",
            arguments: { categoryId: CATEGORY_ID, name: "Travel" },
        });
        expect(res.isError).toBe(true);
        expect((envelope(res).error as { code: string }).code).toBe("invalid_request");
        expect(captured.categoryUpdate).toBeUndefined();
    });

    it("stops when a full category page repeats", async () => {
        let calls = 0;
        const repeated = Array.from({ length: 200 }, (_, index) => ({
            id: `other-${index}`,
            name: `Other ${index}`,
        }));
        const ctx: Context = {
            workspaceId: "ws-1",
            client: {
                expenseCategories: {
                    list: async () => {
                        calls += 1;
                        if (calls > 2) throw new Error("repeated scan did not terminate");
                        return repeated;
                    },
                    update: async () => {
                        throw new Error("update must not run");
                    },
                },
            } as never,
        };
        const client = await connect(ctx);
        const res = await callGuarded(client, {
            name: "clockify_expenses_categories_update",
            arguments: { categoryId: CATEGORY_ID, name: "Renamed" },
        });
        expect(res.isError).toBe(true);
        expect(calls).toBe(2);
    });

    it("continues after a short category page when Last-Page is false", async () => {
        const pages: number[] = [];
        const captured: Record<string, unknown> = {};
        const ctx: Context = {
            workspaceId: "ws-1",
            client: {
                expenseCategories: {
                    list: (
                        request: { page?: number },
                        options?: { queryParams?: { page?: number } },
                    ) => {
                        const page = options?.queryParams?.page ?? request.page ?? 1;
                        pages.push(page);
                        return page === 1
                            ? responseAware(
                                  { categories: [{ id: "other", name: "Other" }], count: 2 },
                                  false,
                              )
                            : responseAware(
                                  {
                                      categories: [
                                          {
                                              id: CATEGORY_ID,
                                              name: "Travel",
                                              unit: "",
                                              priceInCents: 0,
                                              hasUnitPrice: false,
                                          },
                                      ],
                                      count: 2,
                                  },
                                  true,
                              );
                    },
                    update: async (request: unknown) => {
                        captured.categoryUpdate = request;
                        return { id: CATEGORY_ID };
                    },
                },
            } as never,
        };
        const client = await connect(ctx);
        const res = await callGuarded(client, {
            name: "clockify_expenses_categories_update",
            arguments: { categoryId: CATEGORY_ID, name: "Travel costs" },
        });

        expect(res.isError).toBeFalsy();
        expect(pages).toEqual([1, 2]);
        expect(captured.categoryUpdate).toBeDefined();
    });

    it("rejects a malformed category envelope before issuing a token or updating", async () => {
        const captured: Record<string, unknown> = {};
        const ctx: Context = {
            workspaceId: "ws-1",
            client: {
                expenseCategories: {
                    list: () => responseAware({ count: 1 }, false),
                    update: async (request: unknown) => {
                        captured.categoryUpdate = request;
                        return { id: CATEGORY_ID };
                    },
                },
            } as never,
        };
        const client = await connect(ctx);
        const res = await client.callTool({
            name: "clockify_expenses_categories_update",
            arguments: { categoryId: CATEGORY_ID, name: "Travel costs", dry_run: true },
        });
        const json = envelope(res);

        expect(res.isError).toBe(true);
        expect((json.data as { confirm_token?: unknown } | undefined)?.confirm_token).toBeUndefined();
        expect(captured.categoryUpdate).toBeUndefined();
    });
});

describe("clockify_expenses_list — shared bounded client-side filter", () => {
    function listContext(
        list: (request: Record<string, unknown>) => Promise<unknown>,
        captured: Record<string, unknown>,
    ): Context {
        return {
            workspaceId: "ws-1",
            client: {
                expenses: {
                    list: async (request: Record<string, unknown>) => {
                        const calls = (captured.calls ??= []) as Record<string, unknown>[];
                        calls.push(request);
                        return list(request);
                    },
                },
            } as never,
        };
    }

    it("walks typed nested pages, applies total limit, and propagates warning/next metadata", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(
            listContext(async (request) => {
                const page = request.page as number;
                const pages: Record<number, Array<Record<string, unknown>>> = {
                    2: [
                        { id: "before", date: "2026-05-31" },
                        { id: "first", date: "2026-06-01" },
                    ],
                    3: [
                        { id: "outside", date: "2026-07-01" },
                        { id: "middle", date: "2026-06-15T12:00:00Z" },
                    ],
                    4: [
                        { id: "last", date: "2026-06-30T23:59:59Z" },
                        { id: "later", date: "2026-06-20" },
                    ],
                };
                return { expenses: { expenses: pages[page] ?? [], count: 2 } };
            }, captured),
        );
        const res = await client.callTool({
            name: "clockify_expenses_list",
            arguments: {
                page: 2,
                pageSize: 2,
                limit: 3,
                maxPages: 3,
                start: "2026-06-01",
                end: "2026-06-30T23:59:59Z",
            },
        });
        expect(res.isError).toBeFalsy();
        const json = envelope(res);
        expect((json.data as Array<{ id: string }>).map((item) => item.id)).toEqual([
            "first",
            "middle",
            "last",
        ]);
        expect(captured.calls).toEqual([
            expect.objectContaining({ page: 2, "page-size": 2 }),
            expect.objectContaining({ page: 3, "page-size": 2 }),
            expect.objectContaining({ page: 4, "page-size": 2 }),
        ]);
        expect(captured.calls).not.toEqual(
            expect.arrayContaining([expect.objectContaining({ start: expect.anything() })]),
        );
        expect(json.meta).toMatchObject({
            count: 3,
            page: 2,
            pageSize: 2,
            limit: 3,
            pagesFetched: 3,
            nextPage: 4,
            nextOffset: 1,
            hasMore: true,
        });
        expect(json.warnings).toEqual([
            expect.objectContaining({
                code: "client_side_filter",
                message: expect.stringMatching(/client-side/i),
            }),
        ]);
        expect(json.next).toEqual([
            expect.objectContaining({
                tool: "clockify_expenses_list",
                args: expect.objectContaining({ page: 4, offset: 1, pageSize: 2, limit: 3 }),
            }),
        ]);

        const continuation = (
            json.next as Array<{ tool: string; args: Record<string, unknown> }> | undefined
        )?.[0];
        if (continuation === undefined) throw new Error("expected a runnable continuation");
        const resumed = envelope(
            await client.callTool({
                name: continuation.tool,
                arguments: continuation.args,
            }),
        );
        expect((resumed.data as Array<{ id: string }>).map((item) => item.id)).toEqual(["later"]);
        expect(resumed.meta).toMatchObject({ hasMore: false });
    });

    it("rejects unsafe page bounds before listing", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(
            listContext(async () => ({ expenses: { expenses: [] } }), captured),
        );
        const res = await client.callTool({
            name: "clockify_expenses_list",
            arguments: { page: 1_000_001 },
        });
        expect(res.isError).toBe(true);
        expect(captured.calls).toBeUndefined();
    });

    it("rejects a tampered continuation offset before listing", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(
            listContext(async () => ({ expenses: { expenses: [] } }), captured),
        );
        const res = await client.callTool({
            name: "clockify_expenses_list",
            arguments: { pageSize: 2, offset: 2 },
        });
        expect(res.isError).toBe(true);
        expect(captured.calls).toBeUndefined();
    });

    it("rejects empty date bounds before listing", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(
            listContext(async () => ({ expenses: { expenses: [] } }), captured),
        );
        for (const arguments_ of [{ start: "" }, { end: "   " }]) {
            const res = await client.callTool({
                name: "clockify_expenses_list",
                arguments: arguments_,
            });
            expect(res.isError).toBe(true);
        }
        expect(captured.calls).toBeUndefined();
    });

    it("emits only schema-valid continuation pages near the ceiling", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(
            listContext(async (request) => {
                const items = [
                    {
                        id: request.page === 999_999 ? "first" : "second",
                        date: "2026-06-01",
                    },
                ];
                return { expenses: { expenses: items } };
            }, captured),
        );
        const first = envelope(
            await client.callTool({
                name: "clockify_expenses_list",
                arguments: { page: 999_999, pageSize: 1, limit: 1, maxPages: 2 },
            }),
        );
        const continuation = (
            first.next as Array<{ tool: string; args: Record<string, unknown> }> | undefined
        )?.[0];
        expect(continuation?.args).toMatchObject({ page: 1_000_000, maxPages: 1 });
        if (continuation === undefined) throw new Error("expected a ceiling-safe continuation");

        const resumed = await client.callTool({
            name: continuation.tool,
            arguments: continuation.args,
        });
        expect(resumed.isError).toBeFalsy();
        expect([
            ...(first.data as Array<{ id: string }>),
            ...(envelope(resumed).data as Array<{ id: string }>),
        ]).toEqual([{ id: "first", date: "2026-06-01" }, { id: "second", date: "2026-06-01" }]);
    });
});

describe("expense get + category create/archive reach the wire", () => {
    it("clockify_expenses_get pins the workspace and forwards the id", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(expensesContext(captured));
        const res = await client.callTool({
            name: "clockify_expenses_get",
            arguments: { expenseId: "exp-1" },
        });
        expect(res.isError).toBeFalsy();
        expect(captured.get).toEqual({ workspaceId: "ws-1", expenseId: "exp-1" });
    });

    it("clockify_expenses_categories_create sends every fixed-price field it advertises", async () => {
        // Populated arm of the conditional mappers: only the omitted arm was ever
        // exercised, so a dropped unit/priceInCents/hasUnitPrice reded nothing.
        const captured: Record<string, unknown> = {};
        const client = await connect(expensesContext(captured));
        const res = await callGuarded(client, {
            name: "clockify_expenses_categories_create",
            arguments: { name: "Mileage", unit: "hour", priceInCents: 12345, hasUnitPrice: true },
        });
        expect(res.isError).toBeFalsy();
        expect(captured.categoryCreate).toEqual({
            workspaceId: "ws-1",
            body: { name: "Mileage", unit: "hour", priceInCents: 12345, hasUnitPrice: true },
        });
    });

    it("clockify_expenses_categories_archive sends the archived body envelope", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(expensesContext(captured));
        const res = await callGuarded(client, {
            name: "clockify_expenses_categories_archive",
            arguments: { categoryId: CATEGORY_ID, archived: true },
        });
        expect(res.isError).toBeFalsy();
        expect(captured.categoryArchive).toEqual({
            workspaceId: "ws-1",
            categoryId: CATEGORY_ID,
            body: { archived: true },
        });
    });
});

describe("expense amount unit statement", () => {
    it("states the MAJOR-unit convention on every expense amount surface", async () => {
        // The wire unit for expense create/update `amount` is MAJOR currency
        // units (dollars) — the exception to the SDK-wide minor-unit (cents)
        // convention (wrapper/money.ts). An agent that guesses cents records a
        // 100x expense, so every model-visible amount schema must say so.
        const client = await connect(expensesContext({}));
        const { tools } = await client.listTools();
        for (const name of ["clockify_expenses_create", "clockify_expenses_update", "clockify_record_expense"]) {
            const tool = tools.find((t) => t.name === name);
            expect(tool, name).toBeDefined();
            expect(tool?.description ?? "", `${name} description`).toMatch(/major/i);
            const amount = (
                tool?.inputSchema as { properties?: Record<string, { description?: string }> }
            ).properties?.amount;
            expect(amount?.description ?? "", `${name} amount field`).toMatch(/major/i);
        }
    });
});
