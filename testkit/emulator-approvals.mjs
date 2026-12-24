// Approval requests: what Clockify answers to a submission, a resubmission and a status change.
// Measured per role in spec/evidence/recordings/effects-w-e1.json (held out), effects-w-e2.json, effects-r13-effect.json,
// repeats-approvals.json, repeats-approvals3.json and reads-effect-e1-*.json. Clockify checks the body first, then the role.
import { coveredApprovalPeriod } from "@apet97/clockify115-sdk/dates";
import { administers } from "./emulator-controls.mjs";
import { approver, keepCovered, listAnswer, requestTypes, requestView } from "./emulator-approval-list.mjs";
import { addRecords, holdsOtherType, newRecords, resubmitRecords, timePeriodOf } from "./emulator-approval-records.mjs";
import { actsFor, denied, inCalendar, manages, onlyQuery, outOfSet, refusal, success } from "./emulator-people-rules.mjs";
import { weekdays } from "./emulator-report-rules.mjs";
import { find, outside, text, weekStartOf } from "./emulator-values.mjs";
import { wallClockInstant } from "./report-rows.mjs";

const seconds = time => new Date(time).toISOString().replace(/\.\d+Z$/, "Z");
const within = (time, start, end) => Date.parse(time) >= start && Date.parse(time) < end;
const live = "live-approval-requests.json#/rows/", details = "live-approval-details.json#/rows/", pending = "live-pending-changes.json#/rows/", records = "live-pending-records.json#/rows/", moved = "live-moved-records.json#/rows/", expenses = "live-resubmitted-expenses.json#/rows/",
    oneType = "live-pending-one-type.json#/rows/", twice = "live-submitted-again.json#/rows/", waiting = "live-submitted-unchanged.json#/rows/", running = "live-running-in-request.json#/rows/", bodyTypes = "live-type-in-body.json#/rows/", forms = "live-submission-forms.json#/rows/", personForms = "live-person-submission-forms.json#/rows/", tokens = "addon-tokens-approvals.json#/rows/", matrix = "spec/evidence/role-access-matrix.json#/rows/";

const firstDays = weekdays.slice(0, -1), periods = ["WEEKLY", "SEMI_MONTHLY", "MONTHLY"];

/**
 * The approval periods of the time and of the expenses, or undefined with the reason. `rows` has the recorded answers of a workspace in which they are not
 * both the week.
 */
export function approvalPeriods(workspace) {
    const time = timePeriodOf(workspace), { approvalEnabled, approvalPeriod: expenses = "WEEKLY" } = workspace.workspaceSettings?.expenseApprovalSettings ?? {};
    if (!periods.includes(time)) return outside("Clockify has no such approval period.", "settings.approvalSettings", periods);
    if (time === "WEEKLY" && expenses === "WEEKLY") return { time, expenses };
    if (approvalEnabled === false) return outside("No recording has another approval period than the week while expenses are not approved. To switch their approval off could change what people have approved already.", "settings.expenseApprovalSettings");
    const rows = otherPeriods[time]?.[expenses];
    return rows ? { time, expenses, rows } : outside("No recording has this pair of approval periods.", "settings.expenseApprovalSettings");
}

/**
 * The time zone and the first day of the week of a person, or undefined with the reason. They decide the person's approval periods, and the workspace's
 * and the caller's do not (live-approval-weeks.json, live-approval-week-edges.json, live-approval-months.json, live-approval-half-months.json).
 */
export function approvalPerson(userId, state) {
    const { timeZone = "UTC" } = find(state.users, userId)?.settings ?? {}, weekStart = weekStartOf(userId, state);
    if (!firstDays.includes(weekStart)) return outside("No approval request is recorded for a person whose week starts on " + weekStart + ".", "seed.memberProfiles", firstDays);
    return { timeZone, weekStart };
}

/**
 * The approval period that Clockify takes for a `periodStart`, or undefined with the reason. Only its UTC date counts (live-submission-edges.json rows 14
 * to 18, live-approval-months.json rows 69 to 90).
 */
function range(periodStart, target, period, { state }) {
    const person = approvalPerson(target, state);
    if (!person) return;
    const { start, end } = coveredApprovalPeriod(new Date(periodStart).toISOString().slice(0, 10), person, period);
    return { person, start: Date.parse(start), end: Date.parse(end) };
}

