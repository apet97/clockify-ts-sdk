import { isDeepStrictEqual as equal } from "node:util";

const roles = { owner: "WORKSPACE_OWN", team_manager: "TEAM_MANAGER", project_manager: "PROJECT_MANAGER", member: null };
const id = (value) => typeof value === "string" && /^[a-f0-9]{24}$/.test(value);

function settingsSnapshot(settings) {
    const copy = structuredClone(settings);
    for (const list of [copy?.adminOnlyPages, copy?.approvalSettings?.approvalRoles]) {
        if (Array.isArray(list) && list.every((item) => typeof item === "string")) list.sort();
    }
    return copy;
}

// A training batch can seed duplicates, turn on the task requirement,
// measure new entries and then restore the project-only policy. Only use
// that inner panel when its own owner reads and both transitions agree.
function taskPanel(run, row, settings) {
    const { rows } = run;
    const original = rows[0];
    if (original?.case !== "workspace") return;
    if (original.settings === row.settings) return rows;
    const baseline = run.settings?.[original.settings];
    if (baseline?.forceProjects !== true || baseline.forceTasks !== false || baseline.kioskEnabled !== false ||
        !equal(settings, { ...baseline, forceTasks: true })) return;

    function unique(name) {
        const at = rows.findIndex(r => r.case === name);
        return at === rows.findLastIndex(r => r.case === name) ? at : -1;
    }
    const enabled = unique("requirement-enabled");
    const owner = unique("field-roster") - 1;
    const end = unique("field-settings-check");
    const measured = unique("module-measured");
    const restored = unique("module-restored");
    const order = [0, enabled, owner, rows.indexOf(row), end, measured, restored, rows.length - 1];
    if (!order.every((n, i) => i === 0 || n > order[i - 1]) ||
        rows[owner].case !== "probe" || rows.at(-1).case !== "module-final") return;
    const workspaceId = original.response?.id;
    for (const i of [0, enabled, owner, end, measured, restored, rows.length - 1]) {
        const read = rows[i];
        const expected = i >= enabled && i < restored ? row.settings : original.settings;
        if (read.role !== "owner" || read.operationId !== "getWorkspaceInfo" || read.status !== 200 ||
            read.tokenType !== row.tokenType || read.plan !== row.plan || read.settings !== expected ||
            read.response?.id !== workspaceId || read.response.featureSubscriptionType !== row.plan ||
            !equal(settingsSnapshot(read.response.workspaceSettings), settingsSnapshot(run.settings[expected]))) return;
    }
    return rows.slice(owner, end + 1);
}

