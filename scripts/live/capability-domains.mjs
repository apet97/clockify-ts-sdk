// One guarded elevation run, one verified actor set and one settings profile.
// The standalone controls continue to own all fixture readbacks and cleanup.
import { operations } from "@apet97/clockify115-sdk/operations";

import { createAssignmentProbe } from "./elevation-assignment.mjs";
import { probeCalendarForActors } from "./elevation-calendar.mjs";
import { createEmptyFinanceProbe, measureFinanceForActors } from "./elevation-finance.mjs";
import { probePolicy } from "./elevation-policy.mjs";
import { probeReceiptForActors } from "./elevation-receipt.mjs";
import { probeTemplates } from "./elevation-templates.mjs";
import { roleNames } from "./elevation.mjs";

const id = (value) => typeof value === "string" && /^[a-f0-9]{24}$/.test(value);
const dates = { start: "2026-11-08T00:00:00Z", end: "2026-11-14T23:59:59.999Z" };
const pages = { page: 1, pageSize: 5 };
const self = { subject: "self" };
const other = { subject: "other" };

export function verifiedActors({ workspace, workspaceId, users, ids, prefix }) {
    if (!id(workspaceId) || workspace.id !== workspaceId || !/^zz-sdk-test-\d{17}-$/.test(prefix) ||
        !Array.isArray(users) || !ids) throw new Error("invalid_domain_scope");
    const actors = new Map();
    for (const role of roleNames) {
        const actor = ids[role];
        const matches = users.filter((user) => user.id === actor);
        const assigned = matches[0]?.roles;
        const expected = role === "owner" ? "WORKSPACE_OWN" : role.toUpperCase();
        if (!id(actor) || actor === workspaceId || [...actors.values()].includes(actor) ||
            matches.length !== 1 || !Array.isArray(assigned) || (role === "member" ? assigned.length !== 0 :
                !assigned.some((item) => item.role === expected))) throw new Error("incorrect_role_assignment");
        actors.set(role, actor);
    }
    return actors;
}

async function readDomains(ctx, actors, part) {
    // A setting may disable an entire module. Record each access attempt
    // independently, then require a real inventory before creating fixtures.
    const available = new Map();
    let scheduleReadable = false;
    for (const [role, userId] of actors) {
        const ws = ctx.clients[role].workspace(ctx.workspaceId);
        const target = actors.get(role === "owner" ? "member" : "owner");
        const directory = [["userGroups.list"], ["templateDeprecated.getTemplates"]];
        const finance = [
            ["expenses.list", { "page-size": 5 }], ["expenseCategories.list"],
            ["expenseReport.generateDetailedReportV1", { dateRangeStart: dates.start, dateRangeEnd: dates.end }],
            ["invoices.filter", pages], ["invoices.list"], ["invoiceSettings.get"],
        ];
        const administration = [
            ["holidays.list"], ["holidays.listInPeriod", { ...dates, "assigned-to": userId }, self],
            ["timeOffPolicies.list"], ["timeOff.list", { ...pages, statuses: ["ALL"] }],
            ["balances.getForUser", { userId, "page-size": 5 }, self],
            ["sharedReports.list"], ["scheduling.list", dates], ["schedulingDeprecated.getProjectTotals", dates],
            ["scheduling.listPerProject", { ...dates, ...pages }], ["scheduling.getUsersCapacityFiltered", { ...dates, ...pages }],
            ["scheduling.getUserCapacity", { ...dates, userId }, self],
            ["balances.getForUser", { userId: target, "page-size": 5 }, other],
            ["holidays.listInPeriod", { ...dates, "assigned-to": target }, other],
            ["scheduling.getUserCapacity", { ...dates, userId: target }, other],
        ];
        // Retain the original order for a complete sweep. Separate runs use
        // only their own inventories and never reuse another run's answers.
        const reads = part === "finance" ? finance : part === "administration"
            ? [...directory, ...administration] : [...directory, ...finance, ...administration];
        for (const [action, request = {}, entity = {}] of reads) {
            if (ctx.explicitManagers && action !== "sharedReports.list" &&
                !(action === "userGroups.list" && role === "owner") &&
                !(action === "balances.getForUser" && role.endsWith("_manager") && entity.subject === "other")) continue;
            const op = operations().get(action);
            if (op?.effect !== "read" || !op.path.startsWith("/workspaces/{workspaceId}")) throw new Error("not_scoped_read");
            const [resource, method] = action.split(".");
            const value = await ctx.probe(role, action, entity, () => ws[resource][method](request));
            if (role === "owner" && action === "scheduling.list") scheduleReadable = Array.isArray(value);
            // Access only. Never retain the roster, financial details or delivery links.
            if (ctx.last().status === 200) {
                ctx.last().response = null;
                // A successful response without a usable first page cannot
                // establish that we will be able to verify disposal by client.
                if (action === "invoices.filter" && (!Array.isArray(value?.invoices) ||
                    !Number.isSafeInteger(value.total) || value.total < 0 ||
                    value.invoices.length !== Math.min(value.total, request.pageSize))) continue;
                if (!available.has(action)) available.set(action, new Set());
                available.get(action).add(role);
                const sameWorkspace = (record) => record?.workspaceId === undefined || record.workspaceId === ctx.workspaceId;
                if (action === "scheduling.getUserCapacity" && value != null &&
                    (value.userId !== request.userId || !sameWorkspace(value))) throw new Error("capacity_target_changed");
                if (action === "holidays.listInPeriod" && (!Array.isArray(value) ||
                    !value.every((record) => id(record?.id) && sameWorkspace(record)))) throw new Error("unconfirmed_holiday_scope");
            }
        }
    }
    return { scheduleReadable, canInspect: (action, role = "owner") => available.get(action)?.has(role) === true };
}