/**
 * Whether each expense lies in the same period by its day in UTC and by its instant, or undefined with the reason. West of UTC, midnight of a Monday is
 * Sunday for the person, and every recorded expense in a request belongs to a person in UTC.
 */
function sameByDay(type, target, { person, start, end }, state) {
    const inside = time => time >= start && time < end;
    const other = type !== "TIMESHEET" && state.expenses.find(({ userId, date }) => userId === target &&
        inside(Date.parse(date)) !== inside(wallClockInstant(date.slice(0, 10) + "T00:00:00", person.timeZone)));
    return !other || outside("The expense " + other.id + " lies in one approval period by its day in UTC and in another by its instant in the time zone of the person. " +
        "No recording shows which one counts.", "seed.expenses");
}

/** The time entries and expenses of the user in the range. */
function work(state, userId, start, end) {
    // A running timer counts, and the request does not hold it (live-running-in-request.json rows 12 and 13).
    return { entries: state.entries.some(row => row.userId === userId && within(row.timeInterval?.start, start, end)),
        expenses: state.expenses.some(row => row.userId === userId && within(row.date, start, end)) };
}

function record(target, type, { person, start, end }, { state, userId, workspaceId, nextId, now }) {
    const owner = find(state.users, target), caller = find(state.users, userId);
    return {
        id: nextId(), workspaceId, dateRange: { start: seconds(start), end: seconds(end - 1000) },
        owner: { userId: target, userName: owner?.name ?? "", timeZone: person.timeZone, startOfWeek: person.weekStart },
        status: { state: "PENDING", updatedBy: userId, updatedByUserName: caller?.name ?? "", updatedAt: seconds(now), note: "", currentApprovalLevel: 1 },
        type, creator: { userId, userName: caller?.name ?? "", userEmail: caller?.email ?? "" },
    };
}

/** The approval requests of the user that touch the range. */
const requests = (state, target, { start, end }) => state.approvals.filter(row => row.owner?.userId === target &&
    Date.parse(row.dateRange?.start) < end && Date.parse(row.dateRange?.end) >= start);
const sameWeek = (row, { start }) => Date.parse(row.dateRange.start) === start;

const everything = "TIMESHEET_AND_EXPENSE", periodChanged = "Approval period has changed, please update your app version.", noRecords = "No time or expenses in this period.", typeOf = row => row.type ?? everything;
/** Whether two types of requests hold the same records. Time and expenses are separate requests of one week (rows 87 and 88). */
const overlap = (a, b) => a === b || a === everything || b === everything;
const withoutSeconds = /^\d{4}-\d\d-\d\dT\d\d:\d\d(?:Z|[+-]\d\d:\d\d)?$/;
// The recording sends each refused body once with each of these operations, in this order.
const submitting = ["approvals.submit", "approvals.submitWithType", "approvals.submitForUser", "approvals.submitForUserWithType"];
// The first recorded request of each operation and type.
const submitted = {
    "approvals.submit": { TIMESHEET: "reads-effect-e1-admin.json#/rows/76", EXPENSE: records + 109, [everything]: live + 10 },
    "approvals.submitWithType": { TIMESHEET: "effects-r13-effect.json#/rows/16", EXPENSE: live + 88 },
    "approvals.submitForUser": { TIMESHEET: "effects-w-e2.json#/rows/520", [everything]: live + 92 },
    "approvals.submitForUserWithType": { TIMESHEET: "reads-effect-e1-admin.json#/rows/120", EXPENSE: live + 99, [everything]: live + 100 },
};
/**
 * The recorded submissions of a week whose request is pending, and the recorded resubmissions: the operation, the type that it sends and the type of the
 * request. In the first row of a pair the request takes no record, and in the second one it takes new ones. Without a row the twin gives no answer.
 */
