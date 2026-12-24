import { AsyncLocalStorage } from "node:async_hooks";

import {
    errorCodeForMessage,
    errorCodeForStatus,
    recoveryForCode,
    retryableForCode,
    type ClockifyErrorCode,
} from "@apet97/clockify115-sdk/error-codes";
import { classifyWriteOutcome, classifyClockifyError, clockifyErrorDetail, isClockifyRateLimitRefusal, promoteApiError, RateLimitError } from "@apet97/clockify115-sdk/errors";
import { entityId } from "@apet97/clockify115-sdk/operation-receipt";
import { UnsafeUpdateError } from "@apet97/clockify115-sdk/updates";
import { clockifyRefusal, resendRefusedWrite } from "@apet97/clockify115-sdk/write-outcome";
import { fromJsonSchema, isInputRequiredResult, type JsonSchemaType } from "@modelcontextprotocol/server";
import type { CallToolResult, InputRequiredResult, McpServer, RegisteredTool, ServerContext, StandardSchemaWithJSON } from "@modelcontextprotocol/server";
import { z } from "zod";

import { explainsSwitchedOffFeature, FORBIDDEN_HINT, hasRecoveryHint, permissionHint } from "./access-guidance.js";
import { askPerson, asksPerson, notConfirmed, personsAnswer, recordsOf } from "./ask-person.js";
import type { Context } from "./client.js";
import { httpRecoveryHint } from "./http-context.js";
import { listedInputSchema, memoizeListedSchema } from "./listed-schema.js";
import { canonicalJson, ConfirmationError, ConfirmationTokenStore, type ConfirmationScope } from "./orchestration/confirmation.js";
import { MCP_RESULT_OUTPUT_SCHEMA } from "./output-schema.js";
import { rateLimitRefusal, refusedByBudget, withRateLimitBudget } from "./rate-limit-budget.js";
import { offeredActions, offeredSentences, readOnlyCall } from "./read-only.js";
import { currentRequestSignal, throwIfRequestAborted, withRequestSignal } from "./request-cancellation.js";
import { MissingCredentialsError } from "./setup-error.js";
import { authorizeToolRequest, isReadOnly, ToolAuthorizationError } from "./tool-authorization.js";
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
import { GuidedError, RoleRestrictedError } from "./workspace-diagnostics.js";

export { CONFIRMATION_META_KEY, RISK_META_KEY } from "./tool-risk.js";

type JsonRecord = Record<string, unknown>;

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

export interface Clarification {
    question: string;
    field?: string;
    candidates?: EntityRef[];
}

export interface PlanProgressSummary {
    plan_id: string;
    complete: false;
    results: ReadonlyArray<{ key: string; action: string; status: string; entityId?: string }>;
}

