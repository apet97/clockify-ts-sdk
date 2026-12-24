import { entryListBounds } from "../dates.js";
import { isClockifyApiError } from "../errors.js";
import { iterAll, readCompleteRecord } from "../iter.js";
import type { ClockifyLag } from "../lag.js";
import { callOperation, type OperationName } from "../operations.js";
import type { ClockifyApiClient } from "../src/index.js";
import { clientUpdate, projectUpdate, tagUpdate, taskUpdate, timeEntryUpdate } from "../updates.js";
import { resolveUncertainWrite, type ReadbackOutcome } from "../write-outcome.js";

import { isRecord } from "./is-record.js";
import { storedName } from "./name-key.js";
import type { ChangeDiff, PlanEntityId, WorkspaceChange } from "./plan-diff.js";
import { canonical } from "./plan-digest.js";
import { soleAssignee } from "./task-assignee.js";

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
const unechoed: ReadonlySet<string> = new Set(["tasks", "memberships", "estimate", "customFields", "customAttributes", "type"]);

/** The parts of a rate that say which entries it reaches. */
const rateReach: readonly string[] = ["since", "includeApproved"];

/**
 * What a read cannot confirm of the values that were sent. Clockify shows a rate without its reach
 * (live-rates-on-entries.json row 58, live-approval-details.json row 8).
 */
export function unshown(desired: Json, created: boolean): string[] {
    return Object.entries(desired).flatMap(([key, value]) => {
        if (created && unechoed.has(key) && value !== undefined) return [key];
        return isRecord(value) ? rateReach.filter((part) => value[part] != null).map((part) => key + "." + part) : [];
    });
}

const second = (value: unknown) => {
    const ms = instant(value);
    return ms === undefined ? value : Math.floor(ms / 1000);
};
/** The value that a record shows for a field of a create or an update. */
function held(record: Json, key: string): unknown {
    switch (key) {
        case "start":
        case "end": return isRecord(record.timeInterval) ? record.timeInterval[key] : record[key];
        case "isPublic": return record.public;
        case "assigneeId": return soleAssignee(record);
        default: return record[key];
    }
}
const blank = (value: unknown) => value === undefined || value === "" ? null : value;
// White space, control characters and half surrogate pairs that no name in the recordings of storedName has.
const unrecorded = /(?![ \t\r\n\u00a0\u2003\u202f\u3000])[\s\p{Cc}\p{Cs}]/u;
const words = (value: unknown) => blank(typeof value === "string" ? value.trim().replace(/\s+/gu, " ") : value);

/**
 * How to compare a value that a create sent with the one that Clockify stored, where the two can differ. A search that misses the
 * record of a lost create sends the create again, so each rule rather finds too much:
 * - a new entry keeps no part of a second (live-time-forms.json rows 15 to 26, live-same-second.json rows 31 to 63),
 * - white space in a name changes (storedName). A description is stored as it was sent (live-tag-spaces-at-the-end.json row 38), and
 *   its white space does not count either.
 */
const stored = new Map<string, (value: unknown) => unknown>([
    ["start", second], ["end", second], ["name", words], ["description", words],
    ["projectId", blank], ["taskId", blank], ["clientId", blank],
]);

/**
 * The values of a create that the observed record does not show, compared as Clockify stores them. Primitive arrays compare as
 * sets, explicit instants compare as instants, and a null desired value matches a missing field.
 */
