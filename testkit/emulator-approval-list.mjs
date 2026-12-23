// The list of approval requests: who reads it, its filters, its order and what an item shows.
// Measured in live-approval-requests.json, live-approval-weeks.json, live-approval-details.json, live-approval-types.json, live-approval-order.json,
// live-approved-form.json, live-pending-changes.json and addon-tokens-approvals.json (spec/evidence/recordings/).
import { isDeepStrictEqual } from "node:util";
import { heldRecords, valueSources } from "./emulator-approval-records.mjs";
import { administers } from "./emulator-controls.mjs";
import { entryLocked, expenseRow } from "./emulator-expenses.mjs";
import { denied, manages, onlyQuery, outOfSet, refusal, success, workspaceMember } from "./emulator-people-rules.mjs";
import { explained, find, outside } from "./emulator-values.mjs";
import { formatDuration, zonedInterval } from "./entry-shapes.mjs";

const live = "live-approval-requests.json#/rows/", details = "live-approval-details.json#/rows/", records = "live-pending-records.json#/rows/";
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

/** The types that the list is asked for: one, or several with commas or as repeated keys (live-approval-types.json rows 22 to 30). An empty value is like none. */
const typesOf = ({ types = "" }) => types === "" ? [] : [types].flat().flatMap(value => value.split(","));

/** The query without an empty status and an empty column, which are like none (live-pending-records.json rows 111 and 113). */
const filled = query => Object.fromEntries(Object.entries(query).filter(([key, value]) => value !== "" || !["status", "sort-column"].includes(key)));

/** Clockify's refusals of the values in the query. The last argument is the row that shows each one. */
const wrongValues = ({ status, types, "sort-column": column, "sort-order": order, "page-size": size }) => Object.entries({
    status: status !== undefined && !states.includes(status) && outOfSet("status", states, { none: true }, live + 29),
    types: typesOf({ types }).some(type => !requestTypes.includes(type)) && refusal(400, 3000, "Method parameter 'types': Failed to convert value of type " +
        "'java.lang.String' to required type 'java.util.Set'; Failed to convert from type [java.lang.String] to type " +
        "[@org.springframework.web.bind.annotation.RequestParam @AuthorizationParam ApprovalRequestType] for value [" + types + "]", details + 33),
    "sort-column": column !== undefined && !Object.hasOwn(columns, column) && outOfSet("sort-column", Object.keys(columns), { none: true }, live + 35),
    "sort-order": order !== undefined && !orders.includes(order) && outOfSet("sort-order", orders, { none: true }, details + 30),
    "page-size": size === "0" && refusal(400, 501, "Page size must be a positive value", live + 27),
}).filter(([, wrong]) => wrong);

// The first list that each role got. The status alone is recorded for a project manager.
const listed = { owner: live + 14, admin: live + 16, team_manager: "reads-role-team-manager-nulls.json#/rows/7",
    project_manager: "spec/evidence/role-access-matrix.json#/rows/1205" };

/** The answer to the query of a list: a success, whose items approvalList gives, or Clockify's refusal. */
export function listAnswer({ query: sent = {} }, ctx) {
    // The type is read before the role is checked (live-approval-details.json rows 33 to 35), and the other values after it: a member gets the same
    // refusal for an unknown status and for a page (addon-tokens-approvals.json rows 110 to 117).
    const query = filled(sent), wrong = wrongValues(query), [[parameter, refused] = []] = wrong;
    if (!approver(ctx) && parameter !== "types") return denied;
    // settingRefusal gives the refusal of a workspace without approval. That it also comes before the values is inferred.
    if (ctx.workspace.workspaceSettings?.timeApprovalEnabled === false) return;
    // `start` and `end` are no parameters of this list, and Clockify ignores them (addon-tokens-approvals.json rows 9, 10, 24 and 25).
    // Of all keys, only the types are recorded more than once.
    const { types, ...once } = query;
    if (!onlyQuery(once, "status", "sort-column", "sort-order", "page", "page-size", "start", "end")) return;
    // Two states with a comma are one unknown state (live-pending-records.json row 112).
    const unclear = ["sort-column", "sort-order"].find(key => query[key] === "" || query[key]?.includes(","));
    if (unclear) return outside("This parameter is recorded only with one value.", "query." + unclear);
    if (wrong.map(([key]) => key).join() === "status,sort-column") return refusal(400, 501, wrong.map(([, { body }]) => body.message).join(","), records + 114);
    if (wrong.length > 1 || (parameter === "types" && typesOf(query).length > 1)) return outside("No recording sends a wrong value beside another one.", "query." + parameter);
    if (refused) return refused;
    return success(200, listed[ctx.role]);
}

