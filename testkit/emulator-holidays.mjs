// Holidays: what Clockify answers to the two lists, a create, an update and a delete.
// Measured in spec/evidence/recordings/omissions-holiday-<role>.json, effects-w-e1.json, effects-w-e2.json, repeats-holidays.json,
// input-limits-more.json, live-holiday-parts.json and reads-effect-e*-admin.json. Clockify checks the body first, then the role, then the record.
import { administers } from "./emulator-controls.mjs";
import { assigned, day, denied, inCalendar, limitOrRole, nameTaken, objectId, onlyQuery, refusal, success, unless, withoutText } from "./emulator-people-rules.mjs";
import { localDate } from "./emulator-report-entries.mjs";
import { find, instant, outside, plain, text } from "./emulator-values.mjs";

/** The holidays of a person: those for everyone, for the person, and for a group that holds the person (live-holidays.json rows 32 to 42). */
export function holidaysOf(userId, state) {
    const groups = new Set(state.groups.filter(group => group.userIds?.includes(userId)).map(group => group.id));
    return state.holidays.filter(row => row.everyoneIncludingNew || row.userIds?.includes(userId) || row.userGroupIds?.some(id => groups.has(id)));
}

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
 * counts with its next date from today on, and holidays of one date stand by name. The holidays of a person stand by their age.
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
    const order = (a, b) => dates.get(a) === dates.get(b) ? (a.name < b.name ? -1 : 1) : dates.get(a) < dates.get(b) ? 1 : -1;
    return unless(person === undefined ? [] : personRefusals(person, ctx), "query",
        success(200, seenBy(role, 0), person === undefined ? [...state.holidays].sort(order) : holidaysOf(person, state)));
}

/**
 * The holidays of a person in a period (live-holidays.json rows 47 to 71). A yearly holiday has one row for each year. Clockify reads the
 * two instants as days in the time zone of the caller, whoever the person is (live-holiday-days.json).
 */
function inPeriod({ query }, ctx) {
    const { state, role, userId } = ctx, { start, end, "assigned-to": person } = query, bounds = [start, end];
    if (!onlyQuery(query, "start", "end", "assigned-to") || !dated(state)) return;
    const absent = Object.entries({ start, end, "assigned-to": person }).filter(([, value]) => value === undefined)
        .map(([name]) => refusal(400, 3001, `Required request parameter '${name}' for method parameter type String is not present`));
    const exact = bounds.map(time => /^\d{4}(?:-\d\d){2}T\d\d(?::\d\d){2}(?:\.\d{3})?Z$/.test(time) && instant(time) && inCalendar(time));
    // A day, a word or a day that the calendar does not have (rows 65 and 66, developer-holidays-b-20261219171944830.json row 6).
    const odd = bounds.findIndex((time, index) => time !== undefined && !exact[index] && /^\d{4}(?:-\d\d){2}T/.test(time) && inCalendar(time));
    if (odd >= 0) return outside("The bounds of this period are recorded only as instants that end with Z.", "query." + ["start", "end"][odd]);
    const [from, to] = exact.every(Boolean) ? bounds.map(Date.parse) : [], shown = time => new Date(time).toISOString().replace(".000Z", "Z");
    return unless([...absent, ...(person === undefined ? [] : personRefusals(person, ctx)),
        from === undefined && !absent.length && refusal(400, 501, "Dates must be in ISO date format [1996-03-15T23:59:59.999Z] and 'end' must be after 'start'"),
        from > to && refusal(400, 501, `Start datetime ${shown(from)} is greater than end datetime ${shown(to)}.`),
    ], "query", success(200, seenBy(role, 1), () => {
        const zone = find(state.users, userId)?.settings?.timeZone ?? "UTC", [first, last] = [from, to].map(time => localDate(time, zone));
        return holidaysOf(person, state).flatMap(row => datesBetween(first, last, row).map(datePeriod => ({ ...row, datePeriod })));
    }));
}

// The colour of a holiday shows only in the reply of its deletion and in the lists of changes.
const colors = new WeakMap();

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

