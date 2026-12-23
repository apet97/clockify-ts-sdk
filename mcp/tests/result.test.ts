import { ClockifyApiError, ClockifyApiTimeoutError } from "@apet97/clockify115-sdk";
import { ClockifyConnectionError, ConflictError } from "@apet97/clockify115-sdk/errors";
import type { McpServer } from "@modelcontextprotocol/server";
import type { CallToolResult } from "@modelcontextprotocol/server";
import { describe, expect, it } from "vitest";

import { MissingCredentialsError } from "../src/client.js";
import { MCP_RESULT_OUTPUT_SCHEMA } from "../src/output-schema.js";
import {
    AcknowledgedWriteError,
    PartialWorkflowError,
    createdRefs,
    defineTool,
    deleteAfterUpdateError,
    dispatchedWrite,
    errorCodeForError,
    errorResult,
    isCallToolResult,
    successResult,
    type ToolHandler,
    writeReceipt,
} from "../src/result.js";
import { ToolAuthorizationError } from "../src/tool-authorization.js";

describe("successResult", () => {
    it("wraps the payload in {ok:true, action, data}", () => {
        const out = successResult("clockify_status", { user: "alice" });
        expect(out.isError).toBeUndefined();
        expect(out.content[0]).toMatchObject({ type: "text" });
        const text = (out.content[0] as { type: string; text: string }).text;
        expect(JSON.parse(text)).toEqual({
            ok: true,
            action: "clockify_status",
            data: { user: "alice" },
        });
        expect(out.structuredContent).toEqual({
            ok: true,
            action: "clockify_status",
            data: { user: "alice" },
        });
    });

    it("carries write receipts for string and named entity references", () => {
        const stringRef = successResult(
            "clockify_tags_delete",
            { deleted: true },
            undefined,
            writeReceipt("deleted", "tag", "tag-1"),
        );
        const namedRef = successResult(
            "clockify_tags_create",
            { id: "tag-2" },
            undefined,
            writeReceipt("created", "tag", { id: "tag-2", name: "Release" }),
        );

        expect(JSON.parse((stringRef.content[0] as { text: string }).text).changed).toEqual({
            deleted: [{ type: "tag", id: "tag-1" }],
        });
        expect(JSON.parse((namedRef.content[0] as { text: string }).text).changed).toEqual({
            created: [{ type: "tag", id: "tag-2", name: "Release" }],
        });
    });

    it("does not invent an empty entity id when a write response has none", () => {
        const out = successResult(
            "clockify_users_invite",
            { invited: true },
            undefined,
            writeReceipt("created", "workspace_member", { name: "person@example.com" }),
        );
        const parsed = JSON.parse((out.content[0] as { text: string }).text);

        expect(parsed.entity).toBe("workspace_member");
        expect(parsed).not.toHaveProperty("changed");
    });

    it("drops unusable direct change references and preserves valid references", () => {
        const out = successResult("clockify_log_work", { created: true }, undefined, {
            changed: {
                created: [
                    { type: "entry", id: "" },
                    { type: "entry", id: "   " },
                    { type: "entry", id: "entry-1", name: "Valid" },
                ],
                updated: [{ type: "entry", id: "\t" }],
            },
        });
        const parsed = JSON.parse((out.content[0] as { text: string }).text);

        expect(parsed.changed).toEqual({
            created: [{ type: "entry", id: "entry-1", name: "Valid" }],
        });
    });

    it("rejects unusable changed ids at the output-schema boundary", () => {
        const base = { ok: true, action: "clockify_log_work", data: null };
        expect(
            MCP_RESULT_OUTPUT_SCHEMA.safeParse({
                ...base,
                changed: { created: [{ type: "entry", id: "   " }] },
            }).success,
        ).toBe(false);
        expect(
            MCP_RESULT_OUTPUT_SCHEMA.safeParse({
                ...base,
                changed: { created: [{ type: "entry", id: "entry-1" }] },
            }).success,
        ).toBe(true);
    });

    it("includes meta when non-empty", () => {
        const out = successResult("clockify_projects_list", [], { count: 0, hasMore: false });
        const parsed = JSON.parse((out.content[0] as { text: string }).text);
        expect(parsed.meta).toEqual({ count: 0, hasMore: false });
    });

    it("names the unit of each rate in a project, a list of tasks, the members of a project and the entries of an approval request", () => {
        const rate = { hourlyRate: { amount: 5000, currency: "USD" } };
        const units = { amountUnit: "minor", rateUnit: "minor units (cents) per hour" };
        const meta = (data: unknown, given?: Record<string, unknown>) => successResult("x", data, given).structuredContent.meta;
        expect(meta({ id: "p", ...rate })).toEqual(units);
        expect(meta([{ id: "t" }, { id: "u", costRate: { amount: 0 } }], { count: 2 })).toEqual({ count: 2, ...units });
        expect(meta({ memberships: [{ hourlyRate: null }, rate] })).toEqual(units);
        expect(meta([{ entries: [rate] }])).toEqual(units);
        expect(meta({ hourlyRate: null }, { count: 1 })).toEqual({ count: 1 });
        expect(meta(rate, { amountUnit: "minor" })).toEqual({ amountUnit: "minor" });
    });

    it("omits meta when empty", () => {
        const out = successResult("clockify_status", { user: "alice" }, {});
        const parsed = JSON.parse((out.content[0] as { text: string }).text);
        expect(parsed).not.toHaveProperty("meta");
    });

    it("carries a clarification receipt for an ambiguous name", () => {
        const out = successResult("clockify_log_work", null, undefined, {
            clarification: {
                question: 'More than one active project is named "Website". Which one?',
                field: "project",
                candidates: [
                    { type: "project", id: "p1", name: "Website" },
                    { type: "project", id: "p2", name: "Website (archived)" },
                ],
            },
        });
        const parsed = JSON.parse((out.content[0] as { text: string }).text);
        expect(parsed.clarification).toEqual({
            question: 'More than one active project is named "Website". Which one?',
            field: "project",
            candidates: [
                { type: "project", id: "p1", name: "Website" },
                { type: "project", id: "p2", name: "Website (archived)" },
            ],
        });
        expect(out.structuredContent).toEqual(parsed);
    });

    it("strips blank / whitespace-only ids and keeps the real ones", () => {
        const out = successResult("clockify_status", { ok: true }, undefined, {
            ids: { good: "p1", blank: "   ", empty: "" },
        });
        const parsed = JSON.parse((out.content[0] as { text: string }).text);
        expect(parsed.ids).toEqual({ good: "p1" });
    });

    it("omits the ids property entirely when every id is blank", () => {
        const out = successResult("clockify_status", { ok: true }, undefined, {
            ids: { blank: "   ", empty: "" },
        });
        const parsed = JSON.parse((out.content[0] as { text: string }).text);
        expect(parsed).not.toHaveProperty("ids");
    });

    it("can carry workflow IDs, change sets, warnings, and next actions", () => {
        const out = successResult(
            "clockify_create_work_package",
            { project: { id: "p1", name: "Launch" } },
            { workspaceId: "ws-1" },
            {
                entity: "work_package",
                ids: { projectId: "p1" },
                changed: { created: [{ type: "project", id: "p1", name: "Launch" }] },
                warnings: [{ code: "partial", message: "Tag was reused." }],
                next: [
                    {
                        tool: "clockify_log_work",
                        args: { project_id: "p1" },
                        reason: "Log finished work against this package.",
                    },
                ],
            },
        );
        const parsed = JSON.parse((out.content[0] as { text: string }).text);
        expect(parsed).toMatchObject({
            ok: true,
            action: "clockify_create_work_package",
            entity: "work_package",
            ids: { projectId: "p1" },
            changed: { created: [{ type: "project", id: "p1", name: "Launch" }] },
            warnings: [{ code: "partial", message: "Tag was reused." }],
            next: [{ tool: "clockify_log_work", args: { project_id: "p1" } }],
        });
        expect(out.structuredContent).toEqual(parsed);
    });
});

