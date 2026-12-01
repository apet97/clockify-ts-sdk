/**
 * Bounded-parallel bulk helpers. Pure and dependency-injected (no client
 * coupling, no network) so it's fixture-testable — the same shape as `ensure`.
 *
 * `mapBounded` runs `fn` over `items` with a capped number of in-flight calls,
 * collecting per-item failures (so one bad item doesn't tank the run) unless
 * `continueOnError` is false. The caller injects the real operation — e.g.
 * `client.projects.update({ ..., archived: true })` for archiving (the
 * dedicated `projects.archive` route is dead/404 on the live API).
 */

export interface MapBoundedOptions {
    concurrency?: number;
    continueOnError?: boolean;
}

export interface BulkFailure<T> {
    item: T;
    error: unknown;
    index: number;
}

export interface BulkResult<T, R> {
    ok: R[];
    failures: BulkFailure<T>[];
}

export async function mapBounded<T, R>(
    items: readonly T[],
    fn: (item: T, index: number) => Promise<R>,
    opts: MapBoundedOptions = {},
): Promise<BulkResult<T, R>> {
    const concurrency = opts.concurrency ?? 4;
    if (!Number.isInteger(concurrency) || concurrency <= 0) {
        throw new RangeError("concurrency must be a positive finite integer");
    }
    const continueOnError = opts.continueOnError ?? true;
    const ok: R[] = [];
    const failures: BulkFailure<T>[] = [];
    let cursor = 0;
    const state: { first?: { error: unknown } } = {};

    async function worker(): Promise<void> {
        while (cursor < items.length) {
            if (state.first) return;
            const index = cursor;
            cursor += 1;
            const item = items[index]!;
            try {
                ok.push(await fn(item, index));
            } catch (error) {
                if (!continueOnError) {
                    state.first ??= { error };
                    return;
                }
                failures.push({ item, error, index });
            }
        }
    }

    const poolSize = Math.min(concurrency, items.length);
    await Promise.all(Array.from({ length: poolSize }, () => worker()));
    if (state.first) {
        const { error } = state.first;
        throw error instanceof Error
            ? error
            : new Error("Bulk operation rejected", { cause: error });
    }
    return { ok, failures };
}
