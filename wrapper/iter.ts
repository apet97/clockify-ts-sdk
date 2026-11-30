/**
 * Per-resource auto-pagination for the Clockify SDK.
 *
 * Generated list methods accept `page` + `"page-size"` query
 * parameters and return bare-array responses (no envelope). This
 * module walks those pages for you and yields each record as it's
 * fetched, so memory stays bounded.
 *
 * Two helpers:
 *
 * - `iterAll(fetcher, baseRequest, opts?)` yields **items**, one at
 *   a time, flattening across page boundaries. Use this when you
 *   just want to iterate every record.
 * - `iterPages(fetcher, baseRequest, opts?)` yields **page
 *   envelopes** (`{ items, page, pageSize, hasNextPage }`). Use this
 *   when you need page-level metadata (resumable pagination,
 *   progress UI, etc.).
 *
 * Both compose with any list method that follows Clockify's
 * `page` + `"page-size"` convention. The {@link KnownPaginatedMethod}
 * union documents the 14 currently-known paginated `(resource,
 * method)` pairs (synced from `PAGINATED_LIST_OPS` in
 * the GOCLMCP generator). Future methods that follow the same
 * convention work without changes here.
 *
 * For the lower-level callback-style helper that exposes the page
 * number directly to the user, see `clockify-sdk-ts-115/pagination`'s
 * `paginate<T>`.
 */

import { brandErrorClass } from "./src/errors/brand.js";

/** A request shape that supports offset pagination via `page` +
 *  `"page-size"`. Every Clockify list-method request type matches
 *  this. */
export type PaginatedRequest = {
    page?: number;
    "page-size"?: number;
};

/** Options for {@link iterAll} and {@link iterPages}. */
export interface IterOptions {
    /** Page size to request. Default `50` (matches Clockify's default;
     *  max `200`). */
    pageSize?: number;
    /** Maximum number of pages to walk. Default unbounded. */
    maxPages?: number;
    /** 1-based page to start at. Default `1` (useful for resume flows). */
    startPage?: number;
    /** Per-page progress callback invoked after a page is fetched and
     *  before it is yielded. */
    onPage?: (info: { page: number; count: number }) => void;
    /** Fires once when `maxPages` stopped a walk whose last page still
     *  reported `hasNextPage`. Without it a bounded walk is
     *  indistinguishable from a complete one, and {@link iterAll} drops the
     *  envelope so has no other signal. Treat it as "possibly partial":
     *  raise `maxPages`, or resume at `lastPage + 1` via `startPage`.
     *
     *  It inherits `hasNextPage`'s precision — exact on the 18 of 21
     *  endpoints sending `Last-Page`, heuristic elsewhere, where an
     *  exactly-full final page over-reports. False positives are possible,
     *  false negatives are not.
     *
     *  Fires only if the walk is drained; breaking out early skips it. */
    onTruncated?: (info: { lastPage: number; pageSize: number }) => void;
}

/** A single page of results plus its position metadata. */
export interface PageEnvelope<TItem> {
    /** The items returned on this page. */
    items: readonly TItem[];
    /** 1-based page number. */
    page: number;
    /** The page size that was requested. */
    pageSize: number;
    /** True when this page returned exactly `pageSize` items — the
     *  next page _may_ have more. Heuristic: matches Clockify's
     *  bare-array "is there more" signal. False on the terminal page. */
    hasNextPage: boolean;
}

/**
 * Documentary union of the 14 known paginated `(resource, method)`
 * pairs on `ClockifyApiClient`. Not load-bearing for
 * `iterAll` — the helper accepts any matching call site, not just
 * these. Kept here so:
 *
 * - tests/iter.test.ts can exercise each pair by name;
 * - editors can autocomplete known paginated methods;
 * - future regen drift surfaces as a TS compile error in the test
 *   file if a method is renamed or removed upstream.
 */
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

/**
 * Constant runtime list of the 14 known paginated `(resource,
 * method)` pairs. Sibling of {@link KnownPaginatedMethod}; useful
 * for tests, codegen, and CI drift assertions.
 */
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

