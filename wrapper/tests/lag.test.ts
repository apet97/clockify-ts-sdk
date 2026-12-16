import { afterEach, describe, expect, it, vi } from "vitest";

import {
    ABSENCE_CONFIRM_MS,
    createClockifyLag,
    DELETED_CONFIRM_MS,
    FINAL_CHECK_SETTLE_MS,
    NEW_ENTRY_SETTLE_MS,
    NOT_FOUND_PAUSE_MS,
    NOT_FOUND_REPEATS,
    RATE_READS,
    RATE_RECHECK_MS,
    RATES_SETTLE_MS,
    UNCERTAIN_CREATE_SETTLE_MS,
} from "../lag.js";
import { ClockifyApiError } from "../src/errors/index.js";
import type { ReadbackOutcome } from "../write-outcome.js";

const notFound = new ClockifyApiError({ statusCode: 404 });
const notInWorkspace = new ClockifyApiError({
    statusCode: 400,
    body: { code: 501, message: "Client doesn't belong to Workspace" },
});
const failed = new ClockifyApiError({ statusCode: 503 });

function recording(scale = 1) {
    const waits: number[] = [];
    const lag = createClockifyLag({ scale, sleep: async (ms) => { waits.push(ms); } });
    return { waits, lag };
}

afterEach(() => {
    vi.useRealTimers();
});

describe("scaled Clockify waits", () => {
    it("keeps the recorded durations and repeat counts", () => {
        expect([NOT_FOUND_PAUSE_MS, NOT_FOUND_REPEATS, NEW_ENTRY_SETTLE_MS, RATE_RECHECK_MS]).toEqual([1000, 4, 1000, 2000]);
        expect([UNCERTAIN_CREATE_SETTLE_MS, ABSENCE_CONFIRM_MS, FINAL_CHECK_SETTLE_MS, DELETED_CONFIRM_MS])
            .toEqual([5000, 30000, 30000, 10000]);
        expect([RATES_SETTLE_MS, RATE_READS]).toEqual([1000, 5]);
    });

    it.each([-0.01, Infinity, -Infinity, NaN])("rejects invalid scale %s", (scale) => {
        expect(() => createClockifyLag({ scale })).toThrow(RangeError);
    });

    it("subtracts real elapsed time after scaling and never sleeps for a past deadline", async () => {
        vi.useFakeTimers({ now: 40_000 });
        const { waits, lag } = recording(0.5);
        await lag.pauseSince(35_000, FINAL_CHECK_SETTLE_MS);
        await lag.pauseSince(new Date(37_500), DELETED_CONFIRM_MS);
        await lag.pauseSince(25_000, FINAL_CHECK_SETTLE_MS);
        await lag.pauseSince(10_000, FINAL_CHECK_SETTLE_MS);
        expect(waits).toEqual([10_000, 2_500]);
    });

    it("caps a scaled wait at the largest supported timer delay", async () => {
        const { waits, lag } = recording(Number.MAX_VALUE);
        await lag.pause(RATE_RECHECK_MS);
        expect(waits).toEqual([2 ** 31 - 1]);
    });

    it("rejects invalid durations and timestamps", async () => {
        const { waits, lag } = recording();
        await expect(lag.pause(-1)).rejects.toThrow(RangeError);
        await expect(lag.pause(Infinity)).rejects.toThrow(RangeError);
        await expect(lag.pauseSince(new Date(NaN), 500)).rejects.toThrow(RangeError);
        expect(waits).toEqual([]);
    });

    it("zero scale skips all sleeps without reducing the number of reads", async () => {
        const { waits, lag } = recording(0);
        await lag.pause(UNCERTAIN_CREATE_SETTLE_MS);
        await lag.pauseSince(Date.now() + 5000, FINAL_CHECK_SETTLE_MS);
        const read = vi.fn().mockRejectedValue(notFound);
        await expect(lag.readCreatedEntry(read)).rejects.toBe(notFound);
        expect(read).toHaveBeenCalledTimes(1 + NOT_FOUND_REPEATS);
        expect(waits).toEqual([]);
    });
});

