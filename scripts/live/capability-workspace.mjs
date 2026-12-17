const switches = [
    "activeBillableHours", "canManagerLaunchKiosk", "canSeeTimeSheet", "canSeeTracker",
    "decimalFormat", "defaultBillableProjects", "favoriteEntriesEnabled", "highResolutionScreenshots",
    "kioskAutologinEnabled", "kioskEnabled", "kioskPhotoCaptureEnabled", "kioskProjectsAndTasksEnabled",
    "locationsEnabled", "multiFactorEnabled", "onlyAdminsSeeDashboard", "projectFavorites",
    "projectPickerSpecialFilter", "screenshotsEnabled", "trackTimeDownToSecond", "whitelistedForAggregateView",
];
const groups = {
    auditLogSettings: ["auditEnabled", "timeEntryAuditing", "projectAuditing", "clientAuditing", "tagAuditing", "expensesAuditing"],
    breakSettings: ["breaksEnabled"],
    schedulingSettings: ["enabled", "everyoneCanSeeAllAssignments", "canSeeBillableAndCostAmount"],
    timeOff: ["active", "regularUserCanSeeOtherUsersTimeOff"],
    expenseApprovalSettings: ["approvalEnabled"],
    round: [],
};
const enums = {
    currencyFormat: ["CURRENCY_SPACE_VALUE", "VALUE_SPACE_CURRENCY", "CURRENCY_VALUE", "VALUE_CURRENCY"],
    durationFormat: ["FULL", "COMPACT", "DECIMAL"],
    numberFormat: ["COMMA_PERIOD", "PERIOD_COMMA", "QUOTATION_MARK_PERIOD", "SPACE_COMMA"],
    overtimeCalculationPeriod: ["DAILY", "WEEKLY", "MONTHLY"],
    timeViewMode: ["TIME_SENSITIVE_VIEW", "TIME_SENSITIVE", "TIME_AGNOSTIC_VIEW", "DURATION_ONLY"],
    kioskAuthType: ["PIN", "QR_CODE", "PIN_OR_QR_CODE"],
    "schedulingSettings.whoCanCreateAssignments": ["ADMINS", "ADMINS_AND_PROJECT_MANAGERS", "EVERYONE"],
    "expenseApprovalSettings.approvalPeriod": ["WEEKLY", "MONTHLY", "DAILY"],
    "expenseApprovalSettings.approvalRoles": ["ADMIN", "TEAM_MANAGER", "PROJECT_MANAGER"],
    "round.round": ["Round to nearest", "Round up to", "Round down to"],
    workingDays: ["MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY", "SATURDAY", "SUNDAY"],
};
const invalid = "redacted";
function addSwitches(result, raw, fields) {
    for (const field of fields) {
        if (Object.hasOwn(raw, field)) result[field] = typeof raw[field] === "boolean" ? raw[field] : invalid;
    }
}

/**
 * Extends only the settings snapshot of a capability experiment, never the cassette projector for general request or
 * response bodies. It omits the address, custom labels, user lists, target IDs and audit timestamps.
 */
export function workspaceProjection(raw, clean) {
    const result = clean(raw);
    addSwitches(result, raw, switches);
    for (const [key, fields] of Object.entries(groups)) {
        if (!Object.hasOwn(raw, key)) continue;
        if (!raw[key] || typeof raw[key] !== "object" || Array.isArray(raw[key])) {
            result[key] = raw[key] === null ? null : invalid;
            continue;
        }
        result[key] = {};
        addSwitches(result[key], raw[key], fields);
    }
    for (const [path, allowed] of Object.entries(enums)) {
        const [name, field] = path.split(".");
        const source = field ? raw[name] : raw;
        const target = field ? result[name] : result;
        const key = field ?? name;
        if (!source || typeof target !== "object" || !Object.hasOwn(source, key)) continue;
        const value = source[key];
        if (key === "workingDays" || key === "approvalRoles") {
            target[key] = Array.isArray(value) && value.every((x) => allowed.includes(x)) ? [...value].sort() : invalid;
        } else target[key] = value === null || allowed.includes(value) ? value : invalid;
    }
    if (raw.round && typeof result.round === "object" && Object.hasOwn(raw.round, "minutes")) {
        const value = raw.round.minutes;
        result.round.minutes = typeof value === "string" && /^\d{1,2}$/.test(value) ? value : invalid;
    }
    if (Object.hasOwn(raw, "workCapacity")) {
        const value = raw.workCapacity;
        result.workCapacity = typeof value === "string" && /^PT(?:\d{1,2}H)?(?:\d{1,2}M)?(?:\d{1,2}S)?$/.test(value) ? value : invalid;
    }
    return result;
}
