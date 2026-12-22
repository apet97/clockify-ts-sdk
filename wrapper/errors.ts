import {
    CLOCKIFY_ERROR_CODES,
    errorCodeForMessage,
    recoveryForCode,
    retryableForCode,
    type ClockifyErrorCode,
} from "./error-codes.js";
import {
    errorsMatchSdkDelete,
    errorsMatchSdkDuplicate,
    errorsMatchSdkEnableRates,
    errorsMatchSdkFeature,
    errorsMatchSdkLocked,
    errorsMatchSdkManual,
    errorsMatchSdkMissing,
    errorsMatchSdkPlanBody,
    errorsMatchSdkPlanFallback,
    errorsMatchSdkRestricted,
} from "./generated/behavior-policy.js";
import { matches } from "./internal/policy-match.js";
import { rateLimitResetAtMs, retryAfterDelayMs } from "./src/core/headers.js";
import type { RawResponse } from "./src/core/index.js";
import { isClockifyRateLimitBody, ResponseTooLargeError } from "./src/core/request.js";
import { brandErrorClass } from "./src/errors/brand.js";
import { ClockifyApiError, ClockifyApiTimeoutError } from "./src/errors/index.js";

export { isClockifyRateLimitBody };
export { ClockifyResponseDecodeError } from "./src/errors/ClockifyApiError.js";
export {
    BadRequestError,
    ForbiddenError,
    MethodNotAllowedError,
    NotFoundError,
    UnauthorizedError,
} from "./src/api/errors/index.js";
export {
    CLOCKIFY_ERROR_CODES,
    errorCodeEntry,
    errorCodeForMessage,
    errorCodeForStatus,
    recoveryForCode,
    retryableForCode,
    type ClockifyErrorCode,
    type ClockifyErrorCodeEntry,
} from "./error-codes.js";
export { getRequestIdFromError } from "./composed-fetch.js";

interface SubclassOpts {
    statusCode?: number | undefined;
    body?: unknown;
    rawResponse?: RawResponse | undefined;
    cause?: unknown;
    message?: string | undefined;
}

abstract class PromotedApiError extends ClockifyApiError {
    protected constructor(name: string, opts: SubclassOpts, message = name) {
        const { statusCode, body, rawResponse, cause } = opts;
        super({ message: opts.message ?? message, statusCode, body, rawResponse, cause });
        const host: Partial<ErrorConstructor> = Error;
        host.captureStackTrace?.(this, new.target);
        this.name = name;
    }
}

export interface ClockifyErrorClassification {
    code: ClockifyErrorCode;
    recovery: string;
    retryable: boolean;
    statusCode?: number;
    serverCode?: string;
    message: string;
}

export class RateLimitError extends PromotedApiError {
    public readonly retryAfterMs: number | undefined;
    public readonly rateLimitResetAt: Date | undefined;

    constructor(opts: SubclassOpts) {
        super("RateLimitError", opts);
        const headers = opts.rawResponse?.headers;
        this.retryAfterMs = parseRetryAfterMs(headers);
        this.rateLimitResetAt = parseRateLimitResetAt(headers);
    }
}

export class ConflictError extends PromotedApiError {
    constructor(opts: SubclassOpts) {
        super("ConflictError", opts);
    }
}

export class InternalServerError extends PromotedApiError {
    constructor(opts: SubclassOpts) {
        super("InternalServerError", opts);
    }
}

export class ServiceUnavailableError extends PromotedApiError {
    constructor(opts: SubclassOpts) {
        super("ServiceUnavailableError", opts);
    }
}

export class ClockifyConnectionError extends PromotedApiError {
    constructor(opts: SubclassOpts) {
        super("ClockifyConnectionError", opts);
    }
}

export class ClockifyAbortError extends PromotedApiError {
    constructor(opts: SubclassOpts) {
        super("ClockifyAbortError", opts);
    }
}

