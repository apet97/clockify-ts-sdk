// Holidays: what Clockify answers to the two lists, a create, an update and a delete.
// Measured in spec/evidence/recordings/omissions-holiday-<role>.json, effects-w-e1.json, effects-w-e2.json, repeats-holidays.json,
// input-limits-more.json, live-holiday-parts.json and reads-effect-e*-admin.json. Clockify checks the body first, then the role, then the record.
import { entriesOfHoliday } from "./emulator-automatic-entries.mjs";
import { administers } from "./emulator-controls.mjs";
import { activePeople, assigned, byName, day, denied, inCalendar, librarySort, limitOrRole, listedInSetOrder, objectId, onlyQuery, refusal, success, unless } from "./emulator-people-rules.mjs";
import { localDate } from "./emulator-report-entries.mjs";
import { find, instant, nameTaken, outside, plain, text } from "./emulator-values.mjs";

/** The holidays of a person: those for everyone, for the person, and for a group that holds the person (live-holidays.json rows 32 to 42). */
export function holidaysOf(userId, state) {
    const groups = new Set(state.groups.filter(group => group.userIds?.includes(userId)).map(group => group.id));
    return state.holidays.filter(row => row.everyoneIncludingNew || row.userIds?.includes(userId) || row.userGroupIds?.some(id => groups.has(id)));
}

const byId = rows => rows.toSorted((a, b) => a.id < b.id ? -1 : 1);

/** The dates of a yearly holiday that starts in this year. February 29 moves to February 28 (live-holidays.json rows 64, 70 and 71). */
export function datesIn(year, { startDate, endDate }) {
    const at = (date, to) => inCalendar(to + date.slice(4)) ? to + date.slice(4) : to + "-02-28";
    return { startDate: at(startDate, String(year)), endDate: at(endDate, String(year + Number(endDate.slice(0, 4)) - Number(startDate.slice(0, 4)))) };
}

const yearOf = date => Number(date.slice(0, 4));

/**
 * The dates of the holiday that lie between these two days, or reach into them. A yearly holiday has dates in each year. One over the
 * turn of the year reaches into the January of later years only: from 2027-12-30, not into January 2027 (live-time-off-details.json
 * rows 123 to 128).
 */
export function datesBetween(first, last, { datePeriod, occursAnnually }) {
    const from = yearOf(first) - (yearOf(datePeriod.startDate) < yearOf(first) ? 1 : 0);
    const years = Array.from({ length: yearOf(last) - from + 1 }, (_, index) => from + index);
    return (occursAnnually ? years.map(year => datesIn(year, datePeriod)) : [datePeriod])
        .filter(({ startDate, endDate }) => startDate <= last && endDate >= first);
}

/** Whether each holiday has its dates. A seed may leave them out, and Clockify always has them. */
export const dated = state => state.holidays.every(({ datePeriod }) => day(datePeriod?.startDate) && day(datePeriod?.endDate)) ||
    outside("A seeded holiday has no datePeriod with a startDate and an endDate, which Clockify always returns.", "seed.holidays");

// The rows that show a list and the holidays of a period to each role.
const shownTo = { owner: [31, 47], admin: [34, 50], team_manager: [37, 53], member: [40, 56] };
const seenBy = (role, which) => role === "project_manager" ? "reads-role-project-manager-nulls.json#/rows/" + [12, 18][which] :
    "live-holidays.json#/rows/" + shownTo[role][which];

/** Clockify's refusals of the person in a query, one or none. Every role may name every person. */
const personRefusals = (id, { state, workspaceId }) => [
    !objectId(id) && refusal(400, 501, "Invalid ObjectId provided for field 'assigned-to'"),
    objectId(id) && !find(state.users, id) && refusal(403, 403, `You don't have permission to see holidays for user ${id} on workspace ${workspaceId}`)];

