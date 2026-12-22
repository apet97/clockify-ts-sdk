// What Clockify checks before it computes a report. Every answer here was measured with the owner key and the four
// role keys: spec/evidence/recordings/reports.json and report-surface-*.json, unless a comment names another file.
import { administers } from "./emulator-controls.mjs";
import { maxAttendancePageSize, maxReportPageSize, wallClockInstant } from "./report-rows.mjs";

const plain = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const day = 86_400_000;

/** The method names that Clockify puts in front of a field error. */
const methods = {
    detailed: "generateDetailedReport", summary: "generateSummaryReport", weekly: "generateWeeklyReport",
    attendance: "generateAttendanceReport", expenses: "generateDetailedReportV1",
};
const amountReports = ["detailed", "summary", "weekly"];

/** The kind of report that an operation of the API gives, or undefined for another operation. */
export function reportKind(action) {
    if (action === "expenseReport.generateDetailedReportV1") return "expenses";
    const [resource, verb] = action.split(".");
    return resource === "reports" && Object.hasOwn(methods, verb) ? verb : undefined;
}

const contains = ["CONTAINS", "DOES_NOT_CONTAIN", "CONTAINS_ONLY"];
const idFilters = ["users", "userGroups", "clients", "projects", "tasks", "tags", "categories"];
/** Each field whose value must be in a set, by its path in the body. */
const fieldSets = {
    amountShown: ["EARNED", "COST", "PROFIT", "HIDE_AMOUNT", "EXPORT"],
    exportType: ["JSON", "JSON_V1", "PDF", "CSV", "XLSX", "ZIP"],
    sortOrder: ["ASCENDING", "DESCENDING"],
    approvalState: ["APPROVED", "UNAPPROVED", "ALL"],
    invoicingState: ["INVOICED", "UNINVOICED", "ALL"],
    "summaryFilter.sortColumn": ["GROUP", "DURATION", "AMOUNT", "EARNED", "COST", "PROFIT"],
    "detailedFilter.sortColumn": ["ID", "DESCRIPTION", "USER", "DURATION", "DATE", "ZONED_DATE", "NATURAL", "USER_DATE"],
    ...Object.fromEntries(idFilters.map((name) => [name + ".contains", contains])),
};

/** The attendance filters whose value is a number of hours times 100. */
const comparedColumns = ["workFilters", "breakFilters"];

/** The days of a week from Monday, as weekStart names them. */
export const weekdays = ["MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY", "SATURDAY", "SUNDAY"];

const instant = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z?$/;
const zoneOffset = /[+-]\d{2}:?\d{2}$/;
const refuse = (code, message, status = 400) => ({ status, code, message });
const at = (body, path) => path.split(".").reduce((value, key) => value?.[key], body);

export function knownZone(timeZone) {
    try {
        return typeof timeZone === "string" && Boolean(new Intl.DateTimeFormat("en-US", { timeZone }));
    } catch {
        return false;
    }
}

/** Field errors: Clockify collects them and answers them together, before it reads the rest of the request. */
function fieldErrors(kind, body) {
    const name = methods[kind] + ".arg1.";
    const missing = ["dateRangeStart", "dateRangeEnd"].filter((key) => body[key] == null)
        .map((key) => name + key + ": Field " + key + " is required");
    const wrong = Object.entries(fieldSets).flatMap(([path, values]) => {
        const value = at(body, path);
        return value == null || values.includes(value) ? [] : [name + path + ": You entered invalid value for field : '" +
            path.split(".").at(-1) + "'. Value must be from the following set: [" + values.join(", ") + "]"];
    });
    return [...missing, ...wrong];
}

const groupNames = ["PROJECT", "CLIENT", "TAG", "USER", "USER_GROUP", "DATE", "WEEK", "MONTH", "TASK", "TIMEENTRY"];

function filterRefusal(kind, body, from, to) {
    if (kind === "summary") {
        const { groups } = body.summaryFilter;
        if (!Array.isArray(groups) || groups.length < 1 || groups.length > 3) return "Groups size must be between 1 and 3";
        if (groups.some((group) => !groupNames.includes(group))) return "Invalid group name";
        if (["TASK", "TIMEENTRY"].includes(groups[0])) return "First group cannot be null, DESCRIPTION or TASK";
        if (new Set(groups).size < groups.length) return "Duplicate groups are not allowed";
    }
    if (kind === "weekly") {
        const { group, subgroup } = body.weeklyFilter;
        if (group == null || subgroup == null) return "Both group and subgroup is required";
        if (subgroup !== "TIME") return "Invalid sub group name";
        if (!groupNames.includes(group)) return "Invalid group name";
        if (!["USER", "PROJECT"].includes(group)) return "Invalid group. Group can be PROJECT or USER.";
        if (to - from !== 7 * day && to - from !== 7 * day - 1) return "Please select date range of exactly 7 days for weekly report";
    }
}

