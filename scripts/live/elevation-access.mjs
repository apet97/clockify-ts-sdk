// Scope is enforced twice, by the operation catalog here and the final wire guard in runElevation.
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";

import { parseDuration } from "@apet97/clockify115-sdk/domain";
import { operations } from "@apet97/clockify115-sdk/operations";
import { detailedEntries } from "@apet97/clockify115-sdk/reports";

import { confirmSettings, failRun, roleNames, runElevation } from "./elevation.mjs";

const verify = process.argv.includes("--verify");
const roleCode = { owner: "WORKSPACE_OWN", team_manager: "TEAM_MANAGER", project_manager: "PROJECT_MANAGER" };
const dates = { start: "2026-11-08T00:00:00Z", end: "2026-11-14T23:59:59.999Z" };
const pages = { page: 1, pageSize: 5 };
const range = { dateRangeStart: dates.start, dateRangeEnd: dates.end };
const self = { subject: "self" };
const ownEntry = { ...self, locked: false, approved: false, project: false };
const projectChanges = () => ({
    type: ["PROJECTS"], start: new Date(Date.now() - 3600000).toISOString(), end: new Date().toISOString(), limit: "5",
});

function queries({ userId, id }, prefix) {
    const own = { userId };
    const report = { ...range, users: { ids: [userId], contains: "CONTAINS", status: "ALL" }, exportType: "JSON", amountShown: "HIDE_AMOUNT" };
    const hidden = { ...self, measure: "HIDE_AMOUNT" };
    return [
        ["workspaces.get"], ["users.list", { "include-roles": true, "page-size": 5 }], ["users.filterWorkspaceUsers", pages],
        ["userGroups.list"], ["memberProfiles.get", own, self], ["users.findUserTeamManagers", own, self],
        ["projects.list", { "page-size": 5 }], ["clients.list", { "page-size": 5 }], ["tags.list", { "page-size": 5 }],
        ["customFields.listForWorkspace"], ["templateDeprecated.getTemplates"], ["timeEntries.listInProgress"],
        ["timeEntries.listForUser", { ...own, description: prefix, "page-size": 5 }, self],
        ["timeEntries.get", { timeEntryId: id }, ownEntry],
        ["timeEntries.getMultipleTimeEntries", { timeEntryIds: [id] }, ownEntry],
        ["approvals.list", { status: "PENDING", "page-size": 5 }, { approvalState: "PENDING" }],
        ["expenses.list", { "page-size": 5 }], ["expenseCategories.list"], ["invoices.filter", pages],
        ["holidays.list"], ["holidays.listInPeriod", { ...dates, "assigned-to": userId }, self],
        ["timeOffPolicies.list"], ["timeOff.list", { ...pages, statuses: ["ALL"] }],
        ["sharedReports.list"], ["scheduling.list", dates], ["schedulingDeprecated.getProjectTotals", dates],
        ["scheduling.listPerProject", { ...dates, ...pages }], ["scheduling.getUsersCapacityFiltered", { ...dates, ...pages }],
        ["scheduling.getUserCapacity", { ...dates, ...own }, self],
        ["reports.summary", { ...report, summaryFilter: { groups: ["PROJECT", "TASK"] } }, hidden],
        ["reports.detailed", { ...report, detailedFilter: pages }, hidden],
        ["reports.weekly", { ...report, weeklyFilter: { group: "USER", subgroup: "TIME" } }, hidden],
        ["reports.attendance", { ...range, attendanceFilter: pages }],
        ["expenseReport.generateDetailedReportV1", range],
        ...["listCreated", "listUpdated", "listDeleted"].map((name) =>
            ["entityChangesExperimental." + name, projectChanges(), { changes: "PROJECTS" }]),
    ];
}