export class AddonTokenRestrictionError extends PromotedApiError {
    public readonly method: string;
    public readonly path: string;
    public readonly code: ClockifyErrorCode = "addon_token_restricted";
    constructor(opts: SubclassOpts & { method: string; path: string }) {
        super(
            "AddonTokenRestrictionError",
            opts,
            "Clockify does not allow add-ons to call " + opts.method + " " + opts.path +
                " — this endpoint is outside the add-on token's reach regardless of manifest scopes.",
        );
        this.method = opts.method;
        this.path = opts.path;
    }
}

for (const [name, type] of Object.entries({
    RateLimitError, ConflictError, InternalServerError, ServiceUnavailableError,
    ClockifyConnectionError, ClockifyAbortError, AddonTokenRestrictionError,
})) {
    brandErrorClass(type, name);
}

const STATUS_TO_CTOR = new Map<number, new (o: SubclassOpts) => ClockifyApiError>([
    [409, ConflictError],
    [429, RateLimitError],
    [500, InternalServerError],
    [503, ServiceUnavailableError],
]);

export function promoteApiError(err: unknown): unknown {
    return preserveAmbiguousAttempt(err, promoteUnlatched(err));
}

function preserveAmbiguousAttempt(err: unknown, promoted: unknown): unknown {
    if (promoted !== err && hadAmbiguousAttempt(err) && typeof promoted === "object" && promoted !== null) {
        ambiguousWrites.add(promoted);
    }
    return promoted;
}

const ambiguousWrites = ((globalThis as Record<symbol, unknown>)[Symbol.for("@apet97/clockify115-sdk.ambiguousWrites")] ??=
    new WeakSet<object>()) as WeakSet<object>;
const AMBIGUOUS_WRITE = Symbol.for("@apet97/clockify115-sdk.ambiguousWrite");

function hadAmbiguousAttempt(err: unknown): boolean {
    const marked = (value: unknown) => typeof value === "object" && value !== null &&
        (ambiguousWrites.has(value) || (value as Record<symbol, unknown>)[AMBIGUOUS_WRITE] === true);
    return marked(err) || (err instanceof ClockifyApiError && marked(err.rawResponse));
}

const BODY_READ_FAILED = Symbol.for("@apet97/clockify115-sdk.bodyReadFailed");

function promoteUnlatched(err: unknown): unknown {
    if (!(err instanceof ClockifyApiError)) return err;
    if (err instanceof ClockifyConnectionError || err instanceof ClockifyAbortError) {
        return err;
    }
    const { statusCode, body, rawResponse, cause, message } = err;

    if (Reflect.get(err, BODY_READ_FAILED) === true) {
        const text = statusCode == null ? message : withoutStatusLine(message, statusCode);
        return new ClockifyConnectionError({ statusCode, body, rawResponse, cause, message: text });
    }

    if (statusCode == null) {
        if (isAbortCause(cause)) {
            return new ClockifyAbortError({ statusCode, body, rawResponse, cause, message });
        }
        if (cause != null) {
            return new ClockifyConnectionError({ statusCode, body, rawResponse, cause, message });
        }
        return err;
    }

    const Ctor = STATUS_TO_CTOR.get(statusCode);
    if (Ctor == null) return err;
    if (err instanceof Ctor) return err;
    return new Ctor({ statusCode, body, rawResponse, cause, message: withoutStatusLine(message, statusCode) });
}

function withoutStatusLine(message: string, statusCode: number): string | undefined {
    const line = `Status code: ${statusCode}`;
    if (message === line) return undefined;
    return message.endsWith(`\n${line}`) ? message.slice(0, -(line.length + 1)) : message;
}

export function classifyClockifyError(err: unknown): ClockifyErrorClassification | undefined {
    const promoted = promoteApiError(err);
    const classify = (code: ClockifyErrorCode, message: string): ClockifyErrorClassification => ({
        code,
        recovery: recoveryForCode(code),
        retryable: retryableForCode(code),
        message,
    });
    if (promoted instanceof ClockifyApiTimeoutError) {
        const timedOut = classify("connection_error", promoted.message);
        if (promoted.statusCode != null) timedOut.statusCode = promoted.statusCode;
        return timedOut;
    }
    if (!(promoted instanceof ClockifyApiError)) return undefined;

    const classification = classify(stableCodeForClockifyError(promoted), promoted.message);
    if (promoted.statusCode != null) classification.statusCode = promoted.statusCode;

    const serverCode = getErrorCode(promoted);
    if (serverCode != null) classification.serverCode = serverCode;

    return classification;
}

