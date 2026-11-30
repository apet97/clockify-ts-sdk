/**
 * Custom retry policy with manual `computeDelay` (full-jitter
 * exponential backoff) and a wider retryable-status-code set.
 * Disables the generated client's retry layer by default — the factory sets
 * `maxRetries: 0` on that layer when `retryPolicy` is supplied to
 * avoid nested retry loops.
 *
 * Run: `npx tsx examples/retry-custom.ts` (no real API calls).
 */
import { createClockifyClient } from "clockify-sdk-ts-115";

// `??` alone would not catch CLOCKIFY_API_KEY="" (an empty string is
// neither null nor undefined), and this repo's own local-proof convention
// runs with exactly that — treat a blank string the same as unset.
const envApiKey = process.env.CLOCKIFY_API_KEY;
const client = createClockifyClient({
    apiKey: envApiKey && envApiKey.length > 0 ? envApiKey : "demo-key",
    retryPolicy: {
        maxRetries: 5,
        initialDelayMs: 250,
        maxDelayMs: 30_000,
        jitter: 0.5,
        retryableStatusCodes: [408, 429, 500, 502, 503, 504, 520, 522],
        retryableMethods: ["GET", "HEAD", "OPTIONS"],
        // Full-jitter: sleep [0, baseDelay] uniformly. Decorrelated
        // backoff variant — friendlier to bursty failure modes.
        computeDelay: (attempt, response) => {
            // This replaces the built-in delay, Retry-After handling included:
            // the header is either whole seconds or a date.
            const retryAfter = response?.headers.get("Retry-After")?.trim();
            if (retryAfter) {
                const wait = /^\d+$/.test(retryAfter)
                    ? Number(retryAfter) * 1000
                    : Date.parse(retryAfter) - Date.now();
                if (wait >= 0) return Math.min(wait, 30_000);
            }
            const base = Math.min(250 * 2 ** attempt, 30_000);
            return Math.random() * base;
        },
    },
});

console.log("Client constructed with custom retry policy:", typeof client.tags);
console.log("The generated client retry loop is automatically disabled (maxRetries: 0).");
