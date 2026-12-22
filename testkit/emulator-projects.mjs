import { administers } from "./emulator-controls.mjs";
import { projectDuration } from "./entry-shapes.mjs";
import { outside } from "./emulator-values.mjs";

const text = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const seconds = duration => {
    const [, hours = 0, minutes = 0, rest = 0] = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(duration ?? "PT0S") ?? [];
    return Number(hours) * 3600 + Number(minutes) * 60 + Number(rest);
};
const columns = { NAME: (a, b) => text(a.name.toLowerCase(), b.name.toLowerCase()), ID: (a, b) => text(a.id, b.id),
    DURATION: (a, b) => seconds(a.duration) - seconds(b.duration) };

/** Sort one list. Rows that compare equal stay in the order of their IDs in both directions. */
function ordered(rows, column, order, compare = columns[column]) {
    const sign = order === "DESCENDING" ? -1 : 1;
    return [...rows].sort((a, b) => sign * compare(a, b) || text(a.id, b.id));
}

/** A task with the total of its completed entries. Without any, a list shows null and a single reply shows PT0S. */
export function taskTotal(row, { view }, inList = false) {
    const duration = projectDuration(row.projectId, view.totals("tasks"), row.id);
    return { ...row, duration: inList && duration === "PT0S" ? null : duration };
}

/** The tasks of one project as a list shows them, the newest first unless the request sorts them. */
export function taskRows(projectId, ctx, query = {}) {
    const rows = ctx.view.read("tasks").filter(task => task.projectId === projectId).map(task => taskTotal(task, ctx, true));
    return ordered(rows, query["sort-column"] ?? "ID", query["sort-order"] ?? "DESCENDING");
}

const many = value => value === undefined ? undefined : [].concat(value);

/** A custom field as one project sees it: the project's own value and status, or else the workspace's. */
function projectField({ id, name, type, status, workspaceDefaultValue, projectDefaultValues }, projectId) {
    const own = projectDefaultValues?.find(item => item.projectId === projectId);
    return { customFieldId: id, name, type, value: own?.value ?? workspaceDefaultValue ?? null, status: own?.status ?? status };
}

/**
 * One project as a request with hydrated=true shows it (spec/evidence/recordings/probe-project-lists.json, rows 31, 48 and 50,
 * probe-project-records.json, rows 9 to 11 and 33). A read shows the time-entry fields unless it asks for the user fields; a
 * list shows both.
 */
export function hydratedProject({ clientName, estimateReset, ...row }, ctx, entityType) {
    const { state, workspace } = ctx;
    const client = state.clients.find(item => item.id === row.clientId) ?? null;
    const currency = workspace.currencies?.find(item => item.id === client?.currencyId) ?? workspace.currencies?.find(item => item.isDefault);
    const expenses = (state.expenses ?? []).filter(expense => expense.projectId === row.id).map(expense => ({ id: expense.id,
        workspaceId: expense.workspaceId, userId: expense.userId, date: expense.date, projectId: row.id, taskId: expense.taskId ?? null,
        categoryId: expense.categoryId, notes: expense.notes ?? null, quantity: expense.quantity, billable: expense.billable,
        fileId: expense.fileId ?? null, fileUrl: expense.fileUrl ?? "", total: expense.total, locked: expense.locked ?? false }));
    return { ...row, client, tasks: ordered(taskRows(row.id, ctx), "ID").map(task => ({ ...task, favorite: false })),
        customFields: state.customFields.filter(field => entityType === undefined || field.entityType === entityType).map(field => projectField(field, row.id)),
        ...(currency && { currency: { id: currency.id, code: currency.code } }), expenses, favorite: false };
}

/**
 * The projects that the caller sees, by the client and user filters of the request and in its order. Names order them by
 * default. Clockify accepts `access` and lists every project whatever it says (probe-project-lists.json, rows 27, 28 and 47).
 */
export function projectRows(rows, query, ctx) {
    const { state, role, userId } = ctx;
    if (!administers(role)) rows = rows.filter(project => project.public ||
        project.memberships?.some(row => row.userId === userId && row.membershipStatus === "ACTIVE"));
    const clients = many(query.clients), users = many(query.users), status = query["client-status"] ?? "ALL";
    if (clients) rows = rows.filter(row => clients.includes(row.clientId) === (query["contains-client"] !== "false"));
    if (users) rows = rows.filter(row => Boolean(row.memberships?.some(item => users.includes(item.userId))) === (query["contains-user"] !== "false"));
    if (status !== "ALL") rows = rows.filter(row =>
        state.clients.find(client => client.id === row.clientId)?.archived === (status === "ARCHIVED"));
    const column = query["sort-column"] ?? "NAME", clientName = row => state.clients.find(client => client.id === row.clientId)?.name ?? "";
    if (["NAME", "BUDGET"].includes(column) && rows.some(row => typeof row.name !== "string")) return outside(
        "The twin orders projects by name only when each seeded project holds its name.", "seed.projects");
    if (column === "BUDGET") rows = ordered(rows, "NAME"); // Clockify accepts BUDGET and lists by name, in both directions.
    else rows = ordered(rows, column, query["sort-order"], column === "CLIENT_NAME" ? (a, b) => text(clientName(a), clientName(b)) : undefined);
    if (query.hydrated !== "true") return rows;
    return rows.map(row => hydratedProject(row, ctx));
}

/**
 * A new project from a template (probe-project-records.json, rows 23 to 30): it has the template's budget, tasks, all of them
 * ACTIVE, and field values, and only the client and color of the request.
 */
export function copiedProject(template, body, ctx) {
    const { state, workspace, workspaceId, userId, nextId, view } = ctx;
    const isPublic = body.isPublic ?? (workspace.workspaceSettings.isProjectPublicByDefault === template.public ? template.public : undefined);
    if (isPublic === undefined) return outside("No recording copies a template without isPublic when the workspace makes projects " +
        (template.public ? "private." : "public or does not say."), "body.isPublic");
    const currency = workspace.currencies?.find(row => row.isDefault)?.code;
    if (!currency) return outside("The workspace has no default currency.");
    const blank = { hourlyRate: null, costRate: null };
    const memberships = template.memberships.map(({ userId: member, membershipStatus }) => ({ userId: member, membershipStatus, ...blank }));
    if (!memberships.some(row => row.userId === userId)) memberships.push({ userId, membershipStatus: "ACTIVE", ...blank });
    return () => {
        const project = { name: body.name, workspaceId, archived: false, public: isPublic, memberships,
            hourlyRate: { amount: 0, currency }, costRate: null, template: false, billable: template.billable, clientId: body.clientId ?? "",
            ...(body.color && { color: body.color }), ...(template.budgetEstimate && { budgetEstimate: template.budgetEstimate }),
            id: nextId(), duration: "PT0S" };
        view.write("projects", project.id, project);
        for (const { id, ...task } of state.tasks.filter(row => row.projectId === template.id)) {
            const copy = { ...task, ...blank, id: nextId(), projectId: project.id, status: "ACTIVE" };
            view.write("tasks", copy.id, copy);
        }
        for (const field of state.customFields) {
            const own = field.projectDefaultValues?.find(item => item.projectId === template.id);
            if (own) field.projectDefaultValues = [...field.projectDefaultValues, { ...own, projectId: project.id }];
        }
        return project;
    };
}
