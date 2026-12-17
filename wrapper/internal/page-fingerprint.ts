export function fields(value: unknown): { id?: unknown; approvalRequest?: unknown; page?: unknown } {
    return value && typeof value === "object" ? value : {};
}

function id(value: unknown): string {
    const key = fields(value).id;
    return typeof key === "string" ? key : "";
}

/** Keep the ordered digest, endpoint hashes and count in four 32-bit words. */
export function pageWords(
    items: readonly unknown[],
    keyOf: (row: unknown) => string = row => id(row) || id(fields(row).approvalRequest),
) {
    let first: number | undefined;
    let last = 0;
    let order = 0;
    let length = 0;
    for (const item of items) {
        const key = keyOf(item);
        last = key.length;
        length += last;
        order = (order * 65_599) ^ last;
        for (let i = 0; i < key.length; i++) {
            const code = key.charCodeAt(i);
            last = (last * 65_599) ^ code;
            order = Math.imul(order ^ code, 16_777_619);
        }
        first ??= last;
    }
    if (length) return [order, first!, last, items.length] as const;
    return undefined;
}

export const PAGE_WORDS: NonNullable<ReturnType<typeof pageWords>>["length"] = 4;

function packed(words: ReturnType<typeof pageWords>): string | undefined {
    if (!words) return undefined;
    const [order, first, last, count] = words;
    return String.fromCharCode(count >>> 16, count, first >>> 16, first, last >>> 16, last, order >>> 16, order);
}

export function pageIdentity(items: readonly unknown[]): string | undefined {
    return packed(pageWords(items));
}

/** Report and expense scans also compare anonymous rows by content. */
export function pageFingerprint(items: readonly unknown[]): string | undefined {
    try {
        return packed(pageWords(items, row => {
            const key = id(row);
            return key ? "id:" + key : JSON.stringify(row);
        }));
    } catch {
        return undefined;
    }
}