// elevation-required.mjs measures all four combinations of projectId and
// taskId. The task-only 400 has no named cause. Link it to the successful
// control for the compiler's conflict check without attributing a cause.
export function requiredControl(row, entity, run) {
    if (run?.feature !== "capabilities" || !Array.isArray(run.rows) || row?.case !== "settings-probe" ||
        !Object.hasOwn(roles, row.role) || row.plan !== "TRIAL" || row.tokenType !== "apiKey" || row.region !== "global" ||
        row.observed !== undefined || row.status !== 400 || row.code !== 501 || row.entity?.project !== false ||
        row.entity?.task !== true || !equal(entity, { ...row.entity, mode: "manual" })) return;
    const settings = run.settings?.[row.settings];
    const rows = taskPanel(run, row, settings);
    if (!rows) return;
    const first = rows[0];
    const last = rows.find((r) => r.case === "field-settings-check");
    const workspaceId = first?.response?.id;
    if (!id(workspaceId) || first.settings !== row.settings ||
        !last || rows.indexOf(last) <= rows.indexOf(row) || ![first, last].every((r) =>
            r.role === "owner" && r.operationId === "getWorkspaceInfo" && r.status === 200 &&
            r.response?.id === workspaceId && r.response.featureSubscriptionType === row.plan &&
            equal(r.response.workspaceSettings, run.settings?.[r.settings])) ||
        !equal(settingsSnapshot(settings), settingsSnapshot(last.response.workspaceSettings))) return;
    if (settings?.forceProjects !== true || settings.forceTasks !== true ||
        settings.lockTimeEntries !== null || settings.automaticLock !== null ||
        typeof settings.forceTags !== "boolean" || typeof settings.forceDescription !== "boolean") return;
    const kioskOff = settings.forceTags || settings.forceDescription;
    if (first.observed !== (kioskOff ? "ui-kiosk-off" : undefined)) return;

    const root = "/workspaces/" + workspaceId;
    const setup = (op) => rows.find((r) => r.case === "setup" && r.role === "owner" && r.operationId === op &&
        r.plan === row.plan && r.settings === row.settings && r.method === "POST" && r.status === 201);
    const project = setup("createProject");
    const task = setup("addTaskOnProject");
    const tag = setup("postWorkspacesWorkspaceIdTags");
    const name = project?.response?.name;
    const projectId = project?.response?.id;
    const taskId = task?.response?.id;
    const tagId = tag?.response?.id;
    if (!id(projectId) || !id(taskId) || !/^zz-sdk-test-\d{17}-fields$/.test(name) ||
        !equal(project.request, { path: root + "/projects", query: {}, body: { isPublic: true, name } }) ||
        project.response.workspaceId !== workspaceId || project.response.archived !== false || project.response.public !== true ||
        !equal(task.request, { path: root + "/projects/" + projectId + "/tasks", query: {}, body: { name: name + "-task" } }) ||
        task.response?.projectId !== projectId ||
        task.response.name !== name + "-task" || task.response.status !== "ACTIVE") return;
    if (settings.forceTags && (!id(tagId) || tag.response.workspaceId !== workspaceId ||
        !equal(tag.request, { path: root + "/tags", query: {}, body: { name } }) ||
        tag.response.name !== name || tag.response.archived !== false)) return;
    // Exclude intervening changes to the fixture. The setup phase is followed
    // only by the measured attempts and cleanup of their successful entries.
    const probes = rows.filter((r) => r.case === "settings-probe");
    if (rows.slice(rows.indexOf(probes[0]), rows.indexOf(last)).some((r) => r.case !== "settings-probe" &&
        !(r.case === "cleanup" && r.method === "DELETE" && r.operationId === "deleteWorkspacesWorkspaceIdTimeEntriesTimeEntryId"))) return;

    const { start, end } = row.request?.body ?? {};
    if (Date.parse(end) - Date.parse(start) !== 60_000) return;
    function sample(hasProject, hasTask, observed) {
        const state = {
            subject: "self", approved: false, locked: false, project: hasProject, ...(hasProject && { archived: false }),
            task: hasTask, ...(hasTask && { taskStatus: "ACTIVE" }), ...(kioskOff && { kiosk: false }),
            ...(settings.forceTags && { tag: true }), ...(settings.forceDescription && { description: true }),
        };
        const matches = probes.filter((r) => r.role === row.role && equal(r.entity, state));
        const r = matches[0];
        if (matches.length !== 1 || r.operationId !== "postWorkspacesWorkspaceIdTimeEntries" || r.method !== "POST" ||
            r.settings !== row.settings || r.plan !== row.plan || r.tokenType !== row.tokenType || r.region !== row.region ||
            r.observed !== observed || rows.indexOf(r) >= rows.indexOf(last)) return;
        // The synthetic description ends in a per-attempt counter. All other
        // body fields outside the two links must be identical.
        const body = {
            start, end, description: name + "-" + probes.indexOf(r),
            ...(hasProject && { projectId }), ...(hasTask && { taskId }), ...(settings.forceTags && { tagIds: [tagId] }),
        };
        if (!equal(r.request, { path: root + "/time-entries", query: {}, body })) return;
        if (hasProject && hasTask) return r.status === 201 && r.code === undefined ? r : undefined;
        if (r.status === 400 && r.code === 501 && equal(r.response, { code: 501 })) return r;
    }

    const accepted = sample(true, true);
    if (!accepted || sample(false, true) !== row || !sample(true, false, "required-task") ||
        !sample(false, false, "required-field") || rows.indexOf(accepted) >= rows.indexOf(row) ||
        [project, task, ...(settings.forceTags ? [tag] : [])].some((r) => rows.indexOf(r) >= rows.indexOf(accepted))) return;
    const saved = accepted.response;
    if (!id(saved?.id) || !id(saved.userId) || saved.workspaceId !== workspaceId || saved.approvalRequestId ||
        saved.isLocked !== false || saved.projectId !== projectId || saved.taskId !== taskId ||
        !equal(saved.tagIds, settings.forceTags ? [tagId] : null) || saved.description !== accepted.request.body.description ||
        Date.parse(saved.timeInterval?.start) !== Date.parse(start) || Date.parse(saved.timeInterval?.end) !== Date.parse(end)) return;
    const roster = rows.find((r) => r.case === "field-roster" && r.operationId === "findWorkspaceUsers" &&
        r.role === "owner" && r.status === 200 && r.lastPage === true)?.response;
    if (!Array.isArray(roster)) return;
    const users = roster.filter((u) => u.id === saved.userId);
    const actor = users[0];
    if (users.length !== 1 || actor.status !== "ACTIVE" || !Array.isArray(actor.roles) ||
        (row.role === "member" ? actor.roles.length : !actor.roles.some((r) => r.role === roles[row.role]))) return;
    if (!rows.slice(rows.indexOf(accepted) + 1, rows.indexOf(row)).some((r) => r.case === "cleanup" &&
        r.role === "owner" && r.method === "DELETE" && r.status === 204 &&
        r.request?.path === root + "/time-entries/" + saved.id)) return;
    return { ...accepted.entity, mode: "manual", visibility: "public" };
}
