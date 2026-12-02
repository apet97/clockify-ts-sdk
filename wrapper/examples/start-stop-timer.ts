import { ClockifyApiError, createClockifyClient } from "@apet97/clockify115-sdk";
import { stopRunningEntry } from "@apet97/clockify115-sdk/timer";

const apiKey = process.env.CLOCKIFY_API_KEY;
const workspaceId = process.env.CLOCKIFY_WORKSPACE_ID;
if (!apiKey || !workspaceId) {
    console.error("Set CLOCKIFY_API_KEY + CLOCKIFY_WORKSPACE_ID to run this example.");
    process.exit(1);
}

const client = createClockifyClient({ apiKey });

const me = await client.users.getCurrentUser();
const userId = me.id;
if (!userId) {
    console.error("Could not resolve the current user id.");
    process.exit(1);
}

let entryId: string | undefined;
try {
    const running = await client.timeEntries.create({
        workspaceId,
        start: new Date().toISOString(),
        description: `sdk-example-timer-${Date.now()}`,
    });
    entryId = running.id ?? undefined;
    if (!entryId) throw new Error("server did not return an entry id");
    console.log(`Started timer ${entryId}`);

    const stopped = await stopRunningEntry(client, { workspaceId, userId });
    console.log(stopped.running ? `Stopped timer ${stopped.entry.id}` : "No timer was running.");

    await client.timeEntries.delete({ workspaceId, timeEntryId: entryId });
    console.log(`Deleted timer ${entryId}`);
} catch (err) {
    if (entryId) {
        try {
            await client.timeEntries.delete({ workspaceId, timeEntryId: entryId });
        } catch {
        }
    }
    if (err instanceof ClockifyApiError) {
        console.error(`timer flow failed [${err.statusCode}]:`, err.body);
    } else {
        console.error("Unexpected error:", err);
    }
    process.exit(1);
}
