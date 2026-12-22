// Approval requests: what Clockify answers to a submission, a resubmission and a status change.
// Measured per role in spec/evidence/recordings/effects-w-e1.json, effects-w-e2.json, effects-r13-effect.json,
// repeats-approvals.json, repeats-approvals3.json and reads-effect-e1-*.json. Clockify checks the body first, then the role.
import { administers } from "./emulator-controls.mjs";
import { actsFor, denied, inCalendar, manages, objectId, onlyQuery, refusal, success } from "./emulator-people-rules.mjs";
import { find, outside, text } from "./emulator-values.mjs";
import { isoDuration, zonedWallClock } from "./entry-shapes.mjs";

const week = 7 * 86_400_000;
const seconds = time => new Date(time).toISOString().replace(/\.\d+Z$/, "Z");
const types = ["TIMESHEET", "TIMESHEET_AND_EXPENSE"];
const within = (time, start, end) => Date.parse(time) >= start && Date.parse(time) < end;

/** The approval week of the body, as Clockify writes it, or a reason why no recording shows it. */
function range(body, target, { workspace, state }) {
    if (body.period !== undefined && body.period !== "WEEKLY") return outside("Approval requests are recorded only with period WEEKLY.", "body.period", ["WEEKLY"]);
    const kept = workspace.workspaceSettings?.approvalSettings?.approvalPeriod;
    if (kept !== undefined && kept !== "WEEKLY") return outside("Approval requests are recorded only in a workspace with weekly approval.", "settings.approvalSettings");
    // repeats-approvals3.json: a user's own time zone and first day of the week move the start of the week. How, is not recorded.
    const { timeZone = "UTC", weekStart = "MONDAY" } = find(state.users, target)?.settings ?? {};
    if (!["UTC", "Etc/UTC"].includes(timeZone) || weekStart !== "MONDAY") {
        return outside("An approval week is recorded with its dates only for a user in UTC whose week starts on Monday.", "seed.users");
    }
    const start = Date.parse(body.periodStart);
    if (!/^\d{4}-\d\d-\d\dT00:00:00(?:\.0+)?Z$/.test(body.periodStart) || !inCalendar(body.periodStart)) {
        return outside("An approval period is recorded only with a start at midnight UTC.", "body.periodStart");
    }
    return { start, end: start + week, monday: new Date(start).getUTCDay() === 1 };
}

/** The time entries and expenses of the user in the range. */
function work(state, userId, start, end) {
    return { entries: state.entries.some(row => row.userId === userId && row.timeInterval?.end && within(row.timeInterval.start, start, end)),
        expenses: state.expenses.some(row => row.userId === userId && within(row.date, start, end)) };
}

function record(target, type, { start, end }, { state, userId, workspaceId, nextId, now }) {
    const owner = find(state.users, target), caller = find(state.users, userId);
    return {
        id: nextId(), workspaceId, dateRange: { start: seconds(start), end: seconds(end - 1000) },
        owner: { userId: target, userName: owner?.name ?? "", timeZone: owner?.settings?.timeZone ?? "UTC", startOfWeek: "MONDAY" },
        status: { state: "PENDING", updatedBy: userId, updatedByUserName: caller?.name ?? "", updatedAt: seconds(now), note: "", currentApprovalLevel: 1 },
        type, creator: { userId, userName: caller?.name ?? "", userEmail: caller?.email ?? "" },
    };
}

/** The approval requests of the user that touch the range. */
const requests = (state, target, { start, end }) => state.approvals.filter(row => row.owner?.userId === target &&
    Date.parse(row.dateRange?.start) < end && Date.parse(row.dateRange?.end) >= start);
const sameWeek = (row, { start }) => Date.parse(row.dateRange.start) === start;

// The first recorded success of each submission (repeats-approvals.json: owner, effects-*: admin).
const submitted = {
    "approvals.submit": "reads-effect-e1-admin.json#/rows/76", "approvals.submitWithType": "effects-r13-effect.json#/rows/16",
    "approvals.submitForUser": "reads-effect-e2-admin.json#/rows/76", "approvals.submitForUserWithType": "reads-effect-e1-admin.json#/rows/120",
};

// The operation that made each request.
const submittedBy = new WeakMap();
/** When each request was submitted, and the entries and expenses that its week had then. A decision replaces the status, and a report still shows both. */
export const submissions = new WeakMap();
const recordsIn = (state, userId, { start, end }) => new Set([...state.entries.filter(row => row.timeInterval?.end && within(row.timeInterval.start, start, end)),
    ...state.expenses.filter(row => within(row.date, start, end))].filter(row => row.userId === userId).map(row => row.id));