const repeated = {
    "approvals.submit": { TIMESHEET: { TIMESHEET: [twice + 15, twice + 24], [everything]: [waiting + 40, twice + 35] }, EXPENSE: { EXPENSE: [waiting + 76], [everything]: [twice + 37, waiting + 119] },
        [everything]: { TIMESHEET: [waiting + 66, pending + 25], EXPENSE: [waiting + 84, records + 72], [everything]: [live + 15, moved + 43] } },
    "approvals.submitWithType": { TIMESHEET: { TIMESHEET: [live + 90, running + 15], [everything]: [details + 60, records + 81] },
        EXPENSE: { EXPENSE: [waiting + 74, twice + 46], [everything]: [details + 61, oneType + 92] } },
    "approvals.submitForUser": { TIMESHEET: { TIMESHEET: [twice + 128, oneType + 16], [everything]: [waiting + 42, twice + 117] },
        EXPENSE: { EXPENSE: [oneType + 112, oneType + 48], [everything]: [waiting + 44, twice + 119] },
        [everything]: { TIMESHEET: [waiting + 62, twice + 66], EXPENSE: [waiting + 78, twice + 75], [everything]: [waiting + 52, twice + 57] } },
    "approvals.submitForUserWithType": { TIMESHEET: { TIMESHEET: [pending + 69, twice + 95], [everything]: [waiting + 46, records + 90] },
        EXPENSE: { EXPENSE: [twice + 103, twice + 106], [everything]: [waiting + 48, records + 92] },
        [everything]: { TIMESHEET: [waiting + 92, waiting + 96], EXPENSE: [waiting + 104, waiting + 108], [everything]: [waiting + 50, twice + 86] } },
    "approvals.resubmit": { TIMESHEET: { TIMESHEET: [running + 24, moved + 63], [everything]: [moved + 45, expenses + 23] },
        EXPENSE: { EXPENSE: [live + 135, records + 63], [everything]: [moved + 47, expenses + 27] } },
    "approvals.resubmitForUser": { TIMESHEET: { TIMESHEET: ["repeats-approvals3.json#/rows/13", "repeats-approvals3.json#/rows/11"], [everything]: [live + 146, twice + 139] },
        EXPENSE: { EXPENSE: [waiting + 80], [everything]: [waiting + 54, twice + 141] } },
};
/** The rows that live-approval-months.json and live-approval-half-months.json share: the time has the period `time`, and the expenses have the week. */
const besideWeeks = (file, time, third) => ({
    first: { "approvals.submitWithType": { TIMESHEET: file + 44 }, "approvals.submitForUser": { [everything]: file + 93 } },
    again: { "approvals.submitForUser": { [everything]: { TIMESHEET: [file + 66] } }, "approvals.resubmit": { TIMESHEET: { TIMESHEET: [file + 61] } } },
    changed: { "approvals.submit": { [everything]: { WEEKLY: file + 39, [third]: file + 40, [time]: file + 41 } }, "approvals.submitWithType": { TIMESHEET: { WEEKLY: file + 56 }, EXPENSE: { [time]: file + 60 } } },
});
const more = "live-approval-months-more.json#/rows/", both = "live-approval-months-both.json#/rows/", months = besideWeeks("live-approval-months.json#/rows/", "MONTHLY", "SEMI_MONTHLY");
/**
 * The recorded answers by the period of the time and the one of the expenses, for each operation and type. `first` and `again` are as `submitted` and
 * `repeated`, `changed` has the refused periods, `empty` a period without records, and `missing` a resubmission without a pending request.
 */
