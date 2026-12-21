import { isDeepStrictEqual as equal } from "node:util";
import { administers } from "./emulator-controls.mjs";
import { instant, outside, text } from "./emulator-values.mjs";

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

const first = { page: "1", "page-size": "50" };
const empty = { start: "2099-07-10T00:00:00Z", end: "2099-07-19T00:00:00Z", ...first };

function listed({ id, workspaceId, userId, projectId, taskId, billable, hoursPerDay, period }, project) {
    return { id, workspaceId, userId, projectId, clientId: project?.clientId ?? null, taskId, billable, hoursPerDay, period };
}

const overlaps = (row, { start, end }) => (!instant(start) || Date.parse(row.period.end) >= Date.parse(start)) &&
    (!instant(end) || Date.parse(row.period.start) <= Date.parse(end));
const range = "The twin answers the list only with a start and an end that are date-times.";
const noAnswer = "The twin holds no response for this operation.";
const typed = (field, kind) => outside("The twin stores an assignment only when " + field + " is " + kind + ".", "body." + field);

/**
 * Prepare an assignment read or write from state. The strict admission still decides which inputs reach here
 * by default; a model decision may admit others, which are answered from the same state.
 */
export function assignment({ verb, params, query, body, page }, { state, workspaceId, role, userId: caller, nextId }) {
    const rows = state.assignments;
    const project = id => state.projects.find(record => record.id === id);
    const visible = () => rows.filter(item => administers(role) || item.userId === caller);
    if (verb === "list") {
        if (equal(query, empty) && !rows.length) return page([]);
        if (!instant(query.start)) return outside(range, "query.start");
        if (!instant(query.end)) return outside(range, "query.end");
        return page(visible().filter(item => overlaps(item, query)).map(item => listed(item, project(item.projectId))));
    }
    if (verb === "listOnProject") {
        return page(visible().filter(item => item.projectId === params.projectId && overlaps(item, query))
            .map(item => listed(item, project(item.projectId))));
    }
    if (verb === "publish") return () => {
        for (const item of visible()) if (overlaps(item, body ?? {})) item.published = true;
        return null;
    };
    if (!administers(role)) return outside("The twin holds no response for this operation to a caller who is not an administrator.", "role");
    if (verb === "createRecurring") {
        const target = project(body.projectId);
        if (!target) return outside("The twin holds no project with this ID.", "body.projectId");
        if (typeof body.userId !== "string") return typed("userId", "text");
        if (!instant(body.start)) return typed("start", "a date-time");
        if (!instant(body.end)) return typed("end", "a date-time");
        if (typeof body.hoursPerDay !== "number") return typed("hoursPerDay", "a number");
        return () => {
            const item = { id: nextId(), workspaceId, projectId: body.projectId, userId: body.userId, taskId: body.taskId ?? null,
                hoursPerDay: body.hoursPerDay, period: { start: body.start, end: body.end },
                billable: target.billable, published: false, recurring: null };
            rows.push(item);
            return [item];
        };
    }
    const index = rows.findIndex(item => item.id === params.assignmentId);
    const target = rows[index];
    if (!target) {
        return params.assignmentId === undefined ? outside(noAnswer) :
            outside("The twin holds no assignment with the ID of the path.", "path.assignmentId");
    }
    if (verb === "deleteRecurring") return () => rows.splice(index, 1);
    if (verb === "updateRecurring") return () => {
        if (typeof body.hoursPerDay === "number") target.hoursPerDay = body.hoursPerDay;
        if (instant(body.start) && instant(body.end)) target.period = { start: body.start, end: body.end };
        return [target];
    };
    if (verb === "copy") {
        if (typeof body.userId !== "string") return typed("userId", "text");
        return () => {
            const item = { ...structuredClone(target), id: nextId(), userId: body.userId };
            rows.push(item);
            return [item];
        };
    }
    if (verb === "changeRecurringPeriod") return [target];
    return outside(noAnswer);
}
