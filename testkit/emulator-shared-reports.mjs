// Shared reports: who may save, see, change and open them, what Clockify stores, and the report that a link opens.
// Every rule was measured in spec/evidence/recordings/report-surface-attendance-expenses-shared.json (row.case shared.*)
// unless a comment names another file.
import { administers } from "./emulator-controls.mjs";
import { reportRefusal } from "./emulator-report-rules.mjs";
import { profile } from "./emulator-report-entries.mjs";
import { report } from "./emulator-reports.mjs";
import { outside, plain, refused, text } from "./emulator-values.mjs";

/** The report that a type of shared report opens. */
const kinds = { SUMMARY: "summary", DETAILED: "detailed", WEEKLY: "weekly", EXPENSE_DETAILED: "expenses" };
const reportTypes = "DETAILED, WEEKLY, SUMMARY, SCHEDULED, EXPENSE_DETAILED, EXPENSE_RECEIPT, PTO_REQUESTS, TOIL_REQUESTS, PTO_BALANCE, ATTENDANCE, INVOICE_EXPENSE, " +
    "INVOICE_TIME, PROJECT, TEAM_FULL, TEAM_LIMITED, TEAM_GROUPS, INVOICES, KIOSK_PIN_LIST, KIOSK_ASSIGNEES, USER_DATA_EXPORT";
const typeRefusal = "saveSharedReportV1.arg0.type: You entered invalid value for field : 'type'. Value must be from the following set: [" + reportTypes + "]";
const refuse = (code, message, http = 400) => ({ http, code, message });
const forbidden = refuse(403, "You don't have a permission for that action", 403), missing = refuse(404, "NOT FOUND", 404);
const failed = refuse(500, "Error occurred while generating report", 500);
const audiences = ["visibleToUsers", "visibleToUserGroups"];
const listFilters = ["ALL", "ALL_ADMIN", "CREATED_BY_ME", "SHARED_WITH_ME"];
const wholePage = (value) => value === undefined || /^\d+$/.test(value);

const taken = (seed, name, own) => typeof name === "string" && (seed.sharedReports ?? []).some((row) => row.name === name && row.id !== own);

/** Whether a query has a key that no recording covers, with the reason noted. */
function strayQuery(query, keys) {
    const key = Object.keys(query).find((name) => !keys.includes(name));
    if (key !== undefined) outside("No recording covers the query parameter " + key + " here.", "query." + key);
    return key !== undefined;
}

function writeProblem(body, creating) {
    const keys = ["name", "isPublic", "fixedDate", "type", "filter", ...audiences];
    const extra = Object.keys(body).find((key) => !keys.includes(key));
    if (extra) return ["No recording saves a shared report with " + extra + ".", "body." + extra];
    if (["isPublic", "fixedDate"].some((key) => body[key] != null && typeof body[key] !== "boolean")) return ["isPublic and fixedDate are true or false.", "body.isPublic"];
    const list = audiences.find((key) => body[key] != null && !(Array.isArray(body[key]) && body[key].every(text)));
    if (list) return [list + " is a list of IDs.", "body." + list];
    if (!creating) return;
    const { filter, type } = body, own = { SUMMARY: "summaryFilter", DETAILED: "detailedFilter", WEEKLY: "weeklyFilter" }[type];
    const known = { summaryFilter: ["groups"], detailedFilter: ["page", "pageSize"], weeklyFilter: ["group", "subgroup"] };
    const accepted = ["dateRangeStart", "dateRangeEnd", "timeZone", "exportType", "amountShown", ...(own ? [own] : ["page", "pageSize"])];
    const other = Object.keys(filter).find((key) => !accepted.includes(key)) ?? (own && Object.keys(filter[own]).find((key) => !known[own].includes(key)));
    if (other) return ["No recording shows how Clockify stores " + other + " of a shared report.", "body.filter." + other];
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
        if (filter == null) return refuse(400, 'Cannot invoke "com.clockify.adapter.http.requests.v1.ReportFilterV1.getExportType()" because "this.filter" is null');
        if (name === "") return refuse(400, "saveSharedReportV1.arg0.name: Name must contain more than 2 characters");
        if (type === undefined || (text(type) && !reportTypes.split(", ").includes(type))) return refuse(400, typeRefusal);
        if (type === "ATTENDANCE" && administers(role)) return failed;
        if (!Object.hasOwn(kinds, type) || !plain(filter)) return unknown("Shared reports are recorded for " + Object.keys(kinds).join(", ") + ".", "body.type");
        if (name != null && (!text(name) || name.length < 3)) return unknown("Recorded names have three or more characters.", "body.name");
        // write-errors-config.json rows 45 to 49 give the refusals above to every role, before the check of the amounts that a filter asks for.
        const refusal = reportRefusal(kinds[type], filter, { role, settings });
        if (refusal === null) return null;
        if (refusal && ![403, 501].includes(refusal.code)) return unknown("No recording shows this filter in a shared report.", "body.filter");
        if (refusal) return refuse(refusal.code, refusal.message, refusal.status);
        if (!administers(role) && (type === "EXPENSE_DETAILED" || filter.amountShown === "HIDE_AMOUNT")) {
            return unknown("No recording shows this role saving a report without amounts.", "role");
        }
        if (taken(seed, name)) return refuse(501, "Report with name " + name + " already exists.");
        const problem = writeProblem(body, true);
        return problem && unknown(...problem);
    }
    if (verb === "update" && (body.name === undefined || body.name === "")) return refuse(400, "updateSharedReportV1.arg0.name: Name can't be empty.");
    if (!target) return missing;
    if (verb === "view") {
        if (strayQuery(query, ["exportType", "page", "pageSize"])) return null;
        if (query.exportType !== "JSON") {
            return unknown("Opening a shared report is recorded with exportType JSON, page and pageSize.", "query.exportType");
        }
        if (role === "project_manager") return unknown("No recording shows a project manager who opens a shared report.", "role");
        // reports.json rows 137 to 140, reads-uncalled-*.json: a public report opens for the other roles, a private one for its author.
        return target.isPublic === true || own ? undefined : unknown("No recording opens a private shared report of another user.", "seed.sharedReports");
    }
    if (!text(target.userId)) return unknown("The seeded shared report needs the user who made it.", "seed.sharedReports");
    if (!own && (verb === "delete" || !administers(role))) return forbidden;
    if (verb === "delete") return undefined;
    if (!text(body.name) || body.name.length < 3) return unknown("Recorded names have three or more characters.", "body.name");
    if (taken(seed, body.name, target.id)) return refuse(501, "Report with name " + body.name + " already exists.");
    const problem = writeProblem(body, false);
    return problem && unknown(...problem);
}

