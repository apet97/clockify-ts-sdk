import {
    defined,
    SHARED_REPORT_TYPES,
    type ClockifyApi,
    type ClockifyRequestBody,
} from "@apet97/clockify115-sdk/requests";
import { z } from "zod";

import { UsageError } from "../failure.js";

const SHARED_REPORT_FILTER_EXPORT_TYPES = ["JSON_V1", "JSON", "CSV", "XLSX", "PDF"] as const;
const SUMMARY_GROUPS = [
    "CLIENT",
    "PROJECT",
    "TASK",
    "DATE",
    "WEEK",
    "MONTH",
    "TIMEENTRY",
    "USER",
    "TAG",
] as const satisfies readonly ClockifyApi.SummaryGroup[];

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
const INT_MESSAGE = { error: "provide a whole integer" } as const;
const sharedUsersFilterSchema = z
    .object({
        contains: z.enum(["CONTAINS", "DOES_NOT_CONTAIN", "CONTAINS_ONLY"]).optional(),
        ids: z.array(z.string()).optional(),
        status: z.enum(["ALL", "ACTIVE", "INACTIVE"]).optional(),
    })
    .strict();
/** Clockify stores a list of IDs that came with `contains` and `status`, so both have a value here. */
const sharedScopeSchema = z
    .object({
        contains: z.enum(["CONTAINS", "DOES_NOT_CONTAIN", "CONTAINS_ONLY"]).default("CONTAINS"),
        ids: z.array(nonEmptyStringSchema).min(1, "provide at least one ID"),
        status: z.enum(["ALL", "ACTIVE", "ARCHIVED"]).default("ALL"),
    })
    .strict();
const sharedPeopleSchema = sharedScopeSchema.extend({ status: z.enum(["ALL", "ACTIVE", "INACTIVE"]).default("ALL") });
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
        projects: sharedScopeSchema.optional(),
        users: sharedPeopleSchema.optional(),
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

const sharedReportChangeSchema = sharedReportBodySchema.partial();

type SharedReportBody = ClockifyRequestBody<ClockifyApi.SharedReportCreate>;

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

function parseWith<Schema extends z.ZodType>(
    schema: Schema,
    opts: Record<string, unknown>,
    operation: string,
): z.output<Schema> {
    const candidate = defined({
        name: opts.name,
        type: opts.type,
        filter: opts.filter === undefined ? undefined : parseFilterJson(opts.filter),
        isPublic: opts.public,
    });
    const result = schema.safeParse(candidate);
    if (!result.success) {
        throw sharedReportValidationError(result.error, operation, opts.type);
    }
    return result.data;
}

export function parseSharedReportBody(opts: Record<string, unknown>, operation: string): SharedReportBody {
    return defined(parseWith(sharedReportBodySchema, opts, operation));
}

/** The options of an update: each can be left out. No option gives null, which only a create takes as a name and for isPublic. */
export function parseSharedReportChange(
    opts: Record<string, unknown>,
    operation: string,
): Partial<SharedReportBody> & { name?: string; isPublic?: boolean } {
    return defined(parseWith(sharedReportChangeSchema, opts, operation));
}
