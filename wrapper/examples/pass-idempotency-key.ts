import { createClockifyClient } from "@apet97/clockify115-sdk";
import { randomUUID } from "node:crypto";

async function main(): Promise<void> {
    const client = createClockifyClient();
    const workspaceId = process.env.CLOCKIFY_WORKSPACE_ID!;

    const key = randomUUID();
    const tag = await client.tags.create(
        { workspaceId, name: `idempotency-example-${Date.now()}` },
        { headers: { "Idempotency-Key": key } },
    );

    console.log(`created tag ${tag.id} with Idempotency-Key ${key}`);
}

main().catch((err) => {
    console.error(err);
    process.exitCode = 1;
});
