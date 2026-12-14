// The deprecated templates resource is separate from project templates. No assignments or time-entry writes.
import { setTimeout as wait } from "node:timers/promises";
import { pathToFileURL } from "node:url";

import { parseId } from "@apet97/clockify115-sdk/domain";
import { operations } from "@apet97/clockify115-sdk/operations";
import { looksLikeClockifyId } from "@apet97/clockify115-sdk/resolve";

import { failRun, roleNames, runElevation } from "./elevation.mjs";

const expectedRole = { owner: "WORKSPACE_OWN", team_manager: "TEAM_MANAGER", project_manager: "PROJECT_MANAGER" };
const valid = (id) => typeof id === "string" && id.length === 24 && looksLikeClockifyId(id);
const empty = (items) => Array.isArray(items) && items.length === 0;

// Keep evidence of empty collections without adding any entry details.
function retainEmpty(record, projected) {
    for (const key of ["projectsAndTasks", "entries"]) {
        if (empty(record[key]) && projected) projected[key] = [];
    }
}

async function withProject(ctx, owner, ownerId, run) {
    const { workspaceId, prefix, mark, last } = ctx;
    const name = prefix + "source";
    async function absent(deletedId) {
        mark("template-project-absence");
        for (const archived of [false, true]) {
            const read = () => owner.projects.list({ name, archived, "page-size": 1 });
            let matches = await read();
            // After a confirmed DELETE the just-archived fixture can still appear
            // once. Only recheck that exact single result, never repeat the write.
            if (deletedId && archived && last().lastPage === true && Array.isArray(matches) && matches.length === 1 &&
                matches[0]?.id === deletedId && matches[0].workspaceId === workspaceId &&
                matches[0].name === name && matches[0].archived === true) {
                await wait(1000);
                matches = await read();
            }
            if (!empty(matches) || last().lastPage === false) throw new Error("template_project_present");
        }
    }
    await absent();
    mark("template-project-create");
    const created = await owner.projects.create({ name, isPublic: true });
    const projectId = created?.id;
    if (!valid(projectId) || created.workspaceId !== workspaceId || created.name !== name) {
        throw new Error("unverified_template_project");
    }
    const ref = { projectId };
    async function checkProject() {
        mark("template-project-check");
        const project = await owner.projects.get(ref);
        if (project?.id !== projectId || project.name !== name || project.workspaceId !== workspaceId ||
            project.template !== false || project.archived !== false || project.public !== true ||
            project.duration !== "PT0S" || project.clientId || project.tasks?.length ||
            !Array.isArray(project.memberships) || project.memberships.some((member) =>
                member.userId !== ownerId || member.membershipStatus !== "ACTIVE" ||
                (member.targetId && member.targetId !== projectId))) throw new Error("unexpected_template_project");
        for (const active of [true, false]) {
            const tasks = await owner.tasks.list({ projectId, "is-active": active, "page-size": 1 });
            if (!empty(tasks) || last().lastPage === false) throw new Error("template_project_has_tasks");
        }
    }
    await checkProject();
    const result = await run(projectId);
    // Never archive a project with an unconfirmed template or unrelated work attached.
    await checkProject();
    mark("template-project-cleanup");
    const archived = await owner.projects.update({ ...ref, name, archived: true });
    if (archived?.id !== projectId || archived.name !== name || archived.workspaceId !== workspaceId ||
        archived.archived !== true) throw new Error("template_project_archive_unconfirmed");
    await owner.projects.delete(ref);
    await absent(projectId);
    return result;
}

export async function probeTemplates(ctx, mode, actors = roleNames) {
    const { clients, workspaceId, prefix, mark, last } = ctx;
    if (mode !== undefined && mode !== "--project") throw new Error("invalid_template_mode");
    if (!Array.isArray(actors) || !actors.length || new Set(actors).size !== actors.length ||
        actors.some((role) => !roleNames.includes(role))) throw new Error("invalid_template_actors");
    if (!/^zz-sdk-test-\d{17}-$/.test(prefix) || !valid(workspaceId)) throw new Error("invalid_template_scope");
    const owner = clients.owner.workspace(workspaceId);
    mark("template-roster");
    const roster = await owner.users.list({ "include-roles": true, "page-size": 200 });
    if (!Array.isArray(roster) || last().lastPage === false) throw new Error("incomplete_roster");
    let result;
    if (mode === "--project") {
        const owners = roster.filter((user) => user.roles?.some((r) => r.role === "WORKSPACE_OWN"));
        if (owners.length !== 1 || !valid(owners[0].id)) throw new Error("unverified_project_owner");
        result = await withProject(ctx, owner, owners[0].id, (projectId) => observe(ctx, roster, actors, projectId));
    } else result = await observe(ctx, roster, actors);
    // Only promote verified cases once the templates and any shared project are confirmed absent.
    for (const row of result.observations) row.case = "probe";
    console.info("Template observations", result.counts);
    return result.counts;
}