const otherPeriods = {
    MONTHLY: {
        WEEKLY: {
            first: { ...months.first, "approvals.submitWithType": { TIMESHEET: months.first["approvals.submitWithType"].TIMESHEET, EXPENSE: more + 15 } },
            again: { ...months.again, "approvals.submitWithType": { TIMESHEET: { TIMESHEET: [more + 24] } },
                "approvals.resubmit": { TIMESHEET: { TIMESHEET: [...months.again["approvals.resubmit"].TIMESHEET.TIMESHEET, more + 26] } } },
            changed: { ...months.changed, "approvals.resubmit": { EXPENSE: { MONTHLY: more + 27 } } },
            empty: { "approvals.submitWithType": { TIMESHEET: more + 20 }, "approvals.submitForUser": { [everything]: more + 22 } },
            missing: { "approvals.resubmit": { TIMESHEET: more + 30 } },
        },
        MONTHLY: {
            first: { "approvals.submit": { [everything]: both + 15 }, "approvals.submitWithType": { TIMESHEET: both + 18, EXPENSE: both + 19 },
                "approvals.submitForUser": { [everything]: both + 26 }, "approvals.submitForUserWithType": { [everything]: both + 23 } },
            changed: { "approvals.submit": { [everything]: { WEEKLY: both + 28 } }, "approvals.submitWithType": { TIMESHEET: { WEEKLY: both + 29 }, EXPENSE: { WEEKLY: both + 30 } },
                "approvals.submitForUserWithType": { [everything]: { WEEKLY: both + 31 } } },
            empty: { "approvals.submit": { [everything]: both + 32 } },
        },
    },
    SEMI_MONTHLY: { WEEKLY: besideWeeks("live-approval-half-months.json#/rows/", "SEMI_MONTHLY", "MONTHLY") },
};
// With the caller's own ID in the path, each of these was sent twice, and nothing was new.
const repeatedForOneself = { "approvals.submitForUser": [everything, "repeats-approvals.json#/rows/12"], "approvals.submitForUserWithType": ["TIMESHEET", "repeats-approvals.json#/rows/20"] };

/**
 * The period that Clockify reads: WEEKLY for none, an empty one or null, and a known word in any letter case (rows 22 and 26 to 28 of
 * live-submission-forms.json and live-person-submission-forms.json, live-pending-records.json rows 124 and 125, live-pending-changes.json rows 96 and 99
 * to 101). Undefined for anything but text.
 */
function periodForm(period) {
    if ((period ?? "") === "") return "WEEKLY";
    if (!text(period)) return outside("A period is recorded only as text, null or left out.", "body.period", periods);
    return periods.find(word => word === period.toUpperCase()) ?? period;
}

/**
 * What Clockify reads in the start of a period: nothing, an instant, or a text in a wrong form. An instant needs seconds and a zone, and its day has to be
 * in the calendar (rows 10 to 21 of live-submission-forms.json and live-person-submission-forms.json, live-pending-records.json row 123,
 * live-pending-changes.json rows 84 to 94). Undefined for a form that no recording has.
 */
function startForm(value) {
    if ((value ?? "") === "") return "missing";
    const [instant, zone] = text(value) && /^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{3})?(Z|[+-]\d\d:\d\d)?$/.exec(value) || [];
    if (instant ? !zone || !inCalendar(value) : text(value) && (!/^\d{4}-\d\d-\d\d./.test(value) || withoutSeconds.test(value))) return "malformed";
    return instant ? "instant" : outside("The start of a period is recorded as an instant with seconds and a zone, such as 2026-12-07T00:00:00Z.", "body.periodStart");
}

/** Whether Clockify knows the word as a type, in any letter case. Of these words, the body takes only TIMESHEET and EXPENSE as they are. */
const isType = word => word === "" || requestTypes.includes(word.toUpperCase());
const bodyType = 'must match "TIMESHEET|EXPENSE"', tellsType = row => outOfSet("type", requestTypes, { empty: true, none: true }, row);

/**
 * Clockify's refusals of the values in a submission, and the first one is the answer: an unknown type in the body, an unknown period, an unknown type in the
 * path, another period than that of the workspace, and the form of the start (live-pending-records.json rows 126 to 130, 134 and 138). Clockify checks the
 * type in the body and an unknown period in no fixed order, and gives one of two messages for an unknown type (live-two-wrong-values.json). `first` marks
 * those that come before the role (live-pending-records.json rows 131, 132, 135, 136, 139 and 140), and `alone` those that no recording has before others.
 */
