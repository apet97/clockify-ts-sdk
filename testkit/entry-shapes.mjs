import { stamp } from "./emulator-values.mjs";

/**
 * Whether two JSON values have the same keys and values. The function of node:util with this name also compares prototypes. In a VM context (Jest,
 * and Vitest with --pool=vmThreads) structuredClone makes its copies with the prototypes of the outer context, so there no copy equals its original.
 */
export function isDeepStrictEqual(left, right) {
    if (Object.is(left, right)) return true;
    if (left === null || right === null || typeof left !== "object" || typeof right !== "object" || Array.isArray(left) !== Array.isArray(right)) return false;
    const keys = Object.keys(left);
    return keys.length === Object.keys(right).length && keys.every(key => Object.hasOwn(right, key) && isDeepStrictEqual(left[key], right[key]));
}

export function assertNever(value) {
    throw new TypeError("Unexpected variant: " + String(value));
}

/**
 * An active membership without a rate of its own, as a member read one in the workspace's list
 * (reads-role-member-nulls.json, nulls.getWorkspaceInfo).
 */
export function activeMembership(targetId, userId, membershipType) {
    return { userId, hourlyRate: null, costRate: null, targetId, membershipType, membershipStatus: "ACTIVE" };
}

const newColors = ["#039BE5", "#E91E63", "#009688", "#FF5722", "#8D6E63", "#5C6BC0", "#AB47BC", "#1976D2", "#689F38"];

/** One of the colors for an ID, always the same one. */
export const pickColor = (id, colors) => colors[[...String(id)].reduce((sum, letter) => (sum * 31 + letter.charCodeAt(0)) >>> 0, 0) % colors.length];

/** The color of a project. Clockify gave each of 101 projects that were recorded without a color one of these nine, by no rule that shows. */
export const projectColor = ({ id, color }) => color ?? pickColor(id, newColors);

/** The settings of a person who changed none of them (live-roles.json, row 1), with the time zone of the workspace. */
export const personSettings = timeZone => ({
    weekStart: "MONDAY", timeZone, timeFormat: "HOUR24", dateFormat: "DD/MM/YYYY", sendNewsletter: false, weeklyUpdates: false,
    longRunning: false, scheduledReports: false, approval: false, pto: false, alerts: false, reminders: false, timeTrackingManual: false,
    summaryReportSettings: { group: "Project", subgroup: "Time Entry" }, isCompactViewOn: false, dashboardSelection: "ME",
    dashboardViewType: "PROJECT", dashboardPinToTop: false, projectListCollapse: 50, collapseAllProjectLists: false,
    groupSimilarEntriesDisabled: false, myStartOfDay: "09:00", projectPickerTaskFilter: false, lang: "EN", multiFactorEnabled: false,
    theme: "DEFAULT", scheduling: false, onboarding: false, invoiceReminders: false, showOnlyWorkingDays: false,
});

export function isoDuration(startIso, endIso) {
    const seconds = Math.max(0, Math.floor((Date.parse(endIso) - Date.parse(startIso)) / 1000));
    return formatDuration(seconds);
}

export function formatDuration(seconds) {
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = seconds % 60;
    return "PT" + (h ? h + "H" : "") + (m ? m + "M" : "") + (s || (!h && !m) ? s + "S" : "");
}

/** Wall-clock text of an instant in a time zone, without an offset, as timeInterval.zonedStart carries it. */
export function zonedWallClock(instant, timeZone) {
    const at = Date.parse(instant);
    if (!Number.isFinite(at)) return null;
    const format = new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit",
        day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
    const part = Object.fromEntries(format.formatToParts(new Date(at)).map(({ type, value }) => [type, value]));
    return part.year + "-" + part.month + "-" + part.day + "T" + part.hour + ":" + part.minute + ":" + part.second;
}

/** An interval as Clockify's database holds it: the zone, its offsets in seconds and the local times. An open end has neither. */
export function zonedInterval(start, end, timeZone) {
    const [from, to] = [start, end].map(time => {
        const local = time ? zonedWallClock(time, timeZone) : null;
        return { local, offset: local && Date.parse(local + "Z") / 1000 - Math.floor(Date.parse(time) / 1000) };
    });
    return { timeZone, offsetStart: from.offset, offsetEnd: to.offset, zonedStart: from.local, zonedEnd: to.local };
}