export function getStableErrorCode(err: unknown): ClockifyErrorCode | undefined {
    return classifyClockifyError(err)?.code;
}

/** definitely-failed: the write provably never left the SDK. possibly-committed: it was sent and any answer or failure followed. */
export type WriteOutcomeClassification = "possibly-committed" | "definitely-failed" | "unknown";

/** What a multi-step operation completed before one of its steps failed. */
export interface PartialOperation {
    /** The kind of record the operation works on, such as "project", "client" or "invoice". */
    readonly entity: string;
    readonly id: string;
    /** The steps Clockify acknowledged, in order, such as "archive" or "update". */
    readonly applied: readonly string[];
    /** The step that failed, such as "delete" or "read-back". */
    readonly failed: string;
    /** A failed read or a refused step changed nothing. Read back an unknown step by marker. */
    readonly failedOutcome: "not-applied" | "unknown";
}

/** Records completed steps. A wrapped error retains the original type, status and body. */
export class PartialOperationError extends Error {
    declare readonly operation: PartialOperation;

    constructor(message: string, operation: PartialOperation, options?: ErrorOptions) {
        super(message, options);
        this.name = "PartialOperationError";
        Object.defineProperty(this, "operation", { value: operation, enumerable: true });
    }

    /** The error of the failed step, with what was applied before it. */
    static wrap(cause: unknown, message: string, operation: PartialOperation): PartialOperationError {
        if (!(cause instanceof Error)) return new PartialOperationError(message, operation, { cause });
        const wrapped = Object.create(cause) as PartialOperationError;
        try {
            void wrapped.name;
        } catch {
            const own = new PartialOperationError(message, operation, { cause });
            Object.defineProperty(own, "name", { value: cause.name, writable: true, configurable: true });
            return own;
        }
        Object.defineProperty(wrapped, PARTIAL_OPERATION_BRAND, { value: true });
        Object.defineProperty(wrapped, "message", { value: message, writable: true, configurable: true });
        Object.defineProperty(wrapped, "cause", { value: cause, writable: true, configurable: true });
        Object.defineProperty(wrapped, "operation", { value: operation, enumerable: true });
        return wrapped;
    }
}
const PARTIAL_OPERATION_BRAND = Symbol.for("@apet97/clockify115-sdk.errors.PartialOperationError");
brandErrorClass(PartialOperationError, "PartialOperationError");

/** Identifies a write that never left the SDK, an uncertain write or an unrecognized error. */
export function classifyWriteOutcome(err: unknown): WriteOutcomeClassification {
    if (hadAmbiguousAttempt(err)) return "possibly-committed";
    if (err instanceof Error && err.name === "RedirectNotAllowedError" && "status" in err) {
        return err.status === undefined ? "definitely-failed" : "possibly-committed";
    }
    if (err instanceof ClockifyApiTimeoutError) {
        return Reflect.get(err, NOT_SENT) === true ? "definitely-failed" : "possibly-committed";
    }
    if (err instanceof Error && (err.name === "AbortError" || err.name === "TimeoutError" ||
        err instanceof ResponseTooLargeError || err.cause instanceof ResponseTooLargeError)) {
        return "possibly-committed";
    }
    // The client's write policy refused the call before anything was sent. This comes after the abort check:
    // an abort reason can be one object for several calls, so a mark on it proves nothing about this one.
    if (typeof err === "object" && err !== null && Reflect.get(err, NOT_SENT) === true) return "definitely-failed";
    const promoted = promoteApiError(err);
    if (!(promoted instanceof ClockifyApiError)) return "unknown";
    const status = promoted.statusCode;
    if (promoted instanceof ClockifyConnectionError) {
        return status == null && failedToConnect(promoted.cause) ? "definitely-failed" : "possibly-committed";
    }
    // AM-4: a reply proves non-application only with an applied claim of "no" for that operation,
    // status and token type. The model has none, so every answered write is uncertain, including
    // a 429 with either Clockify rate-limit message and any other error reply.
    return "possibly-committed";
}

