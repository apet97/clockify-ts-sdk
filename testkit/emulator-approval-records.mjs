// What an approval request holds: the time entries and expenses that it took when it was submitted. Every question about the approval of a record is
// answered here. Measured in live-approval-details.json (rows 36 to 56) and live-pending-changes.json (rows 18 to 83) in spec/evidence/recordings/:
// a changed record shows its new values in the request at once, a deleted one is gone, and a later one joins only with a resubmission.
import { find, outside } from "./emulator-values.mjs";

const everything = "TIMESHEET_AND_EXPENSE", tables = { TIMESHEET: "entries", EXPENSE: "expenses" };
const kindOf = record => record.date === undefined ? "TIMESHEET" : "EXPENSE";
const timeOf = ({ start, timeInterval, date }) => Date.parse(start ?? timeInterval?.start ?? date);
const isIn = (request, ...states) => states.includes(request.status?.state);

/** Whether the record is in the week of the person of the request. */
function inWeek({ owner, dateRange }, record) {
    const time = timeOf(record);
    return record.userId === owner?.userId && time >= Date.parse(dateRange?.start) && time <= Date.parse(dateRange?.end);
}
const covers = (request, record) => [everything, kindOf(record)].includes(request.type ?? everything) && inWeek(request, record);

// For each request and kind the groups of records that it took: one for each submission that added some, with its time.
const taken = new WeakMap();
const group = (at, records) => ({ at, ids: new Set(records.map(({ id }) => id)) });
/** Before the first write, a request of the seed holds the records of its week. */
const groups = (request, state) => taken.get(request) ?? Object.fromEntries(Object.entries(tables).map(([kind, table]) =>
    [kind, [group(request.status?.updatedAt, state[table].filter(record => covers(request, record)))]]));

/** Notes what each request holds. Call it before a write changes the weeks, and after a submission. */
export function keepSubmissions(state) {
    for (const request of state.approvals) if (!taken.has(request)) taken.set(request, groups(request, state));
}

/** Whether the request holds the record. For a new record, which has no ID yet, its week decides. */
const holds = (request, record) => record.id !== undefined && taken.has(request) ?
    taken.get(request)[kindOf(record)].some(({ ids }) => ids.has(record.id)) : covers(request, record);

/** The time entries and the expenses that the request holds, in the groups of its submissions. */
export const heldRecords = (request, state) => Object.fromEntries(Object.entries(groups(request, state)).map(([kind, list]) =>
    [tables[kind], list.map(({ ids }) => [...ids].map(id => find(state[tables[kind]], id)).filter(Boolean))]));

/** The records of the type that are in the week of the request, and that no pending or approved request holds. */
export const newRecords = (request, state, type) => Object.values(tables).flatMap(table => state[table]).filter(record => covers({ ...request, type }, record) &&
    !state.approvals.some(other => isIn(other, "PENDING", "APPROVED") && holds(other, record)));

/** Adds records to the request. No recording shows the submission time that a report gives a record which a second submission added. */
export function addRecords(request, state, records) {
    const list = groups(request, state);
    for (const kind of Object.keys(tables)) {
        const added = records.filter(record => kindOf(record) === kind);
        if (added.length) list[kind].push(group(undefined, added));
    }
    taken.set(request, list);
}

/** A resubmission adds the new records of its type, and then all records of this kind have its time (live-approval-details.json rows 45 to 49). */
export function resubmitRecords(request, state, type, at) {
    addRecords(request, state, newRecords(request, state, type));
    for (const item of taken.get(request)[type]) item.at = at;
}

/** The request that decides about a record: an approved one that holds it, else the last one that does. */
export function approvalRequest(record, state) {
    const holders = (state.approvals ?? []).filter(request => holds(request, record));
    return holders.find(request => isIn(request, "APPROVED")) ?? holders.at(-1);
}

/** When the record was submitted with the request, or undefined when no recording shows it. */
export const submittedAt = (request, record, state) => groups(request, state)[kindOf(record)].find(({ ids }) => ids.has(record.id))?.at;

/** Whether the record is approved. */
export const isApproved = (record, state) => record.approved === true || record.approvalStatus === "APPROVED" || isIn(approvalRequest(record, state) ?? {}, "APPROVED");

/** Whether an approval may refuse a write of the record: it is approved, or it lies in an approved week whose request does not hold it. */
export const inApprovedWeek = (record, state) => isApproved(record, state) || (state.approvals ?? []).some(request => isIn(request, "APPROVED") && covers(request, record));

/**
 * Whether recordings show what a change of records does to their requests: true, or undefined with the reason. A change is the stored record, and the
 * person and the time that it gets, or nothing for a deletion.
 */
export function recordedChange(changes, state) {
    for (const request of state.approvals.filter(row => isIn(row, "PENDING", "APPROVED"))) {
        const approved = isIn(request, "APPROVED"), gone = changes.filter(([record, next]) => !next && holds(request, record));
        if (approved && changes.some(([record]) => covers(request, record) && !holds(request, record))) {
            return outside("No recording changes a record that was made after the submission of its approved week.", "seed.approvals");
        }
        if (changes.some(([record, next]) => next && (holds(request, record) ? !inWeek(request, next) : !covers(request, record) && covers(request, next)))) {
            return outside("No recording moves a record into or out of the week of a pending or an approved request.", "seed.approvals");
        }
        const left = Object.values(heldRecords(request, state)).flat(2).length - gone.length;
        if (!approved && gone.length && !left && request.type !== "EXPENSE") {
            return outside("No recording deletes the last record of a pending request that holds time entries. Clockify withdraws a request for expenses then.", "seed.approvals");
        }
    }
    return true;
}

/** Clockify withdraws a pending request for expenses when its last one is deleted (live-pending-changes.json rows 42 to 44). */
export function withdrawEmpty(state) {
    for (const request of state.approvals) {
        if (isIn(request, "PENDING") && request.type === "EXPENSE" && taken.has(request) && taken.get(request).EXPENSE.some(({ ids }) => ids.size) &&
            !heldRecords(request, state).expenses.flat().length) request.status = { ...request.status, state: "WITHDRAWN_SUBMISSION" };
    }
}

/**
 * What the reply to an update of a time entry says about its approval (live-pending-changes.json rows 20, 28 and 32), or undefined with the reason. A read
 * has null in all three fields (row 33).
 */
export function approvalFields(entry, state) {
    const { state: status, currentApprovalLevel = 1 } = approvalRequest(entry, state)?.status ?? {};
    if (isApproved(entry, state) || status === "WITHDRAWN_APPROVAL") {
        return outside("No recording shows the approval fields in the reply to an update of an entry that is approved, or whose approval was withdrawn.", "seed.approvals");
    }
    const [approvalStatus, detailedApprovalStatus] = status === "PENDING" ? [status, status] : ["UNSUBMITTED", status === "REJECTED" ? status : "UNSUBMITTED"];
    return { approvalStatus, detailedApprovalStatus, currentApprovalLevel: detailedApprovalStatus === "UNSUBMITTED" ? null : currentApprovalLevel };
}