/**
 * All holidays, whatever page the query asks for (live-holidays.json rows 31 to 46). The latest date comes first. A yearly holiday
 * counts with its next date from today on, and holidays of one date stand by name, in a list of up to 16. In a longer one Clockify's
 * sort moves them (live-many-holidays.json). The holidays of a person stand by their IDs (rows 58 and 59).
 */
function list({ query }, ctx) {
    const { state, role, now } = ctx, { "assigned-to": person, ...pages } = query;
    if (!onlyQuery(query, "assigned-to", "page", "page-size")) return;
    const odd = Object.keys(pages).find(key => !/^\d+$/.test(pages[key]));
    if (odd) return outside("The page and the page size of this list are recorded only as whole numbers.", "query." + odd);
    if (!dated(state)) return;
    const today = localDate(now, "UTC"), dates = new Map(state.holidays.map(row => {
        const { startDate } = row.datePeriod, year = yearOf(today);
        return [row, row.occursAnnually ? [year, year + 1].map(next => datesIn(next, row.datePeriod).startDate).find(date => date >= today) : startDate];
    }));
    const latest = (a, b) => dates.get(a) === dates.get(b) ? 0 : dates.get(a) < dates.get(b) ? 1 : -1;
    const byDate = named => librarySort(named, latest) ?? outside("No recording lists so many holidays in such an order of their days.", "seed.holidays");
    const shown = person === undefined ? byName(state.holidays, row => row.name ?? "", "seed.holidays", byDate) : byId(holidaysOf(person, state));
    return shown && unless(person === undefined ? [] : personRefusals(person, ctx), "query", success(200, seenBy(role, 0), shown));
}

/**
 * The holidays of a person in a period (live-holidays.json rows 47 to 71). A yearly holiday has one row for each year. Clockify reads the
 * two instants as days in the time zone of the caller, whoever the person is (live-holiday-days.json). They may have an offset, milliseconds
 * or nanoseconds (live-time-forms.json rows 72 to 81).
 */
function inPeriod({ query }, ctx) {
    const { state, role, userId } = ctx, { start, end, "assigned-to": person } = query, bounds = [start, end];
    if (!onlyQuery(query, "start", "end", "assigned-to") || !dated(state)) return;
    const absent = Object.entries({ start, end, "assigned-to": person }).filter(([, value]) => value === undefined)
        .map(([name]) => refusal(400, 3001, `Required request parameter '${name}' for method parameter type String is not present`));
    const exact = bounds.map(time => /^\d{4}(?:-\d\d){2}T\d\d(?::\d\d){2}(?:\.\d{3}(?:\d{6})?)?(?:Z|[+-]\d\d:\d\d)$/.test(time) && instant(time) && inCalendar(time));
    // A day, a word or a day that the calendar does not have (rows 65 and 66, developer-holidays-b-20261219171944830.json row 6).
    const odd = bounds.findIndex((time, index) => time !== undefined && !exact[index] && /^\d{4}(?:-\d\d){2}T/.test(time) && inCalendar(time));
    if (odd >= 0) return outside("The bounds of this period are recorded only with seconds and with Z or an offset.", "query." + ["start", "end"][odd]);
    const [from, to] = exact.every(Boolean) ? bounds.map(Date.parse) : [], shown = time => new Date(time).toISOString().replace(".000Z", "Z");
    const zone = find(state.users, userId)?.settings?.timeZone ?? "UTC", dayOf = time => localDate(Date.parse(time), zone);
    // In the recorded rows the day is the same with and without the offset, and no refusal names such a time.
    const unclear = from === undefined ? -1 : bounds.findIndex(time => {
        const bare = time.replace(/(?:\.\d{9}Z|[+-]\d\d:\d\d)$/, "Z");
        return bare !== time && (from > to || dayOf(bare) !== dayOf(time));
    });
    if (unclear >= 0) return outside("No recording shows how Clockify takes this offset or part of a second.", "query." + ["start", "end"][unclear]);
    return unless([...absent, ...(person === undefined ? [] : personRefusals(person, ctx)),
        from === undefined && !absent.length && refusal(400, 501, "Dates must be in ISO date format [1996-03-15T23:59:59.999Z] and 'end' must be after 'start'"),
        from > to && refusal(400, 501, `Start datetime ${shown(from)} is greater than end datetime ${shown(to)}.`),
    ], "query", success(200, seenBy(role, 1), () => {
        const [first, last] = bounds.map(dayOf);
        return byId(holidaysOf(person, state)).flatMap(row => datesBetween(first, last, row).map(datePeriod => ({ ...row, datePeriod })));
    }));
}

