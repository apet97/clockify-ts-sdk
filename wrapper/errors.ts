/**
 * Status-specific subclasses of `ClockifyApiError` + helpers.
 *
 * Lets callers narrow on `instanceof RateLimitError` (etc.) with
 * structured fields like `retryAfterMs`, instead of digging into
 * `err.statusCode === 429 && err.rawResponse.headers.get("retry-after")`.
 *
 * The generated client throws the base `ClockifyApiError` for any
 * status code that isn't documented in the OpenAPI spec for that
 * endpoint. To get the typed subclass, call `promoteApiError(err)` at
 * the catch site:
 *
 * ```ts
 * try { await client.tags.create(...); }
 * catch (err) {
 *     const e = promoteApiError(err);
 *     if (e instanceof RateLimitError) {
 *         await sleep(e.retryAfterMs ?? 1000);
 *         // retry
 *     } else { throw e; }
 * }
 * ```
 *
 * The subclasses extend `ClockifyApiError`, so existing
 * `catch (err) { if (err instanceof ClockifyApiError) ... }` patterns
 * keep working unchanged.
 */
import {
    CLOCKIFY_ERROR_CODES,
    errorCodeForMessage,
    recoveryForCode,
    retryableForCode,
    type ClockifyErrorCode,
} from "./error-codes.js";
import { retryAfterDelayMs } from "./src/core/headers.js";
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
    /** HTTP status code. Optional for the non-status-code subclasses
     *  (`ClockifyConnectionError`, `ClockifyAbortError`); required in
     *  spirit for every other subclass (`RateLimitError`, `ConflictError`,
     *  etc.) but typed as optional so the non-status branch in
     *  `promoteApiError` can construct cleanly. */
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
    /** Stable cross-surface recovery code from `docs/error-codes.json`. */
    code: ClockifyErrorCode;
    /** Human/actionable recovery hint for `code`. */
    recovery: string;
    /** Whether the failure is generally safe to retry with backoff. */
    retryable: boolean;
    /** HTTP status when Clockify returned one. */
    statusCode?: number;
    /** Clockify/server-specific body code, when present. */
    serverCode?: string;
    /** Error message preserved for logs and user-facing reports. */
    message: string;
}

/**
 * Thrown / promoted when the server replies `429 Too Many Requests`.
 *
 * Parses `Retry-After` (seconds or HTTP-date) and `X-RateLimit-Reset`
 * (epoch seconds) into structured fields. `retryAfterMs` is the
 * ms-until-retry; `rateLimitResetAt` is the absolute reset time.
 */