/**
 * Whether a failed write was refused by Clockify's own rate limit: one 429 whose body `message` is
 * "Too many requests!" or "Too many requests" (`rate.apiKey.applied` and `rate.addon.applied` record that such
 * a write is not applied). A 429 with any other body may come from something in front of Clockify, and a call
 * whose earlier attempt was ambiguous may have applied already: both stay possibly committed.
 */
export function isClockifyRateLimitRefusal(err: unknown): boolean {
    if (hadAmbiguousAttempt(err)) return false;
    const promoted = promoteApiError(err);
    return promoted instanceof ClockifyApiError && !(promoted instanceof ClockifyConnectionError) &&
        promoted.statusCode === 429 && Reflect.get(promoted, BODY_READ_FAILED) !== true &&
        Reflect.get(err as object, BODY_READ_FAILED) !== true && isClockifyRateLimitBody(promoted.body);
}

const NOT_SENT = Symbol.for("@apet97/clockify115-sdk.notSent");

const NEVER_CONNECTED_CODES = new Set([
    "ECONNREFUSED",
    "ENOTFOUND",
    "EAI_AGAIN",
    "UND_ERR_CONNECT_TIMEOUT",
    "DEPTH_ZERO_SELF_SIGNED_CERT",
    "SELF_SIGNED_CERT_IN_CHAIN",
    "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
    "UNABLE_TO_GET_ISSUER_CERT",
    "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
    "CERT_SIGNATURE_FAILURE",
    "CERT_NOT_YET_VALID",
    "CERT_HAS_EXPIRED",
    "CERT_CHAIN_TOO_LONG",
    "CERT_REVOKED",
    "CERT_UNTRUSTED",
    "CERT_REJECTED",
    "ERR_TLS_CERT_ALTNAME_INVALID",
    "ERR_TLS_HANDSHAKE_TIMEOUT",
]);

const CONNECT_ERROR_DEPTH = 2;

function failedToConnect(cause: unknown): boolean {
    let link = cause;
    for (let depth = 0; depth < CONNECT_ERROR_DEPTH && typeof link === "object" && link !== null; depth++) {
        const code = (link as { code?: unknown }).code;
        if (typeof code === "string" && NEVER_CONNECTED_CODES.has(code)) return true;
        link = (link as { cause?: unknown }).cause;
    }
    return false;
}

function stableCodeForClockifyError(err: ClockifyApiError): ClockifyErrorCode {
    if (err instanceof ClockifyAbortError || (err.statusCode == null && isAbortCause(err.cause))) {
        return "aborted";
    }
    if (err instanceof ClockifyConnectionError) return "connection_error";

    if (err instanceof AddonTokenRestrictionError) return "addon_token_restricted";
    if (err.statusCode === 401 && bodyMentionsAddonRestriction(err.body)) {
        return "addon_token_restricted";
    }

    if (
        (err.statusCode === 401 || err.statusCode === 403) &&
        mentionsSubscriptionPlanRestriction(err.message, err.body)
    ) {
        return "feature_unavailable";
    }

    if (err.statusCode === 429 && parseRetryAfterMs(err.rawResponse?.headers) != null) {
        return "rate_limited_retry_after";
    }

    const text = errorText(err.message, err.body);
    if (err.statusCode === 400 && matches(errorsMatchSdkDelete, text)) {
        return "active_resource_delete_blocked";
    }

    // A create or rename whose name another client, tag, task, project, user group or custom field holds (spec/evidence/recordings/write-errors.json).
    if (err.statusCode === 400 && matches(errorsMatchSdkDuplicate, text)) return "name_reserved_after_delete";

    if (err.statusCode === 403) {
        if (getErrorCode(err) === "4030" || matches(errorsMatchSdkManual, text)) {
            return "manual_time_tracking_disabled";
        }
        if (matches(errorsMatchSdkLocked, text)) return "entry_locked";
        if (getErrorCode(err) === "4005") return "entry_approved";
        if (matches(errorsMatchSdkEnableRates, text)) return "feature_unavailable";
    }

    if (
        err.statusCode === 400 &&
        (matches(errorsMatchSdkFeature, text) || /^(4000|4033|40999)$/.test(getErrorCode(err) ?? ""))
    ) {
        return "feature_unavailable";
    }

    if (err.statusCode === 400 && matches(errorsMatchSdkMissing, text)) {
        return "not_found";
    }

    const byStatus = errorCodeForSdkStatus(err.statusCode);
    if (byStatus != null) return byStatus;

    return errorCodeForMessage(text);
}

