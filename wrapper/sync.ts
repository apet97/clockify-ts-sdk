import type { UnbrandedNumber } from "./internal/domain-brand.js";
import type { IdInput } from "./internal/domain-ids.js";
import { canonical } from "./internal/plan-digest.js";
import { refreshScope, type RefreshScope, scopeForDelivery } from "./internal/sync-scan.js";
import { recordKey, validateBatch, validateSnapshot } from "./internal/sync-storage.js";
import type { Workspace } from "./scoped-client.js";
import { createWebhookReceiver, type WebhookReceiver, type WebhookReceiverOptions } from "./webhooks.js";

interface SyncEntities {
    workspace: "workspace";
    users: "user";
    clients: "client";
    projects: "project";
    tags: "tag";
    tasks: "task";
    timeEntries: "timeEntry";
    customFields: "customField";
}

/** The first full scan and reconciliation cover these workspace-scoped collections. */
export type SyncKind = keyof SyncEntities;

/** Plain keys remain extensible. Supply a collection to check the corresponding branded ID. */
export interface SyncKey<K extends SyncKind = SyncKind> {
    readonly kind: K;
    readonly id: SyncKind extends K ? string : IdInput<SyncEntities[K]>;
}

export interface SyncRecord<K extends SyncKind = SyncKind> extends SyncKey<K> {
    readonly data: Readonly<Record<string, unknown>>;
}

// Check the ID against the discriminant in heterogeneous batches and scan results.
type CollectionKey = { [K in SyncKind]: SyncKey<K> }[SyncKind];
type CollectionRecord = { [K in SyncKind]: SyncRecord<K> }[SyncKind];

export interface SyncSnapshot {
    /** Zero denotes an uninitialized workspace. */
    readonly revision: number;
    readonly records: readonly CollectionRecord[];
}

export interface SyncBatch {
    readonly upserts: readonly CollectionRecord[];
    readonly removals: readonly CollectionKey[];
}

/** Reads are consistent snapshots. Publish all changes atomically only if the revision still matches. */
export interface SyncStorage {
    load(workspaceId: IdInput<"workspace">): Promise<SyncSnapshot>;
    /** Increment the revision by one on success. Return false without writes on a revision conflict. */
    commit(workspaceId: IdInput<"workspace">, expectedRevision: UnbrandedNumber, batch: SyncBatch): Promise<boolean>;
}

export interface SyncOptions {
    /** Page size for every list operation. Defaults to 200. */
    readonly pageSize?: UnbrandedNumber;
    /** Optional limit per list call. Truncation aborts the scan before publishing changes. */
    readonly maxPages?: UnbrandedNumber;
}

export interface SyncResult {
    readonly source: "full" | "webhook" | "reconcile";
    readonly revision: number;
    readonly total: number;
    readonly created: readonly CollectionKey[];
    readonly updated: readonly CollectionKey[];
    /** Records no longer returned by a successful scan of the visible scope. */
    readonly removed: readonly CollectionKey[];
}

export interface ReconciliationOptions {
    readonly intervalMs: UnbrandedNumber;
    readonly onResult?: (result: SyncResult) => void | Promise<void>;
    readonly onError: (error: unknown) => void | Promise<void>;
}

export interface ReconciliationSchedule {
    /** Cancel future ticks and wait for any reconciliation and callbacks in flight. Await only outside the callbacks. */
    stop(): Promise<void>;
}

export interface SyncWebhookOptions extends Pick<WebhookReceiverOptions, "expectedToken" | "onError" | "maxBodyBytes"> {
    readonly onResult?: (result: SyncResult) => void | Promise<void>;
}

export type SyncReceiver = Omit<WebhookReceiver, "dispatch">;

export interface WorkspaceSync {
    /** Scan every collection. A failed read leaves the previous snapshot intact. */
    full(): Promise<SyncResult>;
    /** Compare all visible records with local storage and repair drift. */
    reconcile(): Promise<SyncResult>;
    snapshot(): Promise<SyncSnapshot>;
    webhooks(options: SyncWebhookOptions): SyncReceiver;
    schedule(options: ReconciliationOptions): ReconciliationSchedule;
}

function diff(next: Map<string, SyncRecord>, previous: readonly SyncRecord[]) {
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

function schedule(reconcile: WorkspaceSync["reconcile"], options: ReconciliationOptions): ReconciliationSchedule {
    const { intervalMs, onResult, onError } = options;
    if (!Number.isSafeInteger(intervalMs) || intervalMs < 1 || intervalMs > 2_147_483_647 || typeof onError !== "function") {
        throw new RangeError("Specify a positive timer interval in milliseconds and an onError callback.");
    }
    let stopped = false;
    let running = Promise.resolve();
    let timer: ReturnType<typeof setTimeout>;
    const arm = () => {
        timer = setTimeout(() => {
            running = reconcile().then((result) => onResult?.(result)).catch(onError);
            // A failed error handler stops scheduling. stop() will still surface its failure.
            void running.then(() => { if (!stopped) arm(); }, () => { stopped = true; });
        }, intervalMs);
    };
    arm();
    return {
        stop() {
            stopped = true;
            clearTimeout(timer);
            return running;
        },
    };
}

/** Mirror the records visible to one workspace credential. No requests or timers start at construction. */
export function createSync(ws: Workspace, storage: SyncStorage, options: SyncOptions = {}): WorkspaceSync {
    const { workspaceId } = ws;
    const { pageSize = 200, maxPages } = options;
    if (!Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 200 ||
        (maxPages !== undefined && (!Number.isSafeInteger(maxPages) || maxPages < 1))) {
        throw new RangeError("Expected pageSize 1–200 and an optional positive maxPages.");
    }
    const scanOptions = { pageSize, ...(maxPages !== undefined && { maxPages }) };
    const snapshot = async () => validateSnapshot(workspaceId, await storage.load(workspaceId));

    // One queue per engine, with optimistic locking between engines or processes.
    let pending = Promise.resolve();
    async function execute(source: SyncResult["source"], scope?: RefreshScope): Promise<SyncResult> {
        for (let attempt = 0; attempt < 3; attempt++) {
            const before = await snapshot();
            const next = await refreshScope(ws, before.records, before.revision ? scope : undefined, scanOptions);
            const { created, updated, removed, upserts } = diff(next, before.records);
            const changed = upserts.length > 0 || removed.length > 0;
            if (changed) {
                const batch = validateBatch(workspaceId, before.revision, { upserts, removals: removed });
                if (!await storage.commit(workspaceId, before.revision, batch)) continue;
            } else if ((await snapshot()).revision !== before.revision) continue;
            return { source, revision: before.revision + Number(changed), total: next.size, created, updated, removed };
        }
        throw new Error("Concurrent sync repeatedly changed the workspace. Reconcile again.");
    }
    function enqueue(source: SyncResult["source"], scope?: RefreshScope): Promise<SyncResult> {
        const result = pending.then(() => execute(source, scope));
        pending = result.then(() => undefined, () => undefined);
        return result;
    }
    const reconcile = () => enqueue("reconcile");
    return {
        full: () => enqueue("full"),
        reconcile,
        snapshot,
        schedule: (config) => schedule(reconcile, config),
        webhooks({ onResult, ...config }) {
            const { node, receive, fetch } = createWebhookReceiver({
                ...config, handlers: {},
                async onUnhandled(delivery) {
                    const scope = scopeForDelivery(workspaceId, delivery);
                    if (scope) {
                        const result = await enqueue("webhook", scope);
                        await onResult?.(result);
                    }
                },
            });
            return { node, receive, fetch };
        },
    };
}
