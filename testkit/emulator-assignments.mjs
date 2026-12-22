import { isDeepStrictEqual as equal } from "node:util";
import { administers, mayManage, planners, sharesSchedule } from "./emulator-controls.mjs";
import { onWeekdays } from "./emulator-member-profiles.mjs";
import { inCalendar, membershipState, rateAmounts } from "./emulator-people-rules.mjs";
import { outside, plain, stamp, text, unaccepted } from "./emulator-values.mjs";

const period = { start: "2099-06-15T00:00:00Z", end: "2099-06-17T00:00:00Z" };
const single = { seriesUpdateOption: "THIS_ONE" };
const repeat = { repeat: false, weeks: 1 };
const table = "seed.assignments";
/** Says that the body differs from the recorded body `want`. Names the first field that differs, and its recorded value or the recorded fields. */
function differs(body, want) {
    const field = Object.keys({ ...want, ...body }).find(name => !equal(body?.[name], want[name]));
    if (field !== undefined && field in want) {
        return outside("The one recorded body of this request has " + field + " " + JSON.stringify(want[field]) + ".", "body." + field);
    }
    return outside("The body differs from the one recorded body of this request.", field === undefined ? "body" : "body." + field,
        Object.keys(want).map(name => "body." + name));
}

function draft(row, project) {
    return row && text(row.id) && text(row.userId) && text(row.projectId) &&
        project?.public === true && project.archived === false && !project.template &&
        row.published === false && row.recurring === null && row.taskId === null &&
        equal(row.period, period) && [1, 2].includes(row.hoursPerDay) &&
        row.billable === project?.billable && typeof row.billable === "boolean";
}

export function assignmentFacts(verb, params, query, body, ctx, projectFacts) {
    const { seed, userId } = ctx;
    if (!text(userId)) return outside("This request is recorded only for a caller with a user ID.");
    if (ctx.now !== undefined && !(Date.parse(ctx.now) < Date.parse(period.start))) {
        return outside("The recorded assignment starts at " + period.start + ". The twin answers only when its clock is before that.");
    }
    const create = verb === "createRecurring";
    const row = !create && seed.assignments?.find(item => item.id === params.assignmentId);
    if (!create && !row) return outside("The seed has no assignment with the ID of the path.", "path.assignmentId");
    const projectId = create ? body.projectId : row?.projectId;
    if (!text(projectId)) return outside("The assignment is recorded only with a project ID.", create ? "body.projectId" : table);
    if ((create ? body : row)?.userId !== userId) {
        return outside("The assignment is recorded only with the caller as its user.", create ? "body.userId" : table);
    }
    const project = seed.projects?.find(item => item.id === projectId);
    const facts = projectFacts(project, ctx);
    if (!facts || facts.visibility !== "public" || facts.archived || project.clientId || project.template ||
        typeof project.billable !== "boolean" || !text(project.name)) {
        return outside("The recorded project is a public, active seed project with a name and a billable flag. It has no client " +
            "and is no template.", "seed.projects");
    }
    if (!create && !draft(row, project)) {
        return outside("The recorded seed assignment is an unpublished draft with no task and no recurrence. It has the recorded " +
            "period, hoursPerDay 1 or 2 and the billable flag of its project.", table);
    }
    if (verb === "deleteRecurring") {
        if (!equal(query, single)) {
            return outside("The deletion is recorded only with seriesUpdateOption THIS_ONE as its one query parameter.",
                "query.seriesUpdateOption");
        }
        if (Object.keys(body).length) return outside("This request is recorded only without a body.", "body");
    } else {
        if (Object.keys(query).length) return outside("No recording of this request has a query parameter.", "query." + Object.keys(query)[0]);
        const expected = {
            createRecurring: { ...period, projectId, userId, hoursPerDay: 1, note: project.name, recurringAssignment: repeat },
            updateRecurring: { ...period, ...single, hoursPerDay: 2, note: project.name },
            copy: { ...single, userId },
            changeRecurringPeriod: repeat,
        };
        if (!Object.hasOwn(expected, verb)) return outside("The twin holds no recorded case for this operation.");
        if (!equal(body, expected[verb])) return differs(body, expected[verb]);
        if (verb === "updateRecurring" && row.hoursPerDay !== 1) {
            return outside("The update is recorded only for a seed assignment with hoursPerDay 1.", table);
        }
    }
    return { ...facts, subject: "self", published: false, recurring: false };
}

