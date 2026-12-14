import type {
    ChangeCheckpoint, ChangeCursor, ChangeFeed, ChangeFeedOptions, ChangeSnapshot, RecordChange,
} from "../changes.js";
import type { Workspace } from "../scoped-client.js";
import type { SyncRecord } from "../sync.js";
import { createWebhookReceiver } from "../webhooks.js";

import { type ChangeOrder, checkedPage, checkedSnapshot, checkPosition, cursorOf, volatileStorage } from "./change-storage.js";
import { validateChangeData } from "./change-value.js";
import { parseId } from "./domain-ids.js";
import { snapshotJson } from "./plan-digest.js";
import { diff, refreshScope, type RefreshScope, scanLimits, scopeForDelivery } from "./sync-scan.js";
import { recordKey } from "./sync-storage.js";

const readSize = 100;
const done = { done: true, value: undefined } as const;

function publication(
    workspaceId: string, before: ChangeSnapshot, next: Map<string, SyncRecord>, scope?: RefreshScope,
): readonly RecordChange[] {
    const { upserts, removed } = diff(next, before.records);
    if (!upserts.length && !removed.length) return [];
    // Reject a malformed success before any storage adapter sees the batch.
    for (const { kind, data } of upserts) validateChangeData(kind, data);
    const stream = before.cursor?.stream ?? globalThis.crypto.randomUUID();
    let sequence = before.cursor?.sequence ?? 0;
    const keys = [...upserts, ...removed].map(recordKey).sort();
    if (!Number.isSafeInteger(sequence + keys.length)) throw new RangeError("Change sequence exhausted.");
    const previous = new Map(before.records.map((row) => [recordKey(row), row]));
    const revision = before.revision + 1;
    const source = !before.revision ? "initial" : scope ? "webhook" : "reconcile";
    const observedAt = new Date().toISOString();
    return snapshotJson(keys.map((key) => {
        const old = previous.get(key);
        const current = next.get(key);
        const { kind, id } = (current ?? old)!;
        // The scanner stores normalized JSON from the generated list type for this collection.
        return {
            kind, id, workspaceId, cursor: { stream, sequence: ++sequence }, revision, source, observedAt,
            type: !old ? "created" : current ? "updated" : "removed",
            before: old?.data ?? null, after: current?.data ?? null,
        } as RecordChange;
    }));
}

