/**
 * Request-body validation for `clk115 shared-reports create|update`.
 *
 * Split from sharedReports.ts so zod — the heaviest dependency the CLI has
 * after the SDK client — is loaded only by the two commands that validate a
 * body, never by `--help`, `--version`, or any other command.
 */
import { type ClockifyApi, type ClockifyRequestBody } from "clockify-sdk-ts-115/requests";
import { z } from "zod";

import { UsageError } from "../failure.js";

import {
    SHARED_REPORT_FILTER_EXPORT_TYPES,
    SHARED_REPORT_TYPES,
    SUMMARY_GROUPS,
} from "./sharedReports.js";

const nonEmptyStringSchema = z
    .string()
    .refine((value) => value.trim() !== "", "must be a non-empty string.");
const dateStringSchema = nonEmptyStringSchema.refine(
    (value) => !Number.isNaN(Date.parse(value)),
    "must be a valid date string.",
);
const upperCaseString = (value: unknown): unknown =>
    typeof value === "string" ? value.toUpperCase() : value;
const sharedReportTypeSchema = z.preprocess(upperCaseString, z.enum(SHARED_REPORT_TYPES));
const sharedReportExportTypeSchema = z.preprocess(
    upperCaseString,
    z.enum(SHARED_REPORT_FILTER_EXPORT_TYPES),
);
const openObjectSchema = z.record(z.string(), z.unknown());
// zod 4 words this "Invalid input: expected int, received number". That does
// classify as invalid_request (it contains "invalid"), but "int" is jargon in a
// message a CLI user reads, and zod 3 said "integer". Pin our own wording so the
// migration is invisible here; "provide" is the invalid_request token.
const INT_MESSAGE = { error: "provide a whole integer" } as const;
const sharedUsersFilterSchema = z
    .object({
        contains: z.enum(["CONTAINS", "DOES_NOT_CONTAIN", "CONTAINS_ONLY"]).optional(),
        ids: z.array(z.string()).optional(),
        status: z.enum(["ALL", "ACTIVE", "INACTIVE"]).optional(),
    })
    .strict();
const sharedAttendanceFilterSchema = z
    .object({
        page: z.number().int(INT_MESSAGE).optional(),
        pageSize: z.number().int(INT_MESSAGE).optional(),
        users: sharedUsersFilterSchema.optional(),
    })
    .strict();
const sharedDetailedFilterSchema = z
    .object({
        auditFilter: openObjectSchema.optional(),
        options: openObjectSchema.optional(),
        page: z.number().int(INT_MESSAGE).optional(),
        pageSize: z.number().int(INT_MESSAGE).optional(),
        sortColumn: nonEmptyStringSchema.optional(),
        sortOrder: z.enum(["ASCENDING", "DESCENDING"]).optional(),
    })
    .strict();
const sharedSummaryFilterSchema = z
    .object({
        // Explicit messages, not zod's defaults: zod 4 words size failures as
        // "Too small/Too big: expected array to have <=3 items", which matches
        // NO token in errorCodeForMessage and so classifies as the catch-all
        // `error` with its maintainer-facing recovery. zod 3's wording happened
        // to match. This is the only constraint in this schema whose message
        // reaches a user (sharedReportValidationError is the CLI's only site
        // that surfaces a raw zod issue message), so it is the only one that
        // needs pinning. "provide" is the invalid_request token.
        groups: z
            .array(z.enum(SUMMARY_GROUPS))
            .min(1, { error: `provide 1-3 of: ${SUMMARY_GROUPS.join(", ")}` })
            .max(3, { error: `provide at most 3 of: ${SUMMARY_GROUPS.join(", ")}` }),
        sortColumn: nonEmptyStringSchema.optional(),
    })
    .strict();
const sharedWeeklyFilterSchema = z
    .object({
        group: z.enum(["PROJECT", "USER"]),
        subgroup: z.literal("TIME"),
    })
    .strict();
const sharedReportFilterSchema = z
    .object({
        attendanceFilter: sharedAttendanceFilterSchema.optional(),
        dateRangeEnd: dateStringSchema,
        dateRangeStart: dateStringSchema,
        detailedFilter: sharedDetailedFilterSchema.optional(),
        exportType: sharedReportExportTypeSchema,
        summaryFilter: sharedSummaryFilterSchema.optional(),
        weeklyFilter: sharedWeeklyFilterSchema.optional(),
    })
    .strict();
const sharedReportBodySchema = z
    .object({
        filter: sharedReportFilterSchema,
        isPublic: z.boolean().optional(),
        name: nonEmptyStringSchema,
        type: sharedReportTypeSchema,
    })
    .strict();

type ValidatedSharedReportBody = z.infer<typeof sharedReportBodySchema>;
type SharedReportBody = ClockifyRequestBody<ClockifyApi.SharedReportCreate>;

/**
 * Rebuild the users sub-filter key by key. The generated filter type declares
 * its members optional, which under `exactOptionalPropertyTypes` means absent
 * rather than present-and-`undefined`, so the parsed value cannot be forwarded
 * wholesale. The wire bytes are unchanged either way — `JSON.stringify` already
 * drops an `undefined` property — this keeps the declared type honest.
 */
function toSharedUsersFilter(
    value: z.infer<typeof sharedUsersFilterSchema>,
): NonNullable<NonNullable<ClockifyApi.SharedReportFilter["attendanceFilter"]>["users"]> {
    return {
        ...(value.contains !== undefined ? { contains: value.contains } : {}),
        ...(value.ids !== undefined ? { ids: value.ids } : {}),
        ...(value.status !== undefined ? { status: value.status } : {}),
    };
}