export class RateLimitError extends ClockifyApiError {
    /** Time to wait before retrying, in ms. Parsed from `Retry-After`
     *  (seconds or HTTP-date) or `X-RateLimit-Reset` (epoch seconds).
     *  `undefined` if neither header was present or parseable. */
    public readonly retryAfterMs: number | undefined;
    /** Absolute time when the rate-limit window resets. Parsed from
     *  `X-RateLimit-Reset` (epoch seconds) or `Retry-After` (HTTP-date,
     *  or "now + N seconds" for the seconds form). `undefined` if
     *  neither header was present or parseable. */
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

/** Thrown / promoted when the server replies `409 Conflict`. */
export class ConflictError extends ClockifyApiError {
    constructor(opts: SubclassOpts) {
        super(generatedErrorOptions(opts, opts.message ?? "ConflictError"));
        Object.setPrototypeOf(this, new.target.prototype);
        if (Error.captureStackTrace) Error.captureStackTrace(this, this.constructor);
        this.name = "ConflictError";
    }
}

/** Thrown / promoted when the server replies `500 Internal Server Error`. */
export class InternalServerError extends ClockifyApiError {
    constructor(opts: SubclassOpts) {
        super(generatedErrorOptions(opts, opts.message ?? "InternalServerError"));
        Object.setPrototypeOf(this, new.target.prototype);
        if (Error.captureStackTrace) Error.captureStackTrace(this, this.constructor);
        this.name = "InternalServerError";
    }
}

/** Thrown / promoted when the server replies `503 Service Unavailable`. */
export class ServiceUnavailableError extends ClockifyApiError {
    constructor(opts: SubclassOpts) {
        super(generatedErrorOptions(opts, opts.message ?? "ServiceUnavailableError"));
        Object.setPrototypeOf(this, new.target.prototype);
        if (Error.captureStackTrace) Error.captureStackTrace(this, this.constructor);
        this.name = "ServiceUnavailableError";
    }
}

/**
 * Thrown / promoted when the underlying `fetch` reports a network
 * failure with no HTTP response (e.g. DNS failure, connection
 * reset, TLS handshake failure, `TypeError: fetch failed` in
 * Node's built-in fetch).
 *
 * The generated client wraps these as a base
 * `ClockifyApiError` with `statusCode == null` and `cause` set to
 * the underlying `TypeError` / `Error`. `promoteApiError(err)`
 * detects this shape and returns a `ClockifyConnectionError` so
 * callers can do `if (err instanceof ClockifyConnectionError)`
 * instead of inspecting `err.cause?.name`.
 *
 * @example
 * ```ts
 * import { isConnectionError, createClockifyClient } from "clockify-sdk-ts-115";
 *
 * try { await client.tags.list({...}); }
 * catch (err) {
 *   if (isConnectionError(err)) {
 *     // retry with exponential backoff, or fail fast and surface
 *     // a user-facing "offline?" message
 *   } else { throw err; }
 * }
 * ```
 */
export class ClockifyConnectionError extends ClockifyApiError {
    constructor(opts: SubclassOpts) {
        super(generatedErrorOptions(opts, opts.message ?? "ClockifyConnectionError"));
        Object.setPrototypeOf(this, new.target.prototype);
        if (Error.captureStackTrace) Error.captureStackTrace(this, this.constructor);
        this.name = "ClockifyConnectionError";
    }
}

/**
 * Produced by {@link promoteApiError} when a base `ClockifyApiError`
 * carries an `AbortError` cause (caller-initiated cancellation, not
 * server-side timeout).
 *
 * The generated client preserves an `AbortSignal`'s exact `reason`.
 * A default `controller.abort()` therefore rejects with its raw
 * `AbortError` DOMException, while a custom reason rejects with that
 * exact value. {@link isAbortError} recognizes this class and the
 * default `AbortError` shape. Compare custom reasons with
 * `controller.signal.reason` when they do not use that shape.
 *
 * Distinguishing aborts from timeouts:
 * - raw `AbortError` / promoted `ClockifyAbortError` — caller called
 *   `controller.abort()`. Do NOT retry — the user explicitly cancelled.
 * - `ClockifyApiTimeoutError` — request exceeded `timeoutInSeconds`.
 *   Retry may be appropriate (with backoff).
 *
 * @example
 * ```ts
 * import { isAbortError, createClockifyClient } from "clockify-sdk-ts-115";
 *
 * const controller = new AbortController();
 * setTimeout(() => controller.abort(), 100);
 *
 * try {
 *   await client.tags.list({ workspaceId }, { abortSignal: controller.signal });
 * } catch (err) {
 *   if (isAbortError(err)) {
 *     // user/code cancelled — don't retry
 *     return;
 *   }
 *   throw err;
 * }
 * ```
 */
export class ClockifyAbortError extends ClockifyApiError {
    constructor(opts: SubclassOpts) {
        super(generatedErrorOptions(opts, opts.message ?? "ClockifyAbortError"));
        Object.setPrototypeOf(this, new.target.prototype);
        if (Error.captureStackTrace) Error.captureStackTrace(this, this.constructor);
        this.name = "ClockifyAbortError";
    }
}

/**
 * Thrown by {@link mapAddonTokenRestriction} when an `X-Addon-Token` request
 * gets a 401 whose body says the endpoint is not accessible to add-ons.
 *
 * Clockify refuses some endpoint FAMILIES for add-on tokens regardless of
 * manifest scopes — no scope exists to grant them (live-probed: webhooks,
 * custom-field management, account-level `GET /workspaces`). This names the
 * restriction instead of surfacing a bare 401, so an addon backend can tell a
 * genuine auth failure (bad/expired token) apart from a structural "add-ons
 * can never call this" wall. Subclasses `ClockifyApiError` so existing
 * `catch (err) { if (err instanceof ClockifyApiError) ... }` sites still match.
 */
export class AddonTokenRestrictionError extends ClockifyApiError {
    /** HTTP method of the refused request (e.g. `"GET"`). */
    public readonly method: string;
    /** Request path of the refused request (e.g. `"/v1/workspaces"`). */
    public readonly path: string;
    /** Stable cross-surface code for addon-token endpoint walls. */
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

/**
 * If `err` is a base `ClockifyApiError` and its `statusCode` matches a
 * known subclass, return a new instance of that subclass (preserving
 * `body`, `rawResponse`, `cause`). Otherwise return `err` unchanged.
 *
 * The generated client already throws typed subclasses for status
 * codes documented in the OpenAPI spec (e.g., 400 BadRequestError,
 * 401 UnauthorizedError). This helper fills the gaps for codes the
 * spec didn't document — currently 409, 429, 500, 503 — plus the
 * non-status-code cases:
 *
 * - `cause.name === "AbortError"` → promoted to `ClockifyAbortError`
 * - any other non-null `cause` with no status code → promoted to
 *   `ClockifyConnectionError` (DNS failure, TCP reset, TLS error, etc.)
 *
 * Existing subclass instances pass through unchanged (idempotent).
 */
export function promoteApiError(err: unknown): unknown {
    return preserveAmbiguousAttempt(err, promoteUnlatched(err));
}

function preserveAmbiguousAttempt(err: unknown, promoted: unknown): unknown {
    // A new instance must keep the "earlier attempt was ambiguous" latch, or
    // classifyWriteOutcome(promoteApiError(err)) would forget it.
    if (promoted !== err && hadAmbiguousAttempt(err)) {
        Object.defineProperty(promoted, AMBIGUOUS_WRITE, { value: true, configurable: true });
    }
    return promoted;
}

/** Set by the retry loops (wrapper/src/core/request.ts, composed-fetch.ts)
 *  when an opted-in write was re-sent after an ambiguous attempt. */
const AMBIGUOUS_WRITE = Symbol.for("clockify-sdk-ts-115.ambiguousWrite");

function hadAmbiguousAttempt(err: unknown): boolean {
    const marked = (value: unknown) => typeof value === "object" && value !== null &&
        (value as Record<symbol, unknown>)[AMBIGUOUS_WRITE] === true;
    return marked(err) || (err instanceof ClockifyApiError && marked(err.rawResponse));
}

function promoteUnlatched(err: unknown): unknown {
    if (!(err instanceof ClockifyApiError)) return err;
    // Pre-promoted instances pass through (idempotent).
    if (err instanceof ClockifyConnectionError || err instanceof ClockifyAbortError) {
        return err;
    }
    // Destructure first: `err instanceof Ctor` below would narrow `err` to `never`.
    const { statusCode, body, rawResponse, cause, message } = err;

    // No status: the runtime wraps fetch failures as `{ cause, statusCode: undefined }`;
    // `cause` tells an abort from a network failure.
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
    // `err.message` already carries the "Status code: N" line the constructor
    // appends again from `statusCode`; strip it so the line appears once.
    return new Ctor({ statusCode, body, rawResponse, cause, message: withoutStatusLine(message, statusCode) });
}

function withoutStatusLine(message: string, statusCode: number): string | undefined {
    const line = `Status code: ${statusCode}`;
    if (message === line) return undefined;
    return message.endsWith(`\n${line}`) ? message.slice(0, -(line.length + 1)) : message;
}

/**
 * Classify a Clockify SDK error into the shared recovery vocabulary
 * generated from `docs/error-codes.json`.
 *
 * This is the SDK counterpart to the CLI JSON errors and MCP recovery
 * envelopes. It intentionally returns a small receipt instead of
 * throwing a new error:
 *
 * - `code` is the stable, cross-surface code (`rate_limited`,
 *   `not_found`, `connection_error`, etc.).
 * - `serverCode` preserves Clockify's body-level code when present
 *   (`tag_already_exists`, `validation_error`, etc.).
 * - `recovery` and `retryable` come from the generated registry.
 *
 * Non-SDK errors return `undefined`, so callers can rethrow them.
 */
export function classifyClockifyError(err: unknown): ClockifyErrorClassification | undefined {
    const promoted = promoteApiError(err);
    if (!(promoted instanceof ClockifyApiError)) return undefined;

    const code = stableCodeForClockifyError(promoted);
    const classification: ClockifyErrorClassification = {
        code,
        recovery: recoveryForCode(code),
        retryable: retryableForCode(code),
        message: promoted.message,
    };

    if (promoted.statusCode != null) classification.statusCode = promoted.statusCode;

    const serverCode = getErrorCode(promoted);
    if (serverCode != null) classification.serverCode = serverCode;

    return classification;
}

/** Convenience wrapper when only the shared stable code is needed. */
export function getStableErrorCode(err: unknown): ClockifyErrorCode | undefined {
    return classifyClockifyError(err)?.code;
}

/**
 * Whether a failed write (POST/PUT/PATCH/DELETE) might have reached and
 * been applied by the server, or definitely never touched workspace state.
 * Consumer-derived taxonomy: classification only, no retry behavior --
 * the wrapper's own retries stay read-only by default (RETRY-001).
 */
export type WriteOutcomeClassification = "possibly-committed" | "definitely-failed" | "unknown";

/**
 * - `"possibly-committed"` -- a `ClockifyApiTimeoutError`, a connection
 *   failure or abort (no HTTP response at all, `statusCode` is
 *   `undefined`), or a 5xx. The request may have reached the server and
 *   been applied before the response was lost or given up on; treat a
 *   blind retry as a potential duplicate unless the write is idempotent
 *   by design (e.g. a deterministic PUT replacement).
 * - `"definitely-failed"` -- a 4xx. The server rejected the request
 *   outright (validation, auth, not-found, conflict) before applying
 *   anything; safe to retry after fixing the request, or to surface as-is.
 *   Never returned after an opted-in write retry (`retryMutationMethods`, or
 *   `retryPolicy.retryableMethods` including PUT/DELETE): when an earlier
 *   attempt had an ambiguous outcome (5xx, timeout or transport failure), the
 *   final 4xx (e.g. DELETE: 502 then 404) is `"possibly-committed"`.
 * - `"unknown"` -- not a recognized SDK error shape (a non-Clockify error,
 *   or a status this SDK does not classify, e.g. a 3xx). A blocked
 *   redirect surfaces as `RedirectNotAllowedError` and lands here.
 *
 * @example
 * ```ts
 * try { await client.timeEntries.create({ workspaceId, body }); }
 * catch (err) {
 *   switch (classifyWriteOutcome(err)) {
 *     case "possibly-committed":
 *       // check whether the entry actually landed before retrying
 *       break;
 *     case "definitely-failed":
 *       throw err; // fix the request and retry freely
 *     case "unknown":
 *       throw err;
 *   }
 * }
 * ```
 */
export function classifyWriteOutcome(err: unknown): WriteOutcomeClassification {
    if (hadAmbiguousAttempt(err)) return "possibly-committed";
    if (err instanceof ClockifyApiTimeoutError) return "possibly-committed";
    // The generated client rethrows a caller's `signal.reason` unwrapped, so an
    // abort or `AbortSignal.timeout()` after dispatch surfaces as a bare
    // AbortError / TimeoutError DOMException.
    if (err instanceof Error && (err.name === "AbortError" || err.name === "TimeoutError")) {
        return "possibly-committed";
    }
    const promoted = promoteApiError(err);
    if (!(promoted instanceof ClockifyApiError)) return "unknown";
    const status = promoted.statusCode;
    if (status == null) return "possibly-committed";
    if (status >= 500) return "possibly-committed";
    if (status >= 400) return "definitely-failed";
    return "unknown";
}

// Called only on `promoteApiError` output. The abort arm still sniffs `cause`:
// a pre-promoted `ClockifyConnectionError` can carry an abort-shaped cause.
function stableCodeForClockifyError(err: ClockifyApiError): ClockifyErrorCode {
    if (err instanceof ClockifyAbortError || (err.statusCode == null && isAbortCause(err.cause))) {
        return "aborted";
    }
    if (err instanceof ClockifyConnectionError) return "connection_error";

    if (err instanceof AddonTokenRestrictionError) return "addon_token_restricted";
    if (err.statusCode === 401 && bodyMentionsAddonRestriction(err.body)) {
        return "addon_token_restricted";
    }

    // Clockify returns HTTP 401 {"message":"Wrong subscription plan"} on
    // Enterprise-only endpoints (live-probed on audit-log against a Trial/Pro
    // workspace) instead of 402. Classify before the generic 401/403 status map.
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

    // Workspace-setting 403s that are not a role problem (live audit 2026-11-15,
    // every role): Force timer rejects any manual write -- `end` on create, a
    // `start` edit, a duplicate -- with body code 4030; a locked period rejects
    // non-admin writes with "Can't edit locked time entry." (1003) or the
    // expense equivalents (1006); rates switched off rejects rate writes (501).
    if (err.statusCode === 403) {
        if (getErrorCode(err) === "4030" || /manual time tracking disabled/i.test(errorText(err.message, err.body))) {
            return "manual_time_tracking_disabled";
        }
        if (mentionsLockedEntry(err.message, err.body)) return "entry_locked";
        if (/enable rates in your workspace settings/i.test(errorText(err.message, err.body))) return "feature_unavailable";
    }

    // Settings/plan-gated 400s (live audit 2026-11-15): a switched-off feature
    // (Original time view, Breaks), an export type off-plan, or a plan quota
    // by numeric code -- 4000 seats, 4033 custom fields, 40999 workspaces.
    if (
        err.statusCode === 400 &&
        (mentionsDisabledWorkspaceFeature(err.message, err.body) || /^(4000|4033|40999)$/.test(getErrorCode(err) ?? ""))
    ) {
        return "feature_unavailable";
    }

    // A wrong/missing id 400s with a code:501 "X doesn't belong to Workspace" /
    // "... doesn't exist" body — semantically a not_found, classified before the
    // generic 400 -> invalid_request status mapping so agents get the right hint.
    if (err.statusCode === 400 && mentionsResourceNotFound(err.message, err.body)) {
        return "not_found";
    }

    const byStatus = errorCodeForSdkStatus(err.statusCode);
    if (byStatus != null) return byStatus;

    // The upstream explanation lives in the body, not in `message` — the
    // classifier's tokens ("required", "invalid", "not found") only ever
    // appear there.
    return errorCodeForMessage(errorText(err.message, err.body));
}

/**
 * Combine an error's thrown `message` with its response-body message so a
 * single regex test covers both. Clockify surfaces the meaningful text only in
 * the JSON body (`{ "message": "...", "code": 501 }`) while `err.message` is a
 * generic "BadRequestError\nStatus code: 400".
 *
 * The nested `body.error.message` arm mirrors {@link getErrorCode}, which reads
 * `body.error.code` for the same envelope. Both arms matter here: until 4.0.0
 * the whole body was serialized into `message`, so a nested envelope's text was
 * visible to these matchers by accident. Reading it deliberately keeps that.
 */
function errorText(message: string, body: unknown): string {
    const text = bodyText(body);
    return text === undefined ? message : `${message}\n${text}`;
}

/** The response body's explanation: a raw string body, `body.message`, or the
 *  nested `body.error.message` envelope — `undefined` when the body has none. */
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

/** Clockify's plan-gate response is the WHOLE body text "Wrong subscription
 *  plan". Match it exactly (or, with no body text, as a standalone line of the
 *  thrown message) so an error that merely quotes the phrase — e.g. an entity
 *  named "Wrong subscription plan" — is never reported as a plan restriction. */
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

/**
 * Type guard: `true` if `err` is any `ClockifyApiError` (base or any
 * subclass — `RateLimitError`, `NotFoundError`, etc.). The widest of
 * the type-guard family; useful at the outer edge of a `catch` where
 * you want one check that covers everything the SDK throws.
 *
 * @example
 * ```ts
 * try { await client.tags.list({...}); }
 * catch (err) {
 *     if (!isClockifyApiError(err)) throw err;  // non-API failure
 *     logger.error({ status: err.statusCode, requestId: getRequestIdFromError(err) });
 * }
 * ```
 */
export function isClockifyApiError(err: unknown): err is ClockifyApiError {
    return err instanceof ClockifyApiError;
}

/** Type guard: `true` if `err` is a `ClockifyApiError` with status 429.
 *  Classifies by STATUS, not class: a live 429 arrives as a BASE
 *  `ClockifyApiError` (the generated client emits no 429 subclass), so
 *  `retryAfterMs` / `rateLimitResetAt` are `undefined` until you call
 *  `promoteApiError(err)`. To read the window without re-allocating, use
 *  `getRateLimitFromError(err)` from the `rate-limit` subpath. */
export function isRateLimitError(err: unknown): err is RateLimitError {
    return err instanceof ClockifyApiError && err.statusCode === 429;
}

/** Type guard: `true` if `err` is a `ClockifyApiError` with status 409. */
export function isConflictError(err: unknown): err is ConflictError {
    return err instanceof ClockifyApiError && err.statusCode === 409;
}

/** Type guard: `true` if `err` is a `ClockifyApiError` with status 500. */
export function isInternalServerError(err: unknown): err is InternalServerError {
    return err instanceof ClockifyApiError && err.statusCode === 500;
}

/** Type guard: `true` if `err` is a `ClockifyApiError` with status 503. */
export function isServiceUnavailableError(err: unknown): err is ServiceUnavailableError {
    return err instanceof ClockifyApiError && err.statusCode === 503;
}

/**
 * Type guard: `true` if `err` is a `ClockifyConnectionError`
 * (network failure with no HTTP response). Use this at catch
 * sites where you want to differentiate "couldn't reach the
 * server" from "server returned an error status".
 */
export function isConnectionError(err: unknown): err is ClockifyConnectionError {
    return err instanceof ClockifyConnectionError;
}

/**
 * Type guard: `true` for a promoted `ClockifyAbortError` or a raw
 * `AbortError`-shaped reason from a default `controller.abort()`.
 * Custom abort reasons keep their exact caller-supplied shape, so compare
 * those with `signal.reason`. Returns `false` for server-side timeouts —
 * use `instanceof ClockifyApiTimeoutError` for that.
 */
export function isAbortError(
    err: unknown,
): err is ClockifyAbortError | { readonly name: "AbortError" } {
    return err instanceof ClockifyAbortError || isAbortCause(err);
}

// ---------- header parsers ----------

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
        const resetAt = parseResetAt(reset);
        if (resetAt !== undefined) {
            const dateMs = resetAt - Date.now();
            if (dateMs > 0) return dateMs;
        }
    }
    return undefined;
}