async function probeAccess(ctx) {
    const { clients, workspaceId, workspace, prefix, mark, calls, last } = ctx;
    const owner = clients.owner.workspace(workspaceId);
    if (workspace.workspaceSettings.lockTimeEntries || workspace.workspaceSettings.automaticLock) throw new Error("unexpected_lock");
    mark("identify");
    const users = await owner.users.list({ "include-roles": true, "page-size": 50 });
    const records = new Set();
    let compared = 0;
    let different = 0;
    const unresolved = [];
    // A rejected audit-service request halts the run. Keep it separate from every write.
    if (process.argv[2] === "--audit") {
        const role = process.argv[3];
        if (!roleNames.includes(role)) throw new Error("unknown_role");
        const matching = users.filter((u) => role === "member"
            ? u.roles?.length === 0 : u.roles?.some((r) => r.role === roleCode[role]));
        if (matching.length !== 1) throw new Error("ambiguous_subject");
        mark("probe", { entity: self });
        await clients[role].workspace(workspaceId).auditLogReport.search({
            ...dates, actions: ["CREATE_TAG"], authors: { contains: "CONTAINS", authorIds: [matching[0].id] }, "page-size": 5,
        });
        return;
    }
    const resume = process.argv.includes("--resume-changes") && !verify;
    for (const role of roleNames) {
        const ws = clients[role].workspace(workspaceId);
        mark("identity-entry");
        const entry = await ws.timeEntries.create({
            description: prefix + role.replace("_", "-"), start: "2026-11-12T10:00:00Z", end: "2026-11-12T10:01:00Z",
        });
        try {
            const user = users.find((u) => u.id === entry.userId);
            if (records.has(entry.userId) || !Array.isArray(user?.roles) || (role === "member"
                ? user.roles.length !== 0 : !user.roles.some((r) => r.role === roleCode[role]))) throw new Error("incorrect_role_assignment");
            records.add(entry.userId);
            const reads = queries(entry, prefix);
            const start = resume && role === "owner" ? reads.findIndex(([name]) => name === "entityChangesExperimental.listCreated") : 0;
            for (const [name, request = {}, entity = {}] of reads.slice(start)) {
                const op = operations().get(name);
                if (op?.effect !== "read" || !op.path.startsWith("/workspaces/{workspaceId}")) throw new Error("not_scoped_read");
                const before = calls();
                const [resource, method] = name.split(".");
                const expected = verify ? ws.can(name, { role, plan: workspace.featureSubscriptionType, settings: workspace.workspaceSettings, entity }) : undefined;
                mark("probe", { entity });
                try {
                    await ws[resource][method](request);
                } catch (error) {
                    if (![400, 403, 404, 405, 409, 422, 500, 501].includes(error?.statusCode)) throw error;
                }
                if (calls() !== before + 1 || last().operationId !== op.operationId) throw new Error("operation_mismatch");
                const row = last();
                const outcome = row.status === 403 ? "restricted" : row.status >= 200 && row.status < 300 ? "supported" : "unknown";
                if (outcome === "unknown") unresolved.push([role, name, row.status]);
                if (verify && expected.status !== outcome) {
                    console.info("Mismatch", role, name, expected.status, outcome);
                    different++;
                }
                if (verify && outcome !== "unknown") compared++;
            }
        } finally {
            mark("cleanup");
            await owner.timeEntries.delete({ timeEntryId: entry.id });
        }
    }
    console.info("Unclassified reads", unresolved, "compared", compared, "differences", different);
    if (different) throw new Error("comparison_failed");
}

const counterpartReads = new Set([
    "memberProfiles.get", "users.findUserTeamManagers", "timeEntries.listForUser", "timeEntries.get",
    "timeEntries.getMultipleTimeEntries", "holidays.listInPeriod", "scheduling.getUserCapacity",
    "reports.summary", "reports.detailed", "reports.weekly",
]);
const publicReads = new Set([
    "timeEntries.listForUser", "timeEntries.get", "timeEntries.getMultipleTimeEntries",
    "reports.summary", "reports.detailed", "reports.weekly",
]);
const slot = { start: "2026-11-12T10:00:00Z", end: "2026-11-12T10:01:00Z" };
const valid = (v) => typeof v === "string" && /^[a-f0-9]{24}$/.test(v);
const interval = (value) => Date.parse(value?.start) === Date.parse(slot.start) && Date.parse(value?.end) === Date.parse(slot.end);

