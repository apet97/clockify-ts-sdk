import { isDeepStrictEqual as equal } from "node:util";
import { require as load } from "tsx/cjs/api";

export const { isLockCutoff, invalidSettings, mirroredSettings } = load("../../wrapper/internal/capability-settings.ts", import.meta.url);

const restriction = Object.freeze([false, true]);
const grant = Object.freeze([true, false]);
const creators = Object.freeze(["EVERYONE", "ADMINS_AND_PROJECT_MANAGERS", "ADMINS"]);
// recordings/live-settings-everyone-plans.json rows 25 and 103: everybody is ANYONE here.
const planners = Object.freeze(["ANYONE", "ADMINS_AND_PROJECT_MANAGERS", "ADMINS"]);
const lock = Object.freeze({ kind: "nullable-present" });

/** Values run from the most permissive to the strictest. */
export const SETTING_MONOTONICITY = Object.freeze({
    onlyAdminsCreateProject: restriction,
    onlyAdminsCreateTask: restriction,
    onlyAdminsCreateTag: restriction,
    onlyAdminsSeeAllTimeEntries: restriction,
    onlyAdminsSeePublicProjectsEntries: restriction,
    onlyAdminsSeeBillableRates: restriction,
    onlyAdminsSeeDashboard: restriction,
    onlyAdminsSeeProjectStatus: restriction,
    onlyAdminsCanChangeBillableStatus: restriction,
    "adminOnlyPages.PROJECT": restriction,
    "adminOnlyPages.REPORTS": restriction,
    "adminOnlyPages.TEAM": restriction,
    forceProjects: restriction,
    forceTasks: restriction,
    forceTags: restriction,
    forceDescription: restriction,

    expensesEnabled: grant,
    invoicingEnabled: grant,
    "timeOff.active": grant,
    "timeOff.regularUserCanSeeOtherUsersTimeOff": grant,
    schedulingEnabled: grant,
    "schedulingSettings.enabled": grant,
    "schedulingSettings.everyoneCanSeeAllAssignments": grant,
    "schedulingSettings.canSeeBillableAndCostAmount": grant,
    isCostRateActive: grant,
    taskRateEnabled: grant,
    canManagerEditUsersTime: grant,
    canSeeTimeSheet: grant,
    canSeeTracker: grant,
    "breakSettings.breaksEnabled": grant,
    timeApprovalEnabled: grant,
    "approvalSettings.approvalEnabled": grant,
    "expenseApprovalSettings.approvalEnabled": grant,

    "entityCreationPermissions.whoCanCreateProjectsAndClients": creators,
    "entityCreationPermissions.whoCanCreateTasks": creators,
    "entityCreationPermissions.whoCanCreateTags": creators,
    "schedulingSettings.whoCanCreateAssignments": planners,
    timeTrackingMode: Object.freeze(["DEFAULT", "STOPWATCH_ONLY"]),

    lockTimeEntries: lock,
    automaticLock: lock,
});

/** Unlisted settings, unlisted values and missing values are never comparable. */
export function isStricter(setting, candidateValue, anchorValue) {
    if (candidateValue === undefined || anchorValue === undefined ||
        !Object.hasOwn(SETTING_MONOTONICITY, setting)) return false;
    const order = SETTING_MONOTONICITY[setting];
    if (!Array.isArray(order)) return anchorValue === null && (setting === "lockTimeEntries" ? isLockCutoff(candidateValue) : candidateValue !== null);
    const anchor = order.indexOf(anchorValue);
    return anchor >= 0 && order.indexOf(candidateValue) > anchor;
}

/** A missing value is unknown, so it does not even equal another missing value. */
export function isEqualOrStricter(setting, candidateValue, anchorValue) {
    if (candidateValue === undefined || anchorValue === undefined) return false;
    if (setting === "lockTimeEntries" && candidateValue !== null && !isLockCutoff(candidateValue)) return false;
    return equal(candidateValue, anchorValue) || isStricter(setting, candidateValue, anchorValue);
}