/** A whole decimal integer header value, or undefined. `Number.parseInt`
 *  alone reads the leading digits of an ISO date ("2026-…" → 2026) or of
 *  junk like "5abc". */
function strictInt(value: string): number | undefined {
    const trimmed = value.trim();
    return /^-?\d+$/.test(trimmed) ? Number(trimmed) : undefined;
}

/** X-RateLimit-Reset as epoch ms: epoch seconds, else an HTTP/ISO date
 *  (matching `rate-limit.ts`'s parseResetHeader). */
function parseResetAt(value: string): number | undefined {
    const epochSec = strictInt(value);
    if (epochSec !== undefined) return epochSec * 1000;
    const date = Date.parse(value);
    return Number.isFinite(date) ? date : undefined;
}

function parseRateLimitResetAt(headers: HeaderReader | undefined): Date | undefined {
    if (headers == null) return undefined;
    const reset = headers.get("X-RateLimit-Reset") ?? headers.get("x-ratelimit-reset");
    if (reset != null) {
        const resetAt = parseResetAt(reset);
        if (resetAt !== undefined) return new Date(resetAt);
    }
    const retryAfter = headers.get("Retry-After") ?? headers.get("retry-after");
    if (retryAfter != null) {
        const seconds = strictInt(retryAfter);
        if (seconds !== undefined) {
            // Retry-After: 0 (RFC 9110 delay-seconds=0) means retry immediately → now.
            // Negative delay-seconds are invalid; fall through to undefined (matches parseRetryAfterMs).
            if (seconds >= 0) return new Date(Date.now() + seconds * 1000);
        } else {
            const date = new Date(retryAfter);
            if (Number.isFinite(date.getTime())) return date;
        }
    }
    return undefined;
}

