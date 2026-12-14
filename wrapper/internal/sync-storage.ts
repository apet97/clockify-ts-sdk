import type { SyncBatch, SyncKey, SyncKind, SyncRecord, SyncSnapshot } from "../sync.js";

import { isRecord } from "./is-record.js";
import { snapshotJson } from "./plan-digest.js";

const kinds = new Set<SyncKind>(["workspace", "users", "projects", "clients", "tags", "tasks", "timeEntries", "customFields"]);

export function recordKey(row: SyncKey): string {
    return row.kind + "/" + row.id;
}

function text(value: unknown): value is string {
    return typeof value === "string" && value.trim() !== "" && !value.includes("\0") && !/[\uD800-\uDFFF]/u.test(value);
}

function scope(workspaceId: string, revision: number): void {
    if (!text(workspaceId)) throw new TypeError("Invalid sync workspace ID.");
    if (!Number.isSafeInteger(revision) || revision < 0) throw new RangeError("Invalid sync revision.");
}

export function validateRows(workspaceId: string, records: readonly SyncRecord[], removals: readonly SyncKey[]): void {
    if (![records, removals].every(Array.isArray)) throw new TypeError("Expected sync record arrays.");
    const seen = new Set<string>();
    const key = (row: SyncKey) => {
        if (!isRecord(row) || !kinds.has(row.kind) || !text(row.id) || (row.kind === "workspace" && row.id !== workspaceId)) {
            throw new TypeError("Invalid sync key or workspace.");
        }
        const id = recordKey(row);
        if (seen.has(id)) throw new TypeError("Duplicate sync key.");
        seen.add(id);
    };
    for (const row of removals) key(row);
    for (const row of records) {
        key(row);
        if (!isRecord(row.data) || row.data.id !== row.id ||
            (row.data.workspaceId !== undefined && row.data.workspaceId !== workspaceId)) {
            throw new TypeError("Sync record ID or workspace does not match.");
        }
    }
}

export function validateBatch(workspaceId: string, revision: number, batch: SyncBatch): SyncBatch {
    scope(workspaceId, revision);
    if (revision === Number.MAX_SAFE_INTEGER) throw new RangeError("Sync revision exhausted.");
    const copy = snapshotJson(batch);
    validateRows(workspaceId, copy.upserts, copy.removals);
    return copy;
}

export function validateSnapshot(workspaceId: string, snapshot: SyncSnapshot): SyncSnapshot {
    scope(workspaceId, snapshot.revision);
    const copy = snapshotJson(snapshot);
    validateRows(workspaceId, copy.records, []);
    if (!copy.revision && copy.records.length) throw new Error("Uninitialized workspace has sync data.");
    return copy;
}
