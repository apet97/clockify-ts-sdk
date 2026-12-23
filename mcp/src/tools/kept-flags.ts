import { isRecord } from "../is-record.js";
import type { Warning } from "../result.js";

/**
 * Clockify can answer ok and keep its own value. One warning for each flag of `sent` that the record in the answer holds differently;
 * `why` names the rule. Only flags are compared, because texts, dates and amounts come back in another form.
 */
export function keptFlags(sent: object, record: unknown, why: Readonly<Record<string, string>>): Warning[] {
    const given = sent as Readonly<Record<string, unknown>>, stored = (record ?? {}) as Readonly<Record<string, unknown>>;
    return Object.keys(why)
        .filter((field) => typeof given[field] === "boolean" && typeof stored[field] === "boolean" && stored[field] !== given[field])
        .map((field) => ({ code: "value_not_kept", message: `Clockify kept ${field}: ${String(stored[field])}. ${why[field]}` }));
}

/**
 * One warning for each of `paths` (such as `[0].taskId`) that the answer to an update of time entries holds differently. For a member
 * or a team manager Clockify drops an archived tag and a task that is done, and answers 200 (entry-rules-2026-12-22.json, rows 217,
 * 233, 305 and 321).
 */
export function droppedFromEntries(sent: unknown, paths: readonly string[], answer: unknown): Warning[] {
    if (!Array.isArray(sent) || !Array.isArray(answer)) return [];
    // A member gets null for the tags of an entry without tags, where the owner gets [] (live-entry-replacements.json row 70).
    const plain = (value: unknown) => JSON.stringify(Array.isArray(value) ? (value.length > 0 ? [...(value as unknown[])].sort() : null) : value);
    return paths.flatMap((path) => {
        const [, index, field = ""] = /^\[(\d+)\]\.(\w+)$/.exec(path) ?? [];
        const entry: unknown = sent[Number(index)];
        if (!isRecord(entry) || entry[field] === undefined) return [];
        const stored: unknown = answer.find((item) => isRecord(item) && item.id === entry.id);
        if (!isRecord(stored) || stored[field] === undefined || plain(stored[field]) === plain(entry[field])) return [];
        const why = field === "tagIds" ? " For a member or a team manager it drops an archived tag." : "";
        return [{ code: "value_not_kept", message: `Clockify did not keep the ${field} of the time entry ${String(entry.id)} that the update sent.${why} Read the entry again.` }];
    });
}

/** `droppedFromEntries` for the update of one entry, whose body has no ID. */
export function droppedFromEntry(sent: unknown, fields: readonly string[], answer: unknown): Warning[] {
    if (!isRecord(sent) || !isRecord(answer)) return [];
    return droppedFromEntries([{ ...sent, id: answer.id }], fields.map((field) => `[0].${field}`), [answer]);
}
