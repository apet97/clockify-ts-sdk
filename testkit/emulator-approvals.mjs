// Approval requests: what Clockify answers to a submission, a resubmission and a status change.
// Measured per role in spec/evidence/recordings/effects-w-e1.json, effects-w-e2.json, effects-r13-effect.json,
// repeats-approvals.json, repeats-approvals3.json and reads-effect-e1-*.json. Clockify checks the body first, then the role.
import { administers } from "./emulator-controls.mjs";
import { approver, keepCovered, listAnswer } from "./emulator-approval-list.mjs";
import { actsFor, denied, inCalendar, manages, onlyQuery, outOfSet, refusal, success } from "./emulator-people-rules.mjs";
import { find, outside, text } from "./emulator-values.mjs";

const week = 7 * 86_400_000;
const seconds = time => new Date(time).toISOString().replace(/\.\d+Z$/, "Z");
const within = (time, start, end) => Date.parse(time) >= start && Date.parse(time) < end;
const live = "live-approval-requests.json#/rows/", details = "live-approval-details.json#/rows/", tokens = "addon-tokens-approvals.json#/rows/", matrix = "spec/evidence/role-access-matrix.json#/rows/";

/** The approval week of a `periodStart`, or a reason why no recording shows it. */
function range(periodStart, target, { state }) {
    // repeats-approvals3.json: a user's own time zone and first day of the week move the start of the week. How, is not recorded.
    const { timeZone = "UTC", weekStart = "MONDAY" } = find(state.users, target)?.settings ?? {};
    if (!["UTC", "Etc/UTC"].includes(timeZone) || weekStart !== "MONDAY") {
        return outside("An approval week is recorded with its dates only for a user in UTC whose week starts on Monday.", "seed.users");
    }
    const start = Date.parse(periodStart);
    if (new Date(start).getUTCDay() !== 1 || start % 86_400_000) return outside("An approval period is recorded only with a start at midnight UTC on a Monday.", "body.periodStart");
    return { start, end: start + week };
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

const everything = "TIMESHEET_AND_EXPENSE", typeOf = row => row.type ?? everything;
/** Whether two types of requests hold the same records. Time and expenses are separate requests of one week (rows 87 and 88). */
const overlap = (a, b) => a === b || a === everything || b === everything;
const periods = ["WEEKLY", "SEMI_MONTHLY", "MONTHLY"];
// The recording sends each refused body once with each of these operations, in this order.
const submitting = ["approvals.submit", "approvals.submitWithType", "approvals.submitForUser", "approvals.submitForUserWithType"];
// The first recorded request of each operation and type.
const submitted = {
    "approvals.submit": { TIMESHEET: "reads-effect-e1-admin.json#/rows/76", [everything]: live + 10 },
    "approvals.submitWithType": { TIMESHEET: "effects-r13-effect.json#/rows/16", EXPENSE: live + 88 },
    "approvals.submitForUser": { TIMESHEET: "reads-effect-e2-admin.json#/rows/76", [everything]: live + 92 },
    "approvals.submitForUserWithType": { TIMESHEET: "reads-effect-e1-admin.json#/rows/120", EXPENSE: live + 99, [everything]: live + 100 },
};
// The same submission again while the request is pending. approvals.submitWithType refuses it.
const repeated = { "approvals.submit": live + 15, "approvals.submitForUser": "repeats-approvals.json#/rows/12", "approvals.submitForUserWithType": "repeats-approvals.json#/rows/20" };

/** When each request was submitted, and the entries and expenses that its week had then. A decision replaces the status, and a report still shows both. */
export const submissions = new WeakMap();
const recordsIn = (state, userId, { start, end }) => new Set([...state.entries.filter(row => row.timeInterval?.end && within(row.timeInterval.start, start, end)),
    ...state.expenses.filter(row => within(row.date, start, end))].filter(row => row.userId === userId).map(row => row.id));

/** Clockify's refusals of the values in a submission, by the parameter that is wrong. */
function wrongValues(action, type, { period = "WEEKLY", periodStart }) {
    const row = first => live + (first + submitting.indexOf(action));
    return Object.entries({
        "body.period": !periods.includes(period) ? outOfSet("period", periods, { empty: true, none: true }, row(56)) :
            period !== "WEEKLY" && refusal(400, 501, "Approval period has changed, please update your app version.", row(60)),
        "body.periodStart": periodStart === undefined ? refusal(400, 501, "The periodStart parameter is required.", row(48)) :
            !/^\d{4}-\d\d-\d\dT/.test(periodStart) && refusal(400, 501, "You entered periodStart in invalid format. Example of correct format: | 2018-11-29T13:00:46Z |", row(64)),
        "path.type": action === "approvals.submitWithType" && type === everything ? outOfSet("type", ["TIMESHEET", "EXPENSE"], {}, live + 89) :
            // An unknown type in the path refuses every role, also an administrator.
            !Object.hasOwn(submitted[action], type) && refusal(403, 501, "Access Denied", live + (action === "approvals.submitWithType" ? 91 : 104)),
    }).filter(([, wrong]) => wrong);
}

/** Why no recording shows the values of a submission or a resubmission, or true. */
function readable({ period, periodStart }) {
    if (period !== undefined && !text(period)) return outside("A period is recorded only as text or left out.", "body.period", periods);
    const dated = typeof periodStart === "string" && /^\d{4}-\d\d-\d\dT/.test(periodStart);
    if (periodStart !== undefined && (!text(periodStart) || dated && !(/T\d\d:\d\d:\d\dZ$/.test(periodStart) && inCalendar(periodStart)))) {
        return outside("The start of a period is recorded only as an instant in UTC with whole seconds, such as 2026-12-07T00:00:00Z.", "body.periodStart");
    }
    return true;
}

const closed = ["REJECTED", "WITHDRAWN_SUBMISSION", "WITHDRAWN_APPROVAL"];

/** The submission of a week that has pending requests for the same records. */
function submittedAgain(action, type, open, period, { userId }) {
    const [row, second] = open, withType = action === "approvals.submitWithType", time = open.find(item => typeOf(item) === "TIMESHEET");
    if (open.every(item => sameWeek(item, period) && item.status?.state === "PENDING" && item.status.updatedBy === userId)) {
        if (!second && typeOf(row) === type) return withType ? refusal(400, 501, "Period already submitted.", live + 90) : success(201, repeated[action], row);
        // The time or the expenses of a week that was submitted for both: its request stays as it is.
        if (!second && withType && typeOf(row) === everything) return success(201, details + (type === "TIMESHEET" ? 60 : 61), row);
        // Everything, after one request for the time and one for the expenses: the first one changes its type, and the second one stays.
        if (action === "approvals.submit" && type === everything && open.length === 2 && time && open.some(item => typeOf(item) === "EXPENSE")) {
            return success(201, details + 36, () => Object.assign(time, { type }));
        }
    }
    return outside("A second submission is recorded only from the person who made the pending request: with the same type, with one type after a request for " +
        "everything, or for everything after a request for the time and one for the expenses.", "seed.approvals");
}

function submit(action, { params, body }, ctx) {
    const { state, userId, workspace } = ctx, typed = action.endsWith("WithType"), forUser = params.userId !== undefined, target = params.userId ?? userId;
    // The path of approvals.submitWithType names its type approvalRequestId.
    const type = typed ? params.type ?? params.approvalRequestId : body.type ?? everything;
    if (!readable(body)) return;
    if (!typed && !Object.hasOwn(submitted[action], type)) return outside("This operation is recorded only with these types in the body.", "body.type", Object.keys(submitted[action]));
    const wrong = wrongValues(action, type, body);
    if (wrong.length > 1) return outside("No recording sends more than one wrong value.", wrong[0][0]);
    const [[parameter, refused] = []] = wrong;
    // Every role gets the refusal of a missing start (write-errors-approvals.json rows 15 to 19 and 25 to 29) and of an unknown type.
    if (refused && (body.periodStart === undefined || refused.status === 403)) return refused;
    if ((workspace.workspaceSettings?.approvalSettings?.approvalPeriod ?? "WEEKLY") !== "WEEKLY") {
        return outside("Approval requests are recorded only in a workspace with weekly approval.", "settings.approvalSettings");
    }
    const allowed = !forUser || actsFor(ctx, target);
    if (allowed === undefined) return;
    if (refused && !allowed) return outside("No recording shows whether Clockify checks this value or the role first.", parameter);
    if (refused || !allowed) return refused ?? denied;
    if (!find(state.users, target)) return refusal(400, 501, "User doesn't belong to Workspace", live + (typed ? 103 : 96));
    const period = range(body.periodStart, target, ctx);
    if (!period) return;
    const { entries, expenses } = work(state, target, period.start, period.end);
    if (!entries && !expenses) return refusal(400, 501, "No time or expenses in this period.", live + (44 + submitting.indexOf(action)));
    if (type === "EXPENSE" ? !expenses : !entries) {
        return outside("A week is recorded with expenses when it is submitted for its expenses, and with time when it is submitted for its time or for everything.",
            type === "EXPENSE" ? "seed.expenses" : "seed.entries");
    }
    // A request that was withdrawn or rejected does not count: the week gets a new one (live-submissions.json row 59, live-approval-again.json row 5,
    // live-approval-details.json rows 74, 79 and 84).
    const open = requests(state, target, period).filter(({ status, ...item }) => !closed.includes(status?.state) && overlap(typeOf(item), type));
    return open.length ? submittedAgain(action, type, open, period, ctx) : success(201, submitted[action][type], () => {
        const made = record(target, type, period, ctx);
        state.approvals.push(made);
        submissions.set(made, { at: made.status.updatedAt, ids: recordsIn(state, target, period) });
        return made;
    });
}

/** A resubmission. The recording sends each refused body first for the caller and then for another person. */
function resubmit(action, { params, body }, ctx) {
    const { state, workspace, workspaceId, userId, now } = ctx, { type, period = "WEEKLY", periodStart } = body, forUser = params.userId !== undefined, target = params.userId ?? userId;
    const row = first => live + (first + (forUser ? 1 : 0)), kinds = forUser ? ["TIMESHEET", "EXPENSE"] : [everything, "TIMESHEET", "EXPENSE"];
    if (!readable(body)) return;
    // Every role gets these two refusals (write-errors-approvals.json rows 10 to 14 and 20 to 24, role-access-matrix.json rows 131, 314, 486 and 663).
    if (periodStart === undefined) return refusal(400, 501, "The periodStart parameter is required.", row(type === undefined ? 140 : 142));
    if (type === undefined || type === null) return refusal(400, 501, "type is null but nullable is false", row(136));
    const allowed = !forUser || actsFor(ctx, target);
    if (allowed === undefined) return;
    if (!kinds.includes(type)) {
        if (!allowed) return outside("No recording shows whether Clockify checks this value or the role first.", "body.type", kinds);
        return forUser ? refusal(400, 501, 'must match "TIMESHEET|EXPENSE"', live + 139) : outOfSet("type", kinds, { empty: true, none: true }, live + 138);
    }
    if (type === everything) return outside("A resubmission is recorded only with these types.", "body.type", ["TIMESHEET", "EXPENSE"]);
    if (period !== "WEEKLY") return outside("A resubmission is recorded only with period WEEKLY.", "body.period", ["WEEKLY"]);
    if (!periodStart.includes("T")) return outside("A resubmission is recorded only with an instant as its start.", "body.periodStart");
    if ((workspace.workspaceSettings?.approvalSettings?.approvalPeriod ?? "WEEKLY") !== "WEEKLY") {
        return outside("Approval requests are recorded only in a workspace with weekly approval.", "settings.approvalSettings");
    }
    if (!allowed) return denied;
    if (!find(state.users, target)) return refusal(400, 501, "User doesn't belong to Workspace", live + 155);
    const window = range(periodStart, target, ctx);
    if (!window) return;
    const open = requests(state, target, window).filter(item => ["PENDING", "APPROVED"].includes(item.status?.state));
    // The type TIMESHEET also finds a request for everything (rows 146 and 147).
    const found = open.find(item => typeOf(item) === type) ?? (type === "TIMESHEET" ? open.find(item => typeOf(item) === everything) : undefined);
    if (found ? found.status.state !== "PENDING" || !sameWeek(found, window) : open.length) {
        return outside("A resubmission is recorded only for a week with a pending request of the type, or without a pending or an approved request.", "seed.approvals");
    }
    if (!found) {
        return refusal(400, 501, `Cannot resubmit entries for user ${target}, workspace ${workspaceId}, period ${seconds(window.start)} - ${seconds(window.end - 1000)}`, live + (forUser ? 154 : 134));
    }
    // The request stays as it is, also its type. The reply puts the name of the caller beside the IDs of the persons who made and changed it (row 146).
    const { name: userName = "", email: userEmail = "" } = find(state.users, userId) ?? {};
    const reply = { ...found, status: { ...found.status, updatedByUserName: userName }, creator: { ...found.creator, userName, userEmail } };
    return success(200, forUser ? live + 146 : type === "EXPENSE" ? live + 135 : "effects-r13-effect.json#/rows/106", () => {
        // It now holds what the week got since the submission, and a report shows the time of the resubmission for all of it (live-approval-details.json
        // rows 44 and 49). No report shows the expenses of a request for everything after a resubmission for its time.
        submissions.set(found, { at: seconds(now), ids: recordsIn(state, target, window), timeOnly: typeOf(found) !== type });
        return reply;
    });
}

const states = ["WITHDRAWN_SUBMISSION", "WITHDRAWN_APPROVAL", "REJECTED", "APPROVED", "PENDING"];
// The recorded changes of a request, from and to a state. The second row shows a team manager who manages the person.
const changes = {
    PENDING: { WITHDRAWN_SUBMISSION: ["reads-effect-e1-admin.json#/rows/104"], APPROVED: ["reads-effect-e1-admin.json#/rows/109", matrix + 581],
        REJECTED: [live + 121], WITHDRAWN_APPROVAL: [tokens + 16] },
    APPROVED: { WITHDRAWN_APPROVAL: ["reads-effect-e1-admin.json#/rows/119", matrix + 632] },
};
// The recorded changes that Clockify refuses because of the state of the request.
const refusedChanges = {
    WITHDRAWN_SUBMISSION: { WITHDRAWN_SUBMISSION: live + 119, REJECTED: live + 120 }, REJECTED: { REJECTED: live + 123, WITHDRAWN_SUBMISSION: details + 72 },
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
