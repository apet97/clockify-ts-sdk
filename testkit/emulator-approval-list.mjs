// The list of approval requests: who reads it, its filters, its order and what an item shows.
// Measured in live-approval-requests.json, live-approval-weeks.json and addon-tokens-approvals.json (spec/evidence/recordings/).
import { administers } from "./emulator-controls.mjs";
import { expenseRow } from "./emulator-expenses.mjs";
import { denied, manages, onlyQuery, outOfSet, refusal, success, workspaceMember } from "./emulator-people-rules.mjs";
import { explained, find, outside } from "./emulator-values.mjs";
import { formatDuration, zonedWallClock } from "./entry-shapes.mjs";

const live = "live-approval-requests.json#/rows/";
export const requestTypes = ["TIMESHEET_AND_EXPENSE", "TIMESHEET", "EXPENSE"];
const states = ["PENDING", "APPROVED", "WITHDRAWN_APPROVAL"], orders = ["ASCENDING", "DESCENDING"];
// Rows 42 and 43: two requests that changed in one second keep the order of their IDs.
const columns = { ID: row => row.id, USER_ID: row => row.owner?.userId, START: row => Date.parse(row.dateRange?.start),
    UPDATED_AT: row => Math.floor(Date.parse(row.status?.updatedAt) / 1000) };

/** Whether the caller approves requests: an administrator, and a manager whose role approvalRoles names (role-access-matrix.json rows 1202 to 1209). */
export const approver = ({ role, workspace }) => administers(role) ||
    (workspace.workspaceSettings?.approvalSettings?.approvalRoles ?? ["ADMIN", "TEAM_MANAGER"]).includes(role.toUpperCase());

/** A request as each reply shows it. A seeded one without a type or a creator reads like a plain submission of its owner. */
export function requestView(row, { state }) {
    const { userId, userName = "" } = row.owner ?? {};
    return { type: "TIMESHEET_AND_EXPENSE", creator: { userId, userName, userEmail: find(state.users, userId)?.email ?? "" }, ...row,
        status: { currentApprovalLevel: 1, ...row.status } };
}

/** Clockify's refusals of the values in the query. The third column is the row that shows each one. */
const wrongValues = ({ status, types, "sort-column": column, "page-size": size }) => Object.entries({
    status: status !== undefined && !states.includes(status) && outOfSet("status", states, { none: true }, live + 29),
    types: types !== undefined && !requestTypes.includes(types) && refusal(400, 3000, "Method parameter 'types': Failed to convert value of type " +
        "'java.lang.String' to required type 'java.util.Set'; Failed to convert from type [java.lang.String] to type " +
        "[@org.springframework.web.bind.annotation.RequestParam @AuthorizationParam ApprovalRequestType] for value [" + types + "]", live + 34),
    "sort-column": column !== undefined && !Object.hasOwn(columns, column) && outOfSet("sort-column", Object.keys(columns), { none: true }, live + 35),
    "page-size": size === "0" && refusal(400, 501, "Page size must be a positive value", live + 27),
}).filter(([, wrong]) => wrong);

// The first list that each role got. The status alone is recorded for a project manager.
const listed = { owner: live + 14, admin: live + 16, team_manager: "reads-role-team-manager-nulls.json#/rows/7",
    project_manager: "spec/evidence/role-access-matrix.json#/rows/1205" };

/** The answer to the query of a list: a success, whose items approvalList gives, or Clockify's refusal. */
export function listAnswer({ query = {} }, ctx) {
    // The role comes first: a member gets the same refusal for an unknown status and for a page (addon-tokens-approvals.json rows 110 to 117).
    if (!approver(ctx)) return denied;
    // settingRefusal gives the refusal of a workspace without approval. That it also comes before the values is inferred.
    if (ctx.workspace.workspaceSettings?.timeApprovalEnabled === false) return;
    // `start` and `end` are no parameters of this list, and Clockify ignores them (addon-tokens-approvals.json rows 9, 10, 24 and 25).
    if (!onlyQuery(query, "status", "types", "sort-column", "sort-order", "page", "page-size", "start", "end")) return;
    const unclear = ["status", "types", "sort-column"].find(key => Array.isArray(query[key]) || query[key] === "" || query[key]?.includes(","));
    if (unclear) return outside("This parameter is recorded only with one value.", "query." + unclear);
    const wrong = wrongValues(query), { "sort-column": column, "sort-order": order } = query;
    if (wrong.length > 1) return outside("No recording sends more than one wrong value.", "query." + wrong[0][0]);
    if (wrong.length) return wrong[0][1];
    if (order === undefined ? column !== undefined : !orders.includes(order)) {
        return outside("The list is recorded with a column only when sort-order is ASCENDING or DESCENDING.", "query.sort-order", orders);
    }
    if (order !== undefined && column === undefined) return outside("An order is recorded only with a column.", "query.sort-column", Object.keys(columns));
    return success(200, listed[ctx.role]);
}

