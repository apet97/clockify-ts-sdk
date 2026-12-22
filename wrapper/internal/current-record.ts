/** A record that a write changes without naming it. Clockify takes the one that is there when the request arrives. */
export interface CurrentRecord {
    readonly record: "running timer" | "invoice line";
    /** A request with a value in this field of its body does not touch that record: an entry with an `end` is no timer. */
    readonly unlessBodyHas?: string;
}

/**
 * The record that this request changes without naming it, and that you read again before you send the request once more.
 * Undefined when there is none.
 */
export function currentRecord(
    { actsOnCurrent }: { readonly actsOnCurrent?: CurrentRecord },
    { body }: { readonly body?: unknown } = {},
): CurrentRecord["record"] | undefined {
    if (actsOnCurrent?.unlessBodyHas === undefined) return actsOnCurrent?.record;
    const value = (body as Readonly<Record<string, unknown>> | null | undefined)?.[actsOnCurrent.unlessBodyHas];
    return value ? undefined : actsOnCurrent.record;
}
