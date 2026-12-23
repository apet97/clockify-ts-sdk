// What Clockify checks before it computes a report. Every answer here was measured with the owner key and the four
// role keys: spec/evidence/recordings/reports.json and report-surface-*.json, unless a comment names another file.
import { administers } from "./emulator-controls.mjs";
import { outside, plain } from "./emulator-values.mjs";
import { maxAttendancePageSize, maxReportPageSize, wallClockInstant } from "./report-rows.mjs";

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
    // live-other-types.json rows 162, 195, 228, 261 and 288, and rows 145, 178, 211, 244 and 269.
    zoomLevel: ["WEEK", "MONTH", "YEAR"],
    dateRangeType: ["ABSOLUTE", "TODAY", "YESTERDAY", "THIS_WEEK", "LAST_WEEK", "PAST_TWO_WEEKS", "THIS_MONTH", "LAST_MONTH", "THIS_YEAR", "LAST_YEAR"],
    "summaryFilter.sortColumn": ["GROUP", "DURATION", "AMOUNT", "EARNED", "COST", "PROFIT"],
    "detailedFilter.sortColumn": ["ID", "DESCRIPTION", "USER", "DURATION", "DATE", "ZONED_DATE", "NATURAL", "USER_DATE"],
    ...Object.fromEntries(idFilters.map((name) => [name + ".contains", contains])),
};

/** The column of an expense report (live-other-types.json row 278). */
const expenseFields = { sortColumn: ["ID", "PROJECT", "USER", "CATEGORY", "DATE", "AMOUNT"] };

/** The attendance filters whose value is a number of hours times 100. */
const comparedColumns = ["workFilters", "breakFilters"];

/** The days of a week from Monday, as weekStart names them. */
export const weekdays = ["MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY", "SATURDAY", "SUNDAY"];

const instant = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z?$/;
export const invalidDate = "Invalid date! dateRangeStart and dateRangeEnd must be present; dateRangeStart and dateRangeEnd must be in ISO date format [1996-03-15T23:59:59.999Z]";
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
    const wrong = Object.entries({ ...fieldSets, ...(kind === "expenses" && expenseFields) }).flatMap(([path, values]) => {
        const value = at(body, path);
        return value == null || values.includes(value) ? [] : [name + path + ": You entered invalid value for field : '" +
            path.split(".").at(-1) + "'. Value must be from the following set: [" + values.join(", ") + "]"];
    });
    return [...missing, ...wrong];
}

const groupNames = ["PROJECT", "CLIENT", "TAG", "USER", "USER_GROUP", "DATE", "WEEK", "MONTH", "TASK", "TIMEENTRY"];

/** The text of a refusal, undefined for a filter that Clockify takes, and null with a reason when no recording shows the answer. */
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
        return weekRefusal(from, to, "body.dateRangeEnd");
    }
}

/** The text for a weekly range that is not a week, and null with a reason for one that no recording has. */
function weekRefusal(from, to, parameter) {
    // live-report-ranges.json rows 8 to 14: a week ends from 23:59:00 of its seventh day to 00:00:01 of the next one. Midnight of the
    // seventh day and noon of the eighth are refused. No row has an end between these.
    const length = to - from;
    if (length <= 6 * day || length >= 7.5 * day) return "Please select date range of exactly 7 days for weekly report";
    if (length < 7 * day - 60_000 || length > 7 * day + 1000) {
        return unread("A weekly report is recorded with an end from 23:59:00 of its seventh day to 00:00:01 of the next one.", parameter);
    }
}
const backwards = "Invalid date range. dateRangeStart must be before dateRangeEnd.";

/** The text with which a link refuses the instants of a range (measured 2026-12-23, with a WEEKLY and a SUMMARY link), or null with a reason. */
export const linkRangeRefusal = (kind, from, to) => from > to ? backwards : kind === "weekly" ? weekRefusal(from, to, "query.dateRangeEnd") : undefined;

/** A report shows amounts unless amountShown is HIDE_AMOUNT or its list of amounts is empty (live-null-fields.json rows 153, 185 and 218). Without both it shows what was earned. */
export const reportMeasures = ({ amounts, amountShown }) => !Array.isArray(amounts) ? [amountShown ?? "EARNED"] : amounts.length ? amounts : ["HIDE_AMOUNT"];

const cassettes = "spec/evidence/cassettes/elevation/";
/** The rows of one role's reports in a recording: without amounts, then with amounts, for the reports that can show them. */
const inOrder = (file, [summary, attendance, expenses]) => Object.fromEntries(Object.entries({ summary: [summary, summary + 1], detailed: [summary + 4, summary + 5],
    weekly: [summary + 8, summary + 9], attendance: [attendance], expenses: [expenses] }).map(([kind, rows]) => [kind, rows.map((row) => cassettes + file + "#rows/" + row)]));
