// Shared reports: who may save, see, change and open them, what Clockify stores, and the report that a link opens.
// Every rule was measured in spec/evidence/recordings/report-surface-attendance-expenses-shared.json (row.case shared.*)
// unless a comment names another file. "live" is live-shared-reports.json.
import { isDeepStrictEqual } from "./entry-shapes.mjs";
import { administers } from "./emulator-controls.mjs";
import { isoSeconds } from "./emulator-member-profiles.mjs";
import { inSetOrder } from "./emulator-people-rules.mjs";
import { invalidDate, linkRangeRefusal, realInstant, reportRefusal } from "./emulator-report-rules.mjs";
import { profile } from "./emulator-report-entries.mjs";
import { report } from "./emulator-reports.mjs";
import { find, nameTaken, outside, plain, refused, text, weekStartOf } from "./emulator-values.mjs";

/** The report that a type of shared report opens. */
const kinds = { SUMMARY: "summary", DETAILED: "detailed", WEEKLY: "weekly", EXPENSE_DETAILED: "expenses" };
const reportTypes = "DETAILED, WEEKLY, SUMMARY, SCHEDULED, EXPENSE_DETAILED, EXPENSE_RECEIPT, PTO_REQUESTS, TOIL_REQUESTS, PTO_BALANCE, ATTENDANCE, INVOICE_EXPENSE, " +
    "INVOICE_TIME, PROJECT, TEAM_FULL, TEAM_LIMITED, TEAM_GROUPS, INVOICES, KIOSK_PIN_LIST, KIOSK_ASSIGNEES, USER_DATA_EXPORT";
const typeRefusal = "saveSharedReportV1.arg0.type: You entered invalid value for field : 'type'. Value must be from the following set: [" + reportTypes + "]";
const refuse = (code, message, http = 400) => ({ http, code, message });
/** Clockify saves a name of two characters, also two spaces (live-empty-texts.json row 177), although its refusal of an empty one asks for more than two. */
const sized = (name) => typeof name === "string" && name.length >= 2, unsized = "Recorded names are texts of two or more characters.";
const forbidden = refuse(403, "You don't have a permission for that action", 403), missing = refuse(404, "NOT FOUND", 404);
const failed = refuse(500, "Error occurred while generating report", 500);
const audiences = ["visibleToUsers", "visibleToUserGroups"];
const listFilters = ["ALL", "ALL_ADMIN", "CREATED_BY_ME", "SHARED_WITH_ME"];
const wholePage = (value) => value === undefined || /^\d+$/.test(value);
const exportTypes = ["JSON", "JSON_V1", "PDF", "CSV", "XLSX", "ZIP"], bounds = ["dateRangeStart", "dateRangeEnd"], order = ["sortColumn", "sortOrder"];

/** Whether a report names this person, or a user group that has the person at this moment (live-group-shared-report.json rows 15 to 30). */
const names = (row, userId, groups) => Boolean(row.visibleToUsers?.includes(userId) || row.visibleToUserGroups?.some((id) => find(groups, id)?.userIds?.includes(userId)));

/** Whether a query has a key that no recording covers, with the reason noted. */
function strayQuery(query, keys) {
    const key = Object.keys(query).find((name) => !keys.includes(name));
    if (key !== undefined) outside("No recording covers the query parameter " + key + " here.", "query." + key);
    return key !== undefined;
}

/** The filters by ID that a recorded shared report has. */
const lists = ["projects", "users", "clients", "tasks", "tags", "userGroups", "currency"];
/** The values in such a filter: the first of each is the recorded one. The rules of the reports check `contains`, and the status of people. */
const statuses = { userGroups: ["ALL", "ACTIVE", "INACTIVE", "PENDING", "DECLINED"] }, statusesOf = (key) => statuses[key] ?? ["ALL", "ACTIVE", "ARCHIVED"];
const tagPlaces = ["CONTAINS", "CONTAINS_ONLY", "DOES_NOT_CONTAIN"];
/** The stored list of amounts. A report without amounts has the earned ones all the same (live-open-existing-reports.json row 35, live-open-shared-filter.json rows 14 and 16, held out). */
const storedAmounts = ({ amountShown }) => [amountShown === "HIDE_AMOUNT" ? "EARNED" : amountShown ?? "EARNED"];
/**
 * The other parts of a filter with Clockify's default. A new report stores each value as it was sent, and the default for null (live-everyday-gaps.json rows 92
 * to 167, all of a SUMMARY report).
 */
const defaults = { billable: null, archived: null, description: null, withoutDescription: false, sortOrder: "DESCENDING", rounding: false, approvalState: "ALL", invoicingState: "ALL",
    dateRangeType: null, zoomLevel: "WEEK", weekStart: "MONDAY" };
