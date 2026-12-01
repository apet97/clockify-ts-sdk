import { iterAll } from "./iter.js";

export interface PaginateOptions {
    pageSize?: number;
    maxPages?: number;
    startPage?: number;
}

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