async function observe({ clients, workspaceId, prefix, mark, calls, last }, roster, roles, projectId) {
    const issued = new Set(), actors = new Set();
    const entity = projectId ? { empty: false, project: true, visibility: "public", archived: false } : { empty: true };
    const observations = [];
    const counts = { probes: 0, accepted: 0, forbidden: 0, other: 0, removed: 0 };

    for (const role of roles) {
        const templates = clients[role].workspace(workspaceId).templateDeprecated;
        const name = prefix + role.replace("_", "-");
        const renamed = name + "-edit";
        const rows = [];
        async function absent() {
            mark("template-absence");
            const records = await templates.getTemplates({ name, "page-size": 1 });
            if (!empty(records) || last().lastPage === false) throw new Error("template_absence_unconfirmed");
        }
        async function attempt(method, request) {
            const before = calls();
            mark("template-attempt", { entity });
            let data, failure;
            try {
                data = await templates[method](request);
            } catch (error) {
                if (![400, 403, 404, 409, 422].includes(error?.statusCode)) throw error;
                failure = error;
            }
            const row = last();
            if (calls() !== before + 1 || row.role !== role || row.operationId !== operations().get("templateDeprecated." + method).operationId ||
                (failure ? row.status !== failure.statusCode : !(row.status >= 200 && row.status < 300))) {
                throw new Error("operation_mismatch");
            }
            rows.push(row);
            return { ok: !failure, data, row };
        }

        await absent();
        // ProjectTaskTupleRequest requires only projectId. The empty control recorded
        // in capabilities-templates-20261213053519267 received a 400/501 for all four roles.
        const template = { name, projectsAndTasks: projectId ? [{ projectId }] : [] };
        const created = await attempt("createMany", { body: [template] });
        retainEmpty(template, created.row.request.body[0]);
        if (!created.ok) {
            // No returned user ID to verify the actor. Preserve the response without a role prediction.
            await absent();
            counts.other++;
            continue;
        }
        if (!Array.isArray(created.data) || created.data.length !== 1) throw new Error("unexpected_template_count");
        const [record] = created.data;
        const templateId = record?.id;
        if (!valid(templateId) || issued.has(templateId) || templateId === projectId ||
            (record.workspaceId != null && record.workspaceId !== workspaceId) ||
            (record.name != null && record.name !== name)) throw new Error("unverified_created_template");
        issued.add(templateId);
        let userId;

        function check(item, expected, projected) {
            if (item == null) return false;
            const tuples = item.projectsAndTasks;
            const tuple = tuples?.[0];
            const matches = projectId ? Array.isArray(tuples) && tuples.length === 1 &&
                tuple?.projectId === projectId && tuple.taskId == null &&
                Object.keys(tuple).every((key) => ["projectId", "taskId", "type"].includes(key)) : empty(tuples);
            if ((item.id != null && item.id !== templateId) || (item.workspaceId != null && item.workspaceId !== workspaceId) ||
                (item.name != null && item.name !== expected) || (item.userId != null && userId && item.userId !== userId) ||
                (tuples != null && !matches) || ["entries", "timeEntryIds", "userIds", "users", "userGroups"].some((key) =>
                    item[key] != null && !empty(item[key]))) throw new Error("unexpected_template_state");
            if (item.userId != null) {
                const roles = roster.find((user) => user.id === item.userId)?.roles;
                if (!valid(item.userId) || actors.has(item.userId) || !Array.isArray(roles) ||
                    (role === "member" ? roles.length !== 0 : !roles.some((r) => r.role === expectedRole[role]))) {
                    throw new Error("incorrect_role_assignment");
                }
                userId = item.userId;
            }
            retainEmpty(item, projected);
            return matches && item.id === templateId && item.workspaceId === workspaceId &&
                item.name === expected && item.userId === userId && valid(userId);
        }
        // The list may fill in a sparse reply. It never supplies a destructive ID.
        async function confirmListed(expected) {
            mark("template-confirm-list");
            const items = await templates.getTemplates({ name: expected, "page-size": 2 });
            if (!Array.isArray(items) || items.length !== 1 || last().lastPage === false ||
                !check(items[0], expected, last().response[0])) throw new Error("unconfirmed_template_state");
        }
        const createdMatches = check(record, name, created.row.response[0]);
        const ref = { templateId: parseId("template", templateId) };
        const read = await attempt("getTemplate", ref);
        const readMatches = read.ok && check(read.data, name, read.row.response);
        if (!readMatches && !createdMatches) await confirmListed(name);
        let edit;
        if (read.ok) {
            edit = await attempt("update", { ...ref, name: renamed });
            // The generated DTO has optional collections. Require direct confirmation
            // when an edit reply omits the project list, never assume it is empty.
            if (edit.ok && !check(edit.data, renamed, edit.row.response)) {
                mark("template-confirm-edit");
                const current = await templates.getTemplate(ref);
                if (!check(current, renamed, last().response)) await confirmListed(renamed);
            }
        }
        const deleted = await attempt("delete1", ref);
        if (deleted.ok && deleted.data != null) check(deleted.data, edit?.ok ? renamed : name, deleted.row.response);
        await absent();
        if (!deleted.ok) throw new Error("template_delete_unconfirmed");
        actors.add(userId);
        counts.removed++;
        for (const row of rows) {
            observations.push(row);
            counts.probes++;
            if (row.status === 403) counts.forbidden++;
            else if (row.status >= 200 && row.status < 300) counts.accepted++;
            else counts.other++;
        }
    }
    return { observations, counts };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const mode = process.argv[2];
    if (process.argv.length > 3 || (mode !== undefined && mode !== "--project")) throw new Error("invalid_template_mode");
    await runElevation("capabilities", mode ? "templates-project" : "templates", (ctx) => probeTemplates(ctx, mode)).catch(failRun);
}
