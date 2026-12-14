import { pageFingerprint } from "./internal/page-fingerprint.js";
import { type HeadersLike, pageMetadata } from "./internal/response-page.js";
import { brandErrorClass } from "./src/errors/brand.js";

export type PaginatedRequest = {
    page?: number;
    "page-size"?: number;
};

export interface IterOptions {
    pageSize?: number;
    maxPages?: number;
    startPage?: number;
    onPage?: (info: { page: number; count: number }) => void;
    /** Called before yielding incomplete data, an oversized page or an empty page marked nonfinal.
     * Lookup callers can throw here when they need to prove uniqueness or absence. */
    onPartialPage?: (info: { page: number; count: number }) => void;
    onTruncated?: (info: { lastPage: number; pageSize: number }) => void;
}

export interface PageEnvelope<TItem> {
    items: readonly TItem[];
    page: number;
    pageSize: number;
    hasNextPage: boolean;
}

export type KnownPaginatedMethod =
    | { readonly resource: "approvals"; readonly method: "list" }
    | { readonly resource: "auditLogReport"; readonly method: "search" }
    | { readonly resource: "clients"; readonly method: "list" }
    | { readonly resource: "invoicePayments"; readonly method: "list" }
    | { readonly resource: "projects"; readonly method: "list" }
    | { readonly resource: "scheduling"; readonly method: "list" }
    | { readonly resource: "tags"; readonly method: "list" }
    | { readonly resource: "tasks"; readonly method: "list" }
    | { readonly resource: "timeEntries"; readonly method: "listInProgress" }
    | { readonly resource: "timeEntries"; readonly method: "listForUser" }
    | { readonly resource: "timeOffPolicies"; readonly method: "list" }
    | { readonly resource: "userGroups"; readonly method: "list" }
    | { readonly resource: "users"; readonly method: "findUserTeamManagers" }
    | { readonly resource: "users"; readonly method: "list" };

export const KNOWN_PAGINATED_METHODS: ReadonlyArray<KnownPaginatedMethod> = [
    { resource: "approvals", method: "list" },
    { resource: "auditLogReport", method: "search" },
    { resource: "clients", method: "list" },
    { resource: "invoicePayments", method: "list" },
    { resource: "projects", method: "list" },
    { resource: "scheduling", method: "list" },
    { resource: "tags", method: "list" },
    { resource: "tasks", method: "list" },
    { resource: "timeEntries", method: "listInProgress" },
    { resource: "timeEntries", method: "listForUser" },
    { resource: "timeOffPolicies", method: "list" },
    { resource: "userGroups", method: "list" },
    { resource: "users", method: "findUserTeamManagers" },
    { resource: "users", method: "list" },
] as const;

export async function* iterAll<TRequest, TItem>(
    fetcher: (request: TRequest) => PromiseLike<readonly TItem[]>,
    baseRequest: Omit<TRequest, "page" | "page-size">,
    options: IterOptions = {},
): AsyncGenerator<TItem, void, void> {
    for await (const page of iterPages(fetcher, baseRequest, options)) {
        for (const item of page.items) yield item;
    }
}

interface RawResponseAware<T> extends PromiseLike<T> {
    withRawResponse(): Promise<{
        readonly data: T;
        readonly rawResponse: { readonly headers: HeadersLike; readonly status?: number };
    }>;
}

function hasWithRawResponse<T>(value: PromiseLike<T>): value is RawResponseAware<T> {
    return typeof (value as { withRawResponse?: unknown }).withRawResponse === "function";
}

export interface ReadPage<T> {
    data: T;
    lastPageHeader?: boolean;
    /** The response is partial or has an invalid last-page marker. */
    partial?: true;
}

export async function readPage<T>(response: PromiseLike<T>): Promise<ReadPage<T>> {
    if (!hasWithRawResponse(response)) return { data: await response };
    const { data, rawResponse } = await response.withRawResponse();
    return { data, ...pageMetadata(rawResponse) };
}

/** Require the complete GET result before using it as a write target or replacement. */
export async function readCompleteRecord<T>(response: PromiseLike<T>): Promise<T> {
    const { data, partial, lastPageHeader } = await readPage(response);
    if (partial || lastPageHeader === false) throw new Error("Clockify returned an incomplete record. No change can be prepared from it.");
    return data;
}

