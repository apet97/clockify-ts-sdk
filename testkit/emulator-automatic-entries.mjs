// The time entries that Clockify writes by itself for a day off, when the policy or the holiday asks for them (automaticTimeEntryCreation). Measured in
// two recordings of spec/evidence/recordings/: live-time-off-entries.json, and live-automatic-days.json (rows 13 to 54) for each kind of request.
import { inApprovedWeek } from "./emulator-approval-records.mjs";
import { datesBetween, holidaysOf } from "./emulator-holidays.mjs";
import { workingTime } from "./emulator-member-profiles.mjs";
import { entryRates, membershipState } from "./emulator-people-rules.mjs";
import { localDate, localTime } from "./emulator-report-entries.mjs";
import { daysOff } from "./emulator-timeoff.mjs";
import { find, outside } from "./emulator-values.mjs";
import { isoDuration } from "./entry-shapes.mjs";
import { wallClockInstant } from "./report-rows.mjs";

const zoneOf = user => user.settings?.timeZone ?? "UTC";
const iso = time => new Date(time).toISOString().replace(".000Z", "Z");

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
    const [start, end] = [first, last ?? first + works.seconds * 1000].map(iso);
    const entry = { userId: user.id, workspaceId, description, billable: project.billable === true, type, projectId, taskId: taskId ?? null, tagIds: null,
        timeInterval: { start, end, duration: isoDuration(start, end), timeZone }, isLocked: false, customFieldValues: [] };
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
    if (halfDay && !halfDayHours) return outside("The seeded request for half a day has no halfDayHours, which Clockify always returns.", "seed.timeOffRequests");
    const [from, to] = [period.start, period.end].map(time => localDate(Date.parse(time), zoneOf(user)));
    const entries = daysOff(from, to, user, ctx.state).worked.map(date =>
        entryOf("TIME_OFF", policy.name, date, user, defaultEntities ?? {}, timeUnit === "HOURS" ? period : halfDayHours, ctx));
    return entries.every(Boolean) ? entries : undefined;
}

const startOf = ({ timeInterval }) => Date.parse(timeInterval.start);
/** For a workspace, by the ID of the request or the holiday, the times from which the twin does not know whether there is one more entry. */
const awaited = new WeakMap();

/** A function that writes the entries of the record with an ID, and keeps the times of the later ones. */
const writes = (entries, later, { state, view, nextId }) => recordId => {
    for (const entry of entries) {
        const id = nextId();
        view.write("entries", id, { id, ...entry });
    }
    if (!awaited.has(state)) awaited.set(state, new Map());
    awaited.get(state).set(recordId, later);
};

/** Why an entry may be missing now, as the arguments of a refusal, or undefined. A twin's clock can pass the start of an entry that was not due. */
export function overdue(state, now) {
    const later = awaited.get(state), kept = later && [...state.timeOffRequests.filter(({ status }) => status?.statusType === "APPROVED"), ...state.holidays];
    return kept?.some(({ id }) => later.get(id)?.some(time => time <= now)) ?
        ["No recording shows whether Clockify writes the automatic time entry of a day off when its time comes.", "seed.timeOffRequests"] : undefined;
}

/** What the approval of a request does to the time entries: a function to call with its ID after the write, or undefined with the reason. */
export function entriesOfApproval(request, policy, ctx) {
    const entries = entriesOf(request, policy, ctx), begun = entry => startOf(entry) <= ctx.now;
    return entries && writes(entries.filter(begun), entries.filter(entry => !begun(entry)).map(startOf), ctx);
}

/** What the rejection of a request does: the entries of an approved one go (live-time-off-entries.json rows 97 to 99). */
export function entriesOfRejection(request, policy, ctx) {
    const wanted = request.status.statusType === "APPROVED" ? entriesOf(request, policy, ctx) : [], later = awaited.get(ctx.state)?.get(request.id) ?? [];
    const entries = wanted?.filter(entry => startOf(entry) <= ctx.now && !later.includes(startOf(entry))).map(({ type, userId, description, timeInterval: { start, end } }) => ctx.state.entries.find(row => row.type === type && row.userId === userId &&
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
    if (!holiday.automaticTimeEntryCreation) return () => undefined;
    for (const user of state.users.filter(({ id }) => holidaysOf(id, { ...state, holidays: [holiday] }).length)) {
        const today = localDate(now, zoneOf(user)), [period] = datesBetween(today, today, holiday), tomorrow = shift(today, 1), [next] = datesBetween(tomorrow, shift(today, 366), holiday);
        if (next) later.push(wallClockInstant((next.startDate > tomorrow ? next.startDate : tomorrow) + "T00:00:00", zoneOf(user)));
        if (!period) continue;
        if (!create) return outside("No recording shows what the update of a holiday of today does to its automatic time entries.", "body.automaticTimeEntryCreation");
        if (membershipState(user.id, ctx) !== "ACTIVE" || period.startDate !== period.endDate || [0, 6].includes(new Date(today).getUTCDay())) {
            return outside("The automatic time entry of a holiday is recorded only for an active person and a holiday of one working day.", "body.datePeriod");
        }
        entries.push(entryOf("HOLIDAY", holiday.name, today, user, holiday, undefined, ctx));
    }
    return entries.every(Boolean) ? writes(entries, later, ctx) : undefined;
}
