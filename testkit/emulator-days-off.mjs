// The days off in an attendance report: approved time off and holidays. Measured in spec/evidence/recordings/live-attendance-days.json:
// rows 14 to 24 write one day off of each kind, rows 25 to 33 report them. A case outside these rows gets a reason instead of an answer.
import { localDate, localTime } from "./emulator-report-entries.mjs";
import { find, refused } from "./emulator-values.mjs";
import { wallClockInstant } from "./report-rows.mjs";

const unrecorded = (what, where = "seed.timeOffRequests") => refused("No recording shows the attendance of " + what + ".", where);

/** How many seconds of a working day are off. A day without work, such as a Saturday inside a longer absence, has nothing to take. */
const whole = (capacity) => capacity, half = (capacity) => capacity / 2;
const hours = (seconds) => (capacity) => seconds <= capacity ? seconds : unrecorded("a day with more hours off than working time");

/** An approved request as { start, end, part }, or a reason. A request in days covers whole days in the time zone of its person. */
function absence({ id, policyId, timeUnit, timeOffPeriod: { period, halfDay } = {} }, own, state) {
    const [start, end] = [period?.start, period?.end].map((time) => Date.parse(time));
    if (!Number.isFinite(start) || !Number.isFinite(end)) return refused("Time-off request " + id + " needs timeOffPeriod.period with a start and an end.", "seed.timeOffRequests");
    const covers = localTime(start, own).endsWith("T00:00:00") && localTime(end, own).endsWith("T23:59:59");
    const unit = timeUnit ?? find(state.policies, policyId)?.timeUnit ?? (covers ? "DAYS" : "HOURS");
    if (unit === "HOURS") return { start, end, part: hours((end - start) / 1000) };
    return covers ? { start, end, part: halfDay ? half : whole } :
        refused("Time-off request " + id + " is in days, so it runs from 00:00:00 to 23:59:59 in the time zone of its person.", "seed.timeOffRequests");
}

/** A holiday belongs to everyone, to the people that it names and to their groups. */
const hasHoliday = (row, userId, groups) => row.everyoneIncludingNew || row.userIds?.includes(userId) ||
    row.userGroupIds?.some((id) => groups.some((group) => group.id === id && group.userIds?.includes(userId)));

/**
 * What a person has off on each of the dates: a map from the date to the function that takes it from the capacity of the day, or a reason.
 * `zone` is the time zone in which the report counts its days.
 */
export function daysOff(user, dates, zone, { state }) {
    const own = user.settings?.timeZone ?? "UTC", [first, last] = [dates[0], dates.at(-1)], parts = new Map();
    const within = (from, to) => from <= last && to >= first;
    const requests = state.timeOffRequests.filter((row) => row.userId === user.id && row.status?.statusType === "APPROVED").map((row) => absence(row, own, state));
    const holidays = state.holidays.filter((row) => hasHoliday(row, user.id, state.groups)).map(({ occursAnnually, datePeriod: { startDate, endDate } }) =>
        occursAnnually && [first, last].some((date) => !startDate.startsWith(date.slice(0, 4))) ? unrecorded("a yearly holiday that began in another year", "seed.holidays") :
            { start: wallClockInstant(startDate + "T00:00:00", own), end: wallClockInstant(endDate + "T23:59:59", own), part: whole });
    for (const off of [...requests, ...holidays]) {
        if (typeof off === "string") return off;
        const [from, to] = [off.start, off.end].map((time) => localDate(time, own)), [seenFrom, seenTo] = [off.start, off.end].map((time) => localDate(time, zone));
        if (!within(from, to) && !within(seenFrom, seenTo)) continue;
        if (from !== seenFrom || to !== seenTo) return unrecorded("a person with a day off whose time zone has other days than the report", "body.timeZone");
        if (off.part !== whole && from !== to) return unrecorded("half a day or hours off over more than one day");
        for (const date of dates.filter((item) => from <= item && item <= to)) {
            if (parts.has(date)) return unrecorded("a day with two kinds of time off");
            parts.set(date, off.part);
        }
    }
    return parts;
}
