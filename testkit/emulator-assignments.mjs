import { isDeepStrictEqual as equal } from "node:util";
import { administers } from "./emulator-controls.mjs";

const period = { start: "2099-06-15T00:00:00Z", end: "2099-06-17T00:00:00Z" };
const single = { seriesUpdateOption: "THIS_ONE" };
const repeat = { repeat: false, weeks: 1 };
const text = value => typeof value === "string" && value.trim() !== "";

function draft(row, project) {
    return row && text(row.id) && text(row.userId) && text(row.projectId) &&
        project?.public === true && project.archived === false && !project.template &&
        row.published === false && row.recurring === null && row.taskId === null &&
        equal(row.period, period) && [1, 2].includes(row.hoursPerDay) &&
        row.billable === project?.billable && typeof row.billable === "boolean";
}

export function assignmentFacts(verb, params, query, body, ctx, projectFacts) {
    const { seed, userId } = ctx;
    if (!text(userId) || (ctx.now !== undefined && !(Date.parse(ctx.now) < Date.parse(period.start)))) return;
    const create = verb === "createRecurring";
    const row = !create && seed.assignments?.find(item => item.id === params.assignmentId);
    const projectId = create ? body.projectId : row?.projectId;
    if (!text(projectId) || (create ? body : row)?.userId !== userId) return;
    const project = seed.projects?.find(item => item.id === projectId);
    const facts = projectFacts(project, ctx);
    if (!facts || facts.visibility !== "public" || facts.archived || project.clientId || project.template ||
        typeof project.billable !== "boolean" || !text(project.name)) return;
    if (!create && !draft(row, project)) return;
    if (verb === "deleteRecurring") {
        if (!equal(query, single) || Object.keys(body).length) return;
    } else {
        if (Object.keys(query).length) return;
        const expected = {
            createRecurring: { ...period, projectId, userId, hoursPerDay: 1, note: project.name, recurringAssignment: repeat },
            updateRecurring: { ...period, ...single, hoursPerDay: 2, note: project.name },
            copy: { ...single, userId },
            changeRecurringPeriod: repeat,
        };
        if (!Object.hasOwn(expected, verb) || !equal(body, expected[verb])) return;
        if (verb === "updateRecurring" && row.hoursPerDay !== 1) return;
    }
    return { ...facts, subject: "self", published: false, recurring: false };
}

const first = { page: "1", "page-size": "50" };
const empty = { start: "2099-07-10T00:00:00Z", end: "2099-07-19T00:00:00Z", ...first };

function listed({ id, workspaceId, userId, projectId, taskId, billable, hoursPerDay, period }, project) {
    return { id, workspaceId, userId, projectId, clientId: project?.clientId ?? null, taskId, billable, hoursPerDay, period };
}

const instant = value => typeof value === "string" && Number.isFinite(Date.parse(value));
const overlaps = (row, { start, end }) => (!instant(start) || Date.parse(row.period.end) >= Date.parse(start)) &&
    (!instant(end) || Date.parse(row.period.start) <= Date.parse(end));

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
        if (!instant(query.start) || !instant(query.end)) return;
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
    if (!administers(role)) return;
    if (verb === "createRecurring") {
        const target = project(body.projectId);
        if (!target || typeof body.userId !== "string" || !instant(body.start) || !instant(body.end) ||
            typeof body.hoursPerDay !== "number") return;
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
    if (!target) return;
    if (verb === "deleteRecurring") return () => rows.splice(index, 1);
    if (verb === "updateRecurring") return () => {
        if (typeof body.hoursPerDay === "number") target.hoursPerDay = body.hoursPerDay;
        if (instant(body.start) && instant(body.end)) target.period = { start: body.start, end: body.end };
        return [target];
    };
    if (verb === "copy") {
        if (typeof body.userId !== "string") return;
        return () => {
            const item = { ...structuredClone(target), id: nextId(), userId: body.userId };
            rows.push(item);
            return [item];
        };
    }
    if (verb === "changeRecurringPeriod") return [target];
}
