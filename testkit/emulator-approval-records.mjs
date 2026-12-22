// What an approval request holds. Every question about the approval of a time entry or an expense is answered here. Measured in
// live-approval-details.json (rows 36 to 56), live-pending-changes.json (rows 18 to 83), live-running-in-request.json, live-resubmitted-expenses.json
// and live-moved-records.json in spec/evidence/recordings/: a submission takes the expenses of the week and the entries that have ended. A changed
// record shows its new values in the request at once, and one that is deleted or moved to another week leaves it. A later one joins with the next
// submission.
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

// For each request and kind what it took, in the order of its item: the ID, the time of the submission, and whether a later submission added it. A
// deleted record stays here, so the request holds it again when the add-on emulator's act() restores it. No recording shows that.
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
 * Notes what each request holds. Call it before a write, which may change the weeks, and after it. Clockify withdraws a pending request with its last
 * record (live-moved-records.json rows 13 to 34, live-pending-changes.json rows 42 to 44).
 */
export function keepSubmissions(state) {
    for (const request of state.approvals) {
        const before = taken.get(request), held = holding(request, state);
        taken.set(request, noted(request, state));
        if (before && size(before) && !size(held) && isIn(request, "PENDING")) request.status = { ...request.status, state: "WITHDRAWN_SUBMISSION" };
    }
}

/** Whether the request holds the record. For a new record, which has no ID yet, its week decides. */
const holds = (request, record) => record.id !== undefined && taken.has(request) ?
    inWeek(request, record) && taken.get(request)[kindOf(record)].some(({ id }) => id === record.id) : covers(request, record);

/** The time entries and the expenses that the request holds, in the order of its item. */
export function heldRecords(request, state) {
    const held = holding(request, state);
    return Object.fromEntries(Object.entries(tables).map(([kind, table]) => [table, held[kind].map(({ id }) => find(state[table], id))]));
}

/** Whether recordings show the order of the records in the item of the request: true, or undefined with the reason. */
export function recordedOrder(request, state) {
    const held = holding(request, state), rows = (table, list) => list.map(({ id }) => find(state[table], id));
    const sorted = list => list.toSorted(latestFirst).every((record, at) => record === list[at]);
    if (!Object.entries(tables).every(([kind, table]) => sorted(rows(table, held[kind].filter(({ later }) => !later))))) {
        return outside("No recording shows the order in an approval request after a record got another time than at the submission.", "seed.approvals");
    }
    return sorted(rows("expenses", held.EXPENSE.filter(({ later }) => later))) ||
        outside("No recording shows the order of later expenses in an approval request, when the latest was not made first.", "seed.approvals");
}

/** The records of the type that a submission of the week of the request takes: no pending or approved request holds them. */
export const newRecords = (request, state, type) => Object.values(tables).flatMap(table => state[table]).filter(record => covers({ ...request, type }, record) &&
    !state.approvals.some(other => isIn(other, "PENDING", "APPROVED") && holds(other, record)));

/**
 * Adds records to a pending request, in the order in which they were made (live-moved-records.json row 44, live-running-in-request.json row 21). In a
 * report every expense keeps the time of the first submission (live-moved-records.json row 50). For an entry that a second submission added, no
 * recording shows the time before a resubmission.
 */
export function addRecords(request, state, records) {
    const held = noted(request, state), added = records.toSorted(byId);
    taken.set(request, eachKind(kind => [...held[kind], ...added.filter(record => kindOf(record) === kind)
        .map(({ id }) => ({ id, at: kind === "EXPENSE" ? request.status.updatedAt : undefined, later: true }))]));
}

/** A resubmission adds the new records of its type. All entries of the request have its time then (live-approval-details.json rows 45 to 49). */
export function resubmitRecords(request, state, type, at) {
    addRecords(request, state, newRecords(request, state, type));
    if (type === "TIMESHEET") for (const item of taken.get(request).TIMESHEET) item.at = at;
}

/** The request that decides about a record: an approved one that holds it, else the last one that does. */
export function approvalRequest(record, state) {
    const holders = (state.approvals ?? []).filter(request => holds(request, record));
    return holders.find(request => isIn(request, "APPROVED")) ?? holders.at(-1);
}

/** When the record was submitted with the request, or undefined when no recording shows it. */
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
        const leaving = changes.filter(([record, next]) => next && holds(request, record) && !inWeek(request, next));
        const moved = [...leaving, ...changes.filter(([record, next]) => next && !inWeek(request, record) && inWeekAndType(request, next))];
        if (isIn(request, "APPROVED")) {
            if (changes.some(([record]) => inWeekAndType(request, record) && !holds(request, record))) {
                return outside("No recording changes a record of an approved week that its request does not hold: one that was made after the submission, or that ran then.", "seed.approvals");
            }
            if (moved.length) return outside("No recording moves a record into or out of an approved week.", "seed.approvals");
        } else if (moved.some(([{ date }]) => date !== undefined)) {
            return outside("No recording moves an expense into or out of the week of a pending request.", "seed.approvals");
        } else if (leaving.length && leaving.length === size(holding(request, state))) {
            return outside("No recording moves the last record of a pending request out of its week.", "seed.approvals");
        }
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
    if (isApproved(entry, state) || status === "WITHDRAWN_APPROVAL") {
        return outside("No recording shows the approval fields in the reply to an update of an entry that is approved, or whose approval was withdrawn.", "seed.approvals");
    }
    const [approvalStatus, detailedApprovalStatus] = status === "PENDING" ? [status, status] : ["UNSUBMITTED", status === "REJECTED" ? status : "UNSUBMITTED"];
    return { approvalStatus, detailedApprovalStatus, currentApprovalLevel: detailedApprovalStatus === "UNSUBMITTED" ? null : currentApprovalLevel };
}
