// The time entries that Clockify writes by itself for a day off, when the policy or the holiday asks for them (automaticTimeEntryCreation). Measured in
// three recordings of spec/evidence/recordings/: live-time-off-entries.json, live-automatic-days.json (rows 13 to 54) for each kind of request, and
// live-automatic-now.json (rows 12 to 22) for hours off of today.
import { isDeepStrictEqual } from "node:util";
import { fieldValues, inApprovedWeek } from "./emulator-approval-records.mjs";
import { datesBetween, holidaysOf } from "./emulator-holidays.mjs";
import { onWeekdays, workingTime } from "./emulator-member-profiles.mjs";
import { entryRates, membershipState } from "./emulator-people-rules.mjs";
import { localDate, localTime } from "./emulator-report-entries.mjs";
import { daysOff } from "./emulator-timeoff.mjs";
import { explained, find, outside, stamp } from "./emulator-values.mjs";
import { isoDuration } from "./entry-shapes.mjs";
import { wallClockInstant } from "./report-rows.mjs";

const minute = 60_000, hour = 60 * minute;
const next = (time, step) => Math.ceil(time / step) * step;
const zoneOf = user => user.settings?.timeZone ?? "UTC";

/**
 * The entry of one day, or undefined with the reason. It has the hours of `hours` on the clock of the person, or begins at 09:00 and is as long as the
 * person works on a day. Another entry at that time does not matter (live-automatic-days.json rows 25 to 28).
 */
function entryOf(type, description, date, user, { projectId, taskId }, hours, ctx) {
    const { state, workspace, workspaceId } = ctx, project = find(state.projects, projectId), works = workingTime(user.id, state, workspace.workspaceSettings), timeZone = zoneOf(user);
    if (!project) return outside("An automatic time entry is recorded only with a project, which the policy or the holiday names.", type === "HOLIDAY" ? "seed.holidays" : "seed.policies");
    if ((user.settings?.myStartOfDay ?? "09:00") !== "09:00") return outside("An automatic time entry is recorded only for a person whose day starts at 09:00.", "seed.users");
    if (typeof works === "string") return;
    const at = time => wallClockInstant(date + "T" + time, timeZone), [first, last] = hours ? [hours.start, hours.end].map(time => at(localTime(Date.parse(time), timeZone).slice(11))) : [at("09:00:00")];
    if (last <= first) return outside("An automatic time entry is recorded only for hours within one day of the person.", "seed.timeOffRequests");
    const [start, end] = [first, last ?? first + works.seconds * 1000].map(time => stamp(time));
    const entry = { userId: user.id, workspaceId, description, billable: project.billable === true, type, projectId, taskId: taskId ?? null, tagIds: null,
        timeInterval: { start, end, duration: isoDuration(start, end), timeZone }, isLocked: false };
    if (inApprovedWeek(entry, state)) return outside("No recording writes an automatic time entry into an approved week.", "seed.approvals");
    return { ...entry, ...entryRates(entry, ctx) };
}

/**
 * The entries of an approved request, or undefined with the reason: one for each working day, as long as its time off (live-automatic-days.json rows 13
 * to 51). A day gets its entry only when the time has come at which it starts (rows 39 to 42 and 52 to 54, live-time-off-entries.json rows 107 to 109).
 */