const only = (value, keys) => plain(value) && Object.keys(value).every(key => keys.includes(key));
const details = ["start", "end", "hoursPerDay", "startTime", "note", "includeNonWorkingDays", "billable", "taskId"];
const fields = { createRecurring: ["userId", "projectId", "recurringAssignment", "published", ...details], updateRecurring: ["seriesUpdateOption", ...details],
    copy: ["userId", "seriesUpdateOption"] };
const week = 7 * 86_400_000;
const span = (row, by = 0) => ({ start: stamp(row.start, by), end: stamp(row.end, by) });
/**
 * Whether the schedule reads a text as a time: it has seconds, and Z or an offset with a colon. The hour 24 is midnight. Clockify refuses a day alone, a time
 * without a zone and a day that no calendar has (live-edges-of-a-period.json rows 57 to 72).
 */
export const isTime = value => inCalendar(value) && /^.{10}T(?:(?:[01]\d|2[0-3])(?::[0-5]\d){2}(?:\.\d{1,9})?|24:00:00)(?:Z|[+-]\d\d:\d\d)$/.test(value);
/** The Saturdays and Sundays of an assignment that does not include days without work. Clockify gives them in no fixed order (live-plan-forms.json rows 152 to 157). */
function weekends({ period: { start, end }, includeNonWorkingDays }) {
    const dates = [];
    if (includeNonWorkingDays !== true) for (let at = Date.parse(start.slice(0, 10)); at <= Date.parse(end); at += week / 7) {
        if ([0, 6].includes(new Date(at).getUTCDay())) dates.push({ date: stamp(at), type: "WEEKEND" });
    }
    return dates;
}
const withWeekends = row => Object.assign(row, { excludeDays: weekends(row) });
const seriesOf = (rows, row) => row.recurring ? rows.filter(item => item.recurring?.seriesId === row.recurring.seriesId) : [row];

/** The rows of the assignment list. A reply to a write shows the same assignment with other fields. */
function listed(row, { projects, clients, tasks, users }) {
    const by = (rows, id) => rows.find(item => item.id === id);
    const project = by(projects, row.projectId), client = by(clients, project?.clientId);
    return { id: row.id, workspaceId: row.workspaceId, userId: row.userId, userName: by(users, row.userId)?.name ?? "",
        projectId: row.projectId, projectName: project?.name ?? "", clientId: client?.id ?? "", clientName: client?.name ?? "",
        projectColor: project?.color ?? "", period: row.period, hoursPerDay: row.hoursPerDay, startTime: row.startTime ?? null,
        note: row.note ?? null, billable: row.billable, taskId: row.taskId, taskName: by(tasks, row.taskId)?.name ?? null,
        projectBillable: project?.billable ?? false, projectArchived: project?.archived === true };
}

/**
 * How often an assignment repeats: the recurring object of each row of the series, or null for one row on its own. Recorded: weeks count only
 * with repeat true, repeat true only with weeks, and occurrences without either.
 */
function recurrence(body = {}) {
    const known = ["repeat", "weeks", "occurrences", "frequency", "interval", "recurringEndType"];
    if (!only(body, known)) return unaccepted("body", body, known);
    const { repeat, weeks, occurrences, frequency = "WEEKLY", interval = 1, recurringEndType = "AFTER_OCCURRENCES" } = body;
    if (recurringEndType !== "AFTER_OCCURRENCES") return outside("No recording ends a series with recurringEndType " + recurringEndType + ".", "body.recurringEndType");
    const count = repeat === true && weeks != null ? weeks : repeat === undefined ? occurrences : undefined;
    if (count == null) return null;
    if (frequency !== "WEEKLY" || interval !== 1 || !Number.isSafeInteger(count) || count < 1) {
        return outside("The twin repeats an assignment only WEEKLY with interval 1, for a whole number of weeks or occurrences from 1.", "body.weeks");
    }
    return { repeat: true, weeks: count, frequency, interval, monthlyRecurringType: null, until: null, occurrences: count };
}

