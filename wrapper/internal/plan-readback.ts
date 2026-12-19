import { entryListBounds } from "../dates.js";
import { isClockifyApiError } from "../errors.js";
import { iterAll, readCompleteRecord } from "../iter.js";
import type { ClockifyLag } from "../lag.js";
import { callOperation, type OperationName } from "../operations.js";
import type { ClockifyApiClient } from "../src/index.js";
import { clientUpdate, projectUpdate, tagUpdate, taskUpdate, timeEntryUpdate } from "../updates.js";
import { resolveUncertainWrite, type ReadbackOutcome } from "../write-outcome.js";

import { isRecord } from "./is-record.js";
import type { ChangeDiff, PlanEntityId, WorkspaceChange } from "./plan-diff.js";
import { canonical } from "./plan-digest.js";

type Json = Record<string, unknown>;
type Resource = "timeEntries" | "projects" | "clients" | "tags" | "tasks";

/** What a read of Clockify says about one possibly committed mutation. Unknown never permits a write. */
export type ReadBackResult =
    | { readonly outcome: "applied"; readonly entityId?: PlanEntityId }
    | { readonly outcome: "not-applied" }
    | { readonly outcome: "unknown"; readonly reason: string; readonly candidate?: PlanEntityId };

export interface ReadBackItem extends ChangeDiff {
    readonly change: WorkspaceChange;
    /** For a create: IDs that matched its identity before it was sent. */
    readonly existing?: readonly string[];
}

const records = {
    timeEntries: { get: "timeEntries.get", id: "timeEntryId", update: timeEntryUpdate },
    projects: { get: "projects.get", id: "projectId", update: projectUpdate },
    clients: { get: "clients.get", id: "clientId", update: clientUpdate },
    tags: { get: "tags.get", id: "tagId", update: tagUpdate },
    tasks: { get: "tasks.get", id: "taskId", update: taskUpdate },
} as const;

export function resourceOf(change: WorkspaceChange): Resource {
    return change.action.split(".")[0] as Resource;
}

/** A complete single read: found, confirmed 404, or unreadable. */
export async function readTarget(
    client: ClockifyApiClient, workspaceId: string, resource: Resource, path: Record<string, string>,
): Promise<ReadbackOutcome<Json>> {
    try {
        const value = await readCompleteRecord<unknown>(callOperation(client, records[resource].get, { workspaceId, path }, {
            maxRetries: 0, jsonDecoding: "strict",
        }));
        if (!isRecord(value) || value.id !== path[records[resource].id]) {
            return { status: "unreadable", reason: "The read returned a different record.", error: undefined };
        }
        return { status: "found", value };
    } catch (error) {
        if (isClockifyApiError(error) && error.statusCode === 404) return { status: "absent" };
        return { status: "unreadable", reason: "The record could not be read.", error };
    }
}

function instant(value: unknown): number | undefined {
    if (typeof value !== "string" || !/(?:Z|[+-]\d{2}:?\d{2})$/iu.test(value)) return undefined;
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? ms : undefined;
}

/** Fields a create accepts but Clockify reports in another shape or not at all. */
export const unechoed: ReadonlySet<string> = new Set(["tasks", "memberships", "estimate", "customFields", "customAttributes", "type"]);

/**
 * Whether every desired value appears in the observed record. Primitive arrays compare as sets,
 * explicit instants compare as instants, and a null desired value matches a missing field.
 */
export function differences(desired: Json, observed: Json, prefix = ""): string[] {
    const out: string[] = [];
    for (const [key, want] of Object.entries(desired)) {
        if (want === undefined || (prefix === "" && unechoed.has(key))) continue;
        let have = observed[key];
        if ((key === "start" || key === "end") && prefix === "" && isRecord(observed.timeInterval)) {
            have = observed.timeInterval[key];
        }
        if (!same(want, have)) {
            if (isRecord(want) && isRecord(have)) out.push(...differences(want, have, prefix + key + "."));
            else out.push(prefix + key);
        }
    }
    return out;
}

function same(want: unknown, have: unknown): boolean {
    if (want === null) return have === null || have === undefined || have === "";
    if (isRecord(want)) return isRecord(have) && differences(want, have).length === 0;
    if (Array.isArray(want)) {
        if (!Array.isArray(have) || want.length !== have.length) return false;
        if (want.every((item) => !isRecord(item) && !Array.isArray(item))) {
            const sorted = (items: readonly unknown[]) => items.map(String).sort();
            return canonical(sorted(want as unknown[])) === canonical(sorted(have as unknown[]));
        }
        return want.every((item, index) => same(item, have[index]));
    }
    const a = instant(want);
    if (a !== undefined) return a === instant(have);
    return want === have;
}

