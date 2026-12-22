// What a report says about the approval of a time entry or an expense. Their own records do not show it: the approval request of their
// week decides. Recorded in spec/evidence/recordings/live-approval-columns.json, live-submissions.json (rows 9 to 83, with expenses) and
// live-approved-records.json (rows 0 to 7).
import { submissions } from "./emulator-approvals.mjs";
import { approvalRequest } from "./emulator-entry-controls.mjs";
import { instant, refused } from "./emulator-values.mjs";
import { zonedWallClock } from "./entry-shapes.mjs";

/**
 * Whether the week had the record when it was submitted. Of a request that the twin did not take itself only the second of its last change is
 * known, so a record that a call made in that second counts as a later one.
 */
const holds = (request, { id }, journal = []) => submissions.get(request)?.ids.has(id) ??
    !journal.some((change) => change.id === id && change.kind === "created" && change.at >= Date.parse(request.status?.updatedAt));

/** The approval request of a record in a report, or a reason. `held` is TIMESHEET for a time entry and EXPENSE for an expense. */
export function approvalOf(record, at, { state, journal }, held) {
    const request = approvalRequest(record.userId, at, state, held), approved = request?.status?.state === "APPROVED", inside = request && holds(request, record, journal);
    const unrecorded = (reason) => refused((held === "EXPENSE" ? "Expense " : "Entry ") + record.id + " " + reason, "seed.approvals");
    if ((record.approved || record.approvalRequestId || !["UNSUBMITTED", null, undefined].includes(record.approvalStatus)) && !approved) {
        return unrecorded("says that it is in an approval. A report needs the approval request of that week in seed.approvals.");
    }
    if (held === "EXPENSE" && submissions.get(request)?.timeOnly) {
        return unrecorded("belongs to a week whose request was resubmitted for its time alone. No recorded report shows an expense after that.");
    }
    // A record made after the submission is one without a request, also after a rejection and after a withdrawn approval (live-approval-details.json
    // row 44, live-approval-columns.json row 54). Whether an approval takes it in cannot be measured: an approved request stays for good.
    if (approved && !inside) return unrecorded("was made after the submission of a week that is approved now. No recorded report shows such a record.");
    return { request: inside ? request : undefined, approved };
}

/** Whether the approvalState of a report counts a record. A submitted, a withdrawn and a rejected one are UNAPPROVED. */
export const inApprovalState = (approvalState, { approved }) => ["APPROVED", "UNAPPROVED"].includes(approvalState) ? approved === (approvalState === "APPROVED") : true;

const dates = { "DD/MM/YYYY": ([year, month, day]) => [day, month, year].join("/"), "MM/DD/YYYY": ([year, month, day]) => [month, day, year].join("/") };
const times = { HOUR24: (time) => time, HOUR12: (time) => String(Number(time.slice(0, 2)) % 12 || 12).padStart(2, "0") + time.slice(2) + (time < "12" ? " AM" : " PM") };
export const recordedFormats = { dateFormat: Object.keys(dates), timeFormat: Object.keys(times) };

/**
 * Writes an instant as a report does, in the time zone and the formats of the request (live-approval-columns.json rows 9 to 51), or gives a
 * reason. Without a format in the request every recorded caller had DD/MM/YYYY and HOUR24 in his own settings.
 */
function writer({ timeZone, body, settings }) {
    const other = [["dateFormat", "DD/MM/YYYY"], ["timeFormat", "HOUR24"]].find(([key, usual]) => body[key] == null && (settings[key] ?? usual) !== usual);
    if (other) return refused("The dates of an approval are recorded for a caller with " + other.join(" ") + ", or for a request that names the format.", "seed.users");
    return (at) => {
        const [day, time] = zonedWallClock(at, timeZone).split("T");
        return { date: dates[body.dateFormat ?? "DD/MM/YYYY"](day.split("-")), time: times[body.timeFormat ?? "HOUR24"](time) };
    };
}

const decisions = ["APPROVED", "REJECTED"], states = ["PENDING", "WITHDRAWN_SUBMISSION", ...decisions];

/**
 * The approval columns of a report row, or a reason. A time entry gives the date and the time as text, and an expense gives instants, except
 * for the date of the decision. `report` has the time zone and the body of the request, and the settings of the caller.
 */
export function approvalColumns({ request }, report, held) {
    const expense = held === "EXPENSE", none = { approvalRequestId: null, approvalStatus: "UNAPPROVED", currentApprovalLevel: null, approvalDate: null, approvalTime: null };
    if (!request) return { ...none, ...(expense && { approved_by: "" }) };
    const { state, updatedAt, updatedByUserName, currentApprovalLevel = 1 } = request.status, unrecorded = (reason) => refused("Approval request " + request.id + " " + reason, "seed.approvals");
    if (!states.includes(state)) return unrecorded("is " + state + ". No recorded report shows a record that was in the week before the approval was withdrawn.");
    if (currentApprovalLevel !== 1) return unrecorded("is at approval level " + currentApprovalLevel + ". Recorded reports show level 1.");
    const open = { ...none, currentApprovalLevel, approved_by: "", approvalSubmissionDate: null, approvalSubmissionTime: null };
    if (state === "WITHDRAWN_SUBMISSION") return open;
    const decided = decisions.includes(state), submitted = submissions.get(request)?.at ?? updatedAt;
    if (!instant(updatedAt) || (decided && typeof updatedByUserName !== "string")) return unrecorded("needs status.updatedAt and status.updatedByUserName for a report.");
    const write = decided || !expense ? writer(report) : undefined;
    if (typeof write === "string") return write;
    const [submission, decision] = [submitted, updatedAt].map((at) => expense ? { date: at, time: at } : write(at));
    return { ...open, approvalSubmissionDate: submission.date, approvalSubmissionTime: submission.time, ...(decided && {
        approvalStatus: state, approvalRequestId: state === "APPROVED" ? request.id : null, approvalDate: write(updatedAt).date, approvalTime: decision.time,
        // The expense report names who approved, and not who rejected.
        approved_by: expense && state === "REJECTED" ? "" : updatedByUserName, ...(expense && { approvalFormatted: true }) }) };
}
