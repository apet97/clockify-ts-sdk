// The assignment controls use a single unpublished, self-assigned draft
// on an active public project. A repeating series has different semantics.
import { isDeepStrictEqual as equal } from "node:util";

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
const scan = { start: "2099-06-12T00:00:00Z", end: "2099-06-21T00:00:00Z", ...first };
const empty = { start: "2099-07-10T00:00:00Z", end: "2099-07-19T00:00:00Z", ...first };

// A GET has a smaller projection than a draft write. The list only
// confirms the fields shown here. No client ID is available in the ledger.
function listed({ id, workspaceId, userId, projectId, taskId, billable, hoursPerDay, period }) {
    return { id, workspaceId, userId, projectId, taskId, billable, hoursPerDay, period };
}

export function assignment({ verb, params, query, body, page }, { state, workspaceId, role, nextId }) {
    const rows = state.assignments;
    const project = id => state.projects.find(record => record.id === id);
    if (verb === "list") {
        if (role !== "owner" || rows.length > 2 ||
            rows.some(item => !draft(item, project(item.projectId)))) return;
        if (equal(query, scan)) return page(rows.map(listed));
        if (equal(query, empty) && !rows.length) return page([]);
        return;
    }
    // Only the active owner self draft was successfully changed. Keep
    // owner setup of someone else's draft outside the simulated workflow.
    if (role !== "owner") return;
    if (verb === "createRecurring") {
        if (rows.length) return;
        return () => {
            const { userId, projectId, hoursPerDay } = body;
            const item = { id: nextId(), workspaceId, projectId, userId, taskId: null, hoursPerDay,
                period: { ...period }, billable: project(projectId).billable, published: false, recurring: null };
            rows.push(item);
            return [item];
        };
    }
    const index = rows.findIndex(item => item.id === params.assignmentId);
    const target = rows[index];
    if (!target) return;
    if (verb === "deleteRecurring") return () => rows.splice(index, 1);
    if (rows.length !== 1) return;
    if (verb === "updateRecurring") return () => {
        target.hoursPerDay = body.hoursPerDay;
        return [target];
    };
    if (target.hoursPerDay !== 2) return;
    if (verb === "copy") return () => {
        const item = { ...target, id: nextId() };
        rows.push(item);
        return [item];
    };
    if (verb === "changeRecurringPeriod") return [target];
}