/** Whether the caller sees the request. A manager sees the people that he manages, and not his own requests (row 18). */
function sees(row, ctx) {
    if (administers(ctx.role)) return true;
    return ctx.role === "team_manager" ? manages(ctx, row.owner?.userId) :
        outside("No recording shows which requests a project manager sees who approves.", "settings.approvalSettings");
}

/** The requests that the caller sees, before the pages. Without a status they are the pending ones. The column and the direction have a default each. */
function listedRows(query, ctx) {
    const { status = "PENDING", "sort-column": column = "START", "sort-order": order = "DESCENDING" } = query, rows = [], types = typesOf(query);
    for (const row of ctx.state.approvals) {
        const { type } = requestView(row, ctx);
        // Without `types` the list has no request for expenses alone, also when it is the only pending one (live-approval-details.json rows 23 and 85).
        if (row.status?.state !== status || !(types.length ? types : ["TIMESHEET", "TIMESHEET_AND_EXPENSE"]).includes(type)) continue;
        const seen = sees(row, ctx);
        if (seen === undefined) return;
        if (seen) rows.push(row);
    }
    // In both directions, equal values stand by ID, and the requests of one person by the start of the week (live-approval-order.json rows 28 to 42).
    const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0, by = columns[column], sign = order === "ASCENDING" ? 1 : -1;
    return rows.sort((a, b) => sign * compare(by(a), by(b)) || (column === "USER_ID" && compare(columns.START(a), columns.START(b))) || compare(a.id, b.id));
}

const seconds = ({ timeInterval: { start, end } }) => (Date.parse(end) - Date.parse(start)) / 1000;
/** The rate times the hours, in this order: a sum of the recorded items differs in its last digit otherwise (live-pending-changes.json row 30). */
const earned = (entry, rate) => rate.amount * (seconds(entry) / 3600);
const sum = numbers => numbers.reduce((total, number) => total + number, 0);
/** Clockify cuts the duration of an entry to whole seconds (live-update-part-of-a-second.json). */
const duration = entries => formatDuration(sum(entries.map(entry => Math.floor(seconds(entry)))));

/** An entry as the item of a request shows it, or undefined for one that no recording shows. Without a project it has null for the project and the task (live-settings-no-project.json row 17). */
function entryView(entry, row, ctx) {
    const { state, workspace } = ctx, { timeInterval: { start, end }, customFieldValues = [], tagIds, billable = false, type = "REGULAR" } = entry;
    const project = entry.projectId ? find(state.projects, entry.projectId) : null, task = entry.taskId ? find(state.tasks, entry.taskId) : null;
    const tags = (tagIds ?? []).map(id => find(state.tags, id));
    if (!end || !["REGULAR", "BREAK"].includes(type) || [project, task, ...tags].includes(undefined)) {
        return outside("An approval request is recorded only with regular entries and breaks that have ended. The seed needs the project, the task and the tags of " +
            "each entry.", "seed.entries");
    }
    if (!entry.hourlyRate && [workspace, project, task, ...workspaceMember(entry.userId, ctx)].some(level => level?.hourlyRate?.amount || level?.costRate?.amount)) {
        return outside("This entry does not say its rates, and its workspace, person, project or task has one.", "seed.entries");
    }
    const home = workspace.currencies?.find(item => item.isDefault)?.code, rates = [entry.hourlyRate, entry.costRate];
    if (rates.some(rate => rate?.currency && rate.currency !== home)) {
        return outside("An approval request is recorded only with rates in the default currency of the workspace.", "seed.entries");
    }
    // The twin knows the source of each value that it wrote. A seeded value that equals a default reads as that default, and any other one as sent.
    const sourceOf = item => {
        const { workspaceDefaultValue, projectDefaultValues = [] } = find(state.customFields, item.customFieldId) ?? {}, value = item.value ?? null;
        const same = other => isDeepStrictEqual(other ?? null, value), own = project && projectDefaultValues.find(({ projectId }) => projectId === project.id);
        return valueSources.get(item) ?? (own && same(own.value) ? "PROJECT" : value === null || same(workspaceDefaultValue) ? "WORKSPACE" : "TIMEENTRY");
    };
    // Clockify links an entry to the request once it is decided. The rates name their currency then, but not when both are 0 (live-approved-form.json row 4).
    const decided = row.status.state !== "PENDING", amounts = [billable ? entry.hourlyRate?.amount ?? 0 : 0, entry.costRate?.amount ?? 0];
    const [hourlyRate, costRate] = amounts.map(amount => ({ amount, ...(decided && amounts.some(Boolean) && { currency: home }) })), amount = earned(entry, hourlyRate);
    // Clockify keeps the zone of an entry with the entry: the one of the person who made it.
    const timeZone = entry.timeInterval.timeZone ?? row.owner?.timeZone ?? "UTC";
    // An entry that is older than the lock shows as locked, also one from before the lock was set (live-settings-lock.json row 218).
    const isLocked = entryLocked(entry, workspace.workspaceSettings);
    return { id: entry.id, description: entry.description ?? "", billable, type, isLocked, approvalRequestId: decided ? row.id : null,
        tags: tags.map(({ id, name, workspaceId = ctx.workspaceId, archived = false }) => ({ id, name, workspaceId, archived })), task: task && { id: task.id, name: task.name },
        project: project && { id: project.id, name: project.name, color: project.color, clientId: project.clientId ?? "", clientName: find(state.clients, project.clientId)?.name ?? "" },
        timeInterval: { start, end, duration: duration([entry]), ...zonedInterval(start, end, timeZone) },
        customFieldValues: customFieldValues.map(item => ({ customFieldId: item.customFieldId, timeEntryId: entry.id, value: item.value ?? null,
            sourceType: sourceOf(item) })),
        // 2666.67 shows as 2667 (live-approval-details.json row 19), and 1137.5 as 1138 (live-pending-changes.json row 19).
        hourlyRate, costRate, amount: Math.round(amount) };
}

