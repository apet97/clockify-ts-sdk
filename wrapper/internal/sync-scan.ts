import { isClockifyApiError } from "../errors.js";
import { paging } from "../generated/behavior-policy.js";
import { iterAll, type PaginatedRequest } from "../iter.js";
import { looksLikeClockifyId } from "../resolve.js";
import type { Workspace } from "../scoped-client.js";
import { HttpResponsePromise } from "../src/core/fetcher/HttpResponsePromise.js";
import type { RawResponse } from "../src/core/fetcher/RawResponse.js";
import type { SyncKey, SyncKind, SyncOptions, SyncRecord } from "../sync.js";
import type { WebhookDelivery } from "../webhooks.js";

import { isRecord } from "./is-record.js";
import { canonical } from "./plan-digest.js";
import { pageMetadata } from "./response-page.js";
import { recordKey } from "./sync-storage.js";

export interface RefreshScope {
    readonly kind: "tags" | "clients" | "projects" | "users" | "tasks" | "timeEntries";
    /** Without a parent the read is broad. */
    parent?: string;
    /** The records that the deliveries name. */
    readonly ids: Set<string>;
}

/** The tasks are read by project and the time entries by user, so the broad reads of the two kinds are the same. */
const broadRead = ({ kind }: RefreshScope): string => kind === "tasks" ? "projects" : kind === "timeEntries" ? "users" : kind;

/**
 * Makes the deliveries that wait share a read: those for the same list always, and all that need the same broad read once one
 * of them starts it. A delivery that comes after the start needs a new read. `answer` runs outside the queue, once for a read.
 */
export function shareReads<Result, Answer>(
    enqueue: <T>(run: () => T | Promise<T>) => Promise<T>,
    read: (scope: RefreshScope, onBroadRead: () => void) => Promise<Result>,
    answer: (result: Result) => Answer | Promise<Answer>,
): (scope: RefreshScope) => Promise<Answer> {
    interface Job { scope: RefreshScope; done?: Promise<Answer>; sharedWith?: Job }
    const waiting = new Map<string, Job>();
    return (scope) => {
        const key = scope.kind + "/" + (scope.parent ?? "");
        const pending = waiting.get(key);
        if (pending?.done) {
            for (const id of scope.ids) pending.scope.ids.add(id);
            return pending.done;
        }
        const job: Job = { scope };
        waiting.set(key, job);
        const result = enqueue(async () => {
            if (job.sharedWith) return undefined;
            waiting.delete(key);
            return { value: await read(scope, () => {
                // When another process commits first, the read is repeated. It must stay broad for the jobs that share it.
                delete scope.parent;
                for (const [other, waits] of waiting) {
                    if (broadRead(waits.scope) !== broadRead(scope)) continue;
                    waits.sharedWith = job;
                    waiting.delete(other);
                }
            }) };
        });
        return job.done = result.then((own) => own ? answer(own.value) : job.sharedWith!.done!);
    };
}

const groups = new Map<string, RefreshScope["kind"]>();
for (const [kind, events] of [
    ["timeEntries", ["NEW_TIMER_STARTED", "TIMER_STOPPED", "NEW_TIME_ENTRY", "TIME_ENTRY_UPDATED",
        "TIME_ENTRY_DELETED", "TIME_ENTRY_RESTORED", "TIME_ENTRY_SPLIT"]],
    ["projects", ["NEW_PROJECT", "PROJECT_UPDATED", "PROJECT_DELETED"]],
    ["tasks", ["NEW_TASK", "TASK_UPDATED", "TASK_DELETED"]],
    ["clients", ["NEW_CLIENT", "CLIENT_UPDATED", "CLIENT_DELETED"]],
    ["tags", ["NEW_TAG", "TAG_UPDATED", "TAG_DELETED"]],
    ["users", ["USER_JOINED_WORKSPACE", "USER_DELETED_FROM_WORKSPACE", "USER_DEACTIVATED_ON_WORKSPACE",
        "USER_ACTIVATED_ON_WORKSPACE", "USER_EMAIL_CHANGED", "USER_UPDATED", "USERS_INVITED_TO_WORKSPACE",
        "LIMITED_USERS_ADDED_TO_WORKSPACE"]],
] as const) {
    for (const event of events) groups.set(event, kind);
}

