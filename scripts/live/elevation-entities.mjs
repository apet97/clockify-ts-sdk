// The default run compares active and archived public projects. --private selects owner-created
// private projects without adding members. --done isolates the same task operations on DONE tasks.
import { pathToFileURL } from "node:url";

import { clockifyErrorDetail } from "@apet97/clockify115-sdk/errors";
import { operations } from "@apet97/clockify115-sdk/operations";

import { confirmSettings, failRun, roleNames, runElevation } from "./elevation.mjs";

const id = (value) => typeof value === "string" && /^[a-f0-9]{24}$/.test(value);
const assigned = { owner: "WORKSPACE_OWN", project_manager: "PROJECT_MANAGER", team_manager: "TEAM_MANAGER" };

export function checkProject(data, projectId, workspaceId, archived, isPublic) {
    if (!id(projectId) || data?.id !== projectId || data.workspaceId !== workspaceId ||
        data.archived !== archived || data.public !== isPublic) throw new Error("unexpected_project_state");
}

export function checkTask(data, projectId, taskId, status) {
    if (!id(taskId) || data?.id !== taskId || data.projectId !== projectId || data.status !== status) {
        throw new Error("unexpected_task_state");
    }
}

// Only owner-created projects without additional grantees are eligible.
export function ownerOnlyMembership(project, ownerId, actorId) {
    if (!Array.isArray(project.memberships) || project.memberships.some((m) =>
        m.userId !== ownerId || m.membershipStatus !== "ACTIVE" ||
        (m.targetId && m.targetId !== project.id))) throw new Error("unexpected_memberships");
    return project.memberships.some((m) => m.userId === actorId);
}

// Verify each key against the workspace roster, never an account-wide endpoint.
// Delete only the completed identity entry just created by that key.
export async function identify({ clients, workspaceId, prefix, mark }, owner) {
    const actors = new Map();
    mark("entity-roster");
    const users = await owner.users.list({ "include-roles": true, "page-size": 200 });
    for (const role of roleNames) {
        mark("identity-entry");
        const description = prefix + "identity-" + role.replace("_", "-");
        const entry = await clients[role].workspace(workspaceId).timeEntries.create({
            description, start: "2026-12-01T10:00:00Z", end: "2026-12-01T10:01:00Z",
        });
        if (!id(entry?.id) || entry.workspaceId !== workspaceId || entry.description !== description) {
            throw new Error("unverified_identity_entry");
        }
        try {
            const actor = users.find((user) => user.id === entry.userId);
            const roles = actor?.roles?.map((r) => r.role);
            if (!id(actor?.id) || !roles || (role === "member" ? roles.length !== 0 : !roles.includes(assigned[role]))) {
                throw new Error("incorrect_role_assignment");
            }
            actors.set(role, actor.id);
        } finally {
            mark("cleanup");
            await owner.timeEntries.delete({ timeEntryId: entry.id });
        }
    }
    if (new Set(actors.values()).size !== roleNames.length) throw new Error("duplicate_actor");
    return actors;
}

