import { describe, expect, it } from "vitest";

import type { Context } from "../src/client.js";
import { listGroupRefs, userRefHelpers } from "../src/tools/user-refs.js";

type ListCall = Record<string, unknown>;

function pagedRows<T>(rows: T[], calls: ListCall[]): (req: ListCall) => Promise<T[]> {
    return async (req) => {
        calls.push(req);
        const page = Number(req.page ?? 1);
        const pageSize = Number(req["page-size"] ?? 50);
        return rows.slice((page - 1) * pageSize, page * pageSize);
    };
}

function responseAware<T>(data: T[], headers: Record<string, string>): Promise<T[]> & {
    withRawResponse(): Promise<{ data: T[]; rawResponse: { headers: Headers } }>;
} {
    const promise = Promise.resolve(data) as Promise<T[]> & {
        withRawResponse(): Promise<{ data: T[]; rawResponse: { headers: Headers } }>;
    };
    promise.withRawResponse = async () => ({ data, rawResponse: { headers: new Headers(headers) } });
    return promise;
}

describe("userRefHelpers", () => {
    it("leaves out a listed user or group without an ID, so no name resolves to an empty ID", async () => {
        const ctx = {
            workspaceId: "ws-1",
            client: {
                users: { list: pagedRows([{ name: "Ghost" }, { id: " ", name: "Blank" }, { id: "u-ada", name: "Ada" }], []) },
                userGroups: { list: pagedRows([{ name: "Unnamed" }, { id: "g-1", name: "Team" }], []) },
            },
        } as unknown as Context;

        await expect(userRefHelpers(ctx).listUsers()).resolves.toEqual([{ id: "u-ada", name: "Ada" }]);
        await expect(listGroupRefs(ctx)).resolves.toEqual([{ id: "g-1", name: "Team" }]);
    });

    it("preserves an optional workspace-user email for exact identity resolution", async () => {
        const calls: ListCall[] = [];
        const ctx = {
            workspaceId: "ws-1",
            client: {
                users: {
                    list: pagedRows(
                        [{ id: "u-ada", name: "Ada Lovelace", email: "ada@example.com" }],
                        calls,
                    ),
                },
            },
        } as unknown as Context;

        const { listUsers } = userRefHelpers(ctx);

        await expect(listUsers()).resolves.toEqual([
            { id: "u-ada", name: "Ada Lovelace", email: "ada@example.com" },
        ]);
    });

    it("trims a listed email and leaves out an email of only spaces", async () => {
        const ctx = {
            workspaceId: "ws-1",
            client: {
                users: {
                    list: pagedRows(
                        [
                            { id: "u-ada", name: "Ada Lovelace", email: "  ada@example.com\t" },
                            { id: "u-bob", name: "Bob", email: "   " },
                        ],
                        [],
                    ),
                },
            },
        } as unknown as Context;

        const { listUsers } = userRefHelpers(ctx);

        await expect(listUsers()).resolves.toEqual([
            { id: "u-ada", name: "Ada Lovelace", email: "ada@example.com" },
            { id: "u-bob", name: "Bob" },
        ]);
    });

    it("lists workspace users across pages without requesting roles", async () => {
        const calls: ListCall[] = [];
        const filler = Array.from({ length: 200 }, (_, index) => ({
            id: `u-${index}`,
            name: `User ${index}`,
        }));
        const ctx = {
            workspaceId: "ws-1",
            client: {
                users: {
                    list: pagedRows([...filler, { id: "u-target", name: "Ada Lovelace" }], calls),
                },
            },
        } as unknown as Context;

        const { listUsers } = userRefHelpers(ctx);
        await expect(listUsers()).resolves.toContainEqual({ id: "u-target", name: "Ada Lovelace" });
        expect(calls.map((call) => call.page)).toEqual([1, 2]);
        expect(calls.every((call) => call["include-roles"] === false)).toBe(true);
    });

    it.each([200, 1])("reads on after Last-Page:false when the page is full, and refuses a short one (%i rows)", async (rows) => {
        const calls: ListCall[] = [];
        const ctx = {
            workspaceId: "ws-1",
            client: {
                users: {
                    list: (req: ListCall) => {
                        calls.push(req);
                        if (req.page === 1) {
                            return responseAware(
                                Array.from({ length: rows }, (_, i) => ({ id: `a-${i}`, name: `Ada ${i}` })), { "Last-Page": "false" },
                            );
                        }
                        return responseAware([{ id: "u-2", name: "Grace" }], { "Last-Page": "true" });
                    },
                },
            },
        } as unknown as Context;

        const { listUsers } = userRefHelpers(ctx);
        if (rows < 200) {
            await expect(listUsers()).rejects.toThrow("incomplete");
            return;
        }
        await expect(listUsers()).resolves.toContainEqual({ id: "u-2", name: "Grace" });
        expect(calls.map((call) => call.page)).toEqual([1, 2]);
    });
});
