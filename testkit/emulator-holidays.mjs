// Holidays: what Clockify answers to a create, an update and a delete.
// Measured in spec/evidence/recordings/omissions-holiday-<role>.json, effects-w-e1.json, effects-w-e2.json, repeats-holidays.json,
// input-limits-more.json, live-holiday-parts.json and reads-effect-e*-admin.json. Clockify checks the body first, then the role, then the record.
import { administers } from "./emulator-controls.mjs";
import { assigned, day, denied, inCalendar, limitOrRole, nameTaken, objectId, onlyQuery, refusal, success, withoutText } from "./emulator-people-rules.mjs";
import { find, outside, plain, text } from "./emulator-values.mjs";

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

/** Whether the date is a day of the holiday. */
export function fallsOn({ datePeriod, occursAnnually }, date) {
    const holds = ({ startDate, endDate }) => startDate <= date && date <= endDate, year = Number(date.slice(0, 4));
    // A yearly holiday over the turn of the year starts in the year before.
    return occursAnnually ? [year, year - 1].some(from => holds(datesIn(from, datePeriod))) : holds(datePeriod);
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
    const userIds = assigned(body.users, state.users, "users", true), userGroupIds = assigned(body.userGroups, state.groups, "userGroups");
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
    if (!onlyQuery(request.query)) return;
    if (action === "holidays.delete") return remove(request, ctx);
    return write(action === "holidays.create" ? "create" : "update", request, ctx);
}
