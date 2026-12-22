// The days off in an attendance report: approved time off and holidays. Measured in four recordings of spec/evidence/recordings/: live-attendance-days.json
// (rows 14 to 33), live-attendance-more.json (rows 14 to 58), live-automatic-days.json (rows 13 to 57) and live-rare-days.json (rows 10 to 20). A case
// outside these rows gets a reason.
import { datesBetween, holidaysOf } from "./emulator-holidays.mjs";
import { otherDays } from "./emulator-member-profiles.mjs";
import { localDate, localTime } from "./emulator-report-entries.mjs";
import { daysOff as calendar } from "./emulator-timeoff.mjs";
import { find, refused, text } from "./emulator-values.mjs";

const unrecorded = (what, where = "seed.timeOffRequests") => refused("No recording shows the attendance of " + what + ".", where);
const clock = (time) => Date.parse("1970-01-01T" + time.slice(11) + "Z") / 1000;

/**
 * The days of an approved request as { date, share, seconds }, the part of the working time and the seconds that are off, or a reason. A request in days
 * stands on the dates of its person, whoever asks. Hours off stand on the day that their start has in the time zone of the person who asks:
 * 2018-10-09T22:00Z is 10 October for the owner in Belgrade and 9 October for the admin in UTC, whatever time zone the report has
 * (live-attendance-more.json rows 19 to 35). Hours over several days take the same hours from each working day (live-automatic-days.json rows 36 and 56).
 */
function absence({ id, policyId, timeUnit, timeOffPeriod: { period, halfDay } = {} }, user, asker, ctx) {
    const { state } = ctx, zone = user.settings?.timeZone ?? "UTC", start = Date.parse(period?.start), end = Date.parse(period?.end);
    if (!Number.isFinite(start) || !Number.isFinite(end)) return refused("Time-off request " + id + " needs timeOffPeriod.period with a start and an end.", "seed.timeOffRequests");
    const [first, last] = [start, end].map((time) => localTime(time, zone)), covers = first.endsWith("T00:00:00") && last.endsWith("T23:59:59");
    const { dates, worked } = calendar(first.slice(0, 10), last.slice(0, 10), user, state);
    if ((timeUnit ?? find(state.policies, policyId)?.timeUnit ?? (covers ? "DAYS" : "HOURS")) === "DAYS") {
        if (!covers) return refused("Time-off request " + id + " is in days, so it runs from 00:00:00 to 23:59:59 in the time zone of its person.", "seed.timeOffRequests");
        return dates.map((date) => ({ date, share: halfDay ? 0.5 : 1, seconds: 0 }));
    }
    const seconds = clock(last) - clock(first), other = otherDays(user.id, ctx);
    if (other) return unrecorded("hours off of a person who works on other days than Monday to Friday", other);
    if (seconds <= 0 || !worked.length) return unrecorded("hours off over midnight, or on a day without work");
    return worked.map((date) => ({ date: localDate(start + Date.parse(date) - Date.parse(dates[0]), asker), share: 0, seconds }));
}

/**
 * What a person has off on each of the dates: a map from the date to the share of the working time and the seconds, or a reason. `asker` is the time zone
 * of the person who asks. The time off of a day adds up, also over the working time and beside a whole day off. A holiday inside a request counts once
 * (live-attendance-more.json row 54), and so do two holidays on one day.
 */
export function daysOff(user, dates, asker, ctx) {
    const { state } = ctx, [first, last] = [dates[0], dates.at(-1)], free = new Set(), parts = new Map();
    for (const holiday of holidaysOf(user.id, state)) {
        const { startDate, endDate } = holiday.datePeriod ?? {};
        if (!text(startDate) || !text(endDate)) return refused("Holiday " + holiday.id + " needs a datePeriod with a startDate and an endDate.", "seed.holidays");
        for (const period of datesBetween(first, last, holiday)) {
            if (period.startDate < startDate) return unrecorded("a yearly holiday before its first year", "seed.holidays");
            if (period.startDate.slice(4) !== startDate.slice(4) || period.endDate.slice(4) !== endDate.slice(4)) {
                return unrecorded("a holiday of 29 February in a year without it", "seed.holidays");
            }
            for (const date of dates) if (period.startDate <= date && date <= period.endDate) free.add(date);
        }
    }
    for (const request of state.timeOffRequests.filter((row) => row.userId === user.id && row.status?.statusType === "APPROVED")) {
        const days = absence(request, user, asker, ctx);
        if (typeof days === "string") return days;
        for (const { date, share, seconds } of days.filter((item) => item.date >= first && item.date <= last)) {
            if (free.has(date) && share === 1) continue;
            if (free.has(date)) return unrecorded("a holiday with half a day or hours off");
            const before = parts.get(date) ?? { share: 0, seconds: 0 };
            if (before.share + share > 1) return unrecorded("more than one whole day off on a day");
            parts.set(date, { share: before.share + share, seconds: before.seconds + seconds });
        }
    }
    for (const date of free) parts.set(date, { share: 1, seconds: 0 });
    return parts;
}
