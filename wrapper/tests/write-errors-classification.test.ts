import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { getStableErrorCode } from "../errors.js";
import { errorsMatchSdkDuplicate } from "../generated/behavior-policy.js";
import { matches } from "../internal/policy-match.js";
import { ClockifyApiError } from "../src/errors/index.js";

// Every refusal measured by scripts/live/write-refusals-probe.mjs (spec/evidence/recordings/write-errors-*.json) must
// classify to the code its answer means: a name another record holds is name_reserved_after_delete, an ID of no record is not_found whether
// Clockify answers 400 "… doesn't belong to …" or 404 "… not found", 403 is a permission refusal, and any other 400
// is an invalid request.
const dir = new URL("../../spec/evidence/recordings/", import.meta.url);
const rows = readdirSync(dir)
    .filter((name) => /^write-errors-(approvals|calendar|config|expenses|expenses-roles|invoices|people|timeoff)\.json$/.test(name))
    .flatMap((name) => JSON.parse(readFileSync(new URL(name, dir), "utf8")).rows.map((row: Row) => ({ ...row, file: name })))
    .filter((row: Row) => row.status >= 400 && typeof row.response?.message === "string");

interface Row {
    file: string;
    case: string;
    status: number;
    response?: { code?: number | null; message?: string | null };
}

function expected(row: Row): string {
    const message = row.response?.message ?? "";
    if (row.status === 403) return "auth_or_permission";
    if (row.status === 404) return "not_found";
    if (/does(?:n'?t| not) belong to/i.test(message)) return "not_found";
    // A name another record holds: the code with the archived-holder advice, for the names the matcher covers.
    if (matches(errorsMatchSdkDuplicate, message)) return "name_reserved_after_delete";
    return "invalid_request";
}

describe("measured write refusals classify by their answer", () => {
    it("has measured refusals to check", () => {
        expect(rows.length).toBeGreaterThan(50);
    });

    it.each(rows.map((row: Row) => [`${row.file} ${row.case}`, row] as const))("%s", (_name, row) => {
        const err = new ClockifyApiError({ statusCode: row.status, message: `Status code: ${row.status}`, body: row.response });
        expect(getStableErrorCode(err)).toBe(expected(row));
    });
});
