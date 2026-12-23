// What an approval request holds. Every question about the approval of a time entry or an expense is answered here. Measured in
// live-approval-details.json (rows 36 to 56), live-pending-changes.json (rows 18 to 83), live-running-in-request.json, live-resubmitted-expenses.json,
// live-moved-records.json and live-pending-records.json (rows 10 to 94) in spec/evidence/recordings/: a submission takes the expenses of the week and
// the entries that have ended. A changed record shows its new values in the request at once, at its old place, and one that is deleted or moved to
// another week leaves it. A later one joins with the next submission.
import { find, outside } from "./emulator-values.mjs";

const everything = "TIMESHEET_AND_EXPENSE", tables = { TIMESHEET: "entries", EXPENSE: "expenses" };
const kindOf = record => record.date === undefined ? "TIMESHEET" : "EXPENSE";
const timeOf = ({ start, timeInterval, date }) => Date.parse(start ?? timeInterval?.start ?? date);
const ended = ({ timeInterval }) => timeInterval === undefined || Boolean(timeInterval.end);
const isIn = (request, ...states) => states.includes(request.status?.state);
const eachKind = make => Object.fromEntries(Object.entries(tables).map(([kind, table]) => [kind, make(kind, table)]));

/** Whether the record is in the week of the person of the request. */
function inWeek({ owner, dateRange }, record) {
    const time = timeOf(record);
    return record.userId === owner?.userId && time >= Date.parse(dateRange?.start) && time <= Date.parse(dateRange?.end);
}
const inWeekAndType = (request, record) => [everything, kindOf(record)].includes(request.type ?? everything) && inWeek(request, record);
/** Whether a submission of the request takes the record, when no other request holds it. */
const covers = (request, record) => inWeekAndType(request, record) && ended(record);

// For each request and kind what it took, in the order of its item: the ID and the time of the submission. A deleted record stays here, so the request
// holds it again when the add-on emulator's act() restores it. No recording shows that.
const taken = new WeakMap();
/**
 * Where each value of a custom field in an entry comes from: TIMEENTRY for one that a request sent, also when it equals the default, and else PROJECT or
 * WORKSPACE for the default. Only the item of an approval request says it (live-pending-changes.json rows 14 to 21).
 */
export const valueSources = new WeakMap();

/**
 * The field values of an entry as Clockify stores them on a write (entry-rules-2026-12-22.json, field.*): one for each
 * time-entry field of the workspace that is not inactive, with the value sent, the value held before, or the default of
 * the project or the workspace. A value for any other field is dropped. A field made later shows only after the next write.
 * An update keeps a value that it does not send, for the owner and a member alike (live-entry-replacements.json rows 14, 15, 35, 36, 73, 74,
 * 94 and 95), and so does the owner's bulk edit (entry-rules-2026-12-22.json row 368: the checkbox stays false and the number 5, neither one the
 * default). For the roles between them, and for the bulk edit of another role, this is inferred. The webhook of the same update shows the
 * default in its place (addon.mjs, `raised`).
 */
export function fieldValues(timeEntryId, projectId, sent = [], held = [], { customFields = [] }) {
    const given = (rows, match) => [rows?.find(row => match(row) && row.value !== undefined)].find(row => (row?.value ?? null) !== null);
    return customFields.filter(field => field.entityType === "TIMEENTRY" && field.status !== "INACTIVE")
        .map(({ id, name, type, workspaceDefaultValue = null, projectDefaultValues }) => {
            const own = row => row.customFieldId === id, sentOne = given(sent, own), heldOne = given(held, own), project = given(projectDefaultValues, row => row.projectId === projectId);
            const value = { customFieldId: id, timeEntryId, value: (sentOne ?? heldOne ?? project)?.value ?? workspaceDefaultValue, name, type };
            valueSources.set(value, sentOne ? "TIMEENTRY" : heldOne ? valueSources.get(heldOne) : project ? "PROJECT" : "WORKSPACE");
            return value;
        });
}
const byId = (a, b) => a.id < b.id ? -1 : 1;
// Clockify lists the latest record of a submission first, and records of one time by their IDs (live-approval-order.json row 28, reads-role-admin-nulls.json row 7).
const latestFirst = (a, b) => timeOf(b) - timeOf(a) || byId(a, b);

