/**
 * Helpers for shaping MCP `CallToolResult` payloads. Every tool
 * surfaces the same JSON envelope so an LLM can pattern-match on it
 * regardless of which tool answered.
 *
 * Wire shape:
 *   { content: [{ type: "text", text: "<JSON-stringified envelope>" }] }
 *
 * Envelope shape (success):
 *   { ok: true, action: "<tool name>", data: ..., meta?: {...}, changed?: {...}, next?: [...] }
 *
 * Envelope shape (error):
 *   { ok: false, action: "<tool name>", error: { code, message, status?, serverCode? }, recovery?: { hint, tool, args } }
 *
 * `status` is the HTTP status and `serverCode` Clockify's numeric body code,
 * each present only when the failure carries one.
 *
 * Errors set `isError: true` on the CallToolResult so the MCP
 * transport flags the failure at the protocol level too.
 */
import { AsyncLocalStorage } from "node:async_hooks";

import { fromJsonSchema, type JsonSchemaType } from "@modelcontextprotocol/server";
import type { CallToolResult, McpServer, RegisteredTool, ServerContext, StandardSchemaWithJSON } from "@modelcontextprotocol/server";
import { classifyWriteOutcome, classifyClockifyError, clockifyErrorDetail, promoteApiError, RateLimitError } from "clockify-sdk-ts-115/errors";
import { entityId } from "clockify-sdk-ts-115/operation-receipt";
import { z } from "zod";

import type { Context } from "./client.js";
import {
    errorCodeForMessage,
    errorCodeForStatus,
    recoveryForCode,
    retryableForCode,
    type ClockifyErrorCode,
} from "./error-codes.js";
import { httpRecoveryHint } from "./http-context.js";
import { listedInputSchema, memoizeListedSchema } from "./listed-schema.js";
import { ConfirmationError, ConfirmationTokenStore, type ConfirmationScope } from "./orchestration/confirmation.js";
import { MCP_RESULT_OUTPUT_SCHEMA } from "./output-schema.js";
import { throwIfRequestAborted, withRequestSignal } from "./request-cancellation.js";
import { MissingCredentialsError } from "./setup-error.js";
import { authorizeToolRequest, ToolAuthorizationError } from "./tool-authorization.js";
import {
    delegatedInvocation,
    observeToolInvocation,
    recordToolErrorOutcome,
} from "./tool-observability.js";
import { recordRegisteredTool, registeredToolsFor } from "./tool-registry.js";
import {
    CONFIRMATION_META_KEY,
    type ExecutorName,
    type GuardedToolName,
    hintsForTool,
    isExecutorName,
    RISK_META_KEY,
    riskForGuardedTool,
    riskForTool,
    riskForUnguardedTool,
    type ToolRisk,
    type UnguardedToolName,
} from "./tool-risk.js";

export { CONFIRMATION_META_KEY, RISK_META_KEY } from "./tool-risk.js";

type JsonRecord = Record<string, unknown>;

// One envelope schema serves every tool, so its listing is converted once.
const envelopeListing = {
    type: "object",
    properties: { ok: { type: "boolean" }, action: { type: "string" } },
    required: ["ok", "action"],
};
const LISTED_RESULT_SCHEMA = memoizeListedSchema(
    {
        "~standard": {
            ...MCP_RESULT_OUTPUT_SCHEMA["~standard"],
            jsonSchema: { input: () => envelopeListing, output: () => envelopeListing },
        },
    },
    new Map(),
    "result",
);
type ZodRawShape = z.ZodRawShape;
type ShapeOutput<InputArgs extends ZodRawShape> = z.output<z.ZodObject<InputArgs>>;

export interface SuccessEnvelope {
    ok: true;
    action: string;
    entity?: string;
    ids?: Record<string, string>;
    data: unknown;
    meta?: JsonRecord;
    changed?: ChangeSet;
    warnings?: Warning[];
    clarification?: Clarification;
    next?: NextAction[];
}

type SuccessCallToolResult = CallToolResult & {
    structuredContent: SuccessEnvelope;
};

/**
 * A first-class "did you mean?" receipt for an ambiguous reference. When a name
 * matches more than one entity (or none), a tool returns a success envelope whose
 * `clarification` holds a grounded question plus the real candidate ids — never a
 * silently-wrong id. The caller re-invokes with the chosen id.
 */
