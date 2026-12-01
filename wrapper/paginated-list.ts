/**
 * Axioms-style ergonomic wrapper around `iterPages` (from
 * `clockify-sdk-ts-115/iter`). Constructs a single value that the
 * caller can:
 *
 * 1. `for await (const item of list) …` — flat-yield individual
 *    items.
 * 2. `for await (const page of list.pages()) …` — yield page
 *    envelopes with metadata.
 * 3. `await list.toArray({ limit? })` — eagerly collect, with an
 *    optional early-stop limit that avoids extra fetches.
 * 4. `await list.collect({ limit? })` — like `toArray`, but returns
 *    `{ items, truncated }` instead of a bare array, so a caller
 *    doesn't have to wire the separate `onTruncated` callback just
 *    to know whether `maxPages` cut the walk short.
 *
 * Mirrors the conventional `CursorList<T>` shape used by cursor-paginated
 * SDKs, adapted for Clockify's offset-pagination model
 * (`page` + `page-size`).
 *
 * This is purely additive to `iterAll` / `iterPages`. Use whichever
 * you prefer. `iterAll` is lighter weight when you have a bound
 * method already; `paginatedList(...)` is preferable when you want
 * a single value you can pass around (return from a function, store
 * in state, etc.) and call `.toArray()` on later.
 */
import { iterAll, iterPages, type IterOptions, type PageEnvelope, type PaginatedRequest } from "./iter.js";

export interface PaginatedListToArrayOptions {
    limit?: number;
}

export interface PaginatedListCollectOptions {
    limit?: number;
}

export interface PaginatedListCollectResult<TItem> {
    items: TItem[];
    truncated: boolean;
}

export class PaginatedList<TItem> implements AsyncIterable<TItem> {
    constructor(
        private readonly fetcher: (
            request: PaginatedRequest & Record<string, unknown>,
        ) => PromiseLike<readonly TItem[]>,
        private readonly baseRequest: Record<string, unknown>,
        private readonly options: IterOptions,
    ) {}

    pages(): AsyncGenerator<PageEnvelope<TItem>, void, void> {
        return iterPages<PaginatedRequest & Record<string, unknown>, TItem>(
            this.fetcher,
            this.baseRequest,
            this.options,
        );
    }

    async toArray(options: PaginatedListToArrayOptions = {}): Promise<TItem[]> {
        const limit = options.limit;
        if (limit !== undefined && (!Number.isInteger(limit) || limit < 0)) {
            throw new RangeError("limit must be a non-negative finite integer");
        }
        if (limit === 0) return [];
        const out: TItem[] = [];
        for await (const item of this) {
            out.push(item);
            if (limit !== undefined && out.length >= limit) break;
        }
        return out;
    }

    /**
     * Eagerly collects all items alongside a typed `truncated` flag —
     * a strict alternative to `.toArray()` that folds in the same
     * signal `onTruncated` reports, without a separate callback to
     * wire up. Additive: the existing `onTruncated` option (if the
     * caller passed one to {@link paginatedList}) still fires too.
     *
     * @example
     * ```ts
     * const { items, truncated } = await tags.collect({ limit: 500 });
     * if (truncated) console.warn("maxPages cut the walk short — raise it or resume");
     * ```
     */
    async collect(options: PaginatedListCollectOptions = {}): Promise<PaginatedListCollectResult<TItem>> {
        const limit = options.limit;
        if (limit !== undefined && (!Number.isInteger(limit) || limit < 0)) {
            throw new RangeError("limit must be a non-negative finite integer");
        }
        if (limit === 0) return { items: [], truncated: false };

        let truncated = false;
        const mergedOptions: IterOptions = {
            ...this.options,
            onTruncated: (info) => {
                truncated = true;
                this.options.onTruncated?.(info);
            },
        };

        const items: TItem[] = [];
        outer: for await (const page of iterPages<PaginatedRequest & Record<string, unknown>, TItem>(
            this.fetcher,
            this.baseRequest,
            mergedOptions,
        )) {
            for (const item of page.items) {
                items.push(item);
                if (limit !== undefined && items.length >= limit) break outer;
            }
        }
        return { items, truncated };
    }

    [Symbol.asyncIterator](): AsyncIterator<TItem> {
        return iterAll<PaginatedRequest & Record<string, unknown>, TItem>(
            this.fetcher,
            this.baseRequest,
            this.options,
        );
    }
}

export function paginatedList<TRequest, TItem>(
    fetcher: (request: TRequest) => PromiseLike<readonly TItem[]>,
    baseRequest: Omit<TRequest, "page" | "page-size">,
    options: IterOptions = {},
): PaginatedList<TItem> {
    return new PaginatedList<TItem>(
        fetcher as unknown as (
            request: PaginatedRequest & Record<string, unknown>,
        ) => PromiseLike<readonly TItem[]>,
        baseRequest,
        options,
    );
}
