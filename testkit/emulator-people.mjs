// The operations on time off, holidays, approval requests and member profiles that Clockify's recordings decide in full: the refusal
// of each check, in the order of the checks, and the success with its state change.
import { approvals } from "./emulator-approvals.mjs";
import { profileAnswer } from "./emulator-member-profiles.mjs";
import { holidays } from "./emulator-holidays.mjs";
import { timeOff } from "./emulator-timeoff.mjs";
import { emulatorRoles } from "./emulator-controls.mjs";
import { denied } from "./emulator-people-rules.mjs";
import { outside, plain } from "./emulator-values.mjs";

const families = { approvals, holidays, timeOff, timeOffPolicies: timeOff, balances: timeOff, balanceAssignment: timeOff, memberProfiles: profileAnswer };
const lists = new Set(["holidays.list", "holidays.listInPeriod", "timeOff.list", "timeOffPolicies.list"]);

// With the time-off module off, Clockify refuses these for every role, also for the owner
// (spec/evidence/cassettes/elevation/capabilities-sweep-targets-time-off-20261214050522978.json, settings profile-dac6b47bb429).
const offReads = new Set(["timeOffPolicies.get", "balances.getForUser", "balances.listForPolicy", "balanceAssignment.getBalanceAssignmentsForUserAndPolicy"]);
const moduleOff = (action, request, ctx) => {
    if (action === "timeOff.list") return { ...denied, source: "spec/evidence/cassettes/elevation/capabilities-sweep-targets-time-off-20261214050522978.json#rows/1158" };
    if (offReads.has(action)) return denied;
    // The recorded writes are complete. Clockify answers the owner as it answers a member with the module on.
    const answer = action.startsWith("timeOffPolicies.") ? timeOff(action, request, { ...ctx, role: "member" }) :
        action === "holidays.create" ? holidays(action, request, { ...ctx, role: "member" }) : undefined;
    if (answer === denied) return denied;
    if (answer) return outside("With the time-off module switched off, this write is recorded only with a complete body.", "body");
    return outside("No recording of this operation has the time-off module switched off.", "settings.timeOff");
};

/** Whether the time-off module of the operation is switched off. */
export const timeOffIsOff = (action, settings) => settings?.timeOff?.active === false &&
    (action === "timeOff.list" || (answersPeople(action) && !/^(?:approvals|memberProfiles)\./.test(action)));

/** Whether this module answers the operation. */
export const answersPeople = action => Object.hasOwn(families, action.split(".")[0]) && !lists.has(action);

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
    return families[action.split(".")[0]](action, request, context);
}