export interface Clarification {
    /** The grounded question to put to the caller. */
    question: string;
    /** The input field that was ambiguous (e.g. "project", "client"). */
    field?: string;
    /** Grounded "did you mean?" candidates (real id + name) to choose from. */
    candidates?: EntityRef[];
}

export interface ErrorEnvelope {
    changed?: ChangeSet;
    ok: false;
    action: string;
    error: {
        code: string;
        message: string;
        status?: number;
        serverCode?: number;
        confirmation?: ConfirmationError["confirmation"];
        stage?: "applied_render_failed";
    };
    recovery?: RecoveryHint;
}

export interface EntityRef {
    state?: string;
    type: string;
    id: string;
    name?: string;
}

export interface ChangeSet {
    created?: EntityRef[];
    updated?: EntityRef[];
    deleted?: EntityRef[];
    reused?: EntityRef[];
}

export interface Warning {
    code?: string;
    message: string;
}

export interface NextAction {
    tool: string;
    args?: JsonRecord;
    reason?: string;
}

export interface RecoveryHint {
    hint: string;
    tool?: string;
    args?: JsonRecord;
    retryable?: boolean;
    retryAfterSeconds?: number;
}

/**
 * A failure-class-aware recovery resolver: given the thrown error and its
 * already-derived stable code, returns a tailored recovery hint. Lets a tool
 * emit a class-specific remediation (401 vs wrong-workspace vs network) without
 * owning its own try/catch — pass it as the `recovery` argument to defineTool.
 */
export type RecoveryResolver = (err: unknown, code: ClockifyErrorCode) => string | RecoveryHint;

export interface SuccessOptions {
    entity?: string;
    ids?: Record<string, string | undefined>;
    changed?: ChangeSet;
    warnings?: Warning[];
    clarification?: Clarification;
    next?: NextAction[];
}

export function successResult(
    action: string,
    data: unknown,
    meta?: JsonRecord,
    options: SuccessOptions = {},
): SuccessCallToolResult {
    const envelope: SuccessEnvelope = { ok: true, action, data };
    if (options.entity) envelope.entity = options.entity;
    const ids = cleanIds(options.ids);
    if (ids) envelope.ids = ids;
    if (meta && Object.keys(meta).length > 0) envelope.meta = meta;
    const changed = cleanChangeSet(options.changed);
    if (changed) envelope.changed = changed;
    if (options.warnings && options.warnings.length > 0) envelope.warnings = options.warnings;
    if (options.clarification) envelope.clarification = options.clarification;
    if (options.next && options.next.length > 0) envelope.next = options.next.map(routeDelegatedAction);
    return {
        content: [{ type: "text", text: JSON.stringify(envelope) }],
        structuredContent: envelope,
    };
}

/**
 * Build the `SuccessOptions` for a write that created / updated / deleted one
 * entity, so domain tools emit the same populated `entity` + `changed` receipt
 * the workflow tools do — an agent can chain on `changed.{created,updated,deleted}`
 * regardless of which tier answered. When the API supplies no id, keep the
 * entity label but omit `changed`; an empty id is not a chainable reference.
 * Pass `ids` / `next` / `warnings` via `extra`.
 */
export function writeReceipt(
    kind: "created" | "updated" | "deleted",
    entity: string,
    ref: string | { id?: string | undefined; name?: string | undefined },
    extra: Omit<SuccessOptions, "entity" | "changed"> = {},
): SuccessOptions {
    const id = typeof ref === "string" ? ref : (ref.id ?? "");
    const name = typeof ref === "string" ? undefined : ref.name;
    if (id.trim().length === 0) return { entity, ...extra };
    const entityRef: EntityRef = name ? { type: entity, id, name } : { type: entity, id };
    return { entity, changed: { [kind]: [entityRef] }, ...extra };
}

// Attribute failures to the SDK call that dispatched the mutation. Reads, lookups and
// previews can throw the same SDK error classes before a tool performs any write.
const writeOutcome = new AsyncLocalStorage<{ needsVerification: boolean }>();

export async function dispatchedWrite<T>(request: PromiseLike<T>): Promise<T> {
    try {
        return await request;
    } catch (cause) {
        const outcome = writeOutcome.getStore();
        if (outcome && classifyWriteOutcome(cause) !== "definitely-failed") {
            outcome.needsVerification = true;
        }
        throw cause;
    }
}

