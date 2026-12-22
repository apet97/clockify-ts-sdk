import { readdirSync, readFileSync } from "node:fs";

import { describe, expect, it, vi } from "vitest";

import { errorCodeForMessage, recoveryForCode } from "../error-codes.js";
import {
    AddonTokenRestrictionError,
    BadRequestError,
    ClockifyAbortError,
    ClockifyConnectionError,
    classifyClockifyError,
    classifyWriteOutcome,
    clockifyErrorDetail,
    ClockifyResponseDecodeError,
    ConflictError,
    ForbiddenError,
    getErrorCode,
    getRequestIdFromError,
    getStableErrorCode,
    InternalServerError,
    isAbortError,
    isClockifyApiError,
    isClockifyRateLimitRefusal,
    isConflictError,
    isConnectionError,
    isInternalServerError,
    isRateLimitError,
    isServiceUnavailableError,
    mapAddonTokenRestriction,
    MethodNotAllowedError,
    NotFoundError,
    PartialOperationError,
    promoteApiError,
    RateLimitError,
    ServiceUnavailableError,
} from "../errors.js";
import { RedirectNotAllowedError } from "../internal/redirect-not-allowed-error.js";
import { UnauthorizedError } from "../src/api/errors/index.js";
import { ResponseTooLargeError } from "../src/core/request.js";
import { ClockifyApiError, ClockifyApiTimeoutError } from "../src/errors/index.js";

function H(map: Record<string, string>): { headers: { get(name: string): string | null } } {
    const lower = new Map(Object.entries(map).map(([k, v]) => [k.toLowerCase(), v]));
    return {
        headers: {
            get: (name: string) => lower.get(name.toLowerCase()) ?? null,
        },
    };
}

function Hexact(map: Record<string, string>): {
    headers: { get(name: string): string | null };
} {
    return {
        headers: {
            get: (name: string) => (name in map ? (map[name] as string) : null),
        },
    };
}

describe("RateLimitError", () => {
    it("parses Retry-After as seconds", () => {
        const err = new RateLimitError({
            statusCode: 429,
            rawResponse: H({ "Retry-After": "30" }) as never,
        });
        expect(err.retryAfterMs).toBe(30_000);
        expect(err.rateLimitResetAt).toBeInstanceOf(Date);
        expect(err.rateLimitResetAt!.getTime()).toBeGreaterThan(Date.now());
    });

    it("treats Retry-After: 0 as 0ms (retry immediately), not undefined", () => {
        const before = Date.now();
        const err = new RateLimitError({
            statusCode: 429,
            rawResponse: H({ "Retry-After": "0" }) as never,
        });
        const after = Date.now();
        expect(err.retryAfterMs).toBe(0);
        expect(err.rateLimitResetAt).toBeInstanceOf(Date);
        expect(err.rateLimitResetAt!.getTime()).toBeGreaterThanOrEqual(before);
        expect(err.rateLimitResetAt!.getTime()).toBeLessThanOrEqual(after);
    });

    it("parses Retry-After as HTTP-date", () => {
        const future = new Date(Date.now() + 45_000);
        const err = new RateLimitError({
            statusCode: 429,
            rawResponse: H({ "Retry-After": future.toUTCString() }) as never,
        });
        expect(err.retryAfterMs).toBeGreaterThanOrEqual(40_000);
        expect(err.retryAfterMs).toBeLessThanOrEqual(50_000);
        const resetSec = Math.floor(err.rateLimitResetAt!.getTime() / 1000);
        const futureSec = Math.floor(future.getTime() / 1000);
        expect(resetSec).toBe(futureSec);
    });

    it("parses X-RateLimit-Reset epoch seconds when Retry-After absent", () => {
        const futureSec = Math.floor(Date.now() / 1000) + 60;
        const err = new RateLimitError({
            statusCode: 429,
            rawResponse: H({ "X-RateLimit-Reset": String(futureSec) }) as never,
        });
        expect(err.retryAfterMs).toBeGreaterThan(50_000);
        expect(err.retryAfterMs).toBeLessThan(70_000);
        expect(err.rateLimitResetAt!.getTime()).toBe(futureSec * 1000);
    });

    it("returns undefined when no rate-limit headers are present", () => {
        const err = new RateLimitError({ statusCode: 429, rawResponse: H({}) as never });
        expect(err.retryAfterMs).toBeUndefined();
        expect(err.rateLimitResetAt).toBeUndefined();
    });

    it("returns undefined for Retry-After HTTP-date in the past", () => {
        const past = new Date(Date.now() - 60_000).toUTCString();
        const err = new RateLimitError({
            statusCode: 429,
            rawResponse: H({ "Retry-After": past }) as never,
        });
        expect(err.retryAfterMs).toBeUndefined();
    });

    it("returns undefined for malformed Retry-After string", () => {
        const err = new RateLimitError({
            statusCode: 429,
            rawResponse: H({ "Retry-After": "not-a-number-or-date" }) as never,
        });
        expect(err.retryAfterMs).toBeUndefined();
        expect(err.rateLimitResetAt).toBeUndefined();
    });

    it("returns undefined for X-RateLimit-Reset epoch seconds in the past", () => {
        const pastSec = Math.floor(Date.now() / 1000) - 60;
        const err = new RateLimitError({
            statusCode: 429,
            rawResponse: H({ "X-RateLimit-Reset": String(pastSec) }) as never,
        });
        expect(err.retryAfterMs).toBeUndefined();
        expect(err.rateLimitResetAt).toBeInstanceOf(Date);
        expect(err.rateLimitResetAt!.getTime()).toBe(pastSec * 1000);
    });

    it("is case-insensitive on header lookup", () => {
        const err = new RateLimitError({
            statusCode: 429,
            rawResponse: H({ "retry-after": "15" }) as never,
        });
        expect(err.retryAfterMs).toBe(15_000);
    });

    it("falls back to the lowercase Retry-After header name (?? not &&)", () => {
        const err = new RateLimitError({
            statusCode: 429,
            rawResponse: Hexact({ "retry-after": "12" }) as never,
        });
        expect(err.retryAfterMs).toBe(12_000);
        expect(err.rateLimitResetAt).toBeInstanceOf(Date);
    });

    it("falls back to the lowercase X-RateLimit-Reset header name (?? not &&)", () => {
        const futureSec = Math.floor(Date.now() / 1000) + 90;
        const err = new RateLimitError({
            statusCode: 429,
            rawResponse: Hexact({ "x-ratelimit-reset": String(futureSec) }) as never,
        });
        expect(err.retryAfterMs).toBeGreaterThan(80_000);
        expect(err.rateLimitResetAt!.getTime()).toBe(futureSec * 1000);
    });

    it("parseRateLimitResetAt: positive Retry-After seconds yield now + N reset date (seconds > 0 branch)", () => {
        const before = Date.now();
        const err = new RateLimitError({
            statusCode: 429,
            rawResponse: H({ "Retry-After": "30" }) as never,
        });
        const after = Date.now();
        expect(err.rateLimitResetAt!.getTime()).toBeGreaterThanOrEqual(before + 30_000);
        expect(err.rateLimitResetAt!.getTime()).toBeLessThanOrEqual(after + 30_000);
    });

    it("a negative Retry-After seconds value falls through to the HTTP-date path (>= 0 boundary)", () => {
        const err = new RateLimitError({
            statusCode: 429,
            rawResponse: H({ "Retry-After": "-5" }) as never,
        });
        expect(err.retryAfterMs).toBeUndefined();
    });

    it("ignores a non-positive X-RateLimit-Reset delta for retryAfterMs but keeps the reset Date (dateMs > 0 boundary)", () => {
        const nowSec = Math.floor(Date.now() / 1000);
        const err = new RateLimitError({
            statusCode: 429,
            rawResponse: H({ "X-RateLimit-Reset": String(nowSec) }) as never,
        });
        expect(err.retryAfterMs).toBeUndefined();
        expect(err.rateLimitResetAt!.getTime()).toBe(nowSec * 1000);
    });

    it("is an instance of ClockifyApiError (preserves existing catch sites)", () => {
        const err = new RateLimitError({ statusCode: 429 });
        expect(err).toBeInstanceOf(ClockifyApiError);
        expect(err).toBeInstanceOf(RateLimitError);
        expect(err.name).toBe("RateLimitError");
        expect(err.statusCode).toBe(429);
    });
});