function minute(value) {
    try { return parseDuration(value) === 60; } catch { return false; }
}

function sameEntry(row, target) {
    return row?.id === target.id && row.userId === target.userId && row.workspaceId === target.workspaceId &&
        row.description === target.description && !row.taskId && !row.approvalRequestId &&
        (target.projectId ? row.projectId === target.projectId && minute(row.timeInterval?.duration) &&
            !row.tagIds?.length && row.billable === false : !row.projectId) &&
        row.isLocked === false && interval(row.timeInterval);
}

function scopedInput(name, input, target) {
    if (name === "timeEntries.listForUser" && target.projectId) return { ...input, project: target.projectId };
    if (!name.startsWith("reports.")) return input;
    const report = { ...input, description: target.description };
    if (target.projectId) {
        report.projects = { ids: [target.projectId], contains: "CONTAINS" };
        if (name === "reports.summary") report.summaryFilter = { groups: ["PROJECT", "USER"] };
    }
    return report;
}

// Empty lists are valid for a manager or holiday lookup. For an entry lookup
// the seeded minute must be visible. Never promote an unrelated or empty report.
function confirmed(name, value, target, roster) {
    if (name === "memberProfiles.get") {
        return typeof value?.name === "string" && value.name === roster.get(target.userId)?.name &&
            (value.userId === undefined || value.userId === target.userId);
    }
    if (name === "users.findUserTeamManagers") return Array.isArray(value) && value.every((v) => roster.has(v?.id));
    if (name === "holidays.listInPeriod") return Array.isArray(value) && value.every((v) =>
        valid(v?.id) && (v.workspaceId === undefined || v.workspaceId === target.workspaceId));
    // The corrected getUserCapacityTotal operation explicitly permits an empty HTTP 200 body.
    if (name === "scheduling.getUserCapacity") return value == null || (value.userId === target.userId &&
        (value.workspaceId === undefined || value.workspaceId === target.workspaceId));
    if (name === "timeEntries.get") return sameEntry(value, target);
    if (name === "timeEntries.listForUser" || name === "timeEntries.getMultipleTimeEntries") {
        return Array.isArray(value) && value.length === 1 && sameEntry(value[0], target);
    }
    if (value?.totals?.length !== 1 || value.totals[0]?.entriesCount !== 1 || value.totals[0]?.totalTime !== 60) return false;
    if (name === "reports.detailed") {
        const entries = detailedEntries(value);
        const row = entries[0];
        return entries.length === 1 && (row?._id ?? row?.id ?? row?.get_id) === target.id &&
            row.userId === target.userId && row.description === target.description &&
            !row.taskId && interval(row.timeInterval) && (target.projectId
                ? row.projectId === target.projectId && row.timeInterval.duration === 60 && row.billable === false &&
                    !row.approvalRequestId && !row.tagIds?.length && row.isLocked === false
                : !row.projectId);
    }
    const group = value.groupOne?.[0];
    if (value.groupOne?.length !== 1 || group?.duration !== 60) return false;
    if (target.projectId) {
        const child = group.children?.[0];
        if (group.children?.length !== 1 || child?.duration !== 60) return false;
        if (name === "reports.summary") return group._id === target.projectId && child._id === target.userId;
        const day = slot.start.slice(0, 10);
        return name === "reports.weekly" && group._id === target.userId && child._id === target.projectId &&
            [group.days, child.days, value.totalsByDay].every((days) => Array.isArray(days) &&
                days.filter((d) => d?.date === day).length === 1 &&
                days.every((d) => d?.duration === (d?.date === day ? 60 : 0)));
    }
    if (name === "reports.weekly") return group._id === target.userId;
    return name === "reports.summary" && group._id === null;
}