function toSharedReportFilter(
    value: z.infer<typeof sharedReportFilterSchema>,
): ClockifyApi.SharedReportFilter {
    return {
        dateRangeEnd: value.dateRangeEnd,
        dateRangeStart: value.dateRangeStart,
        exportType: value.exportType,
        ...(value.attendanceFilter !== undefined
            ? {
                  attendanceFilter: {
                      ...(value.attendanceFilter.page !== undefined
                          ? { page: value.attendanceFilter.page }
                          : {}),
                      ...(value.attendanceFilter.pageSize !== undefined
                          ? { pageSize: value.attendanceFilter.pageSize }
                          : {}),
                      ...(value.attendanceFilter.users !== undefined
                          ? { users: toSharedUsersFilter(value.attendanceFilter.users) }
                          : {}),
                  },
              }
            : {}),
        ...(value.detailedFilter !== undefined
            ? {
                  detailedFilter: {
                      ...(value.detailedFilter.auditFilter !== undefined
                          ? { auditFilter: value.detailedFilter.auditFilter }
                          : {}),
                      ...(value.detailedFilter.options !== undefined
                          ? { options: value.detailedFilter.options }
                          : {}),
                      ...(value.detailedFilter.page !== undefined
                          ? { page: value.detailedFilter.page }
                          : {}),
                      ...(value.detailedFilter.pageSize !== undefined
                          ? { pageSize: value.detailedFilter.pageSize }
                          : {}),
                      ...(value.detailedFilter.sortColumn !== undefined
                          ? { sortColumn: value.detailedFilter.sortColumn }
                          : {}),
                      ...(value.detailedFilter.sortOrder !== undefined
                          ? { sortOrder: value.detailedFilter.sortOrder }
                          : {}),
                  },
              }
            : {}),
        ...(value.summaryFilter !== undefined
            ? {
                  summaryFilter: {
                      groups: value.summaryFilter.groups,
                      ...(value.summaryFilter.sortColumn !== undefined
                          ? { sortColumn: value.summaryFilter.sortColumn }
                          : {}),
                  },
              }
            : {}),
        ...(value.weeklyFilter !== undefined
            ? {
                  weeklyFilter: {
                      group: value.weeklyFilter.group,
                      subgroup: value.weeklyFilter.subgroup,
                  },
              }
            : {}),
    };
}

function toSharedReportBody(value: ValidatedSharedReportBody): SharedReportBody {
    return {
        filter: toSharedReportFilter(value.filter),
        name: value.name,
        type: value.type,
        ...(value.isPublic !== undefined ? { isPublic: value.isPublic } : {}),
    };
}

function parseFilterJson(raw: unknown): unknown {
    if (typeof raw !== "string") {
        throw new UsageError("--filter must be a JSON object.");
    }
    try {
        return JSON.parse(raw);
    } catch {
        throw new UsageError(
            `--filter must be a JSON object, e.g. '{"dateRangeStart":"…","dateRangeEnd":"…"}'`,
        );
    }
}

function schemaIssueLabel(issue: z.core.$ZodIssue, operation: string): string {
    const [root, ...path] = issue.path;
    if (root === "filter") {
        return path.length > 0 ? `--filter ${path.join(".")}` : "--filter";
    }
    if (root === "name") return "--name";
    if (root === "type") return "--type";
    return operation;
}

function sharedReportValidationError(
    error: z.ZodError,
    operation: string,
    rawType: unknown,
): UsageError {
    const invalidTypeIssue = error.issues.find(
        // zod 4 folded `invalid_enum_value` into `invalid_value`: a rejected
        // z.enum member now reports code "invalid_value" carrying the allowed
        // `values`. Matching on the path + code is enough here because `type`
        // is the only enum field in this schema.
        (issue) => issue.path[0] === "type" && issue.code === "invalid_value",
    );
    if (invalidTypeIssue !== undefined) {
        return new UsageError(
            `Unknown --type "${String(rawType)}". Provide one of: ${SHARED_REPORT_TYPES.join(", ")}.`,
        );
    }
    const issue = error.issues[0];
    if (issue === undefined) return new UsageError(`${operation}: invalid request.`);
    if (
        issue.path.length === 1 &&
        issue.path[0] === "filter" &&
        issue.code === "invalid_type" &&
        issue.expected === "object"
    ) {
        return new UsageError("--filter must be a JSON object.");
    }
    const label = schemaIssueLabel(issue, operation);
    if (issue.code === "unrecognized_keys") {
        const fieldKind = issue.path[0] === "filter" ? "filter field(s)" : "field(s)";
        return new UsageError(`${label} has unknown ${fieldKind}: ${issue.keys.join(", ")}.`);
    }
    return new UsageError(`${label}: ${issue.message}`);
}

/**
 * Validate the `--name` / `--type` / `--filter` / `--public` options of one
 * create or update invocation and return the wire body. Both operations take
 * the same full-replace body, so they share one schema.
 */
export function parseSharedReportBody(
    opts: Record<string, unknown>,
    operation: string,
): SharedReportBody {
    const candidate = {
        name: opts.name,
        type: opts.type,
        filter: parseFilterJson(opts.filter),
        // `!== undefined`, not `=== true`: `--no-public` must be able to turn a
        // public link OFF on this full-replace PUT. Neither flag given leaves
        // `opts.public` undefined, so `isPublic` stays omitted as before.
        ...(opts.public !== undefined ? { isPublic: opts.public } : {}),
    };
    const result = sharedReportBodySchema.safeParse(candidate);
    if (!result.success) {
        throw sharedReportValidationError(result.error, operation, opts.type);
    }
    return toSharedReportBody(result.data);
}
