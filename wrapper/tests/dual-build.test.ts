import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import type * as SdkRoot from "../index.js";

const WRAPPER_ROOT = resolve(import.meta.dirname, "..");
const ESM_INDEX = resolve(WRAPPER_ROOT, "dist/esm/index.js");
const CJS_INDEX = resolve(WRAPPER_ROOT, "dist/cjs/index.js");

const EXPECTED_EXPORTS = [
    "ClockifyApiClient",
    "WebhookSignatureMismatchError",
    "ClockifyApiError",
    "ClockifyApiTimeoutError",
    "BadRequestError",
    "UnauthorizedError",
    "ForbiddenError",
    "NotFoundError",
    "MethodNotAllowedError",
    "createClockifyClient",
    "composedFetch",
    "iterAll",
    "iterPages",
    "verifyClockifyWebhook",
    "constructEvent",
    "getRequestIdFromError",
    "withResponse",
] as const;

const dualBuildAvailable = existsSync(ESM_INDEX) && existsSync(CJS_INDEX);
const describeBuilt = dualBuildAvailable ? describe : describe.skip;

if (!dualBuildAvailable) {
    console.warn(
        "[dual-build.test] dist/esm or dist/cjs missing — skipping. Run `npm run build` first.",
    );
}

describeBuilt("dual ESM + CJS public surface", () => {
    it("ESM exposes every expected name", async () => {
        const m = (await import(ESM_INDEX)) as Record<string, unknown>;
        const missing = EXPECTED_EXPORTS.filter(
            (name) => typeof m[name] !== "function" && typeof m[name] !== "object",
        );
        expect(missing).toEqual([]);
    });

    it("CJS exposes every expected name", () => {
        const require_ = createRequire(import.meta.url);
        const m = require_(CJS_INDEX) as Record<string, unknown>;
        const missing = EXPECTED_EXPORTS.filter(
            (name) => typeof m[name] !== "function" && typeof m[name] !== "object",
        );
        expect(missing).toEqual([]);
    });

    it("ESM and CJS expose the same set of names (no drift)", async () => {
        const esm = (await import(ESM_INDEX)) as Record<string, unknown>;
        const require_ = createRequire(import.meta.url);
        const cjs = require_(CJS_INDEX) as Record<string, unknown>;

        const ignored = new Set(["default", "__esModule"]);
        const esmNames = new Set(Object.keys(esm).filter((k) => !ignored.has(k)));
        const cjsNames = new Set(Object.keys(cjs).filter((k) => !ignored.has(k)));

        const onlyEsm = [...esmNames].filter((n) => !cjsNames.has(n));
        const onlyCjs = [...cjsNames].filter((n) => !esmNames.has(n));

        expect(onlyEsm).toEqual([]);
        expect(onlyCjs).toEqual([]);
    });
});

it("classifies errors across the installed module formats", async () => {
    type Sdk = typeof SdkRoot;
    const esm: Sdk = await import(ESM_INDEX);
    const cjs: Sdk = createRequire(import.meta.url)(CJS_INDEX);
    for (const [producer, consumer] of [
        [esm, cjs],
        [cjs, esm],
    ] as const) {
        const client = producer.createClockifyClient({
            apiKey: crypto.randomUUID(),
            maxRetries: 0,
            fetch: async () => Response.json({ code: 429, message: "Too many requests!" }, { status: 429 }),
        });
        const failure: unknown = await client.workspaces.list().catch((err: unknown) => err);
        expect(failure).toBeInstanceOf(producer.ClockifyApiError);
        expect(consumer.isClockifyApiError(failure)).toBe(true);
        expect(consumer.isRateLimitError(failure)).toBe(true);
        expect(consumer.getStableErrorCode(failure)).toBe("rate_limited");
        // AM-4: Clockify's rate-limit message does not prove that the request was refused.
        expect(consumer.classifyWriteOutcome(failure)).toBe("possibly-committed");
        const empty = new producer.ClockifyApiClient({
            apiKey: crypto.randomUUID(), maxRetries: 0, fetch: async () => new Response(null, { status: 429 }),
        });
        const unverified: unknown = await empty.workspaces.list().catch((err: unknown) => err);
        expect(consumer.isRateLimitError(unverified)).toBe(true);
        expect(consumer.classifyWriteOutcome(unverified)).toBe("possibly-committed");
        const promoted = producer.promoteApiError(failure);
        expect(consumer.promoteApiError(promoted)).toBe(promoted);
        expect(consumer.isConnectionError(new producer.ClockifyConnectionError({}))).toBe(true);
        expect(consumer.isAbortError(new producer.ClockifyAbortError({}))).toBe(true);
        expect(
            consumer.getStableErrorCode(
                new producer.AddonTokenRestrictionError({ method: "GET", path: "/" }),
            ),
        ).toBe("addon_token_restricted");
        expect(consumer.classifyWriteOutcome(new producer.ClockifyApiTimeoutError("timeout"))).toBe(
            "possibly-committed",
        );
        for (const type of [producer.ConflictError, producer.InternalServerError, producer.ServiceUnavailableError]) {
            const original = new type({});
            expect(consumer.promoteApiError(original)).toBe(original);
        }
        class LocalRateLimit extends consumer.RateLimitError {}
        expect(promoted).not.toBeInstanceOf(LocalRateLimit);
        expect(new LocalRateLimit({})).toBeInstanceOf(producer.RateLimitError);
        expect(new producer.NotFoundError()).toBeInstanceOf(consumer.NotFoundError);
        expect(new producer.NotFoundError()).not.toBeInstanceOf(consumer.ForbiddenError);
        expect(consumer.isClockifyApiError(null)).toBe(false);
        expect(consumer.isClockifyApiError("ClockifyApiError")).toBe(false);
        expect(consumer.isRateLimitError(Object.assign(new Error(), { statusCode: 429 }))).toBe(
            false,
        );
    }
});

it("recognizes every exported error across both module formats", async () => {
    const manifest = JSON.parse(readFileSync(resolve(WRAPPER_ROOT, "package.json"), "utf8"));
    type Entry = { import: { default: string }; require: { default: string } };
    // The behaviour bundle and its schema are data entries without code.
    const entries = (Object.values(manifest.exports) as (Entry | string)[]).filter((entry): entry is Entry => typeof entry !== "string");
    entries.push({
        import: { default: "dist/esm/internal/redirect-not-allowed-error.js" },
        require: { default: "dist/cjs/internal/redirect-not-allowed-error.js" },
    });
    const require = createRequire(import.meta.url);
    for (const entry of entries) {
        const esm = await import(resolve(WRAPPER_ROOT, entry.import.default));
        const cjs = require(resolve(WRAPPER_ROOT, entry.require.default));
        for (const [source, target] of [[esm, cjs], [cjs, esm]]) {
            for (const [name, value] of Object.entries(source)) {
                if (typeof value === "function" && value.prototype instanceof Error) {
                    expect.soft(Object.create(value.prototype), name).toBeInstanceOf(target[name]);
                }
            }
        }
    }
});
