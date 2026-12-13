import { operations } from "@apet97/clockify115-sdk/operations";

import { failRun, roleNames, runElevation } from "./elevation.mjs";

const verify = process.argv.includes("--verify");
const label = verify ? "holdout" : "measure";

await runElevation(verify ? "capabilities-validation" : "capabilities", label, async ({ clients, workspaceId, workspace, prefix, mark, last }) => {
    const owner = clients.owner.workspace(workspaceId);
    const projects = new Map();
    const entries = new Set();
    const identities = {};
    const counts = new Map();
    const failures = [];
    const users = await owner.users.list({ "include-roles": true, "page-size": 50 });
    const assigned = { owner: "WORKSPACE_OWN", member: undefined, project_manager: "PROJECT_MANAGER", team_manager: "TEAM_MANAGER" };
    const interval = { start: "2026-12-01T10:00:00Z", end: "2026-12-01T10:01:00Z" };
    const own = { subject: "self", locked: false, approved: false };
    const other = { subject: "other", locked: false, approved: false };
    try {
        mark("setup");
        const base = await owner.projects.create({ name: prefix + "public", isPublic: true });
        projects.set(base.id, base.name);
        const p = { projectId: base.id };
        const task = await owner.tasks.create({ ...p, name: prefix + "target" });
        if (task.projectId !== base.id || task.status !== "ACTIVE") throw new Error("unexpected_target_task");
        const t = { ...p, taskId: task.id };
        for (const role of roleNames) {
            mark("identity-entry");
            const entry = await clients[role].workspace(workspaceId).timeEntries.create({
                ...interval, ...p, description: prefix + "identity",
            });
            entries.add(entry.id);
            const user = users.find((candidate) => candidate.id === entry.userId);
            if (!user || !Array.isArray(user.roles) || (role === "member"
                ? user.roles.length !== 0
                : !user.roles.some((r) => r.role === assigned[role]))) throw new Error("incorrect_role_assignment");
            identities[role] = entry;
        }
        for (const role of roleNames) {
            const ws = clients[role].workspace(workspaceId);
            const name = prefix + role.replace("_", "-");
            const target = { archived: false, visibility: "public", managed: role === "owner" };
            const entry = identities[role];
            const source = identities[role === "member" ? "owner" : "member"];
            async function probe(action, entity, call) {
                mark("probe", { entity });
                const prediction = verify ? ws.can(action, {
                    role, plan: workspace.featureSubscriptionType, settings: workspace.workspaceSettings, entity,
                }) : undefined;
                let data;
                try {
                    data = await call();
                } catch (error) {
                    if (![400, 403, 404, 409].includes(error?.statusCode)) throw error;
                }
                const row = last();
                if (row.operationId !== operations().get(action).operationId) throw new Error("operation_mismatch");
                const status = row.status === 403 ? "restricted" :
                    row.status >= 200 && row.status < 300 ? "supported" : "unknown";
                if (verify && prediction.status !== status) failures.push([role, action, prediction.status, status]);
                if (status !== "unknown" && operations().get(action).effect === "privileged") {
                    counts.set(action, (counts.get(action) ?? 0) + 1);
                }
                return data;
            }
            const created = await probe("projects.create", {}, () => ws.projects.create({ name, isPublic: true }));
            if (created) projects.set(created.id, name);
            const renamed = await probe("projects.update", target, () => ws.projects.update({ ...p, name: name + "-renamed", isPublic: true }));
            if (renamed) projects.set(base.id, renamed.name);
            await probe("tasks.create", target, () => ws.tasks.create({ ...p, name }));
            const taskTarget = { ...target, taskStatus: task.status };
            const updated = await probe("tasks.update", taskTarget, () => ws.tasks.update({ ...t, name: name + "-task" }));
            if (updated && (updated.id !== task.id || updated.status !== task.status)) throw new Error("target_task_changed");
            const amount = 100 + roleNames.indexOf(role);
            await probe("tasks.updateCostRate", taskTarget, () => ws.tasks.updateCostRate({ ...t, amount }));
            await probe("tasks.updateBillableRate", taskTarget, () => ws.tasks.updateBillableRate({ ...t, amount }));
            const rates = { ...p, userId: identities.owner.userId, amount };
            const member = { ...target, subject: role === "owner" ? "self" : "other" };
            await probe("projects.updateUserCostRate", member, () => ws.projects.updateUserCostRate(rates));
            await probe("projects.updateUserHourlyRate", member, () => ws.projects.updateUserHourlyRate(rates));
            const forUser = await probe("timeEntries.createForUser", { ...other, ...target }, () =>
                ws.timeEntries.createForUser({ ...interval, ...p, userId: source.userId, description: name }));
            if (forUser) entries.add(forUser.id);
            await probe("timeEntries.update", { ...own, ...target }, () =>
                ws.timeEntries.update({ ...interval, ...p, timeEntryId: entry.id, description: name }));
            const copy = await probe("timeEntries.duplicate", { ...own, ...target }, () =>
                ws.timeEntries.duplicate({ userId: entry.userId, timeEntryId: entry.id }));
            for (const item of Array.isArray(copy) ? copy : copy ? [copy] : []) entries.add(item.id);
            await probe("invoices.list", {}, () => ws.invoices.list());
            await probe("invoiceSettings.get", {}, () => ws.invoiceSettings.get());
            await probe("webhooks.list", {}, () => ws.webhooks.list());
        }
    } finally {
        mark("cleanup");
        for (const timeEntryId of entries) await owner.timeEntries.delete({ timeEntryId });
        for (const [projectId, name] of projects) {
            await owner.projects.update({ projectId, name, archived: true });
            await owner.projects.delete({ projectId });
        }
    }
    const complete = [...counts.values()].filter((n) => n === roleNames.length).length;
    console.log("Privileged operations with four definitive outcomes", complete, "mismatches", failures);
    if (complete < 10 || failures.length) throw new Error("incomplete_comparison");
}).catch(failRun);
