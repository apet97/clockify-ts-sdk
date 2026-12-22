import { isRecord } from "./is-record.js";

/** What a record of a time entry says about its task and tags. Most webhook deliveries have no taskId and no tagIds. */
export interface EntryLinks {
    taskId?: unknown;
    tagIds?: unknown;
    /** The task as a record, as a webhook delivery and a hydrated read hold it. */
    task?: unknown;
    /** The tags as records, as a webhook delivery and a hydrated read hold them. */
    tags?: unknown;
}

/** The task ID of an entry: taskId, else the ID of its task record. Undefined when the entry names neither field. */
export function entryTaskId({ taskId, task }: EntryLinks): unknown {
    return taskId !== undefined ? taskId : isRecord(task) ? task.id : task;
}

/** The tag IDs of an entry: tagIds, else the IDs of its tag records. Undefined when the entry names neither field. */
export function entryTagIds({ tagIds, tags }: EntryLinks): unknown {
    return tagIds !== undefined ? tagIds : Array.isArray(tags) ? tags.map((tag: unknown) => (isRecord(tag) ? tag.id : undefined)) : tags;
}