describe("errorResult", () => {
    it("sets isError + maps statusCode to a stable code", () => {
        const err = Object.assign(new Error("Not Found"), { statusCode: 404 });
        const out = errorResult("clockify_entries_list", err, "Try a different ID.");
        expect(out.isError).toBe(true);
        expect(out.content[0]).toMatchObject({ type: "text" });
        const parsed = JSON.parse((out.content[0] as { text: string }).text);
        expect(parsed).toMatchObject({
            ok: false,
            action: "clockify_entries_list",
            error: { code: "not_found", message: "Not Found" },
            recovery: { hint: "Try a different ID." },
        });
    });

    it("maps a real SDK 402 ConflictError to feature_unavailable", () => {
        const out = errorResult(
            "clockify_invoices_create",
            new ConflictError({ statusCode: 402, message: "Plan upgrade required" }),
        );

        expect(JSON.parse((out.content[0] as { text: string }).text).error).toMatchObject({
            code: "feature_unavailable",
        });
    });

    it("maps 401/403 to auth_or_permission, 429 to rate_limited", () => {
        const out401 = errorResult("x", Object.assign(new Error("nope"), { statusCode: 401 }));
        const out429 = errorResult("x", Object.assign(new Error("slow"), { statusCode: 429 }));
        expect(JSON.parse((out401.content[0] as { text: string }).text).error.code).toBe(
            "auth_or_permission",
        );
        expect(JSON.parse((out429.content[0] as { text: string }).text).error.code).toBe(
            "rate_limited",
        );
    });

    it("preserves the HTTP status and Clockify's numeric body code on error", () => {
        const out = errorResult(
            "clockify_entries_log",
            new ClockifyApiError({
                statusCode: 403,
                body: { message: "Manual time tracking disabled", code: 4030 },
            }),
        );
        const parsed = JSON.parse((out.content[0] as { text: string }).text);
        expect(parsed.error).toMatchObject({ code: "manual_time_tracking_disabled", status: 403, serverCode: 4030 });
        expect(out.structuredContent).toEqual(parsed);
        expect(MCP_RESULT_OUTPUT_SCHEMA.safeParse(parsed).success).toBe(true);
    });

    it("says entry_approved only for Clockify's 403 code 4005, not for the same words without that code", () => {
        const code = (body: unknown) =>
            JSON.parse((errorResult("clockify_entries_update", new ClockifyApiError({ statusCode: 403, body })).content[0] as { text: string }).text)
                .error.code;
        expect(code({ code: 4005, message: "Can't edit approved time entry." })).toBe("entry_approved");
        expect(code({ message: "Can't edit approved time entry." })).toBe("auth_or_permission");
        expect(code({ code: 501, message: "Can't edit approved time entry." })).toBe("auth_or_permission");
    });

    it("omits status and serverCode when the failure has neither", () => {
        const parsed = JSON.parse(
            (errorResult("x", new Error("webhook URL must use HTTPS")).content[0] as { text: string }).text,
        );
        expect(parsed.error).toEqual({ code: "invalid_request", message: "webhook URL must use HTTPS" });
        const statusOnly = JSON.parse(
            (
                errorResult("x", new ClockifyApiError({ statusCode: 500, body: { code: "mock_error" } }))
                    .content[0] as { text: string }
            ).text,
        );
        expect(statusOnly.error.status).toBe(500);
        expect(statusOnly.error).not.toHaveProperty("serverCode");
    });

    it("falls back to 'error' for unknown shapes", () => {
        const out = errorResult("x", "string error");
        const parsed = JSON.parse((out.content[0] as { text: string }).text);
        expect(parsed.error).toEqual({ code: "error", message: "string error" });
    });

    it("maps confirmation-token failures to invalid_request", () => {
        const out = errorResult(
            "clockify_setup_webhook",
            new Error("confirmation token does not match this tool call"),
        );
        const parsed = JSON.parse((out.content[0] as { text: string }).text);
        expect(parsed.error).toEqual({
            code: "invalid_request",
            message: "confirmation token does not match this tool call",
        });
    });

    it("maps local validation failures to invalid_request", () => {
        const out = errorResult("clockify_setup_webhook", new Error("webhook URL must use HTTPS"));
        const parsed = JSON.parse((out.content[0] as { text: string }).text);
        expect(parsed.error).toEqual({
            code: "invalid_request",
            message: "webhook URL must use HTTPS",
        });
    });

    it("classifies a connection error (statusCode null) as connection_error even when the message says 'workspace'", () => {
        const err = new ClockifyConnectionError({
            message: "request to workspace API failed",
            cause: new Error("ENOTFOUND"),
        });
        const out = errorResult("clockify_status", err);
        const parsed = JSON.parse((out.content[0] as { text: string }).text);
        expect(parsed.error.code).toBe("connection_error");
        expect(parsed.recovery.retryable).toBe(true);
    });

    it("accepts structured recovery guidance", () => {
        const out = errorResult("clockify_log_work", new Error("project is required"), {
            hint: "List projects, then retry with project_id.",
            tool: "clockify_projects_list",
            args: { pageSize: 20 },
            retryable: true,
        });
        const parsed = JSON.parse((out.content[0] as { text: string }).text);
        expect(parsed.recovery).toEqual({
            hint: "List projects, then retry with project_id.",
            tool: "clockify_projects_list",
            args: { pageSize: 20 },
            retryable: true,
        });
        expect(out.structuredContent).toEqual(parsed);
    });

    it("calls a RecoveryResolver with (err, code) and uses its returned hint", () => {
        const seen: Array<{ err: unknown; code: string }> = [];
        const err = Object.assign(new Error("Unauthorized"), { statusCode: 401 });
        const out = errorResult("clockify_status", err, (e, code) => {
            seen.push({ err: e, code });
            return { hint: "regenerate the key", retryable: false };
        });
        expect(seen).toHaveLength(1);
        expect(seen[0]!.err).toBe(err);
        expect(seen[0]!.code).toBe("auth_or_permission");
        const parsed = JSON.parse((out.content[0] as { text: string }).text);
        expect(parsed.recovery).toEqual({ hint: "regenerate the key", retryable: false });
    });

    it("maps a MissingCredentialsError to a setup_required envelope", () => {
        const out = errorResult(
            "clockify_status",
            new MissingCredentialsError(["CLOCKIFY_API_KEY"]),
        );
        expect(out.isError).toBe(true);
        const parsed = JSON.parse((out.content as Array<{ text: string }>)[0]!.text);
        expect(parsed.ok).toBe(false);
        expect(parsed.error.code).toBe("setup_required");
        expect(parsed.error.message).toMatch(/CLOCKIFY_API_KEY is not set/);
        expect(parsed.recovery.retryable).toBe(false);
    });

    it("wraps a resolver that returns a bare string into {hint}", () => {
        const out = errorResult(
            "x",
            Object.assign(new Error("nope"), { statusCode: 404 }),
            (_e, code) => `code is ${code}`,
        );
        const parsed = JSON.parse((out.content[0] as { text: string }).text);
        expect(parsed.recovery).toEqual({ hint: "code is not_found", retryable: false });
    });

    it("fills retryable from the registry when a supplied recovery omits it", () => {
        const out = errorResult(
            "clockify_log_work",
            Object.assign(new Error("too many requests"), { statusCode: 429 }),
            { hint: "Check entry, project, task, tag, and time fields.", tool: "clockify_review_day" },
        );
        const parsed = JSON.parse((out.content[0] as { text: string }).text);
        expect(parsed.error.code).toBe("rate_limited");
        expect(parsed.recovery).toEqual({
            hint: "Check entry, project, task, tag, and time fields.",
            tool: "clockify_review_day",
            retryable: true,
        });
    });

    it("keeps an explicitly supplied retryable:false over the registry default", () => {
        const out = errorResult(
            "clockify_status",
            Object.assign(new Error("too many requests"), { statusCode: 429 }),
            { hint: "do not retry", retryable: false },
        );
        const parsed = JSON.parse((out.content[0] as { text: string }).text);
        expect(parsed.recovery).toEqual({ hint: "do not retry", retryable: false });
    });
});