export function createChangeFeed(ws: Workspace, options: ChangeFeedOptions): ChangeFeed {
    const workspaceId = parseId("workspace", ws.workspaceId);
    const { mode = "follow", intervalMs = 15 * 60_000, signal, storage: supplied } = options;
    if (!["follow", "once", "replay"].includes(mode)) throw new TypeError("Invalid change feed mode.");
    if (intervalMs !== false && (!Number.isSafeInteger(intervalMs) || intervalMs < 1 || intervalMs > 2_147_483_647)) {
        throw new RangeError("Specify a positive timer interval in milliseconds or false.");
    }
    if ((options.after != null || mode === "replay") && !supplied) {
        throw new TypeError("Replaying changes requires the original storage.");
    }
    const limits = scanLimits(options);
    const storage = supplied ?? volatileStorage();
    let position = options.after == null ? null : cursorOf(options.after);
    const load = async (after?: ChangeCursor) => checkedSnapshot(workspaceId, await storage.load(workspaceId, after));
    const controller = new AbortController();
    let reconciled = false;
    let due = Infinity;
    let version = 0;
    let wake: (() => void) | undefined;

    function notify() {
        version++;
        wake?.();
    }
    // Storage adapters can be blocked independently of HTTP cancellation.
    // Release consumers immediately, but let close() drain the real operations.
    const pendingReaders = new Set<(reason: unknown) => void>();
    function stop() {
        if (signal?.aborted) {
            for (const reject of pendingReaders) reject(signal.reason);
            pendingReaders.clear();
        }
        signal?.removeEventListener("abort", stop);
        controller.abort();
        notify();
    }
    if (signal?.aborted) stop();
    else signal?.addEventListener("abort", stop, { once: true });

    async function scan(scope?: RefreshScope): Promise<ChangeCheckpoint> {
        for (let attempt = 0; attempt < 3; attempt++) {
            controller.signal.throwIfAborted();
            const start = position;
            // A retained head can belong to a stream whose earlier changes
            // have been pruned. Check the reader before making API requests.
            // A producer with no after cursor can still publish to that stream.
            const before = await load(start ?? undefined);
            checkPosition(start, before.cursor);
            const target = before.revision ? scope : undefined;
            const next = await refreshScope(ws, before.records, target, limits, controller.signal);
            controller.signal.throwIfAborted();
            const changes = publication(workspaceId, before, next, target);
            // Even a no-op must check the current head. A concurrent writer can invalidate the scan.
            if (!await storage.commit(workspaceId, before.cursor, changes)) continue;
            const result = Object.freeze({
                cursor: changes.at(-1)?.cursor ?? before.cursor!,
                revision: before.revision + Number(changes.length > 0),
                total: next.size,
                changes: changes.length,
            });
            if (!target) {
                reconciled = true;
                if (intervalMs !== false) due = performance.now() + intervalMs;
            }
            notify();
            return result;
        }
        throw new Error("Concurrent writes repeatedly changed the feed. Reconcile again.");
    }

    // Coalesce only work which has not started. An invalidation during a read needs a fresh scan.
    let scans = Promise.resolve();
    const waiting = new Map<string, { scope: RefreshScope | undefined; result: Promise<ChangeCheckpoint> }>();
    function enqueue(scope?: RefreshScope): Promise<ChangeCheckpoint> {
        if (mode === "replay") return Promise.reject(new TypeError("A replay cannot refresh Clockify data."));
        const key = scope?.kind ?? "full";
        const pending = waiting.get(key);
        if (pending) {
            if (scope && (pending.scope?.parent !== scope.parent || pending.scope?.id !== scope.id)) {
                pending.scope = { kind: scope.kind };
            }
            return pending.result;
        }
        const result = scans.then(() => {
            const job = waiting.get(key)!;
            waiting.delete(key);
            return scan(job.scope);
        });
        waiting.set(key, { scope, result });
        scans = result.then(() => undefined, () => undefined);
        return result;
    }

    // Check the generation from before the storage read. Never sleep past a commit that raced the read.
    function wait(observed: number) {
        return new Promise<void>((resolve) => {
            if (version !== observed || controller.signal.aborted) {
                resolve();
                return;
            }
            let timer: ReturnType<typeof setTimeout> | undefined;
            wake = () => {
                clearTimeout(timer);
                wake = undefined;
                resolve();
            };
            if (intervalMs !== false) timer = setTimeout(wake, Math.max(1, due - performance.now()));
        });
    }

    let through: ChangeCursor | null | undefined;
    let backlog: number | undefined;
    let lastHead: ChangeCursor | null = null;
    let buffer: readonly RecordChange[] = [];
    let previousPageEnd: ChangeOrder | undefined;
    let index = 0;
    async function pull(): Promise<IteratorResult<RecordChange, void>> {
        if (mode === "once" && !through) {
            // Check an expired checkpoint before spending requests on the catch-up scan.
            if (supplied) checkedPage(workspaceId, position, 1, await storage.read(workspaceId, position, 1));
            through = (await enqueue()).cursor;
        }
        for (;;) {
            controller.signal.throwIfAborted();
            if (through !== undefined && (position?.sequence ?? 0) >= (through?.sequence ?? 0)) return done;
            const item = buffer[index];
            if (item) {
                index++;
                position = item.cursor;
                return { done: false, value: item };
            }
            // Replay the existing backlog first. New webhook traffic must not indefinitely
            // postpone the startup reconciliation or subsequent periodic repairs.
            const caughtUp = backlog !== undefined && (position?.sequence ?? 0) >= backlog;
            if (mode === "follow" && ((!reconciled && caughtUp) || performance.now() >= due)) await enqueue();
            controller.signal.throwIfAborted();
            const observed = version;
            // A later publication belongs to the next run. Even reading it
            // here would make this last page depend on a future event.
            const limit = through ? Math.min(readSize, through.sequence - (position?.sequence ?? 0)) : readSize;
            const stored = await storage.read(workspaceId, position, limit);
            const page = checkedPage(workspaceId, position, limit, stored, previousPageEnd);
            // A page cannot revoke the tail promised by an earlier read.
            // Keep the startup target fixed even as new events arrive.
            checkPosition(lastHead, page.head);
            lastHead = page.head;
            backlog ??= page.head?.sequence ?? 0;
            if (mode === "replay" && through === undefined) through = page.head;
            if (through) checkPosition(through, page.head);
            buffer = page.changes;
            const last = buffer.at(-1);
            if (last) previousPageEnd = { revision: last.revision, kind: last.kind, id: last.id };
            index = 0;
            if (buffer.length || through !== undefined) continue;
            if (reconciled) await wait(observed);
        }
    }

    let reads = Promise.resolve();
    let finished = false;
    async function next(): Promise<IteratorResult<RecordChange, void>> {
        if (finished) return done;
        try {
            controller.signal.throwIfAborted();
            const result = await pull();
            controller.signal.throwIfAborted();
            if (result.done) {
                finished = true;
                stop();
            }
            return result;
        } catch (error) {
            const cancelled = controller.signal.aborted;
            finished = true;
            stop();
            signal?.throwIfAborted();
            if (cancelled) return done;
            throw error;
        }
    }

    async function close() {
        stop();
        await Promise.all([scans, reads]);
        finished = true;
        buffer = [];
        previousPageEnd = undefined;
    }
    return {
        [Symbol.asyncIterator]() { return this; },
        next() {
            const result = reads.then(next);
            reads = result.then(() => undefined, () => undefined);
            if (!signal || finished) return result;
            return new Promise<IteratorResult<RecordChange, void>>((resolve, reject) => {
                signal.throwIfAborted();
                pendingReaders.add(reject);
                void result.then(resolve, reject).then(() => pendingReaders.delete(reject));
            });
        },
        async return() {
            await close();
            return done;
        },
        close,
        reconcile: () => enqueue(),
        snapshot() {
            const result = scans.then(() => {
                controller.signal.throwIfAborted();
                return load();
            });
            scans = result.then(() => undefined, () => undefined);
            return result;
        },
        webhooks({ expectedToken, maxBodyBytes, onError }) {
            if (mode === "replay") throw new TypeError("A replay cannot accept webhooks.");
            const { receive, node, fetch } = createWebhookReceiver({
                expectedToken, ...(maxBodyBytes !== undefined && { maxBodyBytes }), handlers: {},
                onError: (error) => onError?.(error),
                async onUnhandled(delivery) {
                    controller.signal.throwIfAborted();
                    const scope = scopeForDelivery(workspaceId, delivery);
                    if (scope) await enqueue(scope);
                },
            });
            return { receive, node, fetch };
        },
    };
}