const flag = [true, false], sentValues = { billable: flag, archived: flag, withoutDescription: flag, rounding: flag, sortOrder: ["DESCENDING", "ASCENDING"], approvalState: ["ALL", "UNAPPROVED", "APPROVED"],
    invoicingState: ["ALL", "UNINVOICED", "INVOICED"], dateRangeType: ["ABSOLUTE"], zoomLevel: ["WEEK"], weekStart: ["MONDAY"], timeFormat: ["HOUR24"], dateFormat: ["DD/MM/YYYY", "YYYY-MM-DD"] };
/** The values beside the defaults that the recording has. The twin takes the others for stored in the same way. */
const recordedValues = { billable: true, archived: false, rounding: true, sortOrder: "ASCENDING", approvalState: "UNAPPROVED", invoicingState: "UNINVOICED", dateRangeType: "ABSOLUTE" };

function writeProblem(body, creating) {
    const keys = ["name", "isPublic", "fixedDate", "type", "filter", ...audiences];
    const extra = Object.keys(body).find((key) => !keys.includes(key));
    if (extra) return ["No recording saves a shared report with " + extra + ".", "body." + extra];
    if (["isPublic", "fixedDate"].some((key) => body[key] != null && typeof body[key] !== "boolean")) return ["isPublic and fixedDate are true or false.", "body.isPublic"];
    const list = audiences.find((key) => body[key] != null && !(Array.isArray(body[key]) && body[key].every(text)));
    if (list) return [list + " is a list of IDs.", "body." + list];
    if (!creating) return;
    if (bounds.some((key) => body.filter[key] == null)) return ["No recording saves a shared report with one bound of its range.", "body.filter"];
    const { filter, type } = body, own = { SUMMARY: "summaryFilter", DETAILED: "detailedFilter", WEEKLY: "weeklyFilter" }[type];
    const known = { summaryFilter: ["groups"], detailedFilter: ["page", "pageSize"], weeklyFilter: ["group", "subgroup"] };
    const sent = own ? ["description", "amounts", ...Object.keys(sentValues)] : [], ids = own ? lists : ["projects", "users"];
    const accepted = [...bounds, "timeZone", "exportType", "amountShown", ...ids, ...sent, ...(own ? [own] : ["page", "pageSize"])];
    const other = Object.keys(filter).find((key) => !accepted.includes(key)) ?? (own && Object.keys(filter[own]).find((key) => !known[own].includes(key)));
    if (other) return ["No recording shows how Clockify stores " + other + " of a shared report. Leave it out, or give this request a reply of your own in the test.", "body.filter." + other];
    const value = sent.find((key) => filter[key] != null && !(key === "description" ? text(filter[key]) : key === "amounts" ? isDeepStrictEqual(filter[key], ["EARNED"]) && isDeepStrictEqual(filter[key], storedAmounts(filter)) : sentValues[key].includes(filter[key])));
    if (value) return ["No recording shows how Clockify stores this value of " + value + " in a shared report. " + (value === "description" ? "Send a text that is not empty." :
        "Send " + (value === "amounts" ? "[\"EARNED\"] with amountShown EARNED or HIDE_AMOUNT, or leave it out" : sentValues[value].join(" or ")) + "."), "body.filter." + value];
    const short = lists.find((key) => filter[key] != null && !(Object.keys(filter[key]).toSorted().join() === (key === "tags" ? "containedInTimeentry," : "") + "contains,ids,status" && Array.isArray(filter[key].ids) && filter[key].ids.every(text)));
    if (short) return ["A shared report is recorded with " + short + " only as a list of ids together with contains and status" + (short === "tags" ? " and containedInTimeentry." : "."), "body.filter." + short];
    const strange = lists.find((key) => filter[key] != null && key !== "users" && !statusesOf(key).includes(filter[key].status));
    if (strange) return ["No recording has this status in a filter of " + strange + ". Send " + statusesOf(strange).join(", ") + ".", "body.filter." + strange + ".status"];
    if (filter.tags && !tagPlaces.includes(filter.tags.containedInTimeentry)) return ["No recording has this value of containedInTimeentry. Send " + tagPlaces.join(", ") + ".", "body.filter.tags.containedInTimeentry"];
}