/** Whether the caller sees the request. A manager sees the people that he manages, and not his own requests (row 18). */
function sees(row, ctx) {
    if (administers(ctx.role)) return true;
    return ctx.role === "team_manager" ? manages(ctx, row.owner?.userId) :
        outside("No recording shows which requests a project manager sees who approves.", "settings.approvalSettings");
}

/** The requests that the caller sees, before the pages. Without a status they are the pending ones, and the latest week comes first. */
function listedRows({ status = "PENDING", types, "sort-column": column = "START", "sort-order": order = "DESCENDING" }, ctx) {
    const rows = [];
    for (const row of ctx.state.approvals) {
        const { type } = requestView(row, ctx);
        // Row 105: without `types` the list has no request for expenses alone.
        if (row.status?.state !== status || (types === undefined ? type === "EXPENSE" : type !== types)) continue;
        const seen = sees(row, ctx);
        if (seen === undefined) return;
        if (seen) rows.push(row);
    }
    const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0, by = columns[column], sign = order === "ASCENDING" ? 1 : -1;
    return rows.sort((a, b) => sign * compare(by(a), by(b)) || compare(a.id, b.id));
}

const seconds = ({ timeInterval: { start, end } }) => (Date.parse(end) - Date.parse(start)) / 1000;
const earned = (entry, rate) => rate.amount * seconds(entry) / 3600;
const sum = numbers => numbers.reduce((total, number) => total + number, 0);
const duration = entries => formatDuration(sum(entries.map(seconds)));

/** An entry as the item of a request shows it, or undefined for one that no recording shows. */
function entryView(entry, row, ctx) {
    const { state, workspace } = ctx, { timeInterval: { start, end }, customFieldValues = [], tagIds, billable = false } = entry;
    const project = find(state.projects, entry.projectId), task = entry.taskId ? find(state.tasks, entry.taskId) : null;
    const tags = (tagIds ?? []).map(id => find(state.tags, id));
    if (!end || (entry.type ?? "REGULAR") !== "REGULAR" || !project || task === undefined || tags.includes(undefined)) {
        return outside("An approval request is recorded only with regular entries that have ended and have a project. The seed needs the project, " +
            "the task and the tags of each entry.", "seed.entries");
    }
    if (!entry.hourlyRate && [workspace, project, task, ...workspaceMember(entry.userId, ctx)].some(level => level?.hourlyRate?.amount || level?.costRate?.amount)) {
        return outside("This entry does not say its rates, and its workspace, person, project or task has one.", "seed.entries");
    }
    const home = workspace.currencies?.find(item => item.isDefault)?.code, rates = [entry.hourlyRate, entry.costRate];
    if (rates.some(rate => rate?.currency && rate.currency !== home)) {
        return outside("An approval request is recorded only with rates in the default currency of the workspace.", "seed.entries");
    }
    // The recorded values are empty ones and one that may be the default of the workspace (reads-role-admin-nulls.json row 7).
    const known = ({ customFieldId, value = null }) => value === null || find(state.customFields, customFieldId)?.workspaceDefaultValue === value;
    if (!customFieldValues.every(known)) return outside("No recording shows the sourceType of a custom field value that somebody set.", "seed.entries");
    // Clockify links an entry to the request and gives its rates a currency once the request is decided (live-approval-again.json row 1).
    const decided = row.status.state !== "PENDING", [earning, cost] = rates.map(rate => ({ amount: rate?.amount ?? 0, ...(decided && { currency: home }) }));
    const hourlyRate = { ...earning, amount: billable ? earning.amount : 0 }, amount = earned(entry, hourlyRate);
    // live-approval-weeks.json row 93: 4.17 shows as 4.
    if (amount % 1 >= 0.5) return outside("No recording shows whether Clockify rounds the amount of an entry in an approval request up or cuts it.", "seed.entries");
    // Clockify keeps the zone of an entry with the entry: the one of the person who made it.
    const timeZone = entry.timeInterval.timeZone ?? row.owner?.timeZone ?? "UTC", [zonedStart, zonedEnd] = [start, end].map(time => zonedWallClock(time, timeZone));
    const offset = (local, time) => (Date.parse(local + "Z") - Date.parse(time)) / 1000;
    return { id: entry.id, description: entry.description ?? "", billable, type: "REGULAR", isLocked: entry.isLocked === true, approvalRequestId: decided ? row.id : null,
        tags: tags.map(({ id, name, workspaceId = ctx.workspaceId, archived = false }) => ({ id, name, workspaceId, archived })), task: task && { id: task.id, name: task.name },
        project: { id: project.id, name: project.name, color: project.color, clientId: project.clientId ?? "", clientName: find(state.clients, project.clientId)?.name ?? "" },
        timeInterval: { start, end, duration: duration([entry]), timeZone, offsetStart: offset(zonedStart, start), offsetEnd: offset(zonedEnd, end), zonedStart, zonedEnd },
        customFieldValues: customFieldValues.map(({ customFieldId, value = null }) => ({ customFieldId, timeEntryId: entry.id, value, sourceType: "WORKSPACE" })),
        hourlyRate, costRate: cost, amount: Math.floor(amount) };
}