describe("subclass default messages (no opts.message)", () => {
    it("each subclass falls back to its own name as the default message", () => {
        expect(new RateLimitError({ statusCode: 429 }).message).toContain("RateLimitError");
        expect(new ConflictError({ statusCode: 409 }).message).toContain("ConflictError");
        expect(new InternalServerError({ statusCode: 500 }).message).toContain(
            "InternalServerError",
        );
        expect(new ServiceUnavailableError({ statusCode: 503 }).message).toContain(
            "ServiceUnavailableError",
        );
        expect(
            new ClockifyConnectionError({ cause: new Error("x") }).message,
        ).toContain("ClockifyConnectionError");
        expect(new ClockifyAbortError({ cause: new Error("x") }).message).toContain(
            "ClockifyAbortError",
        );
    });

    it("a supplied message overrides the default for each subclass", () => {
        expect(new RateLimitError({ statusCode: 429, message: "slow" }).message).toContain("slow");
        expect(new RateLimitError({ statusCode: 429, message: "slow" }).message).not.toContain(
            "RateLimitError:",
        );
        expect(new ConflictError({ statusCode: 409, message: "dup" }).message).toContain("dup");
        expect(new ClockifyAbortError({ message: "cancelled" }).message).toContain("cancelled");
    });
});

describe("ConflictError / InternalServerError / ServiceUnavailableError", () => {
    it("each carries its status code and proper name", () => {
        const c = new ConflictError({ statusCode: 409, body: { msg: "dup" } });
        const i = new InternalServerError({ statusCode: 500 });
        const s = new ServiceUnavailableError({ statusCode: 503 });
        expect([c.name, c.statusCode, c.body]).toEqual(["ConflictError", 409, { msg: "dup" }]);
        expect([i.name, i.statusCode]).toEqual(["InternalServerError", 500]);
        expect([s.name, s.statusCode]).toEqual(["ServiceUnavailableError", 503]);
        expect(c).toBeInstanceOf(ClockifyApiError);
        expect(i).toBeInstanceOf(ClockifyApiError);
        expect(s).toBeInstanceOf(ClockifyApiError);
    });
});

describe("generated status error exports", () => {
    it("re-exports generated status-specific classes from the errors subpath", () => {
        const err = new BadRequestError({ message: "bad request" });
        expect(err).toBeInstanceOf(ClockifyApiError);
        expect(err).toBeInstanceOf(BadRequestError);
        expect(err.statusCode).toBe(400);
        expect(err.body).toEqual({ message: "bad request" });
    });
});

describe("errors subpath observability exports", () => {
    it("exports the request-correlation helper used by the error examples", () => {
        expect(getRequestIdFromError({
            rawResponse: { headers: new Headers({ "x-amz-cf-id": "cf-errors-1" }) },
        })).toBe("cf-errors-1");
    });
});

describe("promoteApiError", () => {
    it("promotes a base ClockifyApiError 429 → RateLimitError", () => {
        const raw = new ClockifyApiError({
            statusCode: 429,
            body: { error: "rate limited" },
            rawResponse: H({ "Retry-After": "10" }) as never,
        });
        const promoted = promoteApiError(raw);
        expect(promoted).toBeInstanceOf(RateLimitError);
        expect((promoted as RateLimitError).retryAfterMs).toBe(10_000);
        expect((promoted as RateLimitError).body).toEqual({ error: "rate limited" });
    });

    it("promotes 409 → ConflictError, 500 → InternalServerError, 503 → ServiceUnavailableError", () => {
        for (const [status, ctor] of [
            [409, ConflictError],
            [500, InternalServerError],
            [503, ServiceUnavailableError],
        ] as const) {
            const raw = new ClockifyApiError({ statusCode: status });
            const promoted = promoteApiError(raw);
            expect(promoted).toBeInstanceOf(ctor);
        }
    });

    it("returns the original error unchanged for unknown statuses", () => {
        const raw = new ClockifyApiError({ statusCode: 418 });
        expect(promoteApiError(raw)).toBe(raw);
    });

    it("returns non-ClockifyApiError values unchanged", () => {
        const native = new Error("nope");
        expect(promoteApiError(native)).toBe(native);
        expect(promoteApiError("string")).toBe("string");
        expect(promoteApiError(null)).toBe(null);
        expect(promoteApiError(undefined)).toBe(undefined);
    });

    it("does not re-promote an already-promoted subclass", () => {
        const already = new RateLimitError({ statusCode: 429 });
        expect(promoteApiError(already)).toBe(already);
    });

    it("returns the original error when statusCode is undefined", () => {
        const noStatus = new ClockifyApiError({ message: "transport blew up" });
        expect(promoteApiError(noStatus)).toBe(noStatus);
    });
});

describe("type guards", () => {
    it("isClockifyApiError matches any ClockifyApiError or subclass", () => {
        expect(isClockifyApiError(new ClockifyApiError({ statusCode: 500 }))).toBe(true);
        expect(isClockifyApiError(new RateLimitError({ statusCode: 429 }))).toBe(true);
        expect(isClockifyApiError(new ConflictError({ statusCode: 409 }))).toBe(true);
        expect(isClockifyApiError(new Error("plain"))).toBe(false);
        expect(isClockifyApiError("string")).toBe(false);
        expect(isClockifyApiError(null)).toBe(false);
        expect(isClockifyApiError(undefined)).toBe(false);
    });

    it("isRateLimitError matches statusCode 429 on a base ClockifyApiError", () => {
        expect(isRateLimitError(new ClockifyApiError({ statusCode: 429 }))).toBe(true);
        expect(isRateLimitError(new ClockifyApiError({ statusCode: 500 }))).toBe(false);
        expect(isRateLimitError(new Error("plain"))).toBe(false);
        expect(isRateLimitError(null)).toBe(false);
    });

    it("isConflictError, isInternalServerError, isServiceUnavailableError each match their status", () => {
        expect(isConflictError(new ClockifyApiError({ statusCode: 409 }))).toBe(true);
        expect(isConflictError(new ClockifyApiError({ statusCode: 400 }))).toBe(false);
        expect(isInternalServerError(new ClockifyApiError({ statusCode: 500 }))).toBe(true);
        expect(isInternalServerError(new ClockifyApiError({ statusCode: 503 }))).toBe(false);
        expect(isServiceUnavailableError(new ClockifyApiError({ statusCode: 503 }))).toBe(true);
        expect(isServiceUnavailableError(new ClockifyApiError({ statusCode: 502 }))).toBe(false);
    });
});

describe("ClockifyConnectionError", () => {
    it("subclasses ClockifyApiError", () => {
        const err = new ClockifyConnectionError({
            message: "fetch failed",
            cause: new TypeError("fetch failed"),
        });
        expect(err).toBeInstanceOf(ClockifyConnectionError);
        expect(err).toBeInstanceOf(ClockifyApiError);
        expect(err.name).toBe("ClockifyConnectionError");
        expect(err.message).toContain("fetch failed");
        expect(err.cause).toBeInstanceOf(TypeError);
        expect(err.statusCode).toBeUndefined();
    });

    // classifyClockifyError is the reference: a guard and the stable code never disagree about one error.
    it.each<[string, unknown, boolean]>([
        ["ClockifyApiTimeoutError", new ClockifyApiTimeoutError("timed out"), false],
        ["ClockifyApiTimeoutError after a 2xx", new ClockifyApiTimeoutError("timed out", { statusCode: 200 }), false],
        ["ClockifyConnectionError", new ClockifyConnectionError({ cause: new TypeError("fetch failed") }), true],
        ["ClockifyApiError of a failed fetch", new ClockifyApiError({ message: "fetch failed", cause: new TypeError("fetch failed") }), true],
        ["ClockifyAbortError", new ClockifyAbortError({}), true],
        ["ClockifyApiError of an abort", new ClockifyApiError({ cause: new DOMException("aborted", "AbortError") }), true],
        ["ClockifyApiError", new ClockifyApiError({ statusCode: 418 }), true],
        ["ClockifyResponseDecodeError", new ClockifyResponseDecodeError({ statusCode: 200, cause: new SyntaxError("bad") }), true],
        ["BadRequestError", new BadRequestError({}), true],
        ["UnauthorizedError", new UnauthorizedError({}), true],
        ["ForbiddenError", new ForbiddenError({}), true],
        ["NotFoundError", new NotFoundError({}), true],
        ["MethodNotAllowedError", new MethodNotAllowedError({}), true],
        ["AddonTokenRestrictionError", new AddonTokenRestrictionError({ statusCode: 401, method: "GET", path: "/x" }), true],
        ["ConflictError", new ConflictError({ statusCode: 409 }), true],
        ["RateLimitError", new RateLimitError({ statusCode: 429 }), true],
        ["InternalServerError", new InternalServerError({ statusCode: 500 }), true],
        ["ServiceUnavailableError", new ServiceUnavailableError({ statusCode: 503 }), true],
        ["PartialOperationError", new PartialOperationError("partly done",
            { entity: "project", id: "p1", applied: [], failed: "delete", failedOutcome: "unknown" }), false],
        ["ResponseTooLargeError", new ResponseTooLargeError(1), false],
        ["Error", new Error("plain"), false],
    ])("every guard agrees with classifyClockifyError about %s", (_name, err, apiError) => {
        const classified = classifyClockifyError(err);
        const status = classified?.statusCode;
        expect({
            connection: isConnectionError(err), abort: isAbortError(err), api: isClockifyApiError(err),
            rateLimit: isRateLimitError(err), conflict: isConflictError(err),
            server: isInternalServerError(err), unavailable: isServiceUnavailableError(err),
        }).toEqual({
            connection: classified?.code === "connection_error", abort: classified?.code === "aborted", api: apiError,
            rateLimit: status === 429, conflict: status === 409, server: status === 500, unavailable: status === 503,
        });
        // Whatever has a stable code is named by a guard, so a handler that asks both misses nothing.
        expect(isConnectionError(err) || isClockifyApiError(err)).toBe(classified !== undefined);
        expect(isConnectionError(promoteApiError(err))).toBe(isConnectionError(err));
    });

    it("isConnectionError narrows the union", () => {
        const err: unknown = new ClockifyConnectionError({
            message: "ENETUNREACH",
            cause: new Error("ENETUNREACH"),
        });
        expect(isConnectionError(err)).toBe(true);
        expect(isConnectionError(new Error("plain"))).toBe(false);
        expect(isConnectionError(null)).toBe(false);
    });
});

