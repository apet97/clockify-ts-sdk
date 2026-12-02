import { createClockifyClient } from "@apet97/clockify115-sdk";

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
        computeDelay: (attempt, response) => {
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