/** A report shows amounts unless amountShown is HIDE_AMOUNT. Without amountShown it shows what was earned. */
export const reportMeasures = (body) => Array.isArray(body.amounts) && body.amounts.length ? body.amounts : [body.amountShown ?? "EARNED"];

/** The measured refusal of a report request, or undefined when Clockify computes the report. */
export function reportRefusal(kind, body, { role, settings = {} }) {
    if (!plain(body)) return;
    if (typeof body.billable === "string" && !["true", "false"].includes(body.billable)) return refuse(400, "Could not parse JSON");
    const errors = fieldErrors(kind, body);
    if (errors.length) return refuse(400, errors.join(", "));
    if (kind === "detailed" && body.detailedFilter?.pageSize > maxReportPageSize) return refuse(400, "Maximum page size is 1,000");
    const { dateRangeStart, dateRangeEnd, timeZone } = body;
    if ([dateRangeStart, dateRangeEnd].some((bound) => zoneOffset.test(String(bound).slice(10)) || /^\d{4}-\d{2}-\d{2}$/.test(bound))) {
        return refuse(501, "Invalid date! dateRangeStart and dateRangeEnd must be present; dateRangeStart and dateRangeEnd must be in ISO " +
            "date format [1996-03-15T23:59:59.999Z]");
    }
    if (![dateRangeStart, dateRangeEnd].every((bound) => instant.test(bound))) return;
    if (timeZone != null && !knownZone(timeZone)) return refuse(501, "The specified report time zone is invalid.");
    const from = wallClockInstant(dateRangeStart, "UTC"), to = wallClockInstant(dateRangeEnd, "UTC");
    if (from > to) return refuse(501, "Invalid date range. dateRangeStart must be before dateRangeEnd.");
    if (kind !== "expenses" && body[kind + "Filter"] == null) {
        return refuse(501, "Please provide " + { detailed: "detailed filter", summary: "summary filter", weekly: "weekly filter", attendance: "filters" }[kind] + ".");
    }
    if (body.users?.status != null && !["ALL", "ACTIVE", "INACTIVE", "PENDING", "ACTIVE_WITH_PENDING"].includes(body.users.status) ||
        body.tasks?.status === "ARCHIVED") return refuse(501, "Status is not valid!");
    const filter = filterRefusal(kind, body, from, to);
    if (filter) return refuse(501, filter);
    if (kind === "attendance") {
        if (from % day || (to + 1) % day) {
            return refuse(501, "dateRangeStart must be at the beginning of a day, and dateRangeEnd must be at the end of a day. " +
                "Example: [2026-02-02T00:00:00.000Z - 2026-02-05T23:59:59.999Z]");
        }
        if (body.attendanceFilter.pageSize > maxAttendancePageSize) return refuse(501, "Maximum page size is 201");
        // cassettes/elevation/capabilities-sweep-member-reports-off-20261214034751591.json rows 75 to 77.
        if (settings.adminOnlyPages?.includes?.("REPORTS") && role === "member") return refuse(403, "You don't have a permission for that action", 403);
        if (comparedColumns.some((name) => body.attendanceFilter[name]?.some((item) => Number.isNaN(Number(item?.value))))) {
            return refuse(500, "Error occurred while generating report", 500);
        }
        if (!body.attendanceFilter.groups?.length && body.attendanceFilter.sortColumn === "GROUP") {
            return refuse(400, "When data is not grouped, sort column value cannot be GROUP");
        }
        if (["USER_GROUP", "PROJECT"].includes(body.attendanceFilter.groups?.[0])) {
            return refuse(501, "When overtime calculation period is set to DAILY, first group must be from the following groups USER,DATE");
        }
    }
    if (!amountReports.includes(kind)) return;
    const measures = reportMeasures(body);
    if (measures.some((measure) => measure !== "HIDE_AMOUNT") && settings.onlyAdminsSeeBillableRates === true && !administers(role)) {
        return refuse(403, "You don't have a permission for that action", 403);
    }
    // cassettes/elevation/capabilities-sweep-cost-rates-off-20261214011217437.json rows 105 and 109. The cassettes keep no text.
    if (settings.isCostRateActive === false && measures.some((measure) => ["COST", "PROFIT"].includes(measure))) {
        return refuse(501, "unknown: Clockify's refusal text is not recorded. Cost rates are off in this workspace.");
    }
    if (body.detailedFilter?.auditFilter && body.detailedFilter.auditFilter.durationShorter == null) {
        return refuse(400, 'Cannot invoke "java.lang.Boolean.booleanValue()" because "durationShorter" is null');
    }
    if (body.detailedFilter?.sortColumn === "USER_DATE" || (body.weekStart != null && !weekdays.includes(body.weekStart))) {
        return refuse(500, "Error occurred while generating report", 500);
    }
}
