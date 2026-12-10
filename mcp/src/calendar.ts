import type { WorkspaceAccess } from "./role-access.js";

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

/** The session's calendar, read once from the current user and the workspace settings; a failed read is read again. */
export function createCalendarMemo(
    readUser: () => Promise<unknown>,
    readAccess: (() => Promise<Pick<WorkspaceAccess, "weekStart"> | undefined>) | undefined,
): () => Promise<CalendarContext> {
    let cached: Promise<CalendarContext> | undefined;
    return () => {
        cached ??= (async () => {
            const [user, access] = await Promise.all([
                readUser().then((value) => ({ ok: true as const, value }), () => ({ ok: false as const })),
                readAccess?.().catch(() => undefined),
            ]);
            const settings = user.ok ? (user.value as { settings?: { timeZone?: unknown; weekStart?: unknown } } | null)?.settings : undefined;
            const calendar = {
                timeZone: knownZone(settings?.timeZone) ?? DEFAULT_CALENDAR.timeZone,
                weekStart: weekDay(access?.weekStart) ?? weekDay(settings?.weekStart) ?? DEFAULT_CALENDAR.weekStart,
            };
            if (!user.ok) cached = undefined;
            return calendar;
        })();
        return cached;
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
