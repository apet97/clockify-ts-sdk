// The operations on time off, holidays, approval requests and member profiles that Clockify's recordings decide in full: the refusal
// of each check, in the order of the checks, and the success with its state change.
import { approvals } from "./emulator-approvals.mjs";
import { fieldValueAnswer, profileAnswer } from "./emulator-member-profiles.mjs";
import { holidays } from "./emulator-holidays.mjs";
import { timeOff } from "./emulator-timeoff.mjs";
import { emulatorRoles } from "./emulator-controls.mjs";
import { denied } from "./emulator-people-rules.mjs";
import { outside, plain } from "./emulator-values.mjs";

const families = { approvals, holidays, timeOff, timeOffPolicies: timeOff, balances: timeOff, balanceAssignment: timeOff, memberProfiles: profileAnswer };
const familyOf = action => action === "users.updateUserCustomFieldValue" ? fieldValueAnswer : families[action.split(".")[0]];
const offReads = new Set(["timeOff.list", "timeOffPolicies.list", "timeOffPolicies.get", "balances.getForUser", "balances.listForPolicy",
    "balanceAssignment.getBalanceAssignmentsForUserAndPolicy"]);
const emptyCreates = new Set(["timeOffPolicies.create", "timeOff.submit", "balanceAssignment.createBalanceAssignment", "holidays.create"]);
/**
 * With the time-off module off, Clockify refuses every role, also the owner, and also for an unknown record. Only what it checks before the role
 * comes first (live-settings-time-off.json rows 27 to 133). So each write gets the answer of a person who may do nothing.
 */
const moduleOff = (action, request, ctx) => {
    if (offReads.has(action)) return denied;
    const answer = familyOf(action)(action, request, { ...ctx, role: "member", userId: "" });
    if (answer === undefined || answer === denied || (emptyCreates.has(action) && !Object.keys(request.body).length)) return answer;
    return outside("With the time-off module switched off, a write is recorded only with a complete body, and a create also with an empty one.", "body");
};

/** Whether the time-off module of the operation is switched off. The lists of holidays stay open (rows 44, 45, 66, 67, 88, 89, 110 and 111 of that file). */
export const timeOffIsOff = (action, settings) => settings?.timeOff?.active === false && answersPeople(action) &&
    !/^(?:approvals|memberProfiles|users)\.|^holidays\.list/.test(action);

/** Whether this module answers the operation. */
export const answersPeople = action => familyOf(action) !== undefined;

/**
 * Clockify's answer: `{ status, body }` for a refusal, `{ status, source, body }` for a success, where `body` is the reply or the state
 * change that returns it, or undefined when emulator-records.mjs builds the list. Undefined when no recording decides the request; the
 * reason is given through `outside`.
 */
export function peopleAnswer(action, { params, query, body }, ctx) {
    // A caller with two roles is recorded only in reads, and answered there as a team manager.
    const role = ctx.role === "team_manager+project_manager" && ctx.shown === 200 ? "team_manager" : ctx.role;
    if (!emulatorRoles.includes(role) || role.includes("+")) {
        return outside("No recording of this operation has a caller with two roles.", "role");
    }
    if (body !== undefined && !plain(body)) return outside("This request is recorded only with an object as its body.", "body");
    const request = { params, query, body: body ?? {} }, context = { ...ctx, role, bodiless: body === undefined };
    if (timeOffIsOff(action, ctx.workspace.workspaceSettings)) return moduleOff(action, request, context);
    return familyOf(action)(action, request, context);
}
