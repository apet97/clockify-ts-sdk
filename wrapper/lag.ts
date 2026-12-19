import { clockifyErrorDetail, isAbortError, isClockifyApiError } from "./errors.js";
import { errorsMatchLagNewRecord as newRecord, lag as lagPolicy } from "./generated/behavior-policy.js";
import { assertNever } from "./internal/assert-never.js";
import { matches } from "./internal/policy-match.js";
import * as transport from "./src/core/request.js";
import type { ReadbackOutcome } from "./write-outcome.js";

const isNewRecordRefusal = (status: number, detail: string): boolean =>
    newRecord.statuses.includes(status) && matches(newRecord, detail);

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
    const { scale = lagPolicy.scale, signal = new AbortController().signal, sleep } = options;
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
        for (let repeat = 0; repeat < lagPolicy.notFoundRepeats; repeat++) {
            try {
                return await transport.abortable(signal, read);
            } catch (error) {
                if (!isClockifyApiError(error)) throw error;
                if (error.statusCode !== 404 && !(justCreated && isNewRecordRefusal(error.statusCode ?? 0, clockifyErrorDetail(error)))) throw error;
            }
            await wait(lagPolicy.notFoundPause * 2 ** repeat);
        }
        return transport.abortable(signal, read);
    }

    return {
        pause: (ms) => wait(ms),
        pauseSince: (writtenAt, ms) => wait(ms, Date.now() - Number(writtenAt)),
        retryNotFound: (read) => retry(read, false),
        readJustCreated: (read) => retry(read, true),
        async readCreatedEntry(read) {
            await wait(lagPolicy.newEntry);
            return retry(read, false);
        },
        async confirmedAbsent(readBack) {
            const first = await transport.abortable(signal, readBack);
            switch (first.status) {
                case "found":
                case "unreadable":
                    return first;
                case "absent":
                    await wait(lagPolicy.absence);
                    return transport.abortable(signal, readBack);
                default:
                    return assertNever(first);
            }
        },
        async readAgainUnless(first, expected, read) {
            signal.throwIfAborted();
            if (expected(first)) return first;
            await wait(lagPolicy.rateRecheck);
            return retry(read, false);
        },
        async confirmProjectMemberRates<T>(read: Read<T>, expected: (member: T) => boolean) {
            for (let attempt = 0; attempt < lagPolicy.rateReads; attempt++) {
                await wait(lagPolicy.rates);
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