// Consume one exact final request for each observation or fixture operation.
// The POSTs in the read set are a single-ID batch lookup and three explicit hidden reports.
export function createOtherAccessProbe(check = false, managerVisibility, publicEntry = false) {
    if (managerVisibility !== undefined && !["all", "public", "own"].includes(managerVisibility)) {
        throw new Error("unexpected_manager_visibility");
    }
    let pending;
    function beforeRequest({ role, op, url, dataSent }) {
        const expected = pending;
        pending = undefined;
        if (!expected && role === "owner" && op.name === "workspaces.get" && op.method === "GET" &&
            !url.search && dataSent === undefined) return;
        url.searchParams.sort();
        if (!expected || role !== expected.role || op.name !== expected.name || op.method !== expected.method ||
            url.href !== expected.url || !isDeepStrictEqual(dataSent, expected.body)) throw new Error("unexpected_other_request");
    }
    async function execute(ctx) {
        async function send(role, name, request = {}) {
            const op = operations().get(name);
            const [resource, method] = name.split(".");
            const fixtureWrite = role === "owner" && (name === "timeEntries.delete" ||
                (publicEntry && ["projects.create", "projects.update", "projects.delete"].includes(name)));
            if (pending || !roleNames.includes(role) || !op?.path.startsWith("/workspaces/{workspaceId}") ||
                (op.effect !== "read" && name !== "timeEntries.create" && !fixtureWrite)) {
                throw new Error("unexpected_other_operation");
            }
            const fields = { ...request, workspaceId: ctx.workspaceId };
            const path = op.path.replace(/\{(\w+)\}/g, (_, key) => {
                const id = fields[key];
                if (!valid(id)) throw new Error("invalid_other_target");
                delete fields[key];
                return id;
            });
            const url = new URL(op.server + path);
            const query = op.method === "GET" || op.method === "DELETE";
            if (query) for (const [key, value] of Object.entries(fields)) url.searchParams.set(key, String(value));
            url.searchParams.sort();
            pending = { role, name, method: op.method, url: url.href, body: query ? undefined : structuredClone(fields) };
            try {
                const data = await ctx.clients[role].workspace(ctx.workspaceId)[resource][method](request);
                if (pending) throw new Error("missing_other_wire_check");
                return data;
            } finally {
                pending = undefined;
            }
        }
        return await otherAccess(ctx, send, check, managerVisibility, publicEntry);
    }
    return { execute, beforeRequest };
}

// A disposable project is the only extra write scope for --public-entry.
// Never archive a changed fixture, a project in use or an unconfirmed ID.
async function temporaryProject(ctx, owner, users, issued) {
    const { mark, last, workspaceId, prefix } = ctx;
    const owners = users.filter((u) => u.status === "ACTIVE" && u.roles?.some((r) => r.role === roleCode.owner));
    if (owners.length !== 1) throw new Error("ambiguous_other_owner");
    const name = prefix + "other-project";
    const empty = (rows) => Array.isArray(rows) && !rows.length && last().lastPage !== false;
    async function absent() {
        mark("other-project-absence");
        for (const archived of [false, true]) {
            if (!empty(await owner("projects.list", { name, archived, "page-size": 1 }))) {
                throw new Error("other_project_present");
            }
        }
    }
    await absent();
    mark("other-project-create");
    const created = await owner("projects.create", { name, isPublic: true, billable: false });
    const projectId = created?.id;
    if (last().status !== 201 || !valid(projectId) || issued.has(projectId)) throw new Error("unconfirmed_other_project");
    issued.add(projectId);
    const ref = { projectId };
    function confirm(row, archived, unused) {
        if (row?.id !== projectId || row.name !== name || row.workspaceId !== workspaceId || row.archived !== archived ||
            row.public !== true || row.billable !== false || row.template || row.clientId || row.userGroupIds?.length ||
            (unused && row.duration !== "PT0S") || !Array.isArray(row.memberships) || row.memberships.some((m) =>
                m.userId !== owners[0].id || m.membershipStatus !== "ACTIVE" || (m.targetId && m.targetId !== projectId))) {
            throw new Error("changed_other_project");
        }
    }
    confirm(created, false, true);
    async function active(unused) {
        mark("other-project-check");
        confirm(await owner("projects.get", ref), false, unused);
    }
    async function remove() {
        mark("other-project-check");
        const running = await owner("timeEntries.listInProgress", { "page-size": 200 });
        if (!Array.isArray(running) || last().lastPage !== true || running.some((e) => e?.projectId === projectId)) {
            throw new Error("other_project_in_use");
        }
        for (const enabled of [false, true]) {
            if (!empty(await owner("tasks.list", { projectId, "is-active": enabled, "page-size": 1 }))) {
                throw new Error("other_project_in_use");
            }
        }
        await active(true);
        mark("other-project-cleanup");
        confirm(await owner("projects.update", { projectId, name, archived: true, isPublic: true }), true, true);
        confirm(await owner("projects.delete", ref), true, true);
        await absent();
    }
    return { projectId, active, remove };
}

