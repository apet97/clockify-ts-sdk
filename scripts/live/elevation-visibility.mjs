// Measure the first confirmed GET after a successful POST. Never repeat the
// creation, relax the sandbox pin, or issue a request outside this workspace.
import { setTimeout as wait } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual as equal } from "node:util";

import { operations } from "@apet97/clockify115-sdk/operations";

import { differences } from "./capability-sweep.mjs";
import { checkedHookInventory } from "./elevation-hook-inventory.mjs";
import { measureTotals } from "./elevation-totals.mjs";
import { confirmSettings, failRun, roleNames, runElevation } from "./elevation.mjs";

const id = value => typeof value === "string" && /^[0-9a-f]{24}$/.test(value);
const fields = { projects: "projectId", clients: "clientId", tasks: "taskId", tags: "tagId", timeEntries: "timeEntryId" };
const recheck = [0, 100, 300, 750, 1500, 3000];

// Keep only the active role bindings in memory. Several users may have
// the same role, so only that role's own POST can identify its actor.
function activeRoster(users, workspaceId) {
    if (!Array.isArray(users) || users.length >= 200) throw new Error("incomplete_visibility_roster");
    const roster = new Map();
    for (const user of users) {
        if (!id(user?.id) || user.id === workspaceId || roster.has(user.id) ||
            (user.workspaceId != null && user.workspaceId !== workspaceId)) throw new Error("invalid_visibility_roster");
        const roles = Array.isArray(user.roles) ? user.roles.map(item => item?.role) : undefined;
        let role;
        if (user.status === "ACTIVE" && Array.isArray(roles)) {
            if (!roles.length) role = "member";
            else if (roles.includes("WORKSPACE_OWN") && roles.every(r => ["WORKSPACE_OWN", "WORKSPACE_ADMIN"].includes(r))) {
                role = "owner";
            } else if (roles.length === 1 && ["TEAM_MANAGER", "PROJECT_MANAGER"].includes(roles[0])) {
                role = roles[0].toLowerCase();
            }
        }
        roster.set(user.id, role);
    }
    const active = new Set(roster.values());
    if (!roleNames.every(role => active.has(role))) throw new Error("missing_visibility_role");
    return roster;
}