describe("ClockifyAbortError", () => {
    it("subclasses ClockifyApiError", () => {
        const aborted = new DOMException("aborted", "AbortError");
        const err = new ClockifyAbortError({
            message: "request aborted",
            cause: aborted,
        });
        expect(err).toBeInstanceOf(ClockifyAbortError);
        expect(err).toBeInstanceOf(ClockifyApiError);
        expect(err.name).toBe("ClockifyAbortError");
        expect(err.cause).toBe(aborted);
        expect(err.statusCode).toBeUndefined();
    });

    it("isAbortError narrows the union", () => {
        const err: unknown = new ClockifyAbortError({
            message: "user cancelled",
            cause: new DOMException("aborted", "AbortError"),
        });
        expect(isAbortError(err)).toBe(true);

        const controller = new AbortController();
        controller.abort();
        expect(isAbortError(controller.signal.reason)).toBe(true);

        const customReason = new Error("stop now");
        expect(isAbortError(customReason)).toBe(false);
        expect(isAbortError(new Error("plain"))).toBe(false);
        expect(isAbortError(null)).toBe(false);
    });
});

describe("promoteApiError — non-status-code errors", () => {
    it("promotes network failures to ClockifyConnectionError", () => {
        const base = new ClockifyApiError({
            message: "fetch failed",
            cause: new TypeError("fetch failed"),
        });
        const promoted = promoteApiError(base);
        expect(promoted).toBeInstanceOf(ClockifyConnectionError);
        expect(promoted).toBeInstanceOf(ClockifyApiError);
        const c = promoted as ClockifyConnectionError;
        expect(c.cause).toBeInstanceOf(TypeError);
    });

    it("promotes AbortError causes to ClockifyAbortError", () => {
        const base = new ClockifyApiError({
            message: "aborted",
            cause: new DOMException("aborted", "AbortError"),
        });
        const promoted = promoteApiError(base);
        expect(promoted).toBeInstanceOf(ClockifyAbortError);
        expect(promoted).toBeInstanceOf(ClockifyApiError);
    });

    it("treats a plain Error with name AbortError as an abort", () => {
        const cause = new Error("aborted");
        cause.name = "AbortError";
        const base = new ClockifyApiError({ message: "aborted", cause });
        const promoted = promoteApiError(base);
        expect(promoted).toBeInstanceOf(ClockifyAbortError);
    });

    it("survives a null cause without throwing", () => {
        const base = new ClockifyApiError({ message: "wat" });
        Object.defineProperty(base, "cause", { value: null, configurable: true });
        expect(promoteApiError(base)).toBe(base);
        expect(classifyClockifyError(base)?.code).toBe("error");
    });

    it("leaves a status-bearing error alone (existing behaviour)", () => {
        const base = new ClockifyApiError({
            statusCode: 404,
            message: "Not Found",
        });
        const promoted = promoteApiError(base);
        expect(promoted).toBe(base);
    });

    it("does not double-promote (idempotent)", () => {
        const base = new ClockifyApiError({
            message: "fetch failed",
            cause: new TypeError("fetch failed"),
        });
        const once = promoteApiError(base);
        const twice = promoteApiError(once);
        expect(twice).toBe(once);
    });

    it("leaves non-ClockifyApiError values unchanged", () => {
        const plain = new Error("not an api error");
        expect(promoteApiError(plain)).toBe(plain);
        expect(promoteApiError(null)).toBe(null);
        expect(promoteApiError(undefined)).toBe(undefined);
    });
});

describe("error code extraction", () => {
    it("getErrorCode reads body.code (string)", () => {
        const err = new ClockifyApiError({
            statusCode: 400,
            body: { code: "tag_already_exists", message: "duplicate" },
        });
        expect(getErrorCode(err)).toBe("tag_already_exists");
    });

    it("getErrorCode reads body.error.code (nested)", () => {
        const err = new ClockifyApiError({
            statusCode: 400,
            body: { error: { code: "validation_error", message: "bad input" } },
        });
        expect(getErrorCode(err)).toBe("validation_error");
    });

    it("the default message is body-free, so logging it cannot leak request data", () => {
        const err = new BadRequestError({
            message: "Invalid boolean value [SENSITIVE_INPUT_XYZ]",
            code: 3000,
        });
        expect(err.message).toBe("BadRequestError\nStatus code: 400");
        expect(err.message).not.toContain("SENSITIVE_INPUT_XYZ");
        expect(err.body).toEqual({
            message: "Invalid boolean value [SENSITIVE_INPUT_XYZ]",
            code: 3000,
        });
    });

    it("clockifyErrorDetail returns Clockify's sentence alone, for every recorded refusal body", () => {
        const folder = new URL("../../spec/evidence/recordings/", import.meta.url);
        type Row = { status?: number; response?: { code?: number; message?: string; text?: string } | null };
        const refusals = readdirSync(folder).filter((name) => name.endsWith(".json"))
            .flatMap((name) => (JSON.parse(readFileSync(new URL(name, folder), "utf8")) as { rows?: Row[] }).rows ?? [])
            .filter(({ status }) => status !== undefined && status >= 400);
        let sentences = 0, without = 0;
        for (const { status, response } of refusals) {
            // The recorder keeps a body that is not JSON as { text }; the client keeps it as a string.
            const err = new ClockifyApiError({ message: "Refused", statusCode: status, body: response?.text ?? response });
            const sentence = response?.message;
            if (sentence) sentences++;
            else without++;
            expect(clockifyErrorDetail(err)).toBe(sentence ? sentence.trim() : `Refused\nStatus code: ${status}`);
        }
        expect(sentences).toBeGreaterThan(0);
        expect(without).toBeGreaterThan(0);
        expect(refusals.some(({ response }) => response?.text?.startsWith("<!doctype html>"))).toBe(true);
        expect(clockifyErrorDetail(new ForbiddenError({ message: "Can't edit locked time entry.", code: 4030 })))
            .toBe("Can't edit locked time entry.");
    });

    it("clockifyErrorDetail keeps what a partial operation applied before Clockify's sentence", () => {
        const err = PartialOperationError.wrap(new ForbiddenError({ message: "Access Denied" }), "The client was archived, but the delete failed.",
            { entity: "client", id: "c1", applied: ["archive"], failed: "delete", failedOutcome: "unknown" });
        expect(clockifyErrorDetail(err)).toBe("The client was archived, but the delete failed.\nAccess Denied");
    });

    it("clockifyErrorDetail reads a nested body.error.message envelope", () => {
        const err = new BadRequestError({ error: { message: "bad input" } });
        expect(clockifyErrorDetail(err)).toContain("bad input");
    });

    it("clockifyErrorDetail passes a string body through", () => {
        const err = new BadRequestError("plain text failure");
        expect(clockifyErrorDetail(err)).toContain("plain text failure");
    });

    it("clockifyErrorDetail falls back to the message when the body carries no text", () => {
        const err = new BadRequestError({ code: 501 });
        expect(clockifyErrorDetail(err)).toBe(err.message);
    });

    it("clockifyErrorDetail returns a plain Error's message unchanged", () => {
        expect(clockifyErrorDetail(new Error("boom"))).toBe("boom");
    });

    it("clockifyErrorDetail stringifies a non-Error throw", () => {
        expect(clockifyErrorDetail("not an error")).toBe("not an error");
        expect(clockifyErrorDetail(undefined)).toBe("undefined");
    });

    it("classification still reads the body after it left the message", () => {
        const flat = new BadRequestError({
            message: "Project doesn't belong to Workspace",
            code: 501,
        });
        const nested = new BadRequestError({ error: { message: "Client doesn't exist" } });
        expect(getStableErrorCode(flat)).toBe("not_found");
        expect(getStableErrorCode(nested)).toBe("not_found");
        expect(
            getStableErrorCode(
                new BadRequestError({ message: "Cannot delete an active client" }),
            ),
        ).toBe("active_resource_delete_blocked");
    });

    it("clockifyErrorDetail never splices a foreign error's body into the message", () => {
        const foreign = Object.assign(new Error("third-party failure"), {
            body: { message: "SHOULD-NOT-APPEAR" },
        });
        expect(clockifyErrorDetail(foreign)).toBe("third-party failure");
    });

    it("subclass options reach the base error instead of being dropped", () => {
        const cause = new Error("root cause");
        const err = new RateLimitError({
            statusCode: 429,
            body: { message: "slow down", code: 429 },
            rawResponse: H({ "Retry-After": "30" }) as never,
            cause,
        });
        expect(err.statusCode).toBe(429);
        expect(err.body).toEqual({ message: "slow down", code: 429 });
        expect(err.cause).toBe(cause);
        expect(err.retryAfterMs).toBe(30_000);
    });

    it("getErrorCode returns undefined when no code is present", () => {
        const err = new ClockifyApiError({
            statusCode: 500,
            body: { message: "Internal Server Error" },
        });
        expect(getErrorCode(err)).toBeUndefined();
    });

    it("getErrorCode returns undefined on non-object body", () => {
        const err = new ClockifyApiError({ statusCode: 500, body: "string body" });
        expect(getErrorCode(err)).toBeUndefined();
        expect(getErrorCode(new Error("plain"))).toBeUndefined();
        expect(getErrorCode(null)).toBeUndefined();
    });

    it("RateLimitError exposes .code via getErrorCode", () => {
        const err = new RateLimitError({
            statusCode: 429,
            body: { code: "rate_limited", message: "slow down" },
        });
        expect(getErrorCode(err)).toBe("rate_limited");
    });
});

