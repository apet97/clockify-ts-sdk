import type { WorkspaceAccess } from "./workspace-diagnostics.js";

/** The time zone and the first day of the week that the account's days and weeks are counted in. */
export interface CalendarContext {
    /** The account's time zone (user settings), or UTC when it is not known. */
    timeZone: string;
    /** The workspace's week start, else the account's, else MONDAY. */
    weekStart: string;
}

export const DEFAULT_CALENDAR: CalendarContext = { timeZone: "UTC", weekStart: "MONDAY" };

const WEEK_DAYS = ["SUNDAY", "MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY", "SATURDAY"];

function knownZone(value: unknown): string | undefined {
    if (typeof value !== "string" || value === "") return undefined;
    try {
        new Intl.DateTimeFormat("en-US", { timeZone: value });
        return value;
    } catch {
        return undefined;
    }
}

const weekDay = (value: unknown): string | undefined => (typeof value === "string" && WEEK_DAYS.includes(value) ? value : undefined);

/**
 * The session's calendar. The user's settings are read once (again after a failure); the workspace's week start comes
 * from the workspace settings memo on every call, so it follows the memo's refreshes and recovers from a failed read.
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
        return {
            timeZone: knownZone(settings?.timeZone) ?? DEFAULT_CALENDAR.timeZone,
            weekStart: weekDay(access?.weekStart) ?? weekDay(settings?.weekStart) ?? DEFAULT_CALENDAR.weekStart,
        };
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

/** How many days after the week's first day a weekday (0 = Sunday) falls. */
export function daysIntoWeek(utcDay: number, weekStart: string): number {
    return (utcDay - Math.max(WEEK_DAYS.indexOf(weekStart), 0) + 7) % 7;
}