describe("visibility after a write", () => {
    it("backs off on a 404 and stops as soon as the record appears", async () => {
        const { waits, lag } = recording(0.1);
        const read = vi.fn().mockRejectedValueOnce(notFound).mockRejectedValueOnce(notFound).mockResolvedValueOnce("record");
        await expect(lag.retryNotFound(read)).resolves.toBe("record");
        expect(waits).toEqual([100, 200]);
        expect(read).toHaveBeenCalledTimes(3);
    });

    it.each([notFound, notInWorkspace])("returns the last %s after four repeats", async (error) => {
        const { waits, lag } = recording();
        const last = new ClockifyApiError({ statusCode: error.statusCode, body: error.body });
        const read = vi.fn(async () => {
            throw waits.length === NOT_FOUND_REPEATS ? last : error;
        });
        await expect(lag.readJustCreated(read)).rejects.toBe(last);
        expect(waits).toEqual([1000, 2000, 4000, 8000]);
        expect(read).toHaveBeenCalledTimes(5);
    });

    it("retries the transient workspace 400 only for a record just created", async () => {
        const { waits, lag } = recording();
        const read = vi.fn().mockRejectedValueOnce(notInWorkspace).mockResolvedValueOnce("now visible");
        await expect(lag.readJustCreated(read)).resolves.toBe("now visible");
        expect(waits).toEqual([1000]);
        await expect(lag.retryNotFound(async () => { throw notInWorkspace; })).rejects.toBe(notInWorkspace);
        expect(waits).toEqual([1000]);
    });

    it.each([
        new ClockifyApiError({ statusCode: 400, body: { message: "Task doesn't belong to Project" } }),
        new ClockifyApiError({ statusCode: 400, body: { message: "Client doesn't exist" } }),
        new ClockifyApiError({ statusCode: 403, body: notInWorkspace.body }),
        failed,
        new TypeError("invalid response"),
    ])("propagates a different read failure immediately (%s)", async (error) => {
        const { waits, lag } = recording();
        const read = vi.fn().mockRejectedValue(error);
        await expect(lag.readJustCreated(read)).rejects.toBe(error);
        expect(read).toHaveBeenCalledOnce();
        expect(waits).toEqual([]);
    });

    it("settles before the first by-ID read and then retries only 404", async () => {
        const { waits, lag } = recording();
        const read = vi.fn(async () => {
            expect(waits.at(-1)).toBe(NEW_ENTRY_SETTLE_MS);
            if (waits.length === 1) throw notFound;
            throw notInWorkspace;
        });
        await expect(lag.readCreatedEntry(read)).rejects.toBe(notInWorkspace);
        expect(waits).toEqual([1000, 1000]);
        expect(read).toHaveBeenCalledTimes(2);
    });
});

describe("readback confirmation", () => {
    const absent = { status: "absent" } as const;
    const found = { status: "found", value: "id" } as const;
    const unreadable = { status: "unreadable", reason: "page limit", error: failed } as const;
    const search = () => vi.fn<() => Promise<ReadbackOutcome<string>>>();

    it.each([found, unreadable])("stops on a first $status result", async (first) => {
        const { waits, lag } = recording();
        const read = search().mockResolvedValue(first);
        await expect(lag.confirmedAbsent(read)).resolves.toBe(first);
        expect(read).toHaveBeenCalledOnce();
        expect(waits).toEqual([]);
    });

    it.each([absent, found, unreadable])("uses the second result ($status) after an empty first search", async (second) => {
        const { waits, lag } = recording();
        const read = search().mockResolvedValueOnce(absent).mockResolvedValueOnce(second);
        await expect(lag.confirmedAbsent(read)).resolves.toBe(second);
        expect(read).toHaveBeenCalledTimes(2);
        expect(waits).toEqual([ABSENCE_CONFIRM_MS]);
    });
});