/**
 * An expense as the item of a pending request (live-approval-details.json row 25) or an approved one (live-approved-form.json row 4) shows it, or
 * undefined for one that no recording shows.
 */
function expenseView(expense, row, ctx) {
    const { workspace } = ctx;
    const currency = workspace.currencies?.find(item => item.isDefault)?.code, shown = expenseRow(expense, ctx), approved = row.status.state === "APPROVED";
    if (!approved && row.status.state !== "PENDING") return outside("No recording shows the expense of a request whose approval was withdrawn.", "seed.expenses");
    if (!shown.category || !currency) return outside("An approval request is recorded only with an expense that has a category, in a workspace with a default currency.", "seed.expenses");
    return { ...shown, fileUrl: shown.fileId ?? "", currency: approved ? null : currency, approvalRequestId: approved ? row.id : null,
        approvalStatus: approved ? "APPROVED" : "UNSUBMITTED", detailedApprovalStatus: null, currentApprovalLevel: null };
}

/** The entries and the expenses that the request holds, as its item shows them, or undefined for one that no recording shows. */
function covered(row, ctx) {
    const { entries, expenses } = heldRecords(row, ctx.state);
    const shown = { entries: entries.map(entry => entryView(entry, row, ctx)), expenses: expenses.map(expense => expenseView(expense, row, ctx)) };
    return shown.entries.includes(undefined) || shown.expenses.includes(undefined) ? undefined : shown;
}

// What each request covered when it was approved, or why no recording shows it. Clockify keeps this with the request: a withdrawn approval still
// lists an entry that is gone, and not a new one of the same week (live-approval-again.json rows 1 and 7).
const copies = new WeakMap();
export function keepCovered(row, ctx) {
    if (!copies.has(row)) copies.set(row, explained(() => covered(row, ctx)));
}

/** One item: the request, what it holds and the sums. Clockify counts the sums before it rounds (live-approval-weeks.json row 93). */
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
    return { approvalRequest: requestView(row, ctx), entries, trackedTime: tracked, pendingTime: pending ? tracked : none, approvedTime: pending ? none : tracked,
        billableTime: duration(entries.filter(({ billable }) => billable)), breakTime: duration(entries.filter(({ type }) => type === "BREAK")),
        billableAmount: sum(entries.map(entry => earned(entry, entry.hourlyRate))),
        costAmount: sum(entries.map(entry => earned(entry, entry.costRate))), expenses, expenseTotal: sum(expenses.map(({ total }) => total)) };
}

/** The reply of the list: one page of the requests as items, or undefined with the reason. */
export function approvalList({ query = {} }, page, ctx) {
    const rows = listedRows(filled(query), ctx), items = rows && page(rows)?.map(row => approvalItem(row, ctx));
    if (items?.includes(undefined)) return undefined;
    // Every recorded break of a request has a project, and every recorded entry starts and ends on a whole second.
    if (items?.some(({ entries }) => entries.some(({ type, project, timeInterval: { start, end } }) => (type === "BREAK" && !project) ||
        [start, end].some(time => Date.parse(time) % 1000)))) ctx.headers["X-Clockify-Emulator-Evidence"] = "inferred";
    return items;
}
