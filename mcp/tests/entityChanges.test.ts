import { describe, expect, it } from "vitest";

import type { Context } from "../src/client.js";
import { CONFIRMATION_META_KEY, RISK_META_KEY } from "../src/result.js";

import { connectEach } from "./harness.js";

interface Calls {
    created: unknown[];
    deleted: unknown[];
    updated: unknown[];
}

const connect = connectEach();

function context(
    calls: Calls,
    options: {
        created?: (request: unknown) => Promise<unknown>;
        deleted?: (request: unknown) => Promise<unknown>;
        updated?: (request: unknown) => Promise<unknown>;
    } = {},
): Context {
    return {
        workspaceId: "ws-1",
        client: {
            entityChangesExperimental: {
                listCreated: async (request: unknown) => {
                    calls.created.push(request);
                    if (options.created) return options.created(request);
                    return [{ documentCode: "PROJECT", id: "created-1" }];
                },
                listDeleted: async (request: unknown) => {
                    calls.deleted.push(request);
                    if (options.deleted) return options.deleted(request);
                    return [{ documentCode: "TASK", id: "deleted-1" }];
                },
                listUpdated: async (request: unknown) => {
                    calls.updated.push(request);
                    if (options.updated) return options.updated(request);
                    return [{ documentCode: "CLIENT", id: "updated-1" }];
                },
            },
        } as never,
    };
}

function envelope(result: unknown): Record<string, unknown> {
    const value = (result as { content: Array<{ text: string }> }).content[0]?.text ?? "{}";
    return JSON.parse(value) as Record<string, unknown>;
}

function httpError(statusCode: number): Error & { statusCode: number } {
    return Object.assign(new Error(`status ${statusCode}`), { statusCode });
}