function entriesOf({ userId, timeUnit, timeOffPeriod }, policy, ctx) {
    const { enabled, defaultEntities } = policy?.automaticTimeEntryCreation ?? {}, user = find(ctx.state.users, userId);
    if (enabled !== true) return [];
    const { period, halfDay, halfDayHours } = timeOffPeriod ?? {};
    if (![period?.start, period?.end].every(time => Number.isFinite(Date.parse(time)))) return outside("The seeded request has no period with a start and an end, which Clockify always returns.", "seed.timeOffRequests");
    if (!user) return outside("The person of the request is not in the seed.", "seed.users");
    if (timeUnit === "HOURS" && Date.parse(period.start) % minute) return outside("An automatic time entry is recorded only for hours off that start at a whole minute.", "seed.timeOffRequests");
    if (!onWeekdays(userId, ctx, "The automatic time entry of a day off is")) return;
    if (halfDay && !halfDayHours) return outside("The seeded request for half a day has no halfDayHours, which Clockify always returns.", "seed.timeOffRequests");
    const [from, to] = [period.start, period.end].map(time => localDate(Date.parse(time), zoneOf(user)));
    const entries = daysOff(from, to, user, ctx.state).worked.map(date =>
        entryOf("TIME_OFF", policy.name, date, user, defaultEntities ?? {}, timeUnit === "HOURS" ? period : halfDayHours, ctx));
    return entries.every(Boolean) ? entries : undefined;
}

const startOf = ({ timeInterval }) => Date.parse(timeInterval.start);
/**
 * For a workspace, by the ID of the request or the holiday, the entries that were not due at the approval: `start`, `from` which time the twin does not
 * know whether Clockify has written the entry, and for hours off of the same day `due`, the time at which it has.
 */
const awaited = new WeakMap();

/** A function that writes the entries of the record with an ID, and keeps the later ones. The clock of the twin writes those that have a `due`. */
const writes = (entries, later, ctx) => recordId => {
    const { state, view, nextId, now, schedule } = ctx, write = entry => {
        const id = nextId();
        // Like any other entry it holds a value for each custom field (live-automatic-days.json row 53, foreignFields).
        view.write("entries", id, { id, ...entry, customFieldValues: fieldValues(id, entry.projectId, undefined, undefined, state) });
    };
    entries.forEach(write);
    if (!awaited.has(state)) awaited.set(state, new Map());
    awaited.get(state).set(recordId, later);
    for (const item of later.filter(({ due }) => due)) schedule(item.due - now, () => {
        const waiting = awaited.get(state).get(recordId), request = find(state.timeOffRequests, recordId);
        if (!waiting.includes(item) || request?.status?.statusType !== "APPROVED") return;
        const [present] = explained(() => entriesOf(request, find(state.policies, request.policyId), { ...ctx, now: item.due }));
        const entry = present?.find(each => startOf(each) === item.start);
        // A policy, a rate or an approval that changed since then may change the entry, and no recording shows how: the reads keep their 501.
        if (!isDeepStrictEqual(entry, item.entry)) return;
        waiting.splice(waiting.indexOf(item), 1);
        write(entry);
    });
};

/**
 * An entry that begins after the approval. Hours off of the same day have it at the full hour from their start on: hours from 09:57 had none at 09:59:54
 * and one at 10:00:01, hours from 10:00 had one at 10:00:02 (live-automatic-now.json rows 18 to 22). A job that runs every five minutes would give the
 * same three replies, so the time from the next five minutes to the full hour is open, as is a day off of a later day.
 */
function laterEntry(entry, { timeUnit }, user, { now }) {
    const start = startOf(entry), zone = zoneOf(user), offset = Date.parse(localTime(start, zone) + "Z") - start;
    if (timeUnit !== "HOURS" || offset % hour || localDate(start, zone) !== localDate(now, zone)) return { start, from: start };
    return { start, from: next(start, 5 * minute), due: next(start, hour), entry };
}

/** Why an entry may be missing now, as the arguments of a refusal, or undefined. A twin's clock can pass the start of an entry that was not due. */
export function overdue(state, now) {
    const later = awaited.get(state), kept = later && [...state.timeOffRequests.filter(({ status }) => status?.statusType === "APPROVED"), ...state.holidays];
    const item = kept?.flatMap(({ id }) => later.get(id) ?? []).find(({ from }) => from <= now);
    return item && [item.due > now ? "Clockify writes the automatic time entry of hours off at " + stamp(item.due) + " at the latest, and no recording shows whether it does so before." :
        "No recording shows whether Clockify writes the automatic time entry of this day off when its time comes.", "seed.timeOffRequests"];
}