function wrongValues(action, type, period, start, { periodStart }, weekly) {
    const row = first => live + (first + submitting.indexOf(action)), forOther = action.startsWith("approvals.submitForUser");
    const typed = action.endsWith("WithType"), both = action === "approvals.submitWithType" && type === everything;
    // Both recordings have the same bodies in the same rows: one for the caller's own submission, and one for a person in the path.
    const form = first => (forOther ? personForms : forms) + (first + (typed ? 20 * [everything, "TIMESHEET", "EXPENSE"].indexOf(type) : 0));
    return [
        // Every role gets the refusal of a missing start (write-errors-approvals.json rows 15 to 19 and 25 to 29) and of an unknown type in the path.
        start === "missing" && { first: true, alone: true, parameter: "body.periodStart", refused: refusal(400, 501, "The periodStart parameter is required.", periodStart === undefined ? row(48) : form(periodStart === "" ? 19 : 20)) },
        both && { alone: true, parameter: "path.type", refused: outOfSet("type", ["TIMESHEET", "EXPENSE"], {}, live + 89) },
        !typed && !["TIMESHEET", "EXPENSE", null].includes(type) && (isType(type) ?
            { alone: true, parameter: "body.type", refused: refusal(400, 501, bodyType, bodyTypes + ((forOther ? 21 : 14) + (type === everything ? 0 : type === "" ? 2 : 1))) } :
            { parameter: "body.type", refused: tellsType(bodyTypes + (forOther ? 53 : 18)) }),
        !periods.includes(period) && { first: true, parameter: "body.period", refused: outOfSet("period", periods, { empty: true, none: true }, row(56)) },
        typed && !requestTypes.includes(type) && { first: true, parameter: "path.type", refused: refusal(403, 501, "Access Denied", live + (forOther ? 104 : 91)) },
        weekly && periods.includes(period) && period !== "WEEKLY" && { parameter: "body.period", refused: refusal(400, 501, periodChanged, row(60)) },
        start === "malformed" && { parameter: "body.periodStart", refused: refusal(400, 501, "You entered periodStart in invalid format. Example of correct format: | 2018-11-29T13:00:46Z |",
            withoutSeconds.test(periodStart) ? records + 123 : /T/.test(periodStart) ? form(15) : row(64)) },
    ].filter(Boolean);
}

/**
 * The refusal of a submission or a resubmission before its week counts: for a value that comes before the role, for the role, for another value and for a
 * person whom the workspace does not have (`stranger` is the row). Null when there is none, and undefined for what no recording shows.
 */
function refusedBefore([{ first, alone, parameter, refused } = {}, second], forUser, target, stranger, approval, ctx) {
    if (second && alone) return outside("No recording sends these wrong values together.", parameter);
    if (first) return refused;
    if (!approval) return;
    const allowed = !forUser || actsFor(ctx, target), known = allowed && find(ctx.state.users, target);
    if (allowed === undefined) return;
    if (!allowed && parameter !== "body.type") return denied;
    if (refused && approval.rows) return outside("This wrong value is recorded only in a workspace that approves by the week.", parameter);
    if (refused && !known) return outside(`No recording shows whether Clockify checks this value or the ${allowed ? "person" : "role"} first.`, parameter);
    return refused ?? (known ? null : refusal(400, 501, "User doesn't belong to Workspace", live + stranger));
}

/**
 * What Clockify answers to the period of a request when the time and the expenses are not both approved by the week. A request for one of them needs its
 * period. A person's own request for both needs one period for the two, and the one for another person looks at the time only. Null when the period is
 * right, and undefined for what no recording shows.
 */
function inOtherPeriod(action, type, sent, { time, expenses, rows }, own) {
    const refused = rows.changed[action]?.[type]?.[sent];
    if (refused) return refusal(400, 501, periodChanged, refused);
    const known = rows.first[action]?.[type] || rows.again?.[action]?.[type];
    return sent === (type === "EXPENSE" ? expenses : time) && !own && known ? null :
        outside(`While the time is approved ${time} and the expenses ${expenses}, no recording has this request.`, "settings.approvalSettings");
}

const closed = ["REJECTED", "WITHDRAWN_SUBMISSION", "WITHDRAWN_APPROVAL"];

/**
 * A request as the reply to a second submission or a resubmission shows it: with the name of the caller beside the IDs of the persons who made and
 * changed it. The stored request keeps their names (live-pending-changes.json rows 67, 68, 81 and 82, live-approval-requests.json row 146).
 */
function namedByCaller(row, ctx) {
    const { name: userName = "", email: userEmail = "" } = find(ctx.state.users, ctx.userId) ?? {}, { status, creator, ...request } = requestView(row, ctx);
    return { ...request, status: { ...status, updatedByUserName: userName }, creator: { ...creator, userName, userEmail } };
}