describe("getErrorCode reads Clockify's numeric body codes", () => {
    const codeError = (body: unknown): ClockifyApiError =>
        new ClockifyApiError({ statusCode: 400, body });

    it.each([
        ["validation", 501],
        ["missing auth", 1000],
        ["bad API key", 4003],
        ["bad add-on token", 4017],
        ["immutable resource", 3000],
    ])("stringifies the %s code %i", (_label, code) => {
        expect(getErrorCode(codeError({ message: "nope", code }))).toBe(String(code));
    });

    it("reads a numeric code from the nested envelope too", () => {
        expect(getErrorCode(codeError({ error: { code: 4030 } }))).toBe("4030");
    });

    it("returns zero as \"0\" rather than treating it as absent", () => {
        expect(getErrorCode(codeError({ code: 0 }))).toBe("0");
    });

    it("rejects non-finite and non-code-shaped values", () => {
        for (const code of [NaN, Infinity, -Infinity, true, {}, [], null]) {
            expect(getErrorCode(codeError({ code }))).toBeUndefined();
        }
    });

    it("prefers the top-level code over the nested one", () => {
        expect(getErrorCode(codeError({ code: 501, error: { code: 4017 } }))).toBe("501");
    });

    it("falls through to the nested code when the top-level one is unusable", () => {
        expect(getErrorCode(codeError({ code: NaN, error: { code: 501 } }))).toBe("501");
        expect(getErrorCode(codeError({ code: "", error: { code: 501 } }))).toBe("501");
    });

    it("populates classifyClockifyError().serverCode", () => {
        expect(classifyClockifyError(codeError({ message: "bad", code: 501 }))?.serverCode).toBe(
            "501",
        );
    });
});

describe("stable SDK error classification", () => {
    it("maps status codes through the generated SDK recovery registry", () => {
        const err = new ClockifyApiError({
            statusCode: 404,
            message: "Not Found",
            body: { code: "tag_missing", message: "tag missing" },
        });

        const classification = classifyClockifyError(err);
        expect(classification).toMatchObject({
            code: "not_found",
            retryable: false,
            statusCode: 404,
            serverCode: "tag_missing",
        });
        expect(classification?.recovery).toContain("returned IDs");
        expect(getStableErrorCode(err)).toBe("not_found");
    });

    it("classifies a plan-gated 402 ClockifyApiError as feature_unavailable", () => {
        const err = new ClockifyApiError({
            statusCode: 402,
            message: "This feature is not available on your plan",
        });

        expect(classifyClockifyError(err)).toMatchObject({
            code: "feature_unavailable",
            retryable: false,
            statusCode: 402,
        });
        expect(getStableErrorCode(err)).toBe("feature_unavailable");
    });

    it("classifies a request timeout as a connection error", () => {
        expect(classifyClockifyError(new ClockifyApiTimeoutError("Timeout exceeded"))).toEqual({
            code: "connection_error",
            recovery: recoveryForCode("connection_error"),
            retryable: true,
            message: "Timeout exceeded",
        });
    });

    it("keeps retry guidance for rate limits and upstream errors", () => {
        const rateLimited = classifyClockifyError(new ClockifyApiError({ statusCode: 429 }));
        const upstream = classifyClockifyError(new ClockifyApiError({ statusCode: 502 }));

        expect(rateLimited).toMatchObject({ code: "rate_limited", retryable: true });
        expect(upstream).toMatchObject({ code: "clockify_upstream_error", retryable: true });
    });

    it("classifies non-status connection and abort failures", () => {
        const connection = classifyClockifyError(
            new ClockifyApiError({
                message: "fetch failed",
                cause: new TypeError("fetch failed"),
            }),
        );
        const abort = classifyClockifyError(
            new ClockifyApiError({
                message: "aborted",
                cause: new DOMException("aborted", "AbortError"),
            }),
        );

        expect(connection).toMatchObject({ code: "connection_error", retryable: true });
        expect(abort).toMatchObject({ code: "aborted", retryable: false });
    });

    it("returns undefined for non-SDK errors", () => {
        expect(classifyClockifyError(new Error("plain"))).toBeUndefined();
        expect(getStableErrorCode(new Error("plain"))).toBeUndefined();
    });

    it("a status-bearing error with an abort-shaped cause classifies by STATUS, not aborted", () => {
        const withAbortCause = new ClockifyApiError({
            statusCode: 503,
            message: "unavailable",
            cause: new DOMException("aborted", "AbortError"),
        });
        expect(getStableErrorCode(withAbortCause)).toBe("clockify_upstream_error");

        const withGenericCause = new ClockifyApiError({
            statusCode: 500,
            message: "boom",
            cause: new TypeError("fetch failed"),
        });
        expect(getStableErrorCode(withGenericCause)).toBe("clockify_upstream_error");
    });

    it("classifies a pre-promoted ClockifyAbortError / ClockifyConnectionError instance directly", () => {
        expect(getStableErrorCode(new ClockifyAbortError({ message: "cancelled" }))).toBe(
            "aborted",
        );
        expect(
            getStableErrorCode(new ClockifyConnectionError({ message: "offline" })),
        ).toBe("connection_error");
    });

    it("detects the active-delete block from an object body message (not just the top message)", () => {
        const objBody = classifyClockifyError(
            new ClockifyApiError({
                statusCode: 400,
                message: "Bad Request",
                body: { message: "Cannot delete an active task with time entries" },
            }),
        );
        expect(objBody?.code).toBe("active_resource_delete_blocked");

        const strBody = classifyClockifyError(
            new ClockifyApiError({
                statusCode: 400,
                message: "Bad Request",
                body: "cannot delete an active client",
            }),
        );
        expect(strBody?.code).toBe("active_resource_delete_blocked");

        const noMatch = classifyClockifyError(
            new ClockifyApiError({
                statusCode: 400,
                message: "Bad Request",
                body: { message: "field is required" },
            }),
        );
        expect(noMatch?.code).not.toBe("active_resource_delete_blocked");
    });

    it("a no-status error with no cause classifies via message, not connection/abort", () => {
        const noStatusNoCause = new ClockifyApiError({ message: "totally unknown failure" });
        expect(getStableErrorCode(noStatusNoCause)).not.toBe("connection_error");
        expect(getStableErrorCode(noStatusNoCause)).not.toBe("aborted");
    });

    it("classifies 401/403 'Wrong subscription plan' as feature_unavailable", () => {
        const audit401 = new ClockifyApiError({
            statusCode: 401,
            message: "UnauthorizedError",
            body: { message: "Wrong subscription plan" },
        });
        expect(getStableErrorCode(audit401)).toBe("feature_unavailable");
        const audit403 = new ClockifyApiError({
            statusCode: 403,
            message: "ForbiddenError",
            body: { message: "Wrong subscription plan" },
        });
        expect(getStableErrorCode(audit403)).toBe("feature_unavailable");
        const plain401 = new ClockifyApiError({
            statusCode: 401,
            message: "UnauthorizedError",
            body: { message: "Full authentication is required" },
        });
        expect(getStableErrorCode(plain401)).toBe("auth_or_permission");
    });
});