/** What the approval of a request does to the time entries: a function to call with its ID after the write, or undefined with the reason. */
export function entriesOfApproval(request, policy, ctx) {
    const entries = entriesOf(request, policy, ctx), begun = entry => startOf(entry) <= ctx.now, user = find(ctx.state.users, request.userId);
    return entries && writes(entries.filter(begun), entries.filter(entry => !begun(entry)).map(entry => laterEntry(entry, request, user, ctx)), ctx);
}

/** What the rejection of a request does: the entries of an approved one go (live-time-off-entries.json rows 97 to 99). */
export function entriesOfRejection(request, policy, ctx) {
    const { start, end } = request.timeOffPeriod?.period ?? {}, within = time => Date.parse(start) <= time && time <= Date.parse(end);
    if (request.status.statusType === "APPROVED" && policy.automaticTimeEntryCreation?.enabled !== true &&
        ctx.state.entries.some(entry => entry.type === "TIME_OFF" && entry.userId === request.userId && within(startOf(entry)))) {
        return outside("The person has a time entry for a day off in this period, and the policy has automatic time entries switched off. No recording shows whether a rejection then takes the entry away.", "seed.policies");
    }
    const wanted = request.status.statusType === "APPROVED" ? entriesOf(request, policy, ctx) : [], later = awaited.get(ctx.state)?.get(request.id) ?? [];
    const entries = wanted?.filter(entry => startOf(entry) <= ctx.now && !later.some(({ start }) => start === startOf(entry))).map(({ type, userId, description, timeInterval: { start, end } }) => ctx.state.entries.find(row => row.type === type && row.userId === userId &&
        row.description === description && row.timeInterval.start === start && row.timeInterval.end === end));
    if (entries?.includes(undefined)) return outside("The rejection of an approved request is recorded only with its automatic time entries as Clockify wrote them.", "seed.entries");
    return entries && (() => entries.forEach(({ id }) => ctx.view.write("entries", id, null)));
}

/**
 * What a holiday does: each of its people gets a time entry when the holiday is today, also before the entry starts, and none for a day before or after
 * (live-time-off-entries.json rows 5 to 20, live-attendance-more.json row 65). The entries stay when the holiday is deleted (row 43 of the first one).
 */
export function entriesOfHoliday(holiday, create, ctx) {
    const { state, now } = ctx, entries = [], later = [], shift = (date, days) => new Date(Date.parse(date) + days * 86_400_000).toISOString().slice(0, 10);
    // An update that switches the entries off also ends the wait for a later one.
    if (!holiday.automaticTimeEntryCreation) return writes([], [], ctx);
    for (const user of state.users.filter(({ id }) => holidaysOf(id, { ...state, holidays: [holiday] }).length)) {
        const today = localDate(now, zoneOf(user)), [period] = datesBetween(today, today, holiday), tomorrow = shift(today, 1), [coming] = datesBetween(tomorrow, shift(today, 366), holiday);
        if (coming) {
            const start = wallClockInstant((coming.startDate > tomorrow ? coming.startDate : tomorrow) + "T00:00:00", zoneOf(user));
            later.push({ start, from: start });
        }
        if (!period) continue;
        if (!create) return outside("No recording shows what the update of a holiday of today does to its automatic time entries.", "body.automaticTimeEntryCreation");
        if (membershipState(user.id, ctx) !== "ACTIVE" || period.startDate !== period.endDate || [0, 6].includes(new Date(today).getUTCDay())) {
            return outside("The automatic time entry of a holiday is recorded only for an active person and a holiday of one working day.", "body.datePeriod");
        }
        if (!onWeekdays(user.id, ctx, "The automatic time entry of a holiday is")) return;
        entries.push(entryOf("HOLIDAY", holiday.name, today, user, holiday, undefined, ctx));
    }
    return entries.every(Boolean) ? writes(entries, later, ctx) : undefined;
}
