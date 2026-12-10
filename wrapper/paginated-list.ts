import { iterAll, iterPages, type IterOptions, type PageEnvelope, type PaginatedRequest } from "./iter.js";

export interface PaginatedListToArrayOptions {
    limit?: number;
}

export interface PaginatedListCollectOptions {
    limit?: number;
}

export interface PaginatedListCollectResult<TItem> {
    items: TItem[];
    /** A page limit (`maxPages`) stopped the walk while more pages were available. */
    truncated: boolean;
    /** The caller's `limit` stopped the walk; more items may exist. Unset when every item up to the limit was read. */
    limited?: true;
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

    async collect(options: PaginatedListCollectOptions = {}): Promise<PaginatedListCollectResult<TItem>> {
        const limit = options.limit;
        if (limit !== undefined && (!Number.isInteger(limit) || limit < 0)) {
            throw new RangeError("limit must be a non-negative finite integer");
        }
        if (limit === 0) return { items: [], truncated: false, limited: true };

        let truncated = false;
        let limited = false;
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
            for (const [index, item] of page.items.entries()) {
                items.push(item);
                if (limit !== undefined && items.length >= limit) {
                    // At the last item of the last page nothing was left unread.
                    limited = page.hasNextPage || index < page.items.length - 1;
                    break outer;
                }
            }
        }
        return limited ? { items, truncated, limited: true } : { items, truncated };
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