/**
 * The submission of a week that has a pending request for the same records. The person's own one takes all new records, whichever type it names. It changes
 * the type of the request when it names none, and Clockify refuses it when it names the type of the request. One for another person takes the new records
 * of the type that it names, or all of them, and the type of the request stays. So a request for one type can hold records of the other one.
 */
function submittedAgain(action, type, open, period, { rows }, ctx) {
    const { state } = ctx, row = open.find(item => typeOf(item) === "TIMESHEET") ?? open[0], own = typeOf(row), personal = !action.startsWith("approvals.submitForUser");
    const all = newRecords(row, state, everything), taken = personal && !rows ? all : newRecords(row, state, type);
    const again = (source, change = {}) => success(201, source, () => {
        if (personal) addRecords(row, state, all, seconds(ctx.now));
        else resubmitRecords(row, state, type, seconds(ctx.now));
        return namedByCaller(Object.assign(row, change), ctx);
    });
    if (open.some(({ status }) => status?.state !== "PENDING")) return outside("No recording submits a week that has an approved request.", "seed.approvals");
    if (!open.every(item => sameWeek(item, period))) return outside("No recording submits a week that a request for another week overlaps.", "seed.approvals");
    if (open.length > 1) {
        // The request for the time changes its type, and the one for the expenses stays.
        const recorded = !rows && personal && own === "TIMESHEET" && open.length === 2 && open.some(item => typeOf(item) === "EXPENSE") && !all.length;
        return recorded ? again(details + 36, { type }) : outside("For a week with two pending requests, one for the time and one for the expenses, only the person's own submission without a type and without new records is recorded.", "seed.approvals");
    }
    if (!personal && row.owner.userId === ctx.userId) {
        const [sent, source] = repeatedForOneself[action];
        return type === sent && own === type && !all.length ? again(source) :
            outside("With the caller's own ID in the path, a second submission is recorded only for the same type and without new records.", "seed.approvals");
    }
    const source = (rows ? rows.again : repeated)?.[action]?.[type]?.[own]?.[taken.length ? 1 : 0];
    if (!source) return outside(`No recording has this submission of ${type} for a week that has a pending request for ${own} and ${taken.length ? "" : "no "}new records for it.`, "seed.approvals");
    // Also when somebody else made the request (live-pending-changes.json row 79).
    if (personal && own === type && type !== everything) return refusal(400, 501, "Period already submitted.", source);
    return again(source, personal && type === everything ? { type } : {});
}

function submit(action, { params, body }, ctx) {
    const { state, userId } = ctx, typed = action.endsWith("WithType"), forUser = params.userId !== undefined, target = params.userId ?? userId;
    // The path of approvals.submitWithType names its type approvalRequestId.
    const named = typed ? params.type ?? params.approvalRequestId : body.type, type = named ?? everything, start = startForm(body.periodStart), word = periodForm(body.period);
    if (!start || !word) return;
    if (typeof type !== "string") return outside("The type of a submission is recorded only as text, null or left out.", "body.type", ["TIMESHEET", "EXPENSE"]);
    const approval = approvalPeriods(ctx.workspace), rows = approval?.rows;
    const stop = refusedBefore(wrongValues(action, named ?? null, word, start, body, !rows), forUser, target, typed ? 103 : 96, approval, ctx);
    if (stop !== null) return stop;
    // No recording of another period has a type in the body.
    const other = rows ? !typed && named ? outside("The type in the body is recorded only in a workspace that approves by the week.", "settings.approvalSettings") :
        inOtherPeriod(action, type, word, approval, forUser && target === userId) : null;
    if (other !== null) return other;
    const period = range(body.periodStart, target, type === "EXPENSE" ? approval.expenses : approval.time, ctx);
    if (!period || !sameByDay(type, target, period, state)) return;
    const { entries, expenses } = work(state, target, period.start, period.end), held = { TIMESHEET: entries, EXPENSE: expenses, [everything]: entries || expenses };
    // A week with one kind of record is empty for the other type (live-pending-changes.json rows 45 to 62).
    const empty = rows && !entries && !expenses && rows.empty?.[action]?.[type];
    if (!held[type] && rows) return empty ? refusal(400, 501, noRecords, empty) : outside("No recording submits this empty period of a workspace that does not approve by the week.", "body.periodStart");
    if (!held[type]) return refusal(400, 501, noRecords, entries || expenses ? pending + (type === "EXPENSE" ? 58 : 47) : live + (44 + submitting.indexOf(action)));
    // A request that was withdrawn or rejected does not count: the week gets a new one (live-submissions.json row 59, live-approval-again.json row 5,
    // live-approval-details.json rows 74, 79 and 84).
    const open = requests(state, target, period).filter(({ status, ...item }) => !closed.includes(status?.state) && overlap(typeOf(item), type));
    if (named !== null && open.length) return submittedAgain(action, type, open, period, approval, ctx);
    const accepted = (rows ? rows.first : submitted)[action];
    if (named === null || !accepted[type]) {
        return outside("In a week with records, no recording makes a request with this type in the body.", "body.type", Object.keys(accepted).filter(name => name !== everything));
    }
    return success(201, accepted[type], () => {
        const made = record(target, type, period, ctx);
        state.approvals.push(made);
        return made;
    });
}