export async function probeEntities(context, { isPublic = true, done = false, entries = false } = {}) {
    const { clients, workspaceId, workspace, prefix, mark, last } = context;
    const settings = workspace.workspaceSettings;
    if (settings.lockTimeEntries || settings.automaticLock || settings.forceProjects || settings.forceTasks || settings.forceTags) {
        throw new Error("unlocked_optional_project_required");
    }
    const owner = clients.owner.workspace(workspaceId);
    const actors = await identify(context, owner);
    const taskStatus = done ? "DONE" : "ACTIVE";
    const visibility = isPublic ? "public" : "private";
    const counts = { probes: 0, accepted: 0, forbidden: 0, other: 0 };
    const created = new Set();
    const observations = [];

    // A fresh project for every role, state and destructive control. No shared project or task
    // can be renamed, deleted, unarchived or otherwise changed under the next observation.
    async function fixture(role, archived, empty) {
        const ws = clients[role].workspace(workspaceId);
        const name = prefix + role.replace("_", "-") + (archived ? "-archived" : "-active") + (empty ? "-empty" : "-work");
        mark("setup");
        const project = await owner.projects.create({ name, isPublic });
        const projectId = project?.id;
        if (!id(projectId) || created.has(projectId) || project.workspaceId !== workspaceId || project.name !== name) {
            throw new Error("unverified_created_project");
        }
        created.add(projectId);
        const ref = { projectId };
        let deleted = false;
        let current = project;
        try {
            checkProject(project, projectId, workspaceId, false, isPublic);
            let task;
            if (!empty) {
                task = await owner.tasks.create({ ...ref, name: name + "-target", status: taskStatus });
                if (done && task?.status === "ACTIVE") {
                    checkTask(task, projectId, task.id, "ACTIVE");
                    task = await owner.tasks.update({ ...ref, taskId: task.id, name: task.name, status: "DONE" });
                }
                checkTask(task, projectId, task?.id, taskStatus);
            }
            const completed = entries ? await owner.tasks.create({ ...ref, name: name + "-done", status: "DONE" }) : undefined;
            if (entries) checkTask(completed, projectId, completed?.id, "DONE");
            if (archived) {
                current = await owner.projects.update({ ...ref, name, isPublic, archived: true });
                checkProject(current, projectId, workspaceId, true, isPublic);
            }
            if (!Array.isArray(current.memberships)) {
                current = await owner.projects.get(ref);
                checkProject(current, projectId, workspaceId, archived, isPublic);
            }
            // Membership is independent of management. These owner-created projects have no
            // other grantees, role changes or invitations. Do not label an unexpected member.
            const projectMember = ownerOnlyMembership(current, actors.get("owner"), actors.get(role));
            const entity = { visibility, archived, managed: role === "owner", ...(!isPublic && { projectMember }) };

            async function probe(action, state, call, validate) {
                // Promote an observation to compiler input only after checking the response.
                mark("entity-attempt", { entity: state });
                let data;
                let failure;
                try {
                    data = await call();
                } catch (error) {
                    if (![400, 403, 404, 409, 422].includes(error?.statusCode)) throw error;
                    failure = error;
                }
                const row = last();
                if (row.role !== role || row.operationId !== operations().get(action).operationId ||
                    (failure ? row.status !== failure.statusCode : !(row.status >= 200 && row.status < 300))) {
                    throw new Error("operation_mismatch");
                }
                if (!failure) validate?.(data);
                if (archived && row.status === 400 && /archived project|project (?:is|has been) archived/i.test(clockifyErrorDetail(failure))) {
                    row.observed = "archived";
                }
                observations.push(row);
                counts.probes++;
                if (!failure) counts.accepted++;
                else if (row.status === 403) counts.forbidden++;
                else counts.other++;
                return !failure;
            }

            if (empty) {
                deleted = await probe("projects.delete", entity, () => ws.projects.delete(ref));
                return;
            }
            const target = { projectId, taskId: task.id };
            const taskEntity = { ...entity, taskStatus };
            const verifyTask = (data) => checkTask(data, projectId, task.id, taskStatus);
            const verifyProject = (data) => checkProject(data, projectId, workspaceId, archived, isPublic);
            // Archiving the parent could itself have changed the task. Require a fresh owner read.
            if (archived) verifyTask(await owner.tasks.get(target));
            if (entries) {
                if (isPublic) {
                    await probe("customFields.listForProject", entity, () =>
                        ws.customFields.listForProject({ ...ref, "page-size": 50 }));
                    await probe("scheduling.listOnProject", entity, () => ws.scheduling.listOnProject({
                        ...ref, start: "2026-11-08T00:00:00Z", end: "2026-11-14T23:59:59Z",
                    }));
                }
                if (archived) {
                    const reread = await owner.tasks.get({ ...ref, taskId: completed.id });
                    checkTask(reread, projectId, completed.id, "DONE");
                }
                for (const linked of [undefined, task, completed]) {
                    const state = {
                        subject: "self", approved: false, locked: false, project: true, visibility, archived,
                        ...(!isPublic && { projectMember }), ...(linked && { task: true, taskStatus: linked.status }),
                    };
                    const description = name + "-" + (linked ? linked.status.toLowerCase() : "taskless");
                    let createdEntry;
                    try {
                        await probe("timeEntries.create", state, () => ws.timeEntries.create({
                            description, projectId, ...(linked && { taskId: linked.id }),
                            start: "2026-11-17T10:04:00Z", end: "2026-11-17T10:05:00Z",
                        }), (value) => {
                            if (!id(value?.id) || value.workspaceId !== workspaceId || value.userId !== actors.get(role) ||
                                value.description !== description) throw new Error("unverified_created_entry");
                            createdEntry = value.id;
                            if (value.projectId !== projectId || (value.taskId ?? undefined) !== linked?.id ||
                                value.approvalRequestId || value.isLocked !== false) throw new Error("unexpected_entry_state");
                        });
                    } finally {
                        if (createdEntry) {
                            mark("cleanup-entry");
                            await owner.timeEntries.delete({ timeEntryId: createdEntry });
                        }
                    }
                }
                return;
            }
            if (!done) {
                await probe("projects.get", entity, () => ws.projects.get(ref), verifyProject);
                await probe("tasks.list", entity, () => ws.tasks.list({ ...ref, "page-size": 50 }));
                await probe("customFields.listForProject", entity, () =>
                    ws.customFields.listForProject({ ...ref, "page-size": 50 }));
                await probe("scheduling.listOnProject", entity, () => ws.scheduling.listOnProject({
                    ...ref, start: "2026-11-08T00:00:00Z", end: "2026-11-14T23:59:59Z",
                }));
                await probe("tasks.create", entity, () => ws.tasks.create({ ...ref, name: name + "-new" }));
            }
            await probe("tasks.get", taskEntity, () => ws.tasks.get(target), verifyTask);
            await probe("tasks.updateCostRate", taskEntity, () => ws.tasks.updateCostRate({ ...target, amount: 125 }), verifyTask);
            await probe("tasks.updateBillableRate", taskEntity, () => ws.tasks.updateBillableRate({ ...target, amount: 225 }), verifyTask);
            await probe("tasks.update", taskEntity, () => ws.tasks.update({ ...target, name: name + "-edited", status: taskStatus }), verifyTask);
            await probe("tasks.delete", taskEntity, () => ws.tasks.delete(target));
            if (!done) {
                await probe("projects.updateEstimate", entity, () => ws.projects.updateEstimate({
                    ...ref, timeEstimate: { active: true, estimate: "PT10H", type: "MANUAL", includeNonBillable: true },
                    budgetEstimate: { active: false },
                }), verifyProject);
                await probe("projects.update", entity, () => ws.projects.update({
                    ...ref, name: name + "-edited", isPublic, archived,
                }), verifyProject);
            }
        } finally {
            if (!deleted) {
                mark("cleanup");
                if (current?.archived !== true) {
                    const closed = await owner.projects.update({ ...ref, name, isPublic, archived: true });
                    checkProject(closed, projectId, workspaceId, true, isPublic);
                }
                await owner.projects.delete(ref);
            }
        }
    }

    for (const role of roleNames) {
        for (const archived of [false, true]) {
            await fixture(role, archived, false);
            if (!done && !entries) await fixture(role, archived, true);
        }
    }
    mark("entity-settings-check");
    confirmSettings(context, await owner.workspaces.get());
    for (const row of observations) row.case = "probe";
    console.info(counts);
    return counts;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const flags = process.argv.slice(2);
    if (flags.some((flag) => !["--private", "--done", "--entries"].includes(flag))) throw new Error("invalid_option");
    const isPublic = !flags.includes("--private");
    const done = flags.includes("--done");
    const entries = flags.includes("--entries");
    if (entries && done) throw new Error("choose_one_lane");
    const label = "entities-" + (isPublic ? "public" : "private") + (entries ? "-entries" : done ? "-done" : "-active");
    await runElevation("capabilities", label, (context) => probeEntities(context, { isPublic, done, entries })).catch(failRun);
}
