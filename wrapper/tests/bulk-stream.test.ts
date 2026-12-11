import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { mapBoundedStream, type BulkOutcome } from "../bulk.js";

function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function untilAborted(signal: AbortSignal): Promise<never> {
    return new Promise((_, reject) => {
        signal.addEventListener("abort", () => { reject(signal.reason as Error); }, { once: true });
    });
}

async function collect<T, R>(stream: AsyncIterable<BulkOutcome<T, R>>): Promise<BulkOutcome<T, R>[]> {
    const out: BulkOutcome<T, R>[] = [];
    for await (const outcome of stream) out.push(outcome);
    return out;
}

describe("mapBoundedStream", () => {
    it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])("refuses concurrency %s when called", (concurrency) => {
        expect(() => mapBoundedStream([1], async (n) => n, { concurrency })).toThrow(RangeError);
    });

    it("yields outcomes in completion order, each with the index and item it came from", async () => {
        const gates = ["a", "b", "c"].map(() => deferred<void>());
        const stream = mapBoundedStream(["a", "b", "c"], async (item, index) => {
            await gates[index]!.promise;
            return item.toUpperCase();
        }, { concurrency: 3 });
        const run = collect(stream);
        await tick();
        gates[2]!.resolve();
        await tick();
        gates[0]!.resolve();
        await tick();
        gates[1]!.resolve();
        expect(await run).toEqual([
            { status: "fulfilled", index: 2, item: "c", value: "C" },
            { status: "fulfilled", index: 0, item: "a", value: "A" },
            { status: "fulfilled", index: 1, item: "b", value: "B" },
        ]);
    });

    it("reports a rejection and a synchronous throw as rejected outcomes and goes on", async () => {
        const boom = new Error("boom");
        const outcomes = await collect(mapBoundedStream([1, 2, 3], (n) => {
            if (n === 1) throw boom;
            if (n === 2) return Promise.reject(new Error("two"));
            return Promise.resolve(n * 10);
        }, { concurrency: 1 }));
        expect(outcomes).toEqual([
            { status: "rejected", index: 0, item: 1, error: boom },
            { status: "rejected", index: 1, item: 2, error: new Error("two") },
            { status: "fulfilled", index: 2, item: 3, value: 30 },
        ]);
    });

    it("runs at most concurrency items at once and uses every permit", async () => {
        let running = 0;
        let peak = 0;
        const outcomes = await collect(mapBoundedStream(Array.from({ length: 12 }, (_, i) => i), async (n) => {
            running += 1;
            peak = Math.max(peak, running);
            await new Promise((resolve) => setTimeout(resolve, (n * 7) % 4));
            running -= 1;
            return n;
        }, { concurrency: 3 }));
        expect(peak).toBe(3);
        expect(outcomes.map((o) => o.index).sort((x, y) => x - y)).toEqual(Array.from({ length: 12 }, (_, i) => i));
    });

    it("starts no new work while the consumer holds an outcome", async () => {
        let started = 0;
        const stream = mapBoundedStream(Array.from({ length: 50 }, (_, i) => i), async (n) => {
            started += 1;
            return n;
        }, { concurrency: 2 });
        let consumed = 0;
        for await (const _ of stream) {
            consumed += 1;
            for (let i = 0; i < 5; i += 1) await tick();
            expect(started).toBeLessThanOrEqual(consumed + 2);
        }
        expect(consumed).toBe(50);
    });

    it("with stopOnError starts nothing after the first rejection and still yields the items in flight", async () => {
        const gates = new Map<number, ReturnType<typeof deferred<number>>>();
        const started: number[] = [];
        const stream = mapBoundedStream(Array.from({ length: 10 }, (_, i) => i), (n) => {
            started.push(n);
            const gate = deferred<number>();
            gates.set(n, gate);
            return gate.promise;
        }, { concurrency: 3, stopOnError: true });
        const run = collect(stream);
        // With stopOnError the stream waits one event-loop turn before each start while other items run.
        while (started.length < 3) await tick();
        expect(started).toEqual([0, 1, 2]);
        gates.get(1)!.reject(new Error("first"));
        await tick();
        gates.get(0)!.resolve(0);
        gates.get(2)!.resolve(2);
        const outcomes = await run;
        expect(started).toEqual([0, 1, 2]);
        expect(outcomes.map((o) => [o.index, o.status])).toEqual([
            [1, "rejected"],
            [0, "fulfilled"],
            [2, "fulfilled"],
        ]);
    });

    it.each([
        ["rejects at once", async (): Promise<number> => { throw new Error("invalid first item"); }],
        ["returns a rejected promise", (): Promise<number> => Promise.reject(new Error("invalid first item"))],
        ["throws synchronously", (): Promise<number> => { throw new Error("invalid first item"); }],
    ])("with stopOnError starts nothing after an fn that %s", async (_label, fail) => {
        const started: number[] = [];
        const outcomes = await collect(mapBoundedStream([1, 2, 3], (item) => {
            started.push(item);
            return item === 1 ? fail() : Promise.resolve(item);
        }, { stopOnError: true }));
        expect(started).toEqual([1]);
        expect(outcomes).toEqual([{ status: "rejected", index: 0, item: 1, error: new Error("invalid first item") }]);
    });

    it.each([
        ["after one await", async () => { await Promise.resolve(); }],
        ["after two awaits", async () => { await Promise.resolve(); await Promise.resolve(); }],
        ["after ten awaits", async () => { for (let i = 0; i < 10; i += 1) await Promise.resolve(); }],
        ["from a zero-delay timer", () => new Promise<void>((resolve) => { setTimeout(resolve, 0); })],
    ])("with stopOnError starts nothing once an fn has rejected %s", async (_label, pause) => {
        const trace: string[] = [];
        const stream = mapBoundedStream([1, 2, 3], async (item) => {
            trace.push(`start ${item}`);
            if (item !== 1) return item;
            await pause();
            trace.push("reject 1");
            throw new Error("stop");
        }, { stopOnError: true });
        for await (const outcome of stream) trace.push(`yield ${outcome.index} ${outcome.status}`);
        expect(trace).toEqual(["start 1", "reject 1", "yield 0 rejected"]);
    });

    it("starts nothing and throws the reason when the signal is already aborted", async () => {
        const reason = new Error("shutdown");
        let started = 0;
        const stream = mapBoundedStream([1, 2, 3], async (n) => {
            started += 1;
            return n;
        }, { signal: AbortSignal.abort(reason) });
        await expect(collect(stream)).rejects.toBe(reason);
        expect(started).toBe(0);
    });

    it("on abort mid-run aborts the items in flight, yields their outcomes, then throws the reason", async () => {
        const controller = new AbortController();
        const reason = new Error("shutdown");
        const started: number[] = [];
        const sawAbort: number[] = [];
        const stream = mapBoundedStream(Array.from({ length: 10 }, (_, i) => i), async (n, _index, signal) => {
            started.push(n);
            if (n === 0) return n;
            try {
                return await untilAborted(signal);
            } finally {
                if (signal.aborted && signal.reason === reason) sawAbort.push(n);
            }
        }, { concurrency: 3, signal: controller.signal });
        const yielded: BulkOutcome<number, number>[] = [];
        let thrown: unknown;
        try {
            for await (const outcome of stream) {
                yielded.push(outcome);
                if (outcome.index === 0) controller.abort(reason);
            }
        } catch (error) {
            thrown = error;
        }
        expect(thrown).toBe(reason);
        expect(yielded[0]).toEqual({ status: "fulfilled", index: 0, item: 0, value: 0 });
        expect(yielded.slice(1).every((o) => o.status === "rejected" && o.error === reason)).toBe(true);
        expect(yielded.map((o) => o.index).sort((x, y) => x - y)).toEqual([...started].sort((x, y) => x - y));
        expect(sawAbort.sort((x, y) => x - y)).toEqual(started.filter((n) => n !== 0).sort((x, y) => x - y));
        expect(sawAbort.length).toBeGreaterThan(0);
        expect(started.length).toBeLessThan(10);
    });

    it("when the consumer breaks, aborts the items in flight, waits for them and closes the input", async () => {
        let running = 0;
        let closed = false;
        const input = {
            [Symbol.iterator]() {
                let i = 0;
                return {
                    next: () => ({ done: false as const, value: i++ }),
                    return: () => {
                        closed = true;
                        return { done: true as const, value: undefined };
                    },
                };
            },
        };
        const stream = mapBoundedStream(input, async (n, _index, signal) => {
            running += 1;
            try {
                if (n !== 0) await untilAborted(signal).catch(() => undefined);
                await tick();
                return n;
            } finally {
                running -= 1;
            }
        }, { concurrency: 4 });
        for await (const outcome of stream) {
            expect(outcome.index).toBe(0);
            break;
        }
        expect(running).toBe(0);
        expect(closed).toBe(true);
    });

    it("aborts the signal of an item whose fn aborts the batch before returning, yields it, then throws", async () => {
        const controller = new AbortController();
        const reason = new Error("stop");
        let sawAbort: boolean | undefined;
        const outcomes: BulkOutcome<number, never>[] = [];
        let thrown: unknown;
        const run = (async () => {
            try {
                for await (const outcome of mapBoundedStream([1], async (_n, _index, signal) => {
                    controller.abort(reason);
                    sawAbort = signal.aborted;
                    signal.throwIfAborted();
                    return await untilAborted(signal);
                }, { signal: controller.signal })) outcomes.push(outcome);
            } catch (error) {
                thrown = error;
            }
        })();
        await Promise.race([run, new Promise((resolve) => setTimeout(resolve, 200))]);
        expect(sawAbort).toBe(true);
        expect(outcomes).toEqual([{ status: "rejected", index: 0, item: 1, error: reason }]);
        expect(thrown).toBe(reason);
    });

    it.each([
        ["throws", (): never => { throw new Error("close failed"); }],
        ["rejects", (): Promise<never> => Promise.reject(new Error("close failed"))],
    ])("throws the abort reason, not the error, when the input's return() %s", async (_label, close) => {
        const controller = new AbortController();
        const reason = new Error("shutdown");
        let closeCalls = 0;
        const input = {
            [Symbol.iterator]() {
                return {
                    next: () => ({ done: false as const, value: 1 }),
                    return: () => {
                        closeCalls += 1;
                        return close();
                    },
                };
            },
        } as unknown as Iterable<number>;
        const stream = mapBoundedStream(input, async (n) => n, { concurrency: 1, signal: controller.signal });
        await stream.next();
        controller.abort(reason);
        await expect(stream.next()).rejects.toBe(reason);
        expect(closeCalls).toBe(1);
    });

    it("when the consumer breaks, drops the outcomes it buffered for work that already finished", async () => {
        const gate = deferred<void>();
        const finished: number[] = [];
        const stream = mapBoundedStream([0, 1, 2], async (n) => {
            await gate.promise;
            finished.push(n);
            return n;
        }, { concurrency: 3 });
        const first = stream.next();
        await tick();
        gate.resolve();
        expect((await first).value).toMatchObject({ index: 0 });
        await stream.return();
        expect(finished).toEqual([0, 1, 2]);
    });

    it("ends on abort without waiting for a slow input, and never starts the item that arrives later", async () => {
        const controller = new AbortController();
        const reason = new Error("shutdown");
        const gate = deferred<void>();
        const started: number[] = [];
        async function* input() {
            yield 0;
            await gate.promise;
            yield 1;
        }
        const yielded: number[] = [];
        let thrown: unknown;
        try {
            for await (const outcome of mapBoundedStream(input(), async (n) => {
                started.push(n);
                return n;
            }, { signal: controller.signal })) {
                yielded.push(outcome.index);
                controller.abort(reason);
            }
        } catch (error) {
            thrown = error;
        }
        expect(thrown).toBe(reason);
        gate.resolve();
        await tick();
        expect(yielded).toEqual([0]);
        expect(started).toEqual([0]);
    });

    it.each([false, true])("after the consumer breaks, never starts the item a slow input delivers later (stopOnError %s)", async (stopOnError) => {
        const gate = deferred<void>();
        const started: number[] = [];
        async function* input() {
            yield 0;
            await gate.promise;
            yield 1;
        }
        for await (const outcome of mapBoundedStream(input(), async (n) => {
            started.push(n);
            return n;
        }, { stopOnError })) {
            expect(outcome.index).toBe(0);
            break;
        }
        gate.resolve();
        await tick();
        expect(started).toEqual([0]);
    });

    it.each([false, true])("when the consumer breaks, waits for the input's return() and throws its error (stopOnError %s)", async (stopOnError) => {
        // Item 1 is yielded while item 0 runs, and with stopOnError the next item is pulled and waits its turn.
        const trace: string[] = [];
        async function* input() {
            try {
                for (const n of [0, 1, 2, 3]) yield n;
            } finally {
                await tick();
                trace.push("input closed");
                throw new Error("close failed");
            }
        }
        try {
            for await (const outcome of mapBoundedStream(input(), (n, _index, signal) => (n === 0 ? untilAborted(signal) : Promise.resolve(n)), {
                concurrency: 3,
                stopOnError,
            })) {
                trace.push(`yield ${outcome.index} ${outcome.status}`);
                break;
            }
        } catch (error) {
            trace.push(`threw ${(error as Error).message}`);
        }
        trace.push("loop exited");
        expect(trace).toEqual(["yield 1 fulfilled", "input closed", "threw close failed", "loop exited"]);
    });

    it("yields the outcomes of the items it started, then throws what the input threw", async () => {
        const broken = new Error("input failed");
        const started: number[] = [];
        async function* input() {
            yield 0;
            yield 1;
            await tick();
            throw broken;
        }
        const yielded: number[] = [];
        let thrown: unknown;
        try {
            for await (const outcome of mapBoundedStream(input(), async (n) => {
                started.push(n);
                await tick();
                return n;
            }, { concurrency: 4 })) {
                yielded.push(outcome.index);
            }
        } catch (error) {
            thrown = error;
        }
        expect(thrown).toBe(broken);
        expect(started).toEqual([0, 1]);
        expect(yielded.sort()).toEqual([0, 1]);
    });

    it("reads an endless input only as far as the consumer goes", async () => {
        let started = 0;
        let finished = false;
        function* naturals() {
            try {
                for (let n = 0; ; n += 1) yield n;
            } finally {
                finished = true;
            }
        }
        let consumed = 0;
        for await (const outcome of mapBoundedStream(naturals(), async (n) => {
            started += 1;
            await tick();
            return n;
        }, { concurrency: 4 })) {
            consumed += 1;
            expect(outcome).toMatchObject({ status: "fulfilled", value: outcome.item });
            expect(started).toBeLessThanOrEqual(consumed + 4);
            if (consumed === 25) break;
        }
        expect(started).toBeLessThanOrEqual(25 + 4);
        expect(finished).toBe(true);
    });

    it("keeps every promise of the contract under any settle order (property)", async () => {
        await fc.assert(
            fc.asyncProperty(
                fc.integer({ min: 0, max: 12 }),
                fc.integer({ min: 1, max: 4 }),
                fc.array(fc.boolean(), { minLength: 12, maxLength: 12 }),
                fc.array(fc.nat(), { minLength: 40, maxLength: 40 }),
                fc.boolean(),
                async (n, concurrency, fails, picks, stopOnError) => {
                    const items = Array.from({ length: n }, (_, i) => ({ i }));
                    const errors = items.map((_, i) => new Error(`e${i}`));
                    const pending = new Map<number, ReturnType<typeof deferred<string>>>();
                    const log: string[] = [];
                    const started: number[] = [];
                    const outcomes: BulkOutcome<{ i: number }, string>[] = [];
                    let finished = false;
                    let overBudget = false;
                    const run = (async () => {
                        const stream = mapBoundedStream(items, (_item, index) => {
                            started.push(index);
                            log.push(`start ${index}`);
                            if (pending.size + 1 > concurrency || started.length - outcomes.length > concurrency) overBudget = true;
                            const gate = deferred<string>();
                            pending.set(index, gate);
                            return gate.promise;
                        }, { concurrency, stopOnError });
                        for await (const outcome of stream) outcomes.push(outcome);
                        finished = true;
                    })();
                    for (let step = 0; !finished; step += 1) {
                        await tick();
                        if (finished) break;
                        if (pending.size === 0) throw new Error("the stream stalled with nothing in flight");
                        const [index, gate] = [...pending][picks[step % picks.length]! % pending.size]!;
                        pending.delete(index);
                        log.push(`settle ${index} ${fails[index] ? "rejected" : "fulfilled"}`);
                        if (fails[index]) gate.reject(errors[index]);
                        else gate.resolve(`v${index}`);
                    }
                    await run;
                    expect(overBudget).toBe(false);
                    for (const outcome of outcomes) {
                        expect(outcome.item).toBe(items[outcome.index]);
                        if (outcome.status === "fulfilled") expect(outcome.value).toBe(`v${outcome.index}`);
                        else expect(outcome.error).toBe(errors[outcome.index]);
                    }
                    const yielded = outcomes.map((o) => o.index).sort((x, y) => x - y);
                    expect(yielded).toEqual([...started].sort((x, y) => x - y));
                    const firstRejection = log.findIndex((line) => line.endsWith("rejected"));
                    if (stopOnError && firstRejection !== -1) {
                        expect(log.slice(firstRejection).some((line) => line.startsWith("start"))).toBe(false);
                    } else {
                        expect(yielded).toEqual(items.map((_, i) => i));
                    }
                },
            ),
            { numRuns: 150 },
        );
    });
});
