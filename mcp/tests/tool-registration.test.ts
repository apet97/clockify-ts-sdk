import type { CallToolResult, McpServer, RegisteredTool, StandardSchemaWithJSON } from "@modelcontextprotocol/server";
import { findOperation } from "clockify-sdk-ts-115/operations";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { loadContext, type Context } from "../src/client.js";
import { exactOperations } from "../src/exact/catalog.js";
import { registerExactOperation } from "../src/exact/dispatch.js";
import { ConfirmationTokenStore } from "../src/orchestration/confirmation.js";
import {
    CONFIRMATION_META_KEY,
    defineDelegatingTool,
    defineGuardedTool,
    defineTool,
    RISK_META_KEY,
    successResult,
} from "../src/result.js";
import { configureToolAuthorization, ToolAuthorizationError } from "../src/tool-authorization.js";
import { registeredToolsFor } from "../src/tool-registry.js";

type Handler = (
    args: Record<string, unknown>,
    extra: unknown,
) => CallToolResult | Promise<CallToolResult>;

interface CapturedRegistration {
    name: string;
    config: {
        inputSchema?: StandardSchemaWithJSON;
        annotations?: Record<string, unknown>;
        _meta?: Record<string, unknown>;
        outputSchema?: unknown;
    };
    handler: Handler;
}

function captureServer(): { server: McpServer; registrations: CapturedRegistration[] } {
    const registrations: CapturedRegistration[] = [];
    const server = {
        registerTool: (name: string, config: CapturedRegistration["config"], handler: Handler) => {
            registrations.push({ name, config, handler });
            return {} as RegisteredTool;
        },
    } as unknown as McpServer;
    return { server, registrations };
}

/** Module constants are read while the module loads, so a test of them loads it itself. */
async function freshResult() {
    vi.resetModules();
    return import("../src/result.js");
}

function context(store = new ConfirmationTokenStore()): Context {
    return {
        workspaceId: "000000000000000000000900",
        client: {} as Context["client"],
        confirmationTokens: store,
    };
}

function envelope(result: CallToolResult): Record<string, unknown> {
    return JSON.parse((result.content[0] as { text: string }).text) as Record<string, unknown>;
}

