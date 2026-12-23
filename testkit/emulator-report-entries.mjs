// The entries of a report: which ones a request selects, and what each one counts and costs. Every rule was measured
// with known entries in spec/evidence/recordings/report-surface-*.json (row.case names the request) unless a comment
// names another file. A request or a seed record outside them gets a reason instead of an answer.
import { administers, holdsRole, managesProject } from "./emulator-controls.mjs";
import { invoicing } from "./emulator-money.mjs";
import { approvalOf, inApprovalState, numbered } from "./emulator-report-approvals.mjs";
import { plain, refused, text } from "./emulator-values.mjs";
import { reportMeasures } from "./emulator-report-rules.mjs";
import { reportRounder, wallClockInstant, zoneOffsetMs } from "./report-rows.mjs";

/** The wall-clock time of an instant in a time zone. */
export const localTime = (instant, zone) => new Date(instant + zoneOffsetMs(instant, zone)).toISOString().slice(0, 19);
const wholeRate = (rate, codes) => codes.includes(rate?.currency) && Number.isSafeInteger(rate.amount) && rate.amount >= 0;
/** What the seeded roster says about the caller. */
export const profile = ({ state, userId }) => state.users.find((user) => user.id === userId)?.settings ?? {};

const unmeasured = ["currency", "userCustomFields", "userLocale"], formats = ["timeFormat", "dateFormat"];
const switches = ["archived", "withoutDescription", "withoutNote", "rounding"], phrases = ["description", "note"];
/**
 * The first field of a request that no recording covers, as a reason, or undefined. Clockify ignores a field that it
 * does not know, and weekStart, zoomLevel and the filter of another report changed no recorded reply. `written` holds the formats that a
 * recording of this report shows, and userCustomFields where its filter is recorded. `numbers` are the keys that are recorded with a number.
 */
export function unrecordedField(body, written = {}, numbers = numbered(body)) {
    const field = [...unmeasured.filter((key) => !written[key]), ...formats.filter((key) => !written[key]?.includes(body[key]))].find((key) => body[key] != null && !numbers.includes(key));
    if (field) return refused("No recording covers the report field " + field + " with this value.", "body." + field);
    const mistyped = switches.find((key) => body[key] != null && typeof body[key] !== "boolean") ?? phrases.find((key) => body[key] != null && typeof body[key] !== "string");
    if (mistyped) return refused("Recorded reports send " + mistyped + (phrases.includes(mistyped) ? " as text." : " as true or false."), "body." + mistyped);
    // A description of spaces alone filters nothing (live-empty-texts.json rows 185 and 186).
    const edged = phrases.find((key) => body[key] != null && body[key] !== body[key].trim() && (key === "note" || body[key].trim()));
    if (edged) return refused("No recording filters a report by a " + edged + " that starts or ends with a space.", "body." + edged);
    if (!["JSON", "JSON_V1", undefined, null].includes(body.exportType)) return refused("Recorded reports have exportType JSON. The twin makes no CSV, XLSX, PDF or ZIP file. Ask for JSON, or give this request a reply of your own in the test.", "body.exportType");
    if (body.dateRangeType != null && body.dateRangeType !== "ABSOLUTE") return refused("Recorded reports give their own range.", "body.dateRangeType");
}

const billables = new Map([[true, true], ["true", true], ["TRUE", true], [1, true], [false, false], ["false", false]]);
/** The billable filter as a test of an entry or an expense. An empty text filters nothing (live-empty-report-filters.json rows 50 to 67). */
export function billableFilter(value) {
    if (value == null || value === "") return () => true;
    if (!billables.has(value)) return refused("Recorded reports send billable as true or false, as \"true\", \"TRUE\" or \"false\", or as 1.", "body.billable");
    return ({ billable }) => (billable === true) === billables.get(value);
}

const listed = ["ids", "contains", "status"];
/**
 * An ID filter as a test of one value. The status had no effect. An empty list with DOES_NOT_CONTAIN leaves nothing out. With CONTAINS an
 * empty list of projects, clients, tasks or categories selects nothing, and one of users, user groups or tags filters nothing: their own
 * filters say so (live-empty-report-filters.json rows 14 to 49).
 */