function submit(action, { params, body }, ctx) {
    const { state, userId } = ctx;
    const typed = action.endsWith("WithType");
    const target = params.userId ?? userId;
    if (!text(body.periodStart)) return refusal(400, 501, "The periodStart parameter is required.");
    // The path of approvals.submitWithType names its type approvalRequestId.
    const type = typed ? params.type ?? params.approvalRequestId : body.type ?? "TIMESHEET_AND_EXPENSE";
    if (!types.includes(type)) {
        // An unknown type in the path refuses every role, also an administrator.
        if (action === "approvals.submitForUserWithType" && ["TIME", "EXPENSES"].includes(type)) return denied;
        return outside("Approval requests are recorded only with these types.", typed ? "path.type" : "body.type", types);
    }
    if (params.userId !== undefined) {
        const allowed = actsFor(ctx, target);
        if (allowed !== true) return allowed === false ? denied : undefined;
        if (!find(state.users, target)) return outside("No recording submits for a user that the workspace does not have.", "path.userId");
    }
    const period = range(body, target, ctx);
    if (!period) return;
    if (!period.monday) {
        // Which week holds the start is not recorded. Without any work around it, the answer is the same for each week.
        const { entries, expenses } = work(state, target, period.start - week, period.end);
        if (entries || expenses) return outside("An approval request with time is recorded only for a week that starts on a Monday.", "body.periodStart");
    }
    const { entries, expenses } = work(state, target, period.start, period.end);
    if (!entries && !expenses) return refusal(400, 501, "No time or expenses in this period.");
    if (!entries) return outside("No recording submits a week that holds expenses and no time.", "seed.expenses");
    const found = requests(state, target, period);
    if (found.length) {
        const [row] = found;
        if (found.length > 1 || !sameWeek(row, period) || row.status?.state !== "PENDING") {
            return outside("A second submission is recorded only while the first request of the same week is pending.", "seed.approvals");
        }
        // repeats-approvals.json rows 8, 12, 16, 20: only the submission with a type refuses the second time. Each row repeats its own request.
        if (row.type !== type || submittedBy.get(row) !== action) {
            return outside("A second submission is recorded only as a repeat of the first one, by the same operation and with the same type.", "seed.approvals");
        }
        return action === "approvals.submitWithType" ? refusal(400, 501, "Period already submitted.") :
            success(201, action === "approvals.submit" ? "repeats-approvals.json#/rows/8" : action === "approvals.submitForUser" ?
                "repeats-approvals.json#/rows/12" : "repeats-approvals.json#/rows/20", row);
    }
    return success(201, submitted[action], () => {
        const row = record(target, type, period, ctx);
        state.approvals.push(row);
        submittedBy.set(row, action);
        submissions.set(row, { at: row.status.updatedAt, ids: recordsIn(state, target, period) });
        return row;
    });
}

function resubmit(action, { params, body }, ctx) {
    const target = params.userId ?? ctx.userId;
    if (body.type === undefined || body.type === null) return refusal(400, 501, "type is null but nullable is false");
    if (!text(body.periodStart)) return outside("No recording resubmits with a type and without periodStart.", "body.periodStart");
    if (!types.includes(body.type)) return outside("Approval requests are recorded only with these types.", "body.type", types);
    if (params.userId !== undefined) {
        const allowed = actsFor(ctx, target);
        if (allowed !== true) return allowed === false ? denied : undefined;
    }
    const period = range(body, target, ctx);
    if (!period) return;
    if (!period.monday) return outside("A resubmission is recorded only for a week that starts on a Monday.", "body.periodStart");
    const [row, ...more] = requests(ctx.state, target, period);
    if (more.length || (row && !sameWeek(row, period))) return outside("No recording resubmits a week with more than one request.", "seed.approvals");
    // A pending request stays as it is, also its type. It now holds what the week got since the submission, and a report shows the time of
    // the resubmission for all of it (live-approval-details.json row 49).
    if (row?.status?.state === "PENDING") {
        return success(200, params.userId === undefined ? "effects-r13-effect.json#/rows/106" : "reads-effect-e2-admin.json#/rows/77", () => {
            submissions.set(row, { at: seconds(ctx.now), ids: recordsIn(ctx.state, target, period) });
            return row;
        });
    }
    if (row && row.status?.state !== "WITHDRAWN_SUBMISSION") {
        return outside("A resubmission is not recorded for a request in this state.", "seed.approvals");
    }
    return refusal(400, 501, `Cannot resubmit entries for user ${target}, workspace ${ctx.workspaceId}, period ` +
        `${seconds(period.start)} - ${seconds(period.end - 1000)}`);
}