describe("central MCP tool registration", () => {
    it("reserves the delegating registration shape for the two execution entry points", () => {
        const { server, registrations } = captureServer();
        const config = {title:"Fixture", description:"Registration test"};
        const handlers = {preview: vi.fn(), execute: vi.fn()};
        // @ts-expect-error ordinary targets cannot register with a delegating signature
        expect(() => defineDelegatingTool(server, "clockify_tags_list", new Map())).toThrow(/executor/);
        // @ts-expect-error a read executor cannot register as an ordinary read
        expect(() => defineTool(server, "clockify_tools_read", config, vi.fn())).toThrow(/defineDelegatingTool/);
        // @ts-expect-error a write executor cannot register as an ordinary guarded write
        expect(() => defineGuardedTool(server, context(), "clockify_tools_write", config, handlers)).toThrow(/defineDelegatingTool/);
        expect(registrations).toHaveLength(0);
    });

    it("derives read metadata and annotations without accepting raw overrides", () => {
        const { server, registrations } = captureServer();

        defineTool(
            server,
            "clockify_tags_list",
            {
                title: "List tags",
                description: "List tags in the pinned Clockify workspace.",
                inputSchema: { page: z.number().optional() },
            },
            async () => successResult("clockify_tags_list", []),
        );

        expect(registrations).toHaveLength(1);
        expect(registrations[0]?.config).toMatchObject({
            annotations: {
                readOnlyHint: true,
                destructiveHint: false,
                idempotentHint: true,
                openWorldHint: false,
            },
            _meta: {
                ui: { visibility: ["model"] },
                [RISK_META_KEY]: "read",
                [CONFIRMATION_META_KEY]: "none",
            },
        });
        expect(registrations[0]?.config.outputSchema).toBeDefined();

        if (false) {
            // @ts-expect-error guarded names cannot be registered by defineTool
            const invalidUnguardedName: Parameters<typeof defineTool>[1] = "clockify_tags_delete";
            void invalidUnguardedName;
        }
    });

    it("derives routine-write metadata and preserves controlled idempotency", () => {
        const { server, registrations } = captureServer();

        defineTool(
            server,
            "clockify_tags_update",
            {
                title: "Update tag",
                description: "Update one tag in the pinned Clockify workspace.",
                idempotent: true,
            },
            async () => successResult("clockify_tags_update", { updated: true }),
        );

        expect(registrations[0]?.config).toMatchObject({
            annotations: {
                readOnlyHint: false,
                destructiveHint: false,
                idempotentHint: true,
                openWorldHint: false,
            },
            _meta: {
                ui: { visibility: ["model"] },
                [RISK_META_KEY]: "routine_write",
                [CONFIRMATION_META_KEY]: "none",
            },
        });
    });

    it("preserves explicit canonical App metadata and records the public SDK handle", () => {
        const { server, registrations } = captureServer();

        defineTool(
            server,
            "clockify_reports_summary",
            {
                title: "Summary report",
                description: "Render a summary report.",
                _meta: {
                    ui: {
                        visibility: ["model", "app"],
                        resourceUri: "ui://clockify115/reports-dashboard",
                    },
                },
            },
            async () => successResult("clockify_reports_summary", {}),
        );

        expect(registrations[0]?.config._meta?.ui).toEqual({
            visibility: ["model", "app"],
            resourceUri: "ui://clockify115/reports-dashboard",
        });
        expect(registeredToolsFor(server).has("clockify_reports_summary")).toBe(true);
    });

    it("fills missing nested visibility and rejects the deprecated flat App alias", () => {
        const { server, registrations } = captureServer();
        defineTool(
            server,
            "clockify_reports_detailed",
            {
                title: "Detailed report",
                description: "Render a detailed report.",
                _meta: { ui: { resourceUri: "ui://clockify115/reports-dashboard" } },
            },
            async () => successResult("clockify_reports_detailed", {}),
        );
        expect(registrations[0]?.config._meta?.ui).toEqual({
            resourceUri: "ui://clockify115/reports-dashboard",
            visibility: ["model"],
        });

        expect(() =>
            defineTool(
                server,
                "clockify_reports_weekly",
                {
                    title: "Weekly report",
                    description: "Render a weekly report.",
                    _meta: { "ui/resourceUri": "ui://deprecated" },
                },
                async () => successResult("clockify_reports_weekly", {}),
            ),
        ).toThrow(/nested _meta\.ui\.resourceUri/);
    });

    it.each([
        ["null", null],
        ["an array", []],
        ["a string", "model"],
    ])("rejects _meta.ui when it is %s", (_label, ui) => {
        const { server } = captureServer();

        expect(() =>
            defineTool(
                server,
                "clockify_reports_attendance",
                {
                    title: "Attendance report",
                    description: "Render an attendance report.",
                    _meta: { ui },
                },
                async () => successResult("clockify_reports_attendance", {}),
            ),
        ).toThrowError(/^tool metadata _meta\.ui must be an object$/);
    });

    it.each([
        ["a non-array value", "model"],
        ["an empty array", []],
        ["an unsupported member", ["model", "host"]],
    ])("rejects App visibility with %s", (_label, visibility) => {
        const { server } = captureServer();

        expect(() =>
            defineTool(
                server,
                "clockify_reports_expense",
                {
                    title: "Expense report",
                    description: "Render an expense report.",
                    _meta: { ui: { visibility } },
                },
                async () => successResult("clockify_reports_expense", {}),
            ),
        ).toThrowError(
            /^tool metadata _meta\.ui\.visibility must contain model and\/or app$/,
        );
    });

    it("authorizes centrally without exposing transport bearer data to the closure", async () => {
        const { server, registrations } = captureServer();
        const authorize = vi.fn();
        const handler = vi.fn(async () => successResult("clockify_status", {}));
        configureToolAuthorization(server, authorize);
        defineTool(
            server,
            "clockify_status",
            { title: "Status", description: "Read status." },
            handler,
        );

        const registered = registrations[0]?.handler;
        if (!registered) throw new Error("tool was not registered");
        await registered(
            {},
            {
                http: {
                    authInfo: {
                        token: "must-not-cross-the-context-boundary",
                        clientId: "client-1",
                        scopes: ["clockify:read"],
                    },
                },
            },
        );

        expect(authorize).toHaveBeenCalledWith({ toolName: "clockify_status", risk: "read" });
        expect(JSON.stringify(authorize.mock.calls)).not.toContain("must-not-cross");
        expect(handler).toHaveBeenCalledOnce();
    });

    it("lists one envelope schema for every tool's result", async () => {
        const { server, registrations } = captureServer();
        const fresh = await freshResult();
        fresh.defineTool(
            server,
            "clockify_tags_list",
            { title: "List tags", description: "List tags." },
            async () => fresh.successResult("clockify_tags_list", []),
        );
        const published = (registrations[0]?.config.outputSchema as StandardSchemaWithJSON)["~standard"];
        const listed = published.jsonSchema;
        const envelopeSchema = {
            type: "object",
            properties: { ok: { type: "boolean" }, action: { type: "string" } },
            required: ["ok", "action"],
        };

        expect(listed.output({ target: "draft-2020-12" })).toEqual(envelopeSchema);
        expect(listed.input({ target: "draft-2020-12" })).toEqual(envelopeSchema);
        expect(await published.validate({ ok: true, action: "clockify_tags_list" })).not.toHaveProperty("issues");
        expect(await published.validate({ ok: true })).toHaveProperty("issues");
    });

    it("always loads the four entry points and nothing else", async () => {
        const { server, registrations } = captureServer();
        const fresh = await freshResult();
        const config = { title: "Fixture", description: "Registration test." };
        const handler = vi.fn();
        fresh.defineTool(server, "clockify_status", config, handler);
        fresh.defineTool(server, "clockify_tools_search", config, handler);
        fresh.defineTool(server, "clockify_tags_list", config, handler);
        fresh.defineDelegatingTool(server, "clockify_tools_read", new Map());
        fresh.defineDelegatingTool(server, "clockify_tools_write", new Map());

        expect(
            registrations
                .filter(({ config: { _meta } }) => _meta?.["anthropic/alwaysLoad"] === true)
                .map(({ name }) => name)
                .sort(),
        ).toEqual(["clockify_status", "clockify_tools_read", "clockify_tools_search", "clockify_tools_write"]);
    });

    it.each([
        ["workspaces.addLimitedUsersWithInfo", {
            title: "addLimitedUsersWithInfo", description: "POST /workspaces/{workspaceId}/limited-users",
        }],
        ["tags.list", { title: "List tags", description: "GET /workspaces/{workspaceId}/tags" }],
        ["reports.attendance", {
            title: "Generate an attendance report",
            description: "Generates an attendance report. The request accepts attendanceFilter as the only report-specific filter.",
        }],
    ])("lists %s with a title and a description", (name, texts) => {
        const { server, registrations } = captureServer();
        const { mcp } = findOperation(name)!;
        registerExactOperation(server, loadContext({}), exactOperations().get(mcp.exact)!);

        expect(registrations[0]?.config).toMatchObject(texts);
    });

    it("names every rejected field and where to read the schema", async () => {
        const { server, registrations } = captureServer();
        const handler = vi.fn();
        defineTool(
            server,
            "clockify_tags_list",
            { title: "List tags", description: "List tags.", inputSchema: { filter: z.strictObject({ page: z.number() }) } },
            handler,
        );

        const result = await registrations[0]!.handler({ filter: { page: "x" }, extra: 1 }, {});

        expect(envelope(result)).toMatchObject({
            error: {
                code: "invalid_request",
                message:
                    "Input validation error: Invalid arguments for tool clockify_tags_list: " +
                    'filter.page: Invalid input: expected number, received string, Unrecognized key: "extra"',
            },
            recovery: {
                hint: "Check the input schema for clockify_tags_list with clockify_tools_search.",
                tool: "clockify_tools_search",
                args: { query: "clockify_tags_list" },
            },
        });
        expect(handler).not.toHaveBeenCalled();
    });

    describe("the registered handle", () => {
        function registerTags() {
            const registrations: CapturedRegistration[] = [];
            const update = vi.fn();
            const server = {
                registerTool: (name: string, config: CapturedRegistration["config"], handler: Handler) => {
                    registrations.push({ name, config, handler });
                    return { enabled: true, update } as unknown as RegisteredTool;
                },
            } as unknown as McpServer;
            const handler = vi.fn(async () => successResult("clockify_tags_list", "first"));
            defineTool(
                server,
                "clockify_tags_list",
                { title: "List tags", description: "List tags.", inputSchema: { page: z.number() } },
                handler,
            );
            return {
                handle: registeredToolsFor(server).get("clockify_tags_list")!,
                call: registrations[0]!.handler,
                handler,
                update,
                wire: registrations[0]!.config.inputSchema!,
            };
        }
        const page = { page: 1 };

        it("exposes the strict schema while the protocol layer sees one that accepts anything", async () => {
            const { handle, wire } = registerTags();
            const strict = handle.inputSchema as StandardSchemaWithJSON;

            expect(await strict["~standard"].validate({ page: "x" })).toHaveProperty("issues");
            expect(await wire["~standard"].validate({ page: "x" })).toEqual({ value: { page: "x" } });
            expect(wire["~standard"].jsonSchema.input({ target: "draft-2020-12" })).toEqual(
                strict["~standard"].jsonSchema.input({ target: "draft-2020-12" }),
            );
            expect(handle.enabled).toBe(true);
        });

        it("forwards metadata and keeps the callback, schema and name it was not given", async () => {
            const { handle, call, handler, update } = registerTags();

            handle.update({ title: "Tags" });

            expect(update).toHaveBeenCalledExactlyOnceWith({ title: "Tags" });
            expect(envelope(await call(page, {}))).toMatchObject({ data: "first" });
            expect(handler).toHaveBeenCalledOnce();
            expect(envelope(await call({}, {}))).toMatchObject({
                error: { message: expect.stringContaining("Invalid arguments for tool clockify_tags_list: ") as string },
            });
        });

        it("parses with a replacement schema and reports any standard issue path", async () => {
            const { handle, call, update } = registerTags();
            const issues = [
                { message: "must be lower case", path: ["filter", { key: "name" }] },
                { message: "must not be empty" },
            ];
            const paramsSchema = {
                "~standard": { version: 1, vendor: "test", validate: () => ({ issues }), jsonSchema: {} },
            };

            handle.update({ paramsSchema: paramsSchema as never });

            expect(handle.inputSchema).toBe(paramsSchema);
            expect(update.mock.calls[0]?.[0]).toMatchObject({
                paramsSchema: { "~standard": { version: 1, vendor: "test" } },
            });
            expect(envelope(await call(page, {}))).toMatchObject({
                error: {
                    message:
                        "Input validation error: Invalid arguments for tool clockify_tags_list: " +
                        "filter.name: must be lower case, must not be empty",
                },
            });
        });

        it("reports rejected input under a new name", async () => {
            const { handle, call, update } = registerTags();

            handle.update({ name: "clockify_tags_find" });

            expect(update).toHaveBeenCalledExactlyOnceWith({ name: "clockify_tags_find" });
            expect(envelope(await call({}, {}))).toMatchObject({
                action: "clockify_tags_find",
                recovery: { args: { query: "clockify_tags_find" } },
            });
        });
    });

    it("maps a central authorization denial to the existing permission receipt", async () => {
        const { server, registrations } = captureServer();
        const handler = vi.fn(async () => successResult("clockify_status", {}));
        configureToolAuthorization(server, async () => {
            throw new ToolAuthorizationError();
        });
        defineTool(
            server,
            "clockify_status",
            { title: "Status", description: "Read status." },
            handler,
        );

        const registered = registrations[0]?.handler;
        if (!registered) throw new Error("tool was not registered");
        const result = await registered({}, {});

        expect(envelope(result)).toMatchObject({
            ok: false,
            error: { code: "auth_or_permission" },
        });
        expect(handler).not.toHaveBeenCalled();
    });
});