export function idFilter(name, filter, keys = listed) {
    if (filter == null) return () => true;
    const extra = plain(filter) ? Object.keys(filter).find((key) => !keys.includes(key)) : undefined;
    if (extra !== undefined) return refused("No recording covers the " + JSON.stringify(extra) + " key of the " + name + " filter.", "body." + name + "." + extra);
    if (!plain(filter) || !Array.isArray(filter.ids) || !filter.ids.every((id) => typeof id === "string")) {
        return refused("The " + name + " filter needs a list of ids.", "body." + name);
    }
    if (!filter.ids.length && !["CONTAINS", "DOES_NOT_CONTAIN"].includes(filter.contains)) {
        return refused("An empty list of ids is recorded only with contains CONTAINS or DOES_NOT_CONTAIN.", "body." + name + ".contains");
    }
    const ids = new Set(filter.ids);
    return filter.contains === "DOES_NOT_CONTAIN" ? (id) => !ids.has(id) : (id) => ids.has(id);
}

/** Users and user groups select together: an entry passes when its user passes either filter. */
export function peopleFilter(body, { state }) {
    const wanted = ["users", "userGroups"].filter((name) => body[name] != null);
    const tests = [];
    for (const name of wanted) {
        const test = idFilter(name, body[name]);
        if (typeof test === "string") return test;
        if (!body[name].ids.length) continue;
        // Without DOES_NOT_CONTAIN's own rule, a user passes through one of the groups that hold him.
        tests.push(name === "users" ? test : (userId) => state.groups.some((group) => group.userIds?.includes(userId) && test(group.id)));
    }
    return (userId) => tests.length === 0 || tests.some((test) => test(userId));
}

function tagFilter(filter) {
    if (filter == null) return () => true;
    const test = idFilter("tags", filter, [...listed, "containedInTimeentry"]);
    if (typeof test === "string") return test;
    if (!filter.ids.length) {
        return filter.containedInTimeentry == null ? () => true : refused("No recording shows an empty list of tags with containedInTimeentry.", "body.tags.ids");
    }
    const { ids } = filter, has = (row, id) => row.tags.some((tag) => tag.id === id);
    const any = (row) => ids.some((id) => has(row, id));
    switch (filter.containedInTimeentry) {
        case undefined: case null:
            return filter.contains === "DOES_NOT_CONTAIN" ? (row) => !row.tags.length || row.tags.some((tag) => !ids.includes(tag.id)) : any;
        case "CONTAINS": return any;
        case "CONTAINS_ONLY": return (row) => row.tags.length === ids.length && row.tags.every((tag) => ids.includes(tag.id));
        case "DOES_NOT_CONTAIN": return (row) => !any(row);
        default: return refused("containedInTimeentry is CONTAINS, CONTAINS_ONLY or DOES_NOT_CONTAIN.", "body.tags.containedInTimeentry");
    }
}

/** An empty list of custom fields filters nothing (live-null-fields.json rows 154, 155, 186, 187, 219, 220 and 249). */
export const namesNoField = (filters) => filters == null || (Array.isArray(filters) && !filters.length);

function fieldFilter(filters) {
    if (namesNoField(filters)) return () => true;
    const tests = !Array.isArray(filters) ? [undefined] : filters.map((filter) => {
        const read = (row) => row.entry.customFieldValues?.find((item) => item.customFieldId === filter.id)?.value ?? null;
        if (filter?.isEmpty === true && filter.value == null) return (row) => read(row) === null || read(row) === "";
        if (filter?.type === "TXT" && text(filter.value)) return (row) => read(row) === filter.value;
        const compare = { EQUAL: (a, b) => a === b, GREATER_THAN: (a, b) => a > b }[filter?.numberCondition];
        if (filter?.type === "NUMBER" && Number.isFinite(filter.value) && compare) return (row) => read(row) !== null && compare(Number(read(row)), filter.value);
    });
    if (tests.length !== 1 || !tests[0]) {
        return refused("A custom field filter is recorded with one field: isEmpty true, a TXT value, or a NUMBER value with EQUAL or GREATER_THAN.", "body.customFields");
    }
    return tests[0];
}

/**
 * A filter by a field of people. It is recorded for one visible TXT field with a default, which then counts as the value of everybody
 * (live-user-field-values.json rows 27 to 30).
 */