/** Exact dispatch received a successful HTTP response before reading or decoding it failed. */
export class AcknowledgedWriteError extends Error {
    constructor(readonly status: number, cause: unknown) {
        super("Clockify acknowledged the write, but its response could not be processed.", { cause });
    }
}

/** A recurring create or copy can return several occurrences, including duplicate IDs. */
export function createdRefs(type: string, rows: unknown): EntityRef[] {
    const ids = new Set((Array.isArray(rows) ? rows : [rows]).map(entityId));
    return [...ids].flatMap((id) => id?.trim() ? [{ type, id }] : []);
}

/** Keep completed changes together with the original failure and its SDK classification. */
export class PartialWorkflowError extends Error {
    constructor(message: string, cause: unknown, readonly changed: ChangeSet | undefined) {
        super(message, { cause });
    }
}

/** A delete following an acknowledged archive/DONE update must preserve that step. */
export function deleteAfterUpdateError(action: string, err: unknown, update: EntityRef) {
    const partial = new PartialWorkflowError(
        `${update.type} ${update.id} was marked ${update.state}. Delete was not confirmed: ${clockifyErrorDetail(err)}`,
        err,
        { updated: [update] },
    );
    return errorResult(action, partial, { hint: `Read back ${update.type} ${update.id} to verify its current state before another deletion.`, retryable: false });
}

/**
 * Derive the stable cross-surface error code from any thrown value, using the
 * SAME precedence errorResult applies: the SDK's cause-aware classifier first
 * (so a connection/abort error with statusCode null is never mislabeled by the
 * message-regex fallback — e.g. a network failure whose message contains
 * "workspace" stays connection_error, not auth_or_permission), then HTTP-status
 * mapping, then the message matcher. Exported so failure-class hint mappers
 * (mcp/src/diagnose.ts) classify identically to the error envelope.
 */
export function errorCodeForError(err: unknown): ClockifyErrorCode {
    const message = clockifyErrorDetail(err);
    const status = (err as { statusCode?: number } | null)?.statusCode;
    if (typeof err === "object" && err !== null && "name" in err && err.name === "AbortError") {
        return "aborted";
    }
    if (err instanceof InvalidToolArguments || err instanceof ConfirmationError) return "invalid_request";
    if (err instanceof ToolAuthorizationError) return "auth_or_permission";
    // The SDK classifier's catch-all "error" is a non-answer here: it means the
    // classifier recognized a ClockifyApiError but had no specific code for it.
    // The clearest case is a real 402, whose feature_unavailable code is
    // cli/mcp-only and therefore invisible to the SDK-surface status map the
    // classifier consults — so the classifier falls through to "error". Treat
    // that "error" as undefined so the unfiltered HTTP-status map can supply the
    // cross-surface code (402 -> feature_unavailable) before the message matcher.
    // Cause-aware codes (connection_error/aborted) are non-"error", so they still
    // win first. Blast radius is exactly 402: it is the only status-bearing
    // error-code entry lacking the "sdk" surface, so for every other "error"-
    // classified ClockifyApiError errorCodeForStatus(status) stays undefined and
    // the message matcher reproduces the prior "error" result unchanged.
    const classified = classifyClockifyError(err)?.code;
    return (
        (classified !== undefined && classified !== "error" ? classified : undefined) ??
        errorCodeForStatus(status) ??
        errorCodeForMessage(message)
    );
}