/**
 * Extract a stable `code` string from a `ClockifyApiError`'s body
 * (Stripe / OpenAI / Anthropic SDK convention — server-side error
 * codes that survive translation regardless of locale).
 *
 * Probes `body.code`, then the nested-envelope `body.error.code`.
 *
 * **Clockify sends `code` as a JSON number** (`{"code":501}`), so
 * both arms stringify a finite number. Live codes: `501` validation,
 * `1000` missing auth, `4003` bad API key, `4017` bad add-on token,
 * `3000` malformed request (generic — read the status too).
 *
 * Returns `undefined` for a non-`ClockifyApiError`, a non-object
 * body, or a body with no usable `code`. Reports what the server
 * said; for the SDK's recovery vocabulary use
 * {@link classifyClockifyError}.
 *
 * Safe to log: this code, `err.message`, and every
 * `classifyClockifyError` field carry no caller-submitted text.
 * {@link clockifyErrorDetail} is the one string that does.
 *
 * @example
 * ```ts
 * import { getErrorCode, isClockifyApiError } from "clockify-sdk-ts-115";
 *
 * try { await client.tags.create({ workspaceId, name: "" }); }
 * catch (err) {
 *   // 501 is Clockify's catch-all validation code.
 *   if (isClockifyApiError(err) && getErrorCode(err) === "501") {
 *     return existing;
 *   }
 *   throw err;
 * }
 * ```
 */