/**
 * Walks pages by calling `fetcher` with `{ ...baseRequest, page,
 * "page-size": pageSize }` until a non-full page comes back (or
 * `maxPages` is reached). Yields each item as it's fetched.
 *
 * With `maxPages`, also pass {@link IterOptions.onTruncated}: this
 * helper drops the page envelope, so a bounded walk that stopped
 * early otherwise looks exactly like a complete one.
 *
 * @example
 * ```ts
 * import { createClockifyClient } from "clockify-sdk-ts-115";
 *
 * const ws = createClockifyClient().workspace(
 *   process.env.CLOCKIFY_WORKSPACE_ID!,
 * );
 *
 * // Scoped iterators wrap `iterAll` for you — no `.bind` ritual.
 * for await (const project of ws.iterProjects({})) {
 *   console.log(project.name);
 * }
 * ```
 *
 * @example
 * Power-user / unscoped form — call `iterAll` directly when you need a
 * resource without a scoped iterator, or to walk across workspaces:
 * ```ts
 * import { iterAll } from "clockify-sdk-ts-115/iter";
 *
 * const client = createClockifyClient();
 * // `.bind()` preserves the method's full type signature so TS infers
 * // the request shape and item shape correctly. An arrow wrapper works
 * // at runtime but loses inference.
 * const listProjects = client.projects.list.bind(client.projects);
 *
 * for await (const project of iterAll(listProjects, {
 *   workspaceId: process.env.CLOCKIFY_WORKSPACE_ID!,
 * })) {
 *   console.log(project.name);
 * }
 * ```
 */
export async function* iterAll<TRequest, TItem>(
    fetcher: (request: TRequest) => PromiseLike<readonly TItem[]>,
    baseRequest: Omit<TRequest, "page" | "page-size">,
    options: IterOptions = {},
): AsyncGenerator<TItem, void, void> {
    for await (const page of iterPages(fetcher, baseRequest, options)) {
        for (const item of page.items) yield item;
    }
}

/**
 * Variant of {@link iterAll} that yields per-page envelopes
 * `{ items, page, pageSize, hasNextPage }` instead of flattening to
 * individual items. Use when you need page-level metadata.
 *
 * No scoped `ws.*` wrapper exists for `iterPages` — when you just want
 * every record, prefer the scoped item iterators (`ws.iterProjects` /
 * `ws.iterTags` / `ws.iterClients`); reach for `iterPages` directly only
 * when you need the page envelope.
 *
 * @example
 * ```ts
 * const listTags = client.tags.list.bind(client.tags);
 * for await (const { items, page, hasNextPage } of iterPages(
 *   listTags,
 *   { workspaceId },
 *   { pageSize: 100 },
 * )) {
 *   console.log(`page ${page}: ${items.length} tags (more: ${hasNextPage})`);
 *   if (!hasNextPage) break;
 * }
 * ```
 */
/** Internal: minimum shape we need to extract Last-Page from a
 *  generated method's return value. Matches `HttpResponsePromise<T>`
 *  produced by every method on the synced SDK; structural type so the
 *  helper works with any compatible thenable.
 *
 *  @see {@link ResponseAwarePromise} in `clockify-sdk-ts-115/with-response`
 *  — the public, full-`RawResponse` sibling. This inline shape is
 *  deliberately narrowed to just `headers.get` (all `iterPages` needs),
 *  so `iter.ts` stays decoupled from the `RawResponse` type. */
interface RawResponseAware<T> extends PromiseLike<T> {
    withRawResponse(): Promise<{
        readonly data: T;
        readonly rawResponse: { readonly headers: { get(name: string): string | null } };
    }>;
}

function hasWithRawResponse<T>(value: PromiseLike<T>): value is RawResponseAware<T> {
    return typeof (value as { withRawResponse?: unknown }).withRawResponse === "function";
}

/** Parse the `Last-Page` response header (case-insensitive lookup
 *  via the Headers API; value comparison case-insensitive too).
 *  Returns `true` if the server marked this as the final page,
 *  `false` if more pages are available, `undefined` if the header
 *  was absent or unparsable. */
function parseLastPageHeader(value: string | null | undefined): boolean | undefined {
    if (value == null) return undefined;
    const normalized = value.trim().toLowerCase();
    if (normalized === "true") return true;
    if (normalized === "false") return false;
    return undefined;
}

/** Documented Clockify page-size maximum; mirrors `MAX_PAGE_SIZE` in
 *  `expense-list.ts` so the two entry points reject the same inputs. */