function errorText(message: string, body: unknown): string {
    const text = bodyText(body);
    return text === undefined ? message : `${message}\n${text}`;
}

function bodyText(body: unknown): string | undefined {
    if (typeof body === "string") return body;
    if (body != null && typeof body === "object") {
        const bodyMessage = (body as { message?: unknown }).message;
        if (typeof bodyMessage === "string") return bodyMessage;
        const nested = (body as { error?: { message?: unknown } }).error?.message;
        if (typeof nested === "string") return nested;
    }
    return undefined;
}

function mentionsSubscriptionPlanRestriction(message: string, body: unknown): boolean {
    const text = bodyText(body);
    if (text !== undefined) return matches(errorsMatchSdkPlanBody, text.trim());
    return matches(errorsMatchSdkPlanFallback, message);
}

function errorCodeForSdkStatus(status: number | undefined): ClockifyErrorCode | undefined {
    if (status == null) return undefined;
    return CLOCKIFY_ERROR_CODES.find(
        (entry) =>
            (entry.surfaces as readonly string[]).includes("sdk") &&
            (entry.httpStatus as readonly number[]).includes(status),
    )?.code;
}

function isAbortCause(cause: unknown): cause is { readonly name: "AbortError" } {
    if (cause == null) return false;
    if (typeof cause !== "object") return false;
    const name = (cause as { name?: unknown }).name;
    return name === "AbortError";
}

/** Whether Clockify answered with an error, or the client could not send or read a call. A client timeout is not one: ask isConnectionError. */
export function isClockifyApiError(err: unknown): err is ClockifyApiError {
    return err instanceof ClockifyApiError;
}

export function isRateLimitError(err: unknown): err is RateLimitError {
    return err instanceof ClockifyApiError && err.statusCode === 429;
}

export function isConflictError(err: unknown): err is ConflictError {
    return err instanceof ClockifyApiError && err.statusCode === 409;
}

export function isInternalServerError(err: unknown): err is InternalServerError {
    return err instanceof ClockifyApiError && err.statusCode === 500;
}

export function isServiceUnavailableError(err: unknown): err is ServiceUnavailableError {
    return err instanceof ClockifyApiError && err.statusCode === 503;
}

/**
 * Whether a call got no usable answer: the connection failed, the body was lost, or the client's timeout fired.
 * True for exactly the errors that classifyClockifyError calls connection_error, promoted or not. Repeat only a read:
 * a write may have been applied, so ask classifyWriteOutcome and read the record back.
 */
export function isConnectionError(err: unknown): err is ClockifyConnectionError | ClockifyApiTimeoutError {
    const promoted = promoteApiError(err);
    return promoted instanceof ClockifyConnectionError || promoted instanceof ClockifyApiTimeoutError;
}

export function isAbortError(
    err: unknown,
): err is ClockifyAbortError | { readonly name: "AbortError" } {
    return err instanceof ClockifyAbortError || isAbortCause(err) ||
        (err instanceof ClockifyApiError && err.statusCode == null && isAbortCause(err.cause));
}

interface HeaderReader {
    get(name: string): string | null;
}