describe("subscription-plan restriction matching is exact (L1)", () => {
    const err = (statusCode: number | undefined, body: unknown, message = "UnauthorizedError") =>
        new ClockifyApiError({ ...(statusCode !== undefined ? { statusCode } : {}), message, body });

    it("classifies the exact 401/403 body (message, nested error.message, or raw string) as feature_unavailable", () => {
        expect(getStableErrorCode(err(401, { message: "Wrong subscription plan" }))).toBe("feature_unavailable");
        expect(getStableErrorCode(err(403, { error: { message: "wrong subscription plan" } }))).toBe("feature_unavailable");
        expect(getStableErrorCode(err(401, " Wrong subscription plan\n"))).toBe("feature_unavailable");
    });

    it("classifies a body-less 401 whose message carries the phrase as a standalone line", () => {
        expect(getStableErrorCode(err(401, undefined, "UnauthorizedError\nStatus code: 401\nWrong subscription plan"))).toBe(
            "feature_unavailable",
        );
    });

    it("does not let a 401/403 body that merely QUOTES the phrase claim feature_unavailable", () => {
        expect(getStableErrorCode(err(401, { message: 'Project "Wrong subscription plan" is not accessible' }))).toBe(
            "auth_or_permission",
        );
        expect(getStableErrorCode(err(403, "Wrong subscription plan for this user"))).toBe("auth_or_permission");
        expect(getStableErrorCode(err(401, undefined, 'UnauthorizedError: no access to "Wrong subscription plan"'))).toBe(
            "auth_or_permission",
        );
    });

    it("never classifies the phrase as feature_unavailable without a 401/403 status", () => {
        expect(getStableErrorCode(err(undefined, undefined, 'no project named "Wrong subscription plan" (not found)'))).toBe("not_found");
        expect(getStableErrorCode(err(undefined, undefined, 'invalid date "wrong subscription plan"'))).toBe("invalid_request");
    });

    it("message matcher: only a standalone 'Wrong subscription plan' line is feature_unavailable", () => {
        expect(errorCodeForMessage("UnauthorizedError\nStatus code: 401\nWrong subscription plan")).toBe("feature_unavailable");
        expect(errorCodeForMessage("Wrong subscription plan")).toBe("feature_unavailable");
        expect(errorCodeForMessage('no project named "Wrong subscription plan" (not found)')).toBe("not_found");
        expect(errorCodeForMessage('invalid date "wrong subscription plan"')).toBe("invalid_request");
    });
});

describe("classifyWriteOutcome", () => {
    it("classifies a timeout as possibly-committed", () => {
        expect(classifyWriteOutcome(new ClockifyApiTimeoutError("timed out"))).toBe(
            "possibly-committed",
        );
    });

    it("classifies a no-response connection failure (statusCode undefined) as possibly-committed", () => {
        const err = new ClockifyApiError({
            message: "fetch failed",
            cause: new TypeError("fetch failed"),
        });
        expect(classifyWriteOutcome(err)).toBe("possibly-committed");
    });

    it("classifies an abort (statusCode undefined) as possibly-committed", () => {
        const err = new ClockifyApiError({
            message: "aborted",
            cause: new DOMException("aborted", "AbortError"),
        });
        expect(classifyWriteOutcome(err)).toBe("possibly-committed");
    });

    it("keeps a 409 reply uncertain when its cause is an application error (AM-4)", () => {
        const cause = new Error("name in use");
        const conflict = new ClockifyApiError({ statusCode: 409, cause });
        expect(classifyWriteOutcome(conflict)).toBe("possibly-committed");
    });

    it("classifies every 5xx as possibly-committed", () => {
        for (const statusCode of [500, 502, 503, 599]) {
            expect(classifyWriteOutcome(new ClockifyApiError({ statusCode }))).toBe(
                "possibly-committed",
            );
        }
    });

    it("classifies every answered 4xx as possibly-committed: no applied claim says no (AM-4)", () => {
        for (const statusCode of [400, 401, 403, 404, 408, 409, 422, 499]) {
            expect(classifyWriteOutcome(new ClockifyApiError({ statusCode }))).toBe(
                "possibly-committed",
            );
        }
    });

    it.each([
        [{ message: "Too many requests!" }, "possibly-committed"],
        [{ message: "Too many requests" }, "possibly-committed"],
        [{ message: "Too many requests! " }, "possibly-committed"],
        ["Too many requests!", "possibly-committed"],
        [undefined, "possibly-committed"],
    ] as const)("classifies a 429 with body %j as %s", (body, outcome) => {
        const err = new ClockifyApiError({ statusCode: 429, body });
        expect(classifyWriteOutcome(err)).toBe(outcome);
        expect(classifyWriteOutcome(promoteApiError(err))).toBe(outcome);
    });

    it("distinguishes a redirect response from a redirect policy rejected before dispatch", () => {
        expect(classifyWriteOutcome(new ClockifyApiError({ statusCode: 304 }))).toBe("possibly-committed");
        expect(classifyWriteOutcome(RedirectNotAllowedError.blockedResponse(307))).toBe("possibly-committed");
        expect(classifyWriteOutcome(RedirectNotAllowedError.blockedResponse(0))).toBe("possibly-committed");
        expect(classifyWriteOutcome(RedirectNotAllowedError.followNotAllowed())).toBe("definitely-failed");
    });

    it("classifies a non-SDK error as unknown", () => {
        expect(classifyWriteOutcome(new Error("plain"))).toBe("unknown");
        expect(classifyWriteOutcome("not an error")).toBe("unknown");
        expect(classifyWriteOutcome(undefined)).toBe("unknown");
    });

    it("classifies a pre-promoted ClockifyAbortError/ClockifyConnectionError instance directly", () => {
        expect(classifyWriteOutcome(new ClockifyAbortError({ message: "cancelled" }))).toBe(
            "possibly-committed",
        );
        expect(classifyWriteOutcome(new ClockifyConnectionError({ message: "offline" }))).toBe(
            "possibly-committed",
        );
    });

    it("does not change retry behavior -- pure classification (RETRY-001 untouched)", () => {
        const err = new ClockifyApiError({ statusCode: 500 });
        const before = JSON.stringify(err.body ?? null);
        classifyWriteOutcome(err);
        expect(JSON.stringify(err.body ?? null)).toBe(before);
    });
});

describe("mapAddonTokenRestriction", () => {
    it("maps an addon-token 401 with string body marker → AddonTokenRestrictionError", () => {
        const err = new ClockifyApiError({ statusCode: 401, body: "API is not accessible" });
        const mapped = mapAddonTokenRestriction(err, {
            authScheme: "addonToken",
            method: "GET",
            path: "/v1/workspaces",
        });
        expect(mapped).toBeInstanceOf(AddonTokenRestrictionError);
        expect(mapped).toBeInstanceOf(ClockifyApiError);
        const e = mapped as AddonTokenRestrictionError;
        expect(e.message).toContain("Clockify does not allow add-ons to call GET /v1/workspaces");
        expect(e.message).toContain("outside the add-on token's reach");
        expect(e.method).toBe("GET");
        expect(e.path).toBe("/v1/workspaces");
        expect(e.statusCode).toBe(401);
        expect(e.name).toBe("AddonTokenRestrictionError");
    });

    it("maps an addon-token 401 with object body message marker", () => {
        const err = new ClockifyApiError({
            statusCode: 401,
            body: { message: "API is not accessible for add-ons" },
        });
        const mapped = mapAddonTokenRestriction(err, { authScheme: "addonToken" });
        expect(mapped).toBeInstanceOf(AddonTokenRestrictionError);
    });

    it("detects the marker on the body.error and body.code fields too", () => {
        const viaError = mapAddonTokenRestriction(
            new ClockifyApiError({ statusCode: 401, body: { error: "API is not accessible" } }),
            { authScheme: "addonToken" },
        );
        expect(viaError).toBeInstanceOf(AddonTokenRestrictionError);

        const viaCode = mapAddonTokenRestriction(
            new ClockifyApiError({ statusCode: 401, body: { code: "API is not accessible" } }),
            { authScheme: "addonToken" },
        );
        expect(viaCode).toBeInstanceOf(AddonTokenRestrictionError);

        const noMarker = new ClockifyApiError({
            statusCode: 401,
            body: { code: 123, error: { nested: true } },
        });
        expect(mapAddonTokenRestriction(noMarker, { authScheme: "addonToken" })).toBe(noMarker);
    });

    it("maps a generated UnauthorizedError carrying the marker", () => {
        const err = new UnauthorizedError("API is not accessible", undefined);
        const mapped = mapAddonTokenRestriction(err, {
            authScheme: "addonToken",
            method: "GET",
            path: "/v1/workspaces",
        });
        expect(mapped).toBeInstanceOf(AddonTokenRestrictionError);
        expect(mapped).toBeInstanceOf(ClockifyApiError);
    });

    it("leaves an api-key 401 raw", () => {
        const err = new ClockifyApiError({ statusCode: 401, body: "API is not accessible" });
        const mapped = mapAddonTokenRestriction(err, {
            authScheme: "apiKey",
            method: "GET",
            path: "/v1/workspaces",
        });
        expect(mapped).toBe(err);
        expect(mapped).not.toBeInstanceOf(AddonTokenRestrictionError);
    });

    it("leaves an addon-token 401 WITHOUT the marker raw", () => {
        const err = new ClockifyApiError({
            statusCode: 401,
            body: { message: "Full authentication is required" },
        });
        const mapped = mapAddonTokenRestriction(err, { authScheme: "addonToken" });
        expect(mapped).toBe(err);
    });

    it("leaves a non-401 addon-token error raw", () => {
        const err = new ClockifyApiError({ statusCode: 403, body: "API is not accessible" });
        const mapped = mapAddonTokenRestriction(err, { authScheme: "addonToken" });
        expect(mapped).toBe(err);
    });

    it("returns non-ClockifyApiError values unchanged", () => {
        const plain = new Error("plain");
        expect(mapAddonTokenRestriction(plain, { authScheme: "addonToken" })).toBe(plain);
        expect(mapAddonTokenRestriction("string", { authScheme: "addonToken" })).toBe("string");
        expect(mapAddonTokenRestriction(null, { authScheme: "addonToken" })).toBe(null);
        expect(mapAddonTokenRestriction(undefined, { authScheme: "addonToken" })).toBe(undefined);
    });

    it('defaults method/path to "?" when omitted', () => {
        const err = new ClockifyApiError({ statusCode: 401, body: "API is not accessible" });
        const mapped = mapAddonTokenRestriction(err, { authScheme: "addonToken" });
        expect(mapped).toBeInstanceOf(AddonTokenRestrictionError);
        expect((mapped as AddonTokenRestrictionError).message).toContain("call ? ?");
    });

    it("preserves body and rawResponse on the mapped error", () => {
        const body = { message: "API is not accessible" };
        const rawResponse = H({ "x-request-id": "req-123" }) as never;
        const err = new ClockifyApiError({ statusCode: 401, body, rawResponse });
        const mapped = mapAddonTokenRestriction(err, {
            authScheme: "addonToken",
            method: "GET",
            path: "/v1/workspaces",
        }) as AddonTokenRestrictionError;
        expect(mapped.body).toBe(err.body);
        expect(mapped.rawResponse).toBe(err.rawResponse);
    });

    it("AddonTokenRestrictionError uses a custom message when provided", () => {
        const e = new AddonTokenRestrictionError({ method: "GET", path: "/x", message: "custom" });
        expect(e.message).toContain("custom");
        expect(e.message).not.toContain("outside the add-on token's reach");
    });
});

