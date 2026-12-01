import type { ClockifyRequestOptions } from "./request-options.js";
import type { ClockifyApi } from "./requests.js";
import type { ClockifyApiClient } from "./src/index.js";

type Client = Pick<ClockifyApiClient, "timeEntries">;
type StoppedEntry = Awaited<ReturnType<ClockifyApiClient["timeEntries"]["updateForUser"]>>;

export type StoppedTimer =
    | { readonly running: false }
    | { readonly running: true; readonly entry: StoppedEntry & { id: string } };

export async function findRunningEntry(
    client: Client,
    { workspaceId, userId }: { workspaceId: string; userId: string },
    options?: ClockifyRequestOptions,
): Promise<ClockifyApi.TimeEntry | undefined> {
    if (userId.trim() === "") throw new TypeError("findRunningEntry: userId must not be empty.");
    const entries = await client.timeEntries.listForUser(
        { workspaceId, userId, "in-progress": true, "page-size": 1 },
        options,
    );
    return runningEntryOf(entries, userId);
}

export function runningEntryOf<Entry extends Partial<ClockifyApi.TimeEntry>>(
    entries: readonly Entry[],
    userId: string,
): Entry | undefined {
    return entries.find((entry) => entry.id && entry.userId === userId && entry.timeInterval?.end == null);
}

export async function stopRunningEntry(
    client: Client,
    { workspaceId, userId, end = new Date() }: { workspaceId: string; userId: string; end?: Date | string },
    options?: ClockifyRequestOptions,
): Promise<StoppedTimer> {
    const running = await findRunningEntry(client, { workspaceId, userId }, options);
    if (running === undefined) return { running: false };
    const entry = (await client.timeEntries.updateForUser(
        { workspaceId, userId, end: typeof end === "string" ? end : end.toISOString() },
        options,
    )) as Partial<StoppedEntry> | null | undefined;
    return { running: true, entry: { ...entry, id: entry?.id || running.id } };
}
