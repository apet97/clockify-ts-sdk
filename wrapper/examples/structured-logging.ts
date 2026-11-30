/**
 * Wire the SDK's request/response stream into a structured logger.
 *
 * `hooks` carry the events: `beforeRequest`, `afterResponse`, `onError`
 * and `onRetry`. They receive the live `ctx.headers` (including the auth
 * header) — if you log them, redact `X-Api-Key` / `X-Addon-Token` /
 * `Authorization` yourself. The client's `logging` option receives no
 * request events, so it is not used here.
 *
 * Shown below: a Pino-shaped logger fed by hook adapters that add
 * timing and request IDs.
 *
 * Run: `CLOCKIFY_API_KEY=xxx CLOCKIFY_WORKSPACE_ID=yyy npx tsx examples/structured-logging.ts`
 */
import { createClockifyClient } from "clockify-sdk-ts-115";

const apiKey = process.env.CLOCKIFY_API_KEY;
const workspaceId = process.env.CLOCKIFY_WORKSPACE_ID;

if (!apiKey || !workspaceId) {
    console.error("Set CLOCKIFY_API_KEY and CLOCKIFY_WORKSPACE_ID to run this example.");
    process.exit(1);
}

// Real wire-up:
//   import pino from "pino";
//   const log = pino({ level: "debug" });
// Here we use a console-backed fake to keep the example dep-free.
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
    // Per-stage hooks. Add timing, request IDs, and method labels to
    // the structured fields. Hooks receive already-correlated context;
    // you don't need to thread the request ID yourself.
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