export interface ErrorEnvelope {
    plan?: PlanProgressSummary;
    changed?: ChangeSet;
    ok: false;
    action: string;
    error: {
        code: string;
        message: string;
        status?: number;
        serverCode?: number;
        confirmation?: ConfirmationError["confirmation"];
        /**
         * `applied_render_failed`: Clockify acknowledged the last write. `partially_applied`: it did not, but an earlier write of
         * the call was applied and was not undone; `changed` names the records.
         */
        stage?: "applied_render_failed" | "partially_applied";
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
    /** Arguments of the target that the caller must add: the action does not run as given. */
    needs?: string[];
}

export interface RecoveryHint {
    hint: string;
    tool?: string;
    args?: JsonRecord;
    retryable?: boolean;
    retryAfterSeconds?: number;
}

export type RecoveryResolver = (err: unknown, code: ClockifyErrorCode) => string | RecoveryHint;

export interface SuccessOptions {
    entity?: string;
    ids?: Record<string, string | undefined>;
    changed?: ChangeSet;
    warnings?: Warning[];
    clarification?: Clarification;
    next?: NextAction[];
}

const RATE_UNITS = { amountUnit: "minor", rateUnit: "minor units (cents) per hour" };

/** True when the data has an hourly or cost rate in a record, in a list of records, or one list below such a record. */
function holdsRate(data: unknown, depth = 4): boolean {
    if (depth === 0 || typeof data !== "object" || data === null) return false;
    const { hourlyRate, costRate } = data as { hourlyRate?: { amount?: unknown } | null; costRate?: { amount?: unknown } | null };
    return typeof (hourlyRate?.amount ?? costRate?.amount) === "number" || Object.values(data).some((value) => holdsRate(value, depth - 1));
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
    // An answer of the exact tier (it names its operationId) has only what Clockify sent.
    const facts = meta?.amountUnit === undefined && meta?.operationId === undefined && holdsRate(data) ? { ...meta, ...RATE_UNITS } : meta;
    if (facts && Object.keys(facts).length > 0) envelope.meta = facts;
    const changed = cleanChangeSet(options.changed);
    if (changed) envelope.changed = changed;
    const given = options.warnings ?? [];
    const warnings = [...given, ...timerNotes().map(({ warning }) => warning).filter((warning) => !given.includes(warning))];
    if (warnings.length > 0) envelope.warnings = warnings;
    if (options.clarification) envelope.clarification = options.clarification;
    const next = offeredActions(options.next ?? []);
    if (next.length > 0) envelope.next = next.map(routeDelegatedAction);
    return {
        content: [{ type: "text", text: JSON.stringify(envelope) }],
        structuredContent: envelope,
    };
}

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

interface TimerNote {
    readonly warning: Warning;
    /** The fields that the timer lacks (`TimerWarning.missing` of the SDK). */
    readonly missing: readonly string[];
}

const writeOutcome = new AsyncLocalStorage<{ needsVerification: boolean; errorReply?: boolean; readonly timer: Map<string, TimerNote> }>();

/** Keeps what the write guard says about the timer that this call starts. A start that is sent again is judged again, and the last judgement counts. */
export function noteTimer(reason: string, note: TimerNote): void {
    writeOutcome.getStore()?.timer.set(reason, note);
}

/** What the write guard said about the timer that this call started. `successResult` returns the warnings. */
export function timerNotes(): readonly TimerNote[] {
    return [...(writeOutcome.getStore()?.timer.values() ?? [])];
}

const VERIFY_WRITE =
    "The write may already have been applied. Read back the affected record or list matching records to verify its state before repeating the write.";

/** Whether the failure of a write proves that nothing was applied: it was not sent, or Clockify's own rate limit refused it. */
export function provesNotApplied(err: unknown): boolean {
    return refusedByBudget(err) || classifyWriteOutcome(err) === "definitely-failed" || isClockifyRateLimitRefusal(err);
}

/**
 * Sends a write. While Clockify refuses it for its own rate limit (not applied), it is sent again after a pause through
 * the SDK's `resendRefusedWrite`; any other failure is never resent, and one that may have applied asks for a read-back.
 * `beforeResend` runs after each pause, because another client can change the record during it. What it throws ends the
 * write: Clockify refused every send before it, so nothing was applied. A write that the call's spent budget holds back
 * was never sent, and waiting does not free that budget, so it ends at once.
 */
export async function dispatchedWrite<T>(send: () => PromiseLike<T>, beforeResend?: () => Promise<void>): Promise<T> {
    const signal = currentRequestSignal();
    return resendRefusedWrite(async () => {
        try {
            return await send();
        } catch (cause) {
            const outcome = writeOutcome.getStore();
            if (outcome && !provesNotApplied(cause)) {
                outcome.needsVerification = true;
                const status = (cause as { statusCode?: unknown } | null)?.statusCode;
                outcome.errorReply = typeof status === "number" && status >= 400 && status < 500 && status !== 429;
            }
            throw cause;
        }
    }, {
        refusal: (error) => refusedByBudget(error) ? undefined : clockifyRefusal(error),
        ...(signal && { signal }),
        beforeResend: async () => {
            // The refused send started no timer, so the guard's warning about it goes. The guard judges the next send.
            writeOutcome.getStore()?.timer.clear();
            await beforeResend?.();
        },
    });
}

/** Sends a write that stands on a check of the current record, such as {@link unchangedSincePreview}: `check` runs before each send. */
export async function checkedWrite<T>(check: () => Promise<void>, send: () => PromiseLike<T>): Promise<T> {
    await check();
    return dispatchedWrite(send, check);
}

/**
 * Sends a full replacement. `build` reads the record and makes the body from it, before the first send (unless the caller
 * already has that body: `first`) and again before each resend. The first body would undo what another client changed
 * during the pause.
 */
export async function replacingWrite<Body, T>(
    build: () => Promise<Body>,
    send: (body: Body) => PromiseLike<T>,
    first?: Body,
): Promise<T> {
    let body = first ?? await build();
    return dispatchedWrite(() => send(body), async () => { body = await build(); });
}

export class AcknowledgedWriteError extends Error {
    constructor(readonly status: number, cause: unknown) {
        super("Clockify acknowledged the write, but its response could not be processed.", { cause });
    }
}

export function createdRefs(type: string, rows: unknown): EntityRef[] {
    const ids = new Set((Array.isArray(rows) ? rows : [rows]).map(entityId));
    return [...ids].flatMap((id) => id?.trim() ? [{ type, id }] : []);
}

export class PartialWorkflowError extends Error {
    constructor(message: string, cause: unknown, readonly changed: ChangeSet | undefined, readonly plan?: PlanProgressSummary) {
        super(message, { cause });
    }
}

/**
 * The fields a full replacement sends, as the record holds them before this call's changes. A record that lacks a field
 * the call supplies is read with the call's value for that field alone.
 */
export function replacedFields<Patch extends object>(
    build: (current: unknown, patch?: Patch) => unknown,
    current: unknown,
    patch: Patch,
): unknown {
    const supplied: Record<string, unknown> = {};
    for (;;) {
        try {
            return build(current, supplied as Patch);
        } catch (err) {
            const key = err instanceof UnsafeUpdateError ? err.field.split(/[.[]/)[0] : undefined;
            if (key === undefined || !Object.hasOwn(patch, key) || Object.hasOwn(supplied, key)) throw err;
            supplied[key] = (patch as Record<string, unknown>)[key];
        }
    }
}

/**
 * A confirmed full-replacement write sends the body built at preview time. Clockify's routes take no version or
 * If-Match, so the record is read again just before each send. `stored` holds the fields the write replaces, as the
 * preview read them and before the call's own changes; `rebuild` reads them again the same way. When they differ,
 * someone changed the record after the preview, and the stored body would undo their change, also in a field this call
 * sets. The re-read narrows the race to the moment between this read and the send; it does not close it.
 */
export async function unchangedSincePreview(
    entity: string,
    id: string,
    stored: unknown,
    rebuild: () => Promise<unknown>,
): Promise<void> {
    let now: unknown;
    try {
        now = await rebuild();
    } catch (err) {
        if (!(err instanceof UnsafeUpdateError)) throw err;
    }
    if (now !== undefined && canonicalJson(now) === canonicalJson(stored)) return;
    throw new GuidedError("conflict", `The ${entity} ${id} changed after the preview. Nothing was applied, so that change stays.`, {
        hint: "Run the same call again with dry_run:true to preview the record as it is now, then confirm with the new token.",
        retryable: false,
    });
}

/** A delete whose archive step was applied and whose delete was not; `readBack` is the tool call that shows the record. */
export function deleteAfterUpdateError(action: string, err: unknown, update: EntityRef, readBack?: { tool: string; args: Record<string, unknown> }) {
    const partial = new PartialWorkflowError(
        `${update.type} ${update.id} was marked ${update.state}. Delete was not confirmed: ${clockifyErrorDetail(err)}`,
        err,
        { updated: [update] },
    );
    return errorResult(action, partial, {
        hint: `Read back ${update.type} ${update.id} to verify its current state before another deletion.`,
        retryable: false,
        ...(readBack && { tool: readBack.tool, args: readBack.args }),
    });
}

const PARTIALLY_APPLIED = "Part of this call was applied and stays. Read back the affected records before repeating the call.";

function staysApplied(changed: ChangeSet | undefined): boolean {
    const undone = new Set(changed?.deleted?.map(({ type, id }) => `${type} ${id}`));
    return [...(changed?.created ?? []), ...(changed?.updated ?? [])].some(({ type, id }) => !undone.has(`${type} ${id}`));
}

export function errorCodeForError(err: unknown): ClockifyErrorCode {
    const message = clockifyErrorDetail(err);
    const status = (err as { statusCode?: number } | null)?.statusCode;
    if (typeof err === "object" && err !== null && "name" in err && err.name === "AbortError") {
        return "aborted";
    }
    if (err instanceof InvalidToolArguments || err instanceof ConfirmationError) return "invalid_request";
    if (err instanceof ToolAuthorizationError) return "auth_or_permission";
    if (err instanceof RoleRestrictedError) return "role_access_restricted";
    if (err instanceof GuidedError) return err.code;
    return classifyClockifyError(err)?.code ?? errorCodeForStatus(status) ?? errorCodeForMessage(message);
}

export function errorResult(
    action: string,
    err: unknown,
    recovery?: string | RecoveryHint | RecoveryResolver,
): CallToolResult {
    const partial = err instanceof PartialWorkflowError ? err : undefined;
    if (partial) err = partial.cause;
    const acknowledged = err instanceof AcknowledgedWriteError ? err : undefined;
    if (acknowledged) err = acknowledged.cause;
    err = rateLimitRefusal(err);
    const message = partial?.message ?? acknowledged?.message ?? clockifyErrorDetail(err);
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
    } else if (err instanceof GuidedError) {
        envelope.recovery = { retryable: false, ...err.recovery };
    } else if (recovery) {
        const resolved = typeof recovery === "function" ? recovery(err, code) : recovery;
        const supplied = typeof resolved === "string" ? { hint: resolved } : resolved;
        envelope.recovery = { retryable: retryableForCode(code), ...supplied };
    } else {
        envelope.recovery = { hint: httpRecoveryHint(code) ?? recoveryForCode(code), retryable: retryableForCode(code) };
    }
    const changed = cleanChangeSet(partial?.changed);
    if (changed) envelope.changed = changed;
    if (partial?.plan) envelope.plan = partial.plan;
    if (staysApplied(changed)) {
        envelope.error.stage ??= "partially_applied";
        if (envelope.recovery.retryable) envelope.recovery = { retryable: false, hint: PARTIALLY_APPLIED };
    }
    const outcome = writeOutcome.getStore();
    if (!acknowledged && outcome?.needsVerification) {
        const { tool, args, hint } = envelope.recovery ?? {};
        // A Clockify error reply does not prove that the write was refused (AM-4), but its advice still applies.
        const replyAdvice = outcome.errorReply === true ? hint : undefined;
        envelope.recovery = {
            retryable: false,
            hint: [VERIFY_WRITE, replyAdvice].filter(Boolean).join(" "),
            ...(tool !== undefined && riskForTool(tool) === "read" && { tool, ...(args && { args }) }),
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
        const { tool, args, ...recovery } = envelope.recovery;
        const [offered] = offeredActions([{ tool, ...(args && { args }) }]);
        envelope.recovery = { ...recovery, ...(offered && routeDelegatedAction(offered)) };
    }
    const result: CallToolResult = {
        content: [{ type: "text", text: JSON.stringify(envelope) }],
        structuredContent: envelope,
        isError: true,
    };
    recordToolErrorOutcome(result, code, envelope.recovery.retryable ?? false);
    return result;
}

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
    return Object.keys(out).length > 0 ? out : undefined;
}

/** A name that more than one record has, or that only near ones have. The tool answers with a question and changes nothing. */
export class AmbiguousNameError extends Error {
    constructor(readonly noun: string, readonly value: string, readonly candidates: EntityRef[], readonly question?: string, readonly field?: string) {
        super(question ?? `multiple ${noun}s match ${JSON.stringify(value)}; provide an id`);
        this.name = "AmbiguousNameError";
    }
}

/** `field` is the argument that holds the name, for a task `taskId` and not a `projectId` or a title with the same text. */
export function whichRecord(action: string, { noun, value, candidates, question, field }: AmbiguousNameError, args: JsonRecord): CallToolResult {
    const kind = noun.split(" ").at(-1)!; // "category" of "expense category"
    const holders = Object.keys(args).filter((key) => [args[key]].flat().includes(value));
    return successResult(action, null, undefined, {
        clarification: {
            question: question ?? `More than one ${noun} is named ${JSON.stringify(value)}. Which one?`,
            field: field ?? holders.find((key) => key.startsWith(kind)) ?? holders.find((key) => /Ids?$/.test(key)) ?? holders[0] ?? kind,
            candidates,
        },
    });
}

export interface ToolConfig<InputArgs extends ZodRawShape = ZodRawShape> {
    title: string;
    description: string;
    inputSchema?: InputArgs;
    operationSchema?: JsonSchemaType;
    /** What the listing shows in place of `operationSchema`. The check does not change. */
    listedSchema?: JsonSchemaType;
    idempotent?: boolean;
    _meta?: JsonRecord;
}

export type ToolHandler<InputArgs extends ZodRawShape = ZodRawShape> = (
    args: ShapeOutput<InputArgs>,
    extra: ServerContext,
) => CallToolResult | Promise<CallToolResult>;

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
            invokeTool(server, extra, name, risk, recovery, args, () => handler(args, extra)),
    );
    recordRegisteredTool(server, name, registered);
}

