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

export type BulkOutcome<T, R> =
    | { status: "fulfilled"; index: number; item: T; value: R }
    | { status: "rejected"; index: number; item: T; error: unknown };

export interface MapBoundedStreamOptions {
    concurrency?: number;
    signal?: AbortSignal;
    stopOnError?: boolean;
}

function positiveConcurrency(concurrency = 4): number {
    if (!Number.isInteger(concurrency) || concurrency <= 0) {
        throw new RangeError("concurrency must be a positive finite integer");
    }
    return concurrency;
}

export async function mapBounded<T, R>(
    items: readonly T[],
    fn: (item: T, index: number) => Promise<R>,
    opts: MapBoundedOptions = {},
): Promise<BulkResult<T, R>> {
    const concurrency = positiveConcurrency(opts.concurrency ?? 4);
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

export function mapBoundedStream<T, R>(
    items: Iterable<T> | AsyncIterable<T>,
    fn: (item: T, index: number, signal: AbortSignal) => Promise<R>,
    options: MapBoundedStreamOptions = {},
): AsyncGenerator<BulkOutcome<T, R>, void, undefined> {
    return streamBounded(items, fn, positiveConcurrency(options.concurrency), options.signal, options.stopOnError ?? false);
}

function isAsyncIterable<T>(items: Iterable<T> | AsyncIterable<T>): items is AsyncIterable<T> {
    return typeof (items as Partial<AsyncIterable<T>>)[Symbol.asyncIterator] === "function";
}

async function* streamBounded<T, R>(
    items: Iterable<T> | AsyncIterable<T>,
    fn: (item: T, index: number, signal: AbortSignal) => Promise<R>,
    concurrency: number,
    signal: AbortSignal | undefined,
    stopOnError: boolean,
): AsyncGenerator<BulkOutcome<T, R>, void, undefined> {
    const iterator: Iterator<T> | AsyncIterator<T> = isAsyncIterable(items)
        ? items[Symbol.asyncIterator]()
        : items[Symbol.iterator]();
    const ready: BulkOutcome<T, R>[] = [];
    const inflight = new Set<AbortController>();
    const state: { failure?: { error: unknown }; stopped: boolean; exhausted: boolean; pulling: boolean } = {
        stopped: false,
        exhausted: false,
        pulling: false,
    };
    let nextIndex = 0;
    let wake = (): void => undefined;
    const sleep = (): Promise<void> => new Promise<void>((resolve) => {
        wake = resolve;
    });
    const halted = (): boolean => state.failure !== undefined || state.stopped || state.exhausted;

    const start = (item: T, index: number): void => {
        const controller = new AbortController();
        const settle = (outcome: BulkOutcome<T, R>): void => {
            inflight.delete(controller);
            ready.push(outcome);
            if (outcome.status === "rejected" && stopOnError) state.stopped = true;
            wake();
        };
        const fail = (error: unknown): void => {
            settle({ status: "rejected", index, item, error });
        };
        inflight.add(controller);
        try {
            Promise.resolve(fn(item, index, controller.signal)).then((value) => {
                settle({ status: "fulfilled", index, item, value });
            }, fail);
        } catch (error) {
            fail(error);
        }
    };
    const pull = async (): Promise<void> => {
        state.pulling = true;
        try {
            const step = await iterator.next();
            if (step.done === true) state.exhausted = true;
            else if (!halted()) start(step.value, nextIndex++);
        } catch (error) {
            state.exhausted = true;
            state.failure ??= { error };
        }
        state.pulling = false;
        wake();
    };
    const onAbort = (): void => {
        const reason: unknown = signal?.reason;
        state.failure ??= { error: reason };
        for (const controller of inflight) controller.abort(reason);
        wake();
    };

    if (signal?.aborted === true) onAbort();
    else signal?.addEventListener("abort", onAbort, { once: true });
    try {
        for (;;) {
            if (!state.pulling && !halted() && inflight.size + ready.length < concurrency) void pull();
            const outcome = ready.shift();
            if (outcome !== undefined) {
                yield outcome;
                continue;
            }
            if (inflight.size === 0 && (!state.pulling || halted())) break;
            await sleep();
        }
        if (state.failure !== undefined) throw state.failure.error;
    } finally {
        state.stopped = true;
        signal?.removeEventListener("abort", onAbort);
        for (const controller of inflight) controller.abort();
        while (inflight.size > 0) await sleep();
        if (!state.exhausted) {
            const closing = (async () => iterator.return?.())();
            const quiet = closing.catch(() => undefined);
            if (!state.pulling) await (state.failure === undefined ? closing : quiet);
        }
    }
}
