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
