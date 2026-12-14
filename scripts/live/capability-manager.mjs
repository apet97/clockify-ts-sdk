// One UI-confirmed manager visibility state in the pinned sweep. All
// entries belong to the owner. Neither manager writes or starts a timer.
import { isDeepStrictEqual as equal } from "node:util";

import { operations } from "@apet97/clockify115-sdk/operations";

import { readEntry } from "./capability-core.mjs";
import { verifiedActors } from "./capability-domains.mjs";
import { checkedHookInventory } from "./elevation-hook-inventory.mjs";
import { confirmSettings } from "./elevation.mjs";

const managers = ["team_manager", "project_manager"];
const id = (v) => typeof v === "string" && /^[a-f0-9]{24}$/.test(v);
const dates = { start: "2026-11-08T00:00:00Z", end: "2026-11-14T23:59:59.999Z" };
const range = { dateRangeStart: "2026-12-01T00:00:00Z", dateRangeEnd: "2026-12-01T23:59:59.999Z" };
const minute = { start: "2026-12-01T10:00:00.000Z", end: "2026-12-01T10:01:00.000Z" };
const fixtureOps = new Set(["webhooks.list", "workspaces.get", "projects.create", "projects.get", "projects.update",
    "projects.delete", "timeEntries.create", "timeEntries.get", "timeEntries.delete"]);
const userReads = new Set(["users.findUserTeamManagers", "memberProfiles.get", "holidays.listInPeriod", "scheduling.getUserCapacity"]);

// Bind every generated request to one exact actor, operation, URL and body,
// including the POST reads which contain the owner or time-entry ID.
function dispatch(ctx) {
    let grant;
    ctx.setGuard(({ role, op, url, dataSent }) => {
        const expected = grant;
        grant = undefined;
        url.searchParams.sort();
        if (!expected || expected.role !== role || expected.name !== op.name || expected.method !== op.method ||
            expected.url !== url.href || !equal(expected.body, dataSent)) throw new Error("unexpected_manager_request");
    });
    return async (role, name, input = {}) => {
        const op = operations().get(name);
        if (grant || !op?.path.startsWith("/workspaces/{workspaceId}") ||
            (role === "owner" ? !fixtureOps.has(name) : !managers.includes(role) || op.effect !== "read")) {
            throw new Error("unexpected_manager_scope");
        }
        const fields = { ...input, workspaceId: ctx.workspaceId };
        const url = new URL(op.server + op.path.replace(/\{(\w+)\}/g, (_, key) => {
            const field = fields[key];
            if (!id(field)) throw new Error("invalid_manager_target");
            delete fields[key];
            return field;
        }));
        const query = op.method === "GET" || op.method === "DELETE";
        if (query) for (const [key, value] of Object.entries(fields)) url.searchParams.set(key, String(value));
        url.searchParams.sort();
        grant = { role, name, method: op.method, url: url.href, body: query ? undefined : structuredClone(fields) };
        const [resource, method] = name.split(".");
        try {
            const value = await ctx.clients[role].workspace(ctx.workspaceId)[resource][method](input);
            if (grant) throw new Error("missing_manager_wire_check");
            return value;
        } finally {
            grant = undefined;
        }
    };
}