/** The saved filter: every field, with Clockify's defaults and the time zone and formats of the author. */
function storedFilter(body, ctx) {
    const { filter, type } = body, { timeZone, timeFormat = "HOUR24", dateFormat = "DD/MM/YYYY", weekStart = "MONDAY" } = profile(ctx);
    const amountShown = filter.amountShown ?? "EARNED", part = (name, wanted, extra) => type === wanted ? { ...filter[name], ...extra } : null;
    return {
        dateRangeStart: filter.dateRangeStart, dateRangeEnd: filter.dateRangeEnd, dateRangeType: null, users: null, userGroups: null, clients: null, projects: null,
        currency: null, tasks: null, tags: null, billable: null, archived: null, description: null, withoutDescription: false,
        detailedFilter: part("detailedFilter", "DETAILED", { sortColumn: "DATE", auditFilter: null, options: { totals: "CALCULATE" } }),
        summaryFilter: part("summaryFilter", "SUMMARY", { sortColumn: "GROUP", summaryChartType: "BILLABILITY" }), weeklyFilter: part("weeklyFilter", "WEEKLY"),
        attendanceFilter: null, sortOrder: "DESCENDING", exportType: "JSON_V1", zoomLevel: "WEEK", rounding: false, amounts: [amountShown], amountShown,
        customFields: null, approvalState: "ALL", invoicingState: "ALL", userLocale: null, timeZone: filter.timeZone ?? timeZone ?? null, timeFormat, dateFormat, weekStart,
    };
}

/** A filter that Clockify has read back from its store: whole seconds lose their milliseconds, and the range has a type. */
const readBack = (filter) => filter && { ...filter, dateRangeStart: filter.dateRangeStart.replace(".000Z", "Z"), dateRangeEnd: filter.dateRangeEnd.replace(".000Z", "Z"), dateRangeType: "ABSOLUTE" };
const envelope = (body) => ({ name: body.name ?? null, isPublic: body.isPublic ?? false, visibleToUserGroups: body.visibleToUserGroups ?? null,
    visibleToUsers: body.visibleToUsers ?? null, fixedDate: body.fixedDate ?? false });

/** Administrators get public reports in every list but their own; other roles get them only from ALL_ADMIN. */
function listed(row, { role, userId, state }, filter) {
    const own = row.userId === userId, named = row.visibleToUsers?.includes(userId) ||
        row.visibleToUserGroups?.some((id) => state.groups.some((group) => group.id === id && group.userIds?.includes(userId)));
    if (filter === "CREATED_BY_ME" || own) return own && filter !== "SHARED_WITH_ME";
    return Boolean(named) || (row.isPublic === true && (administers(role) || filter === "ALL_ADMIN"));
}

