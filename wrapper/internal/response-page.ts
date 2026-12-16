export interface HeadersLike {
    get(name: string): string | null;
}

/** List endpoints return arrays. A numbered envelope can also provide the rows directly. */
export type PageFetcher<Request, Item> = (request: Request) => PromiseLike<
    | (readonly Item[] & { readonly page?: unknown })
    | { readonly page: unknown; readonly items: readonly Item[] }
>;

interface PageResponse<T> {
    data: T;
    rawResponse?: { headers: HeadersLike; status?: number };
    page?: unknown;
    source?: unknown[];
}

export interface PagePromise<T> extends PromiseLike<T> {
    withRawResponse?(): Promise<PageResponse<T>>;
}

/** Preserve response metadata when the transport provides it. */
export async function pageResponse<T>(response: PagePromise<T>): Promise<PageResponse<T>> {
    return response.withRawResponse?.() ?? { data: await response };
}

/** A successful reply can describe only part of a page or resource. */
export function pageMetadata({ headers, status = 200 }: { headers?: HeadersLike; status?: number } = {}): { lastPageHeader?: boolean; partial?: true } {
    const marker = headers?.get("Last-Page")?.trim().toLowerCase();
    const last = marker === "true";
    const valid = last || marker === "false";
    return {
        ...valid && { lastPageHeader: last },
        ...(status !== 200 || headers?.get("Content-Range") != null || (marker != null && !valid)) && { partial: true },
    };
}

/** Ignore absent page headers. Only base-ten digits can identify a page. */
export function headerPage(value?: string | null): number | string | undefined {
    value = value?.trim();
    if (value && value !== "unknown") return /^\d+$/.test(value) ? +value : value;
    return undefined;
}