describe("stale rates", () => {
    it("leaves a matching entry alone and checks a mismatch just once, with 404 backoff", async () => {
        const { waits, lag } = recording();
        const matches = (rate: number) => rate === 10;
        const read = vi.fn().mockRejectedValueOnce(notFound).mockResolvedValueOnce(12);
        await expect(lag.readAgainUnless(10, matches, read)).resolves.toBe(10);
        expect(read).not.toHaveBeenCalled();
        await expect(lag.readAgainUnless(11, matches, read)).resolves.toBe(12);
        expect(waits).toEqual([RATE_RECHECK_MS, NOT_FOUND_PAUSE_MS]);
        expect(read).toHaveBeenCalledTimes(2);
    });

    it("counts failed reads and accepts the first match, including on the fifth read", async () => {
        const { waits, lag } = recording();
        const read = vi.fn<() => Promise<number>>()
            .mockRejectedValueOnce(failed).mockResolvedValueOnce(0).mockRejectedValueOnce(notFound)
            .mockResolvedValueOnce(1).mockResolvedValueOnce(2);
        const matches = vi.fn((amount: number) => amount === 2);
        await expect(lag.confirmProjectMemberRates(read, matches)).resolves.toBe(true);
        expect(matches).toHaveBeenCalledTimes(3);
        expect(waits).toEqual(Array(RATE_READS).fill(RATES_SETTLE_MS));
        expect(read).toHaveBeenCalledTimes(RATE_READS);
    });

    it("returns after one settled read when the rates match", async () => {
        const { waits, lag } = recording();
        await expect(lag.confirmProjectMemberRates(async () => ({ cost: 0 }), (member) => member.cost === 0))
            .resolves.toBe(true);
        expect(waits).toEqual([RATES_SETTLE_MS]);
    });

    it.each(["failed", "stale"])("returns false after five %s reads", async (state) => {
        const { waits, lag } = recording();
        const read = state === "failed" ? vi.fn().mockRejectedValue(failed) : vi.fn().mockResolvedValue(1);
        await expect(lag.confirmProjectMemberRates(read, (rate) => rate === 2)).resolves.toBe(false);
        expect(read).toHaveBeenCalledTimes(RATE_READS);
        expect(waits).toEqual(Array(RATE_READS).fill(RATES_SETTLE_MS));
    });
});

describe("abort during lag", () => {
    it("stops before a zero-scale read or wait", async () => {
        const lag = createClockifyLag({ scale: 0, signal: AbortSignal.abort("cancelled") });
        const read = vi.fn();
        await expect(lag.pause(0)).rejects.toBe("cancelled");
        await expect(lag.retryNotFound(read)).rejects.toBe("cancelled");
        expect(read).not.toHaveBeenCalled();
    });

    it("clears a live timer and stops before the first entry read", async () => {
        vi.useFakeTimers();
        const controller = new AbortController();
        const read = vi.fn();
        const result = createClockifyLag({ signal: controller.signal }).readCreatedEntry(read);
        expect(vi.getTimerCount()).toBe(1);
        controller.abort(new Error("stop"));
        await expect(result).rejects.toBe(controller.signal.reason);
        expect(read).not.toHaveBeenCalled();
        expect(vi.getTimerCount()).toBe(0);
    });

    it("interrupts an injected wait that never resolves", async () => {
        const controller = new AbortController();
        const sleep = vi.fn(() => new Promise<void>(() => {}));
        const result = createClockifyLag({ signal: controller.signal, sleep }).pause(1000);
        controller.abort("cancelled");
        await expect(result).rejects.toBe("cancelled");
        expect(sleep).toHaveBeenCalledOnce();
    });

    it("does not consume an abort as a failed rate read", async () => {
        const controller = new AbortController();
        const read = vi.fn(async () => {
            controller.abort("stop");
            return 0;
        });
        const lag = createClockifyLag({ scale: 0, signal: controller.signal });
        await expect(lag.confirmProjectMemberRates(read, () => false)).rejects.toBe("stop");
        expect(read).toHaveBeenCalledOnce();
    });
});