export function errorResult(
    action: string,
    err: unknown,
    recovery?: string | RecoveryHint | RecoveryResolver,
): CallToolResult {
    // The agent reading this envelope is the caller that submitted the values
    // Clockify echoes back, so it gets the full upstream explanation. The
    // body stays off `err.message`, which is what a consumer would log.
    const partial = err instanceof PartialWorkflowError ? err : undefined;
    if (partial) err = partial.cause;
    const acknowledged = err instanceof AcknowledgedWriteError ? err : undefined;
    if (acknowledged) err = acknowledged.cause;
    const message = partial?.message ?? acknowledged?.message ?? clockifyErrorDetail(err);
    // MissingCredentialsError is the lazy "server started without creds" signal:
    // map it to the friendly setup_required code so every tool explains the fix
    // instead of crashing at startup. The recovery still flows through the shared
    // dispatch below (a tool's RecoveryResolver such as failureHint, else the
    // registry recoveryForCode) — no bespoke envelope/recovery duplication here.
    let code: ClockifyErrorCode;
    if (err instanceof MissingCredentialsError) {
        code = "setup_required";
    } else {
        code = errorCodeForError(err);
    }
    const envelope: ErrorEnvelope = { ok: false, action, error: { code, message, ...httpErrorFields(err) } };
    if (acknowledged) {
        envelope.error.status = acknowledged.status;
        envelope.error.stage = "applied_render_failed";
        envelope.recovery = { retryable: false, hint: "Clockify acknowledged the write. Read back the affected record before repeating the write." };
    } else if (err instanceof ConfirmationError) {
        envelope.error.confirmation = err.confirmation;
        envelope.recovery = { retryable: false, hint: err.hint };
    } else if (recovery) {
        const resolved = typeof recovery === "function" ? recovery(err, code) : recovery;
        const supplied = typeof resolved === "string" ? { hint: resolved } : resolved;
        // Spread AFTER the default so an explicitly supplied retryable (true or false) wins.
        envelope.recovery = { retryable: retryableForCode(code), ...supplied };
    } else {
        envelope.recovery = { hint: httpRecoveryHint(code) ?? recoveryForCode(code), retryable: retryableForCode(code) };
    }
    const changed = cleanChangeSet(partial?.changed);
    if (changed) envelope.changed = changed;
    if (!acknowledged && writeOutcome.getStore()?.needsVerification) {
        envelope.recovery = {
            retryable: false,
            hint: "The write may already have been applied. Read back the affected record or list matching records to verify its state before repeating the write.",
        };
    }
    if (code === "rate_limited_retry_after" && envelope.recovery.retryable) {
        const rateLimit = promoteApiError(err);
        if (rateLimit instanceof RateLimitError && rateLimit.retryAfterMs !== undefined) {
            const seconds = Math.ceil(rateLimit.retryAfterMs / 1000);
            if (Number.isSafeInteger(seconds)) envelope.recovery.retryAfterSeconds = seconds;
        }
    }
    if (envelope.recovery.tool) {
        envelope.recovery = { ...envelope.recovery, ...routeDelegatedAction({
            tool: envelope.recovery.tool, ...(envelope.recovery.args && { args: envelope.recovery.args }),
        }) };
    }
    const result: CallToolResult = {
        content: [{ type: "text", text: JSON.stringify(envelope) }],
        structuredContent: envelope,
        isError: true,
    };
    recordToolErrorOutcome(result, code, envelope.recovery.retryable ?? false);
    return result;
}

/** The HTTP status and Clockify's numeric body code, each only when present. */
function httpErrorFields(err: unknown): { status?: number; serverCode?: number } {
    const classified = classifyClockifyError(err);
    const raw = (err as { statusCode?: unknown } | null)?.statusCode;
    const status = classified?.statusCode ?? (typeof raw === "number" ? raw : undefined);
    const serverCode = classified?.serverCode;
    return {
        ...(status !== undefined ? { status } : {}),
        ...(serverCode !== undefined && /^\d+$/.test(serverCode) ? { serverCode: Number(serverCode) } : {}),
    };
}

function cleanIds(
    ids: Record<string, string | undefined> | undefined,
): Record<string, string> | undefined {
    if (!ids) return undefined;
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(ids)) {
        if (value && value.trim()) out[key] = value;
    }
    return Object.keys(out).length > 0 ? out : undefined;
}

function cleanChangeSet(changed: ChangeSet | undefined): ChangeSet | undefined {
    if (!changed) return undefined;
    const out: ChangeSet = {};
    for (const kind of ["created", "updated", "deleted", "reused"] as const) {
        const refs = changed[kind]?.filter((ref) => ref.id.trim().length > 0);
        if (refs && refs.length > 0) out[kind] = refs;
    }
    return hasChangeSet(out) ? out : undefined;
}

function hasChangeSet(changed: ChangeSet | undefined): changed is ChangeSet {
    if (!changed) return false;
    return ["created", "updated", "deleted", "reused"].some((key) => {
        const values = changed[key as keyof ChangeSet];
        return Array.isArray(values) && values.length > 0;
    });
}

