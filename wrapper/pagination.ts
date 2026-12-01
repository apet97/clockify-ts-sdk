import { iterAll } from "./iter.js";

export interface PaginateOptions {
    pageSize?: number;
    maxPages?: number;
    startPage?: number;
}

/**
 * Yields every record returned by `fetchPage`, walking pages until
 * `fetchPage` returns fewer than `pageSize` items (the live API's
 * "last page" signal) or `maxPages` pages have been walked.
 *
 * For the higher-level API that operates directly on bound SDK
 * methods (no `(page, pageSize) => ...` wrapper) see {@link iterAll}
 * and {@link iterPages} in `clockify-sdk-ts-115/iter`.
 *
 * @example
 * ```ts
 * for await (const project of paginate(
 *   (page, pageSize) =>
 *     client.projects.list({ workspaceId, page, "page-size": pageSize }),
 *   { pageSize: 50 },
 * )) {
 *   console.log(project.name);
 * }
 * ```
 *
 * @throws RangeError if `pageSize`, `maxPages`, or `startPage` is not a
 *   positive integer. Errors thrown by `fetchPage` propagate unchanged.
 */
export async function* paginate<T>(
    fetchPage: (page: number, pageSize: number) => Promise<readonly T[]>,
    options: PaginateOptions = {},
): AsyncGenerator<T, void, void> {
    yield* iterAll<{ page?: number; "page-size"?: number }, T>(
        (req) => fetchPage(req.page ?? 1, req["page-size"] ?? 50),
        {},
        options,
    );
}