describe("errorCodeForError", () => {
    it("classifies central tool authorization failures without parsing their message", () => {
        expect(
            errorCodeForError(
                new ToolAuthorizationError(
                    "this tool requires clockify:admin and a matching database grant",
                ),
            ),
        ).toBe("auth_or_permission");
    });

    it("classifies AbortError by name even when its message is arbitrary", () => {
        expect(errorCodeForError(Object.assign(new Error("stop now"), { name: "AbortError" }))).toBe(
            "aborted",
        );
    });

    it("derives the stable code with errorResult's precedence", () => {
        expect(errorCodeForError(Object.assign(new Error("x"), { statusCode: 403 }))).toBe(
            "auth_or_permission",
        );
        expect(errorCodeForError("plain string")).toBe("error");
    });

    it.each([
        [402, "feature_unavailable"], [404, "not_found"], [405, "error"], [429, "rate_limited"], [502, "clockify_upstream_error"],
    ])("names HTTP %i %s", (statusCode, code) => {
        expect(errorCodeForError(new ClockifyApiError({ statusCode, message: "x" }))).toBe(code);
    });

    it("calls a timeout a connection error, as the SDK does", () => {
        expect(errorCodeForError(new ClockifyApiTimeoutError("Timeout exceeded"))).toBe("connection_error");
    });
});

