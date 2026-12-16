import { isRecord } from "./is-record.js";

function id(value: unknown): string {
    return isRecord(value) && typeof value.id === "string" ? value.id : "";
}

function digest(items: readonly unknown[], keyOf: (row: unknown) => string): string | undefined {
    let first: number | undefined;
    let last = 0;
    let order = 0;
    let length = 0;
    for (const item of items) {
        const key = keyOf(item);
        length += key.length;
        last = key.length;
        for (let i = 0; i < key.length; i++) last = (last * 65_599) ^ key.charCodeAt(i);
        first ??= last;
        order = (order * 65_599) ^ last;
    }
    return length ? String.fromCharCode(
        items.length >>> 16, items.length, first! >>> 16, first!, last >>> 16, last, order >>> 16, order,
    ) : undefined;
}

/** Keep the count, first and last key hashes, and an ordered hash including missing positions. */
export function pageIdentity(items: readonly unknown[]): string | undefined {
    return digest(items, row => id(row) || id(isRecord(row) && row.approvalRequest));
}

/** Report and expense scans also compare anonymous rows by content. */
export function pageFingerprint(items: readonly unknown[]): string | undefined {
    try {
        return digest(items, row => {
            const key = id(row);
            return key ? "id:" + key : JSON.stringify(row);
        });
    } catch {
        return undefined;
    }
}
