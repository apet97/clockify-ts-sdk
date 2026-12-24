import type { Identifier, UnbrandedNumber } from "./internal/domain-brand.js";
import type { IdInput } from "./internal/domain-ids.js";
import type { ClockifyApi } from "./src/index.js";
import type { SyncKey, SyncKind, SyncOptions, SyncReceiver, SyncSnapshot } from "./sync.js";
import type { WebhookReceiverOptions } from "./webhooks.js";

export { createSQLiteChangeStore } from "./internal/change-sqlite.js";
export { ChangeCursorError } from "./internal/change-storage.js";

/** Persist this pair together after applying a change. A stream belongs to one workspace and visibility scope. */
export interface ChangeCursor {
    readonly stream: string;
    readonly sequence: UnbrandedNumber;
}

type Projected<T, K extends keyof T> = Omit<T, K> & Partial<Pick<T, K>>;
type NullableFields<T, K extends keyof T> = { [P in keyof T]: P extends K ? T[P] | null : T[P] };
type ReplaceFields<T, Fields> = { [P in keyof T]: P extends keyof Fields ? Fields[P] : T[P] };
type RateFields = "costRate" | "hourlyRate";
type CreationName = "ADMINS" | "ADMINS_AND_PROJECT_MANAGERS" | "EVERYONE";
// Listed replies carry the rule name (the published type, a string) or the detailed form with its creators.
type CreationRule = CreationName | { value?: CreationName; creators?: string[]; [key: string]: unknown };
type ListedSettings = ReplaceFields<
    NullableFields<ClockifyApi.WorkspaceSettingsDtoV1, "automaticLock" | "lockTimeEntries" | "lockTimeZone">,
    { entityCreationPermissions: ReplaceFields<ClockifyApi.EntityCreationPermissionsDtoV1,
        Record<"whoCanCreateProjectsAndClients" | "whoCanCreateTasks" | "whoCanCreateTags", CreationRule>> }
>;
type ListedWorkspace = ReplaceFields<NullableFields<ClockifyApi.Workspace, "costRate" | "cakeOrganizationId">, {
    memberships: NullableFields<ClockifyApi.WorkspacesMembershipDtoV1, RateFields>[];
    subdomain: NullableFields<ClockifyApi.WorkspaceSubdomainDtoV1, "name">;
    workspaceSettings: ListedSettings;
}>;
type ListedProject = ReplaceFields<ClockifyApi.Project, {
    memberships: NullableFields<ClockifyApi.MembershipDtoV1, RateFields>[];
}>;

interface Collections {
    workspace: ListedWorkspace;
    users: Projected<Omit<ClockifyApi.UserDtoV1, "activeWorkspace" | "defaultWorkspace">, "email">;
    projects: NullableFields<Projected<ListedProject, "color" | "template">, "duration" | RateFields>;
    clients: ClockifyApi.Client;
    tags: ClockifyApi.Tag;
    tasks: NullableFields<ClockifyApi.Task, "duration" | RateFields>;
    timeEntries: NullableFields<ClockifyApi.TimeEntry, "description">;
    customFields: NullableFields<ClockifyApi.CustomField, "description">;
}

/** Known names stay in autocomplete. Clockify adds names, so a branch for the other ones is needed. IDs and free text stay as they are. */
type Open<T> = T extends string ? (T extends Identifier<string> ? T : string extends T ? T : T | (string & Record<never, never>)) : T;
type Immutable<T> = T extends object ? { readonly [P in keyof T]: Immutable<T[P]> } : Open<T>;
type Value<K extends SyncKind> = Immutable<Collections[K]> & { readonly id: SyncKey<K>["id"] };

/**
 * One observed transition. Narrow by kind for the Clockify list projection, then by type for the available values.
 * A removal only establishes that a record left the visible scope of a complete scan.
 */