describe("promoteApiError preserves fields on the abort branch (mutant 1070)", () => {
    it("keeps message and cause on the promoted ClockifyAbortError", () => {
        const cause = new DOMException("cancelled", "AbortError");
        const err = new ClockifyApiError({ message: "op aborted", cause });
        const promoted = promoteApiError(err);
        expect(promoted).toBeInstanceOf(ClockifyAbortError);
        expect((promoted as ClockifyAbortError).cause).toBe(cause);
        expect((promoted as ClockifyAbortError).message).toContain("op aborted");
    });
});

describe("classification receipt key hygiene (mutants 1087/1090)", () => {
    it("omits the statusCode key entirely when the error has none", () => {
        const c = classifyClockifyError(new ClockifyConnectionError({ message: "offline" }));
        expect(c).toBeDefined();
        expect(Object.prototype.hasOwnProperty.call(c, "statusCode")).toBe(false);
    });
    it("omits the serverCode key entirely when the body has no code", () => {
        const c = classifyClockifyError(
            new ClockifyApiError({ statusCode: 404, message: "gone", body: { message: "no code here" } }),
        );
        expect(c).toBeDefined();
        expect(Object.prototype.hasOwnProperty.call(c, "serverCode")).toBe(false);
    });
});

describe("stableCode branch guards fire only on their own status (mutants 1098/1099/1122/1129/1139/1146/1150/1180)", () => {
    it("a ClockifyConnectionError carrying an AbortError-shaped cause classifies as aborted (abort shape wins)", () => {
        const code = getStableErrorCode(
            new ClockifyConnectionError({ message: "wrapped", cause: { name: "AbortError" } }),
        );
        expect(code).toBe("aborted");
    });
    it("a NON-401 with the addon-restriction body marker keeps its status code", () => {
        const code = getStableErrorCode(
            new ClockifyApiError({ statusCode: 403, message: "Forbidden", body: "API is not accessible" }),
        );
        expect(code).toBe("auth_or_permission");
    });
    it("a NON-429 with a Retry-After header keeps its status code", () => {
        const code = getStableErrorCode(
            new ClockifyApiError({
                statusCode: 503,
                message: "unavailable",
                rawResponse: H({ "Retry-After": "30" }) as never,
            }),
        );
        expect(code).toBe("clockify_upstream_error");
    });
    it("a NON-400 with an active-delete message keeps its status code", () => {
        const code = getStableErrorCode(
            new ClockifyApiError({ statusCode: 409, message: "Cannot delete an active project" }),
        );
        expect(code).toBe("conflict");
    });
    it("a NON-400 with a doesn't-belong message keeps its status code", () => {
        const code = getStableErrorCode(
            new ClockifyApiError({ statusCode: 500, message: "Task doesn't belong to Workspace" }),
        );
        expect(code).toBe("clockify_upstream_error");
    });
    it("an unregistered status falls back to the message registry, never an undefined code", () => {
        const c = classifyClockifyError(
            new ClockifyApiError({ statusCode: 418, message: "totally unhandled teapot" }),
        );
        expect(c?.code).toBe("error");
    });
});

describe("errorText reads the body when err.message is generic (mutants 1154-1171, 1175)", () => {
    function withGenericMessage(err: ClockifyApiError): ClockifyApiError {
        err.message = "Bad Request";
        return err;
    }

    it("an object body message alone drives not_found", () => {
        const err = withGenericMessage(
            new ClockifyApiError({
                statusCode: 400,
                body: { message: "Client doesn't belong to Workspace", code: 501 },
            }),
        );
        expect(getStableErrorCode(err)).toBe("not_found");
    });

    it("a string body alone drives not_found", () => {
        const err = withGenericMessage(
            new ClockifyApiError({ statusCode: 400, body: "Client doesn't belong to Workspace" }),
        );
        expect(getStableErrorCode(err)).toBe("not_found");
    });

    it("a null body classifies by status without throwing", () => {
        const err = withGenericMessage(new ClockifyApiError({ statusCode: 400, body: null }));
        expect(getStableErrorCode(err)).toBe("invalid_request");
    });

    it("a function-valued body is not inspected for messages", () => {
        const fnBody = Object.assign(() => undefined, {
            message: "Client doesn't belong to Workspace",
        });
        const err = withGenericMessage(new ClockifyApiError({ statusCode: 400, body: fnBody }));
        expect(getStableErrorCode(err)).toBe("invalid_request");
    });

    it("a non-string body.message is ignored, not stringified", () => {
        const err = withGenericMessage(
            new ClockifyApiError({
                statusCode: 400,
                body: { message: ["Client doesn't belong to Workspace"] },
            }),
        );
        expect(getStableErrorCode(err)).toBe("invalid_request");
    });

    it("tolerates the apostrophe-less 'doesnt' wire form", () => {
        const err = withGenericMessage(
            new ClockifyApiError({
                statusCode: 400,
                body: { message: "Client doesnt belong to Workspace" },
            }),
        );
        expect(getStableErrorCode(err)).toBe("not_found");
    });
});

describe("isAbortCause shape guards (mutants 1192/1195)", () => {
    it("a string cause is a connection failure, not an abort", () => {
        const err = new ClockifyApiError({ message: "socket hang up", cause: "AbortError" });
        expect(promoteApiError(err)).toBeInstanceOf(ClockifyConnectionError);
    });
    it("a function-valued cause named AbortError is not an abort", () => {
        function AbortError(): void {}
        const err = new ClockifyApiError({ message: "weird cause", cause: AbortError });
        expect(promoteApiError(err)).toBeInstanceOf(ClockifyConnectionError);
    });
});

describe("rate-limit header parser edges (mutants 1250/1253/1266/1284/1293)", () => {
    it("an HTTP-date Retry-After of exactly now yields no retryAfterMs", () => {
        vi.useFakeTimers();
        try {
            vi.setSystemTime(new Date("2026-07-30T12:00:00.000Z"));
            const err = new RateLimitError({
                statusCode: 429,
                rawResponse: H({ "Retry-After": new Date().toUTCString() }) as never,
            });
            expect(err.retryAfterMs).toBeUndefined();
        } finally {
            vi.useRealTimers();
        }
    });
    it("an X-RateLimit-Reset of exactly now yields no retryAfterMs", () => {
        vi.useFakeTimers();
        try {
            vi.setSystemTime(new Date("2026-07-30T12:00:00.000Z"));
            const epochNow = String(Math.floor(Date.now() / 1000));
            const err = new RateLimitError({
                statusCode: 429,
                rawResponse: H({ "X-RateLimit-Reset": epochNow }) as never,
            });
            expect(err.retryAfterMs).toBeUndefined();
            expect(err.rateLimitResetAt?.getTime()).toBe(Date.now());
        } finally {
            vi.useRealTimers();
        }
    });
    it("reads the exact-case X-RateLimit-Reset header name", () => {
        const err = new RateLimitError({
            statusCode: 429,
            rawResponse: Hexact({ "X-RateLimit-Reset": "4102444800" }) as never,
        });
        expect(err.retryAfterMs).toBeGreaterThan(0);
        expect(err.rateLimitResetAt?.getTime()).toBe(4102444800000);
    });
    it("reads the exact-case Retry-After header name for the reset date", () => {
        const err = new RateLimitError({
            statusCode: 429,
            rawResponse: Hexact({ "Retry-After": "30" }) as never,
        });
        expect(err.rateLimitResetAt).toBeInstanceOf(Date);
    });
    it("a negative Retry-After yields neither delay nor reset date", () => {
        const err = new RateLimitError({
            statusCode: 429,
            rawResponse: H({ "Retry-After": "-5" }) as never,
        });
        expect(err.retryAfterMs).toBeUndefined();
        expect(err.rateLimitResetAt).toBeUndefined();
    });
});

