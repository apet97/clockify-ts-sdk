import { administers, rosterAssignment } from "./emulator-controls.mjs";

const set = "projects.setMembers";
const replace = "projects.updateMemberships";
const toggle = "projects.updateTemplate";
const list = "templateDeprecated.getTemplates";
const methods = { [set]: "POST", [replace]: "PATCH", [toggle]: "PATCH", [list]: "GET" };
const empty = rows => Array.isArray(rows) && rows.length === 0;
const text = value => typeof value === "string" && Boolean(value.trim()) && value !== "redacted";
const only = (record, keys) => record !== null && typeof record === "object" && !Array.isArray(record) &&
    Object.keys(record).every(key => keys.includes(key));
const zeroRate = rate => only(rate, ["amount", "currency"]) && rate.amount === 0 && rate.currency === "USD";

function one(rows, id) {
    if (!Array.isArray(rows) || !text(id)) return;
    const matches = rows.filter(row => row?.id === id);
    if (matches.length === 1) return matches[0];
}

export function projectRateView(row, ctx) {
    if (!row || administers(ctx.role)) return row;
    // Under model decisions a non-admin who may not see billable rates sees no rates at all, as on the
    // workspace's member list: the project's and every member's rates read null.
    if (ctx.environment?.decisions === "model" && ctx.workspace?.workspaceSettings?.onlyAdminsSeeBillableRates === true) {
        const blank = { hourlyRate: null, costRate: null };
        return { ...row, ...("hourlyRate" in row && { hourlyRate: null }), ...("costRate" in row && { costRate: null }),
            ...(Array.isArray(row.memberships) && { memberships: row.memberships.map(member => ({ ...member, ...blank })) }) };
    }
    if (row.costRate != null || (row.memberships != null && (!Array.isArray(row.memberships) ||
        row.memberships.some(member => member?.costRate != null || member?.hourlyRate != null)))) return;
    if (row.hourlyRate == null) return row;
    const hidden = ctx.workspace?.workspaceSettings?.onlyAdminsSeeBillableRates;
    if (typeof hidden !== "boolean" || !zeroRate(row.hourlyRate)) return;
    // Hidden rates are hidden on every project the caller sees. A shown zero rate is recorded on public, active ones only.
    if (hidden) return { ...row, hourlyRate: null };
    if (row.public !== true || row.archived !== false) return;
    return row;
}

function freshProject(seed, { workspaceId, projectId }) {
    const project = one(seed.projects, projectId);
    if (!only(project, ["id", "workspaceId", "name", "archived", "public", "billable", "clientId", "duration",
        "template", "memberships", "hourlyRate", "costRate", "color"]) ||
        project.workspaceId !== workspaceId || !text(project.name) || project.public !== true || project.archived !== false ||
        typeof project.template !== "boolean" || typeof project.billable !== "boolean" || project.duration !== "PT0S" ||
        ![undefined, ""].includes(project.clientId) || (project.color !== undefined && !text(project.color)) ||
        project.costRate != null || (project.hourlyRate !== undefined && !zeroRate(project.hourlyRate)) ||
        !Array.isArray(project.memberships) || project.memberships.length !== 1) return;
    const [owner] = project.memberships;
    if (!only(owner, ["userId", "targetId", "membershipStatus", "membershipType", "hourlyRate", "costRate"]) ||
        owner.membershipStatus !== "ACTIVE" || owner.costRate != null || owner.hourlyRate != null ||
        (owner.membershipType !== undefined && owner.membershipType !== "PROJECT") ||
        (owner.targetId !== undefined && owner.targetId !== projectId) ||
        !administers(rosterAssignment(seed.users, owner.userId, workspaceId)?.role)) return;
    for (const rows of [seed.tasks, seed.entries, seed.expenses ?? [], seed.assignments ?? []]) {
        if (!Array.isArray(rows) || rows.some(item => item?.projectId === projectId || item?.project?.id === projectId)) return;
    }
    return project;
}

function emptyGroup(action, body, seed, workspaceId) {
    if (action === set) {
        if (!only(body, ["remove", "userIds", "userGroups"]) || body.remove !== false || !empty(body.userIds)) return;
    } else if (!only(body, ["memberships", "userGroups"]) || !empty(body.memberships)) return;
    const target = body.userGroups;
    if (!only(target, ["contains", "status", "ids"]) || target.contains !== "CONTAINS" ||
        target.status !== "ACTIVE" || !Array.isArray(target.ids) || target.ids.length !== 1) return;
    const [id] = target.ids;
    const group = one(seed.groups, id);
    if (group?.workspaceId !== workspaceId || !text(group.name) || !empty(group.userIds) || !empty(group.teamManagers) ||
        seed.users.some(user => user?.id === id) || seed.projects.some(project => project?.id === id ||
            (Array.isArray(project?.memberships) && project.memberships.some(member => member?.userId === id)))) return;
    return group;
}

function control(action, params, request, { workspaceId, userId, role, seed }) {
    const { method, path, query = {}, body } = request;
    const { workspaceId: workspace, projectId } = params;
    if (!Object.hasOwn(methods, action) || method !== methods[action] || !text(workspace) || !text(userId) ||
        (workspaceId !== undefined && workspace !== workspaceId) || !Array.isArray(seed?.users) ||
        !role || rosterAssignment(seed.users, userId, workspace)?.role !== role) return;
    const expected = "/workspaces/" + workspace + (action === list ? "/templates" :
        "/projects/" + projectId + (action === toggle ? "/template" : "/memberships"));
    if (path !== expected && path !== "/api/v1" + expected) return;
    if (action === list) {
        if (body !== undefined || (seed.templates !== undefined && !empty(seed.templates)) || !(only(query, []) ||
            (only(query, ["name", "page-size"]) && text(query.name) && query["page-size"] === "1"))) return;
        return { templates: seed.templates };
    }
    if (!only(query, [])) return;
    const project = freshProject(seed, params);
    if (!project) return;
    if (action === toggle) {
        if (only(body, ["isTemplate"]) && body.isTemplate === !project.template) return { project };
        return;
    }
    if (project.template) return;
    const group = emptyGroup(action, body, seed, workspace);
    if (group) return { project, group };
}

export function projectControlFacts(action, params, request, ctx, facts) {
    const result = control(action, params, request, ctx);
    if (!result) return;
    if (action === list) return {};
    if (facts?.visibility !== "public" || facts.archived !== false || facts.managed !== administers(ctx.role)) return;
    return action === toggle ? { ...facts, template: result.project.template } : { ...facts, empty: true };
}

export function projectControl(action, params, request, ctx) {
    const result = control(action, params, request, { ...ctx, seed: ctx.state });
    if (!result) return;
    if (action === list) return empty(result.templates) ? [] : undefined;
    const { project, group } = result;
    const updated = { ...project };
    if (action === toggle) {
        updated.template = request.body.isTemplate;
    } else {
        if (!administers(ctx.role)) return;
        const [owner] = project.memberships;
        const link = { userId: group.id, membershipStatus: "ACTIVE",
            ...(owner.costRate === null && { costRate: null }), ...(owner.hourlyRate === null && { hourlyRate: null }) };
        updated.memberships = action === set ? [owner, link] : [link];
    }
    let response = projectRateView(updated, ctx);
    if (!response) return;
    if (ctx.role === "member") {
        const hidden = ctx.workspace?.workspaceSettings?.onlyAdminsSeeProjectStatus;
        if (typeof hidden !== "boolean") return;
        if (hidden) response = { ...response, duration: null };
    }
    return () => {
        ctx.view.write("projects", project.id, updated);
        return response;
    };
}