function listReports({ query, page }, ctx) {
    const { state } = ctx, filter = query.sharedReportsFilter ?? "ALL";
    const nameOf = (rows, id) => rows.find((row) => row.id === id)?.name;
    const rows = state.sharedReports.filter((row) => listed(row, ctx, filter));
    if (rows.some((row) => !text(row.userId))) return refused("A list needs the author of each seeded shared report.", "seed.sharedReports");
    const key = (row) => row.name == null ? "" : row.name.toLowerCase();
    rows.sort((a, b) => (key(a) > key(b)) - (key(a) < key(b)));
    const items = page(rows, false, { page: Number(query.page) || 1, pageSize: Number(query.pageSize ?? 50) }, Infinity);
    return { reports: items.map((row) => ({
        reportAuthor: nameOf(state.users, row.userId) ?? null, name: row.name ?? null, link: "https://developer.clockify.me/shared/" + row.id, id: row.id,
        visibleToUsers: (row.visibleToUsers ?? []).map((id) => ({ id, name: nameOf(state.users, id) })), fixedDate: row.fixedDate ?? false, type: row.type,
        visibleToUserGroups: (row.visibleToUserGroups ?? []).map((id) => ({ id, name: nameOf(state.groups, id) })), isPublic: row.isPublic })), count: rows.length };
}

/**
 * The report behind a link, computed as its author sees it: reads-uncalled-member.json row 5 shows amounts to a role that may not see them itself.
 * filters holds what the twin stores of the report; Clockify adds the export columns and a copy of the workspace settings.
 */
function openReport(row, { query, page }, ctx) {
    if (!plain(row.filter)) return refused("Opening a shared report needs its saved filter: create it in the twin, or seed it with filter.", "seed.sharedReports");
    if (!["SUMMARY", "DETAILED"].includes(row.type)) return refused("Recorded links open SUMMARY and DETAILED reports.", "seed.sharedReports");
    if (row.type === "DETAILED" && ctx.state.customFields.length) return refused("A detailed link lists the definitions of the custom fields, which the twin does not hold in full.", "seed.customFields");
    // The formats are for exported files. A JSON report has none of them.
    const { timeFormat: _time, dateFormat: _date, ...body } = structuredClone(row.filter), paged = Object.fromEntries(["page", "pageSize"].filter((key) => query[key] !== undefined).map((key) => [key, Number(query[key])]));
    if (Object.keys(paged).length && (row.type !== "DETAILED" || Object.values(paged).some((value) => !(value > 0)))) {
        return refused("Pages of a shared report are recorded for DETAILED, from page 1.", "query.page");
    }
    if (body.detailedFilter) Object.assign(body.detailedFilter, paged);
    const author = ctx.state.users.find((user) => user.id === row.userId);
    if (!author) return refused("Opening a shared report needs its author in the seeded roster.", "seed.users");
    const role = author.roles?.some((item) => ["WORKSPACE_OWN", "WORKSPACE_ADMIN"].includes(item?.role)) || (row.userId === ctx.userId && administers(ctx.role)) ? "admin" : undefined;
    if (!role) return refused("Recorded links open reports of an administrator.", "seed.users");
    const result = report({ kind: kinds[row.type], query: {}, body, page }, { ...ctx, userId: row.userId, role });
    if (typeof result === "string") return result;
    const { workspaceId } = ctx, { id, userId, type } = row;
    return { ...result, ...(row.type === "DETAILED" && { customFields: [] }), filters: { id, workspaceId, userId, ...envelope(row), type, filter: readBack(row.filter) } };
}

/** The answer to a request that sharedReportRefusal accepts. A write is a function that makes the change. */
export function sharedReport(input, ctx) {
    const { verb, params, body } = input, { state, userId, workspaceId, nextId } = ctx, reports = state.sharedReports;
    if (verb === "list") return listReports(input, ctx);
    const index = reports.findIndex((row) => row.id === params.sharedReportId);
    if (verb === "view") return openReport(reports[index], input, ctx);
    if (verb === "create") return () => {
        const { type } = body, row = { id: nextId(), workspaceId, userId, ...envelope(body), type, filter: storedFilter(body, ctx) };
        reports.push(row);
        return row;
    };
    if (verb === "delete") return () => {
        reports.splice(index, 1);
        return null;
    };
    // An update sets every field of the envelope, and keeps the type and the filter.
    return () => {
        const { filter } = reports[index];
        reports[index] = { ...reports[index], ...envelope(body), ...(filter && { filter: readBack(filter) }) };
        return reports[index];
    };
}
