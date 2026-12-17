import { isDeepStrictEqual } from "node:util";

export function assertNever(value) {
    throw new TypeError("Unexpected variant: " + String(value));
}

export function isoDuration(startIso, endIso) {
    const seconds = Math.max(0, Math.round((Date.parse(endIso) - Date.parse(startIso)) / 1000));
    return formatDuration(seconds);
}

export function formatDuration(seconds) {
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = seconds % 60;
    return "PT" + (h ? h + "H" : "") + (m ? m + "M" : "") + (s || (!h && !m) ? s + "S" : "");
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
    if (!fieldInstant(value) || !value.endsWith("Z")) return false;
    const stamp = new Date(value).toISOString();
    return value === stamp || value === stamp.replace(".000Z", "Z");
}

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
