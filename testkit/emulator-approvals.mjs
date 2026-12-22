// Approval requests: what Clockify answers to a submission, a resubmission and a status change.
// Measured per role in spec/evidence/recordings/effects-w-e1.json, effects-w-e2.json, effects-r13-effect.json,
// repeats-approvals.json, repeats-approvals3.json and reads-effect-e1-*.json. Clockify checks the body first, then the role.
import { administers } from "./emulator-controls.mjs";
import { approver, keepCovered, listAnswer } from "./emulator-approval-list.mjs";
import { actsFor, denied, inCalendar, manages, onlyQuery, outOfSet, refusal, success } from "./emulator-people-rules.mjs";
import { find, outside, text } from "./emulator-values.mjs";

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
    // A pending request stays as it is, also its type.
    if (row?.status?.state === "PENDING") {
        return success(200, params.userId === undefined ? "effects-r13-effect.json#/rows/106" : "reads-effect-e2-admin.json#/rows/77", row);
    }
    if (row && row.status?.state !== "WITHDRAWN_SUBMISSION") {
        return outside("A resubmission is not recorded for a request in this state.", "seed.approvals");
    }
    return refusal(400, 501, `Cannot resubmit entries for user ${target}, workspace ${ctx.workspaceId}, period ` +
        `${seconds(period.start)} - ${seconds(period.end - 1000)}`);
}

const live = "live-approval-requests.json#/rows/", tokens = "addon-tokens-approvals.json#/rows/", matrix = "spec/evidence/role-access-matrix.json#/rows/";
const states = ["WITHDRAWN_SUBMISSION", "WITHDRAWN_APPROVAL", "REJECTED", "APPROVED", "PENDING"];
// The recorded changes of a request, from and to a state. The second row shows a team manager who manages the person.
const changes = {
    PENDING: { WITHDRAWN_SUBMISSION: ["reads-effect-e1-admin.json#/rows/104"], APPROVED: ["reads-effect-e1-admin.json#/rows/109", matrix + 581],
        REJECTED: [live + 121], WITHDRAWN_APPROVAL: [tokens + 16] },
    APPROVED: { WITHDRAWN_APPROVAL: ["reads-effect-e1-admin.json#/rows/119", matrix + 632] },
};
// The recorded changes that Clockify refuses because of the state of the request.
const refusedChanges = {
    WITHDRAWN_SUBMISSION: { WITHDRAWN_SUBMISSION: live + 119, REJECTED: live + 120 }, REJECTED: { REJECTED: live + 123 },
    WITHDRAWN_APPROVAL: { WITHDRAWN_APPROVAL: tokens + 31, REJECTED: tokens + 144 },
};

/** Whether the caller decides about the time of the person: an administrator, and a team manager who manages the person. */
function approves(target, ctx) {
    if (administers(ctx.role) || !approver(ctx)) return administers(ctx.role);
    return ctx.role === "team_manager" ? manages(ctx, target) :
        outside("No recording shows for which people a project manager approves.", "settings.approvalSettings");
}

/** A change of the status. Clockify checks the new state first, then the ID, then the role, and then the state of the request. */
function updateStatus({ params, body }, ctx) {
    const { state, userId, now } = ctx, { state: to, note } = body;
    if (to !== undefined && !text(to)) return outside("A state is recorded only as text or left out.", "body.state", states);
    if (!states.includes(to)) return outOfSet("state", states, {}, live + (to === undefined ? 112 : 111));
    if (to === "PENDING") return refusal(400, 501, "Can't update status to PENDING", live + 110);
    const row = find(state.approvals, params.approvalRequestId), from = row?.status?.state;
    if (!row) return refusal(404);
    // Only the person takes a submission back, and only an approver decides. The person is no approver of the own request (rows 107 and 109).
    const withdraws = to === "WITHDRAWN_SUBMISSION", allowed = withdraws ? row.owner?.userId === userId : approves(row.owner?.userId, ctx);
    if (!allowed) return allowed === false ? denied : undefined;
    const refused = refusedChanges[from]?.[to];
    if (refused) return refusal(400, 4006, `Can't update status from ${from} to ${to}.`, refused);
    const recorded = changes[from]?.[to], source = recorded?.[withdraws || administers(ctx.role) ? 0 : 1];
    if (!recorded) return outside(`No recording changes a request from ${from} to ${to}.`, "body.state", Object.keys(changes[from] ?? {}));
    if (!source) return outside("No recording shows a team manager who makes this change for a person that he manages.", "role");
    if (note !== undefined && (typeof note !== "string" || to === "WITHDRAWN_APPROVAL")) {
        return outside("A note is recorded only as text, and not with a withdrawn approval.", "body.note");
    }
    return success(200, source, () => {
        // Only a rejection keeps the note (row 121; row 118 and reads-effect-e1-admin.json row 109 have an empty one).
        row.status = { state: to, updatedBy: userId, updatedByUserName: find(state.users, userId)?.name ?? "", updatedAt: seconds(now),
            note: to === "REJECTED" ? note ?? null : withdraws || note !== undefined ? "" : null, currentApprovalLevel: 1 };
        if (to === "APPROVED" || to === "WITHDRAWN_APPROVAL") keepCovered(row, ctx);
        return row;
    });
}

export function approvals(action, request, ctx) {
    if (action === "approvals.list") return listAnswer(request, ctx);
    if (!onlyQuery(request.query)) return;
    if (action === "approvals.updateStatus") return updateStatus(request, ctx);
    return action.startsWith("approvals.resubmit") ? resubmit(action, request, ctx) : submit(action, request, ctx);
}
