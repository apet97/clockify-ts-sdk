import { createClockifyClient, isAbortError, promoteApiError } from "@apet97/clockify115-sdk";

async function main(): Promise<void> {
    const client = createClockifyClient();
    const workspaceId = process.env.CLOCKIFY_WORKSPACE_ID!;

    const controller = new AbortController();
    setTimeout(() => controller.abort(), 100);

    try {
        const tags = await client.tags.list({ workspaceId }, { abortSignal: controller.signal });
        console.log(`fetched ${tags.length} tags`);
    } catch (raw) {
        const err = promoteApiError(raw);
        if (isAbortError(err)) {
            console.log("aborted by caller — not retrying");
            return;
        }
        throw err;
    }
}

main().catch((err) => {
    console.error(err);
    process.exitCode = 1;
});
