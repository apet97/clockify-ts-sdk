import { randomUUID } from "node:crypto";

import { ClockifyApiTimeoutError, createClockifyClient } from "@apet97/clockify115-sdk";

const apiKey = process.env.CLOCKIFY_API_KEY;
const workspaceId = process.env.CLOCKIFY_WORKSPACE_ID;

if (!apiKey || !workspaceId) {
    console.error("Set CLOCKIFY_API_KEY and CLOCKIFY_WORKSPACE_ID to run this example.");
    process.exit(1);
}

const client = createClockifyClient({ apiKey });

try {
    await client.workspaces.list(undefined, { timeoutInSeconds: 2 });
    console.log("(1) workspaces.list returned within 2s");
} catch (err) {
    if (err instanceof ClockifyApiTimeoutError) {
        console.warn("(1) workspaces.list timed out within 2s");
    } else {
        throw err;
    }
}

await client.tags.list({ workspaceId }, { maxRetries: 0 });
console.log("(2) tags.list ran with retries disabled");

const ctrl = new AbortController();
const timer = setTimeout(() => ctrl.abort(), 5_000);
try {
    await client.projects.list({ workspaceId }, { abortSignal: ctrl.signal });
    console.log("(3) projects.list finished before abort fired");
} finally {
    clearTimeout(timer);
}

const idempotencyKey = randomUUID();
await client.tags.create(
    { workspaceId, name: `example-${idempotencyKey.slice(0, 8)}` },
    { headers: { "Idempotency-Key": idempotencyKey } },
);
console.log(`(4) tags.create sent with Idempotency-Key: ${idempotencyKey}`);