async function otherAccess(ctx, send, check, managerVisibility, publicEntry) {
    const { workspace, workspaceId, prefix, clients, calls, mark, last } = ctx;
    const settings = workspace.workspaceSettings;
    if ((settings.onlyAdminsSeeAllTimeEntries === true) !== (managerVisibility !== undefined)) {
        throw new Error("unconfirmed_manager_visibility");
    }
    if (!valid(workspaceId) || workspace.id !== workspaceId || !/^zz-sdk-test-\d{17}-$/.test(prefix) ||
        settings.lockTimeEntries !== null || settings.automaticLock !== null ||
        ["forceProjects", "forceTasks", "forceTags", "forceDescription"].some((key) => settings[key] !== false)) {
        throw new Error("unexpected_other_settings");
    }
    const owner = (name, input) => send("owner", name, input);
    mark("other-listeners");
    const listeners = await owner("webhooks.list");
    if (listeners?.workspaceWebhookCount !== 0 || !Array.isArray(listeners.webhooks) || listeners.webhooks.length) {
        throw new Error("unexpected_other_listener");
    }
    mark("other-roster");
    const users = await owner("users.list", { "include-roles": true, "page-size": 200 });
    if (!Array.isArray(users) || last().lastPage === false || !users.every((user) => valid(user?.id))) {
        throw new Error("incomplete_other_roster");
    }
    const roster = new Map(users.map((user) => [user.id, user]));
    if (roster.size !== users.length) throw new Error("duplicate_other_user");
    const entries = new Map(), actors = new Set(), issued = new Set([workspaceId, ...roster.keys()]);
    const observations = [];
    const reads = publicEntry ? publicReads : counterpartReads;
    const project = publicEntry ? await temporaryProject(ctx, owner, users, issued) : undefined;
    try {
        if (project) await project.active(true);
        // Multiple members can have the same role. Only the verified synthetic entries establish authorship.
        for (const role of roleNames) {
            mark("other-identity");
            const description = prefix + "other-" + role.replace("_", "-");
            const scope = project ? { projectId: project.projectId, billable: false } : {};
            const entry = await send(role, "timeEntries.create", { ...slot, description, ...scope });
            if (last().status !== 201 || !valid(entry?.id) || issued.has(entry.id) || !valid(entry.userId) ||
                !sameEntry(entry, { id: entry.id, userId: entry.userId, description, workspaceId, ...scope })) {
                throw new Error("unconfirmed_other_entry");
            }
            issued.add(entry.id);
            entries.set(role, entry);
            const user = roster.get(entry.userId);
            if (actors.has(entry.userId) || user?.status !== "ACTIVE" || !Array.isArray(user.roles) ||
                (role === "member" ? user.roles.length !== 0 : !user.roles.some((r) => r.role === roleCode[role]))) {
                throw new Error("incorrect_role_assignment");
            }
            actors.add(entry.userId);
        }
        if (project) await project.active(false);
        for (const role of roleNames) {
            const ws = clients[role].workspace(workspaceId);
            const actor = entries.get(role).userId;
            const target = entries.get(role === "owner" ? "member" : "owner");
            if (target.userId === actor) throw new Error("same_other_user");
            for (const [name, input, state] of queries(target, target.description)) {
                if (!reads.has(name)) continue;
                const op = operations().get(name);
                if (op.effect !== "read") throw new Error("not_scoped_read");
                const request = scopedInput(name, input, target);
                const entity = { ...state, subject: "other",
                    ...(project && { project: true, visibility: "public", archived: false }),
                    ...(role.endsWith("_manager") && managerVisibility && { managerEntryVisibility: managerVisibility }) };
                const prediction = check && ws.can(name, {
                    role, plan: workspace.featureSubscriptionType, settings, userId: actor, entity: { ...entity, userId: target.userId },
                });
                mark("other-attempt", { entity });
                const before = calls();
                let value, failure;
                try {
                    value = await send(role, name, request);
                } catch (error) {
                    if (![400, 403, 404, 405, 409, 422, 500, 501].includes(error?.statusCode)) throw error;
                    failure = error.statusCode;
                }
                const row = last();
                if (calls() !== before + 1 || row.role !== role || row.operationId !== op.operationId ||
                    (failure ? failure !== row.status : !(row.status >= 200 && row.status < 300))) {
                    throw new Error("other_operation_mismatch");
                }
                let status = failure === 403 ? "restricted" : "unknown";
                if (!failure && last().lastPage !== false && confirmed(name, value, target, roster)) {
                    status = "supported";
                    if (name === "scheduling.getUserCapacity" && value == null) row.observed = "empty-body";
                }
                observations.push({ row, status, prediction });
            }
        }
    } finally {
        let failed = false;
        for (const target of entries.values()) {
            try {
                mark("other-cleanup");
                const ref = { timeEntryId: target.id };
                if (!sameEntry(await owner("timeEntries.get", ref), target)) throw new Error("changed_other_entry");
                await owner("timeEntries.delete", ref);
                const remaining = await owner("timeEntries.listForUser", {
                    userId: target.userId, description: target.description, "page-size": 1,
                    ...(project && { project: project.projectId }),
                });
                if (!Array.isArray(remaining) || remaining.length || last().lastPage === false) failed = true;
            } catch { failed = true; }
        }
        if (failed) throw new Error("other_cleanup_unconfirmed");
        if (project) await project.remove();
    }
    mark("other-settings");
    confirmSettings(ctx, await owner("workspaces.get"));
    if (observations.length !== roleNames.length * reads.size) throw new Error("incomplete_other_reads");
    const counts = { supported: 0, restricted: 0, unknown: 0, mismatches: 0 };
    for (const { row, status, prediction } of observations) {
        counts[status]++;
        if (status !== "unknown") row.case = check ? "other-verified" : "probe";
        if (check && status !== prediction.status) counts.mismatches++;
    }
    if (counts.mismatches) throw new Error("other_predictions_changed");
    return counts;
}

export function otherAccessOptions(flags) {
    const allowed = ["--other", "--verify", "--manager-all", "--manager-public", "--manager-own", "--public-entry"];
    const managers = flags.filter((flag) => flag.startsWith("--manager-"));
    if (!flags.includes("--other") || flags.some((flag) => !allowed.includes(flag)) ||
        managers.length > 1 || new Set(flags).size !== flags.length) throw new Error("invalid_other_flags");
    return { check: flags.includes("--verify"), managerVisibility: managers[0]?.slice(10), publicEntry: flags.includes("--public-entry") };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const flags = process.argv.slice(2);
    const feature = verify ? "capabilities-validation" : "capabilities";
    if (!flags.includes("--other") && !flags.includes("--public-entry")) {
        await runElevation(feature, "access", probeAccess).catch(failRun);
    } else try {
        const { check, managerVisibility, publicEntry } = otherAccessOptions(flags);
        const { execute, beforeRequest } = createOtherAccessProbe(check, managerVisibility, publicEntry);
        await runElevation(feature, publicEntry ? "access-public-entry" : "access", async (ctx) => {
            console.info("Other-user reads", await execute(ctx));
        }, { beforeRequest });
    } catch (error) { failRun(error); }
}