// Only the group name changes. Check the group is still empty before every
// edit or removal, including cleanup after a refusal.
async function probeGroup(ctx, role, canSeed) {
    const { workspaceId, prefix, clients, probe, last, mark } = ctx;
    const actor = clients[role].workspace(workspaceId).userGroups;
    const owner = clients.owner.workspace(workspaceId).userGroups;
    const name = prefix + role.replace("_", "-") + "-group";
    const options = { name, includeTeamManagers: true, "page-size": 200 };
    async function list() {
        mark("group-inventory");
        const items = await owner.list(options);
        if (!Array.isArray(items) || items.length >= 200 || last().lastPage === false) throw new Error("incomplete_group_list");
        return items;
    }
    if ((await list()).length) throw new Error("group_exists");
    const created = await probe(role, "userGroups.create", {}, () => actor.create({ name }));
    const success = last().status >= 200 && last().status < 300;
    if (!success && (last().status !== 403 || !canSeed)) return false;
    mark("group-setup");
    const group = success ? created : await owner.create({ name });
    const groupId = group?.id;
    if (!id(groupId) || group.workspaceId !== workspaceId || group.name !== name) throw new Error("unverified_group");
    const ref = { groupId };
    const empty = { empty: true };
    async function confirm() {
        const items = await list();
        const target = items[0];
        if (items.length !== 1 || target.id !== groupId || target.workspaceId !== workspaceId ||
            ![name, name + "-edit"].includes(target.name) || !Array.isArray(target.userIds) ||
            target.userIds.length || target.teamManagers?.length) throw new Error("group_not_confirmed_empty");
        last().observed = "confirmed-empty-group";
        return target.name;
    }
    let deleted = false;
    try {
        await confirm();
        await probe(role, "userGroups.list", empty, () => actor.list(options));
        const edit = { ...ref, name: name + "-edit" };
        await probe(role, "userGroups.update", empty, () => actor.update(edit));
        const expected = last().status >= 200 && last().status < 300 ? edit.name : name;
        if (await confirm() !== expected) throw new Error("group_update_unconfirmed");
        await probe(role, "userGroups.delete", empty, () => actor.delete(ref));
        deleted = last().status >= 200 && last().status < 300;
    } finally {
        if (!deleted) {
            await confirm();
            mark("group-cleanup");
            await owner.delete(ref);
        }
        if ((await list()).length) throw new Error("group_cleanup_unconfirmed");
    }
    return true;
}