/** Registration config keeps annotations governed here and accepts canonical extension metadata. */
export interface ToolConfig<InputArgs extends ZodRawShape = ZodRawShape> {
    title: string;
    description: string;
    inputSchema?: InputArgs;
    /** Complete generated schema, including guard controls, for exact API operations. */
    operationSchema?: JsonSchemaType;
    /** Controlled source for idempotentHint. Destructive/open-world hints come from the
     *  risk class, raised only by TOOL_HINT_ESCALATIONS in tool-risk.ts. */
    idempotent?: boolean;
    /** Extension metadata. `ui` must use the canonical nested MCP Apps shape. */
    _meta?: JsonRecord;
}

/** A tool handler: receives the (schema-validated, per-tool-inferred) args and returns an envelope. */
export type ToolHandler<InputArgs extends ZodRawShape = ZodRawShape> = (
    args: ShapeOutput<InputArgs>,
    extra: ServerContext,
) => CallToolResult | Promise<CallToolResult>;

/**
 * Register a tool whose uniform `try { … } catch (err) { return errorResult(name, err) }`
 * envelope is owned here, so individual tools carry only their happy path. The optional
 * `recovery` is forwarded to `errorResult` for tools that want a tailored recovery hint.
 *
 * The `InputArgs` generic is forwarded so the handler receives the parsed output of the
 * strict Zod object advertised to clients. A zero-argument tool receives an empty object.
 */
export function defineTool<InputArgs extends ZodRawShape = ZodRawShape>(
    server: McpServer,
    name: UnguardedToolName,
    config: ToolConfig<InputArgs>,
    handler: ToolHandler<InputArgs>,
    recovery?: string | RecoveryHint | RecoveryResolver,
): void {
    const risk = riskForUnguardedTool(name);
    const registered = registerValidatedTool(
        server, name,
        registrationConfig(server, name, config, risk, "none"),
        async (args, extra) =>
            invokeTool(server, extra, name, risk, recovery, () => handler(args, extra)),
    );
    recordRegisteredTool(server, name, registered);
}

const delegatingSurface = new AsyncLocalStorage<McpServer>();

function routeDelegatedAction(action: NextAction): NextAction {
    const server = delegatingSurface.getStore();
    if (!server || registeredToolsFor(server).get(action.tool)?.enabled) return action;
    const tool = riskForTool(action.tool) === "read" ? "clockify_tools_read" : "clockify_tools_write";
    return { ...action, tool, args: { tool: action.tool, arguments: action.args ?? {} } };
}

/** Dispatch only to pre-existing registrations. The SDK applies its normal
 * output validation and era projection to the target's unmodified result. */
export function defineDelegatingTool(
    server: McpServer,
    name: ExecutorName,
    targets: ReadonlyMap<string, RegisteredTool>,
    resolveHidden?: (name: string) => RegisteredTool | undefined,
): void {
    if (!isExecutorName(name)) throw new Error("Invalid delegating executor name");
    const read = name === "clockify_tools_read";
    const config = registrationConfig(
        server,
        name,
        {
            title: read ? "Execute a Clockify read" : "Execute a Clockify write",
            description: read
                ? "Call a read-only target returned by search."
                : "Call a write target returned by search. Pass guard controls inside arguments.",
            // z.record reconstructs the map and can discard JSON keys. Only the
            // target schema gets to strip, coerce or reject a business argument.
            inputSchema: {
                tool: z.string(),
                arguments: z
                    .unknown()
                    .refine(isJsonRecord)
                    .meta({ type: "object", additionalProperties: true })
                    .optional(),
            },
        },
        riskForTool(name),
        "target",
    );
    const registered = registerValidatedTool(server, name, config, async (args, extra) => {
        const target = targets.get(args.tool) ?? resolveHidden?.(args.tool);
        if (!target?.inputSchema)
            return errorResult(name, new InvalidToolArguments(`Unknown tool ${args.tool}`), {
                tool: "clockify_tools_search",
                hint: "Search for a target tool.",
            });
        const targetRead = riskForTool(args.tool) === "read";
        if (read !== targetRead) {
            const entryPoint = targetRead ? "clockify_tools_read" : "clockify_tools_write";
            return errorResult(name, new InvalidToolArguments(`${args.tool} must be called through ${entryPoint}`), {
                tool: entryPoint,
                args: { tool: args.tool, arguments: args.arguments ?? {} },
                hint: `Use ${entryPoint} for this target.`,
            });
        }
        return delegatingSurface.run(server, () => delegatedInvocation.run(true, () => target.executor(args.arguments ?? {}, extra)));
    });
    recordRegisteredTool(server, name, registered);
}

