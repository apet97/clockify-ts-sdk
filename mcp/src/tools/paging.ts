import { policy } from "@apet97/clockify115-sdk/behavior";
import { iterPages, mapPage, readPage } from "@apet97/clockify115-sdk/iter";

const DEFAULT_MAX_PAGES = policy.paging.toolPages;

interface PageMeta {
    workspaceId: string;
    count: number;
    page: number;
    pageSize: number;
    hasMore: boolean;
    lastPageHeader?: boolean;
}

interface CollectPageOptions {
    pageSize?: number;
    maxPages?: number;
    /** A verified name or ID lookup needs every item before it can authorize a write. */
    requireComplete?: boolean;
}

export async function pageWithMeta<T>(
    response: PromiseLike<readonly T[]>,
    opts: { workspaceId: string; page: number; pageSize: number },
): Promise<{ items: readonly T[]; meta: PageMeta }> {
    const { data, lastPageHeader } = await readPage(response);
    const items = pageItems(data);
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

export async function collectPagedList<T>(
    fetchPage: (page: number) => PromiseLike<readonly T[]>,
    opts: CollectPageOptions = {},
): Promise<T[]> {
    const pageSize = opts.pageSize ?? policy.paging.toolCollect;
    const maxPages = opts.maxPages ?? DEFAULT_MAX_PAGES;
    const rows: T[] = [];
    if (!Number.isSafeInteger(maxPages) || maxPages <= 0) {
        throw new RangeError(`collectPagedList: maxPages must be a positive safe integer (got ${maxPages})`);
    }
    const pages = iterPages(
        ({ page }: { page: number }) => mapPage(fetchPage(page), pageItems), {},
        {
            pageSize, maxPages,
            onPartialPage() {
                if (opts.requireComplete) throw new Error("The reference list is incomplete. Check the workspace and retry the lookup.");
            },
            onTruncated() {
                throw new Error(`collectPagedList: maxPages (${maxPages}) was exhausted; refusing to return a partial result`);
            },
        },
    );
    for await (const page of pages) rows.push(...page.items);
    return rows;
}

function pageItems<T>(data: readonly T[]): readonly T[] {
    const received: unknown = data;
    if (!Array.isArray(received)) {
        throw new TypeError("pagination response is not an array");
    }
    return data;
}