/** What Clockify refuses, undefined for an accepted request, and null with a reason (outside) for one that no recording covers. */
export function sharedReportRefusal(verb, params, { query = {}, body }, { role, userId, seed, settings }) {
    const unknown = (reason, parameter) => outside(reason, parameter) ?? null;
    if (verb === "list") {
        if (strayQuery(query, ["page", "pageSize", "sharedReportsFilter"])) return null;
        if (query.sharedReportsFilter !== undefined && !listFilters.includes(query.sharedReportsFilter)) return failed;
        // cassettes/elevation/capabilities-sweep-member-rates-on-20261214044552030.json row 1606: his own report, when there is no other.
        if (role === "project_manager" && (query.sharedReportsFilter !== undefined || seed.sharedReports?.some((row) => row.userId !== userId))) {
            return unknown("A project manager's list is recorded without sharedReportsFilter, in a workspace without shared reports of other users.",
                query.sharedReportsFilter === undefined ? "seed.sharedReports" : "query.sharedReportsFilter");
        }
        if (query.pageSize === "0") return refuse(400, "getSharedReportsV1.arg2: Page size must be a positive value.");
        return [query.page, query.pageSize].every(wholePage) ? undefined : unknown("Recorded pages are whole numbers.", "query.page");
    }
    const target = seed.sharedReports?.find((row) => row.id === params.sharedReportId), own = target?.userId === userId;
    if (verb !== "view" && Object.keys(query).length) return unknown("Shared report writes are recorded without query parameters.", "query." + Object.keys(query)[0]);
    if (["create", "update"].includes(verb) && !plain(body)) return unknown("A shared report write needs a JSON object.", "body");
    if (verb === "create") {
        const { filter, name, type } = body;
        const broken = filter == null ? 'Cannot invoke "com.clockify.adapter.http.requests.v1.ReportFilterV1.getExportType()" because "this.filter" is null' :
            name === "" ? "saveSharedReportV1.arg0.name: Name must contain more than 2 characters" :
            type == null || (text(type) && !reportTypes.split(", ").includes(type)) ? typeRefusal :
            // live row 24, which has the two sentences in the other order in its first recording
            plain(filter) && bounds.every((key) => filter[key] == null) ? bounds.toReversed().map((key) => "saveSharedReportV1.arg0.filter." + key + ": Field " + key + " is required").join(", ") : undefined;
        // The owner gets these refusals in live-shared-reports.json rows 20 to 24, and for an empty name in live-empty-texts.json row 175. An admin gets the same
        // ones here, which is inferred. For a role below administrator the twin does not know whether the refusal of the role comes first.
        if (broken) return administers(role) ? refuse(400, broken) : unknown("The twin has no rule for what a role below administrator gets for a shared report with this body.", "body");
        if (type === "ATTENDANCE" && administers(role)) return failed;
        if (!Object.hasOwn(kinds, type) || !plain(filter)) return unknown("Shared reports are recorded for " + Object.keys(kinds).join(", ") + ".", "body.type");
        if (name != null && !sized(name)) return unknown(unsized, "body.name");
        const refusal = reportRefusal(kinds[type], filter, { role, settings });
        if (refusal === null) return null;
        if (refusal && ![403, 501].includes(refusal.code)) return unknown("No recording shows this filter in a shared report.", "body.filter");
        if (refusal) return { ...refuse(refusal.code, refusal.message, refusal.status), inferred: refusal.inferred };
        if (!administers(role) && (type === "EXPENSE_DETAILED" || filter.amountShown === "HIDE_AMOUNT")) {
            return unknown("No recording shows this role saving a report without amounts.", "role");
        }
        if (nameTaken(seed.sharedReports, name)) return refuse(501, "Report with name " + name + " already exists.");
        const problem = writeProblem(body, true);
        return problem && unknown(...problem);
    }
    if (verb === "update" && (body.name == null || body.name === "")) {
        return refuse(400, "updateSharedReportV1.arg0.name: Name " + (body.name === "" ? "must contains more than 2 characters" : "can't be empty."));
    }
    if (verb === "view" && query.exportType && !exportTypes.includes(query.exportType)) {
        return refuse(400, "generateSharedReportV1.arg5: You entered invalid value for field : 'exportType'. Value must be from the following set: [" + exportTypes.join(", ") + "]");
    }
    if (!target) return missing;
    if (verb === "view") {
        if (strayQuery(query, ["exportType", "page", "pageSize", ...bounds, ...order])) return null;
        // Without exportType the reply is JSON too (live row 58), and JSON_V1 gives the same one (live-small-gaps.json row 26). openReport has the one of an empty exportType.
        if (!["JSON", "JSON_V1", "", undefined].includes(query.exportType)) return unknown("Opening a shared report is recorded only as JSON.", "query.exportType");
        // A public report opens for everybody (reads-uncalled-*.json), a private one for its author and those whom it names, and for no one else, the
        // owner of the workspace included (live rows 27 to 45).
        if (target.isPublic !== true && !own && !names(target, userId, seed.groups)) {
            const stranger = target.visibleToUserGroups?.find((id) => !find(seed.groups, id));
            if (stranger) return unknown("The shared report names user group " + stranger + ", whose members the twin does not know.", "seed.groups");
            return role === "project_manager" ? unknown("No recording shows a project manager who opens a private shared report.", "role") : forbidden;
        }
        if (bounds.every((key) => query[key] === undefined)) return undefined;
        if (bounds.some((key) => query[key] === undefined)) return unknown("No recording opens a shared report with one bound of a range.", "query.dateRangeStart");
        // Unlike a report, a link takes an offset, and refuses a time without a zone (live-more-time-forms.json rows 179 to 185).
        const { dateRangeStart: start, dateRangeEnd: end } = query, locked = target.fixedDate === true;
        if (!end.endsWith("Z") || !realInstant(end)) return unknown("Recorded links have the end of a range in UTC, such as 2026-12-31T23:59:59.999Z.", "query.dateRangeEnd");
        if (/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(Z|:\d{2}([+-]\d{4})?))?$/.test(start)) {
            return locked ? unknown("The link has locked dates, and it refuses this form of a time. No recording shows which refusal comes first.", "query.dateRangeStart") : refuse(501, invalidDate);
        }
        const inZone = start.replace(/[+-]\d{2}:\d{2}$/, "Z");
        if (!inZone.endsWith("Z") || !realInstant(inZone)) return unknown("No recording opens a link with this form of a time.", "query.dateRangeStart");
        if (locked) return refuse(501, "Can't edit range when dates are locked.");
        const wrong = linkRangeRefusal(kinds[target.type], Date.parse(start), Date.parse(end));
        return wrong ? { ...refuse(501, wrong), inferred: !["WEEKLY", "SUMMARY"].includes(target.type) } : wrong;
    }
    if (!text(target.userId)) return unknown("The seeded shared report needs the user who made it.", "seed.sharedReports");
    if (!own && (verb === "delete" || !administers(role))) return forbidden;
    if (verb === "delete") return undefined;
    if (!sized(body.name)) return unknown(unsized, "body.name");
    if (nameTaken(seed.sharedReports, body.name, target)) return refuse(501, "Report with name " + body.name + " already exists.");
    const problem = writeProblem(body, false);
    return problem && unknown(...problem);
}