export function scopeForDelivery(workspaceId: string, { event, payload }: WebhookDelivery): RefreshScope | undefined {
    const kind = event && groups.get(event);
    if (!kind) return undefined;
    if (!isRecord(payload) || (payload.workspaceId !== undefined && payload.workspaceId !== workspaceId)) {
        throw new TypeError("Invalid sync delivery or workspace.");
    }
    const parent = kind === "timeEntries" ? payload.userId : kind === "tasks" ? payload.projectId : undefined;
    return { kind, ...(typeof parent === "string" && { parent }), ids: new Set(typeof payload.id === "string" ? [payload.id] : []) };
}

/** How often a list is read when its rows move from page to page during the walk. */
const MAX_WALKS = 3;

type List = (request: PaginatedRequest) => HttpResponsePromise<readonly unknown[]>;

function checkComplete(kind: SyncKind, response: RawResponse) {
    const { partial, lastPageHeader } = pageMetadata(response);
    if (partial || ((kind === "workspace" || kind === "customFields") && lastPageHeader === false)) {
        throw new RangeError("Incomplete " + kind + " response.");
    }
    return lastPageHeader;
}

function checkedListPage(kind: SyncKind, list: List, page: PaginatedRequest) {
    return HttpResponsePromise.fromPromise(list(page).withRawResponse().then((response) => {
        const { data, rawResponse } = response;
        const last = checkComplete(kind, rawResponse);
        if (!Array.isArray(data)) throw new TypeError("Invalid " + kind + " list.");
        const size = page["page-size"];
        if ((last === false && (data.length === 0 || (size !== undefined && data.length < size))) ||
            (size !== undefined && data.length > size)) {
            throw new RangeError(`Incomplete ${kind} scan at page ${page.page ?? 1}.`);
        }
        return response;
    }));
}

function isTextList(value: unknown): value is string[] {
    return Array.isArray(value) && value.every((item: unknown) => typeof item === "string");
}

function ordered(values: readonly unknown[]): unknown[] {
    return values.map((value) => ({ value, key: canonical(value) }))
        .sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0)
        .map(({ value }) => value);
}

function roleAssignments(roles: readonly unknown[]): unknown[] {
    return ordered(roles.map((role) => {
        if (!isRecord(role)) return role;
        return Object.fromEntries(Object.entries(role).map(([key, value]) =>
            [key, Array.isArray(value) ? ordered(value) : value]));
    }));
}

function rowFor(workspaceId: string, kind: SyncKind, item: unknown, parent?: string): SyncRecord {
    if (!isRecord(item) || typeof item.id !== "string" || !looksLikeClockifyId(item.id) || item.id.trim() !== item.id ||
        (kind === "workspace" && item.id !== workspaceId) || (item.workspaceId !== undefined && item.workspaceId !== workspaceId) ||
        (kind === "tasks" && item.projectId !== parent) || (kind === "timeEntries" && item.userId !== parent)) {
        throw new TypeError("Unexpected " + kind + " record or parent outside the sync scope.");
    }
    const data = { ...item };
    if (kind === "users") {
        delete data.defaultWorkspace;
        delete data.activeWorkspace;
        if (Array.isArray(data.roles)) data.roles = roleAssignments(data.roles);
    }
    if (kind === "workspace") {
        if (isTextList(data.features)) data.features = [...data.features].sort();
        if (isRecord(data.workspaceSettings)) {
            const settings = { ...data.workspaceSettings };
            for (const [key, value] of Object.entries(settings)) {
                if ((key === "adminOnlyPages" || key === "workingDays") && isTextList(value)) {
                    settings[key] = [...value].sort();
                } else if (isRecord(value) && isTextList(value.approvalRoles)) {
                    settings[key] = { ...value, approvalRoles: [...value.approvalRoles].sort() };
                }
            }
            data.workspaceSettings = settings;
        }
    }
    return { kind, id: item.id, data };
}

