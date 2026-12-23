import { DAYS_OF_WEEK, type ClockifyApi } from "@apet97/clockify115-sdk/requests";

import type { WorkspaceAccess } from "./workspace-diagnostics.js";

/** The time zone and the first day of the week that the account's days and weeks are counted in. */
export interface CalendarContext {
    /** The account's time zone (user settings), or UTC when it is not known. */
    timeZone: string;
    /** The account's own week start, from which Clockify counts its approval weeks. Else the workspace's, else MONDAY. */
    weekStart: ClockifyApi.DayOfWeek;
    /** Set when the account's own time zone or week start is not known. A review may use the fallback, a write must not. */
    fallback?: true;
    /** Set when the account's time zone is not known, so that `timeZone` is UTC only by default. */
    unknownZone?: true;
}

const DEFAULT_CALENDAR: CalendarContext = { timeZone: "UTC", weekStart: "MONDAY" };

function knownZone(value: unknown): string | undefined {
    if (typeof value !== "string" || value === "") return undefined;
    try {
        new Intl.DateTimeFormat("en-US", { timeZone: value });
        return value;
    } catch {
        return undefined;
    }
}

const weekDay = (value: unknown): ClockifyApi.DayOfWeek | undefined => DAYS_OF_WEEK.find((day) => day === value);

/** The calendar of a server that cannot read the account's settings: UTC and the workspace's week start. */
export const workspaceCalendar = (access?: Pick<WorkspaceAccess, "weekStart">): CalendarContext =>
    ({ ...DEFAULT_CALENDAR, weekStart: weekDay(access?.weekStart) ?? DEFAULT_CALENDAR.weekStart, fallback: true, unknownZone: true });

/** Says which days a call took because it does not know the account's time zone. */
export const unknownZoneWarning = (taken: string) => ({
    code: "time_zone_unknown",
    message: `The account's time zone could not be read. ${taken}`,
});

/**
 * The session's calendar. The user's settings are read once (again after a failure). For an account without a week
 * start, the workspace's comes from the workspace settings memo on every call, so it follows the memo's refreshes.
 */
export function createCalendarMemo(
    readUser: () => Promise<unknown>,
    readAccess: (() => Promise<Pick<WorkspaceAccess, "weekStart"> | undefined>) | undefined,
): () => Promise<CalendarContext> {
    let userRead: Promise<{ ok: true; value: unknown } | { ok: false }> | undefined;
    return async () => {
        const pending = (userRead ??= readUser().then((value) => ({ ok: true as const, value }), () => ({ ok: false as const })));
        const [user, access] = await Promise.all([pending, readAccess?.().catch(() => undefined)]);
        if (!user.ok && userRead === pending) userRead = undefined;
        const settings = user.ok ? (user.value as { settings?: { timeZone?: unknown; weekStart?: unknown } } | null)?.settings : undefined;
        const timeZone = knownZone(settings?.timeZone), weekStart = weekDay(settings?.weekStart);
        if (timeZone && weekStart) return { timeZone, weekStart };
        const byDefault = workspaceCalendar(access);
        if (!timeZone) return { ...byDefault, ...(weekStart && { weekStart }) };
        return { timeZone, weekStart: byDefault.weekStart, fallback: true };
    };
}

/** The calendar day (YYYY-MM-DD) of an instant in a time zone. */
export function dayIn(instant: string | Date, timeZone: string): string {
    const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(instant));
    const part = (type: string) => parts.find((item) => item.type === type)?.value ?? "";
    return `${part("year")}-${part("month")}-${part("day")}`;
}

/** Noon UTC of today in the time zone: a clock that the UTC-based relative-day rules read as the account's today. */
export function accountNow(calendar: CalendarContext, now = new Date()): Date {
    return new Date(`${dayIn(now, calendar.timeZone)}T12:00:00.000Z`);
}