/** Clockify keeps the IDs of a filter in a set too (live-user-field-values.json row 15). */
const kept = (part) => part ? { ...part, ids: inSetOrder(part.ids) } : null;
/** The recorded set holds people. No recording has a filter with two projects, so their order is inferred. So is a stored part with another value or in another type than the recorded ones. */
const inferredFilter = (filter, type) => lists.some((key) => filter[key] && key !== "users" && (filter[key].ids?.length > 1 || (key !== "projects" && type !== "SUMMARY"))) ||
    lists.some((key) => filter[key] && (filter[key].contains !== "CONTAINS" || filter[key].status !== "ALL" || (filter[key].containedInTimeentry ?? "CONTAINS") !== "CONTAINS")) ||
    !["EARNED", ...(["SUMMARY", "DETAILED"].includes(type) ? ["HIDE_AMOUNT"] : []), undefined, null].includes(filter.amountShown) ||
    Object.keys(defaults).some((key) => filter[key] != null && filter[key] !== defaults[key] && (type !== "SUMMARY" || (key !== "description" && filter[key] !== recordedValues[key])));
/**
 * The saved filter: every field, with Clockify's defaults and the time zone and formats of the author. The week starts on MONDAY (live row 13), which the
 * lists of people show in the settings of every recorded author, also of the one whose own week starts on WEDNESDAY (live-addon-week-starts.json rows 0 to 4).
 */
function storedFilter(body, ctx) {
    const { filter, type } = body, { timeZone, timeFormat = "HOUR24", dateFormat = "DD/MM/YYYY" } = profile(ctx);
    const amountShown = filter.amountShown ?? "EARNED", part = (name, wanted, extra) => type === wanted ? { ...filter[name], ...extra } : null;
    return {
        ...Object.fromEntries(bounds.map((key) => [key, filter[key].replace(/Z?$/, "Z")])), ...Object.fromEntries(lists.map((key) => [key, kept(filter[key])])),
        ...Object.fromEntries(Object.entries(defaults).map(([key, value]) => [key, filter[key] ?? value])),
        detailedFilter: part("detailedFilter", "DETAILED", { sortColumn: "DATE", auditFilter: null, options: { totals: "CALCULATE" } }),
        summaryFilter: part("summaryFilter", "SUMMARY", { sortColumn: "GROUP", summaryChartType: "BILLABILITY" }), weeklyFilter: part("weeklyFilter", "WEEKLY"),
        attendanceFilter: null, exportType: "JSON_V1", amounts: storedAmounts(filter), amountShown, customFields: null, userLocale: null, timeZone: filter.timeZone ?? timeZone ?? null,
        timeFormat: filter.timeFormat ?? timeFormat, dateFormat: filter.dateFormat ?? dateFormat,
    };
}