const adminRows = (name, ...rows) => rows.map((row) => "spec/evidence/recordings/report-surface-" + name + ".json#/rows/" + row);
const ratesShown = "capabilities-sweep-member-rates-on-20261214044552030.json";
/** For each role, a recorded 200 of each report. The roster of each cassette shows that the project manager held that role. */
const answeredRows = {
    owner: inOrder(ratesShown, [103, 33, 1104]), team_manager: inOrder(ratesShown, [133, 47, 1126]),
    project_manager: inOrder(ratesShown, [163, 61, 1148]), member: inOrder(ratesShown, [193, 75, 1170]),
    admin: { detailed: adminRows("detailed", 128, 131), summary: adminRows("detailed", 129, 132), weekly: adminRows("detailed", 130, 133),
        attendance: adminRows("detailed", 144), expenses: adminRows("attendance-expenses-shared", 162) },
    // No recording shows amounts to a person who holds both roles.
    "team_manager+project_manager": Object.fromEntries(Object.entries(inOrder("capabilities-sweep-team-manager-project-manager-reference-20261216003331358.json", [89, 41, 595]))
        .map(([kind, [hidden]]) => [kind, [hidden]])),
};

/** The rows of live-settings-overtime.json that show each role an attendance report while overtime is counted by the week. */
const answeredWeeks = { owner: 17, admin: 26, team_manager: 28, member: 21 };

/** The recorded row that shows this role a report of this kind in these settings, with or without amounts, or undefined. */
export function answeredReport(kind, role, body, { overtimeCalculationPeriod }) {
    if (kind === "attendance" && overtimeCalculationPeriod === "WEEKLY") return answeredWeeks[role] && "spec/evidence/recordings/live-settings-overtime.json#/rows/" + answeredWeeks[role];
    return answeredRows[role]?.[kind]?.[Number(amountReports.includes(kind) && reportMeasures(body)[0] !== "HIDE_AMOUNT")];
}

/** The rows of live-other-types.json with a weekStart that is no day, for the reports that no other recording has with one. */
const strangeWeeks = { weekly: 225, attendance: 258, expenses: 285 };

/** Whether a bound names an instant that the calendar and the clock have. */
export const realInstant = (bound) => {
    const at = instant.test(bound) ? Date.parse(bound.replace(/Z?$/, "Z")) : NaN;
    return Number.isFinite(at) && new Date(at).toISOString().slice(0, 19) === bound.slice(0, 19);
};
const unread = (reason, parameter) => outside(reason, parameter) ?? null;

/**
 * The measured refusal of a report request, undefined when Clockify computes the report, and null with a reason (outside) when no
 * recording shows what Clockify answers. `source` names the recorded row of a refusal that emulator-measured-refusals does not hold, and
 * `inferred` marks a recorded text for a request that no recording has.
 */