// Named directly rather than derived via `ReturnType<ReturnType<typeof
// z.boolean>["optional"]>`: under zod 4 `ReturnType<typeof z.boolean>` resolves
// to the internal `$ZodType`, which carries no `.optional`, so the derived form
// no longer type-checks. These two are the guard control args every guarded
// tool gains, and naming them is also what they meant.
type GuardControlShape = {
    dry_run: z.ZodOptional<z.ZodBoolean>;
    confirm_token: z.ZodOptional<z.ZodString>;
};

type GuardedArgs<InputArgs extends ZodRawShape> = ShapeOutput<InputArgs & GuardControlShape>;

interface GuardedToolHandlers<InputArgs extends ZodRawShape, Preview> {
    preview: (
        args: ShapeOutput<InputArgs>,
        extra: ServerContext,
    ) => Preview | CallToolResult | Promise<Preview | CallToolResult>;
    execute: (
        storedPreview: Preview,
        extra: ServerContext,
    ) => CallToolResult | Promise<CallToolResult>;
}

type GuardedCallTransition<Args> =
    | { readonly kind: "conflicting_controls" }
    | { readonly kind: "preview"; readonly businessArgs: Args }
    | { readonly kind: "commit"; readonly confirmToken: string; readonly businessArgs: Args }
    | { readonly kind: "unconfirmed"; readonly businessArgs: Args };

function classifyGuardedCall<Args>(controls: Record<string, unknown>): GuardedCallTransition<Args> {
    const hasDryRun = Object.prototype.hasOwnProperty.call(controls, "dry_run");
    const hasConfirmToken = Object.prototype.hasOwnProperty.call(controls, "confirm_token");
    const businessArgs = stripGuardControls(controls) as Args;
    if (hasDryRun && hasConfirmToken) {
        return { kind: "conflicting_controls" };
    }
    if (controls.dry_run === true) {
        return { kind: "preview", businessArgs };
    }
    if (typeof controls.confirm_token === "string" && controls.confirm_token.trim()) {
        return {
            kind: "commit",
            confirmToken: controls.confirm_token.trim(),
            businessArgs,
        };
    }
    return { kind: "unconfirmed", businessArgs };
}

/**
 * Register a guarded write around one preview and one execution callback.
 * The dry-run result is canonically cloned into the confirmation store. Token
 * calls never recompute the preview; execution receives only the stored clone.
 */