describe("experimental entity-change feed", () => {
    it("routes created changes once and passes the array through", async () => {
        const calls: Calls = { created: [], deleted: [], updated: [] };
        const client = await connect(context(calls));

        const result = await client.callTool({
            name: "clockify_entity_changes_list",
            arguments: {
                changeType: "created",
                types: ["PROJECTS", "TIME_ENTRY"],
                start: "2026-06-01T00:00:00Z",
                end: "2026-06-30T23:59:59Z",
                page: 2,
                limit: 25,
            },
        });

        expect(result.isError).toBeFalsy();
        expect(calls).toEqual({
            created: [
                {
                    workspaceId: "ws-1",
                    type: ["PROJECTS", "TIME_ENTRY"],
                    start: "2026-06-01T00:00:00Z",
                    end: "2026-06-30T23:59:59Z",
                    page: 2,
                    limit: 25,
                },
            ],
            deleted: [],
            updated: [],
        });
        expect(envelope(result)).toMatchObject({
            ok: true,
            data: [{ documentCode: "PROJECT", id: "created-1" }],
            meta: {
                workspaceId: "ws-1",
                changeType: "created",
                types: ["PROJECTS", "TIME_ENTRY"],
                page: 2,
                pageSize: 25,
                count: 1,
                hasMore: false,
            },
            warnings: [{ code: "experimental_api" }],
        });
    });

    // live-change-order.json: a changed project comes with the rates of its members.
    it("leaves out the rates of the members of a changed project and says where they are", async () => {
        const memberships = [{ userId: "u-1", hourlyRate: { amount: 98765, currency: "USD" }, costRate: null, membershipStatus: "ACTIVE" }];
        const client = await connect(context({ created: [], deleted: [], updated: [] }, { updated: async () => [{ documentCode: "PROJECT", id: "p-1", memberships }, { documentCode: "TASK", id: "t-1" }] }));
        const result = envelope(await client.callTool({ name: "clockify_entity_changes_list", arguments: { changeType: "updated", types: ["PROJECTS", "TASKS"] } }));
        expect(result.data).toEqual([{ documentCode: "PROJECT", id: "p-1", memberships: [{ userId: "u-1", membershipStatus: "ACTIVE" }] }, { documentCode: "TASK", id: "t-1" }]);
        expect((result.meta as { leftOut?: string }).leftOut).toContain("clockify_projects_memberships_list");
    });

    it("asks for page 1 with 50 records when the caller names neither", async () => {
        const calls: Calls = { created: [], deleted: [], updated: [] };
        const client = await connect(context(calls));

        const result = await client.callTool({
            name: "clockify_entity_changes_list",
            arguments: { changeType: "updated", types: ["CLIENTS"] },
        });

        expect(result.isError).toBeFalsy();
        expect(calls).toEqual({
            created: [],
            deleted: [],
            updated: [{ workspaceId: "ws-1", type: ["CLIENTS"], page: 1, limit: 50 }],
        });
        expect(envelope(result)).toMatchObject({
            data: [{ documentCode: "CLIENT", id: "updated-1" }],
            meta: {
                workspaceId: "ws-1",
                changeType: "updated",
                types: ["CLIENTS"],
                page: 1,
                pageSize: 50,
                count: 1,
                hasMore: false,
            },
            warnings: [{ code: "experimental_api" }],
        });
    });

    // reads-sweep-paging.json rows 1 and 4: 50 records without a limit, 316 with limit 5000.
    it("says that there are more records when a page is full", async () => {
        const calls: Calls = { created: [], deleted: [], updated: [] };
        const rows = Array.from({ length: 50 }, (_, index) => ({ documentCode: "TAG", id: `t${index}` }));
        const client = await connect(context(calls, { created: async () => rows }));
        const result = await client.callTool({ name: "clockify_entity_changes_list", arguments: { changeType: "created", types: ["TAGS"] } });
        expect(envelope(result).meta).toMatchObject({ count: 50, page: 1, pageSize: 50, hasMore: true });
    });

    it.each([
        ["deleted", ["TAGS", "TIME_ENTRY"], ["experimental_api", "deleted_entries_not_listed"]],
        ["deleted", ["TAGS"], ["experimental_api"]],
        ["updated", ["TIME_ENTRY"], ["experimental_api"]],
    ])("warns that deleted time entries are not in the list: %s %j", async (changeType, types, codes) => {
        const client = await connect(context({ created: [], deleted: [], updated: [] }, { deleted: async () => [], updated: async () => [] }));
        const result = await client.callTool({ name: "clockify_entity_changes_list", arguments: { changeType, types } });
        expect((envelope(result).warnings as { code: string }[]).map(({ code }) => code)).toEqual(codes);
    });

    it("routes deleted changes, reads a number sent as text and counts the returned array", async () => {
        const calls: Calls = { created: [], deleted: [], updated: [] };
        const client = await connect(context(calls));

        const result = await client.callTool({
            name: "clockify_entity_changes_list",
            arguments: { changeType: "deleted", types: ["TASKS"], page: "3", limit: "10" },
        });

        expect(result.isError).toBeFalsy();
        expect(calls).toEqual({
            created: [],
            deleted: [
                { workspaceId: "ws-1", type: ["TASKS"], page: 3, limit: 10 },
            ],
            updated: [],
        });
        expect(envelope(result)).toMatchObject({
            data: [{ documentCode: "TASK", id: "deleted-1" }],
            meta: {
                workspaceId: "ws-1",
                changeType: "deleted",
                types: ["TASKS"],
                page: 3,
                pageSize: 10,
                count: 1,
            },
            warnings: [{ code: "experimental_api" }],
        });
    });

    it("reports an empty feed as count 0 rather than omitting the count", async () => {
        const calls: Calls = { created: [], deleted: [], updated: [] };
        const client = await connect(context(calls, { deleted: async () => [] }));

        const result = await client.callTool({
            name: "clockify_entity_changes_list",
            arguments: { changeType: "deleted", types: ["TAGS"] },
        });

        expect(result.isError).toBeFalsy();
        expect(envelope(result).data).toEqual([]);
        expect(envelope(result).meta).toMatchObject({ count: 0 });
    });

    it.each([
        [httpError(403), "auth_or_permission", false],
        [httpError(404), "not_found", false],
        [new Error("fetch failed"), "connection_error", true],
    ] as const)("maps %s through shared recovery", async (error, code, retryable) => {
        const calls: Calls = { created: [], deleted: [], updated: [] };
        const client = await connect(
            context(calls, {
                created: async () => {
                    throw error;
                },
            }),
        );

        const result = await client.callTool({
            name: "clockify_entity_changes_list",
            arguments: { changeType: "created", types: ["PROJECTS"] },
        });
        const json = envelope(result);

        expect(result.isError).toBe(true);
        expect(json).toMatchObject({
            ok: false,
            error: { code },
            recovery: { retryable },
        });
        expect(json.data).toBeUndefined();
        expect(json.warnings).toBeUndefined();
        expect(calls).toEqual({
            created: [{ workspaceId: "ws-1", type: ["PROJECTS"], page: 1, limit: 50 }],
            deleted: [],
            updated: [],
        });
    });

    it.each([
        ["empty types", { changeType: "created", types: [] }],
        ["invalid type", { changeType: "created", types: ["USERS"] }],
        ["invalid discriminator", { changeType: "all", types: ["PROJECTS"] }],
        ["workspace injection", { changeType: "created", types: ["PROJECTS"], workspaceId: "ws-2" }],
        ["body injection", { changeType: "created", types: ["PROJECTS"], body: {} }],
        ["unknown field", { changeType: "created", types: ["PROJECTS"], unexpected: true }],
        ["a page that is not a number", { changeType: "created", types: ["PROJECTS"], page: "cursor-2" }],
        ["a limit that is not a number", { changeType: "created", types: ["PROJECTS"], limit: "all" }],
    ] as const)("rejects %s before every generated method", async (_label, arguments_) => {
        const calls: Calls = { created: [], deleted: [], updated: [] };
        const client = await connect(context(calls));

        const result = await client.callTool({
            name: "clockify_entity_changes_list",
            arguments: arguments_,
        });

        expect(result.isError).toBe(true);
        expect(calls).toEqual({ created: [], deleted: [], updated: [] });
    });

    it("publishes read-only metadata with no confirmation controls", async () => {
        const calls: Calls = { created: [], deleted: [], updated: [] };
        const client = await connect(context(calls));
        const tool = (await client.listTools()).tools.find(
            ({ name }) => name === "clockify_entity_changes_list",
        );

        expect(tool).toMatchObject({
            annotations: {
                readOnlyHint: true,
                destructiveHint: false,
                idempotentHint: true,
                openWorldHint: false,
            },
            _meta: {
                [RISK_META_KEY]: "read",
                [CONFIRMATION_META_KEY]: "none",
            },
            inputSchema: { additionalProperties: false },
        });
        expect(tool?.inputSchema.properties).not.toHaveProperty("dry_run");
        expect(tool?.inputSchema.properties).not.toHaveProperty("confirm_token");
    });
});
