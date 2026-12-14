export interface HeadersLike {
    has?(name: string): boolean;
    get(name: string): string | null;
}

/** A successful reply can describe only part of a page or resource. */
export function pageMetadata({ headers, status }: { headers: HeadersLike; status?: number }) {
    const marker = headers.get("Last-Page")?.trim().toLowerCase();
    const lastPageHeader = marker === "true" ? true : marker === "false" ? false : undefined;
    const partial = (status !== undefined && status !== 200) || headers.has?.("Content-Range") ||
        (marker !== undefined && lastPageHeader === undefined);
    return { ...(lastPageHeader !== undefined && { lastPageHeader }), ...(partial && { partial: true as const }) };
}
