import { paging } from "../generated/behavior-policy.js";
import { RepeatedPageError } from "../iter.js";
import { detailedEntries, type DetailedReportResponse, reportTotals } from "../reports.js";

import type { UnbrandedNumber } from "./domain-brand.js";
import { isRecord } from "./is-record.js";
import { pageFingerprint } from "./page-fingerprint.js";

export interface ReportPageOptions {
    /** Number of rows to request. Defaults to 50. The SDK accepts 1–1000, matching the MCP report tool. */
    readonly pageSize?: UnbrandedNumber;
    /** Maximum requests, including any empty end probe. Incomplete scans throw instead of silently truncating. */
    readonly maxPages?: UnbrandedNumber;
    /** Checked before each read and before yielding its result. */
    readonly signal?: AbortSignal;
}

export const LAST_PAGE = paging.reportPages;
export const DEFAULT_REPORT_PAGE_SIZE = paging.reportDefault;
export const MAX_REPORT_PAGE_SIZE = paging.reportCap;

function pageIdentity(rows: readonly unknown[]) {
    const ids = new Set<string>();
    const keys = rows.map((row) => {
        if (!isRecord(row)) throw new TypeError("Invalid detailed report entry.");
        const id = [row.id, row.get_id, row._id].find((value): value is string => typeof value === "string" && value !== "");
        if (!id) return row;
        if (ids.has(id)) throw new Error("Duplicate entry ID within a detailed report page.");
        ids.add(id);
        return { id };
    });
    const fingerprint = pageFingerprint(keys);
    if (fingerprint === undefined) throw new TypeError("Detailed report entries must be serializable.");
    return { ids, fingerprint };
}

/** Yield each nonempty page as received. Do not prefetch or retain a growing history of rows. */
export async function* reportPages<T extends { data: DetailedReportResponse }>(
    read: (page: number, pageSize: number) => Promise<T>,
    { pageSize = DEFAULT_REPORT_PAGE_SIZE, maxPages = paging.reportPages, signal }: ReportPageOptions = {},
): AsyncGenerator<T, void, void> {
    if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > MAX_REPORT_PAGE_SIZE) {
        throw new RangeError(`reportPages: pageSize must be an integer between 1 and ${MAX_REPORT_PAGE_SIZE}.`);
    }
    if (!Number.isInteger(maxPages) || maxPages < 1 || maxPages > LAST_PAGE) {
        throw new RangeError("reportPages: maxPages must be a positive int32.");
    }

    let previous: ReturnType<typeof pageIdentity> | undefined;
    let first: string | undefined;
    let checkpoint: string | undefined;
    let nextCheckpoint = 2;
    let received = 0;
    let expected: number | "untracked" | undefined;
    let short: number | undefined;

    for (let page = paging.reportStart; page <= maxPages; page++) {
        signal?.throwIfAborted();
        const result = await read(page, pageSize);
        signal?.throwIfAborted();
        const entries = detailedEntries(result.data);
        const totals = reportTotals(result.data);
        if (!Array.isArray(entries) || !Array.isArray(totals)) throw new TypeError("Invalid detailed report page.");

        if (totals.length > 1) expected = "untracked";
        const count = totals[0]?.entriesCount;
        if (expected !== "untracked" && typeof count === "number" && Number.isSafeInteger(count) && count >= 0) {
            if (expected !== undefined && expected !== count) throw new Error("Detailed report entriesCount changed during pagination.");
            expected = count;
        }
        if (!entries.length) {
            if (typeof expected === "number" && received < expected) throw new Error("Detailed report ended before entriesCount was reached.");
            return;
        }

        const current = pageIdentity(entries);
        if (current.fingerprint === previous?.fingerprint) throw new RepeatedPageError(page, entries.length, "reportPages");
        if (current.fingerprint === first || current.fingerprint === checkpoint) throw new Error("Detailed report pages are cycling.");
        for (const id of current.ids) {
            if (previous?.ids.has(id)) throw new Error("Adjacent detailed report pages overlap.");
        }
        // Without a tracked count, rows after a short page are the only sign that the short page lost some.
        if (short !== undefined && typeof expected !== "number") {
            throw new Error(`Detailed report page ${short} is short but not the last one.`);
        }
        if (entries.length < pageSize) short ??= page;
        first ??= current.fingerprint;
        if (page === nextCheckpoint) {
            checkpoint = current.fingerprint;
            nextCheckpoint *= 2;
        }
        previous = current;
        received += entries.length;
        if (typeof expected === "number" && received > expected) throw new Error("Detailed report returned more rows than entriesCount.");
        yield result;
        if (received === expected) return;
    }
    throw new RangeError("Incomplete detailed report at maxPages.");
}
