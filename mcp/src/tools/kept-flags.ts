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
