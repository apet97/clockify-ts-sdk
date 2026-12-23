import { paging } from "./generated/behavior-policy.js";
import { fields, PAGE_WORDS, pageWords } from "./internal/page-fingerprint.js";
import { headerPage, type PageFetcher, pageMetadata, type PagePromise, pageResponse } from "./internal/response-page.js";
import { ClockifyResponseDecodeError } from "./src/errors/ClockifyApiError.js";

export type PaginatedRequest = {
    page?: number;
    "page-size"?: number;
};

export interface IterOptions {
    pageSize?: number;
    /** A limit up to MAX_WALK_PAGES permits truncation. */
    maxPages?: number;
    startPage?: number;
    onPage?: (info: { page: number; count: number }) => void;
    /**
     * Called for a partial, short, oversized or skipped page. A short page has fewer rows than `pageSize` and is not
     * the last one, so rows may be missing. Throw here to require a complete list.
     */
    onPartialPage?: (info: {
        page: number;
        count: number;
        /** The status or the headers of the answer say that it is a part. */
        partial?: true;
    }) => void;
    onTruncated?: (info: { lastPage: number; pageSize: number }) => void;
}

export interface PageEnvelope<TItem> {
    items: readonly TItem[];
    page: number;
    pageSize: number;
    hasNextPage: boolean;
}

export type KnownPaginatedMethod = (typeof KNOWN_PAGINATED_METHODS)[number];