/** An expense as the item of a request shows it (row 14), or undefined for one that no recording shows. */
function expenseView(expense, row, { state, workspace }) {
    const currency = workspace.currencies?.find(item => item.isDefault)?.code, { fileId, category, ...shown } = expenseRow(expense, state);
    if (row.status.state !== "PENDING") return outside("No recording shows the expense of a request that is not pending.", "seed.expenses");
    if (fileId || !category || category.hasUnitPrice || !currency) {
        return outside("An approval request is recorded only with an expense that has a category without a unit price and no receipt.", "seed.expenses");
    }
    return { ...shown, category, fileId, fileUrl: "", currency, approvalRequestId: null, approvalStatus: "UNSUBMITTED", detailedApprovalStatus: null, currentApprovalLevel: null };
}

/** The entries and the expenses that the request covers now, as its item shows them, or undefined for one that no recording shows. */
function covered(row, ctx) {
    const { state } = ctx, { type, owner, dateRange } = requestView(row, ctx), [from, to] = [dateRange?.start, dateRange?.end].map(Date.parse);
    if (type === "EXPENSE") return outside("No recording lists a request for expenses alone.", "seed.approvals");
    const covers = (userId, time) => userId === owner?.userId && Date.parse(time) >= from && Date.parse(time) <= to;
    const entries = state.entries.filter(({ userId, timeInterval }) => covers(userId, timeInterval?.start))
        .sort((a, b) => Date.parse(b.timeInterval.start) - Date.parse(a.timeInterval.start));
    // Rows 8, 87 and 105: a request for time alone does not show the expense of its week.
    const expenses = type === "TIMESHEET" ? [] : state.expenses.filter(({ userId, date }) => covers(userId, date));
    if (expenses.length > 1) return outside("No recording shows the order of more than one expense in a request.", "seed.expenses");
    const shown = { entries: entries.map(entry => entryView(entry, row, ctx)), expenses: expenses.map(expense => expenseView(expense, row, ctx)) };
    return shown.entries.includes(undefined) || shown.expenses.includes(undefined) ? undefined : shown;
}

// What each request covered when it was approved, or why no recording shows it. Clockify keeps this with the request: a withdrawn approval still
// lists an entry that is gone, and not a new one of the same week (live-approval-again.json rows 1 and 7).
const copies = new WeakMap();
export function keepCovered(row, ctx) {
    if (!copies.has(row)) copies.set(row, explained(() => covered(row, ctx)));
}

/**
 * One item: the request, what it covers and the sums. Clockify counts the sums before it rounds (live-approval-weeks.json row 93). A pending
 * request shows what is in its week now.
 */
function approvalItem(row, ctx) {
    const pending = row.status.state === "PENDING", [contents, why] = !pending && copies.get(row) || explained(() => covered(row, ctx)), none = "PT0S";
    if (!contents) return outside(why.reason, why.parameter);
    const { entries, expenses } = contents, tracked = duration(entries);
    if (row.status.state === "WITHDRAWN_APPROVAL" && entries.length && !copies.has(row)) {
        return outside("A withdrawn approval keeps the entries of the time when it was approved. The twin knows them only when it approved the request.", "seed.approvals");
    }
    if (entries.length && ctx.role === "team_manager" && ctx.workspace.workspaceSettings?.onlyAdminsSeeBillableRates === true) {
        return outside("No recording shows whether a team manager sees the rates of an approval request when only administrators see rates.",
            "settings.onlyAdminsSeeBillableRates");
    }
    return { approvalRequest: requestView(row, ctx), entries, trackedTime: tracked, pendingTime: pending ? tracked : none, approvedTime: pending ? none : tracked, breakTime: none,
        billableTime: duration(entries.filter(({ billable }) => billable)), billableAmount: sum(entries.map(entry => earned(entry, entry.hourlyRate))),
        costAmount: sum(entries.map(entry => earned(entry, entry.costRate))), expenses, expenseTotal: sum(expenses.map(({ total }) => total)) };
}

/** The reply of the list: one page of the requests as items, or undefined with the reason. */
export function approvalList({ query = {} }, page, ctx) {
    const rows = listedRows(query, ctx), items = rows && page(rows)?.map(row => approvalItem(row, ctx));
    return items?.includes(undefined) ? undefined : items;
}
