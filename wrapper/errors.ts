import {
    CLOCKIFY_ERROR_CODES,
    errorCodeForMessage,
    recoveryForCode,
    retryableForCode,
    type ClockifyErrorCode,
} from "./error-codes.js";
import { rateLimitResetAtMs, retryAfterDelayMs } from "./src/core/headers.js";
import type { RawResponse } from "./src/core/index.js";
import { brandErrorClass } from "./src/errors/brand.js";
import { ClockifyApiError, ClockifyApiTimeoutError } from "./src/errors/index.js";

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

function generatedErrorOptions(
    opts: SubclassOpts,
    message: string,
): {
    message: string;
    statusCode?: number;
    body?: unknown;
    rawResponse?: RawResponse;
    cause?: unknown;
} {
    return {
        message,
        ...(opts.statusCode !== undefined ? { statusCode: opts.statusCode } : {}),
        ...(opts.body !== undefined ? { body: opts.body } : {}),
        ...(opts.rawResponse !== undefined ? { rawResponse: opts.rawResponse } : {}),
        ...(opts.cause !== undefined ? { cause: opts.cause } : {}),
    };
}

export interface ClockifyErrorClassification {
    code: ClockifyErrorCode;
    recovery: string;
    retryable: boolean;
    statusCode?: number;
    serverCode?: string;
    message: string;
}

export class RateLimitError extends ClockifyApiError {
    public readonly retryAfterMs: number | undefined;
    public readonly rateLimitResetAt: Date | undefined;

    constructor(opts: SubclassOpts) {
        super(generatedErrorOptions(opts, opts.message ?? "RateLimitError"));
        Object.setPrototypeOf(this, new.target.prototype);
        if (Error.captureStackTrace) Error.captureStackTrace(this, this.constructor);
        this.name = "RateLimitError";
        const headers = opts.rawResponse?.headers;
        this.retryAfterMs = parseRetryAfterMs(headers);
        this.rateLimitResetAt = parseRateLimitResetAt(headers);
    }
}

export class ConflictError extends ClockifyApiError {
    constructor(opts: SubclassOpts) {
        super(generatedErrorOptions(opts, opts.message ?? "ConflictError"));
        Object.setPrototypeOf(this, new.target.prototype);
        if (Error.captureStackTrace) Error.captureStackTrace(this, this.constructor);
        this.name = "ConflictError";
    }
}

export class InternalServerError extends ClockifyApiError {
    constructor(opts: SubclassOpts) {
        super(generatedErrorOptions(opts, opts.message ?? "InternalServerError"));
        Object.setPrototypeOf(this, new.target.prototype);
        if (Error.captureStackTrace) Error.captureStackTrace(this, this.constructor);
        this.name = "InternalServerError";
    }
}

export class ServiceUnavailableError extends ClockifyApiError {
    constructor(opts: SubclassOpts) {
        super(generatedErrorOptions(opts, opts.message ?? "ServiceUnavailableError"));
        Object.setPrototypeOf(this, new.target.prototype);
        if (Error.captureStackTrace) Error.captureStackTrace(this, this.constructor);
        this.name = "ServiceUnavailableError";
    }
}

export class ClockifyConnectionError extends ClockifyApiError {
    constructor(opts: SubclassOpts) {
        super(generatedErrorOptions(opts, opts.message ?? "ClockifyConnectionError"));
        Object.setPrototypeOf(this, new.target.prototype);
        if (Error.captureStackTrace) Error.captureStackTrace(this, this.constructor);
        this.name = "ClockifyConnectionError";
    }
}

export class ClockifyAbortError extends ClockifyApiError {
    constructor(opts: SubclassOpts) {
        super(generatedErrorOptions(opts, opts.message ?? "ClockifyAbortError"));
        Object.setPrototypeOf(this, new.target.prototype);
        if (Error.captureStackTrace) Error.captureStackTrace(this, this.constructor);
        this.name = "ClockifyAbortError";
    }
}