// The recorded changes of an approver, from and to a state: an administrator, and a team manager for a managed user.
const matrix = "spec/evidence/role-access-matrix.json#/rows/";
const changes = {
    PENDING: { APPROVED: { administrator: "reads-effect-e1-admin.json#/rows/109", manager: matrix + 581 } },
    APPROVED: { WITHDRAWN_APPROVAL: { administrator: "reads-effect-e1-admin.json#/rows/119", manager: matrix + 632 } },
};

/** Whether the caller approves the time of the user. The setting approvalRoles gives the roles that approve. */
function approves(target, ctx) {
    const { role, workspace } = ctx;
    const roles = workspace.workspaceSettings?.approvalSettings?.approvalRoles ?? ["ADMIN", "TEAM_MANAGER"];
    if (administers(role) || role === "member") return administers(role);
    // role-access-matrix.json rows 1206 and 1209: with project managers as approvers, the scope of each manager is not recorded.
    if (roles.includes("PROJECT_MANAGER") || !roles.includes("TEAM_MANAGER")) {
        return outside("The approval of a manager is recorded only with administrators and team managers as approvers.", "settings.approvalSettings");
    }
    return actsFor(ctx, target);
}

function updateStatus({ params, body }, ctx) {
    const { state, role, userId, now } = ctx;
    if (!text(body.state)) return outside("The refusal of a request without a state is recorded only for an empty body.", "body.state");
    const row = find(state.approvals, params.approvalRequestId);
    if (!row) {
        // An approval of an ID that nobody has: addon-user-tokens.json for the owner and a member, effects-w-e1.json for the other roles.
        return !objectId(params.approvalRequestId) || body.state === "APPROVED" ? refusal(404) :
            outside("A request with an unknown ID is recorded only for an approval.", "path.approvalRequestId");
    }
    const own = row.owner?.userId === userId, from = row.status?.state;
    let source;
    if (body.state === "WITHDRAWN_SUBMISSION") {
        if (!own) return outside("A submission is recorded as withdrawn only by its owner.", "seed.approvals");
        if (from !== "PENDING") {
            return from === "WITHDRAWN_SUBMISSION" ? refusal(400, 4006, `Can't update status from ${from} to ${body.state}.`) :
                outside("A submission is recorded as withdrawn only while it is pending.", "seed.approvals");
        }
        source = "reads-effect-e1-admin.json#/rows/104";
    } else {
        const change = changes[from]?.[body.state];
        if (!administers(role) && (own || from !== "PENDING" && role !== "team_manager")) {
            return outside("This role is recorded only with another user's pending request.", "role");
        }
        const allowed = approves(row.owner?.userId, ctx);
        if (allowed !== true) return allowed === false ? denied : undefined;
        source = change?.[administers(role) ? "administrator" : "manager"];
        if (!source) return outside("No recording changes a request from " + from + " to " + body.state + ".", "body.state");
    }
    return success(200, source, () => {
        const status = { state: body.state, updatedBy: userId, updatedByUserName: find(state.users, userId)?.name ?? "",
            updatedAt: seconds(now), note: body.note === undefined ? null : "", currentApprovalLevel: 1 };
        row.status = status;
        return row;
    });
}

const elapsed = entries => entries.reduce((sum, { timeInterval: { start, end } }) => sum + Date.parse(end) - Date.parse(start), 0);
const total = entries => isoDuration(new Date(0).toISOString(), new Date(elapsed(entries)).toISOString());