/** What the request took, by kind, without what left its week. Before the first write, a request of the seed has the records of its week. */
function noted(request, state) {
    const before = taken.get(request);
    return eachKind((kind, table) => before ? before[kind].filter(({ id }) => { const record = find(state[table], id); return !record || inWeek(request, record); }) :
        state[table].filter(record => kindOf(record) === kind && covers(request, record)).sort(latestFirst).map(({ id }) => ({ id, at: request.status?.updatedAt })));
}
/** What the request holds now, by kind. */
function holding(request, state) {
    const all = noted(request, state);
    return eachKind((kind, table) => all[kind].filter(({ id }) => find(state[table], id)));
}

const size = held => Object.values(held).flat().length;

/**
 * Notes what each request holds. Call it before a write, which may change the weeks, and after it. Clockify withdraws a pending request when its last
 * record is deleted (live-moved-records.json rows 13 to 34, live-pending-changes.json rows 42 to 44) or leaves the week (live-pending-records.json rows
 * 42 to 51).
 */
export function keepSubmissions(state) {
    for (const request of state.approvals) {
        const before = taken.get(request), held = holding(request, state);
        taken.set(request, noted(request, state));
        if (before && size(before) && !size(held) && isIn(request, "PENDING")) request.status = { ...request.status, state: "WITHDRAWN_SUBMISSION" };
    }
}

/** The approval period of the time, which the settings of the workspace give. */
export const timePeriodOf = ({ workspaceSettings }) => workspaceSettings?.approvalSettings?.approvalPeriod ?? "WEEKLY";

const lastPeriods = new WeakMap();
/**
 * Clockify withdraws the pending requests when somebody changes the approval period (live-approval-months.json and live-approval-half-months.json rows
 * 37, 38 and 42). Call it before each request, because the settings of a twin change without one.
 */
export function followPeriod(state, workspace) {
    const period = timePeriodOf(workspace), last = lastPeriods.get(state) ?? period;
    lastPeriods.set(state, period);
    if (period !== last) for (const request of state.approvals) if (isIn(request, "PENDING")) request.status = { ...request.status, state: "WITHDRAWN_SUBMISSION" };
}

/** Whether the request holds the record. For a new record, which has no ID yet, its week decides. */
const holds = (request, record) => record.id !== undefined && taken.has(request) ?
    inWeek(request, record) && taken.get(request)[kindOf(record)].some(({ id }) => id === record.id) : covers(request, record);

/** The time entries and the expenses that the request holds, in the order of its item. */
export function heldRecords(request, state) {
    const held = holding(request, state);
    return Object.fromEntries(Object.entries(tables).map(([kind, table]) => [table, held[kind].map(({ id }) => find(state[table], id))]));
}

/** Whether the request holds records of the other type than its own. */
export const holdsOtherType = (request, state) => Object.values(heldRecords(request, state)).flat().some(record => !inWeekAndType(request, record));

/** The records of the type that a submission of the week of the request takes: no pending or approved request holds them. */
export const newRecords = (request, state, type) => Object.values(tables).flatMap(table => state[table]).filter(record => covers({ ...request, type }, record) &&
    !state.approvals.some(other => isIn(other, "PENDING", "APPROVED") && holds(other, record)));

/**
 * Adds what a later submission takes behind the records of the earlier ones: the entries in the order in which they were made, and the expenses with
 * the latest first (live-pending-records.json rows 10 to 23, live-moved-records.json row 44). The order stays when a record gets another day (rows 33 to
 * 38). In a report an entry has the time of the submission that took it, and every expense that of the first one (rows 24, 25 and 66).
 */