function personFilter(filters, { state }) {
    if (namesNoField(filters)) return () => true;
    const [filter] = Array.isArray(filters) && filters.length === 1 ? filters : [], keys = plain(filter) ? Object.keys(filter).toSorted().join() : "";
    const field = state.customFields.find(({ id }) => id === filter?.id), asked = { "id,type,value": text(filter?.value), "id,isEmpty,type": typeof filter?.isEmpty === "boolean" }[keys];
    if (!asked || filter.type !== "TXT" || field?.type !== "TXT" || field.entityType !== "USER" || field.status !== "VISIBLE" || !text(field.workspaceDefaultValue)) {
        return refused("A filter by a field of people is recorded for one visible TXT field with a default, as its id, type TXT, and value or isEmpty.", "body.userCustomFields");
    }
    if (state.memberProfiles.some(({ customFieldId }) => customFieldId === field.id)) {
        return refused("No recording shows a filter by a field in which a person has a value of his own.", "seed.memberProfiles");
    }
    const selected = filter.value === undefined ? !filter.isEmpty : filter.value === field.workspaceDefaultValue;
    return () => selected;
}

// With only admins seeing all entries, a member sees its own entries and, when everyone may see public projects'
// entries, entries on public projects. A project manager also sees what its entry permission grants (all entries,
// or public projects' entries, as its scope states) and entries on projects it manages. A team manager sees them
// all. In cassettes/elevation the roster shows each role: capabilities-access-20261213084110622.json rows 25 and 35
// (all), capabilities-access-public-entry-20261213083515960.json row 28 and capabilities-access-20261213083415607.json
// row 35 (public), capabilities-access-20261213083641849.json rows 25, 35 and 45 (own).
function seesEntry(entry, project, { role, userId, state, workspace, scope }) {
    const settings = workspace.workspaceSettings ?? {};
    if (settings.onlyAdminsSeeAllTimeEntries !== true || administers(role) || holdsRole(role, "team_manager") ||
        entry.userId === userId) return true;
    const manager = holdsRole(role, "project_manager");
    // A project manager's entry permission is a per-user grant the caller supplies in its scope. Without it the
    // previous answer stands: every entry.
    if (manager && [undefined, "all"].includes(scope?.managerEntryVisibility)) return true;
    if ((settings.onlyAdminsSeePublicProjectsEntries === false || (manager && scope?.managerEntryVisibility === "public")) &&
        project?.public === true) return true;
    if (!manager || !project) return false;
    return managesProject({ role, users: state.users, userId }, project.id) === true;
}

/** The workspace's currency codes, the default one first. */
export function reportCurrencies({ workspace }) {
    const currencies = workspace.currencies ?? [], defaults = currencies.filter((row) => row.isDefault === true);
    if (defaults.length !== 1 || currencies.some((row) => typeof row?.code !== "string")) {
        return refused("A report needs workspace currencies with exactly one default.", "seed.workspace");
    }
    return [defaults[0].code, ...currencies.filter((row) => row !== defaults[0]).map((row) => row.code)];
}

/** The range of a request in its time zone, which is the caller's own when the request names none. */
export function reportRange(body, ctx) {
    const timeZone = body.timeZone ?? profile(ctx).timeZone;
    if (!text(timeZone)) return refused("Without timeZone a report uses the time zone of the caller, and the seeded caller has none.", "body.timeZone");
    return { timeZone, from: wallClockInstant(body.dateRangeStart, timeZone), to: wallClockInstant(body.dateRangeEnd, timeZone) };
}

/**
 * Whether the lock date of the workspace holds a record that starts at an instant: only the start counts, for every role (live-settings-lock.json
 * rows 219 to 222). `sealed` is what the record says of itself. A string is the reason that the twin has no answer.
 */
export function lockedAt(instant, sealed, name, table, { workspace }) {
    const { lockTimeEntries, automaticLock } = workspace.workspaceSettings;
    // An automatic lock writes its date into lockTimeEntries too.
    if (automaticLock != null && lockTimeEntries == null) return refused("The workspace locks records automatically, and its settings hold no lock date.", "settings.lockTimeEntries");
    const locked = instant < Date.parse(lockTimeEntries);
    return sealed && !locked ? refused(name + " is locked, and the lock date of the workspace does not say why; no recording shows its row.", "seed." + table) : locked;
}