describe("defineTool", () => {
    const toolName = "clockify_status" as const;
    type Handler = (
        args: Record<string, unknown>,
        extra: unknown,
    ) => CallToolResult | Promise<CallToolResult>;
    function register(handler: ToolHandler, recovery?: string): Handler {
        let captured: Handler | undefined;
        const fakeServer = {
            registerTool: (_name: string, _config: unknown, cb: Handler) => {
                captured = cb;
                return { executor: cb };
            },
        } as unknown as McpServer;
        defineTool(
            fakeServer,
            toolName,
            { title: "Test", description: "Test tool envelope." },
            handler,
            recovery,
        );
        if (!captured) throw new Error("registerTool was not called");
        return captured;
    }

    it("passes a successful handler result through unchanged", async () => {
        const run = register(async () => successResult(toolName, { ran: true }));
        const out = await run({}, {});
        expect(out.isError).toBeUndefined();
        expect(JSON.parse((out.content[0] as { text: string }).text)).toMatchObject({
            ok: true,
            action: toolName,
            data: { ran: true },
        });
    });

    it("converts a thrown error into an errorResult envelope with the optional recovery", async () => {
        const run = register(async () => {
            throw Object.assign(new Error("Not Found"), { statusCode: 404 });
        }, "Check the id.");
        const out = await run({}, {});
        expect(out.isError).toBe(true);
        expect(JSON.parse((out.content[0] as { text: string }).text)).toMatchObject({
            ok: false,
            action: toolName,
            error: { code: "not_found", message: "Not Found" },
            recovery: { hint: "Check the id." },
        });
    });
});