const overlaps = (row, { start, end }) => Date.parse(row.period.end) >= Date.parse(start) && Date.parse(row.period.start) <= Date.parse(end);

/** The names that hold a text. Clockify ignores the letter case and keeps a space at an end. An empty text is in every name. */
export const contains = (name, part) => (name ?? "").toLowerCase().includes(part.toLowerCase());
/** The order of names in the lists of the schedule. */
export const alphabetical = new Intl.Collator("en", { sensitivity: "base" }).compare;

/**
 * The people that the filters of a publication and of the totals of people reach, as a test of a user ID, or undefined for a form without a
 * recording (live-assignment-filters.json rows 85 to 174, live-plan-lists.json rows 53 to 138). A person counts who is in the userFilter or
 * in a group of the userGroupFilter. A filter counts as left out when it is null or names nobody who is there: an empty list, an unknown ID, a group
 * without members (live-plan-forms.json rows 68 to 109). CONTAINS_ONLY reaches everyone, and so does DOES_NOT_CONTAIN for groups. The status of a
 * filter has no effect on an active person.
 */
export function reachedPeople({ userFilter, userGroupFilter }, ctx) {
    const { users, groups } = ctx.state, everyone = () => true, tests = [];
    for (const [at, filter, keys, choices] of [["body.userFilter", userFilter, ["ids", "contains", "status", "sourceType"], ["CONTAINS", "DOES_NOT_CONTAIN", "CONTAINS_ONLY"]],
        ["body.userGroupFilter", userGroupFilter, ["ids", "contains", "status"], ["CONTAINS", "DOES_NOT_CONTAIN"]]]) {
        if (filter == null) continue;
        if (!only(filter, keys)) return unaccepted(at, filter, keys);
        if (!Array.isArray(filter.ids) || !choices.includes(filter.contains) || ![undefined, "ALL", "ACTIVE", "INACTIVE"].includes(filter.status)) {
            return outside("This filter is recorded only with a list ids, contains " + choices.join(", ") + " and status ALL, ACTIVE or INACTIVE.", at);
        }
        const named = filter === userFilter ? users.filter(({ id }) => filter.ids.includes(id)).map(({ id }) => id) :
            groups.filter(({ id }) => filter.ids.includes(id)).flatMap(({ userIds = [] }) => userIds);
        if (![undefined, "ALL"].includes(filter.status) && named.some(id => !users.some(user => user.id === id) || membershipState(id, ctx) !== "ACTIVE")) {
            return outside("The status of a filter is recorded only for active people.", at + ".status");
        }
        if (!named.length) {
            if (filter.contains !== "CONTAINS" && userFilter && userGroupFilter) return outside("A filter that names nobody is recorded beside another one only with CONTAINS.", at + ".contains");
            continue;
        }
        const chosen = filter.contains === "CONTAINS" || (filter === userFilter && filter.contains === "DOES_NOT_CONTAIN");
        tests.push(chosen ? id => named.includes(id) === (filter.contains === "CONTAINS") : everyone);
    }
    return tests.length ? id => tests.some(test => test(id)) : everyone;
}

/** Whether the name of the project or of the person of an assignment holds a text. */
function named(row, part, state) {
    const { projectName, userName } = listed(row, state);
    return contains(projectName, part) || contains(userName, part);
}