/** Reads what a time report asks for, with the formats that are recorded for it. A string is the reason that the twin has no answer. */
export function readRequest(body, ctx, written) {
    const unrecorded = unrecordedField(namesNoField(body.userCustomFields) ? { ...body, userCustomFields: null } : body, written);
    if (unrecorded) return unrecorded;
    const { workspace, role } = ctx, settings = workspace.workspaceSettings, measures = reportMeasures(body);
    if (body.amounts && body.amountShown != null && body.amountShown !== measures[0]) {
        return refused("No recording gives amounts and a different amountShown.", "body.amounts");
    }
    if (measures.some((measure) => !["EARNED", "COST", "PROFIT", "HIDE_AMOUNT"].includes(measure)) ||
        (measures.length > 1 && measures.includes("HIDE_AMOUNT"))) return refused("Recorded reports show EARNED, COST, PROFIT, or HIDE_AMOUNT alone.", "body.amountShown");
    const range = reportRange(body, ctx);
    if (typeof range === "string") return range;
    // A workspace that states no round rule uses Clockify's default, nearest 15 minutes.
    const round = body.rounding === true ? reportRounder(settings.round ?? { round: "Round to nearest", minutes: "15" }) : undefined;
    if (body.rounding === true && (!round || settings.timeRoundingInReports === true)) {
        return refused("Rounding is recorded only with timeRoundingInReports false and the round rules nearest 10, nearest 15, up 15 and down 15 minutes.",
            round ? "settings.timeRoundingInReports" : "settings.round");
    }
    const codes = reportCurrencies(ctx);
    if (typeof codes === "string") return codes;
    return { ...range, round, measures, hidden: measures[0] === "HIDE_AMOUNT", codes,
        visible: administers(role) || settings.onlyAdminsSeeBillableRates !== true, descending: body.sortOrder !== "ASCENDING" };
}

/** The rates behind each measure. A weekly report with HIDE_AMOUNT still shows the earned amount to a caller who may see it. */
const ratesOf = { EARNED: ["hourlyRate"], HIDE_AMOUNT: ["hourlyRate"], COST: ["costRate"], PROFIT: ["hourlyRate", "costRate"] };
const bothRates = ratesOf.PROFIT;
export const ratesShown = ({ measures }) => [...new Set(measures.flatMap((measure) => ratesOf[measure]))];