export function visibilityExperiment(pause = wait, args = []) {
    const actorEntries = equal(args, ["--actor-entries"]);
    const totals = equal(args, ["--task-totals"]);
    const enabled = equal(args, ["--task-billable-on"]);
    const taskControl = enabled || equal(args, ["--task-billable-off"]);
    if (!actorEntries && !totals && !taskControl && !equal(args, [])) throw new Error("invalid_visibility_mode");
    let next;
    function beforeRequest({ role, op, url, dataSent }) {
        const expected = next;
        next = undefined;
        const identity = (actorEntries || taskControl) && expected?.action === "timeEntries.create";
        const rename = taskControl && expected?.action === "tasks.update";
        if (role !== "owner" && !(expected?.role === role && (identity || rename))) {
            throw new Error("visibility_requires_owner");
        }
        if (op.name === "workspaces.get" && op.method === "GET" && !expected && !dataSent) return;
        url.searchParams.sort();
        if (!expected || role !== expected.role || op.name !== expected.action || op.method !== expected.method ||
            expected.url !== url.href ||
            !equal(expected.dataSent, dataSent)) throw new Error("unexpected_visibility_request");
    }

    async function execute(ctx) {
        const { workspace, workspaceId, clients, mark, prefix, last } = ctx;
        if (!id(workspaceId) || workspace.id !== workspaceId || workspace.featureSubscriptionType !== "TRIAL" ||
            !workspace.workspaceSettings ||
            !equal(differences(ctx.project(workspace.workspaceSettings)), enabled ? ["taskBillableEnabled"] : []) ||
            (taskControl && workspace.workspaceSettings.taskBillableEnabled !== enabled) ||
            !/^zz-sdk-test-\d{17}-$/.test(prefix)) throw new Error("unexpected_visibility_profile");
        const ws = clients.owner.workspace(workspaceId);
        const ids = new Set([workspaceId]);
        let roster;
        let settled = !totals;
        const actors = new Map();
        async function send(label, action, input = {}, role = "owner") {
            if (next) throw new Error("unexpected_visibility_overlap");
            const op = operations().get(action);
            const args = { workspaceId, ...input };
            const path = op.path.replace(/\{(\w+)\}/g, (_, key) => {
                const value = args[key];
                if (!ids.has(value)) throw new Error("unconfirmed_visibility_target");
                delete args[key];
                return value;
            });
            const url = new URL(op.server + path);
            const body = ["PUT", "POST"].includes(op.method);
            if (!body) for (const [key, value] of Object.entries(args)) url.searchParams.set(key, String(value));
            url.searchParams.sort();
            next = { role, action, method: op.method, url: url.href, dataSent: body ? args : undefined };
            mark(label);
            const [resource, method] = action.split(".");
            try {
                const caller = role === "owner" ? ws : clients[role].workspace(workspaceId);
                return await caller[resource][method](input);
            } finally {
                next = undefined;
            }
        }

        async function inventory(resource, name) {
            for (const archived of [false, true]) {
                const rows = await send("visibility-inventory", resource + ".list", { name, archived, "page-size": 200 });
                last().response = null;
                if (!Array.isArray(rows) || rows.length >= 200 || last().lastPage === false ||
                    rows.some(row => row.workspaceId !== workspaceId || typeof row.name !== "string" || row.name === name)) {
                    throw new Error("unexpected_visibility_inventory");
                }
            }
        }
        async function emptyListeners() {
            const hooks = await send("visibility-listeners", "webhooks.list");
            last().response = null;
            if (checkedHookInventory(hooks, workspaceId).length) throw new Error("unexpected_visibility_listener");
        }
        function check(resource, entity, expected, key) {
            if (!entity || !id(entity.id) || entity.id !== key || Object.keys(expected).some(k =>
                entity[k] !== expected[k]) || (resource !== "tasks" && entity.workspaceId !== workspaceId)) {
                throw new Error("changed_visibility_fixture");
            }
        }
        function checkEntry(entry, input, userId) {
            if (!id(userId) || entry.userId !== userId ||
                Date.parse(entry.timeInterval?.start) !== Date.parse(input.start) ||
                Date.parse(entry.timeInterval?.end) !== Date.parse(input.end)) {
                throw new Error("unexpected_visibility_interval");
            }
        }
        async function fixture(resource, name, input, expected, run, role = "owner") {
            const result = await send("visibility-create", resource + ".create", input, role);
            const key = result?.id;
            check(resource, result, expected, key);
            if (ids.has(key) || roster?.has(key) || last().status !== 201) throw new Error("reused_visibility_fixture");
            const identity = resource === "timeEntries" && (actorEntries || taskControl);
            if (identity) checkEntry(result, input, result.userId);
            ids.add(key);
            const ref = { [fields[resource]]: key, ...(resource === "tasks" && { projectId: input.projectId }) };
            let confirmed = false;
            try {
                for (const delay of recheck) {
                    if (delay) await pause(delay);
                    let found;
                    try {
                        found = await send("visibility-read", resource + ".get", ref);
                    } catch (error) {
                        const missing = error?.statusCode === last().status &&
                            (error.statusCode === 404 || (error.statusCode === 400 && last().code === 501));
                        if (!missing || delay === recheck.at(-1)) throw error;
                        continue;
                    }
                    check(resource, found, expected, key);
                    if (last().status !== 200) throw new Error("unexpected_visibility_read");
                    if (resource === "timeEntries") checkEntry(found, input, result.userId);
                    confirmed = true;
                    if (identity) {
                        // Even if this actor used the wrong role key, clean up
                        // its confirmed synthetic row before stopping.
                        const actor = found.userId;
                        if (roster.get(actor) !== role || (actors.has(role) && actors.get(role) !== actor)) {
                            throw new Error("incorrect_visibility_actor");
                        }
                        actors.set(role, actor);
                    }
                    if (run) await run(key);
                    break;
                }
            } finally {
                // Tasks belong exclusively to this synthetic project. Its
                // confirmed archive and removal also dispose of the task.
                if (resource !== "tasks" && settled && (!identity || confirmed)) {
                    await pause(taskControl && identity ? 2500 : 850);
                    if (resource === "projects" || resource === "clients") {
                        const archived = await send("visibility-archive", resource + ".update", {
                            ...ref, name, archived: true, ...(resource === "projects" && { isPublic: true }),
                        });
                        check(resource, archived, { name, archived: true }, key);
                        await pause(850);
                    }
                    const removed = await send("visibility-cleanup", resource + ".delete", ref);
                    if (resource === "timeEntries") {
                        if (last().status !== 204) throw new Error("unconfirmed_visibility_cleanup");
                    } else {
                        check(resource, removed, { name }, key);
                        await inventory(resource, name);
                    }
                }
            }
        }
        async function actorRound(round) {
            for (const [offset, role] of roleNames.entries()) {
                const index = round * roleNames.length + offset;
                const name = prefix + "visibility-actors-" + String(index).padStart(2, "0");
                const instant = seconds => new Date(Date.UTC(2026, 11, 1, 8, index, seconds))
                    .toISOString().replace(".000Z", "Z");
                await fixture("timeEntries", name, {
                    description: name, billable: false, start: instant(0), end: instant(30),
                }, { description: name, billable: false, type: "REGULAR", isLocked: false,
                    projectId: null, taskId: null, tagIds: null }, undefined, role);
            }
        }

        await emptyListeners();
        if (actorEntries || totals || taskControl) {
            const users = await send("visibility-roster", "users.list", { "include-roles": true, "page-size": 200 });
            last().response = null;
            if (last().status !== 200 || last().lastPage === false) throw new Error("incomplete_visibility_roster");
            roster = activeRoster(users, workspaceId);
        }
        // Compare the same omission after each direction of the setting
        // with two fresh projects. Read the saved value independently of
        // the PUT reply. Never use a holdout as the source of a default.
        if (taskControl) {
            await actorRound(0);
            for (const billable of [false, true]) {
                const name = prefix + (billable ? "billable-project" : "nonbillable-project");
                await inventory("projects", name);
                settled = false;
                const expected = { name, public: true, archived: false, billable, duration: "PT0S" };
                await fixture("projects", name, { name, isPublic: true, billable }, expected, async projectId => {
                    const tasks = new Map();
                    const pairs = roleNames.flatMap(role => ["ACTIVE", "DONE"].map(status => ({ role, status })));
                    for (const { role, status } of pairs) {
                        const initial = { projectId, name: [name, role.replace("_", "-"), status.toLowerCase()].join("-"), status };
                        await fixture("tasks", initial.name, initial, { ...initial, duration: "PT0S" }, async taskId => {
                            const renamed = { ...initial, name: initial.name + "-renamed" };
                            const saved = await send("task-omission", "tasks.update", { ...renamed, taskId }, role);
                            check("tasks", saved, { ...renamed, duration: "PT0S" }, taskId);
                            if (last().status !== 200 || typeof saved.billable !== "boolean") {
                                throw new Error("invalid_task_omission");
                            }
                            const after = { ...renamed, duration: "PT0S", billable: saved.billable };
                            await pause(2500);
                            const read = await send("task-omission-read", "tasks.get", { projectId, taskId });
                            check("tasks", read, after, taskId);
                            tasks.set(taskId, after);
                        });
                    }
                    const list = await send("task-omission-list", "tasks.list", { projectId, "page-size": 50 });
                    if (!Array.isArray(list) || list.length !== tasks.size || last().lastPage === false) {
                        throw new Error("unexpected_task_omission_inventory");
                    }
                    // The owner sees PT0S on the detail route but null on
                    // untimed tasks in the unfiltered 50-item list.
                    for (const [key, values] of tasks) {
                        check("tasks", list.find(x => x.id === key), { ...values, duration: null }, key);
                    }
                    const current = await send("task-omission-project", "projects.get", { projectId });
                    check("projects", current, expected, projectId);
                    await emptyListeners();
                    settled = true;
                });
            }
        }
        if (totals) {
            const name = prefix + "totals";
            await inventory("projects", name);
            await fixture("projects", name, { name, isPublic: true }, { name, public: true, archived: false },
                async projectId => {
                    await pause(1000);
                    await fixture("tasks", name, { name, projectId }, { name, projectId, status: "ACTIVE" },
                        async taskId => {
                            await pause(1000);
                            await measureTotals({ send, pause, ids, roster, last, check, checkEntry }, projectId, taskId, name);
                            // Only remove a project with confirmed zero totals and no entries.
                            settled = true;
                        });
                });
        }
        for (let round = 0; !totals && !taskControl && round < (actorEntries ? 20 : 12); round++) {
            if (actorEntries) {
                await actorRound(round);
                continue;
            }
            const name = prefix + "visibility-" + String(round).padStart(2, "0");
            for (const resource of ["clients", "tags"]) {
                await fixture(resource, name, { name }, { name, archived: false });
            }
            await fixture("projects", name, { name, isPublic: true }, { name, public: true, archived: false },
                async (projectId) => {
                    await pause(850);
                    await fixture("tasks", name, { name, projectId }, { name, projectId, status: "ACTIVE" });
                });
            const minute = String(round).padStart(2, "0");
            await fixture("timeEntries", name, {
                description: name, billable: false, start: "2026-12-01T08:" + minute + ":00Z",
                end: "2026-12-01T08:" + minute + ":30Z",
            }, { description: name, billable: false });
        }
        await emptyListeners();
        mark("visibility-workspace");
        confirmSettings(ctx, await ws.workspaces.get());
    }
    const feature = taskControl ? "testkit-task-defaults" : totals ? "testkit-totals" : "testkit-timing";
    return { execute, beforeRequest, feature };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    try {
        const { beforeRequest, execute, feature } = visibilityExperiment(wait, process.argv.slice(2));
        await runElevation(feature, "read-after-write", execute, { beforeRequest, expanded: true });
    } catch (error) {
        failRun(error);
    }
}
