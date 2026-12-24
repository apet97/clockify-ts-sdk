import { clockifyErrorDetail } from "./errors.js";
import {
    errorsMatchTimerRequiredDescription,
    errorsMatchTimerRequiredProject,
    errorsMatchTimerRequiredTag,
    errorsMatchTimerRequiredTask,
    paging,
} from "./generated/behavior-policy.js";
import { entryTagIds, entryTaskId, type EntryLinks } from "./internal/entry-links.js";
import { matches } from "./internal/policy-match.js";
import type { ClockifyRequestOptions } from "./request-options.js";
import type { ClockifyApi } from "./requests.js";
import type { ClockifyApiClient } from "./src/index.js";
import { resendRefusedWrite } from "./write-outcome.js";

type Client = Pick<ClockifyApiClient, "timeEntries">;

/** A field a workspace can require on every time entry ("Time entry required fields" in the workspace settings). */
export type RequiredEntryField = "project" | "task" | "tag" | "description";

const REQUIRED_ENTRY_SETTINGS = [
    ["forceProjects", "project"],
    ["forceTasks", "task"],
    ["forceTags", "tag"],
    ["forceDescription", "description"],
] as const;

/** The fields a workspace requires on every time entry, read from its `workspaceSettings`. */
export function requiredEntryFields(workspaceSettings: unknown): RequiredEntryField[] {
    if (workspaceSettings == null || typeof workspaceSettings !== "object") return [];
    const settings = workspaceSettings as Record<string, unknown>;
    return REQUIRED_ENTRY_SETTINGS.filter(([key]) => settings[key] === true).map(([, field]) => field);
}

const errorsMatchTimerRequired = {
    project: errorsMatchTimerRequiredProject,
    task: errorsMatchTimerRequiredTask,
    tag: errorsMatchTimerRequiredTag,
    description: errorsMatchTimerRequiredDescription,
} as const;

/** The required fields a Clockify error text names, such as "Tags are either required or ...". */
export function requiredFieldsNamed(detail: string): RequiredEntryField[] {
    return REQUIRED_ENTRY_SETTINGS.map(([, field]) => field).filter((field) =>
        matches(errorsMatchTimerRequired[field], detail),
    );
}

/**
 * The fields of `fields` that the entry lacks: no project, no task, no tag, or a blank description. `entry` is a request
 * body, an entry that a read answered, or the payload of a webhook delivery, which holds the task and the tags as records.
 */
export function entryLacks(
    fields: readonly RequiredEntryField[],
    entry: EntryLinks & { projectId?: unknown; description?: unknown },
): RequiredEntryField[] {
    const taskId = entryTaskId(entry), tagIds = entryTagIds(entry);
    const present: Record<RequiredEntryField, boolean> = {
        project: typeof entry.projectId === "string" && entry.projectId !== "",
        task: typeof taskId === "string" && taskId !== "",
        tag: Array.isArray(tagIds) && tagIds.length > 0,
        description: typeof entry.description === "string" && entry.description.trim() !== "",
    };
    return [...new Set(fields)].filter((field) => !present[field]);
}

/**
 * The required fields Clockify names when it answers 400 to a create, update or stop of a time entry. Clockify gives the
 * same answer for an archived project or a finished task; leave out a field the request supplied.
 */
export function refusedEntryFields(err: unknown): RequiredEntryField[] {
    if ((err as { statusCode?: unknown } | null)?.statusCode !== 400) return [];
    return requiredFieldsNamed(clockifyErrorDetail(err));
}
type StoppedEntry = Awaited<ReturnType<ClockifyApiClient["timeEntries"]["updateForUser"]>>;

/**
 * Whether new time on this project, or on this task of it, should be billable. Clockify saves an entry that names no
 * `billable` as not billable, also on a billable project (addon-user-tokens.json), and such time is on no invoice.
 * With a task, both have to be billable: where administrators alone may change the flag, Clockify refuses `true` on a
 * project that is not billable (live-settings-billable.json). Undefined when a record cannot be read: tell the person then,
 * because time on a billable project is missing on the invoice.
 */
export async function isBillableWork(
    client: Pick<ClockifyApiClient, "projects" | "tasks">,
    work: { workspaceId: string; projectId: string; taskId?: string | undefined },
): Promise<boolean | undefined> {
    const { workspaceId, projectId, taskId } = work;
    try {
        const records: { billable?: boolean | null }[] = await Promise.all([
            client.projects.get({ workspaceId, projectId }), ...(taskId ? [client.tasks.get({ workspaceId, projectId, taskId })] : []),
        ]);
        return records.every(({ billable }) => billable === true);
    } catch {
        return undefined;
    }
}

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
        { workspaceId, userId, "in-progress": true, "page-size": paging.running },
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

/**
 * Stops the running entry of a user. Clockify stops whatever timer runs when the request arrives, so before a stop that it
 * refused for its rate limit is sent again, the running entry is read again. When the one found first no longer runs,
 * nothing more is sent and the result is `{ running: false }`: a timer that started meanwhile keeps running.
 *
 * Where the workspace requires a project, Clockify also refuses (400) to stop a timer whose project was archived after the start,
 * and the timer keeps running (live-open-entries-and-projects.json rows 14 and 23). `refusedEntryFields` of the error then names
 * `project`: set another one with `timeEntryUpdate.apply`, then stop again.
 */
export async function stopRunningEntry(
    client: Client,
    { workspaceId, userId, end = new Date() }: { workspaceId: string; userId: string; end?: Date | string },
    options?: ClockifyRequestOptions,
): Promise<StoppedTimer> {
    const running = await findRunningEntry(client, { workspaceId, userId }, options);
    if (running === undefined) return { running: false };
    const signal = options?.abortSignal ?? undefined;
    const request = { workspaceId, userId, end: typeof end === "string" ? end : end.toISOString() };
    const replaced = new Error("The entry found first no longer runs.");
    try {
        const entry = (await resendRefusedWrite(() => client.timeEntries.updateForUser(request, options), {
            ...(signal && { signal }),
            beforeResend: async () => {
                if ((await findRunningEntry(client, { workspaceId, userId }, options))?.id !== running.id) throw replaced;
            },
        })) as Partial<StoppedEntry> | null | undefined;
        return { running: true, entry: { ...entry, id: entry?.id || running.id } };
    } catch (error) {
        if (error === replaced) return { running: false };
        throw error;
    }
}