/** The entries that a time report counts, with their names, times and amounts, in the order of the view. `rates` names the rates that the reply shows. */
export function reportRows(body, request, ctx, rates = request.hidden ? [] : bothRates) {
    const { view, state, workspace, workspaceId } = ctx, { from, to, round, codes } = request;
    const [clientIds, projectIds, taskIds] = ["clients", "projects", "tasks"].map((name) => idFilter(name, body[name]));
    const people = peopleFilter(body, ctx), tagged = tagFilter(body.tags), fields = fieldFilter(body.customFields), personal = personFilter(body.userCustomFields, ctx), billable = billableFilter(body.billable);
    const invalid = [clientIds, projectIds, taskIds, people, tagged, fields, personal, billable].find((test) => typeof test === "string");
    if (invalid) return invalid;
    const index = (table) => new Map(view.read(table).map((record) => [record.id, record]));
    const [projects, clients, tasks, tags] = ["projects", "clients", "tasks", "tags"].map(index);
    const phrase = body.description?.trim().toLowerCase();
    const passes = (row) => people(row.entry.userId) && projectIds(row.entry.projectId ?? null) && clientIds(row.project?.clientId || null) &&
        taskIds(row.entry.taskId ?? null) && tagged(row) && fields(row) && personal(row) &&
        billable(row.entry) &&
        (body.archived == null || Boolean(row.project?.archived) === body.archived) &&
        (!phrase || (row.entry.description ?? "").toLowerCase().includes(phrase)) &&
        (body.withoutDescription !== true || !row.entry.description) &&
        (body.invoicingState == null || body.invoicingState === "ALL" || Boolean(row.invoicing) === (body.invoicingState === "INVOICED")) &&
        seesEntry(row.entry, row.project, ctx);
    const rows = [];
    const unrecorded = (reason, table = "entries") => refused(reason, "seed." + table);
    for (const entry of view.read("entries")) {
        if (entry.workspaceId !== workspaceId) continue;
        const project = projects.get(entry.projectId), row = { entry, project, client: clients.get(project?.clientId), invoicing: invoicing(entry, state),
            task: tasks.get(entry.taskId), tags: (entry.tagIds ?? []).map((id) => tags.get(id)).filter(Boolean) };
        const start = Date.parse(entry.timeInterval?.start), end = entry.timeInterval?.end == null ? null : Date.parse(entry.timeInterval.end);
        // Only the start decides, and both bounds are inclusive: reports.json rows 26 to 28, and filter-one-day here, where an
        // entry from the evening before that ends in the range is not in the report.
        if (!passes(row) || start < from || start > to) continue;
        // A report counts the full seconds of an entry (live-same-second.json rows 72 to 108).
        const id = "Entry " + entry.id, elapsed = Math.floor((end - start) / 1000);
        // A running entry is in no report: report-surface-edges.json, detailed.edge-running and the rows after it.
        if (end === null) continue;
        if (!(elapsed >= 0)) return unrecorded(id + " needs a start, and an end that is not before it.");
        const locked = lockedAt(start, entry.isLocked === true, id, "entries", ctx);
        if (typeof locked === "string") return locked;
        const approval = approvalOf(entry, ctx);
        if (typeof approval === "string") return approval;
        if (!inApprovalState(body.approvalState, approval)) continue;
        const user = state.users.find((item) => item.id === entry.userId);
        if (!user) return unrecorded(id + " belongs to no workspace user.", "users");
        if (entry.projectId != null && !project) return unrecorded(id + " names a project that the seed does not hold.", "projects");
        if (row.tags.length !== (entry.tagIds ?? []).length) return unrecorded(id + " names a tag that the seed does not hold.", "tags");
        const { hourlyRate, costRate } = entry;
        if (rates.some((name) => !wholeRate(entry[name], codes)) || (rates.length > 1 && hourlyRate.currency !== costRate.currency)) {
            return unrecorded(id + " needs an integer " + rates.join(" and ") + " in one workspace currency (" + codes.join(", ") + ") for amounts.");
        }
        const seconds = round ? round(elapsed) : elapsed, hours = seconds / 3600;
        const rate = rates.includes("hourlyRate") && entry.billable ? hourlyRate.amount : 0;
        const cost = rates.includes("costRate") && workspace.workspaceSettings.isCostRateActive !== false ? costRate.amount : 0;
        rows.push({ ...row, approval, locked, user, start, end, seconds, rate, cost, billable: entry.billable === true,
            zone: entry.timeInterval.timeZone ?? user.settings?.timeZone, currency: entry[rates[0] ?? "hourlyRate"]?.currency ?? codes[0],
            values: { EARNED: hours * rate, COST: hours * cost, PROFIT: hours * rate - hours * cost, HIDE_AMOUNT: hours * rate } });
    }
    return rows;
}

/** Whether one of these instants has a part of a second. Only the detailed report of one such entry is recorded, in UTC and unrounded (live-same-second.json). */
export const withinSecond = (...instants) => instants.some((instant) => instant % 1000 > 0);

/**
 * An instant with the offset of the request's time zone: Z in UTC, +02:00 in Belgrade in summer. A part of a second has no zeros at its end, unlike in
 * the entry itself: "08:00:00.75Z" (live-same-second.json rows 72 to 108).
 */
function offsetStamp(instant, timeZone) {
    const minutes = zoneOffsetMs(instant, timeZone) / 60_000, part = (value) => String(Math.trunc(Math.abs(value))).padStart(2, "0");
    const offset = minutes === 0 ? "Z" : (minutes < 0 ? "-" : "+") + part(minutes / 60) + ":" + part(minutes % 60);
    return localTime(instant, timeZone) + new Date(instant).toISOString().slice(19, -1).replace(/\.?0+$/, "") + offset;
}

/** The time of a report row: its rounded span in the request's time zone, and the unrounded span on the clock of its own. */
export function rowInterval({ start, end, seconds, zone }, timeZone) {
    return { start: offsetStamp(start, timeZone), end: offsetStamp(start + seconds * 1000, timeZone), duration: seconds, ...(text(zone) && {
        timeZone: zone, offStart: zoneOffsetMs(start, zone) / 1000, offEnd: zoneOffsetMs(end, zone) / 1000,
        zonedStart: localTime(start, zone), zonedEnd: localTime(end, zone) }) };
}

/** The calendar date of an instant in a time zone. */
export const localDate = (instant, zone) => localTime(instant, zone).slice(0, 10);