export function getErrorCode(err: unknown): string | undefined {
    if (!(err instanceof ClockifyApiError)) return undefined;
    const body = err.body;
    if (body == null || typeof body !== "object") return undefined;
    const direct = normalizeBodyCode((body as { code?: unknown }).code);
    if (direct != null) return direct;
    return normalizeBodyCode((body as { error?: { code?: unknown } }).error?.code);
}

/**
 * The full diagnostic for any thrown value: the error's `message` plus
 * Clockify's upstream explanation from the body ("Client name is required").
 *
 * **The one string that can carry request data** — Clockify echoes submitted
 * values into its error text. Use it where the reader is the caller that
 * submitted them; for logs use `err.message`, {@link getErrorCode}, or
 * {@link classifyClockifyError}, which are body-free.
 */
export function clockifyErrorDetail(err: unknown): string {
    if (!(err instanceof ClockifyApiError)) return err instanceof Error ? err.message : String(err);
    return errorText(err.message, err.body);
}

/** One body-level `code` as a non-empty string: a string as-is, a finite
 *  number via `String()`. Rejects `NaN`/`Infinity` — their string forms
 *  carry no server meaning. */
function normalizeBodyCode(value: unknown): string | undefined {
    if (typeof value === "string") return value.length > 0 ? value : undefined;
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
    return undefined;
}

