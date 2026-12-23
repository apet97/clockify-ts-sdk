import { isRecord } from "./is-record.js";

/** The one person of a task, or null. Clockify shows `assigneeId` as the only one of `assigneeIds` (probe-project-writes.json rows 17 and 18). */
export function soleAssignee(task: unknown): unknown {
    if (!isRecord(task)) return null;
    const { assigneeId, assigneeIds } = task;
    return assigneeId ?? (Array.isArray(assigneeIds) && assigneeIds.length === 1 ? (assigneeIds as unknown[])[0] : null);
}
