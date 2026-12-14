import type { ChangeCursor, ChangePage, ChangeSnapshot, ChangeStorage, RecordChange } from "../changes.js";
import { brandErrorClass } from "../src/errors/brand.js";
import type { SyncRecord } from "../sync.js";

import { validateChangeData } from "./change-value.js";
import { isRecord } from "./is-record.js";
import { canonical, snapshotJson } from "./plan-digest.js";
import { recordKey, validateRows, validateSnapshot } from "./sync-storage.js";

const reasons = {
    invalid: "Expected a change cursor with a stream and a positive safe sequence.",
    foreign: "The cursor belongs to a different change stream.",
    ahead: "The cursor is ahead of the stored change stream.",
    expired: "The requested history has been pruned. Resume from a fresh snapshot.",
    gap: "The change log is incomplete or out of order.",
};

/** Refuse to silently skip events or resume across streams. */
export class ChangeCursorError extends Error {
    constructor(readonly reason: keyof typeof reasons) {
        super(reasons[reason]);
        this.name = "ChangeCursorError";
    }
}
brandErrorClass(ChangeCursorError, "ChangeCursorError");

export function cursorOf(value: unknown): ChangeCursor {
    if (!isRecord(value) || typeof value.stream !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(value.stream) ||
        typeof value.sequence !== "number" || !Number.isSafeInteger(value.sequence) || value.sequence < 1) {
        throw new ChangeCursorError("invalid");
    }
    return Object.freeze({ stream: value.stream, sequence: value.sequence });
}

export function sameHead(a: ChangeCursor | null, b: ChangeCursor | null): boolean {
    return a?.stream === b?.stream && a?.sequence === b?.sequence;
}

export function checkPosition(after: ChangeCursor | null, head: ChangeCursor | null, floor = 0): void {
    if (after && after.stream !== head?.stream) throw new ChangeCursorError("foreign");
    const sequence = after?.sequence ?? 0;
    if (sequence > (head?.sequence ?? 0)) throw new ChangeCursorError("ahead");
    if (sequence < floor) throw new ChangeCursorError("expired");
}

export function checkedSnapshot(workspaceId: string, value: ChangeSnapshot): ChangeSnapshot {
    const { revision, records } = validateSnapshot(workspaceId, value);
    const cursor = value.cursor === null ? null : cursorOf(value.cursor);
    if (revision > (cursor?.sequence ?? 0) || Boolean(revision) !== Boolean(cursor) ||
        (revision && !records.some((row) => row.kind === "workspace"))) {
        throw new TypeError("Invalid change snapshot or cursor.");
    }
    // Stored parent IDs can become path parameters during a scoped refresh.
    for (const { kind, data } of records) validateChangeData(kind, data);
    return { revision, records, cursor };
}

function checkData(workspaceId: string, change: RecordChange, data: unknown) {
    if (!isRecord(data)) throw new TypeError("Invalid change data.");
    validateRows(workspaceId, [{ kind: change.kind, id: change.id, data }], []);
    validateChangeData(change.kind, data);
}

export type ChangeOrder = Pick<RecordChange, "revision" | "kind" | "id">;

function checkChanges(
    workspaceId: string, after: ChangeCursor | null, rows: readonly RecordChange[], previous?: ChangeOrder,
): void {
    let stream = after?.stream;
    let sequence = after?.sequence ?? 0;
    for (const row of rows) {
        const cursor = cursorOf(row.cursor);
        stream ??= cursor.stream;
        if (stream !== cursor.stream || ++sequence !== cursor.sequence) throw new ChangeCursorError("gap");
        if (row.workspaceId !== workspaceId || !Number.isSafeInteger(row.revision) || row.revision < 1 ||
            !["created", "updated", "removed"].includes(row.type) || !["initial", "reconcile", "webhook"].includes(row.source) ||
            (row.type === "created") !== (row.before === null) || (row.type === "removed") !== (row.after === null) ||
            (row.revision === 1) !== (row.source === "initial") || (row.revision === 1 && row.type !== "created") ||
            (row.kind === "workspace" && row.type === "removed") ||
            typeof row.observedAt !== "string" || !Number.isFinite(Date.parse(row.observedAt))) {
            throw new TypeError("Invalid workspace change.");
        }
        if (row.before !== null) checkData(workspaceId, row, row.before);
        if (row.after !== null) checkData(workspaceId, row, row.after);
        if (row.type === "updated" && canonical(row.before) === canonical(row.after)) {
            throw new TypeError("An unchanged record cannot advance the change log.");
        }
        // A contiguous sequence alone cannot detect reordered or duplicated keys.
        // Only compare adjacent records we actually have, never infer a pruned key.
        if (row.revision > sequence || (previous && (row.revision === previous.revision
            ? recordKey(row) <= recordKey(previous)
            : row.revision !== previous.revision + 1))) {
            throw new ChangeCursorError("gap");
        }
        previous = row;
    }
}

/** Check one proposed atomic publication before writing to durable storage. */
export function checkedCommit(workspaceId: string, expected: ChangeCursor | null, rows: readonly RecordChange[]) {
    const changes = snapshotJson(rows);
    checkChanges(workspaceId, expected, changes);
    if (!expected && changes.length && !changes.some((change) => change.kind === "workspace")) {
        throw new TypeError("Initial publication requires a workspace.");
    }
    if (changes.some((change) => change.revision !== changes[0]!.revision)) throw new TypeError("Expected a single revision.");
    return changes;
}

export function checkedPage(
    workspaceId: string, after: ChangeCursor | null, limit: number, value: ChangePage, previous?: ChangeOrder,
): ChangePage {
    const head = value.head === null ? null : cursorOf(value.head);
    checkPosition(after, head);
    const changes = snapshotJson(value.changes);
    if (!Array.isArray(value.changes) || changes.length !== Math.min(limit, (head?.sequence ?? 0) - (after?.sequence ?? 0)) ||
        (changes.length && changes[0]!.cursor.stream !== head?.stream)) {
        throw new ChangeCursorError("gap");
    }
    checkChanges(workspaceId, after, changes, previous);
    return { head, changes };
}

/** One private consumer. Reclaim each page as the reader advances. */
export function volatileStorage(): ChangeStorage {
    const records = new Map<string, SyncRecord>();
    const history = new Map<number, RecordChange>();
    let cursor: ChangeCursor | null = null;
    let revision = 0;
    let floor = 0;
    return {
        load() {
            // A later insert can precede an existing row in the SQLite mirror.
            const ordered = [...records.keys()].sort().map((key) => records.get(key)!);
            return Promise.resolve({ revision, cursor, records: ordered });
        },
        read(_workspaceId, after, limit) {
            checkPosition(after, cursor, floor);
            const changes: RecordChange[] = [];
            while (floor < (after?.sequence ?? 0)) history.delete(++floor);
            for (let i = floor + 1; i <= Math.min(floor + limit, cursor?.sequence ?? 0); i++) {
                changes.push(history.get(i)!);
            }
            return Promise.resolve({ head: cursor, changes });
        },
        commit(_workspaceId, expected, changes) {
            if (!sameHead(expected, cursor)) return Promise.resolve(false);
            for (const change of changes) {
                const { kind, id, after } = change;
                if (after === null) records.delete(recordKey(change));
                else records.set(recordKey(change), { kind, id, data: after });
                history.set(change.cursor.sequence, change);
                cursor = change.cursor;
                revision = change.revision;
            }
            return Promise.resolve(true);
        },
    };
}