// Read the same project before and after archival. Private-project facts
// come from the current membership list, never the actor's role alone.
async function projectSchedules(ctx, actors, isPublic) {
    const { workspaceId, clients, mark, prefix } = ctx;
    const owner = clients.owner.workspace(workspaceId);
    const visibility = isPublic ? "public" : "private";
    const name = prefix + "schedule-" + visibility;
    mark("schedule-project");
    const created = await owner.projects.create({ name, isPublic });
    const projectId = created?.id;
    if (!id(projectId) || projectId === workspaceId || [...actors.values()].includes(projectId) ||
        created.workspaceId !== workspaceId || created.name !== name) throw new Error("unverified_schedule_project");
    const ref = { projectId };
    async function check(archived) {
        mark("schedule-project-check");
        const current = await owner.projects.get(ref);
        if (current?.id !== projectId || current.workspaceId !== workspaceId || current.name !== name ||
            current.public !== isPublic || current.archived !== archived || current.tasks?.length ||
            current.userGroupIds?.length || !Array.isArray(current.memberships) || current.memberships.some((m) =>
                m.userId !== actors.get("owner") || m.membershipStatus !== "ACTIVE" ||
                (m.targetId && m.targetId !== projectId))) throw new Error("unexpected_schedule_project");
        return current;
    }
    async function close() {
        await check(false);
        mark("schedule-project-archive");
        const result = await owner.projects.update({ ...ref, name, isPublic, archived: true });
        if (result?.id !== projectId || result.archived !== true) throw new Error("schedule_project_archive_failed");
    }
    let closed = false;
    try {
        for (const archived of [false, true]) {
            if (archived) {
                await close();
                closed = true;
            }
            const project = await check(archived);
            for (const [role, userId] of actors) {
                const ws = clients[role].workspace(workspaceId);
                const member = project.memberships.some((m) => m.userId === userId);
                const entity = { archived, visibility, managed: role === "owner", ...(!isPublic && { projectMember: member }) };
                await ctx.probe(role, "scheduling.listOnProject", entity, () => ws.scheduling.listOnProject({
                    projectId, ...dates, end: "2026-11-14T23:59:59Z",
                }));
            }
        }
    } finally {
        if (!closed) await close();
        await check(true);
        mark("schedule-project-cleanup");
        await owner.projects.delete(ref);
    }
}

async function guarded(ctx, actors, section) {
    ctx.setGuard(section.beforeRequest);
    try {
        await section.execute(ctx, actors);
    } finally {
        ctx.setGuard(undefined);
    }
}

export async function probeDomains(ctx, { readsOnly = false, part } = {}) {
    if (part !== undefined && (!["finance", "administration"].includes(part) || readsOnly || ctx.explicitManagers)) {
        throw new Error("invalid_domain_part");
    }
    const actors = verifiedActors(ctx);
    const { scheduleReadable, canInspect } = await readDomains(ctx, actors, part);
    if (readsOnly) return;
    let finance;
    if (part !== "administration") {
        const { receipts, drafts, paymentsConfirmed } = await measureFinanceForActors(ctx, actors);
        if (drafts && paymentsConfirmed && canInspect("invoices.filter")) await guarded(ctx, actors, createEmptyFinanceProbe());
        if (receipts) await probeReceiptForActors(ctx, actors);
        finance = { receipts, drafts };
        if (part === "finance") return finance;
    }
    if (ctx.explicitManagers) {
        if (canInspect("userGroups.list")) await probePolicy(ctx, "--group-policy");
        const creators = new Map([...actors].filter(([role]) => role !== "member" && canInspect("sharedReports.list", role)));
        if (creators.size) await probeCalendarForActors(ctx, "--reports", creators);
        return;
    }
    let groups = false;
    if (canInspect("userGroups.list")) {
        for (const role of roleNames) {
            const ready = await probeGroup(ctx, role, groups);
            if (role === "owner") groups = ready;
        }
    }
    // With time off disabled, the paired control owns all its empty-group
    // fixtures, including cleanup after the module comes back.
    if (ctx.workspace.workspaceSettings.timeOff?.active !== false) {
        await probePolicy(ctx, "--policies");
        if (groups) await probePolicy(ctx, "--group-policy");
    }
    if (canInspect("holidays.list")) {
        await probeCalendarForActors(ctx, "--holidays", actors);
        if (groups) await probeCalendarForActors(ctx, "--group-holiday", actors);
    }
    const creators = new Map([...actors].filter(([role]) => canInspect("sharedReports.list", role)));
    if (creators.size) await probeCalendarForActors(ctx, "--reports", creators);
    const templateUsers = roleNames.filter((role) => canInspect("templateDeprecated.getTemplates", role));
    if (templateUsers.length) await probeTemplates(ctx, "--project", templateUsers);
    for (const isPublic of [true, false]) await projectSchedules(ctx, actors, isPublic);
    // Never try publishing when the owner cannot inspect the unfiltered
    // window. The assignment helper checks it again immediately before and after.
    // The disabled scheduling control owns the June draft inventory and
    // checks its own separate empty publish window after the owner read.
    if (scheduleReadable && !ctx.preseededScheduling) {
        await guarded(ctx, actors, createAssignmentProbe());
        await guarded(ctx, actors, createAssignmentProbe({ publish: true }));
    }
    return { ...finance, scheduleReadable, groups, reportCreators: creators.size };
}