const given = (query, keys) => Object.fromEntries(keys.filter((key) => query[key] !== undefined).map((key) => [key, query[key]]));
/**
 * A filter that Clockify has read back from its store: whole seconds lose their milliseconds, the range has a type, and a report without amounts has none in its
 * list (live-open-shared-filter.json rows 15 and 17, held out: no readable recording opens such a link).
 */
const readBack = (filter) => filter && { ...filter, ...(filter.amountShown === "HIDE_AMOUNT" && { amounts: [] }), dateRangeStart: filter.dateRangeStart.replace(".000Z", "Z"), dateRangeEnd: filter.dateRangeEnd.replace(".000Z", "Z"), dateRangeType: "ABSOLUTE" };
/**
 * What a write and an opened link show of the report itself. Clockify keeps the people in a Java HashSet: an update answers with another order than it got
 * (reads-effect-e2-admin.json row 67, held out: no readable recording shows it), and the link of live-group-shared-report.json rows 32 and 35 has the order of their places (context.idBuckets).
 */
const envelope = (body) => ({ name: body.name ?? null, isPublic: body.isPublic ?? false, visibleToUserGroups: body.visibleToUserGroups ?? null,
    visibleToUsers: body.visibleToUsers ? inSetOrder(body.visibleToUsers) : null, fixedDate: body.fixedDate ?? false });

/** Administrators get public reports in every list but their own; other roles get them only from ALL_ADMIN. */
function listed(row, { role, userId, state }, filter) {
    const own = row.userId === userId;
    if (filter === "CREATED_BY_ME" || own) return own && filter !== "SHARED_WITH_ME";
    return names(row, userId, state.groups) || (row.isPublic === true && (administers(role) || filter === "ALL_ADMIN"));
}

function listReports({ query, page }, ctx) {
    const { state } = ctx, filter = query.sharedReportsFilter ?? "ALL";
    // An ID that names nobody is left out (live row 26).
    const viewers = (ids, table) => (ids ?? []).filter((id) => find(table, id)).map((id) => ({ id, name: nameOf(table, id) }));
    const nameOf = (rows, id) => rows.find((row) => row.id === id)?.name;
    // The people stand by ID: live-group-shared-report.json rows 33, 34 and 36 have the order of live-people-filters.json row 65.
    const byId = (a, b) => (a.id > b.id) - (a.id < b.id);
    const rows = state.sharedReports.filter((row) => listed(row, ctx, filter));
    if (rows.some((row) => !text(row.userId))) return refused("A list needs the author of each seeded shared report.", "seed.sharedReports");
    if (state.sharedReports.some((row) => row.visibleToUserGroups?.some((id) => !find(state.groups, id)))) {
        return refused("A list needs each user group that a seeded shared report names.", "seed.groups");
    }
    const key = (row) => row.name == null ? "" : row.name.toLowerCase();
    rows.sort((a, b) => (key(a) > key(b)) - (key(a) < key(b)));
    const items = page(rows, false, { page: Number(query.page) || 1, pageSize: Number(query.pageSize ?? 50) }, Infinity);
    return { reports: items.map((row) => ({
        reportAuthor: nameOf(state.users, row.userId) ?? null, name: row.name ?? null, link: "https://developer.clockify.me/shared/" + row.id, id: row.id,
        visibleToUsers: viewers(row.visibleToUsers, state.users).toSorted(byId), fixedDate: row.fixedDate ?? false, type: row.type,
        visibleToUserGroups: viewers(row.visibleToUserGroups, state.groups), isPublic: row.isPublic })), count: rows.length };
}

/** What Clockify adds to the saved filter of an opened link, the same in all 27 recorded links (live rows 27 to 79, reads-uncalled-*.json). */
const opened = { schedulingFilter: null, userCustomFields: null, showEstimate: false, kioskIds: [], timeEntryType: [], includeUsersWithoutTime: false, sortUsersWithoutTime: false,
    colors: {}, timeViewMode: "TIME_SENSITIVE_VIEW" };
/**
 * The columns and charts that a link shows: one set for each type in every recorded link, here in the order of live-shared-reports.json rows 27, 29 and
 * 33. A set of Java stands in the order of its hashes. Elements with one hash place, such as KIOSK and DECIMAL_DURATION, have an order that each link
 * keeps, and two links of one request have different ones (live-inactive-field-link.json rows 14, 15, 18 and 20).
 */