/** The assignments that a publication reaches: those in the period, of the people of its filters, whose project or person has the text of `search` in its name. */
function publication(body, ctx) {
    const known = ["start", "end", "notifyUsers", "viewType", "userFilter", "userGroupFilter", "search"], search = body.search ?? "";
    if (!only(body, known)) return unaccepted("body", body, known);
    if (typeof search !== "string") return outside("The search of a publication is recorded only as text, null or left out.", "body.search");
    const { state } = ctx, reached = reachedPeople(body, ctx);
    return reached && state.assignments.filter(row => overlaps(row, body) && reached(row.userId) && named(row, search, state));
}

/**
 * The list of assignments (live-plan-lists.json rows 22 to 44). `name` finds a part of the name of a project or of a person. The list stands by
 * the name of the person if the request names no column. Of equal rows those that begin in the period come first, and then those that began before it
 * (live-edges-of-a-period.json row 132), also when the order is descending. Both stand by the text of their start and of their end, in which 08:00:00.750Z
 * is before 08:00:00Z, and then as they were made (live-time-forms.json rows 112 to 120).
 * `sees` picks the assignments that the role gets.
 */
const sortKeys = { USER: "userName", PROJECT: "projectName", ID: "id" };
function assignmentList({ start, end, name = "", "sort-column": column = "USER", "sort-order": order }, state, sees) {
    const from = stamp(start), place = ({ period }) => [period.start < from ? 1 : 0, period.start, period.end].join(" ");
    const rows = state.assignments.filter(row => overlaps(row, { start, end }) && sees(row) && named(row, name, state))
        .sort((a, b) => place(a) < place(b) ? -1 : place(a) > place(b) ? 1 : 0).map(row => listed(row, state));
    const key = sortKeys[column], turn = order === "DESCENDING" ? -1 : 1;
    return rows.sort((a, b) => turn * alphabetical(a[key], b[key]));
}

/**
 * Prepare an assignment read or write from state. emulator-administration.mjs decides the status of each request: a request that
 * reaches this function names records of the seed, and its caller may see and change them.
 */