function identity(change: WorkspaceChange): Json {
    const body: Json = isRecord(change.body) ? change.body : {};
    switch (resourceOf(change)) {
        case "projects": return { name: body.name, clientId: body.clientId ?? null };
        case "clients":
        case "tags":
        case "tasks": return { name: body.name };
        case "timeEntries": return {
            start: body.start, end: body.end, description: body.description ?? null,
            projectId: body.projectId ?? null, taskId: body.taskId ?? null,
        };
    }
}

async function listAll(
    client: ClockifyApiClient, name: OperationName, workspaceId: string, path: Json, query: Json,
): Promise<Json[]> {
    const rows: Json[] = [];
    const pages = iterAll(
        (request: Json) => callOperation(client, name, { workspaceId, path, query: { ...query, ...request } }, {
            maxRetries: 0, jsonDecoding: "strict",
        }) as unknown as PromiseLike<readonly Json[]>,
        {},
        { pageSize: 200, onPartialPage: () => { throw new Error("A search page was incomplete."); } },
    );
    for await (const row of pages) if (isRecord(row)) rows.push(row);
    return rows;
}

/**
 * Read one record by ID. When the direct read cannot say (for example an unrecorded status for a
 * missing record), fall back to a complete list search near the record's last known name or interval.
 */
export async function locate(
    client: ClockifyApiClient, workspaceId: string, userId: string | undefined, resource: Resource,
    path: Record<string, string>, hint: Json | null,
): Promise<ReadbackOutcome<Json>> {
    const direct = await readTarget(client, workspaceId, resource, path);
    if (direct.status !== "unreadable" || !hint) return direct;
    const id = path[records[resource].id];
    let rows: Json[];
    try {
        if (resource === "timeEntries") {
            const interval = isRecord(hint.timeInterval) ? hint.timeInterval : {};
            const owner = typeof hint.userId === "string" ? hint.userId : userId;
            if (!owner || typeof interval.start !== "string") return direct;
            const end = typeof interval.end === "string" ? interval.end : interval.start;
            rows = await listAll(client, "timeEntries.listForUser", workspaceId, { userId: owner },
                entryListBounds({ start: interval.start, end }));
        } else {
            if (typeof hint.name !== "string" || !hint.name) return direct;
            const name = hint.name;
            const strict = resource === "clients" ? {} : { "strict-name-search": true };
            const where = resource === "tasks" ? { projectId: path.projectId } : {};
            rows = await listAll(client, `${resource}.list` as OperationName, workspaceId, where, { name, ...strict });
        }
    } catch {
        return direct;
    }
    const match = rows.find((row) => row.id === id);
    return match ? { status: "found", value: match } : { status: "absent" };
}

type Search = { status: "done"; rows: Json[] } | { status: "unreadable"; reason: string; error: unknown };

/** Every record that matches a create's identity. Clockify allows identical records, so this can be several. */
async function searchMatching(
    client: ClockifyApiClient, workspaceId: string, userId: string | undefined, change: WorkspaceChange,
): Promise<Search> {
    const body: Json = isRecord(change.body) ? change.body : {};
    const name = typeof body.name === "string" ? body.name : "";
    let rows: Json[];
    try {
        switch (resourceOf(change)) {
            case "projects":
                rows = await listAll(client, "projects.list", workspaceId, {}, { name, "strict-name-search": true });
                break;
            case "clients":
                rows = await listAll(client, "clients.list", workspaceId, {}, { name });
                break;
            case "tags":
                rows = await listAll(client, "tags.list", workspaceId, {}, { name, "strict-name-search": true });
                break;
            case "tasks":
                rows = await listAll(client, "tasks.list", workspaceId, { projectId: (change.path as { projectId?: string } | undefined)?.projectId },
                    { name, "strict-name-search": true });
                break;
            case "timeEntries": {
                if (!userId) return { status: "unreadable", reason: "A time entry search needs the bound user.", error: undefined };
                rows = await listAll(client, "timeEntries.listForUser", workspaceId, { userId },
                    entryListBounds({ start: String(body.start), end: String(body.end) }));
                break;
            }
        }
    } catch (error) {
        return { status: "unreadable", reason: "The search did not complete.", error };
    }
    const want = identity(change);
    return {
        status: "done",
        rows: rows.filter((row) => differences(want, row).length === 0 && typeof row.id === "string" &&
            (row.workspaceId === undefined || row.workspaceId === workspaceId)),
    };
}