export function differences(desired: Json, observed: Json, prefix = ""): string[] {
    const out: string[] = [];
    for (const [key, want] of Object.entries(desired)) {
        if (want === undefined || rateReach.includes(key) || (prefix === "" && unechoed.has(key))) continue;
        const have = prefix === "" ? held(observed, key) : observed[key];
        const form = prefix === "" ? stored.get(key) : undefined;
        if (form ? form(want) !== form(have) : !same(want, have)) {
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

type SentUpdate = Pick<ReadBackItem, "change" | "request" | "before" | "changed">;

function untouched({ change, before, changed }: SentUpdate, observed: Json): boolean {
    const { update } = records[resourceOf(change)];
    return before !== null && canonical(update.previous(observed, changed)) === canonical(update.previous(before, changed));
}

/**
 * The fields of a patch that the record does not show, once the update was sent. What Clockify stores in another form:
 * - an instant with an offset in UTC (live-time-forms.json rows 28 to 31), a name trimmed (input-limits-more.json row 4), and tag
 *   IDs in their order (developer-walk-001-20261221210901542.json row 1389),
 * - a rate without its `since` and `includeApproved` (unshown),
 * - `end` without the part of a second, and `start` too when the `end` that was sent has one above zero (live-same-second.json
 *   rows 66 to 110). `start` keeps it beside no `end` and beside one with .000 (live-update-part-of-a-second.json rows 12 to 26).
 *
 * An old value can look like such a form, so the form counts only in a record that is no longer the old one, or when Clockify
 * `answered` the update. The diff that decides whether to send stays exact: a patch can correct 09:00:00.750 to 09:00:00.
 */
export function notShown(item: SentUpdate, observed: Json, answered: boolean): string[] {
    const { change, request } = item;
    const patch: Json = change.patch ?? {};
    const differing = records[resourceOf(change)].update.changed(observed, patch);
    if (!answered && untouched(item, observed)) return differing;
    const { end } = request.body ?? {};
    const cutsStart = typeof end === "string" && /\.\d*[1-9]/u.test(end);
    return differing.filter((key) => {
        const want = patch[key];
        const have = held(observed, key);
        switch (key) {
            case "name": return storedName(want) !== have;
            case "tagIds":
            case "hourlyRate":
            case "costRate": return !same(want, have);
            case "start":
            case "end": return !same(want, have)
                && !((key === "end" || cutsStart) && second(want) === (instant(have) ?? Number.NaN) / 1000);
            default: return true;
        }
    });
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

/** Gives the ID of the user whose time entries a search lists. */
export type EntryOwner = () => Promise<string | undefined>;

/**
 * A create makes the entry for the owner of the credential. Without a bound user the ID is read from
 * Clockify at the first search, once. Undefined when that read fails.
 */
export function entryOwner(client: ClockifyApiClient, boundUserId: string | undefined): EntryOwner {
    let read: Promise<string | undefined> | undefined;
    return () => read ??= boundUserId === undefined
        ? client.users.getCurrentUser().then(({ id }) => id, () => undefined)
        : Promise.resolve(boundUserId);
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
    client: ClockifyApiClient, workspaceId: string, entryOwnerId: EntryOwner, change: WorkspaceChange,
): Promise<Search> {
    const body: Json = isRecord(change.body) ? change.body : {};
    // The search counts the space around a name (directory-clients.json row 43), and no stored name has any.
    const name = storedName(body.name);
    const resource = resourceOf(change);
    let rows: Json[];
    try {
        if (resource === "timeEntries") {
            const userId = await entryOwnerId();
            if (!userId) {
                return { status: "unreadable", reason: "The search for a time entry could not read the user's ID. Bind it with withContext({ userId }).", error: undefined };
            }
            rows = await listAll(client, "timeEntries.listForUser", workspaceId, { userId },
                entryListBounds({ start: String(body.start), end: String(body.end) }));
        } else {
            // At the start of a name only the space is recorded, and at the end also the tab and the no-break space. If another one stays as
            // a space, only a search for a part finds the name.
            const strict = resource === "clients" || /^[^\S ]|[^\S ]$/u.test(String(body.name)) ? {} : { "strict-name-search": true };
            const where = resource === "tasks" ? { projectId: (change.path as { projectId?: string } | undefined)?.projectId } : {};
            rows = await listAll(client, `${resource}.list` as OperationName, workspaceId, where, { name, ...strict });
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
 * never takes one of these as the create's result. Undefined when the search cannot run (the user
 * of a time entry is not known); a failed search throws, because the create could not be attributed later.
 */
export async function existingMatches(
    client: ClockifyApiClient, workspaceId: string, entryOwnerId: EntryOwner, change: WorkspaceChange,
): Promise<string[] | undefined> {
    const found = await searchMatching(client, workspaceId, entryOwnerId, change);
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
    client: ClockifyApiClient, workspaceId: string, entryOwnerId: EntryOwner, change: WorkspaceChange,
    excluded: ReadonlySet<string> | undefined,
): Promise<ReadbackOutcome<Json>> {
    const found = await searchMatching(client, workspaceId, entryOwnerId, change);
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

const UNRECORDED_REASON = "The search found nothing, but it is not known how Clockify stores a character of this name or description. " +
    "Look for the record in Clockify and resolve the item.";

const CANDIDATE_REASON = "One new record matches this create, but nothing shows this create made it. " +
    "Check the candidate and resolve the item.";

/**
 * Why the old record decides nothing: Clockify stores each changed value as the old one, or does not show the part that is new.
 * Undefined when the record would show another change of the patch, since one request carries them all.
 */
function undecidable(item: ReadBackItem, observed: Json): string | undefined {
    if (notShown(item, observed, true).length > 0) return undefined;
    const hidden = unshown(item.change.patch ?? {}, false);
    const fields = item.changed.flatMap((key) => {
        const parts = hidden.filter((part) => part.startsWith(key + "."));
        return parts.length > 0 ? parts : [key];
    });
    return `A read cannot show whether Clockify applied this update (${fields.join(", ")}): the record looks the same with and without it. ` +
        "Check its effect in Clockify, for a rate on the time entries that it reaches. Then settle the item with resolveMutation: " +
        "applied, or not-applied so that the next apply sends it again.";
}

/**
 * Decide from Clockify alone whether a possibly committed mutation landed. Waits follow the behaviour
 * model's lag policy. A create is called not applied only after a settled, complete search finds no
 * new record; a create is never called applied, because one new match may be another client's
 * identical record: it is returned as a candidate. An update is called not applied only when the old record lacks a change that a
 * read would show. `claimed` holds entity IDs other items of the same plan already own.
 */
export async function readBackChange(
    client: ClockifyApiClient, workspaceId: string, entryOwnerId: EntryOwner, item: ReadBackItem, lag: ClockifyLag,
    claimed: ReadonlySet<string> = new Set(),
): Promise<ReadBackResult> {
    const { change } = item;
    const resource = resourceOf(change);
    if (item.kind === "create") {
        const excluded = item.existing && new Set([...item.existing, ...claimed]);
        const found = await resolveUncertainWrite(() => searchCreated(client, workspaceId, entryOwnerId, change, excluded), { lag });
        const { name, description }: Json = isRecord(change.body) ? change.body : {};
        if (found.status === "absent" && [name, description].some((text) => typeof text === "string" && unrecorded.test(text))) {
            return { outcome: "unknown", reason: UNRECORDED_REASON };
        }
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
        // An entry names its owner. Without one, the caller's list could call the entry of another person absent.
        const find = () => locate(client, workspaceId, undefined, resource, path, item.before);
        const result = await lag.readAgainUnless(await find(), (r) => r.status !== "found", find);
        if (result.status === "absent") return { outcome: "applied" };
        return result.status === "found" ? { outcome: "not-applied" } : { outcome: "unknown", reason: result.reason };
    }
    const landed = (r: ReadbackOutcome<Json>) => r.status === "found" && notShown(item, r.value, false).length === 0;
    const result = await lag.readAgainUnless(await read(), landed, read);
    if (result.status !== "found") {
        return { outcome: "unknown", reason: result.status === "absent" ? "The record no longer exists." : result.reason };
    }
    if (landed(result)) return { outcome: "applied" };
    if (!untouched(item, result.value)) return { outcome: "unknown", reason: "Someone else changed the record." };
    const reason = undecidable(item, result.value);
    return reason === undefined ? { outcome: "not-applied" } : { outcome: "unknown", reason };
}