export function defineGuardedTool<InputArgs extends ZodRawShape = ZodRawShape, Preview = unknown>(
    server: McpServer,
    ctx: Context,
    name: GuardedToolName,
    config: ToolConfig<InputArgs>,
    handlers: GuardedToolHandlers<InputArgs, Preview>,
    recovery?: string | RecoveryHint | RecoveryResolver,
): void {
    const risk = riskForGuardedTool(name);
    const inputSchema = config.inputSchema ?? ({} as InputArgs);
    if (
        Object.prototype.hasOwnProperty.call(inputSchema, "dry_run") ||
        Object.prototype.hasOwnProperty.call(inputSchema, "confirm_token")
    ) {
        throw new Error(`${name} guard controls are owned by defineGuardedTool`);
    }
    const guardedSchema = {
        ...inputSchema,
        dry_run: z.boolean().optional(),
        confirm_token: z.string().min(1).optional(),
    } as InputArgs & GuardControlShape;

    const registered = registerValidatedTool(
        server, name,
        registrationConfig(
            server,
            name,
            { ...config, inputSchema: guardedSchema },
            risk,
            "preview_token",
        ),
        async (args, extra) =>
            invokeTool(server, extra, name, risk, recovery, async () => {
                const guardedArgs: GuardedArgs<InputArgs> = args;
                const transition = classifyGuardedCall<ShapeOutput<InputArgs>>(guardedArgs);

                switch (transition.kind) {
                    case "conflicting_controls":
                        return errorResult(
                            name,
                            new Error(
                                "invalid input: dry_run and confirm_token must not be supplied together",
                            ),
                        );
                    case "preview": {
                        const workspaceId = ctx.workspaceId;
                        const scope: ConfirmationScope = {
                            toolName: name,
                            workspaceId,
                            risk,
                            businessArgs: transition.businessArgs,
                        };
                        const preview = await handlers.preview(transition.businessArgs, extra);
                        if (isCallToolResult(preview)) return preview;
                        const store = confirmationStore(ctx);
                        const issued = await store.issue(scope, preview);
                        return successResult(
                            name,
                            {
                                preview,
                                confirm_token: issued.confirmToken,
                                expires_at: issued.expiresAt,
                                preview_hash: issued.previewHash,
                                risk_class: risk,
                            },
                            { workspaceId },
                            {
                                entity: "confirmation",
                                ids: { workspaceId },
                                next: [
                                    {
                                        tool: name,
                                        args: {
                                            ...(transition.businessArgs as JsonRecord),
                                            confirm_token: issued.confirmToken,
                                        },
                                        reason: "Execute this preview.",
                                    },
                                ],
                            },
                        );
                    }
                    case "commit": {
                        const scope: ConfirmationScope = {
                            toolName: name,
                            workspaceId: ctx.workspaceId,
                            risk,
                            businessArgs: transition.businessArgs,
                        };
                        const storedPreview = (await confirmationStore(ctx).consume(
                            transition.confirmToken,
                            scope,
                        )) as Preview;
                        return await handlers.execute(storedPreview, extra);
                    }
                    case "unconfirmed":
                        return errorResult(
                            name,
                            new Error("dry_run confirmation required before executing this tool"),
                            {
                                hint: "Run this tool with dry_run:true, review the preview, then retry with the returned confirm_token.",
                                tool: name,
                                args: { ...(transition.businessArgs as JsonRecord), dry_run: true },
                                retryable: true,
                            },
                        );
                }
            }),
    );
    recordRegisteredTool(server, name, registered);
}

async function invokeTool(
    server: McpServer,
    extra: ServerContext,
    name: UnguardedToolName | GuardedToolName,
    risk: ToolRisk,
    recovery: string | RecoveryHint | RecoveryResolver | undefined,
    handler: () => CallToolResult | Promise<CallToolResult>,
): Promise<CallToolResult> {
    const startedAt = performance.now();
    let result: CallToolResult | undefined;
    const run = async () => {
        try {
            throwIfRequestAborted();
            await authorizeToolRequest(server, name);
            result = await handler();
        } catch (err) {
            result = errorResult(name, err, recovery);
        } finally {
            observeToolInvocation(server, name, risk, startedAt, result);
        }
        return result;
    };
    return withRequestSignal(extra, () => risk === "read" ? run() : writeOutcome.run({ needsVerification: false }, run));
}

/** Keep the strict listing, but run validation inside our result boundary so both
 * protocol revisions and both entry points receive the same field diagnostics. */
function registerValidatedTool<Args>(
    server: McpServer,
    name: string,
    config: Omit<ReturnType<typeof registrationConfig>, "inputSchema"> & { inputSchema: StandardSchemaWithJSON<unknown, Args> },
    handler: (args: Args, extra: ServerContext) => ReturnType<RegisteredTool["executor"]>,
): RegisteredTool {
    let schema = config.inputSchema;
    let callback = handler;
    // The SDK owns listing, result projection and transport limits. Business validation
    // runs below, where a rejection can carry both structuredContent and text.
    const wireSchema = (): StandardSchemaWithJSON => ({
        "~standard": {
            version: 1,
            vendor: schema["~standard"].vendor,
            jsonSchema: schema["~standard"].jsonSchema,
            validate: (value) => ({ value }),
        },
    });
    const registered = server.registerTool(name, { ...config, inputSchema: wireSchema() }, async (raw, extra) => {
        const parsed = await schema["~standard"].validate(raw);
        if (parsed.issues) {
            const details = parsed.issues.map((issue) => {
                const path = issue.path?.map((part) => String(typeof part === "object" ? part.key : part)).join(".");
                return path ? `${path}: ${issue.message}` : issue.message;
            });
            return errorResult(name, new InvalidToolArguments(`Input validation error: Invalid arguments for tool ${name}: ${details.join(", ")}`), {
                hint: `Check the input schema for ${name} with clockify_tools_search.`,
                tool: "clockify_tools_search",
                args: { query: name },
            });
        }
        return callback(parsed.value, extra);
    });
    // RegisteredTool.update is public. Forward metadata and listing invalidation to
    // the SDK, keeping replacement callbacks behind the same strict parser.
    const update: RegisteredTool["update"] = ({ callback: replacement, paramsSchema, ...rest }) => {
        if (replacement) callback = async (args, extra) => replacement(args, extra);
        if (paramsSchema) {
            // The SDK erases the input type on mutable registrations.
            schema = paramsSchema as StandardSchemaWithJSON<unknown, Args>;
        }
        if (typeof rest.name === "string") name = rest.name;
        registered.update({ ...rest, ...(paramsSchema ? { paramsSchema: wireSchema() } : {}) });
    };
    return new Proxy(registered, {
        get(target, property, receiver) {
            if (property === "inputSchema") return schema;
            if (property === "update") return update;
            return Reflect.get(target, property, receiver);
        },
    });
}

