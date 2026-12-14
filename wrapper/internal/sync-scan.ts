import { iterAll, type PaginatedRequest } from "../iter.js";
import { looksLikeClockifyId } from "../resolve.js";
import type { Workspace } from "../scoped-client.js";
import { HttpResponsePromise } from "../src/core/fetcher/HttpResponsePromise.js";
import type { RawResponse } from "../src/core/fetcher/RawResponse.js";
import type { SyncKey, SyncKind, SyncOptions, SyncRecord } from "../sync.js";
import type { WebhookDelivery } from "../webhooks.js";

import { isRecord } from "./is-record.js";
import { canonical } from "./plan-digest.js";
import { recordKey } from "./sync-storage.js";

export interface RefreshScope {
    readonly kind: "tags" | "clients" | "projects" | "users" | "tasks" | "timeEntries";
    readonly parent?: string;
    readonly id?: string;
}

// Whitelist the event names from webhook-events.ts. A notification is only an invalidation.
// Never pass an ID from a webhook into a URL or apply fields from a possibly stale payload.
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
    return { kind, ...(typeof parent === "string" && { parent }), ...(typeof payload.id === "string" && { id: payload.id }) };
}

type List = (request: PaginatedRequest) => HttpResponsePromise<readonly unknown[]>;

// A partial response may contain well-formed JSON or even a complete
// record. Treat absence as removal only after a full representation.
function checkComplete(kind: SyncKind, response: RawResponse) {
    const last = response.headers.get("Last-Page")?.trim().toLowerCase();
    if (response.status !== 200 || response.headers.has("Content-Range") ||
        (last !== undefined && last !== "true" && (kind === "workspace" || last !== "false"))) {
        throw new RangeError("Incomplete " + kind + " response.");
    }
    return last;
}

// An ordinary iterator may stop at an empty page. A mirror would treat every
// unseen row as removed, so do not publish when the server indicates more data.
function checkedListPage(kind: SyncKind, list: List, page: PaginatedRequest) {
    return HttpResponsePromise.fromPromise(list(page).withRawResponse().then((response) => {
        const { data, rawResponse } = response;
        const last = checkComplete(kind, rawResponse);
        if (!Array.isArray(data)) throw new TypeError("Invalid " + kind + " list.");
        if ((last === "false" && data.length === 0) ||
            (page["page-size"] !== undefined && data.length > page["page-size"])) {
            throw new RangeError(`Incomplete ${kind} scan at page ${page.page ?? 1}.`);
        }
        return response;
    }));
}

function isTextList(value: unknown): value is string[] {
    return Array.isArray(value) && value.every((item: unknown) => typeof item === "string");
}

// Preserve multiplicity. Canonical ordering makes changes to the values visible even when
// Clockify shuffles the rows of a role assignment list between two reads.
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
        // Account preferences can refer to unrelated workspaces.
        delete data.defaultWorkspace;
        delete data.activeWorkspace;
        if (Array.isArray(data.roles)) data.roles = roleAssignments(data.roles);
    }
    if (kind === "workspace") {
        // See the sync-metadata captures for the unordered arrays in these settings.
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
    const { pageSize = 200, maxPages } = options;
    if (!Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 200 ||
        (maxPages !== undefined && (!Number.isSafeInteger(maxPages) || maxPages < 1))) {
        throw new RangeError("Expected pageSize 1–200 and an optional positive maxPages.");
    }
    return { pageSize, ...(maxPages !== undefined && { maxPages }) };
}

export async function refreshScope(
    ws: Workspace, previous: readonly SyncRecord[], scope: RefreshScope | undefined, options: SyncOptions,
    signal?: AbortSignal,
): Promise<Map<string, SyncRecord>> {
    signal?.throwIfAborted();
    const requestOptions = signal && { abortSignal: signal };
    const next = new Map(previous.map((record) => [recordKey(record), record]));
    const full = !scope;
    const clear = (kind: SyncKind) => {
        for (const [key, row] of next) if (row.kind === kind) next.delete(key);
    };
    async function collect(
        kind: SyncKind, list: List, parent?: string, into = next,
        filter?: readonly ["archived", boolean] | readonly ["status", "ACTIVE" | "DONE"],
    ) {
        const iterator = iterAll<PaginatedRequest, unknown>((page) => {
            signal?.throwIfAborted();
            return checkedListPage(kind, list, page);
        }, {}, {
            ...options, onTruncated() { throw new RangeError("Incomplete " + kind + " scan at maxPages."); },
        });
        for await (const item of iterator) {
            const row = rowFor(ws.workspaceId, kind, item, parent);
            const key = recordKey(row);
            // An endpoint repeating the active page for the archived filter
            // would make every previously archived record look deleted.
            if (filter && row.data[filter[0]] !== filter[1]) {
                throw new Error("Inconsistent " + kind + " response for the " + filter[0] + " filter.");
            }
            if (into.has(key)) {
                throw new Error("Inconsistent " + kind + " result across pages or filters.");
            }
            into.set(key, row);
        }
    }
    async function tasks(projectId: string, into = next) {
        for (const active of [true, false]) {
            await collect("tasks", (page) => ws.tasks.list({ ...page, projectId, "is-active": active }, requestOptions),
                projectId, into, ["status", active ? "ACTIVE" : "DONE"]);
        }
    }
    async function entries(userId: string, into = next) {
        await collect("timeEntries", (page) => ws.timeEntries.listForUser({ ...page, userId }, requestOptions), userId, into);
    }
    if (scope && (scope.kind === "timeEntries" || scope.kind === "tasks")) {
        const task = scope.kind === "tasks";
        const parents = task ? "projects" : "users";
        const parent = scope.parent && next.get(parents + "/" + scope.parent);
        const old = scope.id && next.get(scope.kind + "/" + scope.id);
        const parentKey = task ? "projectId" : "userId";
        if (parent && (!old || old.data[parentKey] === parent.id)) {
            const fresh = new Map<string, SyncRecord>();
            if (task) await tasks(parent.id, fresh);
            else await entries(parent.id, fresh);
            // A missing child may have moved. A child we knew under another parent
            // may still be visible there too. Resolve both against a single broader
            // scan, which rejects conflicting copies before committing anything.
            const changedParent = previous.some((row) => row.kind === scope.kind &&
                (row.data[parentKey] === parent.id) !== fresh.has(recordKey(row)));
            if (!changedParent && (!scope.id || fresh.has(scope.kind + "/" + scope.id))) {
                for (const [key, row] of fresh) next.set(key, row);
                return next;
            }
        }
        // Unknown or changed parents require rediscovery from the workspace.
    }
    if (full) {
        const { data, rawResponse } = await ws.workspaces.get({}, requestOptions).withRawResponse();
        checkComplete("workspace", rawResponse);
        const workspace = rowFor(ws.workspaceId, "workspace", data);
        next.set(recordKey(workspace), workspace);
        clear("customFields");
        await collect("customFields", (page) => ws.customFields.listForWorkspace(page, requestOptions));
    }
    for (const kind of ["clients", "tags", "projects"] as const) {
        if (!full && scope.kind !== kind && !(kind === "projects" && scope.kind === "tasks")) continue;
        clear(kind);
        for (const archived of [false, true]) {
            await collect(kind, (page) => ws[kind].list({ ...page, archived }, requestOptions), undefined, next,
                ["archived", archived]);
        }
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