function write(verb, { params, body }, ctx) {
    const { state, view, role, workspaceId, nextId, now } = ctx;
    const create = verb === "create";
    const incomplete = missing(body, create);
    if (incomplete) return incomplete;
    const { startDate, endDate } = body.datePeriod;
    if (!day(startDate) || !day(endDate)) return outside("A holiday is recorded only with dates of the form YYYY-MM-DD.", "body.datePeriod");
    const entry = body.automaticTimeEntryCreation ?? undefined, part = "body.automaticTimeEntryCreation";
    if (entry !== undefined && !plain(entry)) return outside("This part of a holiday is recorded only as an object, or as null.", part);
    // live-holiday-parts.json rows 1, 3, 6 and 8: the part needs defaultEntities, also when it switches the entries off.
    const incompletePart = entry !== undefined && !plain(entry.defaultEntities);
    if (incompletePart && create && !administers(role)) {
        return outside("No recording shows whether Clockify checks the role or defaultEntities first.", part + ".defaultEntities");
    }
    const refused = limitOrRole("holidays." + verb, body, administers(role));
    if (refused) return refused === "unknown" ? undefined : refused;
    if (incompletePart) return create ? refusal(400, 501, "Must provide defaultEntities") : refusal(500, 500, "Internal server error.");
    const current = create ? undefined : find(state.holidays, params.holidayId);
    if (!create && !current) {
        // spec/evidence/cassettes/elevation/developer-holidays-a-20261219171716553.json row 10.
        return role === "owner" ? refusal(404) :
            outside("An unknown ID in this request is recorded only for the owner.", "path.holidayId");
    }
    const userIds = assigned(body.users, state.users, "users", { active: true }), userGroupIds = assigned(body.userGroups, state.groups, "userGroups");
    if (!userIds || !userGroupIds) return;
    const everyone = body.everyoneIncludingNew === true, taken = nameTaken(state.holidays, body.name, current);
    if (!everyone && !userIds.length && !userGroupIds.length) {
        return taken ? outside("No recording shows which of two refusals comes first: the name in use or the missing users.", "body.name") :
            refusal(400, 501, "At least one user or user group must be assigned");
    }
    if (taken) {
        return create ? refusal(400, 501, `Holiday with name '${body.name}' already exists`) :
            outside("No recording gives a holiday the name of another holiday.", "body.name");
    }
    const annually = body.occursAnnually === true, year = new Date(now).toISOString().slice(0, 4);
    if (annually && create && !startDate.startsWith(year)) {
        return outside("No recording shows the reply that creates a yearly holiday outside the current year.", "body.occursAnnually");
    }
    // An update may end before it starts (live-holidays.json row 91). That holiday is not a yearly one.
    if (annually && endDate < startDate) return outside("No recording gives a yearly holiday an end before its start.", "body.datePeriod");
    // effects-w-e1.json row 342: the reply shows a yearly holiday in the current year, the list keeps its dates.
    const shown = annually ? { startDate: year + startDate.slice(4),
        endDate: Number(year) + Number(endDate.slice(0, 4)) - Number(startDate.slice(0, 4)) + endDate.slice(4) } : { startDate, endDate };
    if (!day(shown.startDate) || !day(shown.endDate)) {
        return outside("No recording shows a yearly holiday on a date that the current year does not have.", "body.datePeriod");
    }
    const enabled = entry?.enabled === true;
    const record = {
        id: current?.id ?? nextId(), workspaceId, name: body.name, userIds, userGroupIds, datePeriod: { startDate, endDate },
        occursAnnually: annually, everyoneIncludingNew: everyone, automaticTimeEntryCreation: enabled,
        projectId: enabled ? entry.defaultEntities.projectId ?? null : null, taskId: enabled ? entry.defaultEntities.taskId ?? null : null,
    };
    return success(200, create ? "reads-effect-e2-admin.json#/rows/66" : "reads-effect-e1-admin.json#/rows/139", () => {
        const row = create ? record : Object.assign(current, record);
        colors.set(row, body.color ?? null);
        view.write("holidays", row.id, row);
        return annually ? { ...row, datePeriod: shown } : row;
    });
}

function remove({ params }, { state, view, role }) {
    if (!administers(role)) return denied;
    if (!objectId(params.holidayId)) return withoutText(400, 501);
    const row = find(state.holidays, params.holidayId);
    if (!row) return refusal(404, 501, `HOLIDAY with ID '${params.holidayId}' not found`);
    return success(200, "reads-effect-e3-admin.json#/rows/133", () => {
        view.write("holidays", row.id, null);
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