function offerRepeatWhenRateLimited(result: CallToolResult, tool: string, args: JsonRecord): void {
    const envelope = result.structuredContent as ErrorEnvelope | undefined;
    if (!result.isError || !envelope) return;
    const code = envelope.error.code;
    if (code !== "rate_limited" && code !== "rate_limited_retry_after") return;
    if (envelope.recovery?.tool !== undefined && envelope.recovery.tool !== tool) return;
    envelope.recovery = {
        ...envelope.recovery,
        hint: "Clockify limits requests: wait retryAfterSeconds (a minute if absent), then run this call again.",
        ...routeDelegatedAction({ tool, args }),
    };
    result.content = [{ type: "text", text: JSON.stringify(envelope) }];
}

/** A confirmation uses up its token. A call that failed before anything was applied starts again with a preview, not with the same arguments. */
function offerNewPreview(result: CallToolResult, tool: string, args: JsonRecord): void {
    const envelope = result.structuredContent as ErrorEnvelope | undefined;
    if (!result.isError || envelope?.recovery?.retryable !== true) return;
    const { code } = envelope.error;
    const { retryAfterSeconds } = envelope.recovery;
    const wait = code === "rate_limited" || code === "rate_limited_retry_after" ? "Clockify limits requests: wait retryAfterSeconds (a minute if absent). " : "";
    envelope.recovery = {
        hint: `Nothing was applied, but the confirm_token is used up. ${wait}Run this call with dry_run:true, then confirm with the new token.`,
        retryable: false,
        ...(retryAfterSeconds !== undefined && { retryAfterSeconds }),
        ...routeDelegatedAction({ tool, args: { ...args, dry_run: true } }),
    };
    result.content = [{ type: "text", text: JSON.stringify(envelope) }];
}