/**
 * A time entry as Clockify replies with it (developer workspace, 2026-12-19): the approval fields,
 * null until the entry is submitted, and zonedStart/zonedEnd beside a known timeZone. State keeps neither.
 * Every recorded reply also carries projectId, taskId, type and customFieldValues, so a seed that leaves
 * them out reads back with Clockify's empty values (null, "REGULAR", []).
 */
export function entryReply(row) {
    if (!row) return row;
    // The mark of an invoiced entry shows in the reports only (live-invoiced.json rows 30 to 38).
    const { invoiced: _, ...entry } = row, interval = row.timeInterval;
    const zone = interval?.timeZone;
    // The local times show parts of a second without their last zeros: .75 for .750Z (live-time-forms.json row 34).
    const local = time => zonedWallClock(time, zone)?.concat(/\.\d*[1-9]/.exec(time)?.[0] ?? "") ?? null;
    const zoned = zone && interval.zonedStart === undefined ? { ...interval,
        zonedStart: local(interval.start),
        zonedEnd: interval.end ? local(interval.end) : null } : interval;
    return { projectId: null, taskId: null, type: "REGULAR", kioskId: null, customFieldValues: [], ...entry,
        ...(interval && { timeInterval: zoned }), approvalStatus: row.approvalStatus ?? null,
        detailedApprovalStatus: row.detailedApprovalStatus ?? null, currentApprovalLevel: row.currentApprovalLevel ?? null };
}

export function projectDuration(projectId, entries, taskId) {
    const completed = entries.filter((r) => r.projectId === projectId && r.timeInterval?.end &&
        (taskId === undefined || taskId === r.taskId));
    const elapsed = completed.reduce((total, row) => total +
        Date.parse(row.timeInterval.end) - Date.parse(row.timeInterval.start), 0);
    return Number.isFinite(elapsed) && elapsed >= 0 ? formatDuration(Math.floor(elapsed / 1000)) : undefined;
}

export function fieldInstant(value) {
    return typeof value === "string" && /(?:Z|[+-]\d\d:\d\d)$/.test(value) && Number.isFinite(Date.parse(value));
}

/**
 * UTC strings which survive a round trip unchanged. Date.parse alone
 * accepts dates such as February 30 and clock values such as 24:00.
 */
export function utcInstant(value) {
    return fieldInstant(value) && value.endsWith("Z") && value.replace(".000Z", "Z") === stamp(value);
}

const entryForm = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(\.\d{3}|\.\d{9})?(Z|[+-]\d\d:\d\d)$/;
/**
 * A time that a request gives an entry, as Clockify stores it: in UTC, and with its parts of a second only where `parts` says so. Undefined for a form that
 * no recording sends. It was sent with Z and with an offset, and with no, three and nine digits after the second (live-time-forms.json rows 12 to 52,
 * live-more-time-forms.json rows 12 to 74).
 */
export function entryTime(value, parts = false) {
    const [, second, fraction = "", zone] = (typeof value === "string" && entryForm.exec(value)) || [];
    return second && utcInstant(second + "Z") && fieldInstant(value) ? stamp(second + (parts ? fraction : "") + zone) : undefined;
}

/** Whether a time names a part of a second. `.000` names none. */
export const hasPart = time => /\.\d*[1-9]/.test(time);

/** Entry starts and completed replacements were recorded in whole UTC seconds. */
export function entrySecond(value) {
    return utcInstant(value) && Date.parse(value) % 1000 === 0;
}

/**
 * Only fixtures of the measured shape are accepted. This is not a general
 * validator for all values Clockify might accept on these routes.
 */
export function fixtureFieldValue(field, value) {
    switch (field.type) {
        case "TXT": return typeof value === "string" && Boolean(value.trim());
        case "NUMBER": return Number.isFinite(value);
        case "LINK": return typeof value === "string" && URL.canParse(value) && new URL(value).protocol === "https:";
        case "DROPDOWN_SINGLE": return typeof value === "string" && value === field.allowedValues?.[0];
        case "DROPDOWN_MULTIPLE": return Array.isArray(value) && isDeepStrictEqual(value, field.allowedValues);
        case "CHECKBOX": return typeof value === "boolean";
        default: return false;
    }
}
