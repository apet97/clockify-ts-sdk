// Pass projects-and-clients, tags, tasks in that order. This lane never changes
// the settings or adds anybody to a project, task, group or workspace.
import { pathToFileURL } from "node:url";

import { operations } from "@apet97/clockify115-sdk/operations";

import { confirmSettings, failRun, roleNames, runElevation } from "./elevation.mjs";
import { identify } from "./elevation-entities.mjs";

const fields = ["whoCanCreateProjectsAndClients", "whoCanCreateTags", "whoCanCreateTasks"];
const levels = ["EVERYONE", "ADMINS", "ADMINS_AND_PROJECT_MANAGERS"];
const valid = (values) => Array.isArray(values) && values.length === 3 && values.every((v) => levels.includes(v));
const id = (value) => typeof value === "string" && /^[a-f0-9]{24}$/.test(value);

// The baseline cassette contains string switches. The corrected spec also
// describes { value, creators? }. Selected-user lists are outside this control.
function checkProfile(settings, projected, expected) {
    if (!valid(expected) || settings?.automaticLock !== null || settings.lockTimeEntries !== null ||
        ["forceProjects", "forceTags", "forceTasks"].some((key) => settings[key] !== false)) {
        throw new Error("unexpected_creation_baseline");
    }
    for (const profile of [settings, projected]) {
        const controls = profile?.entityCreationPermissions;
        if (!controls || Object.keys(controls).length !== fields.length) throw new Error("incomplete_permissions");
        for (const [index, key] of fields.entries()) {
            const permission = controls[key];
            if (permission === expected[index]) continue;
            if (permission?.value !== expected[index] ||
                Object.keys(permission).some((k) => k !== "value" && k !== "creators") ||
                ("creators" in permission && (!Array.isArray(permission.creators) || permission.creators.length))) {
                throw new Error("unexpected_creation_permissions");
            }
        }
    }
}

