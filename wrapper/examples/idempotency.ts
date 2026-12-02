import { randomUUID } from "node:crypto";

import { ConflictError, createClockifyClient, promoteApiError } from "@apet97/clockify115-sdk";

const apiKey = process.env.CLOCKIFY_API_KEY;
const workspaceId = process.env.CLOCKIFY_WORKSPACE_ID;

if (!apiKey || !workspaceId) {
    console.error("Set CLOCKIFY_API_KEY and CLOCKIFY_WORKSPACE_ID to run this example.");
    process.exit(1);
}

const client = createClockifyClient({ apiKey });

const idempotencyKey = randomUUID();
const tagName = `idempotency-demo-${idempotencyKey.slice(0, 8)}`;

const tag = await client.tags.create(
    { workspaceId, name: tagName },
    { headers: { "Idempotency-Key": idempotencyKey } },
);
console.log(`(1) tag created: ${tag.id}`);

try {
    await client.tags.create(
        { workspaceId, name: tagName },
        { headers: { "Idempotency-Key": idempotencyKey } },
    );
    console.log("(2) duplicate accepted unexpectedly — Clockify added idempotency support?");
} catch (raw) {
    const err = promoteApiError(raw);
    if (err instanceof ConflictError) {
        console.log("(2) duplicate rejected with 409 ConflictError (expected today)");
    } else {
        throw raw;
    }
}

await client.tags.delete({ workspaceId, tagId: tag.id ?? "" });
console.log(`(3) tag deleted: ${tag.id}`);