describe("getErrorCode nested-envelope edges (mutants 1308/1309/1324/1330/1331)", () => {
    it("returns undefined for a null body without throwing", () => {
        expect(getErrorCode(new ClockifyApiError({ statusCode: 400, body: null }))).toBeUndefined();
    });
    it("ignores a nested error.code that is neither string nor finite number", () => {
        expect(
            getErrorCode(new ClockifyApiError({ statusCode: 400, body: { error: { code: {} } } })),
        ).toBeUndefined();
    });
    it("ignores an empty nested error.code", () => {
        expect(
            getErrorCode(new ClockifyApiError({ statusCode: 400, body: { error: { code: "" } } })),
        ).toBeUndefined();
    });
});

describe("bodyMentionsAddonRestriction body-shape guards (mutants 1340/1341/1343)", () => {
    it("a 401 with a null body passes through unmapped without throwing", () => {
        const err = new ClockifyApiError({ statusCode: 401, body: null });
        expect(mapAddonTokenRestriction(err, { authScheme: "addonToken" })).toBe(err);
    });
    it("a function-valued body carrying the marker is not inspected", () => {
        const fnBody = Object.assign(() => undefined, { message: "API is not accessible" });
        const err = new ClockifyApiError({ statusCode: 401, body: fnBody });
        expect(mapAddonTokenRestriction(err, { authScheme: "addonToken" })).toBe(err);
    });
});

describe("security-deep-audit classification fixes", () => {
    it("classifies a raw abort/timeout reason rethrown by the client as possibly-committed", () => {
        expect(classifyWriteOutcome(new DOMException("aborted", "AbortError"))).toBe("possibly-committed");
        expect(classifyWriteOutcome(new DOMException("timed out", "TimeoutError"))).toBe("possibly-committed");
        expect(classifyWriteOutcome(new Error("plain"))).toBe("unknown");
        expect(classifyWriteOutcome({ name: "AbortError" })).toBe("unknown");
    });

    it("promoteApiError does not repeat the status line in the message", () => {
        const base = new ClockifyApiError({ message: "Conflict", statusCode: 409, body: {} });
        const promoted = promoteApiError(base) as ClockifyApiError;
        expect(promoted).toBeInstanceOf(ConflictError);
        expect(promoted.message).toBe(base.message);
        expect(promoted.message.match(/Status code/g)).toHaveLength(1);
        const bare = new ClockifyApiError({ statusCode: 404, body: {} });
        expect((promoteApiError(bare) as ClockifyApiError).message).toBe("Status code: 404");
    });

    it("parses Retry-After / X-RateLimit-Reset strictly: dates are dates, not leading digits", () => {
        const now = Date.parse("2026-11-28T12:00:00Z");
        vi.useFakeTimers();
        vi.setSystemTime(now);
        try {
            const iso = new Date(now + 30_000).toISOString();
            const http = new Date(now + 30_000).toUTCString();
            const make = (headers: Record<string, string>) =>
                promoteApiError(
                    new ClockifyApiError({
                        statusCode: 429,
                        body: {},
                        rawResponse: { headers: new Headers(headers) } as never,
                    }),
                ) as RateLimitError;
            expect(make({ "Retry-After": iso }).retryAfterMs).toBe(30_000);
            expect(make({ "Retry-After": "5abc" }).retryAfterMs).toBeUndefined();
            expect(make({ "Retry-After": " 7 " }).retryAfterMs).toBe(7_000);
            for (const [value, delay] of [["1.5", 1_500], ["0.0001", 1], ["0.0", 0]] as const) {
                const error = make({ "Retry-After": value });
                expect(error.retryAfterMs).toBe(delay);
                expect(error.rateLimitResetAt?.getTime()).toBe(now + delay);
            }
            expect(make({ "Retry-After": "-1.5" }).rateLimitResetAt).toBeUndefined();
            expect(make({ "X-RateLimit-Reset": iso }).rateLimitResetAt?.getTime()).toBe(now + 30_000);
            expect(make({ "X-RateLimit-Reset": http }).rateLimitResetAt?.getTime()).toBe(now + 30_000);
            expect(make({ "X-RateLimit-Reset": iso }).retryAfterMs).toBe(30_000);
            expect(make({ "X-RateLimit-Reset": String(now / 1000 + 30) }).retryAfterMs).toBe(30_000);
        } finally {
            vi.useRealTimers();
        }
    });
});

describe("error identity across package copies", () => {
    it.each([
        ["RateLimitError", RateLimitError],
        ["ConflictError", ConflictError],
        ["InternalServerError", InternalServerError],
        ["ServiceUnavailableError", ServiceUnavailableError],
        ["ClockifyConnectionError", ClockifyConnectionError],
        ["ClockifyAbortError", ClockifyAbortError],
        ["AddonTokenRestrictionError", AddonTokenRestrictionError],
    ])("recognises a branded %s from another copy", (name, type) => {
        const brand = Symbol.for(`@apet97/clockify115-sdk.errors.${name}`);
        expect(Object.assign(new Error("foreign"), { [brand]: true })).toBeInstanceOf(type);
        expect(new Error("unbranded")).not.toBeInstanceOf(type);
    });
});

describe("promoteApiError keeps what the original error carried", () => {
    const AMBIGUOUS_WRITE = Symbol.for("@apet97/clockify115-sdk.ambiguousWrite");

    it("keeps a latch that only the error itself carries", () => {
        const err = Object.assign(new ClockifyApiError({ message: "conflict", statusCode: 409 }), {
            [AMBIGUOUS_WRITE]: true,
        });
        const promoted = promoteApiError(err) as ClockifyApiError;
        expect(promoted).toBeInstanceOf(ConflictError);
        expect(promoted).not.toBe(err);
        expect(classifyWriteOutcome(promoted)).toBe("possibly-committed");
        Object.defineProperty(promoted, AMBIGUOUS_WRITE, { value: true, configurable: true });
    });

    it("returns a frozen error that needs no promotion untouched", () => {
        const err = Object.freeze(
            Object.assign(new ConflictError({ message: "conflict", statusCode: 409 }), {
                [AMBIGUOUS_WRITE]: true,
            }),
        );
        expect(promoteApiError(err)).toBe(err);
        expect(classifyWriteOutcome(err)).toBe("possibly-committed");
    });

    it("classifies a thrown null as an unknown outcome", () => {
        expect(classifyWriteOutcome(null)).toBe("unknown");
    });

    it("says the status once when the status line is the whole message", () => {
        const promoted = promoteApiError(new ClockifyApiError({ statusCode: 409 })) as Error;
        expect(promoted.message).toBe("ConflictError\nStatus code: 409");
    });

    it("keeps a message that does not end in the status line", () => {
        const err = new ClockifyApiError({ message: "original", statusCode: 409 });
        err.message = "rewritten by a caller";
        expect((promoteApiError(err) as Error).message).toBe("rewritten by a caller\nStatus code: 409");
    });
});

describe("classification stays exact at the edges of each rule", () => {
    function code(statusCode: number, body?: unknown, message = "request failed"): string | undefined {
        return getStableErrorCode(new ClockifyApiError({ message, statusCode, body }));
    }

    it("reads the plan gate on 401 and 403 only", () => {
        const body = { message: "Wrong subscription plan" };
        expect(code(401, body)).toBe("feature_unavailable");
        expect(code(403, body)).toBe("feature_unavailable");
        expect(code(400, body)).toBe("invalid_request");
        expect(code(404, body)).toBe("not_found");
    });

    it("does not read the plan gate inside a longer body text", () => {
        expect(code(403, { message: "Not the wrong subscription plan" })).not.toBe("feature_unavailable");
        expect(code(403, { message: "Wrong subscription plan today" })).not.toBe("feature_unavailable");
    });

    it.each([
        ["  Wrong subscription plan", true],
        ["Wrong subscription plan  ", true],
        ["first line\n\tWrong subscription plan\t\nlast line", true],
        ["Not the wrong subscription plan", false],
        ["xwrong subscription plan", false],
        ["Wrong subscription plan for this project", false],
        ["Wrong subscription planx", false],
    ])("reads the plan gate from the message line %j: %s", (message, gated) => {
        expect(code(403, undefined, message) === "feature_unavailable").toBe(gated);
    });

    it("needs the whole numeric code for a quota refusal", () => {
        for (const value of ["4000", "4033", "40999"]) {
            expect(code(400, { code: value })).toBe("feature_unavailable");
            expect(code(400, { code: `1${value}` })).not.toBe("feature_unavailable");
            expect(code(400, { code: `${value}1` })).not.toBe("feature_unavailable");
        }
    });

    it("ignores a nested message that is not text", () => {
        expect(code(401, { error: { message: 42 } })).toBe(code(401));
        expect(code(403, { error: { message: { text: "Wrong subscription plan" } } })).toBe(code(403));
    });
});