export function reportRefusal(kind, body, { role, settings = {} }) {
    if (!plain(body)) return unread("A report needs a body.", "body");
    if (typeof body.billable === "string" && !/^(true|false)?$/i.test(body.billable)) return refuse(400, "Could not parse JSON");
    const blank = ["zoomLevel", "dateRangeType", "weekStart", ...(kind === "expenses" ? ["sortColumn"] : [])].find((key) => body[key] === "");
    if (blank) return unread("No recording shows a report with an empty " + blank + ".", "body." + blank);
    const errors = fieldErrors(kind, body);
    if (errors.length) return refuse(400, errors.join(", "));
    if (kind === "detailed" && body.detailedFilter?.pageSize > maxReportPageSize) return refuse(400, "Maximum page size is 1,000");
    const { dateRangeStart, dateRangeEnd, timeZone } = body;
    // live-more-time-forms.json rows 100 to 155: a time without a zone is accepted, and one without seconds is not. live-other-types.json rows 143, 144,
    // 176, 177, 209, 210, 242, 243, 267 and 268: neither is a number.
    const wrongForm = (bound) => zoneOffset.test(String(bound).slice(10)) || /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}Z)?$/.test(bound), number = (bound) => /^\d+$/.test(bound);
    if (wrongForm(dateRangeStart) || [dateRangeStart, dateRangeEnd].some(number) || (wrongForm(dateRangeEnd) && !["weekly", "attendance"].includes(kind))) return refuse(501, invalidDate);
    // For a weekly or an attendance report only a wrong start of these forms is recorded, so the refusal of the same text as its end is inferred.
    if (wrongForm(dateRangeEnd)) return { ...refuse(501, invalidDate), inferred: true };
    const unreal = ["dateRangeStart", "dateRangeEnd"].find((key) => !realInstant(body[key]));
    if (unreal) return unread("No recording shows a report whose " + unreal + " is not an instant.", "body." + unreal);
    if (timeZone != null && !knownZone(timeZone)) return refuse(501, "The specified report time zone is invalid.");
    const from = wallClockInstant(dateRangeStart, "UTC"), to = wallClockInstant(dateRangeEnd, "UTC");
    if (from > to) return refuse(501, backwards);
    if (kind !== "expenses" && body[kind + "Filter"] == null) {
        return refuse(501, "Please provide " + { detailed: "detailed filter", summary: "summary filter", weekly: "weekly filter", attendance: "filters" }[kind] + ".");
    }
    if (body.users?.status != null && !["ALL", "ACTIVE", "INACTIVE", "PENDING", "ACTIVE_WITH_PENDING"].includes(body.users.status) ||
        body.tasks?.status === "ARCHIVED") return refuse(501, "Status is not valid!");
    const filter = filterRefusal(kind, body, from, to);
    if (filter === null) return null;
    if (filter) return refuse(501, filter);
    if (kind === "attendance") {
        const stray = Object.entries(body.attendanceFilter).find(([name, value]) => value != null && (name === "groups" ? !Array.isArray(value) :
            /Filters$/.test(name) && !(Array.isArray(value) && value.every(plain))));
        if (stray) return unread("Recorded attendance reports send groups and comparisons as lists.", "body.attendanceFilter." + stray[0]);
        if (from % day || (to + 1) % day) {
            return refuse(501, "dateRangeStart must be at the beginning of a day, and dateRangeEnd must be at the end of a day. " +
                "Example: [2026-02-02T00:00:00.000Z - 2026-02-05T23:59:59.999Z]");
        }
        const weekly = settings.overtimeCalculationPeriod === "WEEKLY", [first, second] = body.attendanceFilter.groups ?? [];
        if (weekly && (to + 1 - from) / day % 7) {
            return { ...refuse(501, "When overtime calculation period is set to WEEKLY, whole week(s) must be selected for date range. " +
                "Example: [2026-02-02T00:00:00.000Z - 2026-02-08T23:59:59.999Z]"), source: "spec/evidence/recordings/live-settings-overtime.json#/rows/19" };
        }
        if (body.attendanceFilter.pageSize > maxAttendancePageSize) return refuse(501, "Maximum page size is 201");
        if (settings.adminOnlyPages?.includes?.("REPORTS") && role === "member") {
            return { ...refuse(403, "You don't have a permission for that action", 403), source: cassettes + "capabilities-sweep-member-reports-off-20261214040456452.json#rows/75" };
        }
        if (comparedColumns.some((name) => body.attendanceFilter[name]?.some((item) => Number.isNaN(Number(item.value))))) {
            return refuse(500, "Error occurred while generating report", 500);
        }
        if (!body.attendanceFilter.groups?.length && body.attendanceFilter.sortColumn === "GROUP") {
            return refuse(400, "When data is not grouped, sort column value cannot be GROUP");
        }
        if (first === "DATE" && second === "WEEK") {
            return { ...refuse(400, "WEEK group cannot be subgroup of DATE group"), source: "spec/evidence/recordings/live-attendance-groups.json#/rows/21" };
        }
        if (["USER_GROUP", "PROJECT", weekly ? "DATE" : "WEEK"].includes(first)) {
            // The one that the request has as its second group stands first in the text (live-attendance-groups.json row 20, live-settings-overtime.json row 31).
            const allowed = (weekly ? ["WEEK", "USER"] : ["USER", "DATE"]).toSorted((a, b) => (b === second) - (a === second));
            return { ...refuse(501, "When overtime calculation period is set to " + (weekly ? "WEEKLY" : "DAILY") + ", first group must be from the following groups " + allowed),
                ...(weekly && { source: "spec/evidence/recordings/live-settings-overtime.json#/rows/29" }) };
        }
        if (!weekly && ["USER_GROUP", "PROJECT", "WEEK"].includes(second)) {
            return { ...refuse(501, "Attendance report supports only following groups: USER,DATE"), source: "spec/evidence/recordings/live-attendance-groups.json#/rows/18" };
        }
    }
    const noDay = body.weekStart != null && !weekdays.includes(body.weekStart) && { ...refuse(500, "Error occurred while generating report", 500),
        ...(strangeWeeks[kind] && { source: "spec/evidence/recordings/live-other-types.json#/rows/" + strangeWeeks[kind] }) };
    if (!amountReports.includes(kind)) return noDay || undefined;
    const measures = reportMeasures(body);
    if (settings.onlyAdminsSeeBillableRates === true && !administers(role)) {
        if (measures.some((measure) => measure !== "HIDE_AMOUNT")) return refuse(403, "You don't have a permission for that action", 403);
        if (body.amounts) return unread("No recording shows an empty list of amounts to a role that may not see the rates.", "body.amounts");
    }
    // cassettes/elevation/capabilities-sweep-cost-rates-off-20261214011217437.json rows 105 and 109. The cassettes keep no text.
    if (settings.isCostRateActive === false && measures.some((measure) => ["COST", "PROFIT"].includes(measure))) {
        return refuse(501, "unknown: Clockify's refusal text is not recorded. Cost rates are off in this workspace.");
    }
    if (body.detailedFilter?.auditFilter && body.detailedFilter.auditFilter.durationShorter == null) {
        return refuse(400, 'Cannot invoke "java.lang.Boolean.booleanValue()" because "durationShorter" is null');
    }
    if (body.detailedFilter?.sortColumn === "USER_DATE" || noDay) return noDay || refuse(500, "Error occurred while generating report", 500);
}