const delegatingSurface = new AsyncLocalStorage<McpServer>();
function routeDelegatedAction(action: NextAction): NextAction {
    const server = delegatingSurface.getStore();
    if (!server) return action;
    const registered = registeredToolsFor(server);
    if (registered.get(action.tool)?.enabled) return action;
    const tool = riskForTool(action.tool) === "read" ? "clockify_tools_read" : "clockify_tools_write";
    if (!delegatedInvocation.getStore() && !registered.get(tool)?.enabled) return action;
    return { ...action, tool, args: { tool: action.tool, arguments: action.args ?? {} } };
}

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
        if (!target?.inputSchema) {
            const query = args.tool.replace(/^clockify_/, "").replaceAll("_", " ").trim().slice(0, 200);
            return errorResult(name, new InvalidToolArguments(`Unknown tool ${args.tool}`), query.length >= 2
                ? { tool: "clockify_tools_search", args: { query }, hint: "Search for the target tool by its name, or by the task." }
                : { hint: "Call clockify_tools_search with the task as query." });
        }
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

type GuardControlShape = {
    dry_run: z.ZodOptional<z.ZodBoolean>;
    confirm_token: z.ZodOptional<z.ZodString>;
};

type GuardedArgs<InputArgs extends ZodRawShape> = ShapeOutput<InputArgs & GuardControlShape>;

