import { createClockifyClient, isConnectionError, promoteApiError } from "@apet97/clockify115-sdk";

async function main(): Promise<void> {
    const client = createClockifyClient({
        apiKey: process.env.CLOCKIFY_API_KEY!,
        environment: "http://127.0.0.1:1",
    });

    try {
        await client.tags.list({
            workspaceId: process.env.CLOCKIFY_WORKSPACE_ID ?? "x",
        });
    } catch (raw) {
        const err = promoteApiError(raw);
        if (isConnectionError(err)) {
            console.log("connection failed:", (err as Error).message);
            console.log("cause:", err instanceof Error ? err.cause : undefined);
            return;
        }
        throw err;
    }
}

main().catch((err) => {
    console.error(err);
    process.exitCode = 1;
});
