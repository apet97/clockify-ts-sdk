import { describe, expect, it } from "vitest";

import { mapBounded } from "../bulk.js";

describe("mapBounded", () => {
    it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
        "rejects invalid concurrency %s",
        async (concurrency) => {
            await expect(mapBounded([1], async (n) => n, { concurrency })).rejects.toThrow(
                /concurrency.*positive finite integer/i,
            );
        },
    );
    it.each([null, undefined])("runs at the default concurrency of 4 when concurrency is %s", async (concurrency) => {
        let running = 0;
        let peak = 0;
        const result = await mapBounded(Array.from({ length: 10 }, (_, i) => i), async (n) => {
            running += 1;
            peak = Math.max(peak, running);
            await new Promise((resolve) => setTimeout(resolve, 1));
            running -= 1;
            return n;
        }, { concurrency: concurrency as unknown as number });
        expect(result.ok.sort((a, b) => a - b)).toEqual(Array.from({ length: 10 }, (_, i) => i));
        expect(result.failures).toEqual([]);
        expect(peak).toBe(4);
    });
    it("collects every success when all items succeed (continueOnError default)", async () => {
        const { ok, failures } = await mapBounded([1, 2, 3, 4], async (n) => n * 2);
        expect([...ok].sort((a, b) => a - b)).toEqual([2, 4, 6, 8]);
        expect(failures).toEqual([]);
    });

    it("partitions failures with item + index and keeps going", async () => {
        const { ok, failures } = await mapBounded([1, 2, 3], async (n) => {
            if (n === 2) throw new Error("boom");
            return n;
        });
        expect([...ok].sort((a, b) => a - b)).toEqual([1, 3]);
        expect(failures).toHaveLength(1);
        expect(failures[0]!.item).toBe(2);
        expect(failures[0]!.index).toBe(1);
        expect((failures[0]!.error as Error).message).toBe("boom");
    });

    it("rejects on the first failure when continueOnError is false", async () => {
        await expect(
            mapBounded(
                [1, 2, 3],
                async (n) => {
                    if (n === 2) throw new Error("stop");
                    return n;
                },
                { continueOnError: false },
            ),
        ).rejects.toThrow("stop");
    });

    it("rejects even when the failure reason is undefined (continueOnError false)", async () => {
        await expect(
            mapBounded(
                [1, 2, 3],
                async (x) => {
                    // eslint-disable-next-line @typescript-eslint/only-throw-error -- the nullish rejection reason IS the case under test
                    if (x === 2) throw undefined;
                    return x * 10;
                },
                { continueOnError: false, concurrency: 1 },
            ),
        ).rejects.toThrow("Bulk operation rejected");
    });

    it("preserves a non-Error rejection reason as the thrown error's cause", async () => {
        const reason = { code: "clockify_upstream", detail: "the real reason" };
        await expect(
            mapBounded(
                [1, 2, 3],
                async (x) => {
                    // eslint-disable-next-line @typescript-eslint/only-throw-error -- the non-Error rejection reason IS the case under test
                    if (x === 2) throw reason;
                    return x;
                },
                { continueOnError: false, concurrency: 1 },
            ),
        ).rejects.toMatchObject({ message: "Bulk operation rejected", cause: reason });
    });

    it("stops dispatching new work across sibling workers once a sibling fails (fail-fast)", async () => {
        const items = Array.from({ length: 40 }, (_, i) => i);
        let started = 0;
        await expect(
            mapBounded(
                items,
                async (n) => {
                    started += 1;
                    if (n === 0) throw new Error("first");
                    await new Promise((resolve) => setTimeout(resolve, 1));
                    return n;
                },
                { continueOnError: false, concurrency: 4 },
            ),
        ).rejects.toThrow("first");
        let prev = -1;
        for (let i = 0; i < 200 && started !== prev; i += 1) {
            prev = started;
            await new Promise((resolve) => setTimeout(resolve, 5));
        }
        expect(started).toBeLessThanOrEqual(4);
        expect(started).toBeLessThan(items.length);
    });

    it("never exceeds the concurrency bound", async () => {
        let inFlight = 0;
        let peak = 0;
        await mapBounded(
            [1, 2, 3, 4, 5, 6, 7, 8],
            async (n) => {
                inFlight += 1;
                peak = Math.max(peak, inFlight);
                await new Promise((resolve) => setTimeout(resolve, 5));
                inFlight -= 1;
                return n;
            },
            { concurrency: 2 },
        );
        expect(peak).toBeLessThanOrEqual(2);
    });
});