const visibleElements = { SUMMARY: "NOTES, DECIMAL_DURATION, PIE_CHART_3, BAR_CHART, PIE_CHART_2, PIE_CHART_1, DURATION", WEEKLY: "TOTAL, NOTES, SUBGROUP",
    DETAILED: "START_TIME, BILLABLE_AMOUNT, APPROVAL, END_DATE, KIOSK, DECIMAL_DURATION, APPROVAL_SUBMISSION_TIME, EMAIL, INVOICED, " +
        "COST_RATE, GROUP, NOTES, INVOICE_ID, BILLABLE, END_TIME, DESCRIPTION, BREAK, APPROVAL_TIME, TYPE, APPROVED_BY, " +
        "COST_AMOUNT, PROJECT, TASK, APPROVAL_DATE, APPROVAL_SUBMISSION_DATE, PROFIT, START_DATE, USER, CLIENT, BILLABLE_RATE, " +
        "TAGS, DURATION" };
/**
 * A custom field of the time entries, as the link of a detailed report lists it, in the order of the list of fields. It never has the defaults of the
 * projects: the list shows one in the same workspace, before and after reads-uncalled-admin.json row 4 (reads-worker-r1-admin.json row 34, held out, and
 * probe-project-records.json row 32). An inactive field is not in this list, but its ID stands in the filters, and an entry shows its value
 * (live-inactive-field-link.json rows 15 to 24). The fields of people are not in the link, although the entries of that row have eight of them.
 */
const definitionOf = ({ id, name, description = null, placeholder = null, allowedValues = [], type, workspaceDefaultValue = null, status }) =>
    ({ id, name, description, placeholder, allowedValues, type, workspaceDefaultValue, status, projectDefaultValues: [] });
const openedParts = { summaryFilter: { page: 1, pageSize: 0 }, detailedFilter: { options: null, quickbooksSelectType: "ALL", addonKey: null, addonTimeEntriesSentStatus: null } };

/** The settings that the copy of the workspace in a link has under the same name. The overtime period changed in both (live-settings-overtime.json rows 50 and 51). */
const copied = ["timeRoundingInReports", "activeBillableHours", "onlyAdminsSeeAllTimeEntries", "onlyAdminsSeeBillableRates", "isCostRateActive", "projectLabel", "taskLabel",
    "invoicingEnabled", "decimalFormat", "numberFormat", "currencyFormat", "workingDays", "expensesEnabled", "adminOnlyPages", "kioskAuthType", "kioskAutologinEnabled", "timeViewMode",
    "overtimeCalculationPeriod", "multiFactorEnabled", "lockTimeEntries"];
/**
 * Settings that the copy has under another name, with the value of the workspace in all 33 recorded links. For another value the twin does not know what
 * the copy says: with onlyAdminsCanChangeBillableStatus on, a link still says false in both places (live-settings-billable-expense.json rows 28 and 29).
 */
const renamed = { kioskEnabled: false, onlyAdminsSeePublicProjectsEntries: false, trackTimeDownToSecond: true, automaticLock: null, lockTimeEntries: null };

/**
 * What all recorded links say about the settings that the copy takes from the workspace. Only the overtime period is recorded before and after a change
 * (DAILY and WEEKLY), and the recorder masked the three labels. With another value here the answer is inferred.
 */
const recordedCopy = { activeBillableHours: true, monthlyOTCalculationPeriod: false, timeRoundingInReports: false, onlyAdminsSeeAllTimeEntries: false, onlyAdminsSeeBillableRates: true, isCostRateActive: true, costRateActive: true,
    rounding: { roundingType: "NEAREST", minutes: 15 }, approvalEnabled: true, invoicingEnabled: true, decimalFormat: false, breaksEnabled: true,
    schedulingSettings: { enabled: true, everyoneCanSeeAllAssignments: false, canSeeBillableAndCostAmount: false }, numberFormat: "PERIOD_COMMA", currencyFormat: "VALUE_SPACE_CURRENCY",
    workingDays: ["FRIDAY", "MONDAY", "THURSDAY", "TUESDAY", "WEDNESDAY"], expensesEnabled: true, adminOnlyPages: [], kioskAuthType: null, kioskAutologinEnabled: false,
    timeViewMode: "TIME_SENSITIVE_VIEW", workCapacity: 28800, multiFactorEnabled: false, timeOffEnabled: true, expenseApprovalEnabled: true, approvalRoles: ["ADMIN", "TEAM_MANAGER"] };
const inOrder = (value) => Array.isArray(value) ? value.toSorted() : value;