function parseRetryAfterMs(headers: HeaderReader | undefined): number | undefined {
    if (headers == null) return undefined;
    const retryAfter = headers.get("Retry-After") ?? headers.get("retry-after");
    if (retryAfter != null) {
        const delay = retryAfterDelayMs(retryAfter);
        if (delay !== undefined) return delay;
    }
    const reset = headers.get("X-RateLimit-Reset") ?? headers.get("x-ratelimit-reset");
    if (reset != null) {
        const resetAt = rateLimitResetAtMs(reset);
        if (resetAt !== undefined) {
            const dateMs = resetAt - Date.now();
            if (dateMs > 0) return dateMs;
        }
    }
    return undefined;
}

const DELAY_SECONDS = /^\s*-?\d+(?:\.\d+)?\s*$/;

function parseRateLimitResetAt(headers: HeaderReader | undefined): Date | undefined {
    if (headers == null) return undefined;
    const reset = headers.get("X-RateLimit-Reset") ?? headers.get("x-ratelimit-reset");
    if (reset != null) {
        const resetAt = rateLimitResetAtMs(reset);
        if (resetAt !== undefined) return new Date(resetAt);
    }
    const retryAfter = headers.get("Retry-After") ?? headers.get("retry-after");
    if (retryAfter != null) {
        if (DELAY_SECONDS.test(retryAfter)) {
            const delay = retryAfterDelayMs(retryAfter);
            if (delay !== undefined) return new Date(Date.now() + delay);
        } else {
            const date = new Date(retryAfter);
            if (Number.isFinite(date.getTime())) return date;
        }
    }
    return undefined;
}

export function getErrorCode(err: unknown): string | undefined {
    if (!(err instanceof ClockifyApiError)) return undefined;
    const body = err.body;
    if (body == null || typeof body !== "object") return undefined;
    const direct = normalizeBodyCode((body as { code?: unknown }).code);
    if (direct != null) return direct;
    return normalizeBodyCode((body as { error?: { code?: unknown } }).error?.code);
}

/**
 * Text for the person who made the call: Clockify's own sentence from the body of an error reply. It can repeat what was sent.
 * A body without a sentence (none, empty, a code alone, an HTML page) gives the error's message instead, which is the class
 * name and the status line for a reply. An error that is not from Clockify gives its message.
 * A PartialOperationError keeps its message, which says what was applied, before the sentence.
 */
export function clockifyErrorDetail(err: unknown): string {
    if (!(err instanceof ClockifyApiError)) return err instanceof Error ? err.message : String(err);
    const sentence = bodyText(err.body)?.trim();
    if (!sentence || sentence.startsWith("<")) return err.message;
    return err instanceof PartialOperationError ? `${err.message}\n${sentence}` : sentence;
}

function normalizeBodyCode(value: unknown): string | undefined {
    if (typeof value === "string") return value.length > 0 ? value : undefined;
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
    return undefined;
}

function bodyMentionsAddonRestriction(body: unknown): boolean {
    if (typeof body === "string") return matches(errorsMatchSdkRestricted, body);
    if (body != null && typeof body === "object") {
        const b = body as { message?: unknown; error?: unknown; code?: unknown };
        for (const v of [b.message, b.error, b.code]) {
            if (typeof v === "string" && matches(errorsMatchSdkRestricted, v)) return true;
        }
    }
    return false;
}

export function mapAddonTokenRestriction(
    err: unknown,
    opts: { authScheme: "addonToken" | "apiKey"; method?: string; path?: string },
): unknown {
    if (opts.authScheme !== "addonToken") return err;
    if (!(err instanceof ClockifyApiError)) return err;
    if (err.statusCode !== 401) return err;
    if (!bodyMentionsAddonRestriction(err.body)) return err;
    return preserveAmbiguousAttempt(err, new AddonTokenRestrictionError({
        method: opts.method ?? "?",
        path: opts.path ?? "?",
        statusCode: err.statusCode,
        body: err.body,
        rawResponse: err.rawResponse,
        cause: err.cause,
    }));
}