export type RecordChange<K extends SyncKind = SyncKind> = {
    [C in K]: SyncKey<C> & {
        readonly workspaceId: IdInput<"workspace">;
        readonly cursor: ChangeCursor;
        /** One successful refresh can commit many consecutive changes at the same revision. */
        readonly revision: number;
        readonly source: "initial" | "webhook" | "reconcile";
        /** Local observation time in UTC. Use the cursor, never this timestamp, for ordering. */
        readonly observedAt: string;
    } & (
        | { readonly type: "created"; readonly before: null; readonly after: Value<C> }
        | { readonly type: "updated"; readonly before: Value<C>; readonly after: Value<C> }
        | { readonly type: "removed"; readonly before: Value<C>; readonly after: null }
    )
}[K];

/** A mirror and its exact position in the log. Null denotes an uninitialized workspace. */
export interface ChangeSnapshot extends SyncSnapshot {
    readonly cursor: ChangeCursor | null;
}

export interface ChangeCheckpoint {
    readonly cursor: ChangeCursor;
    readonly revision: number;
    readonly total: number;
    /** Number of changes published by this scan. Zero leaves the head unchanged. */
    readonly changes: number;
}

/** Consecutive changes and the high-water mark from the same consistent read. */
export interface ChangePage {
    readonly changes: readonly RecordChange[];
    readonly head: ChangeCursor | null;
}

/** Bind each storage instance to one visibility boundary. All operations must be atomic per workspace. */
export interface ChangeStorage {
    /** When given a consumer position, check retention in the same read before returning the mirror. */
    load(workspaceId: IdInput<"workspace">, after?: ChangeCursor): Promise<ChangeSnapshot>;
    /** Fill limit changes strictly after the cursor or stop at the head. Reject gaps, expired or foreign cursors. */
    read(workspaceId: IdInput<"workspace">, after: ChangeCursor | null, limit: number): Promise<ChangePage>;
    /**
     * Atomically publish the log and mirror only if the head still matches. Return false without
     * writes on contention. An empty batch just checks that the head is unchanged.
     */
    commit(workspaceId: IdInput<"workspace">, expected: ChangeCursor | null, changes: readonly RecordChange[]): Promise<boolean>;
}

export interface SQLiteChangeStore extends ChangeStorage {
    /** Discard history through a cursor acknowledged by all consumers. Keeps the current mirror intact. */
    pruneThrough(workspaceId: IdInput<"workspace">, cursor: ChangeCursor): Promise<void>;
}

export interface ChangeFeedOptions extends SyncOptions {
    /** Omit for a private, in-memory feed with no restart recovery. */
    readonly storage?: ChangeStorage;
    /** Exclusive consumer checkpoint. Requires the original storage and visibility scope. */
    readonly after?: ChangeCursor | null;
    /** Follow continuously (default), scan once then finish, or replay only the existing local log. */
    readonly mode?: "follow" | "once" | "replay";
    /** Reconciliation interval for a following reader. Defaults to 15 minutes. False disables the timer. */
    readonly intervalMs?: UnbrandedNumber | false;
    readonly signal?: AbortSignal;
}

export interface ChangeWebhookOptions extends Pick<WebhookReceiverOptions, "expectedToken" | "maxBodyBytes"> {
    /** The receiver does not forward delivery headers or the webhook token to this callback. */
    readonly onError?: (error: unknown) => void | Promise<void>;
}

/** A single reader. Breaking out of a for-await loop closes it. Each independent consumer needs its own feed. */
export interface ChangeFeed extends AsyncIterator<RecordChange, void, void> {
    // Not AsyncIterableIterator<RecordChange, void, void>: it has one type argument before TypeScript 5.6, and a loop over the feed then does not compile.
    [Symbol.asyncIterator](): ChangeFeed;
    /** Refresh all eight collections. A failed scan publishes nothing. */
    reconcile(): Promise<ChangeCheckpoint>;
    /** Read the current local mirror and its matching cursor without contacting Clockify. */
    snapshot(): Promise<ChangeSnapshot>;
    /** Refresh a verified scope from the API. No payload fields are copied into the mirror. */
    webhooks(options: ChangeWebhookOptions): SyncReceiver;
    /** Abort scans, wake an idle iterator and wait for outstanding work. The caller owns the storage. */
    close(): Promise<void>;
    return(): Promise<IteratorResult<RecordChange, void>>;
}