export async function probeCreation(ctx, expected, verify = false, teamManagerCreation) {
    const { clients, workspace, workspaceId, prefix, calls, last, mark } = ctx;
    if (!id(workspaceId) || workspace.id !== workspaceId || !/^zz-sdk-test-\d{17}-$/.test(prefix)) {
        throw new Error("invalid_creation_target");
    }
    const settings = workspace.workspaceSettings;
    checkProfile(settings, last()?.response?.workspaceSettings, expected);
    const owner = clients.owner.workspace(workspaceId);
    const actors = await identify(ctx, owner);
    const issued = new Set();
    const rows = [];
    const counts = { supported: 0, restricted: 0, unknown: 0, mismatches: 0 };
    const label = (role, kind) => prefix + role.replace("_", "-") + "-" + kind;

    function claim(row, name, projectId) {
        if (!id(row?.id) || issued.has(row.id) || row.name !== name || !name.startsWith(prefix) ||
            (projectId ? row.projectId !== projectId || (row.workspaceId !== undefined && row.workspaceId !== workspaceId) ||
                row.status !== "ACTIVE" || row.assigneeIds?.length : row.workspaceId !== workspaceId || row.archived !== false)) {
            throw new Error("unverified_creation");
        }
        issued.add(row.id);
        return row.id;
    }

    async function create(role, resource, input, entity = {}) {
        // The UI has an independent Team manager switch. Record its value
        // explicitly, even when the workspace DTO names only project managers.
        if (teamManagerCreation !== undefined) entity = { ...entity, teamManagerCreation };
        const ws = clients[role].workspace(workspaceId);
        const action = resource + ".create";
        const prediction = verify && ws.can(action, { role, settings, plan: workspace.featureSubscriptionType, entity });
        const before = calls();
        mark("creation-attempt", { entity });
        let data;
        let failed;
        try {
            data = await ws[resource].create(input);
        } catch (error) {
            if (![400, 403, 404, 409, 422].includes(error?.statusCode)) throw error;
            failed = error.statusCode;
        }
        const row = last();
        if (calls() !== before + 1 || row.role !== role || row.operationId !== operations().get(action)?.operationId ||
            (failed ? row.status !== failed : !(row.status >= 200 && row.status < 300))) throw new Error("operation_mismatch");
        const status = !failed ? "supported" : failed === 403 ? "restricted" : "unknown";
        counts[status]++;
        if (verify && prediction.status !== status) counts.mismatches++;
        rows.push(row);
        if (!failed) return claim(data, input.name, input.projectId);
    }

    async function checkProject(projectId, name, role) {
        const row = await owner.projects.get({ projectId });
        const allowed = [actors.get("owner"), actors.get(role)];
        if (!issued.has(projectId) || row?.id !== projectId || row.name !== name || row.workspaceId !== workspaceId ||
            row.archived !== false || row.public !== true || row.clientId || row.tasks?.length || row.template ||
            !Array.isArray(row.memberships) || row.memberships.some((m) => !allowed.includes(m.userId) ||
                m.membershipStatus !== "ACTIVE" || (m.targetId && m.targetId !== projectId))) throw new Error("project_changed");
    }

    async function dropProject(projectId, name, role) {
        mark("creation-cleanup-project");
        await checkProject(projectId, name, role);
        const archived = await owner.projects.update({ projectId, name, isPublic: true, archived: true });
        if (archived?.id !== projectId || archived.workspaceId !== workspaceId || archived.name !== name ||
            archived.archived !== true) throw new Error("archive_unconfirmed");
        await owner.projects.delete({ projectId });
    }

    // Test all task creations before creating any project as a non-owner.
    // Project creators may acquire a project-specific role on their own fixture.
    const target = label("owner", "task-source");
    mark("creation-setup");
    const projectId = claim(await owner.projects.create({ name: target, isPublic: true }), target);
    try {
        await checkProject(projectId, target, "owner");
        for (const role of roleNames) {
            const taskId = await create(role, "tasks", { projectId, name: label(role, "task") },
                { archived: false, visibility: "public", managed: role === "owner" });
            if (taskId) {
                mark("creation-cleanup-task");
                const name = label(role, "task");
                const done = await owner.tasks.update({ projectId, taskId, name, status: "DONE" });
                if (done?.name !== name || done.id !== taskId || done.projectId !== projectId ||
                    done.status !== "DONE" || done.assigneeIds?.length) throw new Error("unconfirmed_completion");
                await owner.tasks.delete({ projectId, taskId });
            }
        }
    } finally {
        mark("creation-check-tasks");
        const tasks = await owner.tasks.list({ projectId, "page-size": 10 });
        if (!Array.isArray(tasks) || tasks.length || last().lastPage === false) throw new Error("tasks_remain");
        await dropProject(projectId, target, "owner");
    }
    for (const role of roleNames) {
        const name = label(role, "client");
        const clientId = await create(role, "clients", { name });
        if (clientId) {
            mark("creation-cleanup-client");
            const archived = await owner.clients.update({ clientId, name, archived: true });
            if (archived?.id !== clientId || archived.workspaceId !== workspaceId || archived.name !== name ||
                archived.archived !== true) throw new Error("archive_unconfirmed");
            await owner.clients.delete({ clientId });
        }
        const tagId = await create(role, "tags", { name: label(role, "tag") });
        if (tagId) {
            mark("creation-cleanup-tag");
            await owner.tags.delete({ tagId });
        }
    }
    for (const role of roleNames) {
        const name = label(role, "project");
        const created = await create(role, "projects", { name, isPublic: true });
        if (created) await dropProject(created, name, role);
    }

    mark("creation-cleanup-check");
    for (const resource of ["projects", "clients", "tags"]) for (const archived of [false, true]) {
        const list = await owner[resource].list({ name: prefix, archived, "page-size": 200 });
        if (!Array.isArray(list) || last().lastPage === false || list.length >= 200 ||
            list.some((item) => issued.has(item.id) || item.name?.startsWith(prefix))) throw new Error("cleanup_unconfirmed");
    }
    mark("creation-settings-check");
    const after = await owner.workspaces.get();
    confirmSettings(ctx, after);
    checkProfile(after.workspaceSettings, last().response?.workspaceSettings, expected);
    for (const row of rows) row.case = "probe";
    if (counts.mismatches) throw new Error("creation_predictions_changed");
    return counts;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const expected = process.argv.slice(2);
    const verify = expected.at(-1) === "--verify";
    if (verify) expected.pop();
    const teamFlag = expected.at(-1);
    const team = ["--team-manager-on", "--team-manager-off"].includes(teamFlag)
        ? expected.pop() === "--team-manager-on" : undefined;
    if (!valid(expected)) failRun(new Error("expected_projects_tags_tasks"));
    else await runElevation(verify ? "capabilities-validation" : "capabilities", "creation", async (ctx) => {
        console.info("Creation observations", await probeCreation(ctx, expected, verify, team));
    }).catch(failRun);
}
