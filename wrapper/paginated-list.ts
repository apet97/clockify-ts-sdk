import type { PageFetcher } from "./internal/response-page.js";
import { iterAll, iterPages, type IterOptions, type PageEnvelope, type PaginatedRequest } from "./iter.js";

export interface PaginatedListToArrayOptions {
    limit?: number;
}

export type PaginatedListCollectOptions = PaginatedListToArrayOptions;

export interface PaginatedListCollectResult<TItem> {
    items: TItem[];
    /** A page limit (`maxPages`) stopped the walk while more pages were available. */
    truncated: boolean;
    /** Set if a page was partial, short or oversized, so rows may be missing. See `IterOptions.onPartialPage`. */
    partial?: true;
    /** Set if the item limit stopped the walk before the end of the list was confirmed. */
    limited?: true;
}

type ListSource<T> = [
    fetcher: PageFetcher<PaginatedRequest & Record<string, unknown>, T>,
    baseRequest: Record<string, unknown>,
    options: IterOptions,
];

export class PaginatedList<TItem> implements AsyncIterable<TItem> {
    private readonly source: ListSource<TItem>;

    constructor(...source: ListSource<TItem>) {
        this.source = source;
    }

    pages(): AsyncGenerator<PageEnvelope<TItem>, void, void> {
        return iterPages(...this.source);
    }

    async toArray(options?: PaginatedListToArrayOptions): Promise<TItem[]> {
        return (await this.collect(options)).items;
    }

    async collect({ limit }: PaginatedListCollectOptions = {}): Promise<PaginatedListCollectResult<TItem>> {
        if (limit !== undefined && (!Number.isInteger(limit) || limit < 0)) {
            throw new RangeError("limit must be a non-negative finite integer");
        }
        const items: TItem[] = [];
        const [fetcher, baseRequest, options] = this.source;
        let partial = false;
        const result = (truncated: boolean, limited?: true) =>
            ({ items, truncated, ...(partial && { partial }), ...(limited && { limited }) });
        const pages = iterPages(fetcher, baseRequest, {
            ...options,
            onPartialPage(info) {
                partial = true;
                options.onPartialPage?.(info);
            },
        });
        if (limit === 0) return result(false, true);
        for await (const { items: rows, hasNextPage } of pages) {
            for (const [index, item] of rows.entries()) {
                items.push(item);
                if (items.length === limit && (hasNextPage || index + 1 < rows.length)) {
                    return result(false, true);
                }
            }
            if (!hasNextPage) return result(false);
        }
        return result(true);
    }

    [Symbol.asyncIterator](): AsyncIterator<TItem> {
        return iterAll(...this.source);
    }
}

export function paginatedList<TRequest, TItem>(
    fetcher: PageFetcher<TRequest, TItem>,
    baseRequest: Omit<TRequest, "page" | "page-size">,
    options: IterOptions = {},
): PaginatedList<TItem> {
    return new PaginatedList<TItem>(fetcher as ListSource<TItem>[0], baseRequest, options);
}
