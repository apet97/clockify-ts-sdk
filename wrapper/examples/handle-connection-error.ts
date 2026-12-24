import { createClockifyClient, isConnectionError } from "@apet97/clockify115-sdk";

async function main(): Promise<void> {
    const client = createClockifyClient({
        apiKey: process.env.CLOCKIFY_API_KEY!,
        environment: "http://127.0.0.1:1",
    });

    try {
        await client.tags.list({
            workspaceId: process.env.CLOCKIFY_WORKSPACE_ID ?? "x",
        });
    } catch (err) {
        if (isConnectionError(err)) {
            console.log("connection failed:", err.message);
            console.log("cause:", err.cause);
            return;
        }
        throw err;
    }
}

main().catch((err) => {
    console.error(err);
    process.exitCode = 1;
});