export function mapPage<Page, Item>(
    response: PromiseLike<Page>,
    itemsOf: (data: Page) => readonly Item[],
): PromiseLike<readonly Item[]> {
    if (!hasWithRawResponse(response)) return response.then(itemsOf);
    const mapped: RawResponseAware<readonly Item[]> = {
        then: (resolve, reject) => response.then(itemsOf).then(resolve, reject),
        async withRawResponse() {
            const { data, rawResponse } = await response.withRawResponse();
            return { data: itemsOf(data), rawResponse };
        },
    };
    return mapped;
}

const MAX_PAGE_SIZE = 200;

export class RepeatedPageError extends Error {
    constructor(public readonly page: number, public readonly itemCount: number, walker = "iterPages") {
        super(`${walker}: the server returned the identical non-empty page twice in a row (page ${page - 1} and ${page}, ${itemCount} items) — stopped before yielding duplicate items.`);
        this.name = "RepeatedPageError";
    }
}
brandErrorClass(RepeatedPageError, "RepeatedPageError");

type PageWalkState =
    | {
          readonly active: true;
          readonly page: number;
          readonly previousFingerprint: string | undefined;
      }
    | {
          readonly active: false;
          readonly lastPage: number;
      };

export async function* iterPages<TRequest, TItem>(
    fetcher: (request: TRequest) => PromiseLike<readonly TItem[]>,
    baseRequest: Omit<TRequest, "page" | "page-size">,
    options: IterOptions = {},
): AsyncGenerator<PageEnvelope<TItem>, void, void> {
    const pageSize = options.pageSize ?? 50;
    const maxPages = options.maxPages ?? Number.POSITIVE_INFINITY;
    const startPage = options.startPage ?? 1;

    if (!Number.isInteger(pageSize) || pageSize <= 0) {
        throw new RangeError(`iterPages: pageSize must be a positive integer (got ${pageSize})`);
    }
    if (pageSize > MAX_PAGE_SIZE) {
        throw new RangeError(
            `iterPages: pageSize must be at most ${MAX_PAGE_SIZE} (the documented Clockify maximum; got ${pageSize})`,
        );
    }
    if (
        maxPages !== Number.POSITIVE_INFINITY &&
        (!Number.isSafeInteger(maxPages) || maxPages <= 0)
    ) {
        throw new RangeError(
            `iterPages: maxPages must be a positive integer no greater than Number.MAX_SAFE_INTEGER (got ${maxPages})`,
        );
    }
    if (!Number.isSafeInteger(startPage) || startPage <= 0) {
        throw new RangeError(
            `iterPages: startPage must be a positive integer no greater than Number.MAX_SAFE_INTEGER (got ${startPage})`,
        );
    }
    if (
        maxPages !== Number.POSITIVE_INFINITY &&
        startPage > Number.MAX_SAFE_INTEGER - maxPages + 1
    ) {
        throw new RangeError(
            `iterPages: the final page (startPage + maxPages - 1) must not exceed Number.MAX_SAFE_INTEGER (got ${startPage} + ${maxPages} - 1)`,
        );
    }

    const endPage = startPage + maxPages - 1;
    let state: PageWalkState = {
        active: true,
        page: startPage,
        previousFingerprint: undefined,
    };
    while (state.active) {
        const page: number = state.page;
        const previousFingerprint: string | undefined = state.previousFingerprint;
        if (!Number.isSafeInteger(page)) {
            throw new RangeError("iterPages: the next page exceeds Number.MAX_SAFE_INTEGER");
        }
        const request = {
            ...baseRequest,
            page,
            "page-size": pageSize,
        } as TRequest;

        const { data: items, lastPageHeader: lastPageFromHeader, partial } = await readPage(fetcher(request));
        if (partial || items.length > pageSize || (lastPageFromHeader === false && items.length === 0)) {
            options.onPartialPage?.({ page, count: items.length });
        }

        const hasNextPage =
            lastPageFromHeader === true ? false
            : lastPageFromHeader === false ? items.length > 0
            : items.length === pageSize;
        let nextFingerprint: string | undefined;
        if (hasNextPage || previousFingerprint !== undefined) {
            nextFingerprint = pageFingerprint(items);
            if (nextFingerprint != null && nextFingerprint === previousFingerprint) {
                throw new RepeatedPageError(page, items.length);
            }
        }
        options.onPage?.({ page, count: items.length });
        yield { items, page, pageSize, hasNextPage };
        if (!hasNextPage) {
            return;
        }
        if (page >= endPage) {
            state = { active: false, lastPage: page };
        } else {
            state = {
                active: true,
                page: page + 1,
                previousFingerprint: nextFingerprint,
            };
        }
    }

    options.onTruncated?.({ lastPage: state.lastPage, pageSize });
}