describe("Retry-After that is not a whole number", () => {
    const now = new Date("2026-06-01T00:00:00.000Z");

    function limited(retryAfter: string, reset?: string): RateLimitError {
        return new RateLimitError({
            statusCode: 429,
            rawResponse: H({
                "Retry-After": retryAfter,
                ...(reset === undefined ? {} : { "X-RateLimit-Reset": reset }),
            }) as never,
        });
    }

    it("falls back to the reset header when the delay is unreadable", () => {
        vi.useFakeTimers({ now });
        try {
            const reset = String(now.getTime() / 1000 + 30);
            expect(limited("soon", reset).retryAfterMs).toBe(30_000);
        } finally {
            vi.useRealTimers();
        }
    });

    it.each([
        [" 5 ", "2026-06-01T00:00:05.000Z"],
        ["2026-06-02", "2026-06-02T00:00:00.000Z"],
        ["2026-05-31", "2026-05-31T00:00:00.000Z"],
        ["Sun, 31 May 2026 23:59:30 GMT", "2026-05-31T23:59:30.000Z"],
    ])("reads %j as a reset time of %s", (retryAfter, resetAt) => {
        vi.useFakeTimers({ now });
        try {
            expect(limited(retryAfter).rateLimitResetAt?.toISOString()).toBe(resetAt);
        } finally {
            vi.useRealTimers();
        }
    });
});

describe("a body-read failure promoted to a connection error", () => {
    const BODY_READ_FAILED = Symbol.for("@apet97/clockify115-sdk.bodyReadFailed");
    const cut = (opts: { message?: string; statusCode?: number }) =>
        Object.assign(new ClockifyApiError({ ...opts, cause: new TypeError("terminated") }), { [BODY_READ_FAILED]: true });

    it("carries the status line once", () => {
        const promoted = promoteApiError(cut({ message: "fetch failed", statusCode: 200 }));
        expect(promoted).toBeInstanceOf(ClockifyConnectionError);
        expect((promoted as ClockifyConnectionError).message).toBe("fetch failed\nStatus code: 200");
        expect((promoted as ClockifyConnectionError).statusCode).toBe(200);
    });

    it("keeps the message of a failure without a status verbatim, even text that reads like a status line", () => {
        const promoted = promoteApiError(cut({ message: "body lost\nStatus code: undefined" }));
        expect(promoted).toBeInstanceOf(ClockifyConnectionError);
        expect((promoted as ClockifyConnectionError).message).toBe("body lost\nStatus code: undefined");
    });
});

describe("timeout classification receipt", () => {
    it("omits the statusCode key of a timeout that had no answer", () => {
        const c = classifyClockifyError(new ClockifyApiTimeoutError("timed out"));
        expect(c?.code).toBe("connection_error");
        expect(Object.prototype.hasOwnProperty.call(c, "statusCode")).toBe(false);
    });
});

describe("classifyWriteOutcome reads only a connect-phase code as never sent", () => {
    const NEVER_CONNECTED = [
        "ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "UND_ERR_CONNECT_TIMEOUT", "DEPTH_ZERO_SELF_SIGNED_CERT",
        "SELF_SIGNED_CERT_IN_CHAIN", "UNABLE_TO_VERIFY_LEAF_SIGNATURE", "UNABLE_TO_GET_ISSUER_CERT",
        "UNABLE_TO_GET_ISSUER_CERT_LOCALLY", "CERT_SIGNATURE_FAILURE", "CERT_NOT_YET_VALID", "CERT_HAS_EXPIRED",
        "CERT_CHAIN_TOO_LONG", "CERT_REVOKED", "CERT_UNTRUSTED", "CERT_REJECTED", "ERR_TLS_CERT_ALTNAME_INVALID",
        "ERR_TLS_HANDSHAKE_TIMEOUT",
    ];
    const failed = (cause: unknown, statusCode?: number) =>
        new ClockifyConnectionError({ message: "fetch failed", cause, ...(statusCode === undefined ? {} : { statusCode }) });
    const coded = (code: string, cause?: unknown) => Object.assign(new Error(code, { cause }), { code });

    it.each(NEVER_CONNECTED)("reads %s on the cause of Node's fetch failure as definitely failed", (code) => {
        expect(classifyWriteOutcome(failed(new TypeError("fetch failed", { cause: coded(code) })))).toBe("definitely-failed");
    });

    it("does not look past the cause of the cause", () => {
        const deep = new TypeError("fetch failed", { cause: new Error("wrapped", { cause: coded("ECONNREFUSED") }) });
        expect(classifyWriteOutcome(failed(deep))).toBe("possibly-committed");
    });

    it("stops at a cause chain that ends in null", () => {
        expect(classifyWriteOutcome(failed(new TypeError("fetch failed", { cause: null })))).toBe("possibly-committed");
    });

    it("reads a connection error that kept an answered status as possibly committed, whatever its cause", () => {
        expect(classifyWriteOutcome(failed(coded("ECONNREFUSED"), 200))).toBe("possibly-committed");
    });
});

describe("PartialOperationError", () => {
    const operation = { entity: "project", id: "p1", applied: ["archive"], failed: "delete", failedOutcome: "unknown" } as const;

    it("is named and lists its operation like any own field", () => {
        const err = new PartialOperationError("partly done", operation);
        expect(err.name).toBe("PartialOperationError");
        expect(Object.keys(err)).toContain("operation");
        expect(JSON.parse(JSON.stringify(err))).toEqual({ name: "PartialOperationError", operation });
    });

    it("wraps a cause that is not an Error in a new instance", () => {
        const err = PartialOperationError.wrap("boom", "partly done", operation);
        expect(err).toBeInstanceOf(PartialOperationError);
        expect(err.cause).toBe("boom");
        expect(err.message).toBe("partly done");
        expect(err.operation).toBe(operation);
    });

    it("keeps an error's checks and lets its message and cause be replaced or removed, as on an Error", () => {
        const cause = new ConflictError({ statusCode: 409, message: "taken" });
        const err = PartialOperationError.wrap(cause, "partly done", operation);
        expect(err).toBeInstanceOf(ConflictError);
        expect(Object.keys(err)).toContain("operation");
        err.message = "changed";
        expect(err.message).toBe("changed");
        expect(delete (err as { message?: string }).message).toBe(true);
        expect(err.message).toBe("taken\nStatus code: 409");
        (err as { cause?: unknown }).cause = "other";
        expect(err.cause).toBe("other");
        expect(delete (err as { cause?: unknown }).cause).toBe(true);
    });

    const refused = { statusCode: 429, body: { message: "Too many requests!", code: 501 } };
    it.each<[string, Error]>([
        ["Clockify's rate limit refused it", new RateLimitError(refused)],
        ["Clockify's rate limit refused it, as the generated client throws it", new ClockifyApiError(refused)],
        ["the client's write policy refused it", Object.assign(new Error("No such feature."), { [Symbol.for("@apet97/clockify115-sdk.notSent")]: true })],
    ])("does not prove that nothing was applied when a later step failed because %s", (_name, cause) => {
        const provesNothingApplied = (err: unknown) => isClockifyRateLimitRefusal(err) || classifyWriteOutcome(err) === "definitely-failed";
        const wrapped = (applied: string[]) => PartialOperationError.wrap(cause, "not deleted", { ...operation, applied });
        expect(provesNothingApplied(cause)).toBe(true);
        expect(provesNothingApplied(wrapped([]))).toBe(true);
        expect(provesNothingApplied(wrapped(["archive"]))).toBe(false);
        expect(provesNothingApplied(promoteApiError(wrapped(["archive"])))).toBe(false);
        expect(classifyWriteOutcome(wrapped(["archive"]))).toBe("possibly-committed");
    });

    it("keeps the name of an error that cannot serve as a prototype, and lets it be replaced or removed", () => {
        const cause = new DOMException("aborted", "AbortError");
        const err = PartialOperationError.wrap(cause, "partly done", operation);
        expect(err).toBeInstanceOf(PartialOperationError);
        expect(err.name).toBe("AbortError");
        expect(err.cause).toBe(cause);
        err.name = "Renamed";
        expect(err.name).toBe("Renamed");
        expect(delete (err as { name?: string }).name).toBe(true);
    });
});