export function addRecords(request, state, records, at) {
    const held = noted(request, state), order = { TIMESHEET: byId, EXPENSE: latestFirst };
    taken.set(request, eachKind(kind => [...held[kind], ...records.filter(record => kindOf(record) === kind).toSorted(order[kind])
        .map(({ id }) => ({ id, at: kind === "EXPENSE" ? request.status.updatedAt : at }))]));
}

/**
 * A resubmission, and a second submission for another person, add the new records of the type that they name. Unless that is EXPENSE, all entries of the
 * request have its time then (live-approval-details.json rows 45 to 49, live-submitted-again.json rows 59, 97, 121 and 130).
 */
export function resubmitRecords(request, state, type, at) {
    addRecords(request, state, newRecords(request, state, type), at);
    if (type !== "EXPENSE") for (const item of taken.get(request).TIMESHEET) item.at = at;
}

/**
 * The request that decides about a record: an approved one that holds it, else the last one that does. A request for one type can hold records of the other
 * type, and it does not decide about those: a report shows them as never submitted (live-submitted-again.json rows 75 to 77, live-submitted-unchanged.json
 * rows 19 and 29), and so does the reply to an update of the entry (row 31 there).
 */
export function approvalRequest(record, state) {
    const holders = (state.approvals ?? []).filter(request => inWeekAndType(request, record) && holds(request, record));
    return holders.find(request => isIn(request, "APPROVED")) ?? holders.at(-1);
}

/** When a submission took the record into the request. */
export const submittedAt = (request, record, state) => holding(request, state)[kindOf(record)].find(({ id }) => id === record.id)?.at;

/** Whether the record is approved. */
export const isApproved = (record, state) => record.approved === true || record.approvalStatus === "APPROVED" || isIn(approvalRequest(record, state) ?? {}, "APPROVED");

/** Whether an approval may refuse a write of the record: it is approved, or it lies in an approved week whose request does not hold it. */
export const inApprovedWeek = (record, state) => isApproved(record, state) || (state.approvals ?? []).some(request => isIn(request, "APPROVED") && inWeekAndType(request, record));

/** Whether the record lies in the week of a pending or an approved request for its kind. */
export const inSubmittedWeek = (record, state) => state.approvals.some(request => isIn(request, "PENDING", "APPROVED") && inWeekAndType(request, record));

/**
 * Whether recordings show what a change of records does to their requests: true, or undefined with the reason. A change is the stored record, and the
 * person and the time that it gets, or nothing for a deletion.
 */
export function recordedChange(changes, state) {
    for (const request of state.approvals.filter(row => isIn(row, "PENDING", "APPROVED"))) {
        const moved = changes.filter(([record, next]) => next && (holds(request, record) ? !inWeek(request, next) : !inWeek(request, record) && inWeekAndType(request, next)));
        if (isIn(request, "APPROVED") && moved.length) return outside("No recording moves a record into an approved week.", "seed.approvals");
        if (moved.some(([record, next]) => record.userId !== next.userId)) return outside("No recording gives a record of a submitted week to another person.", "seed.approvals");
    }
    return true;
}

/**
 * What the reply to an update of a time entry says about its approval, or undefined with the reason. `entry` is the record after the update: one that
 * left the week is in no request any more (live-pending-changes.json rows 20, 28 and 32, live-moved-records.json rows 57 and 59). A read has null in
 * all three fields (live-pending-changes.json row 33).
 */
export function approvalFields(entry, state) {
    const { state: status, currentApprovalLevel = 1 } = approvalRequest(entry, state)?.status ?? {};
    if (status === "WITHDRAWN_APPROVAL") {
        return outside("No recording shows the approval fields in the reply to an update of an entry whose approval was withdrawn.", "seed.approvals");
    }
    const [approvalStatus, detailedApprovalStatus] = status === "PENDING" ? [status, status] : ["UNSUBMITTED", status === "REJECTED" ? status : "UNSUBMITTED"];
    return { approvalStatus, detailedApprovalStatus, currentApprovalLevel: detailedApprovalStatus === "UNSUBMITTED" ? null : currentApprovalLevel };
}