describe("isCallToolResult", () => {
    it("detects internal result envelopes", () => {
        expect(isCallToolResult(successResult("x", {}))).toBe(true);
        expect(isCallToolResult(errorResult("x", new Error("boom")))).toBe(true);
    });
    it("does NOT misroute a business preview that carries a content array", () => {
        expect(isCallToolResult({ content: [] })).toBe(false);
        expect(isCallToolResult({ content: [{ type: "text", text: "z" }] })).toBe(false);
    });
    it("rejects non-objects and plain objects", () => {
        expect(isCallToolResult(null)).toBe(false);
        expect(isCallToolResult({ foo: 1 })).toBe(false);
        expect(
            isCallToolResult(
                Object.assign(() => undefined, { content: [], structuredContent: { ok: true } }),
            ),
        ).toBe(false);
    });
    it("rejects content whose structured part is null or has no verdict", () => {
        expect(isCallToolResult({ content: [], structuredContent: null })).toBe(false);
        expect(isCallToolResult({ content: [], structuredContent: {} })).toBe(false);
        expect(isCallToolResult({ content: [], structuredContent: { ok: "yes" } })).toBe(false);
    });
});

describe("receipts carry only what happened", () => {
    it.each([
        ["no options", {}],
        ["empty options", { ids: {}, changed: {}, warnings: [], next: [] }],
        ["blank references", { ids: { id: " " }, changed: { created: [{ type: "tag", id: " " }] } }],
    ])("adds no optional member for %s", (_label, options) => {
        expect(successResult("clockify_status", 1, undefined, options).structuredContent).toStrictEqual({
            ok: true,
            action: "clockify_status",
            data: 1,
        });
    });

    it.each(["", "   "])("records no change for a reference whose id is %j", (id) => {
        expect(writeReceipt("deleted", "tag", id)).toStrictEqual({ entity: "tag" });
        expect(writeReceipt("created", "tag", { id, name: "Release" })).toStrictEqual({ entity: "tag" });
    });

    it("reads created references from one row or many, once each", () => {
        expect(createdRefs("assignment", { id: "a-1" })).toEqual([{ type: "assignment", id: "a-1" }]);
        expect(createdRefs("assignment", [{ id: "a-1" }, { id: "a-1" }, { id: "a-2" }])).toEqual([
            { type: "assignment", id: "a-1" },
            { type: "assignment", id: "a-2" },
        ]);
        expect(createdRefs("assignment", [{}, { id: "  " }])).toEqual([]);
    });

    it("keeps an applied archive step when the delete after it fails", () => {
        const result = deleteAfterUpdateError("clockify_projects_delete", new Error("boom"), {
            type: "project",
            id: "p-1",
            state: "archived",
        });

        expect(result.structuredContent).toStrictEqual({
            ok: false,
            action: "clockify_projects_delete",
            error: {
                code: "error",
                message: "project p-1 was marked archived. Delete was not confirmed: boom",
                stage: "partially_applied",
            },
            recovery: {
                retryable: false,
                hint: "Read back project p-1 to verify its current state before another deletion.",
            },
            changed: { updated: [{ type: "project", id: "p-1", state: "archived" }] },
        });
    });
});