describe("defineGuardedTool", () => {
    it.each(["dry_run", "confirm_token"] as const)(
        "rejects a tool-owned %s guard control before registration",
        (reservedControl) => {
            const { server, registrations } = captureServer();

            expect(() =>
                defineGuardedTool(
                    server,
                    context(),
                    "clockify_tags_delete",
                    {
                        title: "Delete tag",
                        description: "Permanently delete one tag.",
                        inputSchema: {
                            tagId: z.string(),
                            [reservedControl]: z.string().optional(),
                        },
                    },
                    {
                        preview: async () => ({ id: "tag-1" }),
                        execute: async () => successResult("clockify_tags_delete", null),
                    },
                ),
            ).toThrow("clockify_tags_delete guard controls are owned by defineGuardedTool");
            expect(registrations).toHaveLength(0);
        },
    );

    function registerGuarded(store = new ConfirmationTokenStore()) {
        const { server, registrations } = captureServer();
        const preview = vi.fn(async (args: { tagId: string }) => ({
            action: "delete",
            entity: "tag",
            id: args.tagId,
            nested: { preserved: "original" },
            omitted: undefined,
        }));
        const execute = vi.fn(async (storedPreview: Record<string, unknown>, _extra: unknown) =>
            successResult("clockify_tags_delete", { storedPreview }),
        );
        defineGuardedTool(
            server,
            context(store),
            "clockify_tags_delete",
            {
                title: "Delete tag",
                description: "Permanently delete one tag from the pinned workspace.",
                inputSchema: { tagId: z.string().min(1) },
            },
            { preview, execute },
        );
        const registration = registrations[0];
        if (!registration) throw new Error("guarded tool was not registered");
        return { registration, preview, execute };
    }

    it("derives guarded metadata and adds both control fields to the runtime schema", () => {
        const { registration } = registerGuarded();

        expect(registration.config).toMatchObject({
            annotations: {
                readOnlyHint: false,
                destructiveHint: true,
                idempotentHint: false,
                openWorldHint: false,
            },
            _meta: {
                ui: { visibility: ["model"] },
                [RISK_META_KEY]: "destructive",
                [CONFIRMATION_META_KEY]: "preview_token",
            },
        });
        const inputSchema = registration.config.inputSchema!["~standard"].jsonSchema.input({ target: "draft-2020-12" });
        expect(Object.keys(inputSchema.properties ?? {}).sort()).toEqual([
            "confirm_token",
            "dry_run",
            "tagId",
        ]);
        expect(inputSchema.additionalProperties).toBe(false);

        if (false) {
            // @ts-expect-error unguarded names cannot be registered by defineGuardedTool
            const invalidGuardedName: Parameters<typeof defineGuardedTool>[2] =
                "clockify_tags_create";
            void invalidGuardedName;
        }
    });

    it("returns confirmation-required without invoking preview or execute when controls are absent", async () => {
        const { registration, preview, execute } = registerGuarded();

        const result = await registration.handler({ tagId: "tag-1" }, {});

        expect(result.isError).toBe(true);
        expect(envelope(result)).toMatchObject({
            ok: false,
            error: { code: "invalid_request" },
            recovery: { args: { tagId: "tag-1", dry_run: true } },
        });
        expect(preview).not.toHaveBeenCalled();
        expect(execute).not.toHaveBeenCalled();
    });

    it("does not resolve workspace for bare or conflicting control calls", async () => {
        const { server, registrations } = captureServer();
        const workspaceAccess = vi.fn((): never => {
            throw new Error("workspace must not be accessed");
        });
        const preview = vi.fn(async () => ({ action: "delete" }));
        const execute = vi.fn(async () => successResult("clockify_tags_delete", null));
        const missingContext = {
            client: {} as Context["client"],
            get workspaceId(): string {
                return workspaceAccess();
            },
            confirmationTokens: new ConfirmationTokenStore(),
        } as Context;
        defineGuardedTool(
            server,
            missingContext,
            "clockify_tags_delete",
            {
                title: "Delete tag",
                description: "Permanently delete one tag.",
                inputSchema: { tagId: z.string() },
            },
            { preview, execute },
        );
        const handler = registrations[0]?.handler;
        if (!handler) throw new Error("guarded tool was not registered");

        const bare = await handler({ tagId: "tag-1" }, {});
        const conflicting = await handler(
            { tagId: "tag-1", dry_run: false, confirm_token: "token" },
            {},
        );

        expect(envelope(bare)).toMatchObject({
            error: { code: "invalid_request" },
            recovery: { args: { tagId: "tag-1", dry_run: true } },
        });
        expect(envelope(conflicting)).toMatchObject({ error: { code: "invalid_request" } });
        expect(workspaceAccess).not.toHaveBeenCalled();
        expect(preview).not.toHaveBeenCalled();
        expect(execute).not.toHaveBeenCalled();
    });

    it("treats dry_run:false without a token as bare confirmation-required", async () => {
        const { registration, preview, execute } = registerGuarded();

        const result = await registration.handler({ tagId: "tag-1", dry_run: false }, {});

        expect(result.isError).toBe(true);
        expect(envelope(result)).toMatchObject({ error: { code: "invalid_request" } });
        expect(preview).not.toHaveBeenCalled();
        expect(execute).not.toHaveBeenCalled();
    });

    it("rejects presence of both controls before preview or execute, even when dry_run is false", async () => {
        const { registration, preview, execute } = registerGuarded();

        const result = await registration.handler(
            { tagId: "tag-1", dry_run: false, confirm_token: "token" },
            {},
        );

        expect(result.isError).toBe(true);
        expect(envelope(result)).toMatchObject({
            ok: false,
            error: { code: "invalid_request" },
        });
        expect(preview).not.toHaveBeenCalled();
        expect(execute).not.toHaveBeenCalled();
    });

    it("treats a blank token as no token", async () => {
        const { registration, execute } = registerGuarded();

        const result = await registration.handler({ tagId: "tag-1", confirm_token: "   " }, {});

        expect(envelope(result)).toMatchObject({
            error: { message: "dry_run confirmation required before executing this tool" },
        });
        expect(execute).not.toHaveBeenCalled();
    });

    it("names the pinned workspace in a preview and accepts its token with surrounding space", async () => {
        const { registration, execute } = registerGuarded();
        const previewed = envelope(await registration.handler({ tagId: "tag-1", dry_run: true }, {}));

        expect(previewed).toMatchObject({
            entity: "confirmation",
            ids: { workspaceId: "000000000000000000000900" },
            meta: { workspaceId: "000000000000000000000900" },
        });

        const { confirm_token: token } = previewed.data as { confirm_token: string };
        await registration.handler({ tagId: "tag-1", confirm_token: ` ${token}\n` }, {});

        expect(execute).toHaveBeenCalledOnce();
    });

    it("previews without members the caller left undefined", async () => {
        const { server, registrations } = captureServer();
        const preview = vi.fn(async () => ({ id: "tag-1" }));
        defineGuardedTool(
            server,
            context(),
            "clockify_tags_delete",
            {
                title: "Delete tag",
                description: "Permanently delete one tag.",
                inputSchema: { tagId: z.string(), note: z.string().optional() },
            },
            { preview, execute: vi.fn() },
        );

        await registrations[0]!.handler({ tagId: "tag-1", note: undefined, dry_run: true }, {});

        expect((preview.mock.calls as unknown[][])[0]?.[0]).toStrictEqual({ tagId: "tag-1" });
    });

    it("previews once on dry-run, stores a canonical clone, and executes that exact stored value", async () => {
        const { registration, preview, execute } = registerGuarded();
        const first = await registration.handler({ tagId: "tag-1", dry_run: true }, {});
        const firstEnvelope = envelope(first);
        const data = firstEnvelope.data as {
            confirm_token: string;
            preview: { nested: { preserved: string } };
        };
        data.preview.nested.preserved = "mutated receipt";

        expect(preview).toHaveBeenCalledWith({ tagId: "tag-1" }, {});

        const confirmed = await registration.handler(
            { tagId: "tag-1", confirm_token: data.confirm_token },
            {},
        );

        expect(preview).toHaveBeenCalledTimes(1);
        expect(execute).toHaveBeenCalledTimes(1);
        expect(execute.mock.calls[0]?.[0]).toEqual({
            action: "delete",
            entity: "tag",
            id: "tag-1",
            nested: { preserved: "original" },
        });
        expect(execute.mock.calls[0]?.[1]).toEqual({});
        expect(execute.mock.calls[0]).toHaveLength(2);
        expect(envelope(confirmed)).toMatchObject({ ok: true });
    });

    it("rejects an expired stored preview before execute", async () => {
        const clock = { now: 1_000 };
        const store = new ConfirmationTokenStore({ ttlMs: 100, now: () => clock.now });
        const { registration, execute } = registerGuarded(store);
        const dryRun = envelope(await registration.handler({ tagId: "tag-1", dry_run: true }, {}));
        const token = (dryRun.data as { confirm_token: string }).confirm_token;
        clock.now += 100;

        const expired = await registration.handler({ tagId: "tag-1", confirm_token: token }, {});

        expect(expired.isError).toBe(true);
        expect(envelope(expired)).toMatchObject({ error: { code: "invalid_request" } });
        expect(execute).not.toHaveBeenCalled();
    });

    it("does not issue a token when preview validation rejects", async () => {
        const store = new ConfirmationTokenStore();
        const issue = vi.spyOn(store, "issue");
        const { server, registrations } = captureServer();
        const execute = vi.fn(async () => successResult("clockify_tags_delete", null));
        defineGuardedTool(
            server,
            context(store),
            "clockify_tags_delete",
            {
                title: "Delete tag",
                description: "Permanently delete one tag.",
                inputSchema: { tagId: z.string() },
            },
            {
                preview: async () => {
                    throw new Error("tag could not be resolved");
                },
                execute,
            },
        );
        const handler = registrations[0]?.handler;
        if (!handler) throw new Error("guarded tool was not registered");

        const rejected = await handler({ tagId: "missing", dry_run: true }, {});

        expect(rejected.isError).toBe(true);
        expect(issue).not.toHaveBeenCalled();
        expect(execute).not.toHaveBeenCalled();
    });

    it("passes through a clarification preview without issuing a token", async () => {
        const store = new ConfirmationTokenStore();
        const issue = vi.spyOn(store, "issue");
        const { server, registrations } = captureServer();
        const clarification = successResult("clockify_tags_delete", null, undefined, {
            clarification: { question: "Which tag?" },
        });
        const execute = vi.fn(async () => successResult("clockify_tags_delete", null));
        defineGuardedTool(
            server,
            context(store),
            "clockify_tags_delete",
            {
                title: "Delete tag",
                description: "Permanently delete one tag.",
                inputSchema: { tagId: z.string() },
            },
            { preview: async () => clarification, execute },
        );
        const handler = registrations[0]?.handler;
        if (!handler) throw new Error("guarded tool was not registered");

        const result = await handler({ tagId: "ambiguous", dry_run: true }, {});

        expect(result).toBe(clarification);
        expect(issue).not.toHaveBeenCalled();
        expect(execute).not.toHaveBeenCalled();
    });

    it("binds tokens to business arguments and consumes a mismatched token", async () => {
        const { registration, preview, execute } = registerGuarded();
        const dryRun = envelope(await registration.handler({ tagId: "tag-1", dry_run: true }, {}));
        const token = (dryRun.data as { confirm_token: string }).confirm_token;

        const mismatch = await registration.handler({ tagId: "tag-2", confirm_token: token }, {});
        const replay = await registration.handler({ tagId: "tag-1", confirm_token: token }, {});

        expect(mismatch.isError).toBe(true);
        expect(replay.isError).toBe(true);
        expect(preview).toHaveBeenCalledTimes(1);
        expect(execute).not.toHaveBeenCalled();
    });

    it("does not restore a consumed token when execute fails", async () => {
        const { server, registrations } = captureServer();
        const execute = vi.fn(async () => {
            throw new Error("mutation failed");
        });
        defineGuardedTool(
            server,
            context(),
            "clockify_tags_delete",
            {
                title: "Delete tag",
                description: "Permanently delete one tag.",
                inputSchema: { tagId: z.string() },
            },
            { preview: async () => ({ id: "tag-1" }), execute },
        );
        const handler = registrations[0]?.handler;
        if (!handler) throw new Error("guarded tool was not registered");
        const dryRun = envelope(await handler({ tagId: "tag-1", dry_run: true }, {}));
        const token = (dryRun.data as { confirm_token: string }).confirm_token;

        const failed = await handler({ tagId: "tag-1", confirm_token: token }, {});
        const replay = await handler({ tagId: "tag-1", confirm_token: token }, {});

        expect(failed.isError).toBe(true);
        expect(replay.isError).toBe(true);
        expect(execute).toHaveBeenCalledTimes(1);
    });
});

