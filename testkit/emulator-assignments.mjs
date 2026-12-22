import { isDeepStrictEqual as equal } from "node:util";
import { instant, outside, plain, text, unaccepted } from "./emulator-values.mjs";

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
const fields = { createRecurring: ["userId", "projectId", "recurringAssignment", ...details], updateRecurring: ["seriesUpdateOption", ...details],
    copy: ["userId", "seriesUpdateOption"] };
const week = 7 * 86_400_000;
const stamp = time => new Date(time).toISOString().replace(".000Z", "Z");
const later = (date, by) => stamp(Date.parse(date) + by);
const span = (row, by) => ({ start: later(row.start, by), end: later(row.end, by) });
/** The Saturdays and Sundays of an assignment that does not include days without work. */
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
const active = (user, workspaceId) => (user?.memberships?.find(row => row.membershipType === "WORKSPACE" && row.targetId === workspaceId)?.membershipStatus ??
    user?.status) === "ACTIVE";

/**
 * The assignments that a publication reaches. live-scheduling-publish.json shows the period alone (row 55), the people of a userFilter
 * (row 6) or everyone else (row 15), everyone for a filter without a person (rows 23 and 31), and a search for the name of a project (row 39).
 */
function publication(body, { assignments, projects, users }, workspaceId) {
    const known = ["start", "end", "notifyUsers", "viewType", "userFilter", "search"];
    if (!only(body, known)) return unaccepted("body", body, known);
    const inPeriod = assignments.filter(row => overlaps(row, body)), { userFilter: people, search } = body;
    if (people !== undefined && search !== undefined) return outside("A publication is recorded with a userFilter or with a search, not with both.", "body.search");
    if (people !== undefined) {
        if (!plain(people) || !Array.isArray(people.ids) || !["CONTAINS", "DOES_NOT_CONTAIN"].includes(people.contains) || !["ALL", "ACTIVE"].includes(people.status)) {
            return outside("The userFilter of a publication is recorded only with a list ids, contains CONTAINS or DOES_NOT_CONTAIN and status ALL or ACTIVE.", "body.userFilter");
        }
        if (people.status === "ACTIVE" && !inPeriod.every(row => active(users.find(user => user.id === row.userId), workspaceId))) {
            return outside("The status ACTIVE of a userFilter is recorded only when everyone with an assignment in the period is active.", "body.userFilter.status");
        }
        return people.ids.length ? inPeriod.filter(row => people.ids.includes(row.userId) === (people.contains === "CONTAINS")) : inPeriod;
    }
    if (search === undefined) return inPeriod;
    const named = projects.filter(project => project.name.includes(search));
    if (named.length !== 1 || named[0].name !== search) return outside("The search of a publication is recorded only with the whole name of one project.", "body.search");
    return inPeriod.filter(row => row.projectId === named[0].id);
}

/**
 * Prepare an assignment read or write from state. emulator-administration.mjs decides the status of each request: a request that
 * reaches this function names records of the seed, and its caller may see and change them.
 */
export function assignment({ verb, params, query, body, page }, { state, workspaceId, nextId }) {
    const rows = state.assignments;
    if (fields[verb] && !only(body, fields[verb])) return unaccepted("body", body, fields[verb]);
    if (verb === "list") return page(rows.filter(row => overlaps(row, query)).map(row => listed(row, state)));
    if (verb === "publish") {
        const drafts = publication(body, state, workspaceId);
        return drafts && (() => {
            for (const row of drafts) row.published = true;
            return null;
        });
    }
    /** Writes the row of each week of a series, or the one row of an assignment that does not repeat. */
    const spread = (row, recurring) => {
        if (!recurring) return [Object.assign(row, { recurring: null })];
        recurring.until = later(row.period.start, (recurring.weeks - 1) * week);
        const series = seriesOf(rows, row).filter(item => Date.parse(item.period.start) >= Date.parse(row.period.start));
        return Array.from({ length: recurring.weeks }, (_, index) => {
            const item = series[index] ?? { ...structuredClone(row), id: nextId() };
            if (!series[index]) rows.push(item);
            return withWeekends(Object.assign(item, { period: span(row.period, index * week), recurring: { ...recurring } }));
        });
    };
    if (verb === "createRecurring") {
        const recurring = recurrence(body.recurringAssignment ?? {});
        if (recurring === undefined) return undefined;
        const project = state.projects.find(row => row.id === body.projectId);
        return () => {
            const row = { id: nextId(), workspaceId, userId: body.userId, projectId: body.projectId, period: { start: body.start, end: body.end },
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
        if (option === "THIS_AND_FOLLOWING" && others.length > 1) {
            return outside("No recording updates THIS_AND_FOLLOWING from a later row than the second of a series.", "body.seriesUpdateOption");
        }
        const project = state.projects.find(row => row.id === target.projectId);
        if (body.billable === undefined && !project) return outside("The seed holds no project for this assignment, and the billable flag comes from it.", table);
        return () => {
            const { start } = target.period, move = row => span(body, Date.parse(row.period.start) - Date.parse(start));
            const recurring = chosen.length === 1 && option !== "ALL" ? null : target.recurring && { ...target.recurring,
                until: move(chosen.at(-1)).start, ...(others.length && { seriesId: nextId() }) };
            leave();
            const updated = chosen.map(row => withWeekends(Object.assign(row, {
                period: move(row), hoursPerDay: body.hoursPerDay ?? 0,
                startTime: body.startTime ?? null, note: body.note ?? null, includeNonWorkingDays: body.includeNonWorkingDays ?? false,
                billable: body.billable ?? project.billable, taskId: body.taskId ?? null, recurring: recurring && { ...recurring } })));
            return updated.map(row => ({ ...row, hoursPerDay: body.hoursPerDay ?? null }));
        };
    }
    if (verb === "copy") return () => {
        const row = { ...structuredClone(target), id: nextId(), userId: body.userId, published: false, recurring: null };
        rows.push(row);
        return [row];
    };
    // live-series-update.json: Clockify builds the series again from its first assignment, whichever one the path names (rows 17 to 36). The
    // first one keeps its ID and its days, also when the body has a start and an end (rows 11, 14 and 32), and the others are new.
    if (verb === "changeRecurringPeriod") {
        const { start, end, ...rule } = body, recurring = recurrence(rule);
        if (recurring === undefined) return undefined;
        const undated = Object.entries({ start, end }).find(([, value]) => value !== undefined && !instant(value));
        if (undated) return outside("The " + undated[0] + " of this request is recorded only as an instant.", "body." + undated[0]);
        const first = series.toSorted((a, b) => Date.parse(a.period.start) - Date.parse(b.period.start))[0];
        return () => {
            for (const row of series) if (row !== first) rows.splice(rows.indexOf(row), 1);
            return spread(first, recurring && { ...recurring, seriesId: nextId() });
        };
    }
    return outside("The twin holds no response for this operation.");
}
