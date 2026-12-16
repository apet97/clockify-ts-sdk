import { assertNever } from "./internal/assert-never.js";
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
    /** Set if the item limit stopped the walk before the end of the list was confirmed. */
    limited?: true;
}

type ListSource<T> = [
    fetcher: PageFetcher<PaginatedRequest & Record<string, unknown>, T>,
    baseRequest: Record<string, unknown>,
    options: IterOptions,
];

function collectionResult<T>(items: T[], status: "complete" | "truncated" | "limited"): PaginatedListCollectResult<T> {
    switch (status) {
        case "complete": return { items, truncated: false };
        case "truncated": return { items, truncated: true };
        case "limited": return { items, truncated: false, limited: true };
        default: return assertNever(status);
    }
}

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
        if (limit === 0) return collectionResult(items, "limited");
        for await (const { items: rows, hasNextPage } of this.pages()) {
            for (const [index, item] of rows.entries()) {
                items.push(item);
                if (items.length === limit && (hasNextPage || index + 1 < rows.length)) {
                    return collectionResult(items, "limited");
                }
            }
            if (!hasNextPage) return collectionResult(items, "complete");
        }
        return collectionResult(items, "truncated");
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
