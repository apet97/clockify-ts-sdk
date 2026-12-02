import { createClockifyClient } from "@apet97/clockify115-sdk";

const apiKey = process.env.CLOCKIFY_API_KEY;
const workspaceId = process.env.CLOCKIFY_WORKSPACE_ID;

if (!apiKey || !workspaceId) {
    console.error("Set CLOCKIFY_API_KEY and CLOCKIFY_WORKSPACE_ID to run this example.");
    process.exit(1);
}

const log = {
    info: (meta: Record<string, unknown>, msg: string) =>
        console.log(JSON.stringify({ level: "info", msg, ...meta })),
    warn: (meta: Record<string, unknown>, msg: string) =>
        console.warn(JSON.stringify({ level: "warn", msg, ...meta })),
    error: (meta: Record<string, unknown>, msg: string) =>
        console.error(JSON.stringify({ level: "error", msg, ...meta })),
};

const client = createClockifyClient({
    apiKey,
    hooks: {
        beforeRequest: ({ method, url, requestId }) => {
            log.info({ method, url, requestId }, "clockify.request.start");
        },
        afterResponse: ({ method, url, requestId, response, durationMs }) => {
            log.info(
                { method, url, requestId, status: response.status, durationMs },
                "clockify.request.end",
            );
        },
        onError: ({ method, url, requestId, error, durationMs }) => {
            log.error(
                {
                    method,
                    url,
                    requestId,
                    error: error instanceof Error ? error.message : String(error),
                    durationMs,
                },
                "clockify.request.error",
            );
        },
        onRetry: ({ method, url, requestId, nextAttempt, delayMs }) => {
            log.warn({ method, url, requestId, nextAttempt, delayMs }, "clockify.request.retry");
        },
    },
});

const tags = await client.tags.list({ workspaceId });
log.info({ count: tags.length }, "clockify.example.complete");
