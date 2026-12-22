import { recoveryForCode } from "@apet97/clockify115-sdk/error-codes";
import { ClockifyConnectionError, ConflictError } from "@apet97/clockify115-sdk/errors";
import { describe, expect, it } from "vitest";

import { FAILURE_HINTS, failureCode, failureHint } from "../src/diagnose.js";

const http = (status: number, message = "x") => new ConflictError({ statusCode: status, message });

describe("failureCode", () => {
    it("classifies HTTP status the same way errorResult does", () => {
        expect(failureCode(http(401))).toBe("auth_or_permission");
        expect(failureCode(http(403))).toBe("auth_or_permission");
        expect(failureCode(http(404))).toBe("not_found");
        expect(failureCode(http(429))).toBe("rate_limited");
        expect(failureCode(http(402))).toBe("feature_unavailable");
        expect(failureCode(http(409))).toBe("conflict");
        expect(failureCode(http(500))).toBe("clockify_upstream_error");
        expect(failureCode(http(503))).toBe("clockify_upstream_error");
    });

    it("uses the SDK cause-aware classifier for a connection error (statusCode null)", () => {
        const err = new ClockifyConnectionError({ message: "request to workspace API failed", cause: new Error("ENOTFOUND") });
        expect(failureCode(err)).toBe("connection_error");
    });

    it("falls back to the message matcher for non-SDK aborts", () => {
        expect(failureCode(new Error("operation aborted"))).toBe("aborted");
    });
});

describe("failureHint", () => {
    it("gives a 401/403 hint that points at Profile > API key", () => {
        const out = failureHint(http(401));
        expect(out.hint).toBe(FAILURE_HINTS.auth_or_permission);
        expect(out.hint).toContain("Profile");
        expect(out.retryable).toBe(false);
    });

    it("gives a 404 hint that points at the 24-character workspace id", () => {
        const out = failureHint(http(404));
        expect(out.hint).toContain("24-character workspace id");
        expect(out.retryable).toBe(false);
    });

    it("gives a network hint and marks it retryable", () => {
        const err = new ClockifyConnectionError({ message: "fetch failed", cause: new Error("ECONNRESET") });
        const out = failureHint(err);
        expect(out.hint).toBe(FAILURE_HINTS.connection_error);
        expect(out.retryable).toBe(true);
    });

    it("gives the registry's advice for a rate limit, because a write that it refused can be sent again", () => {
        expect(failureHint(http(429))).toEqual({ hint: recoveryForCode("rate_limited"), retryable: true });
        expect(failureHint(undefined, "rate_limited_retry_after"))
            .toEqual({ hint: recoveryForCode("rate_limited_retry_after"), retryable: true });
    });

    it("gives a 5xx upstream hint and marks it retryable", () => {
        expect(failureHint(http(500)).retryable).toBe(true);
        expect(failureHint(http(500)).hint).toBe(FAILURE_HINTS.clockify_upstream_error);
    });

    it.each(["connection_error", "clockify_upstream_error"] as const)("does not tell a caller to repeat a write after %s", (code) => {
        expect(failureHint(undefined, code).hint).toMatch(/repeat a read with backoff\. A write can have applied: read it back first\./iu);
    });

    it("falls back to the registry recovery for a code without a custom hint", () => {
        const out = failureHint(http(409));
        expect(out.hint).not.toBe("");
        expect(FAILURE_HINTS.conflict).toBeUndefined();
        expect(out.retryable).toBe(false);
    });

    it("honors an explicitly supplied code (doctor-tool path)", () => {
        expect(failureHint(http(500), "auth_or_permission").hint).toBe(FAILURE_HINTS.auth_or_permission);
    });
});