// The colour of a holiday shows only in the reply of its deletion and in the lists of changes.
const colors = new WeakMap();
const serverError = refusal(500, 500, "Internal server error.");

/** A holiday as Clockify's database holds it (live-entity-changes.json row 15). */
export function holidayDocument(row) {
    const { projectId = null, taskId = null, automaticTimeEntryCreation, ...rest } = row;
    return { ...rest, color: colors.get(row) ?? null, automaticTimeEntryCreation: { enabled: automaticTimeEntryCreation === true,
        defaultEntities: { projectId, taskId } } };
}

/** The refusal of a missing name or date, or undefined. Clockify gives one of its messages when more than one is missing. */
function missing(body, create) {
    if (!plain(body.datePeriod) && (create || text(body.name))) return refusal(400, 501, "must not be null");
    if (body.name === undefined || body.name === null || body.name === "") return refusal(400, 501, "must not be blank");
    const { startDate, endDate } = body.datePeriod ?? {};
    if (day(startDate) && (endDate === undefined || endDate === null)) return refusal(400, 501, "must not be blank");
}

const noHolidayId = refusal(400, 501, "Invalid ObjectId provided for field 'holidayId'");
// A write that each role with the right to it got.
const writtenBy = { create: { owner: 2, admin: 4 }, update: { owner: 74, admin: 76 }, delete: { owner: 105, admin: 103 } };
const written = (verb, role) => "live-holidays.json#/rows/" + writtenBy[verb][role];