/** The copy of the workspace in the link of a shared report, or a reason. What stands here as a value is the same in all recorded links. */
function workspaceCopy({ id, name, imageUrl, currencies, workspaceSettings: settings }) {
    const { round: { round = "Round to nearest", minutes = "15" } = {}, overtimeCalculationPeriod: period = "DAILY", workCapacity = "PT8H", isCostRateActive, activeBillableHours } = settings;
    const other = Object.keys(renamed).find((key) => (settings[key] ?? renamed[key]) !== renamed[key]) ?? (round === "Round to nearest" ? undefined : "round");
    if (other) return refused("No recording opens the link of a shared report with this value of " + other + ", and the copy of the workspace in it has another name for that setting.", "settings." + other);
    const { approvalEnabled, approvalRoles = [] } = settings.expenseApprovalSettings ?? {}, timeOffEnabled = settings.timeOff?.active, currency = currencies.find((row) => row.isDefault);
    const workspaceSettings = { ...given(settings, copied), projectGroupingLabel: settings.customLabels?.projectGroupingLabel, workCapacity: isoSeconds(workCapacity),
        approvalEnabled: settings.approvalSettings?.approvalEnabled, breaksEnabled: settings.breakSettings?.breaksEnabled, costRateActive: isCostRateActive, timeOffEnabled, isTimeOffEnabled: timeOffEnabled,
        schedulingSettings: given(settings.schedulingSettings ?? {}, ["enabled", "everyoneCanSeeAllAssignments", "canSeeBillableAndCostAmount"]),
        expenseApprovalEnabled: approvalEnabled, expenseApprovalSettings: { approvalEnabled, approvalRoles, levels: [{ level: 1, roles: approvalRoles }] },
        rounding: { roundingType: "NEAREST", minutes: Number(minutes) }, trackTimeDownToSeconds: true, onlyAdminsCanSeeAndChangeBillableStatus: false, onlyAdminsSeePublicProjectEntries: false,
        kiosksEnabled: false, lockDate: null, legacyDecimalDuration: false, whitelistedForLegacyDecimalDuration: false };
    return { id, name, imageUrl, workspaceSettings, currencyId: currency.id, currency: currency.code, activeBillableHours, trackTimeDownToSeconds: true, organizationLink: null,
        aggregateTimeViewEnabled: false, dailyOTCalculationPeriod: period === "DAILY", weeklyOTCalculationPeriod: period === "WEEKLY", monthlyOTCalculationPeriod: period === "MONTHLY" };
}

/**
 * The report behind a link, computed as its author sees it: live-shared-reports.json rows 39, 43 and 44 show amounts to roles that may not see them.
 * A range, a page and an order in the query replace the saved ones for this reply (live rows 60 to 64). In filters the first day of the week and the time
 * zone are those of the author, whoever opens the link (live rows 27, 33, 34, 39 and 44).
 */