/** The project of a task or the user of a time entry. */
function parentOf({ kind, data }: SyncRecord): unknown {
    return kind === "tasks" ? data.projectId : kind === "timeEntries" ? data.userId : undefined;
}

export function diff(next: Map<string, SyncRecord>, previous: readonly SyncRecord[]): {
    created: SyncKey[];
    updated: SyncKey[];
    removed: SyncKey[];
    upserts: SyncRecord[];
} {
    const created: SyncKey[] = [];
    const updated: SyncKey[] = [];
    const removed: SyncKey[] = [];
    const upserts: SyncRecord[] = [];
    const old = new Map(previous.map((row) => [recordKey(row), row]));
    for (const [key, row] of next) {
        const before = old.get(key);
        old.delete(key);
        if (before === row || (before && canonical(before.data) === canonical(row.data))) continue;
        (before ? updated : created).push({ kind: row.kind, id: row.id });
        upserts.push(row);
    }
    for (const { kind, id } of old.values()) removed.push({ kind, id });
    return { created, updated, removed, upserts };
}

export function scanLimits(options: SyncOptions): SyncOptions {
    const { pageSize = paging.sync, maxPages } = options;
    if (!Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > paging.sync ||
        (maxPages !== undefined && (!Number.isSafeInteger(maxPages) || maxPages < 1))) {
        throw new RangeError(`Expected pageSize 1–${paging.sync} and an optional positive maxPages.`);
    }
    return { pageSize, ...(maxPages !== undefined && { maxPages }) };
}