export const KNOWN_PAGINATED_METHODS = [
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

/**
 * Every item of a list, page by page. The request is sent as given. For `scheduling.list` set `"sort-column": "ID"` in it: without that sort
 * Clockify gives equal rows in another order on each page, so a walk can repeat one assignment and leave out another
 * (spec/evidence/recordings/live-assignments-order.json rows 39 to 42).
 *
 * Do not delete or archive the records of the list in the loop: the later rows move up, and the walk misses some. Read them all first.
 */
export async function* iterAll<TRequest, TItem>(
    fetcher: PageFetcher<TRequest, TItem>,
    baseRequest: Omit<TRequest, "page" | "page-size">,
    options?: IterOptions,
): AsyncGenerator<TItem, void, void> {
    for await (const page of iterPages(fetcher, baseRequest, options)) {
        yield* page.items;
    }
}

export interface ReadPage<T> {
    data: T;
    lastPageHeader?: boolean;
    /** The response is partial or has an invalid last-page marker. */
    partial?: true;
}

export async function readPage<T>(response: PromiseLike<T>): Promise<ReadPage<T>> {
    const { data, rawResponse } = await pageResponse(response);
    return { data, ...pageMetadata(rawResponse) };
}

/** Require the complete GET result before using it as a write target or replacement. */
export async function readCompleteRecord<T>(response: PromiseLike<T>): Promise<T> {
    const { data, partial, lastPageHeader } = await readPage(response);
    if (partial || lastPageHeader === false) throw new Error("incomplete record");
    return data;
}

/** Select rows without losing the envelope page number or response headers. */
export function mapPage<Page, Item>(
    response: PromiseLike<Page>,
    itemsOf: (data: Page) => readonly Item[],
): PromiseLike<readonly Item[]> {
    const mapped: PagePromise<readonly Item[]> = {
        then: (resolve, reject) => response.then(itemsOf).then(resolve, reject),
        async withRawResponse() {
            const { data, source = [], ...rest } = await pageResponse(response);
            return { ...rest, source: [...source, fields(data).page], data: itemsOf(data) };
        },
    };
    return mapped;
}

/** Maximum requests in one walk. */
export const MAX_WALK_PAGES = paging.walk;
const DEFAULT_PAGE_SIZE = paging.default;
const MAX_PAGE_SIZE = paging.cap;

/** The first page that cannot be accepted, or the exhausted request budget. */
export type PageIntegrityReason =
    | { readonly kind: "repeated-page"; readonly page: number; readonly firstSeenAt: number }
    | { readonly kind: "skipped-page"; readonly page: number }
    | { readonly kind: "skipped-page"; readonly page: number; readonly requested: number; readonly received: number }
    | { readonly kind: "page-limit"; readonly limit: number };

const INCOMPLETE = Symbol.for("@apet97/clockify115-sdk.errors.IncompletePagesError");
const REPEATED = Symbol.for("@apet97/clockify115-sdk.errors.RepeatedPageError");

/** The iterator could not establish that the list is complete. */
export class IncompletePagesError extends Error {
    declare readonly reason: PageIntegrityReason;
    readonly kind = "incomplete";
    get [INCOMPLETE](): boolean { return true; }

    static override [Symbol.hasInstance](this: object, value: unknown): boolean;
    static override [Symbol.hasInstance](this: object, value: Record<symbol, unknown> | null | undefined): boolean {
        return super[Symbol.hasInstance](value) ||
            (this === IncompletePagesError && value?.[INCOMPLETE] === true) ||
            (this === RepeatedPageError && value?.[REPEATED] === true);
    }

    override name = "IncompletePagesError";

    constructor(reason: PageIntegrityReason, message: string = reason.kind) {
        super(message);
        this.reason = reason;
    }
}

/** A page repeated the ordered IDs from an earlier page in this walk. */
export class RepeatedPageError extends IncompletePagesError {
    declare readonly reason: Extract<PageIntegrityReason, { kind: "repeated-page" }>;
    declare readonly page: number;
    declare readonly itemCount: number;
    override name = "RepeatedPageError";
    get [REPEATED](): boolean { return true; }

    constructor(page: number, itemCount: number, walker = "iterPages", firstSeenAt = page - 1) {
        super(
            { kind: "repeated-page", page, firstSeenAt },
            `${walker}: identical non-empty page ${firstSeenAt} and ${page}, ${itemCount} items`,
        );
        this.page = page;
        this.itemCount = itemCount;
    }
}

function shapeOf(value: unknown): string {
    if (value === null) return "null";
    if (typeof value !== "object") return `a ${typeof value}`;
    const keys = Object.keys(value).slice(0, 5);
    return keys.length ? `an object with keys ${keys.join(", ")}` : "an empty object";
}

/** The list request a page came from: its path when the transport reports one, else the fetcher's name. */
function sourceOf(fetcher: { name: string }, url: unknown): string {
    if (typeof url === "string" && url) {
        try {
            return `GET ${new URL(url).pathname}`;
        } catch { /* not an absolute URL */ }
    }
    return fetcher.name || "the list request";
}

function positive(name: string, value: number, max = Number.MAX_SAFE_INTEGER) {
    if (!Number.isSafeInteger(value) || value < 1 || value > max) {
        throw new RangeError(`${name} must be a positive integer <= ${max}`);
    }
}

/** Validate each page before yielding it. Earlier pages can already have reached the caller. */
export async function* iterPages<TRequest, TItem>(
    fetcher: PageFetcher<TRequest, TItem>,
    baseRequest: Omit<TRequest, "page" | "page-size">,
    options: IterOptions = {},
): AsyncGenerator<PageEnvelope<TItem>, void, void> {
    const { pageSize = DEFAULT_PAGE_SIZE, startPage = paging.start, maxPages = Infinity } = options;
    const limit = Math.min(maxPages, MAX_WALK_PAGES);
    positive("pageSize", pageSize, MAX_PAGE_SIZE);
    positive("startPage", startPage);
    if (maxPages !== Infinity) {
        positive("maxPages", maxPages);
        positive("final page", startPage - 1 + maxPages);
    }
    const seen = new Int32Array(limit * PAGE_WORDS);
    let page = startPage;
    for (; page - startPage < limit; page++) {
        positive("next page", page);
        const { data, rawResponse, page: reported, source = [] } = await pageResponse(
            fetcher({ ...baseRequest, page, "page-size": pageSize } as TRequest),
        );
        // The declared type is a list or an envelope; the answer itself is unchecked JSON.
        const answer: unknown = data;
        const rows = answer !== null && typeof answer === "object" && "items" in answer ? answer.items : answer;
        if (!Array.isArray(rows)) {
            // A proxy error page, a changed API or a wrong fixture: name what answered instead of failing in yield*.
            throw new ClockifyResponseDecodeError({
                message: `iterPages: page ${page} of ${sourceOf(fetcher, (rawResponse as { url?: unknown } | undefined)?.url)} ` +
                    `answered ${shapeOf(rows)}, not a list.`,
                ...(rawResponse?.status !== undefined && { statusCode: rawResponse.status }),
                body: data,
            });
        }
        const items = rows as readonly TItem[];
        const { partial, lastPageHeader } = pageMetadata(rawResponse);
        const headers = rawResponse?.headers;
        const count = items.length;
        const received = [reported, ...source, data.page, headerPage(headers?.get("X-Page")), headerPage(headers?.get("X-Page-Number"))]
            .find(value => value !== undefined && value !== page);
        const hasNextPage = !(lastPageHeader ?? count !== pageSize);
        const skipped = received !== undefined || (hasNextPage && !count);
        if (partial || count > pageSize || skipped || (hasNextPage && count < pageSize)) options.onPartialPage?.({ page, count, ...partial && { partial } });
        if (skipped) throw new IncompletePagesError({
            kind: "skipped-page", page,
            ...typeof received === "number" && { requested: page, received },
        });
        const identity = (page > startPage || hasNextPage) && pageWords(items);
        if (identity) {
            let offset = 0;
            const same = (word: number, j: number) => word === seen[offset + j];
            for (let first = startPage; first < page; first++, offset += PAGE_WORDS) {
                if (identity.every(same)) {
                    throw new RepeatedPageError(page, count, undefined, first);
                }
            }
            seen.set(identity, offset);
        }
        options.onPage?.({ page, count });
        yield { items, page, pageSize, hasNextPage };
        if (!hasNextPage) return;
    }

    if (maxPages > limit) throw new IncompletePagesError({ kind: "page-limit", limit });
    options.onTruncated?.({ lastPage: page - 1, pageSize });
}