function openReport(row, { query, page, headers }, ctx) {
    if (!plain(row.filter)) return refused("Opening a shared report needs its saved filter: create it in the twin, or seed it with filter.", "seed.sharedReports");
    if (!["SUMMARY", "DETAILED", "WEEKLY"].includes(row.type)) return refused("Recorded links open SUMMARY, DETAILED and WEEKLY reports.", "seed.sharedReports");
    const fields = row.type === "DETAILED" ? ctx.state.customFields.filter((field) => field.entityType === "TIMEENTRY") : [];
    const copy = workspaceCopy(ctx.workspace);
    if (typeof copy === "string") return copy;
    const said = { ...copy, ...copy.workspaceSettings, ...copy.workspaceSettings.expenseApprovalSettings };
    if (inferredFilter({ ...row.filter, dateRangeType: null }, row.type) || Object.entries(recordedCopy).some(([key, value]) => !isDeepStrictEqual(inOrder(said[key]), value))) headers["X-Clockify-Emulator-Evidence"] = "inferred";
    // The formats are for exported files. A JSON report has none of them.
    // An offset names the instant, and the report then reads its UTC clock in the zone of the author.
    const range = Object.fromEntries(Object.entries(given(query, bounds)).map(([key, value]) => [key, new Date(value).toISOString()]));
    const { timeFormat, dateFormat, ...body } = structuredClone({ ...row.filter, ...range }), paged = Object.fromEntries(["page", "pageSize"].filter((key) => query[key] !== undefined).map((key) => [key, Number(query[key])]));
    if (Object.keys(paged).length && (row.type !== "DETAILED" || Object.values(paged).some((value) => !(value > 0)))) {
        return refused("Pages of a shared report are recorded for DETAILED, from page 1.", "query.page");
    }
    if (body.detailedFilter) Object.assign(body.detailedFilter, paged, given(query, ["sortColumn"]));
    Object.assign(body, given(query, ["sortOrder"]));
    if (order.some((key) => query[key] !== undefined) && (row.type !== "DETAILED" || reportRefusal("detailed", body, { role: "owner", settings: ctx.workspace.workspaceSettings }) !== undefined)) {
        return refused("Recorded links take the order of a DETAILED report.", "query.sortColumn");
    }
    const author = ctx.state.users.find((user) => user.id === row.userId);
    if (!author) return refused("Opening a shared report needs its author in the seeded roster.", "seed.users");
    const role = author.roles?.some((item) => ["WORKSPACE_OWN", "WORKSPACE_ADMIN"].includes(item?.role)) || (row.userId === ctx.userId && administers(ctx.role)) ? "admin" : undefined;
    if (!role) return refused("Recorded links open reports of an administrator.", "seed.users");
    const older = query.exportType === "";
    if (older && row.type !== "SUMMARY") return refused("With an empty exportType a link is recorded for a SUMMARY report.", "query.exportType");
    // A filter of currencies with a code in place of an ID selects nothing (live-everyday-gaps.json row 141). No recording has an ID.
    const coded = body.currency?.contains === "CONTAINS" && body.currency.ids.length > 0 && body.currency.ids.every((code) => /^[A-Z]{3}$/.test(code));
    // The stored list of amounts says EARNED also for a report without amounts.
    const asked = { ...body, ...(body.amountShown === "HIDE_AMOUNT" && { amounts: null }), ...(coded && { currency: null, projects: { ids: [], contains: "CONTAINS", status: "ALL" } }) };
    const result = report({ kind: kinds[row.type], query: {}, body: asked, page, headers, older }, { ...ctx, userId: row.userId, role });
    if (typeof result === "string") return result;
    const { workspaceId } = ctx, { id, userId, type } = row, parts = Object.entries(openedParts).filter(([part]) => body[part]).map(([part, extra]) => [part, { ...body[part], ...extra }]);
    return { ...result, ...(row.type === "DETAILED" && { customFields: fields.filter(({ status }) => status !== "INACTIVE").map(definitionOf) }),
        filters: { id, workspaceId, userId, ...envelope(row), type, exportVisibleCustomFieldIds: inSetOrder(fields.map((field) => field.id)), exportVisibleUserCustomFieldIds: [], exportVisibleElements: visibleElements[type].split(", "),
            filter: readBack({ ...body, ...Object.fromEntries(parts), ...opened, timeFormat, dateFormat, ...(older && { exportType: "JSON" }) }), activeBillableHours: copy.activeBillableHours, onlyAdminsCanChangeBillableStatus: false, notes: null, originalLang: "EN",
            subscriptionPlan: ctx.workspace.featureSubscriptionType, workspace: copy,
            timezone: author.settings?.timeZone ?? "UTC", dateFormat: author.settings?.dateFormat ?? "DD/MM/YYYY", timeFormat: author.settings?.timeFormat ?? "HOUR24", weekStart: weekStartOf(userId, ctx.state), isAdminOrOwner: true } };
}

/** The answer to a request that sharedReportRefusal accepts. A write is a function that makes the change. */
export function sharedReport(input, ctx) {
    const { verb, params, body } = input, { state, userId, workspaceId, nextId } = ctx, reports = state.sharedReports;
    if (verb === "list") return listReports(input, ctx);
    const index = reports.findIndex((row) => row.id === params.sharedReportId);
    if (verb === "view") return openReport(reports[index], input, ctx);
    const problem = ["create", "update"].includes(verb) ? writeProblem(body, verb === "create") : undefined;
    if (problem) return refused(...problem);
    if (["create", "update"].includes(verb) && !["MONDAY", undefined].includes(profile(ctx).weekStart)) {
        return refused("No recording saves a report of an author whose settings name another first day of the week than MONDAY.", "seed.users");
    }
    if (verb === "create" && inferredFilter(body.filter, body.type)) input.headers["X-Clockify-Emulator-Evidence"] = "inferred";
    if (verb === "create") return () => {
        const { type } = body, row = { id: nextId(), workspaceId, userId, ...envelope(body), type, filter: storedFilter(body, ctx) };
        reports.push(row);
        return row;
    };
    if (verb === "delete") return () => {
        reports.splice(index, 1);
        return null;
    };
    // An update sets every field of the envelope, and keeps the type and the filter. No recording updates a report without amounts.
    const { filter } = reports[index];
    if (filter?.amountShown === "HIDE_AMOUNT") input.headers["X-Clockify-Emulator-Evidence"] = "inferred";
    return () => {
        reports[index] = { ...reports[index], ...envelope(body), ...(filter && { filter: readBack(filter) }) };
        return reports[index];
    };
}