export async function refreshScope(
    ws: Workspace, previous: readonly SyncRecord[], scope: RefreshScope | undefined, options: SyncOptions,
    signal?: AbortSignal, onBroadRead?: () => void,
): Promise<Map<string, SyncRecord>> {
    signal?.throwIfAborted();
    const requestOptions = signal && { abortSignal: signal };
    const next = new Map(previous.map((record) => [recordKey(record), record]));
    const full = !scope;
    const clear = (kind: SyncKind) => {
        for (const [key, row] of next) if (row.kind === kind) next.delete(key);
    };
    /** One walk through a list. A new record moves a row that was read already to the next page, so the list is read again. */
    async function walk(kind: SyncKind, list: List, parent?: string, attempt = 1): Promise<{ rows: Map<string, SyncRecord>; pages: number }> {
        const rows = new Map<string, SyncRecord>();
        let pages = 0;
        const iterator = iterAll<PaginatedRequest, unknown>((page) => {
            signal?.throwIfAborted();
            pages++;
            return checkedListPage(kind, list, page);
        }, {}, {
            ...options, onTruncated() { throw new RangeError("Incomplete " + kind + " scan at maxPages."); },
        });
        for await (const item of iterator) {
            const row = rowFor(ws.workspaceId, kind, item, parent);
            const key = recordKey(row);
            if (rows.has(key)) {
                if (pages > 1 && attempt < MAX_WALKS) return walk(kind, list, parent, attempt + 1);
                throw new Error("Inconsistent " + kind + " result across pages.");
            }
            rows.set(key, row);
        }
        return { rows, pages };
    }
    async function collect(kind: SyncKind, list: List, parent?: string, into = next) {
        const { rows, pages } = await walk(kind, list, parent);
        if (pages > 1 && into === next) {
            // A record that is deleted during the walk moves each later row up by one, so a row can slip to a page that was
            // read already. A known row counts as gone only when a second walk does not find it either.
            const known = previous.filter((row) => row.kind === kind && (!parent || parentOf(row) === parent)).map(recordKey);
            for (let missing = known.filter((key) => !rows.has(key)); missing.length > 0;) {
                for (const [key, row] of (await walk(kind, list, parent)).rows) rows.set(key, row);
                const still = missing.filter((key) => !rows.has(key));
                if (still.length === missing.length) break;
                missing = still;
            }
        }
        for (const [key, row] of rows) {
            if (into.has(key)) throw new Error("Inconsistent " + kind + " result: one record has two parents.");
            into.set(key, row);
        }
    }
    // Without a filter a list has the archived records and the done tasks too (directory-clients.json row 7, directory-tags.json
    // row 9, live-project-amounts.json row 32, live-project-writes.json row 228). With one read for each state, a record that
    // changes its state between the two reads would be in none of them, or in both.
    async function tasks(projectId: string, into = next) {
        await collect("tasks", (page) => ws.tasks.list({ ...page, projectId }, requestOptions), projectId, into);
    }
    async function entries(userId: string, into = next) {
        await collect("timeEntries", (page) => ws.timeEntries.listForUser({ ...page, userId }, requestOptions), userId, into);
    }
    if (scope && (scope.kind === "timeEntries" || scope.kind === "tasks")) {
        const task = scope.kind === "tasks";
        const parents = task ? "projects" : "users";
        const parent = scope.parent && next.get(parents + "/" + scope.parent);
        const keys = [...scope.ids].map((id) => recordKey({ kind: scope.kind, id }));
        const moved = keys.some((key) => next.has(key) && parentOf(next.get(key)!) !== scope.parent);
        if (parent && !moved) {
            const fresh = new Map<string, SyncRecord>();
            // The tasks of a deleted project answer 400 or 404 (live-absent-projects.json rows 2 to 28), and its deletion sends
            // TASK_DELETED for each of them. The broad read then finds out that the project is gone.
            const found = await (task ? tasks(parent.id, fresh) : entries(parent.id, fresh)).then(() => true, (error: unknown) => {
                if (isClockifyApiError(error) && (error.statusCode === 400 || error.statusCode === 404)) return false;
                throw error;
            });
            const changedParent = !found || previous.some((row) => row.kind === scope.kind &&
                (parentOf(row) === parent.id) !== fresh.has(recordKey(row)));
            if (!changedParent && keys.every((key) => fresh.has(key))) {
                for (const [key, row] of fresh) next.set(key, row);
                return next;
            }
        }
    }
    onBroadRead?.();
    if (full) {
        const { data, rawResponse } = await ws.workspaces.get({}, requestOptions).withRawResponse();
        checkComplete("workspace", rawResponse);
        const workspace = rowFor(ws.workspaceId, "workspace", data);
        next.set(recordKey(workspace), workspace);
        clear("customFields");
        // Clockify gives this list whole and ignores page and page-size (directory-custom-fields.json rows 43 to 47).
        const fields = await ws.customFields.listForWorkspace({ page: 1, "page-size": options.pageSize ?? paging.sync }, requestOptions).withRawResponse();
        checkComplete("customFields", fields.rawResponse);
        if (!Array.isArray(fields.data)) throw new TypeError("Invalid customFields list.");
        for (const item of fields.data) {
            const row = rowFor(ws.workspaceId, "customFields", item);
            if (next.has(recordKey(row))) throw new Error("Inconsistent customFields result.");
            next.set(recordKey(row), row);
        }
    }
    for (const kind of ["clients", "tags", "projects"] as const) {
        if (!full && scope.kind !== kind && !(kind === "projects" && scope.kind === "tasks")) continue;
        clear(kind);
        await collect(kind, (page) => ws[kind].list(page, requestOptions));
    }
    if (full || scope.kind === "projects" || scope.kind === "tasks") {
        clear("tasks");
        for (const row of [...next.values()]) if (row.kind === "projects") await tasks(row.id);
    }
    if (full || scope.kind === "users" || scope.kind === "timeEntries") {
        clear("users");
        clear("timeEntries");
        await collect("users", (page) => ws.users.list({ ...page, "include-roles": true, status: "ALL" }, requestOptions));
        for (const row of [...next.values()]) if (row.kind === "users") await entries(row.id);
    }
    return next;
}
