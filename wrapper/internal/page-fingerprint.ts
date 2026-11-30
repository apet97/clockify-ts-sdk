/** Stable fingerprint of a page for the repeated-page guard. Prefers the
 *  `id` field every Clockify DTO carries; falls back to JSON. Returns
 *  undefined when the page cannot be serialized (never blocks the walk). */
export function pageFingerprint(items: readonly unknown[]): string | undefined {
    const ids: string[] = [];
    for (const item of items) {
        const id = (item as { id?: unknown } | null | undefined)?.id;
        if (typeof id !== "string" || id.length === 0) {
            ids.length = 0;
            break;
        }
        ids.push(id);
    }
    if (ids.length === items.length) return `ids:${JSON.stringify(ids)}`;
    let serialized: string | undefined;
    try {
        serialized = JSON.stringify(items);
    } catch {
        return undefined;
    }
    return `json:${serialized}`;
}