export function assignment(input, ctx) {
    const { state, journal, now } = ctx, write = prepared(input, ctx);
    if (typeof write !== "function" || !journal) return write;
    return () => {
        const before = new Map(state.assignments.map(row => [row.id, structuredClone(row)])), answer = write();
        const note = (row, last, kind) => journal.push({ table: "assignments", id: row.id, at: now(), kind, last, rates: rateAmounts(row, ctx),
            // The lists of changes are recorded for these three writes of one draft (live-assignment-changes.json rows 13, 32 and 35).
            single: /^(create|update|delete)Recurring$/.test(input.verb) && [row, last ?? row].every(item => item.recurring === null && item.published === false) });
        for (const row of state.assignments) {
            const last = before.get(row.id);
            before.delete(row.id);
            if (!last) note(row, undefined, "created");
            else if (!equal(last, row) || (input.verb === "updateRecurring" && row.id === input.params.assignmentId)) note(row, last, "updated");
        }
        for (const last of before.values()) note(last, last, "deleted");
        return answer;
    };
}
function prepared({ verb, params, query, body, page, headers }, { state, workspaceId, nextId, userId, role, workspace }) {
    const rows = state.assignments;
    if (fields[verb] && !only(body, fields[verb])) return unaccepted("body", body, fields[verb]);
    if (verb === "list") {
        // A role that reads the list because everyone sees all assignments gets no draft (live-settings-all-assignments.json rows 16 and 22). While everyone
        // plans, a member and a team manager get only the own ones, also those in a project that they do not see (live-settings-everyone-plans.json rows 59 and 101).
        const shared = sharesSchedule(role, workspace.workspaceSettings), alone = !shared && planners.includes(role);
        const all = assignmentList(query, state, row => !(shared || alone) || (row.published !== false && (shared || row.userId === userId)));
        if (alone && rows.some(row => row.published !== false && row.userId !== userId && overlaps(row, query) && mayManage(userId, row.userId, state))) {
            return outside("No recording shows whether a team manager gets the assignments of the own team while everyone plans.", "seed.users");
        }
        const shown = page(all), key = sortKeys[query["sort-column"] ?? "USER"];
        // The last page has the order of the whole list. Before it, equal rows stand in another order on each page (live-assignments-order.json rows 34 to 42).
        if (headers["Last-Page"] === "false" && shown?.some(row => all.some(other => other !== row && alphabetical(other[key], row[key]) === 0))) {
            return outside("Before the last page, Clockify gives equal assignments in an order that no recording explains, so its pages can repeat one and leave " +
                "out another. Sort by ID to get each one once.", "query.sort-column", ["ID"]);
        }
        return shown;
    }
    if (verb === "publish") {
        const drafts = publication(body, { state, workspace });
        // While everyone plans, a team manager gets 200 and the own drafts stay drafts (live-settings-everyone-plans.json rows 96 to 101).
        if (drafts && !administers(role)) return drafts.some(row => row.published === false && row.userId !== userId) ?
            outside("No recording shows whether a team manager publishes the drafts of other people while everyone plans.", "body.userFilter") : () => null;
        return drafts && (() => {
            for (const row of drafts) row.published = true;
            return null;
        });
    }
    /** Whether the twin knows the days without work, which each of these rows leaves out unless it includes them. */
    const datable = (userId, ...included) => included.every(item => item === true) || onWeekdays(userId, { state, workspace }, "An assignment without the days without work is");
    /** Writes the row of each week of a series, or the one row of an assignment that does not repeat. */
    const spread = (row, recurring) => {
        if (!recurring) return [Object.assign(row, { recurring: null })];
        recurring.until = stamp(row.period.start, (recurring.weeks - 1) * week);
        const series = seriesOf(rows, row).filter(item => Date.parse(item.period.start) >= Date.parse(row.period.start));
        return Array.from({ length: recurring.weeks }, (_, index) => {
            const item = series[index] ?? { ...structuredClone(row), id: nextId(), published: false };
            if (!series[index]) rows.push(item);
            return withWeekends(Object.assign(item, { period: span(row.period, index * week), recurring: { ...recurring } }));
        });
    };
    if (verb === "createRecurring") {
        const recurring = recurrence(body.recurringAssignment ?? {});
        if (recurring === undefined || !datable(body.userId, body.includeNonWorkingDays)) return undefined;
        const project = state.projects.find(row => row.id === body.projectId);
        return () => {
            const row = { id: nextId(), workspaceId, userId: body.userId, projectId: body.projectId, period: span(body),
                hoursPerDay: body.hoursPerDay, startTime: body.startTime ?? null, note: body.note ?? null, excludeDays: [],
                includeNonWorkingDays: body.includeNonWorkingDays ?? false, published: false, billable: body.billable ?? project.billable,
                recurring: null, taskId: body.taskId ?? null };
            rows.push(withWeekends(row));
            return spread(row, recurring && { ...recurring, seriesId: nextId() });
        };
    }
    const target = rows.find(row => row.id === params.assignmentId);
    if (!target) return outside("The seed holds no assignment with this ID.", table);
    const { seriesUpdateOption: option } = { ...query, ...body };
    const chosen = option === "ALL" ? seriesOf(rows, target) : option === "THIS_AND_FOLLOWING" ?
        seriesOf(rows, target).filter(row => Date.parse(row.period.start) >= Date.parse(target.period.start)) : [target];
    const series = seriesOf(rows, target), others = series.filter(row => !chosen.includes(row));
    // Recorded: a series that loses rows until one is left stops being a series.
    const leave = () => others.length === 1 && chosen.length && Object.assign(others[0], { recurring: null });
    if (verb === "deleteRecurring") return () => {
        leave();
        return chosen.map(row => rows.splice(rows.indexOf(row), 1)[0]);
    };
    // An update replaces the assignment: a field that the request leaves out returns to its default. The default of billable is the
    // flag of the project (omissions-scheduling-owner.json rows 22 and 23). Only the reply shows hours that
    // the request left out as null; the assignment then holds 0. One row leaves its series, and a row with those after it becomes a new one.
    if (verb === "updateRecurring") {
        const project = state.projects.find(row => row.id === target.projectId);
        if (body.billable == null && !project) return outside("The seed holds no project for this assignment, and the billable flag comes from it.", table);
        // An administrator's update with only the period and the hours takes that flag too (live-assignment-changes.json rows 14 to 22). One with five more fields
        // left it false on a billable project (omissions-scheduling-admin.json rows 22 and 23), and no recording shows which of them decides.
        const recorded = role === "owner" || (role === "admin" && Object.keys(body).toSorted().join() === "end,hoursPerDay,start");
        if (body.billable == null && !recorded && chosen.some(row => row.billable !== project.billable)) {
            return role === "admin" ? outside("Without billable, an administrator's update takes the flag of the project when it sends exactly start, end and hoursPerDay. " +
                "The one recorded update with more fields kept another flag.", "body.billable") :
                outside("No recording shows which flag an update without billable leaves for this role where the assignment and its project have different ones.", "role");
        }
        if (!datable(target.userId, body.includeNonWorkingDays)) return undefined;
        return () => {
            const { start } = target.period, move = row => span(body, Date.parse(row.period.start) - Date.parse(start));
            const recurring = chosen.length === 1 && option !== "ALL" ? null : target.recurring && { ...target.recurring,
                until: move(chosen.at(-1)).start, seriesId: nextId() };
            leave();
            const updated = chosen.map(row => withWeekends(Object.assign(row, {
                period: move(row), hoursPerDay: body.hoursPerDay ?? 0,
                startTime: body.startTime ?? null, note: body.note ?? null, includeNonWorkingDays: body.includeNonWorkingDays ?? false,
                billable: body.billable ?? project.billable, taskId: body.taskId ?? null, recurring: recurring && { ...recurring } })));
            return updated.map(row => ({ ...row, hoursPerDay: body.hoursPerDay ?? null }));
        };
    }
    // The copies of a part of a series are drafts and a series of their own, which counts them (live-plan-forms.json rows 161 and 162, one row each). Only a
    // held-out recording shows it for several rows (live-assignment-filters.json rows 207 to 214).
    if (verb === "copy") {
        if (!datable(body.userId, ...chosen.map(row => row.includeNonWorkingDays))) return undefined;
        return () => {
            const from = chosen.toSorted((a, b) => Date.parse(a.period.start) - Date.parse(b.period.start));
            const recurring = target.recurring && ["THIS_AND_FOLLOWING", "ALL"].includes(option) ? { ...target.recurring, weeks: from.length, occurrences: from.length, until: from.at(-1).period.start, seriesId: nextId() } : null;
            const made = from.map(row => ({ ...structuredClone(row), id: nextId(), userId: body.userId, published: false, recurring: recurring && { ...recurring } }));
            rows.push(...made);
            return made;
        };
    }
    // live-series-update.json: Clockify builds the series again from its first assignment, whichever one the path names (rows 17 to 36). The
    // first one keeps its ID and its days, also when the body has a start and an end (rows 11, 14 and 32) that are no time (live-plan-forms.json rows 163
    // and 164), and the others are new.
    if (verb === "changeRecurringPeriod") {
        // A series of 0 weeks has its first one (live-plan-lists.json row 152).
        const { start, end, ...rule } = body, recurring = recurrence({ ...rule, ...(rule.repeat === true && rule.weeks === 0 && { weeks: 1 }) });
        if (recurring === undefined) return undefined;
        const other = Object.entries({ start, end }).find(([, value]) => value !== undefined && typeof value !== "string");
        if (other) return outside("The " + other[0] + " of this request is recorded only as text.", "body." + other[0]);
        const first = series.toSorted((a, b) => Date.parse(a.period.start) - Date.parse(b.period.start))[0];
        if (!datable(first.userId, first.includeNonWorkingDays)) return undefined;
        return () => {
            for (const row of series) if (row !== first) rows.splice(rows.indexOf(row), 1);
            return spread(first, recurring && { ...recurring, seriesId: nextId() });
        };
    }
    return outside("The twin holds no response for this operation.");
}