describe("error envelopes", () => {
    const errorOf = (err: unknown) =>
        (errorResult("clockify_status", err).structuredContent as { error: Record<string, unknown> }).error;

    it.each([null, undefined])("classifies a thrown %s", (thrown) => {
        expect(errorCodeForError(thrown)).toBe("error");
        expect(errorOf(thrown)).toStrictEqual({ code: "error", message: String(thrown) });
    });

    it("has no changed member without a partial change", () => {
        expect(Object.keys(errorResult("x", new Error("boom")).structuredContent as object)).toEqual([
            "ok",
            "action",
            "error",
            "recovery",
        ]);
    });

    it("publishes a status only when it is a number", () => {
        expect(errorOf(Object.assign(new Error("boom"), { statusCode: "404" }))).toStrictEqual({
            code: "error",
            message: "boom",
        });
    });

    it.each(["E12", "12x"])("publishes no server code for the body code %j", (code) => {
        expect(
            errorOf(new ClockifyApiError({ statusCode: 400, body: { message: "Bad value", code } })),
        ).not.toHaveProperty("serverCode");
    });

    it("reports an acknowledged write by its status and classifies what went wrong after it", () => {
        const cause = new ClockifyConnectionError({ message: "socket closed", cause: new Error("EPIPE") });
        const acknowledged = new AcknowledgedWriteError(201, cause);

        expect(acknowledged.cause).toBe(cause);
        expect(errorOf(acknowledged)).toMatchObject({
            code: "connection_error",
            message: "Clockify acknowledged the write, but its response could not be processed.",
            status: 201,
            stage: "applied_render_failed",
        });
        // The stage names the last write, also when earlier records of the call stay.
        expect(errorOf(new PartialWorkflowError("tag failed", acknowledged, { created: [{ type: "client", id: "c1" }] })))
            .toMatchObject({ status: 201, stage: "applied_render_failed" });
        expect(errorOf(new PartialWorkflowError("tag failed", cause, { created: [{ type: "client", id: "c1" }] })))
            .toMatchObject({ stage: "partially_applied" });
    });
});