/** The marker phrase Clockify returns when an endpoint family is structurally
 *  off-limits to add-on tokens (vs. a generic bad/expired-token 401). */
const ADDON_RESTRICTION_MARKER = "API is not accessible" as const;

/** True if the error's body (string OR object `message`/`error`/`code`) contains
 *  the add-on-restriction marker phrase. */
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

/**
 * Map an `X-Addon-Token` 401 whose body says the endpoint is not accessible to
 * add-ons into a named {@link AddonTokenRestrictionError}; otherwise return the
 * error UNCHANGED.
 *
 * Clockify walls off some endpoint families from add-on tokens regardless of
 * manifest scopes. **Which families is not fixed — treat any list as an
 * observation, not a contract.** Add-on backends have reported webhooks,
 * custom-field create/update, and account-level `workspaces.list` refused,
 * with reads still reachable. This repo's ledger also records a
 * maintainer-confirmed add-on webhook-create path, so "webhooks are
 * restricted" is not universal. Probe your own add-on rather than reasoning
 * by analogy. A bare 401 reads like a bad token; this names the
 * structural restriction so an addon backend stops retrying / re-issuing the
 * token. **API-key auth keeps the raw 401** (so dev scripts and personal-token
 * callers see the unmapped truth) — pass `authScheme: "apiKey"` and the input
 * is returned as-is.
 *
 * The SDK error does not record which auth header it sent, so the caller — which
 * constructed the client and therefore knows — must pass `authScheme`. Use it at
 * a catch site (it is pure / non-throwing; it RETURNS the error to throw):
 *
 * @example
 * ```ts
 * import { createClockifyClient, mapAddonTokenRestriction } from "clockify-sdk-ts-115";
 * const client = createClockifyClient({ addonToken });
 * try {
 *   await client.workspaces.list();
 * } catch (err) {
 *   throw mapAddonTokenRestriction(err, {
 *     authScheme: "addonToken",
 *     method: "GET",
 *     path: "/v1/workspaces",
 *   });
 * }
 * ```
 *
 * @param err the caught error (any value; non-`ClockifyApiError` values pass through).
 * @param opts.authScheme which header the client used (`"addonToken"` or `"apiKey"`).
 *   Only `"addonToken"` triggers mapping.
 * @param opts.method optional HTTP method for the message; defaults to `"?"`.
 * @param opts.path optional request path for the message; defaults to `"?"`.
 * @returns an {@link AddonTokenRestrictionError} when (and only when) the error is
 *   a 401 `ClockifyApiError`, `authScheme === "addonToken"`, and the body carries
 *   the marker phrase; otherwise `err` unchanged.
 */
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