describe("defineDelegatingTool", () => {
    function executor(
        name: "clockify_tools_read" | "clockify_tools_write",
        targets: Record<string, CallToolResult> = {},
    ) {
        const { server, registrations } = captureServer();
        const calls: unknown[] = [];
        defineDelegatingTool(
            server,
            name,
            new Map(
                Object.entries(targets).map(([tool, result]) => [
                    tool,
                    {
                        inputSchema: {},
                        executor: async (args: unknown) => {
                            calls.push(args);
                            return result;
                        },
                    } as unknown as RegisteredTool,
                ]),
            ),
        );
        return { registration: registrations[0]!, calls };
    }

    it.each([
        ["clockify_tools_read", "Call a read-only target returned by search."],
        [
            "clockify_tools_write",
            "Call a write target returned by search. Pass guard controls inside arguments.",
        ],
    ] as const)("describes %s and lists open arguments", (name, description) => {
        const { registration } = executor(name);

        expect(registration.config).toMatchObject({ description });
        expect(
            registration.config.inputSchema!["~standard"].jsonSchema.input({ target: "draft-2020-12" }).properties,
        ).toMatchObject({ arguments: { type: "object", additionalProperties: true } });
    });

    it("points an unknown target at search", async () => {
        const { registration } = executor("clockify_tools_read");

        expect(envelope(await registration.handler({ tool: "clockify_unknown" }, {}))).toMatchObject({
            error: { code: "invalid_request", message: "Unknown tool clockify_unknown" },
            recovery: { tool: "clockify_tools_search", hint: "Search for a target tool." },
        });
    });

    it.each([
        ["clockify_tools_read", "clockify_tags_delete", "clockify_tools_write"],
        ["clockify_tools_write", "clockify_tags_list", "clockify_tools_read"],
    ] as const)("sends a %s call for %s to %s", async (name, tool, entryPoint) => {
        const { registration, calls } = executor(name, { [tool]: successResult(tool, {}) });
        const rejected = async (args: Record<string, unknown>) =>
            envelope(await registration.handler({ tool, ...args }, {}));

        expect(await rejected({ arguments: { tagId: "tag-1" } })).toMatchObject({
            error: { code: "invalid_request", message: `${tool} must be called through ${entryPoint}` },
            recovery: {
                tool: entryPoint,
                args: { tool, arguments: { tagId: "tag-1" } },
                hint: `Use ${entryPoint} for this target.`,
            },
        });
        expect((await rejected({})).recovery).toMatchObject({ args: { tool, arguments: {} } });
        expect(calls).toEqual([]);
    });

    it.each([
        ["clockify_tags_list", "clockify_tools_read"],
        ["clockify_tags_create", "clockify_tools_write"],
    ] as const)("routes a suggested %s call through %s", async (suggested, entryPoint) => {
        const { server, registrations } = captureServer();
        const target = {
            inputSchema: {},
            executor: async () =>
                successResult("clockify_status", {}, undefined, {
                    next: [{ tool: suggested, reason: "Continue." }],
                }),
        } as unknown as RegisteredTool;
        defineDelegatingTool(server, "clockify_tools_read", new Map([["clockify_status", target]]));

        expect(envelope(await registrations[0]!.handler({ tool: "clockify_status" }, {})).next).toEqual([
            { tool: entryPoint, args: { tool: suggested, arguments: {} }, reason: "Continue." },
        ]);
    });
});
