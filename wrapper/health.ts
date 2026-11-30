/**
 * Client health-check primitive.
 *
 * One-call preflight that verifies connectivity, auth, and server
 * clock — by calling the "current user" endpoint, measuring
 * wall-clock latency, and parsing the response `Date` header for
 * clock-drift detection.
 *
 * Does NOT throw on error. Returns `{ ok: false, error }` for
 * uniform handling at call sites:
 *
 * @example
 * ```ts
 * import { createClockifyClient } from "clockify-sdk-ts-115";
 *
 * const client = createClockifyClient();
 * const health = await client.health();
 *
 * if (!health.ok) {
 *   console.error("clockify unhealthy", health.error);
 *   process.exit(1);
 * }
 * console.log(`signed in as ${health.user?.email} (${health.latencyMs}ms latency)`);
 * ```
 */
import type { UserDtoV1 } from "./src/api/types/UserDtoV1.js";
import type { ClockifyApiClient } from "./src/index.js";

/** Result of {@link clockifyHealth}. */
export interface HealthCheckResult {
    /** True if the underlying API call succeeded with a 2xx. */
    ok: boolean;
    /** `identified` when the response named the authenticated user (a non-blank `id`).
     *  `ok: true` with `unavailable` is a 2xx that named nobody, such as an empty 204. */
    userState?: "identified" | "unavailable";
    /** The current-user payload, as received. Check {@link userState} before relying on it. */
    user?: UserDtoV1;
    /** Single-request wall-clock latency in ms. */
    latencyMs: number;
    /** Server-reported time parsed from the response `Date` header.
     *  Useful for client-clock-drift detection. Absent when the
     *  header was missing or unparseable. */
    serverTime?: Date;
    /** The error, when `ok: false`. The shape is whatever the
     *  underlying SDK throws — most commonly a `ClockifyApiError`
     *  subclass. Inspect via `instanceof`. */
    error?: unknown;
}

/**
 * Compute a {@link HealthCheckResult} by calling the current-user
 * endpoint (`GET /user`). Exported so callers can use it without
 * going through the `client.health()` shortcut.
 *
 * @example
 * ```ts
 * import { createClockifyClient, clockifyHealth } from "clockify-sdk-ts-115";
 *
 * const client = createClockifyClient();
 * const result = await clockifyHealth(client);
 * if (!result.ok) throw result.error;
 * ```
 */
export async function clockifyHealth(client: ClockifyApiClient): Promise<HealthCheckResult> {
    const start = Date.now();
    try {
        const { data, rawResponse } = await client.users.getCurrentUser().withRawResponse();
        const latencyMs = Date.now() - start;
        const dateHeader = rawResponse.headers.get("date");
        const result: HealthCheckResult = {
            ok: true,
            userState: userStateOf(data),
            user: data,
            latencyMs,
        };
        if (dateHeader != null) {
            const parsed = Date.parse(dateHeader);
            if (Number.isFinite(parsed)) {
                result.serverTime = new Date(parsed);
            }
        }
        return result;
    } catch (error) {
        return {
            ok: false,
            userState: "unavailable",
            latencyMs: Date.now() - start,
            error,
        };
    }
}

/** The type promises a user; a 204 carries none and a mislabelled body is a string. */
function userStateOf(user: { id?: unknown } | null | undefined): "identified" | "unavailable" {
    return typeof user?.id === "string" && user.id.trim() !== "" ? "identified" : "unavailable";
}