const MAX_PAGE_SIZE = 200;

/** The non-empty page at `page` repeated its predecessor and was withheld. */
export class RepeatedPageError extends Error {
    constructor(public readonly page: number, public readonly itemCount: number) {
        super(`iterPages: the server returned the identical non-empty page twice in a row (page ${page - 1} and ${page}, ${itemCount} items) — aborting before yielding duplicate items.`);
        this.name = "RepeatedPageError";
    }
}
brandErrorClass(RepeatedPageError, "RepeatedPageError");

/** Stable fingerprint of a page for the repeated-page guard. Prefers the
 *  `id` field every Clockify DTO carries; falls back to JSON. Returns
 *  undefined when the page cannot be serialized (never blocks the walk). */
function pageFingerprint(items: readonly unknown[]): string | undefined {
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
    // SDK-3: agree with expense-list.ts (MAX_PAGE_SIZE = 200). Clockify's
    // documented page-size maximum is 200; the server silently clamps larger
    // values, which would desynchronize the `items.length === pageSize`
    // fallback below (a server page of 200 never equals a requested 500).
    if (pageSize > MAX_PAGE_SIZE) {
        throw new RangeError(
            `iterPages: pageSize must be at most ${MAX_PAGE_SIZE} (the documented Clockify maximum; got ${pageSize})`,
        );
    }
    // maxPages defaults to POSITIVE_INFINITY = "unbounded", which is not an integer —
    // this arm is load-bearing, not defensive: a bare Number.isInteger check would
    // throw on every default-options call.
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

        // Audited 2026-05-25 (re-counted 2026-06-21): 18 of the 21
        // paginated Clockify list endpoints emit a `Last-Page: true|false`
        // response header
        // (see addons-me/fern/spec/evidence/discrepancies.md →
        // `pagination.last-page-header.live-audit-2026-05-25`). When
        // present, the header is the authoritative end-of-pages
        // signal — more robust than the legacy
        // `items.length === pageSize` heuristic, which fails when a
        // final page coincidentally fills. We feature-detect
        // `withRawResponse` on the fetcher return; the generated SDK
        // methods always have it, but a custom fetcher passed by
        // a test or a Speakeasy/Stainless variant might not.
        const result = fetcher(request);
        let items: readonly TItem[];
        let lastPageFromHeader: boolean | undefined;
        if (hasWithRawResponse(result)) {
            const wrapped = await result.withRawResponse();
            items = wrapped.data;
            lastPageFromHeader = parseLastPageHeader(wrapped.rawResponse.headers.get("Last-Page"));
        } else {
            items = await result;
        }

        // The server is authoritative on BOTH ends: `Last-Page: true`
        // stops, `Last-Page: false` continues (the server expects more,
        // even if this page came back short — filtered/partial pages are
        // legitimate, so trusting `false` avoids silently under-fetching).
        // We only fall back to the legacy `items.length === pageSize`
        // heuristic when the header is absent (`undefined`). An empty page
        // (zero items) terminates the walk on EVERY branch, because the
        // default `maxPages` is unbounded (`Number.POSITIVE_INFINITY`) and
        // does NOT cap the walk — so a misbehaving server stuck on
        // `Last-Page: false` cannot loop forever.
        const hasNextPage =
            lastPageFromHeader === true ? false
            : lastPageFromHeader === false ? items.length > 0
            : items.length === pageSize;
        // SDK-2: the empty-page rule above already stops a server stuck on
        // `Last-Page: false`; the one remaining infinite loop is a server
        // that returns the SAME non-empty page for ever. Fingerprint each
        // page and fail loudly on an exact repeat instead of hanging.
        // Legitimate unbounded walks always advance, so distinct pages are
        // never compared equal (Clockify DTOs carry unique ids, and even an
        // id-less duplicate page is indistinguishable from the caller's
        // point of view — re-yielding it could only double-count).
        let nextFingerprint: string | undefined;
        if (hasNextPage || (previousFingerprint !== undefined && items.length > 0)) {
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

    // A natural end returns immediately after its final yield. Only the page
    // limit reaches this point with another page still available.
    options.onTruncated?.({ lastPage: state.lastPage, pageSize });
}
