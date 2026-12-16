import { clockifyErrorDetail, isAbortError, isClockifyApiError } from "./errors.js";
import { assertNever } from "./internal/assert-never.js";
import * as transport from "./src/core/request.js";
import type { ReadbackOutcome } from "./write-outcome.js";

export const NOT_FOUND_PAUSE_MS = 1_000;
export const NOT_FOUND_REPEATS = 4;
export const NEW_ENTRY_SETTLE_MS = 1_000;
export const RATE_RECHECK_MS = 2_000;
export const UNCERTAIN_CREATE_SETTLE_MS = 5_000;
export const ABSENCE_CONFIRM_MS = 30_000;
export const FINAL_CHECK_SETTLE_MS = 30_000;
export const DELETED_CONFIRM_MS = 10_000;
export const RATES_SETTLE_MS = 1_000;
export const RATE_READS = 5;

type Read<T> = () => Promise<T>;

export interface ClockifyLagOptions {
    /** Multiplies durations only. Zero skips all waits. */
    readonly scale?: number;
    readonly signal?: AbortSignal;
    readonly sleep?: (ms: number) => Promise<void>;
}

export interface ClockifyLag {
    pause(ms: number): Promise<void>;
    /** Subtracts elapsed time from the scaled wait. Numbers are epoch milliseconds. */
    pauseSince(writtenAt: number | Date, ms: number): Promise<void>;
    retryNotFound<T>(read: Read<T>): Promise<T>;
    /** Also retries Clockify's workspace-membership 400 immediately after a create. */
    readJustCreated<T>(read: Read<T>): Promise<T>;
    readCreatedEntry<T>(read: Read<T>): Promise<T>;
    confirmedAbsent<T>(readBack: Read<ReadbackOutcome<T>>): Promise<ReadbackOutcome<T>>;
    readAgainUnless<T>(first: T, expected: (value: T) => boolean, read: Read<T>): Promise<T>;
    /** Checks a project membership up to five times. Failed reads count against the limit. */
    confirmProjectMemberRates<T>(read: Read<T>, expected: (member: T) => boolean): Promise<boolean>;
}

/** Bounded reads for Clockify's lag after writes. The helper never issues a write. */
export function createClockifyLag(options: ClockifyLagOptions = {}): ClockifyLag {
    const { scale = 1, signal = new AbortController().signal, sleep } = options;
    if (!Number.isFinite(scale) || scale < 0) throw new RangeError("scale must be finite and non-negative.");

    async function wait(ms: number, elapsed = 0): Promise<void> {
        signal.throwIfAborted();
        if (!Number.isFinite(ms) || ms < 0 || !Number.isFinite(elapsed)) {
            throw new RangeError("Use a finite timestamp and a non-negative duration.");
        }
        const remaining = Math.min(transport.MAX_TIMER_MS, Math.ceil(ms * scale - Math.max(0, elapsed)));
        if (remaining <= 0) return;
        if (sleep) await transport.abortable(signal, () => sleep(remaining));
        else await transport.abortableDelay(remaining, signal);
    }

    async function retry<T>(read: Read<T>, justCreated: boolean): Promise<T> {
        for (let repeat = 0; repeat < NOT_FOUND_REPEATS; repeat++) {
            try {
                return await transport.abortable(signal, read);
            } catch (error) {
                if (!isClockifyApiError(error)) throw error;
                if (error.statusCode !== 404 && !(justCreated && error.statusCode === 400 &&
                    clockifyErrorDetail(error).includes("doesn't belong to Workspace"))) throw error;
            }
            await wait(NOT_FOUND_PAUSE_MS * 2 ** repeat);
        }
        return transport.abortable(signal, read);
    }

    return {
        pause: (ms) => wait(ms),
        pauseSince: (writtenAt, ms) => wait(ms, Date.now() - Number(writtenAt)),
        retryNotFound: (read) => retry(read, false),
        readJustCreated: (read) => retry(read, true),
        async readCreatedEntry(read) {
            await wait(NEW_ENTRY_SETTLE_MS);
            return retry(read, false);
        },
        async confirmedAbsent(readBack) {
            const first = await transport.abortable(signal, readBack);
            switch (first.status) {
                case "found":
                case "unreadable":
                    return first;
                case "absent":
                    await wait(ABSENCE_CONFIRM_MS);
                    return transport.abortable(signal, readBack);
                default:
                    return assertNever(first);
            }
        },
        async readAgainUnless(first, expected, read) {
            signal.throwIfAborted();
            if (expected(first)) return first;
            await wait(RATE_RECHECK_MS);
            return retry(read, false);
        },
        async confirmProjectMemberRates<T>(read: Read<T>, expected: (member: T) => boolean) {
            for (let attempt = 0; attempt < RATE_READS; attempt++) {
                await wait(RATES_SETTLE_MS);
                let member: T;
                try {
                    member = await transport.abortable(signal, read);
                } catch (error) {
                    signal.throwIfAborted();
                    if (isAbortError(error)) throw error;
                    continue;
                }
                if (expected(member)) return true;
            }
            return false;
        },
    };
}
