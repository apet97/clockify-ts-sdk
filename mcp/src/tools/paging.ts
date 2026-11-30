import { iterPages } from "clockify-sdk-ts-115/iter";

const DEFAULT_MAX_PAGES = 1000;

interface PageMeta {
    workspaceId: string;
    count: number;
    page: number;
    pageSize: number;
    hasMore: boolean;
    lastPageHeader?: boolean;
}

interface HeadersLike {
    get(name: string): string | null;
}

interface CollectPageOptions {
    pageSize?: number;
    maxPages?: number;
}

interface ExtractPageOptions<TPage, T> extends CollectPageOptions {
    getItems(data: TPage): readonly T[];
}

interface ResponseAware<T> extends PromiseLike<T> {
    withRawResponse(): Promise<{
        readonly data: T;
        readonly rawResponse: { readonly headers: HeadersLike };
    }>;
}

function hasWithRawResponse<T>(value: PromiseLike<T>): value is ResponseAware<T> {
    return typeof (value as { withRawResponse?: unknown }).withRawResponse === "function";
}

function parseLastPageHeader(value: string | null | undefined): boolean | undefined {
    if (value == null) return undefined;
    const normalized = value.trim().toLowerCase();
    if (normalized === "true") return true;
    if (normalized === "false") return false;
    return undefined;
}

export function pageWithMeta<T>(
    response: PromiseLike<readonly T[]>,
    opts: { workspaceId: string; page: number; pageSize: number },
): Promise<{ items: readonly T[]; meta: PageMeta }>;
export function pageWithMeta<TPage, T>(
    response: PromiseLike<TPage>,
    opts: {
        workspaceId: string;
        page: number;
        pageSize: number;
        getItems(data: TPage): readonly T[];
    },
): Promise<{ items: readonly T[]; meta: PageMeta }>;
export async function pageWithMeta<TPage, T>(
    response: PromiseLike<TPage>,
    opts: {
        workspaceId: string;
        page: number;
        pageSize: number;
        getItems?: (data: TPage) => readonly T[];
    },
): Promise<{ items: readonly T[]; meta: PageMeta }> {
    const { data, lastPageHeader } = await readPage(response);
    const items = (opts.getItems ?? arrayPageItems)(data);
    return { items, meta: pageMeta(opts, items.length, lastPageHeader) };
}

export function pageMeta(
    { workspaceId, page, pageSize }: { workspaceId: string; page: number; pageSize: number },
    count: number, lastPageHeader: boolean | undefined,
): PageMeta {
    return {
        workspaceId, page, pageSize, count,
        hasMore: count > 0 && (lastPageHeader === undefined ? count === pageSize : !lastPageHeader),
        ...(lastPageHeader !== undefined && { lastPageHeader }),
    };
}

export function collectPagedList<T>(
    fetchPage: (page: number) => PromiseLike<readonly T[]>,
    opts?: CollectPageOptions,
): Promise<T[]>;
export function collectPagedList<TPage, T>(
    fetchPage: (page: number) => PromiseLike<TPage>,
    opts: ExtractPageOptions<TPage, T>,
): Promise<T[]>;
export async function collectPagedList<TPage, T>(
    fetchPage: (page: number) => PromiseLike<TPage>,
    opts: CollectPageOptions & { getItems?: (data: TPage) => readonly T[] } = {},
): Promise<T[]> {
    const pageSize = opts.pageSize ?? 200;
    const maxPages = opts.maxPages ?? DEFAULT_MAX_PAGES;
    const rows: T[] = [];
    if (!Number.isSafeInteger(maxPages) || maxPages <= 0) {
        throw new RangeError(`collectPagedList: maxPages must be a positive safe integer (got ${maxPages})`);
    }
    const getItems = opts.getItems ?? arrayPageItems;
    const pages = iterPages(
        ({ page }: { page: number }) => mapPage(fetchPage(page), getItems), {},
        {
            pageSize, maxPages,
            onTruncated() {
                throw new Error(`collectPagedList: maxPages (${maxPages}) was exhausted; refusing to return a partial result`);
            },
        },
    );
    for await (const page of pages) rows.push(...page.items);
    return rows;
}

// Project wrapped collections without discarding the HTTP headers iterPages uses.
function mapPage<TPage, T>(
    response: PromiseLike<TPage>, getItems: (data: TPage) => readonly T[],
): PromiseLike<readonly T[]> {
    if (!hasWithRawResponse(response)) return response.then(getItems);
    const projected: ResponseAware<readonly T[]> = {
        then: (resolve, reject) => response.then(getItems).then(resolve, reject),
        async withRawResponse() {
            const { data, rawResponse } = await response.withRawResponse();
            return { data: getItems(data), rawResponse };
        },
    };
    return projected;
}

function arrayPageItems(data: unknown) {
    if (!Array.isArray(data)) {
        throw new TypeError("pagination response is not an array");
    }
    return data;
}

export async function readPage<T>(response: PromiseLike<T>): Promise<{ data: T; lastPageHeader?: boolean }> {
    if (!hasWithRawResponse(response)) return { data: await response };
    const { data, rawResponse } = await response.withRawResponse();
    const lastPageHeader = parseLastPageHeader(rawResponse.headers.get("Last-Page"));
    return { data, ...(lastPageHeader !== undefined && { lastPageHeader }) };
}