/**
 * Clockify's refusals of the values in a resubmission, marked and used as those of a submission (live-two-wrong-values.json). Those that come before the role
 * are recorded for every role (write-errors-approvals.json rows 10 to 14 and 20 to 24, role-access-matrix.json rows 131, 314, 486 and 663,
 * live-pending-changes.json rows 110 to 112), and it comes before the others (rows 113 to 115, live-pending-records.json rows 137 and 141).
 */
function wrongAgain({ type, periodStart }, start, word, forUser, weekly) {
    // The recording sends each refused body first for the caller and then for another person.
    const row = first => live + (first + (forUser ? 1 : 0)), none = (type ?? null) === null;
    return [
        // An empty body lacks the start and the type (row 140).
        start === "missing" && { first: true, alone: true, parameter: "body.periodStart", refused: refusal(400, 501, "The periodStart parameter is required.", periodStart === undefined ? row(type === undefined ? 140 : 142) : pending + 93) },
        none && start !== "missing" && { first: true, alone: true, parameter: "body.type", refused: refusal(400, 501, "type is null but nullable is false", type === null ? pending + 105 : row(136)) },
        !none && !["TIMESHEET", "EXPENSE"].includes(type) && (isType(type) ?
            { alone: true, parameter: "body.type", refused: refusal(400, 501, bodyType, type === everything ? pending + 103 : records + (type === "" ? 143 : 142)) } :
            { parameter: "body.type", refused: forUser ? refusal(400, 501, bodyType, live + 139) : tellsType(live + 138) }),
        !periods.includes(word) && { first: true, parameter: "body.period", refused: outOfSet("period", periods, { empty: true, none: true }, pending + (forUser ? 110 : 95)) },
        weekly && word !== "WEEKLY" && periods.includes(word) && { alone: true, parameter: "body.period", refused: refusal(400, 501, periodChanged, pending + 97) },
        start === "malformed" && { parameter: "body.periodStart", refused: refusal(400, 501, "You entered periodStart in invalid format. Example of correct format: | 2018-11-29T13:00:46Z |", pending + (forUser ? 115 : 91)) },
    ].filter(Boolean);
}

