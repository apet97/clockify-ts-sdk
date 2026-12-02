import { createClockifyClient, getRateLimitFromError, isRateLimitError } from "@apet97/clockify115-sdk";

const envApiKey = process.env.CLOCKIFY_API_KEY;
const client = createClockifyClient({
    apiKey: envApiKey && envApiKey.length > 0 ? envApiKey : "demo-key",
    retryPolicy: {
        maxRetries: 4,
        initialDelayMs: 500,
        maxDelayMs: 30_000,
        retryableStatusCodes: [429, 500, 502, 503, 504],
    },
});

console.log("Client constructed with retry-on-429 policy.", typeof client.tags);

async function safeList(workspaceId: string): Promise<void> {
    try {
        await client.tags.list({ workspaceId });
    } catch (err) {
        if (isRateLimitError(err)) {
            const snapshot = getRateLimitFromError(err);
            const resetAt = snapshot?.resetAt?.toISOString() ?? "unknown";
            console.error(`rate limited; window resets at ${resetAt} (${snapshot?.remaining ?? "?"}/${snapshot?.limit ?? "?"} left)`);
            return;
        }
        throw err;
    }
}

void safeList;