export class AddonTokenRestrictionError extends ClockifyApiError {
    public readonly method: string;
    public readonly path: string;
    public readonly code: ClockifyErrorCode = "addon_token_restricted";
    constructor(opts: SubclassOpts & { method: string; path: string }) {
        super(
            generatedErrorOptions(
                opts,
                opts.message ??
                    `Clockify does not allow add-ons to call ${opts.method} ${opts.path} — this endpoint is outside the add-on token's reach regardless of manifest scopes.`,
            ),
        );
        Object.setPrototypeOf(this, new.target.prototype);
        if (Error.captureStackTrace) Error.captureStackTrace(this, this.constructor);
        this.name = "AddonTokenRestrictionError";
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

// The objects of a write whose earlier attempt was ambiguous, which the generated request and composed-fetch mark,
// shared through the global symbol registry. A WeakSet rather than a property: a hook can freeze the Response or
// error it is handed. An object that carries the AMBIGUOUS_WRITE property counts too.
const ambiguousWrites = ((globalThis as Record<symbol, unknown>)[Symbol.for("@apet97/clockify115-sdk.ambiguousWrites")] ??=
    new WeakSet<object>()) as WeakSet<object>;
const AMBIGUOUS_WRITE = Symbol.for("@apet97/clockify115-sdk.ambiguousWrite");

function hadAmbiguousAttempt(err: unknown): boolean {
    const marked = (value: unknown) => typeof value === "object" && value !== null &&
        (ambiguousWrites.has(value) || (value as Record<symbol, unknown>)[AMBIGUOUS_WRITE] === true);
    return marked(err) || (err instanceof ClockifyApiError && marked(err.rawResponse));
}

// Set by the generated request on a 2xx whose connection failed while its body
// was read: a transport failure that keeps the status the server answered.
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
    /**
     * "not-applied": the failed step changed nothing (Clockify refused it, or it was a read).
     * "unknown": it may have been applied (a timeout, a 5xx, a lost answer); read the record back before repeating it.
     */
    readonly failedOutcome: "not-applied" | "unknown";
}

/**
 * A step of a multi-step operation failed after earlier steps were applied. `operation` says which. `cause` is the
 * error of the failed step. An error made by {@link PartialOperationError.wrap} still matches every `instanceof` check
 * that matched that error, and keeps its `statusCode` and `body`.
 */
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
            // An error that keeps internal state, such as a DOMException, cannot serve as a prototype. Its name is kept,
            // so checks by name (an AbortError) still match.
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

export function classifyWriteOutcome(err: unknown): WriteOutcomeClassification {
    if (hadAmbiguousAttempt(err)) return "possibly-committed";
    if (err instanceof ClockifyApiTimeoutError) {
        return Reflect.get(err, NOT_SENT) === true ? "definitely-failed" : "possibly-committed";
    }
    if (err instanceof Error && (err.name === "AbortError" || err.name === "TimeoutError")) {
        return "possibly-committed";
    }
    const promoted = promoteApiError(err);
    if (!(promoted instanceof ClockifyApiError)) return "unknown";
    const status = promoted.statusCode;
    // A connection error with a status lost the body of an answer the server
    // already sent; one without a status never got an answer, and only a
    // failure to connect at all proves nothing was sent.
    if (promoted instanceof ClockifyConnectionError) {
        return status == null && failedToConnect(promoted.cause) ? "definitely-failed" : "possibly-committed";
    }
    if (status == null) return "possibly-committed";
    if (status >= 500) return "possibly-committed";
    if (status >= 400) return "definitely-failed";
    return "unknown";
}

// Set by the generated request on a timeout whose attempt a request pacer held
// unsent, when no earlier attempt of the call was ambiguous.
const NOT_SENT = Symbol.for("@apet97/clockify115-sdk.notSent");

// Codes Node and undici give only to a connection that was never made (DNS,
// TCP connect, the TLS certificate checks of the handshake), so no request byte
// left the machine. The certificate codes are the ones Node documents for a
// refused certificate; any other code, however it is spelled, proves nothing.
// Node's fetch puts them on the cause of its "fetch failed" TypeError, which is
// itself the SDK error's cause. Anything else, a reset or a code-less error
// from another runtime, may have reached the server.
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

function failedToConnect(cause: unknown): boolean {
    let link = cause;
    for (let depth = 0; depth < 2 && typeof link === "object" && link !== null; depth++) {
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

    if (err.statusCode === 400 && mentionsActiveDeleteBlock(err.message, err.body)) {
        return "active_resource_delete_blocked";
    }

    if (err.statusCode === 403) {
        if (getErrorCode(err) === "4030" || /manual time tracking disabled/i.test(errorText(err.message, err.body))) {
            return "manual_time_tracking_disabled";
        }
        if (mentionsLockedEntry(err.message, err.body)) return "entry_locked";
        if (getErrorCode(err) === "4005") return "entry_approved";
        if (/enable rates in your workspace settings/i.test(errorText(err.message, err.body))) return "feature_unavailable";
    }

    if (
        err.statusCode === 400 &&
        (mentionsDisabledWorkspaceFeature(err.message, err.body) || /^(4000|4033|40999)$/.test(getErrorCode(err) ?? ""))
    ) {
        return "feature_unavailable";
    }

    if (err.statusCode === 400 && mentionsResourceNotFound(err.message, err.body)) {
        return "not_found";
    }

    const byStatus = errorCodeForSdkStatus(err.statusCode);
    if (byStatus != null) return byStatus;

    return errorCodeForMessage(errorText(err.message, err.body));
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

function mentionsActiveDeleteBlock(message: string, body: unknown): boolean {
    return /cannot delete an active (project|task|client)|(?:policy|category) must be archived (?:in order )?to be deleted/i.test(
        errorText(message, body),
    );
}

function mentionsLockedEntry(message: string, body: unknown): boolean {
    return /can't (?:edit locked (?:time entry|expense)|set expense to locked date)/i.test(errorText(message, body));
}

function mentionsDisabledWorkspaceFeature(message: string, body: unknown): boolean {
    return /original time view is disabled|break feature is not enabled|not supported on current plan/i.test(errorText(message, body));
}

function mentionsResourceNotFound(message: string, body: unknown): boolean {
    return /does(?:n'?t| not) (?:belong to|exist)/i.test(errorText(message, body));
}

function mentionsSubscriptionPlanRestriction(message: string, body: unknown): boolean {
    const text = bodyText(body);
    if (text !== undefined) return /^wrong subscription plan$/i.test(text.trim());
    return /^[^\S\n]*wrong subscription plan[^\S\n]*$/im.test(message);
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

export function isConnectionError(err: unknown): err is ClockifyConnectionError {
    return err instanceof ClockifyConnectionError;
}

export function isAbortError(
    err: unknown,
): err is ClockifyAbortError | { readonly name: "AbortError" } {
    return err instanceof ClockifyAbortError || isAbortCause(err);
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

export function clockifyErrorDetail(err: unknown): string {
    if (!(err instanceof ClockifyApiError)) return err instanceof Error ? err.message : String(err);
    return errorText(err.message, err.body);
}

function normalizeBodyCode(value: unknown): string | undefined {
    if (typeof value === "string") return value.length > 0 ? value : undefined;
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
    return undefined;
}

const ADDON_RESTRICTION_MARKER = "API is not accessible" as const;

function bodyMentionsAddonRestriction(body: unknown): boolean {
    if (typeof body === "string") return body.includes(ADDON_RESTRICTION_MARKER);
    if (body != null && typeof body === "object") {
        const b = body as { message?: unknown; error?: unknown; code?: unknown };
        for (const v of [b.message, b.error, b.code]) {
            if (typeof v === "string" && v.includes(ADDON_RESTRICTION_MARKER)) return true;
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