/** A resubmission. */
function resubmit(action, { params, body }, ctx) {
    const { state, workspaceId, userId, now } = ctx, { type, period, periodStart } = body, forUser = params.userId !== undefined, target = params.userId ?? userId, start = startForm(periodStart), word = periodForm(period);
    if (!start || !word) return;
    if (typeof (type ?? "") !== "string") return outside("The type of a resubmission is recorded only as text, null or left out.", "body.type", ["TIMESHEET", "EXPENSE"]);
    const approval = approvalPeriods(ctx.workspace), rows = approval?.rows, stop = refusedBefore(wrongAgain(body, start, word, forUser, !rows), forUser, target, 155, approval, ctx);
    if (stop !== null) return stop;
    const wrong = rows ? inOtherPeriod(action, type, word, approval, forUser) : null;
    if (wrong !== null) return wrong;
    const window = range(periodStart, target, type === "EXPENSE" ? approval.expenses : approval.time, ctx);
    if (!window || !sameByDay(type, target, window, state)) return;
    const open = requests(state, target, window).filter(item => ["PENDING", "APPROVED"].includes(item.status?.state));
    const refusedAgain = (source) => refusal(400, 501, `Cannot resubmit entries for user ${target}, workspace ${workspaceId}, period ${seconds(window.start)} - ${seconds(window.end - 1000)}`, source);
    // An approved request takes nothing more, also when the week has a new entry (live-open-approved-week.json rows 57 and 58).
    if (!forUser && type === "TIMESHEET" && open.length === 1 && open[0].status.state === "APPROVED" && typeOf(open[0]) === everything && sameWeek(open[0], window)) return refusedAgain(approvedWeek + 58);
    if (!open.every(item => item.status.state === "PENDING" && sameWeek(item, window))) {
        return outside("A resubmission is recorded only for a week with a pending request, without a pending or an approved one, or of the own time of a week that is approved with its expenses.", "seed.approvals");
    }
    // Both types also find a request for everything (rows 146 and 147, live-resubmitted-expenses.json row 27), and none finds one for the other type alone,
    // whether the week has other records (live-pending-records.json rows 98 and 104) or not (live-submitted-unchanged.json rows 64 and 82).
    const found = open.find(item => typeOf(item) === type) ?? open.find(item => typeOf(item) === everything);
    if (!found) {
        const missing = open.length ? undefined : rows?.missing?.[action]?.[type];
        if (rows && !missing) return outside("No recording has this resubmission in a workspace that does not approve by the week.", "seed.approvals");
        const other = forUser ? waiting + (type === "EXPENSE" ? 64 : 82) : records + (type === "EXPENSE" ? 98 : 104);
        return refusedAgain(missing ?? (open.length ? other : live + (forUser ? 154 : 134)));
    }
    const added = newRecords(found, state, type).length, source = (rows ? rows.again : repeated)[action][type][typeOf(found)]?.[added ? 1 : 0];
    if (!source) return outside(`No recording has this resubmission of ${type} for a week that has a pending request for ${typeOf(found)} and ${added ? "" : "no "}new records for it.`, "seed.approvals");
    // The request stays as it is, also its type and its last change.
    return success(200, source, () => {
        resubmitRecords(found, state, type, seconds(now));
        return namedByCaller(found, ctx);
    });
}

const approvedWeek = "live-open-approved-week.json#/rows/";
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
    WITHDRAWN_APPROVAL: { WITHDRAWN_APPROVAL: tokens + 31, REJECTED: tokens + 144, APPROVED: approvedWeek + 61 },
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
    if (!recorded) {
        const why = [from, to].includes("APPROVED") ? " It cannot be measured: Clockify keeps an approved request for good, also after a withdrawal, and can send an email about it." : "";
        return outside(`No recording changes a request from ${from} to ${to}.${why}`, "body.state", Object.keys(changes[from] ?? {}));
    }
    if (!source) return outside("No recording shows a team manager who makes this change for a person that he manages.", "role");
    if (!withdraws && holdsOtherType(row, state)) return outside("No recording decides about a request for one type that also holds records of the other type.", "seed.approvals");
    if (note !== undefined && typeof note !== "string") return outside("A note is recorded only as text.", "body.note");
    // No recording decides with an empty note, so its reply is a guess.
    return success(200, source, () => {
        // A rejection and a withdrawn approval keep the note (row 121, live-open-approved-week.json row 60; row 118 and reads-effect-e1-admin.json row 109 have an empty one).
        row.status = { state: to, updatedBy: userId, updatedByUserName: find(state.users, userId)?.name ?? "", updatedAt: seconds(now),
            note: to === "REJECTED" || (to === "WITHDRAWN_APPROVAL" && note) ? note ?? null : withdraws || note !== undefined ? "" : null, currentApprovalLevel: 1 };
        if (to === "APPROVED" || to === "WITHDRAWN_APPROVAL") keepCovered(row, ctx);
        return requestView(row, ctx);
    }, note === "" && !withdraws);
}

export function approvals(action, request, ctx) {
    if (action === "approvals.list") return listAnswer(request, ctx);
    if (!onlyQuery(request.query)) return;
    if (action === "approvals.updateStatus") return updateStatus(request, ctx);
    return action.startsWith("approvals.resubmit") ? resubmit(action, request, ctx) : submit(action, request, ctx);
}