/** A new holiday or an update of one (live-holidays.json rows 2 to 30 and 72 to 99). */
function write(verb, { params, body }, ctx) {
    const { state, view, role, workspaceId, nextId, now } = ctx, create = verb === "create", allowed = administers(role);
    const entry = body.automaticTimeEntryCreation ?? undefined, part = "body.automaticTimeEntryCreation";
    if (create && typeof entry === "boolean") {
        // live-time-off-more.json rows 76 and 77.
        return refusal(400, 3002, "JSON parse error: Cannot construct instance of `AutomaticTimeEntryCreationRequest` (although at least one Creator exists): " +
            `no boolean/Boolean-argument constructor/factory method to deserialize from boolean value (${entry})`);
    }
    const incomplete = missing(body, create);
    if (incomplete) return incomplete;
    if (entry !== undefined && !plain(entry)) return outside("This part of a holiday is recorded only as an object, or as null.", part);
    const { startDate, endDate } = body.datePeriod;
    // Rows 28, 29 and 92: neither value is a date. An update then fails with a server error, for a word and for a date with a time
    // (live-more-time-forms.json rows 310 to 313).
    const noDates = text(startDate) && text(endDate) && !day(startDate) && !day(endDate) && (create || /^(?:\D|\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)/.test(startDate));
    if (!noDates && !(day(startDate) && day(endDate))) return outside("No recording of this request has such a date.", "body.datePeriod");
    // live-holiday-parts.json rows 1, 3, 6 and 8: the part needs defaultEntities, also when it switches the entries off.
    const incompletePart = entry !== undefined && !plain(entry.defaultEntities), noId = !create && !objectId(params.holidayId);
    const unordered = [[noDates, "body.datePeriod"], [incompletePart && create, part + ".defaultEntities"], [noId, "path.holidayId"]].find(([applies]) => applies);
    if (unordered && !allowed) return outside("No recording shows whether Clockify checks the role or this value first.", unordered[1]);
    const refused = limitOrRole("holidays." + verb, body, allowed);
    if (refused === "unknown" || (refused && !allowed)) return refused === "unknown" ? undefined : refused;
    const current = create ? undefined : find(state.holidays, params.holidayId);
    // Rows 23, 24 and 88: an ID that the workspace does not have counts as nobody.
    const userIds = assigned(body.users, state.users, "users", { active: ids => activePeople(ids, ctx, "body.users.ids"), drop: true });
    const userGroupIds = assigned(body.userGroups, state.groups, "userGroups", { drop: true });
    if (!userIds || !userGroupIds) return;
    const everyone = body.everyoneIncludingNew === true, annually = body.occursAnnually === true, enabled = entry?.enabled === true;
    // Row 91: an update may end before it starts. That holiday is not a yearly one.
    if (annually && !create && endDate < startDate) return outside("No recording gives a yearly holiday an end before its start.", "body.datePeriod");
    const record = {
        id: current?.id, workspaceId, name: body.name, userIds: listedInSetOrder(state.users.filter(({ id }) => userIds.includes(id))), userGroupIds,
        datePeriod: { startDate, endDate },
        occursAnnually: annually, everyoneIncludingNew: everyone, automaticTimeEntryCreation: enabled,
        projectId: enabled ? entry.defaultEntities?.projectId ?? null : null, taskId: enabled ? entry.defaultEntities?.taskId ?? null : null,
    };
    const answer = unless([
        refused, noId && noHolidayId, !create && !noId && !current && refusal(404),
        noDates && (create ? refusal(400, 501, "Please make sure that 'startDate' is in the following format: YYYY-MM-DD%n Example: 2025-12-03") : serverError),
        incompletePart && (create ? refusal(400, 501, "Must provide defaultEntities") : serverError),
        !everyone && !userIds.length && !userGroupIds.length && refusal(400, 501, "At least one user or user group must be assigned"),
        nameTaken(state.holidays, body.name, current) && refusal(400, 501, `Holiday with name '${body.name}' already exists`),
    ], "body", true);
    if (answer !== true) return answer;
    const writeEntries = entriesOfHoliday(record, create, ctx);
    return writeEntries && success(200, written(verb, role), () => {
        const row = create ? { ...record, id: nextId() } : Object.assign(current, record);
        colors.set(row, body.color ?? null);
        view.write("holidays", row.id, row);
        writeEntries(row.id);
        // Rows 7 to 11 and 76: the reply shows a yearly holiday in the current year. The list keeps its dates.
        return annually ? { ...row, datePeriod: datesIn(yearOf(localDate(now, "UTC")), row.datePeriod) } : row;
    });
}

function remove({ params: { holidayId: id } }, { state, view, role }) {
    const row = find(state.holidays, id);
    if (!objectId(id)) {
        return administers(role) ? noHolidayId : outside("No recording shows whether Clockify checks the role or a malformed ID first.", "path.holidayId");
    }
    if (!administers(role)) return denied;
    if (!row) return refusal(404, 501, `HOLIDAY with ID '${id}' not found`);
    return success(200, written("delete", role), () => {
        view.write("holidays", id, null);
        return { ...holidayDocument(row), users: null, userGroups: null, autoImportHolidaySettingDto: null, countryName: null, imported: false };
    });
}

export function holidays(action, request, ctx) {
    if (action === "holidays.list") return list(request, ctx);
    if (action === "holidays.listInPeriod") return inPeriod(request, ctx);
    if (!onlyQuery(request.query)) return;
    if (action === "holidays.delete") return remove(request, ctx);
    return write(action === "holidays.create" ? "create" : "update", request, ctx);
}