export async function probeManagerVisibility(ctx, visibility) {
    const actors = verifiedActors(ctx);
    const { workspaceId, workspace, prefix, mark, last, users } = ctx;
    const settings = workspace.workspaceSettings;
    if (!["all", "public", "own"].includes(visibility) || ctx.managerEntryVisibility !== visibility ||
        workspace.featureSubscriptionType !== "TRIAL" || ctx.kiosk !== false || settings.timeTrackingMode !== "DEFAULT" ||
        settings.lockTimeEntries !== null || settings.automaticLock !== null ||
        ["forceProjects", "forceTasks", "forceTags"].some((key) => settings[key] !== false)) {
        throw new Error("unexpected_manager_profile");
    }
    const userId = actors.get("owner");
    const target = users.find((u) => u.id === userId);
    const issued = new Set([workspaceId, ...users.map((u) => u.id)]);
    const send = dispatch(ctx);
    const owner = (name, input) => send("owner", name, input);
    const counts = { probes: 0, unconfirmed: 0 };
    async function probe(role, name, input, entity, visible) {
        if (!managers.includes(role) || entity.subject !== "other") throw new Error("invalid_manager_subject");
        await ctx.probe(role, name, { ...entity, managerEntryVisibility: visibility }, async () => {
            const value = await send(role, name, input);
            if (!visible(value)) {
                last().case = "core-unconfirmed";
                last().observed = "fixture-not-visible";
                last().response = null;
                counts.unconfirmed++;
            }
            if (userReads.has(name)) last().response = null;
            return value;
        });
        counts.probes++;
    }
    const sameWorkspace = (value) => value.workspaceId === undefined || value.workspaceId === workspaceId;
    async function otherReads(role) {
        const state = { subject: "other" };
        await probe(role, "users.findUserTeamManagers", { userId }, state, (list) =>
            Array.isArray(list) && list.every((v) => users.some((u) => u.id === v?.id)));
        await probe(role, "memberProfiles.get", { userId }, state, (v) =>
            typeof v?.name === "string" && v.name === target.name && (v.userId === undefined || v.userId === userId));
        await probe(role, "holidays.listInPeriod", { ...dates, "assigned-to": userId }, state, (list) =>
            Array.isArray(list) && list.every((v) => id(v?.id) && sameWorkspace(v)));
        // An empty body is valid for this capacity endpoint.
        await probe(role, "scheduling.getUserCapacity", { ...dates, userId }, state, (v) =>
            v == null || (v.userId === userId && sameWorkspace(v)));
    }

    async function entryReads(projectId) {
        const description = prefix + (projectId ? "manager-public" : "manager-projectless");
        const body = { ...minute, description, billable: false, ...(projectId && { projectId }) };
        mark("manager-entry");
        const item = await owner("timeEntries.create", body);
        const key = item?.id;
        if (last().status !== 201 || !id(key) || issued.has(key) || item.workspaceId !== workspaceId ||
            item.userId !== userId || item.description !== description) throw new Error("invalid_manager_entry");
        issued.add(key);
        try {
            mark("manager-entry-check");
            const current = await owner("timeEntries.get", { timeEntryId: key });
            for (const value of [item, current]) {
                if (value?.id !== key || value.userId !== userId || value.workspaceId !== workspaceId ||
                    value.description !== description || (value.projectId ?? undefined) !== projectId ||
                    value.taskId || value.tagIds?.length || value.billable !== false || value.approvalRequestId ||
                    value.isLocked !== false || Date.parse(value.timeInterval?.start) !== Date.parse(minute.start) ||
                    Date.parse(value.timeInterval?.end) !== Date.parse(minute.end)) throw new Error("changed_manager_entry");
            }
            for (const role of managers) await readEntry({ ...ctx, range, probe }, role, "owner", current);
        } finally {
            mark("manager-entry-cleanup");
            await owner("timeEntries.delete", { timeEntryId: key });
        }
    }

    const name = prefix + "manager-project";
    try {
        mark("manager-hooks");
        if (checkedHookInventory(await owner("webhooks.list"), workspaceId).length) throw new Error("unexpected_manager_listener");
        for (const role of managers) await otherReads(role);
        await entryReads();
        mark("manager-project");
        const created = await owner("projects.create", { name, isPublic: true, billable: false });
        const projectId = created?.id;
        if (last().status !== 201 || !id(projectId) || issued.has(projectId) ||
            created.name !== name || created.workspaceId !== workspaceId) throw new Error("invalid_manager_project");
        issued.add(projectId);
        async function check() {
            mark("manager-project-check");
            const p = await owner("projects.get", { projectId });
            if (p?.id !== projectId || p.name !== name || p.workspaceId !== workspaceId || p.archived !== false ||
                p.public !== true || p.clientId || p.template || p.tasks?.length || p.userGroupIds?.length ||
                p.duration !== "PT0S" || !Array.isArray(p.memberships) || p.memberships.some((m) =>
                    m.userId !== userId || m.membershipStatus !== "ACTIVE" || (m.targetId && m.targetId !== projectId))) {
                throw new Error("changed_manager_project");
            }
        }
        await check();
        try {
            await entryReads(projectId);
        } finally {
            await check();
            mark("manager-project-cleanup");
            const closed = await owner("projects.update", { projectId, name, archived: true, isPublic: true });
            if (closed?.id !== projectId || closed.workspaceId !== workspaceId || closed.name !== name ||
                closed.archived !== true || closed.public !== true) throw new Error("invalid_manager_archive");
            await owner("projects.delete", { projectId });
        }
        mark("manager-settings-check");
        confirmSettings(ctx, await owner("workspaces.get"));
        return counts;
    } finally {
        ctx.setGuard(undefined);
    }
}