/** Input the server refused locally, before any request. Always `invalid_request`. */
export class InvalidToolArguments extends Error {}

const alwaysLoad = new Set(["clockify_status", "clockify_tools_search", "clockify_tools_read", "clockify_tools_write"]);

function registrationConfig<InputArgs extends ZodRawShape>(
    server: McpServer,
    name: string,
    config: ToolConfig<InputArgs>,
    risk: ToolRisk,
    confirmation: "none" | "preview_token" | "target",
) {
    const { idempotent, inputSchema, operationSchema, _meta, title, description } = config;
    const ui = canonicalUiMetadata(_meta);
    const hints = hintsForTool(name, risk);
    return {
        ...(!operationSchema || title ? { title } : {}),
        ...(!operationSchema || description ? { description } : {}),
        inputSchema: listedInputSchema<unknown, ShapeOutput<InputArgs>>(
            server,
            name,
            operationSchema
                ? fromJsonSchema<ShapeOutput<InputArgs>>(operationSchema)
                : z.strictObject(inputSchema ?? ({} as InputArgs)),
        ),
        outputSchema: LISTED_RESULT_SCHEMA,
        annotations: {
            readOnlyHint: risk === "read",
            destructiveHint: hints.destructiveHint,
            idempotentHint: idempotent ?? risk === "read",
            openWorldHint: hints.openWorldHint,
        },
        _meta: {
            ..._meta,
            ...(alwaysLoad.has(name) ? { "anthropic/alwaysLoad": true } : {}),
            ui,
            [RISK_META_KEY]: risk,
            [CONFIRMATION_META_KEY]: confirmation,
        },
    };
}

function canonicalUiMetadata(meta: JsonRecord | undefined): JsonRecord {
    if (meta !== undefined && Object.prototype.hasOwnProperty.call(meta, "ui/resourceUri")) {
        throw new TypeError("tool metadata must use nested _meta.ui.resourceUri");
    }
    if (meta?.ui !== undefined && !isJsonRecord(meta.ui)) {
        throw new TypeError("tool metadata _meta.ui must be an object");
    }
    const configured = isJsonRecord(meta?.ui) ? meta.ui : {};
    const visibility = configured.visibility ?? ["model"];
    if (
        !Array.isArray(visibility) ||
        visibility.length === 0 ||
        !visibility.every((value) => value === "model" || value === "app")
    ) {
        throw new TypeError("tool metadata _meta.ui.visibility must contain model and/or app");
    }
    return { ...configured, visibility };
}

function isJsonRecord(value: unknown): value is JsonRecord {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stripGuardControls(args: Record<string, unknown>): JsonRecord {
    const out: JsonRecord = {};
    for (const [key, value] of Object.entries(args)) {
        if (key !== "dry_run" && key !== "confirm_token" && value !== undefined) {
            out[key] = value;
        }
    }
    return out;
}

function confirmationStore(ctx: Context) {
    ctx.confirmationTokens ??= new ConfirmationTokenStore();
    return ctx.confirmationTokens;
}

export function isCallToolResult(value: unknown): value is CallToolResult {
    if (!value || typeof value !== "object") return false;
    // `structuredContent` arrives over the protocol and can be an explicit null.
    const v = value as { content?: unknown; structuredContent?: { ok?: unknown } | null };
    return (
        Array.isArray(v.content) &&
        typeof v.structuredContent === "object" &&
        v.structuredContent !== null &&
        typeof v.structuredContent.ok === "boolean"
    );
}

export { entityId };