describe("write verification guidance", () => {
    const verify = "The write may already have been applied.";

    async function hintAfter(name: "clockify_status" | "clockify_tags_create", failure: Error): Promise<string> {
        let run: ((args: unknown, extra: unknown) => Promise<CallToolResult>) | undefined;
        const server = {
            registerTool: (_name: string, _config: unknown, callback: typeof run) => {
                run = callback;
                return {};
            },
        } as unknown as McpServer;
        defineTool(server, name, { title: "Test", description: "Test." }, async () => {
            await dispatchedWrite(() => Promise.reject(failure));
            return successResult(name, {});
        });
        const result = await run!({}, {});
        return (result.structuredContent as { recovery: { hint: string } }).recovery.hint;
    }

    it("asks for a read-back after any answered write, keeping the advice of a Clockify error reply (AM-4)", async () => {
        const lost = new ClockifyConnectionError({ message: "socket closed", cause: new Error("EPIPE") });
        const refused = new ClockifyApiError({ statusCode: 400, body: { message: "Bad value" } });
        const unavailable = new ClockifyApiError({ statusCode: 503, body: { message: "Down" } });

        expect(await hintAfter("clockify_tags_create", lost)).toContain(verify);
        const afterReply = await hintAfter("clockify_tags_create", refused);
        expect(afterReply.startsWith(verify)).toBe(true);
        expect(afterReply.length).toBeGreaterThan(verify.length + 100);
        expect(await hintAfter("clockify_tags_create", unavailable)).toBe(
            "The write may already have been applied. Read back the affected record or list matching records to verify its state before repeating the write.",
        );
    });

    it("sends a write again after Clockify's own 429 and asks for no read-back when it is refused every time", async () => {
        const own = () => new ClockifyApiError({ statusCode: 429, body: { message: "Too many requests!" }, rawResponse: new Response(null, { headers: { "Retry-After": "0" } }) });
        let sends = 0;
        await expect(dispatchedWrite(async () => {
            if (++sends < 3) throw own();
            return "done";
        })).resolves.toBe("done");
        expect(sends).toBe(3);

        expect(await hintAfter("clockify_tags_create", own())).not.toContain(verify);
        const proxied = new ClockifyApiError({ statusCode: 429, body: { message: "Rate exceeded" } });
        expect(await hintAfter("clockify_tags_create", proxied)).toContain(verify);
    });

    it("asks for no read-back after a write that never left the SDK", async () => {
        const notSent = new ClockifyApiTimeoutError("timed out before sending");
        Object.defineProperty(notSent, Symbol.for("@apet97/clockify115-sdk.notSent"), { value: true });

        expect(await hintAfter("clockify_tags_create", notSent)).not.toContain(verify);
    });

    it("does not ask for one after a tool that only reads", async () => {
        const lost = new ClockifyConnectionError({ message: "socket closed", cause: new Error("EPIPE") });

        expect(await hintAfter("clockify_status", lost)).not.toContain(verify);
    });
});