/** An entry as an approval request shows it (reads-role-admin-nulls.json row 7), or undefined for one that no recording shows. */
function approvalEntry(entry, row, { state }) {
    const project = find(state.projects, entry.projectId), { timeInterval: { start, end } } = entry;
    if (!project || entry.taskId || entry.tagIds?.length || (entry.type ?? "REGULAR") !== "REGULAR" || state.customFields.some(field => field.entityType !== "USER")) {
        return outside("An approval request is recorded only with regular entries that have a project, no task and no tag. The twin does not " +
            "show their custom fields.", "seed.entries");
    }
    if (entry.hourlyRate?.amount || entry.costRate?.amount) {
        return outside("The amounts of an approval request are recorded only for entries with rates of 0.", "seed.entries");
    }
    const timeZone = row.owner.timeZone ?? "UTC", local = [start, end].map(time => zonedWallClock(time, timeZone));
    const offset = i => (Date.parse(local[i] + "Z") - Date.parse([start, end][i])) / 1000;
    return { id: entry.id, description: entry.description ?? "", tags: [], billable: entry.billable === true, task: null,
        project: { id: project.id, name: project.name, color: project.color, clientId: project.clientId ?? "",
            clientName: find(state.clients, project.clientId)?.name ?? "" },
        timeInterval: { start, end, duration: isoDuration(start, end), timeZone, offsetStart: offset(0), offsetEnd: offset(1),
            zonedStart: local[0], zonedEnd: local[1] },
        customFieldValues: [], approvalRequestId: row.status.state === "APPROVED" ? row.id : null,
        hourlyRate: { amount: 0 }, costRate: { amount: 0 }, type: "REGULAR", isLocked: entry.isLocked === true, amount: 0 };
}

/** One item of the list: the request, its entries and their sums. */
export function approvalItem(row, ctx) {
    const from = Date.parse(row.dateRange?.start), to = Date.parse(row.dateRange?.end), pending = row.status?.state === "PENDING";
    const entries = ctx.state.entries.filter(({ userId, timeInterval }) => userId === row.owner?.userId && timeInterval?.end &&
        Date.parse(timeInterval.start) >= from && Date.parse(timeInterval.start) <= to);
    const views = entries.map(entry => approvalEntry(entry, row, ctx));
    if (views.includes(undefined)) return;
    if (entries.length && !pending && row.status?.state !== "APPROVED") {
        return outside("The entries and the sums of a withdrawn or a rejected request are not recorded.", "seed.approvals");
    }
    const tracked = total(entries), none = total([]);
    if (ctx.state.expenses.some(({ userId, date }) => userId === row.owner?.userId && Date.parse(date) >= from && Date.parse(date) <= to)) {
        return outside("An approval request is recorded only without expenses in its period.", "seed.expenses");
    }
    return { approvalRequest: row, entries: views, trackedTime: tracked, pendingTime: pending ? tracked : none, approvedTime: pending ? none : tracked,
        billableTime: total(entries.filter(entry => entry.billable)), breakTime: none, billableAmount: 0, costAmount: 0,
        expenses: [], expenseTotal: 0 };
}

/**
 * The approval requests that the caller sees, the latest week first. Without a status the list holds only the pending ones: the recorded
 * list (reads-role-admin-nulls.json row 7) lacks the approved and the withdrawn requests that the same workspace had, and a withdrawn
 * submission leaves it (repeats-approvals.json rows 22 and 35).
 */
export function approvalRows({ query = {} }, ctx) {
    if (!onlyQuery(query, "status", "page", "page-size")) return;
    const { state, role, userId } = ctx, wanted = query.status ?? "PENDING", rows = [];
    if (!["PENDING", "APPROVED", "WITHDRAWN_APPROVAL"].includes(wanted)) {
        return outside("The list is recorded only with the status PENDING, APPROVED or WITHDRAWN_APPROVAL.", "query.status");
    }
    for (const row of state.approvals) {
        if (row.status?.state !== wanted) continue;
        if (row.owner?.userId !== userId && !administers(role)) {
            // reads-role-team-manager-nulls.json row 7: a team manager gets two of the four requests that an administrator gets.
            const managed = manages(ctx, row.owner?.userId);
            if (managed === undefined) return;
            if (!managed) continue;
        }
        rows.push(row);
    }
    return rows.sort((a, b) => Date.parse(b.dateRange?.start) - Date.parse(a.dateRange?.start));
}

// Every role reads the list without a parameter in reads-role-<role>-nulls.json row 7. approvalRows gives the rows.
const listed = { owner: "owner", admin: "admin", team_manager: "team-manager" };

export function approvals(action, request, ctx) {
    if (action === "approvals.list") {
        const reader = listed[ctx.role];
        return reader ? success(200, `reads-role-${reader}-nulls.json#/rows/7`) : denied;
    }
    if (!onlyQuery(request.query)) return;
    if (action === "approvals.updateStatus") return updateStatus(request, ctx);
    return action.startsWith("approvals.resubmit") ? resubmit(action, request, ctx) : submit(action, request, ctx);
}