interface GuardedToolHandlers<InputArgs extends ZodRawShape, Preview> {
    /** Local input checks that need no request; they run before the preview. */
    validate?: (args: ShapeOutput<InputArgs>) => void | Promise<void>;
    preview: (
        args: ShapeOutput<InputArgs>,
        extra: ServerContext,
    ) => Preview | CallToolResult | Promise<Preview | CallToolResult>;
    /** `args` are the arguments of the preview: a confirmation with other arguments is refused. */
    execute: (
        storedPreview: Preview,
        extra: ServerContext,
        args: ShapeOutput<InputArgs>,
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
        confirm_token: z.string().optional(), // classifyGuardedCall refuses an empty one with the way to get a token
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
            invokeTool(server, extra, name, risk, recovery, args, async () => {
                const guardedArgs: GuardedArgs<InputArgs> = args;
                const transition = classifyGuardedCall<ShapeOutput<InputArgs>>(guardedArgs);

                switch (transition.kind) {
                    case "conflicting_controls":
                        return errorResult(
                            name,
                            new Error(
                                "invalid input: dry_run and confirm_token must not be supplied together",
                            ),
                            confirmWithoutDryRun(name, guardedArgs),
                        );
                    case "preview": {
                        const workspaceId = ctx.workspaceId;
                        const scope: ConfirmationScope = {
                            toolName: name,
                            workspaceId,
                            risk,
                            businessArgs: transition.businessArgs,
                        };
                        await handlers.validate?.(transition.businessArgs);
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
                        // The surface server knows the host: a server for exact operations has no connection of its own.
                        const asks = asksPerson(delegatingSurface.getStore() ?? server, extra, risk);
                        const answer = asks ? personsAnswer(extra) : "accept";
                        if (answer === undefined) {
                            const pending = await confirmationStore(ctx).read(transition.confirmToken, scope);
                            if (pending !== undefined) return askPerson(config.title, transition.businessArgs, pending, await recordsOf(ctx, transition.businessArgs, pending));
                        }
                        if (answer === "decline" || answer === "cancel") {
                            // An answer that comes after the token expired still counts: an error about the token would offer a new preview.
                            // Two questions can be open for one token. After a yes to the other one, the token is `unavailable` here.
                            const withdrawn = await confirmationStore(ctx).consume(transition.confirmToken, scope)
                                .then(() => true, (err: unknown) => err instanceof ConfirmationError && err.confirmation !== "unavailable");
                            throw notConfirmed(answer, withdrawn);
                        }
                        const storedPreview = (await confirmationStore(ctx).consume(
                            transition.confirmToken,
                            scope,
                        )) as Preview;
                        if (answer !== "accept") throw notConfirmed(answer);
                        let result: CallToolResult;
                        try {
                            result = await handlers.execute(storedPreview, extra, transition.businessArgs);
                        } catch (err) {
                            result = errorResult(name, err, recovery);
                        }
                        offerNewPreview(result, name, transition.businessArgs);
                        return result;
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

const toolContexts = new WeakMap<McpServer, Context>();

/** Lets a refused call name the workspace setting behind the refusal. */
export function bindToolContext(server: McpServer, ctx: Context): void {
    toolContexts.set(server, ctx);
}

async function explainForbidden(server: McpServer, name: string, result: CallToolResult): Promise<void> {
    const envelope = result.structuredContent as ErrorEnvelope | undefined;
    if (!result.isError || envelope?.error.status !== 403) return;
    const { code } = envelope.error;
    if (code !== "auth_or_permission" && !(code === "feature_unavailable" && explainsSwitchedOffFeature(name))) return;
    if (name === "clockify_status" || name === "clockify_doctor") return;
    const ctx = toolContexts.get(server);
    const access =
        ctx === undefined || ctx.setupError || !hasRecoveryHint(name) ? undefined : await ctx.workspaceAccess?.({ fresh: true }).catch(() => undefined);
    const explanation = offeredSentences(permissionHint(name, access, ctx?.workspaceId) ?? FORBIDDEN_HINT);
    const specific = envelope.changed !== undefined || envelope.recovery?.tool !== undefined;
    const verify = writeOutcome.getStore()?.needsVerification === true ? VERIFY_WRITE : undefined;
    envelope.recovery = specific
        ? { ...envelope.recovery, hint: [explanation, envelope.recovery?.hint].filter(Boolean).join(" "), retryable: false }
        : { hint: [explanation, verify].filter(Boolean).join(" "), retryable: false };
    result.content = [{ type: "text", text: JSON.stringify(envelope) }];
}

async function invokeTool(
    server: McpServer,
    extra: ServerContext,
    name: UnguardedToolName | GuardedToolName,
    risk: ToolRisk,
    recovery: string | RecoveryHint | RecoveryResolver | undefined,
    args: JsonRecord,
    handler: () => CallToolResult | InputRequiredResult | Promise<CallToolResult | InputRequiredResult>,
): Promise<CallToolResult | InputRequiredResult> {
    const startedAt = performance.now();
    let result: CallToolResult | undefined;
    const run = async () => {
        try {
            throwIfRequestAborted();
            await authorizeToolRequest(server, name);
            const outcome = await handler();
            // A question to the person is no outcome of the call: nothing is observed until the answer comes.
            if (isInputRequiredResult(outcome)) return outcome;
            result = outcome;
        } catch (err) {
            result = err instanceof AmbiguousNameError ? whichRecord(name, err, args) : errorResult(name, err, recovery);
        }
        if (risk === "read") offerRepeatWhenRateLimited(result, name, args);
        try {
            await explainForbidden(server, name, result);
        } finally {
            observeToolInvocation(server, name, risk, startedAt, result);
        }
        return result;
    };
    const surface = delegatingSurface.getStore() ?? server;
    const call = () => delegatingSurface.run(surface, () => readOnlyCall.run(isReadOnly(server), run));
    return withRequestSignal(extra, () => withRateLimitBudget(() => risk === "read" ? call() : writeOutcome.run({ needsVerification: false, timer: new Map() }, call)));
}

function registerValidatedTool<Args>(
    server: McpServer,
    name: string,
    config: Omit<ReturnType<typeof registrationConfig>, "inputSchema"> & { inputSchema: StandardSchemaWithJSON<unknown, Args> },
    handler: (args: Args, extra: ServerContext) => ReturnType<RegisteredTool["executor"]>,
): RegisteredTool {
    let schema = config.inputSchema;
    let callback = handler;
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
    const update: RegisteredTool["update"] = ({ callback: replacement, paramsSchema, ...rest }) => {
        if (replacement) callback = async (args, extra) => replacement(args, extra);
        if (paramsSchema) {
            schema = paramsSchema as StandardSchemaWithJSON<unknown, Args>;
        }
        if (typeof rest.name === "string") name = rest.name;
        registered.update({ ...rest, ...(paramsSchema ? { paramsSchema: wireSchema() } : {}) });
    };
    return new Proxy(registered, {
        get(target, property, receiver): unknown {
            if (property === "inputSchema") return schema;
            if (property === "update") return update;
            return Reflect.get(target, property, receiver);
        },
    });
}

export class InvalidToolArguments extends Error {}

/** The schema that checks as `checked` and is listed as `listed`. */
function listedAs<Output>(checked: StandardSchemaWithJSON<unknown, Output>, listed: JsonSchemaType | undefined): StandardSchemaWithJSON<unknown, Output> {
    if (listed === undefined) return checked;
    const standard = checked["~standard"];
    return { "~standard": { ...standard, jsonSchema: { ...standard.jsonSchema, input: () => listed } } };
}

const alwaysLoad = new Set(["clockify_status", "clockify_tools_search", "clockify_tools_read", "clockify_tools_write"]);
/**
 * Claude Code writes a text result over 50,000 characters to a file and gives the model only its path, unless the tool declares
 * a higher limit. A default page of a detailed report passes 50,000 (91,671 recorded), and so does a page of 100 entries. On the
 * lean list both run through the read executor.
 */
const longResults = new Set(["clockify_entries_list", "clockify_reports_detailed", "clockify_tools_read"]);
const LONG_RESULT_CHARS = 100_000;

function registrationConfig<InputArgs extends ZodRawShape>(
    server: McpServer,
    name: string,
    config: ToolConfig<InputArgs>,
    risk: ToolRisk,
    confirmation: "none" | "preview_token" | "target",
) {
    const { idempotent, inputSchema, operationSchema, listedSchema, _meta, title, description } = config;
    const ui = canonicalUiMetadata(_meta);
    const hints = hintsForTool(name, risk);
    return {
        title,
        description,
        inputSchema: listedInputSchema<unknown, ShapeOutput<InputArgs>>(
            server,
            name,
            operationSchema
                ? listedAs(fromJsonSchema<ShapeOutput<InputArgs>>(operationSchema), listedSchema)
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
            ...(longResults.has(name) ? { "anthropic/maxResultSizeChars": LONG_RESULT_CHARS } : {}),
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

function confirmWithoutDryRun(tool: string, controls: Record<string, unknown>): RecoveryHint | undefined {
    if (controls.dry_run !== false || typeof controls.confirm_token !== "string") return undefined;
    return {
        hint: "Confirm with confirm_token alone, without dry_run.",
        tool,
        args: { ...stripGuardControls(controls), confirm_token: controls.confirm_token.trim() },
        retryable: true,
    };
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
    const v = value as { content?: unknown; structuredContent?: { ok?: unknown } | null };
    return (
        Array.isArray(v.content) &&
        typeof v.structuredContent === "object" &&
        v.structuredContent !== null &&
        typeof v.structuredContent.ok === "boolean"
    );
}

export { entityId };