/**
 * The IDs of records that already match a create's identity, taken before it is sent. Read-back
 * never takes one of these as the create's result. Undefined when the search cannot run (no bound
 * user for a time entry); a failed search throws, because the create could not be attributed later.
 */
export async function existingMatches(
    client: ClockifyApiClient, workspaceId: string, userId: string | undefined, change: WorkspaceChange,
): Promise<string[] | undefined> {
    const found = await searchMatching(client, workspaceId, userId, change);
    if (found.status === "done") return found.rows.map((row) => String(row.id)).sort();
    if (found.error === undefined) return undefined;
    throw found.error instanceof Error ? found.error : new Error(found.reason, { cause: found.error });
}

/**
 * Search for the record a create would have made. A match is considered only if it is new since the
 * create's snapshot and not claimed by another item of the plan. Absent is reported only after a
 * complete search finds no such record.
 */
async function searchCreated(
    client: ClockifyApiClient, workspaceId: string, userId: string | undefined, change: WorkspaceChange,
    excluded: ReadonlySet<string> | undefined,
): Promise<ReadbackOutcome<Json>> {
    const found = await searchMatching(client, workspaceId, userId, change);
    if (found.status === "unreadable") return found;
    if (!excluded) {
        return found.rows.length
            ? { status: "unreadable", reason: "The plan has no snapshot of records that matched before this create.", error: undefined }
            : { status: "absent" };
    }
    const fresh = found.rows.filter((row) => !excluded.has(String(row.id)));
    if (fresh.length > 1) return { status: "unreadable", reason: "More than one new record matches this create.", error: undefined };
    return fresh.length ? { status: "found", value: fresh[0]! } : { status: "absent" };
}

const CANDIDATE_REASON = "One new record matches this create, but nothing shows this create made it. " +
    "Check the candidate and resolve the item.";

/**
 * Decide from Clockify alone whether a possibly committed mutation landed. Waits follow the behaviour
 * model's lag policy. A create is called not applied only after a settled, complete search finds no
 * new record; a create is never called applied, because one new match may be another client's
 * identical record: it is returned as a candidate. `claimed` holds entity IDs other items of the same plan already own.
 */
export async function readBackChange(
    client: ClockifyApiClient, workspaceId: string, userId: string | undefined, item: ReadBackItem, lag: ClockifyLag,
    claimed: ReadonlySet<string> = new Set(),
): Promise<ReadBackResult> {
    const { change } = item;
    const resource = resourceOf(change);
    if (item.kind === "create") {
        const excluded = item.existing && new Set([...item.existing, ...claimed]);
        const found = await resolveUncertainWrite(() => searchCreated(client, workspaceId, userId, change, excluded), { lag });
        switch (found.status) {
            // Clockify records nothing that ties a record to the request that made it, so another
            // client's identical create is indistinguishable from ours: offer it, never adopt it.
            case "found": return { outcome: "unknown", reason: CANDIDATE_REASON, candidate: String(found.value.id) };
            case "absent": return { outcome: "not-applied" };
            case "unreadable": return { outcome: "unknown", reason: found.reason };
        }
    }
    const path = item.request.path as Record<string, string>;
    const read = () => readTarget(client, workspaceId, resource, path);
    if (item.kind === "delete") {
        const find = () => locate(client, workspaceId, userId, resource, path, item.before);
        const result = await lag.readAgainUnless(await find(), (r) => r.status !== "found", find);
        if (result.status === "absent") return { outcome: "applied" };
        return result.status === "found" ? { outcome: "not-applied" } : { outcome: "unknown", reason: result.reason };
    }
    const update = records[resource].update;
    const patch = (change.patch ?? {}) as never;
    const landed = (r: ReadbackOutcome<Json>) => r.status === "found" && update.changed(r.value, patch).length === 0;
    const result = await lag.readAgainUnless(await read(), landed, read);
    if (result.status !== "found") {
        return { outcome: "unknown", reason: result.status === "absent" ? "The record no longer exists." : result.reason };
    }
    if (landed(result)) return { outcome: "applied" };
    const untouched = item.before !== null &&
        canonical(update.previous(result.value, item.changed)) === canonical(update.previous(item.before, item.changed));
    return untouched ? { outcome: "not-applied" } : { outcome: "unknown", reason: "Someone else changed the record." };
}
