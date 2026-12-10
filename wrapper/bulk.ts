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

/** 0: no pull runs. 1: the input's next() is pending. 2: next() has answered and the pull still holds what it read. */
type PullState = 0 | 1 | 2;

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

    await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => worker()));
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

async function* streamBounded<T, R>(
    items: Iterable<T> | AsyncIterable<T>,
    fn: (item: T, index: number, signal: AbortSignal) => Promise<R>,
    concurrency: number,
    signal: AbortSignal | undefined,
    stopOnError: boolean,
): AsyncGenerator<BulkOutcome<T, R>, void, undefined> {
    const iterator: Iterator<T> | AsyncIterator<T> = typeof (items as Partial<AsyncIterable<T>>)[Symbol.asyncIterator] === "function"
        ? (items as AsyncIterable<T>)[Symbol.asyncIterator]()
        : (items as Iterable<T>)[Symbol.iterator]();
    const ready: BulkOutcome<T, R>[] = [];
    const inflight = new Set<AbortController>();
    let failure = undefined as { error: unknown } | undefined;
    let stopped = false as boolean;
    let exhausted = false as boolean;
    let pulling = 0 as PullState;
    let nextIndex = 0;
    let wake = (): void => undefined;
    const sleep = (): Promise<void> => new Promise<void>((resolve) => {
        wake = resolve;
    });
    const halted = (): boolean => failure !== undefined || stopped || exhausted;

    const start = (item: T, index: number): void => {
        const controller = new AbortController();
        const settle = (outcome: BulkOutcome<T, R>): void => {
            inflight.delete(controller);
            ready.push(outcome);
            if (outcome.status === "rejected" && stopOnError) stopped = true;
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
        pulling = 1;
        try {
            const step = await iterator.next();
            pulling = 2;
            if (step.done === true) exhausted = true;
            else {
                if (stopOnError && inflight.size > 0) await new Promise((resolve) => setTimeout(resolve));
                if (!halted()) start(step.value, nextIndex++);
            }
        } catch (error) {
            exhausted = true;
            failure ??= { error };
        }
        pulling = 0;
        wake();
    };
    const onAbort = (): void => {
        const reason: unknown = signal?.reason;
        failure ??= { error: reason };
        for (const controller of inflight) controller.abort(reason);
        wake();
    };

    if (signal?.aborted === true) onAbort();
    else signal?.addEventListener("abort", onAbort, { once: true });
    try {
        for (;;) {
            if (!pulling && !halted() && inflight.size + ready.length < concurrency) void pull();
            const outcome = ready.shift();
            if (outcome !== undefined) {
                yield outcome;
                continue;
            }
            if (inflight.size === 0 && (!pulling || halted())) break;
            await sleep();
        }
        if (failure !== undefined) throw failure.error;
    } finally {
        stopped = true;
        signal?.removeEventListener("abort", onAbort);
        for (const controller of inflight) controller.abort();
        while (inflight.size > 0) await sleep();
        if (!exhausted) {
            const closing = (async () => iterator.return?.())();
            const quiet = closing.catch(() => undefined);
            if (pulling !== 1) await (failure === undefined ? closing : quiet);
        }
    }
}
