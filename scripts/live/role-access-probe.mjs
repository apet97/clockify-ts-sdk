#!/usr/bin/env node
// Measures which public Clockify routes each workspace role may call under one settings profile.
// A row holds the method, the route template, a fixed case name, the role, the profile, the plan, the HTTP status,
// Clockify's error code and one observation from a fixed vocabulary. No response body, id or name is kept.
//
//   node scripts/live/role-access-probe.mjs plan
//   node scripts/live/role-access-probe.mjs setup    --state <file>
//   node scripts/live/role-access-probe.mjs run      --state <file> --role member --profile a --matrix <file> [--only <groups>]
//   node scripts/live/role-access-probe.mjs teardown --state <file>
//   node scripts/live/role-access-probe.mjs verify-clean --state <file>
//
// The workspace id and one API key per role come from the environment (see ROLE_KEYS). The state file holds the ids of
// the fixtures, so it stays outside the repository.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const API = "https://api.clockify.me/api/v1";
const REPORTS = "https://reports.api.clockify.me/v1";
const W = "/workspaces/{workspaceId}";
export const FIXTURE_PREFIX = "zz-roleprobe";

export const ROLES = Object.freeze(["owner", "member", "project_manager", "team_manager"]);
// The manager account is a project manager; the team manager is an account of its own, team manager of all users.
export const ROLE_KEYS = Object.freeze({
    owner: "CLOCKIFY_OWNER_API_KEY",
    member: "CLOCKIFY_MEMBER_API_KEY",
    project_manager: "CLOCKIFY_MANAGER_API_KEY",
    team_manager: "CLOCKIFY_TEAM_MANAGER_API_KEY",
});
const ACCOUNT = Object.freeze({ owner: "owner", member: "member", project_manager: "manager", team_manager: "team_manager" });
// The role whose records the role under test reads, edits and approves as "somebody else".
const OTHER = Object.freeze({ owner: "member", member: "manager", project_manager: "member", team_manager: "member" });

// A profile is a state of the workspace settings. The switches are set in the web app before the run; the probe only
// labels its rows. Groups that a profile's switches cannot reach are measured in profile a alone; the required_fields
// group is measured in profile f alone, because its cases answer like the other entry cases everywhere else. Profiles g,
// h and i each hold the groups that repeat refused cases with the switch that allows them on.
export const PROFILES = Object.freeze({
    a: { label: "Starting state", groups: "all" },
    b: {
        label: "Access projects information off for Member and Team manager, Task required",
        groups: ["identity", "projects", "tasks", "tags_clients", "entries", "reports", "people"],
    },
    c: {
        label: "Create projects and clients, Create tasks on projects and Create tags off for Member, Project manager and Team manager",
        groups: ["identity", "projects", "tasks", "tags_clients"],
    },
    d: {
        label: "Whose time and expenses can this role see: Their own only, for Member, Project manager and Team manager",
        groups: ["identity", "entries", "reports", "approvals", "expenses", "people"],
    },
    e: {
        label: "Access reports and Access team information off for Member, Project manager and Team manager; View project status off for Member and Team manager",
        groups: ["identity", "projects", "tasks", "reports", "people", "scheduling"],
    },
    f: { label: "Tag and Description required, Kiosk off", groups: ["required_fields"] },
    g: {
        label: "View everyone's assignments on for Member and Team manager, Edit time and expenses for others on for Team manager",
        groups: ["switches_on", "expenses_for_others_on"],
    },
    h: { label: "View hourly rates and amounts on for Project manager", groups: ["rates_on", "project_rate_on"] },
    i: { label: "Approve timesheets on for Project manager and off for Team manager", groups: ["approver_on"] },
});
const ONE_PROFILE_GROUPS = Object.freeze(["required_fields", "switches_on", "rates_on", "project_rate_on", "expenses_for_others_on", "approver_on"]);
// These groups use no fixture: a run of them alone needs no setup and no teardown.
const NO_FIXTURE_GROUPS = Object.freeze([
    "switches_on",
    "sharing",
    "more_writes",
    "single_reads",
    "approval_withdraw",
    "rates_on",
    "manage_writes",
    "own_resubmit",
    "team_writes",
    "expense_approvals",
    "expense_resubmit",
    "expenses_for_others_on",
    "approver_on",
    "others_writes",
    "named_writes",
    "manager_rights",
    "admin_writes",
    "others_project_writes",
    "project_rate_on",
]);
// An invoice and a webhook that do not exist: a 403 for them is a refusal that comes before the lookup.
const UNKNOWN_ID = "5f5f5f5f5f5f5f5f5f5f5f5f";
const FAR_START = "2099-06-01T00:00:00Z";
const FAR_END = "2099-06-03T00:00:00Z";

export class ProbeStop extends Error {
    constructor(reason, detail) {
        super(detail === undefined ? reason : reason + ": " + detail);
        this.name = "ProbeStop";
        this.reason = reason;
    }
}

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// One request at a time, at least minIntervalMs apart. A 429, a 401, a route that does not exist (405, or 404 with code
// 3000) and a second 5xx stop the run; any other 4xx is an answer and is never sent again. With retryServerError false
// the first 5xx or network error stops the run. With a reserve, measuring stops that many requests before the budget,
// and startCleanup() lets the cleanup spend them. onRequest receives one line per request sent; meta (from the caller)
// names the account, the method, the route template, the step, and the statuses to accept as answers (401). A budget,
// reserve or interval that is not a whole number in range stops the run here, before anything is sent.
export function createPacedClient({ fetchImpl = fetch, minIntervalMs = 1100, budget = 120, reserve = 0, retryServerError = true, onRequest, sleep = defaultSleep, now = Date.now } = {}) {
    if (!Number.isInteger(budget) || budget < 1) throw new ProbeStop("invalid_limits", "budget " + budget);
    if (!Number.isInteger(reserve) || reserve < 0 || reserve >= budget) throw new ProbeStop("invalid_limits", "reserve " + reserve);
    if (!Number.isFinite(minIntervalMs) || minIntervalMs < 0) throw new ProbeStop("invalid_limits", "interval " + minIntervalMs);
    let count = 0;
    let last = 0;
    let cleaning = false;
    async function send(url, init, meta) {
        if (count >= budget) throw new ProbeStop("budget_exhausted", String(budget));
        if (!cleaning && count >= budget - reserve) throw new ProbeStop("measure_budget_exhausted", String(budget - reserve));
        const wait = last + minIntervalMs - now();
        if (wait > 0) await sleep(wait);
        count += 1;
        last = now();
        const line = (status) =>
            onRequest?.({ n: count, at: new Date(last).toISOString(), role: meta?.account ?? null, method: meta?.method ?? init?.method ?? "GET", pathTemplate: meta?.route ?? null, status, ms: now() - last, step: meta?.step ?? "" });
        let response;
        try {
            response = await fetchImpl(url, init);
        } catch (error) {
            line(null);
            throw error;
        }
        line(response.status);
        return response;
    }
    async function attempt(url, init, meta) {
        try {
            return await send(url, init, meta);
        } catch (error) {
            if (error instanceof ProbeStop) throw error;
            return null;
        }
    }
    async function request(url, init, meta) {
        let response = await attempt(url, init, meta);
        if (!retryServerError) {
            if (response === null) throw new ProbeStop("network_error");
            if (response.status >= 500) throw new ProbeStop("server_error", String(response.status));
        }
        if (response === null || response.status >= 500) {
            await sleep(5000);
            response = await attempt(url, init, meta);
            if (response === null) throw new ProbeStop("network_error");
            if (response.status >= 500) throw new ProbeStop("server_error", String(response.status));
        }
        if (response.status === 429) throw new ProbeStop("rate_limited", response.headers.get("retry-after") ?? "");
        if (response.status === 401 && !meta?.accept?.includes(401)) throw new ProbeStop("unauthorized");
        if (response.status === 405) throw new ProbeStop("dead_route");
        const text = await response.text();
        let body = null;
        if (text !== "") {
            try {
                body = JSON.parse(text);
            } catch {
                body = text;
            }
        }
        if (response.status === 404 && body?.code === 3000) throw new ProbeStop("dead_route");
        return { status: response.status, body };
    }
    return {
        request,
        startCleanup() {
            cleaning = true;
        },
        get count() {
            return count;
        },
    };
}

const OBSERVED = /^[a-z0-9_+,]{1,80}$/;
const HAS_ID = /[0-9a-f]{24}/i;

// Keeps the eight public fields of a row and refuses anything that could carry an id or a name.
export function createRecorder({ role, profile, plan }) {
    if (!ROLES.includes(role)) throw new Error("unknown role");
    if (!Object.hasOwn(PROFILES, profile)) throw new Error("unknown profile");
    const rows = [];
    return {
        rows,
        record(probeCase, response, observed) {
            if (HAS_ID.test(probeCase.route) || !probeCase.route.startsWith("/")) throw new Error("the route must be a template");
            const status = response === null ? null : response.status;
            const code = response !== null && Number.isInteger(response.body?.code) ? response.body.code : null;
            const row = { case: probeCase.id, method: probeCase.method, route: probeCase.route, role, profile, plan, status, code };
            if (observed !== undefined && observed !== null) {
                if (!OBSERVED.test(observed) || HAS_ID.test(observed)) throw new Error("the observation is not from the fixed vocabulary");
                row.observed = observed;
            }
            rows.push(row);
            return row;
        },
    };
}

export function workspaceFingerprint(workspaceId) {
    return "sha256:" + createHash("sha256").update(workspaceId).digest("hex");
}

// Replaces the rows of the same role, profile and case, and keeps the file in one order whatever the order of the runs.
// A run record names the groups of one role and profile measured on one day: the groups sent again move to the record
// of this run's day, and the others keep the day they were measured on. Groups outside the probe's (the write-semantics
// round's) follow the probe's, by name.
export function mergeMatrix(matrix, { role, profile, plan, groups, rows, workspace, measuredOn }) {
    const replaced = new Set(rows.map((row) => row.case));
    const probeGroups = [...new Set(PROBE_CASES.map((probeCase) => probeCase.group))];
    const inOrder = (list) => [...probeGroups.filter((group) => list.includes(group)), ...[...new Set(list)].filter((group) => !probeGroups.includes(group)).sort()];
    const sent = new Set(groups);
    const ours = (run) => run.role === role && run.profile === profile;
    const runs = (matrix?.runs ?? []).map((run) => (ours(run) ? { ...run, groups: run.groups.filter((group) => !sent.has(group)) } : run)).filter((run) => run.groups.length);
    const sameDay = runs.find((run) => ours(run) && run.measuredOn === measuredOn);
    if (sameDay) sameDay.groups = inOrder([...sameDay.groups, ...groups]);
    else if (groups.length) runs.push({ role, profile, groups: inOrder(groups), measuredOn });
    const next = {
        schemaVersion: 1,
        purpose:
            "Which public Clockify API routes each workspace role may call under each settings profile, measured in a role-test workspace. status is the HTTP status; code is the number in Clockify's error body; observed is one word about what the answer held.",
        workspace: workspace ?? matrix?.workspace ?? null,
        plan: plan ?? matrix?.plan ?? null,
        profiles: Object.fromEntries(Object.entries(PROFILES).map(([id, value]) => [id, value.label])),
        runs,
        rows: [...(matrix?.rows ?? []).filter((row) => !(row.role === role && row.profile === profile && replaced.has(row.case))), ...rows],
    };
    const caseOrder = new Map(PROBE_CASES.map((probeCase, index) => [probeCase.id, index]));
    const key = (row) => [row.profile, String(ROLES.indexOf(row.role)), String(caseOrder.get(row.case) ?? 999).padStart(3, "0")].join("|");
    next.runs.sort((left, right) => (left.profile + ROLES.indexOf(left.role)).localeCompare(right.profile + ROLES.indexOf(right.role)) || String(left.measuredOn).localeCompare(String(right.measuredOn)));
    next.rows.sort((left, right) => key(left).localeCompare(key(right)));
    return next;
}

const idOf = (body) => (body && typeof body === "object" ? (body.id ?? body.approvalRequest?.id ?? body.request?.id ?? null) : null);
const ok = (response) => response !== null && response.status >= 200 && response.status < 300;
const listOf = (body, ...keys) => {
    if (Array.isArray(body)) return body;
    for (const key of keys) {
        const value = key.split(".").reduce((node, part) => node?.[part], body);
        if (Array.isArray(value)) return value;
    }
    return [];
};
const iso = (date) => date.toISOString().replace(/\.\d{3}Z$/, "Z");
const at = (day, offsetDays, hour) => iso(new Date(Date.parse(day + "T00:00:00Z") + offsetDays * 86400000 + hour * 3600000));

function sees(c, body) {
    const ids = new Set(listOf(body).map((row) => row.id));
    const seen = ["joined", "hidden", "public"].filter((name) => ids.has(c.fx.projects[name]));
    return seen.length ? "sees_" + seen.join("+") : "sees_none";
}

function define(id, group, method, route, run) {
    return { id, group, method, route, run };
}

// The helpers of the cases that write on records made for them.
const weeksAfter = (week, weeks) => at(week, 7 * weeks, 0).slice(0, 10);
const submittedPeriod = (c) => ({ period: c.fx.approvalPeriod, periodStart: at(c.week, 0, 0) });
async function madeByRoleOrOwner(c, route, json) {
    const own = await c.call("POST", route, { json });
    if (ok(own)) return idOf(own.body);
    const owners = await c.call("POST", route, { as: "owner", json });
    return ok(owners) ? idOf(owners.body) : null;
}
// The rate of a project is a field of the project update. The owner sets one rate and the role sends another, because an
// update that keeps the stored rate passes for a role that may not change it.
async function setProjectRate(c) {
    if (!c.more.project) return null;
    const body = (amount) => ({ name: c.more.projectName, isPublic: true, hourlyRate: { amount } });
    if (!ok(await c.call("PUT", W + "/projects/" + c.more.project, { as: "owner", json: body(100) }))) return null;
    const response = await c.call("PUT", W + "/projects/" + c.more.project, { json: body(200) });
    return { response, observed: ok(response) ? (response.body?.hourlyRate?.amount === 200 ? "rate_set" : "rate_not_set") : undefined };
}
// A public project of the owner with one task, for a project manager who does not manage it. The other roles are
// measured on a project of others by the cases of the earlier groups, and the owner manages every project.
async function projectOfOwner(c) {
    if (c.role !== "project_manager") return null;
    if (c.made.projectOfOwner !== undefined) return c.made.projectOfOwner;
    c.made.projectOfOwner = null;
    const created = await c.call("POST", W + "/projects", { as: "owner", json: { name: c.name("project-of-owner"), isPublic: true } });
    if (!ok(created)) return null;
    const id = idOf(created.body);
    c.made.projects.push(id);
    const taskName = c.name("task-of-owner");
    const task = await c.call("POST", W + "/projects/" + id + "/tasks", { as: "owner", json: { name: taskName } });
    if (!ok(task)) return null;
    c.made.projectOfOwner = { route: W + "/projects/" + id, owner: created.body.memberships?.[0]?.userId ?? c.other, task: idOf(task.body), taskName };
    return c.made.projectOfOwner;
}
const onProjectOfOwner = (run) => async (c) => {
    const project = await projectOfOwner(c);
    return project ? run(c, project) : null;
};
const setTaskRate = (c, kind) => (c.more.project && c.more.task ? c.call("PUT", W + "/projects/" + c.more.project + "/tasks/" + c.more.task + "/" + kind, { json: { amount: 100 } }) : null);
// The cost rate of the account that created the project, which is a member of it.
const setMemberCostRate = (c) => (c.more.project && c.manager ? c.call("PUT", W + "/projects/" + c.more.project + "/users/" + c.manager + "/cost-rate", { json: { amount: 100 } }) : null);
const expenseForm = (c, userId, date) => ({ amount: "12.5", categoryId: c.more.categoryId, date, userId, projectId: c.more.project, notes: FIXTURE_PREFIX });
async function createExpenseForOther(c) {
    if (!c.more.project || !c.more.categoryId) return null;
    const response = await c.call("POST", W + "/expenses", { form: expenseForm(c, c.other, at(weeksAfter(c.otherWeek, 2), 4, 0)) });
    if (ok(response)) {
        c.made.otherExpense = idOf(response.body);
        c.made.expenses.push(c.made.otherExpense);
    }
    return { response };
}
async function ownerLogsForOther(c, week, what) {
    const projectId = c.more.project ?? c.openProject;
    if (!projectId) return false;
    const entry = await c.call("POST", W + "/user/" + c.other + "/time-entries", { as: "owner", json: { start: at(week, 3, 9), end: at(week, 3, 10), projectId, description: FIXTURE_PREFIX + " " + what } });
    if (ok(entry)) c.made.otherEntries.push(idOf(entry.body));
    return ok(entry);
}
// One shared report, not public, over a week far in the future so that it holds no time.
const sharedReportBody = (name) => ({
    name,
    type: "SUMMARY",
    isPublic: false,
    filter: { exportType: "JSON_V1", dateRangeStart: "2099-06-01T00:00:00Z", dateRangeEnd: "2099-06-08T00:00:00Z", summaryFilter: { groups: ["USER"] } },
});
const add = (list, id) => {
    if (id && !list.includes(id)) list.push(id);
};
// The workspace as the owner reads it, once per pass: its rates and its currency.
async function workspaceOf(c) {
    if (c.made.workspace === undefined) {
        const response = await c.call("GET", W, { as: "owner" });
        c.made.workspace = ok(response) ? response.body : null;
    }
    return c.made.workspace;
}
// The profile of a user gets the daily working time it already has, so that a success changes nothing.
async function sameCapacity(c, userId) {
    const profile = await c.call("GET", W + "/member-profile/" + userId, { as: "owner" });
    if (!ok(profile) || !profile.body?.workCapacity) return null;
    return c.call("PATCH", W + "/member-profile/" + userId, { json: { workCapacity: profile.body.workCapacity } });
}
const policyBody = (name) => ({
    name,
    timeUnit: "DAYS",
    allowNegativeBalance: true,
    everyoneIncludingNew: true,
    color: "#8BC34A",
    approve: { requiresApproval: true, teamManagers: true, specificMembers: false, userIds: [] },
    users: { contains: "CONTAINS", ids: [], status: "ALL" },
    userGroups: { contains: "CONTAINS", ids: [], status: "ALL" },
});

// Every case is one request by the role under test. A case whose prerequisite did not exist records a null status.
export const PROBE_CASES = Object.freeze([
    define("user.current", "identity", "GET", "/user", (c) => c.call("GET", "/user")),
    define("workspaces.list", "identity", "GET", "/workspaces", async (c) => {
        const response = await c.call("GET", "/workspaces");
        const settings = listOf(response.body).find((row) => row.id === c.workspaceId)?.workspaceSettings;
        return { response, observed: typeof settings?.forceTasks === "boolean" ? "settings_visible" : "settings_missing" };
    }),
    define("workspace.get", "identity", "GET", W, async (c) => {
        const response = await c.call("GET", W);
        return { response, observed: ok(response) ? (typeof response.body?.workspaceSettings?.forceTasks === "boolean" ? "settings_visible" : "settings_missing") : undefined };
    }),

    define("projects.list", "projects", "GET", W + "/projects", async (c) => {
        const response = await c.call("GET", W + "/projects", { query: { "page-size": "200" } });
        return { response, observed: ok(response) ? sees(c, response.body) : undefined };
    }),
    define("projects.list_hydrated", "projects", "GET", W + "/projects?hydrated=true", async (c) => {
        const response = await c.call("GET", W + "/projects", { query: { hydrated: "true", "page-size": "200" } });
        if (!ok(response)) return { response };
        const tasks = listOf(response.body).some((row) => Array.isArray(row.tasks) && row.tasks.some((task) => task.id && task.name));
        return { response, observed: sees(c, response.body) + (tasks ? ",tasks_embedded" : ",no_tasks") };
    }),
    define("projects.list_mine", "projects", "GET", W + "/projects?users={userId}&contains-user=true", async (c) => {
        const response = await c.call("GET", W + "/projects", { query: { users: c.self, "contains-user": "true", "page-size": "200" } });
        return { response, observed: ok(response) ? sees(c, response.body) : undefined };
    }),
    define("projects.list_public", "projects", "GET", W + "/projects?access=PUBLIC", async (c) => {
        const response = await c.call("GET", W + "/projects", { query: { access: "PUBLIC", "page-size": "200" } });
        return { response, observed: ok(response) ? sees(c, response.body) : undefined };
    }),
    define("project.get_joined", "projects", "GET", W + "/projects/{projectId}", (c) => c.call("GET", W + "/projects/" + c.fx.projects.joined)),
    define("project.get_hidden", "projects", "GET", W + "/projects/{projectId}", (c) => c.call("GET", W + "/projects/" + c.fx.projects.hidden)),
    define("project.get_public", "projects", "GET", W + "/projects/{projectId}", (c) => c.call("GET", W + "/projects/" + c.fx.projects.public)),
    define("project.update_joined", "projects", "PUT", W + "/projects/{projectId}", (c) =>
        c.call("PUT", W + "/projects/" + c.fx.projects.joined, { json: { name: c.fx.names.joined, isPublic: false, billable: false, note: "edited by the probe" } }),
    ),
    define("project.estimate_joined", "projects", "PATCH", W + "/projects/{projectId}/estimate", (c) =>
        c.call("PATCH", W + "/projects/" + c.fx.projects.joined + "/estimate", {
            json: { timeEstimate: { active: true, estimate: "PT10H", type: "MANUAL", includeNonBillable: true }, budgetEstimate: { active: false } },
        }),
    ),
    define("project.add_member_joined", "projects", "POST", W + "/projects/{projectId}/memberships", (c) =>
        c.call("POST", W + "/projects/" + c.fx.projects.joined + "/memberships", { json: { userIds: [c.other] } }),
    ),

    define("tasks.list_joined", "tasks", "GET", W + "/projects/{projectId}/tasks", async (c) => {
        const response = await c.call("GET", W + "/projects/" + c.fx.projects.joined + "/tasks", { query: { "page-size": "200" } });
        return { response, observed: ok(response) ? (listOf(response.body).some((row) => row.id === c.fx.tasks.joined) ? "has_task" : "empty") : undefined };
    }),
    define("tasks.list_hidden", "tasks", "GET", W + "/projects/{projectId}/tasks", (c) => c.call("GET", W + "/projects/" + c.fx.projects.hidden + "/tasks")),
    define("tasks.list_public", "tasks", "GET", W + "/projects/{projectId}/tasks", async (c) => {
        const response = await c.call("GET", W + "/projects/" + c.fx.projects.public + "/tasks", { query: { "page-size": "200" } });
        return { response, observed: ok(response) ? (listOf(response.body).some((row) => row.id === c.fx.tasks.public) ? "has_task" : "empty") : undefined };
    }),
    define("task.get_joined", "tasks", "GET", W + "/projects/{projectId}/tasks/{taskId}", (c) =>
        c.call("GET", W + "/projects/" + c.fx.projects.joined + "/tasks/" + c.fx.tasks.joined),
    ),
    define("task.create_joined", "tasks", "POST", W + "/projects/{projectId}/tasks", async (c) => {
        const response = await c.call("POST", W + "/projects/" + c.fx.projects.joined + "/tasks", { json: { name: c.name("task") } });
        if (ok(response)) c.made.task = idOf(response.body);
        return { response };
    }),
    define("task.create_duplicate_name", "tasks", "POST", W + "/projects/{projectId}/tasks", (c) =>
        c.call("POST", W + "/projects/" + c.fx.projects.joined + "/tasks", { json: { name: c.fx.names.taskJoined } }),
    ),
    define("task.create_public", "tasks", "POST", W + "/projects/{projectId}/tasks", (c) =>
        c.call("POST", W + "/projects/" + c.fx.projects.public + "/tasks", { json: { name: c.name("task") } }),
    ),
    define("task.create_hidden", "tasks", "POST", W + "/projects/{projectId}/tasks", (c) =>
        c.call("POST", W + "/projects/" + c.fx.projects.hidden + "/tasks", { json: { name: c.name("task") } }),
    ),
    define("task.update_joined", "tasks", "PUT", W + "/projects/{projectId}/tasks/{taskId}", (c) =>
        c.call("PUT", W + "/projects/" + c.fx.projects.joined + "/tasks/" + c.fx.tasks.joined, { json: { name: c.fx.names.taskJoined, estimate: "PT3H", status: "ACTIVE" } }),
    ),

    define("tags.list", "tags_clients", "GET", W + "/tags", (c) => c.call("GET", W + "/tags")),
    define("tag.create", "tags_clients", "POST", W + "/tags", async (c) => {
        const response = await c.call("POST", W + "/tags", { json: { name: c.name("tag") } });
        if (ok(response)) c.made.tags.push(idOf(response.body));
        return { response };
    }),
    define("clients.list", "tags_clients", "GET", W + "/clients", (c) => c.call("GET", W + "/clients")),
    define("client.create", "tags_clients", "POST", W + "/clients", async (c) => {
        const response = await c.call("POST", W + "/clients", { json: { name: c.name("client") } });
        if (ok(response)) c.made.clients.push(idOf(response.body));
        return { response };
    }),

    define("timer.start_with_task", "entries", "POST", W + "/time-entries", async (c) => {
        const response = await c.call("POST", W + "/time-entries", {
            json: { start: iso(new Date()), projectId: c.fx.projects.joined, taskId: c.fx.tasks.joined, description: FIXTURE_PREFIX + " timer", tagIds: [c.fx.tag] },
        });
        if (ok(response)) c.made.entries.push(idOf(response.body));
        return { response };
    }),
    define("timer.stop_with_task", "entries", "PATCH", W + "/user/{userId}/time-entries", (c) =>
        c.call("PATCH", W + "/user/" + c.self + "/time-entries", { json: { end: iso(new Date()) } }),
    ),
    define("timer.start_without_task", "entries", "POST", W + "/time-entries", async (c) => {
        const response = await c.call("POST", W + "/time-entries", {
            json: { start: iso(new Date()), projectId: c.fx.projects.joined, description: FIXTURE_PREFIX + " timer", tagIds: [c.fx.tag] },
        });
        if (ok(response)) c.made.entries.push(idOf(response.body));
        c.flags.timerWithoutTask = ok(response);
        return { response };
    }),
    define("timer.stop_without_task", "entries", "PATCH", W + "/user/{userId}/time-entries", (c) =>
        c.flags.timerWithoutTask ? c.call("PATCH", W + "/user/" + c.self + "/time-entries", { json: { end: iso(new Date()) } }) : null,
    ),
    define("entry.create_today_complete", "entries", "POST", W + "/time-entries", async (c) => {
        const start = new Date(Date.now() - 3 * 3600000);
        const response = await c.call("POST", W + "/time-entries", {
            json: { start: iso(start), end: iso(new Date(start.getTime() + 1800000)), projectId: c.fx.projects.joined, taskId: c.fx.tasks.joined, description: FIXTURE_PREFIX + " complete", tagIds: [c.fx.tag] },
        });
        if (ok(response)) c.made.entries.push(idOf(response.body));
        return { response };
    }),
    define("entry.create_past_with_task", "entries", "POST", W + "/time-entries", async (c) => {
        const response = await c.call("POST", W + "/time-entries", {
            json: { start: at(c.week, 2, 9), end: at(c.week, 2, 10), projectId: c.fx.projects.joined, taskId: c.fx.tasks.joined, description: FIXTURE_PREFIX + " own" },
        });
        if (ok(response)) {
            c.made.entries.push(idOf(response.body));
            c.made.ownEntry = idOf(response.body);
        }
        return { response };
    }),
    define("entry.create_past_without_task", "entries", "POST", W + "/time-entries", async (c) => {
        const response = await c.call("POST", W + "/time-entries", {
            json: { start: at(c.week, 2, 11), end: at(c.week, 2, 12), projectId: c.fx.projects.joined, description: FIXTURE_PREFIX + " no task" },
        });
        if (ok(response)) c.made.entries.push(idOf(response.body));
        return { response };
    }),
    define("entry.create_past_without_project", "entries", "POST", W + "/time-entries", async (c) => {
        const response = await c.call("POST", W + "/time-entries", { json: { start: at(c.week, 2, 13), end: at(c.week, 2, 14), description: FIXTURE_PREFIX + " no project" } });
        if (ok(response)) c.made.entries.push(idOf(response.body));
        return { response };
    }),
    define("entry.create_past_bare", "entries", "POST", W + "/time-entries", async (c) => {
        const response = await c.call("POST", W + "/time-entries", {
            json: { start: at(c.week, 3, 13), end: at(c.week, 3, 14), projectId: c.fx.projects.joined, taskId: c.fx.tasks.joined },
        });
        if (ok(response)) c.made.entries.push(idOf(response.body));
        return { response };
    }),
    define("entry.create_on_hidden_project", "entries", "POST", W + "/time-entries", async (c) => {
        const response = await c.call("POST", W + "/time-entries", {
            json: { start: at(c.week, 3, 9), end: at(c.week, 3, 10), projectId: c.fx.projects.hidden, taskId: c.fx.tasks.hidden, description: FIXTURE_PREFIX + " hidden" },
        });
        if (ok(response)) c.made.entries.push(idOf(response.body));
        return { response };
    }),
    define("entry.create_on_public_project", "entries", "POST", W + "/time-entries", async (c) => {
        const response = await c.call("POST", W + "/time-entries", {
            json: { start: at(c.week, 3, 11), end: at(c.week, 3, 12), projectId: c.fx.projects.public, taskId: c.fx.tasks.public, description: FIXTURE_PREFIX + " public" },
        });
        if (ok(response)) c.made.entries.push(idOf(response.body));
        return { response };
    }),
    define("entry.get_own", "entries", "GET", W + "/time-entries/{timeEntryId}", (c) =>
        c.made.ownEntry ? c.call("GET", W + "/time-entries/" + c.made.ownEntry) : null,
    ),
    define("entry.update_own", "entries", "PUT", W + "/time-entries/{timeEntryId}", (c) =>
        c.made.ownEntry
            ? c.call("PUT", W + "/time-entries/" + c.made.ownEntry, {
                  json: { start: at(c.week, 2, 9), end: at(c.week, 2, 10), projectId: c.fx.projects.joined, taskId: c.fx.tasks.joined, description: FIXTURE_PREFIX + " own, edited" },
              })
            : null,
    ),
    define("entries.list_own_hydrated", "entries", "GET", W + "/user/{userId}/time-entries?hydrated=true", async (c) => {
        const response = await c.call("GET", W + "/user/" + c.self + "/time-entries", {
            query: { hydrated: "true", start: at(c.week, 0, 0), end: at(c.week, 7, 0), "page-size": "50" },
        });
        if (!ok(response)) return { response };
        const rows = listOf(response.body);
        const named = rows.some((row) => row.task?.id && row.task?.name && row.project?.id && row.project?.name);
        return { response, observed: rows.length === 0 ? "empty" : named ? "project_and_task_named" : "ids_only" };
    }),
    define("entries.list_other", "entries", "GET", W + "/user/{userId}/time-entries", async (c) => {
        const response = await c.call("GET", W + "/user/" + c.other + "/time-entries", {
            query: { start: at(c.otherWeek, 0, 0), end: at(c.otherWeek, 7, 0), "page-size": "50" },
        });
        return { response, observed: ok(response) ? (listOf(response.body).length ? "rows" : "empty") : undefined };
    }),
    define("entries.in_progress", "entries", "GET", W + "/time-entries/status/in-progress", (c) => c.call("GET", W + "/time-entries/status/in-progress")),
    define("entry.update_other", "entries", "PUT", W + "/time-entries/{timeEntryId}", (c) =>
        c.call("PUT", W + "/time-entries/" + c.fx.entries[c.otherAccount], {
            json: { start: at(c.otherWeek, 2, 9), end: at(c.otherWeek, 2, 10), projectId: c.fx.projects.joined, taskId: c.fx.tasks.joined, description: FIXTURE_PREFIX + " fixture" },
        }),
    ),
    define("entry.create_for_other", "entries", "POST", W + "/user/{userId}/time-entries", async (c) => {
        const response = await c.call("POST", W + "/user/" + c.other + "/time-entries", {
            json: { start: at(c.otherWeek, 4, 9), end: at(c.otherWeek, 4, 10), projectId: c.fx.projects.joined, taskId: c.fx.tasks.joined, description: FIXTURE_PREFIX + " for other" },
        });
        if (ok(response)) c.made.otherEntries.push(idOf(response.body));
        return { response };
    }),

    define("report.detailed_own", "reports", "POST", W + "/reports/detailed", async (c) => {
        const response = await c.call("POST", W + "/reports/detailed", {
            host: REPORTS,
            json: { dateRangeStart: at(c.ownFixtureWeek, 0, 0), dateRangeEnd: at(c.ownFixtureWeek, 7, 0), detailedFilter: { page: 1, pageSize: 50 }, users: { ids: [c.self], contains: "CONTAINS", status: "ALL" }, exportType: "JSON", amountShown: "HIDE_AMOUNT" },
        });
        if (!ok(response)) return { response };
        const rows = listOf(response.body, "timeentries", "timeEntries");
        return { response, observed: rows.length === 0 ? "empty" : rows.some((row) => row.taskId && row.taskName && row.projectId && row.projectName) ? "project_and_task_named" : "names_missing" };
    }),
    define("report.summary_own", "reports", "POST", W + "/reports/summary", (c) =>
        c.call("POST", W + "/reports/summary", {
            host: REPORTS,
            json: { dateRangeStart: at(c.ownFixtureWeek, 0, 0), dateRangeEnd: at(c.ownFixtureWeek, 7, 0), summaryFilter: { groups: ["PROJECT", "TASK"] }, users: { ids: [c.self], contains: "CONTAINS", status: "ALL" }, exportType: "JSON", amountShown: "HIDE_AMOUNT" },
        }),
    ),
    // A report asks for amounts unless it says otherwise; a role that may not see them is refused.
    define("report.summary_amounts", "reports", "POST", W + "/reports/summary", (c) =>
        c.call("POST", W + "/reports/summary", {
            host: REPORTS,
            json: { dateRangeStart: at(c.ownFixtureWeek, 0, 0), dateRangeEnd: at(c.ownFixtureWeek, 7, 0), summaryFilter: { groups: ["PROJECT", "TASK"] }, users: { ids: [c.self], contains: "CONTAINS", status: "ALL" }, exportType: "JSON" },
        }),
    ),
    define("report.detailed_everyone", "reports", "POST", W + "/reports/detailed", async (c) => {
        const response = await c.call("POST", W + "/reports/detailed", {
            host: REPORTS,
            json: { dateRangeStart: "2024-01-01T00:00:00Z", dateRangeEnd: "2024-03-01T00:00:00Z", detailedFilter: { page: 1, pageSize: 200 }, exportType: "JSON", amountShown: "HIDE_AMOUNT" },
        });
        if (!ok(response)) return { response };
        const rows = listOf(response.body, "timeentries", "timeEntries");
        return { response, observed: rows.length === 0 ? "empty" : rows.some((row) => row.userId && row.userId !== c.self) ? "rows_of_others" : "own_rows_only" };
    }),

    define("approvals.list_pending", "approvals", "GET", W + "/approval-requests", (c) => c.call("GET", W + "/approval-requests", { query: { status: "PENDING", "page-size": "50" } })),
    define("approval.submit_own", "approvals", "POST", W + "/approval-requests", async (c) => {
        const response = await c.call("POST", W + "/approval-requests", { json: { period: c.fx.approvalPeriod, periodStart: at(c.week, 0, 0) } });
        if (ok(response)) c.made.ownApproval = idOf(response.body);
        return { response };
    }),
    define("approval.withdraw_own", "approvals", "PATCH", W + "/approval-requests/{approvalRequestId}", async (c) => {
        if (!c.made.ownApproval) return null;
        const response = await c.call("PATCH", W + "/approval-requests/" + c.made.ownApproval, { json: { state: "WITHDRAWN_SUBMISSION" } });
        if (ok(response)) c.made.ownApproval = null;
        return { response };
    }),
    define("approval.approve_other", "approvals", "PATCH", W + "/approval-requests/{approvalRequestId}", async (c) => {
        const submitted = await c.call("POST", W + "/approval-requests/users/" + c.other, { as: "owner", json: { period: c.fx.approvalPeriod, periodStart: at(c.otherWeek, 0, 0) } });
        if (!ok(submitted)) return null;
        c.made.otherApproval = { id: idOf(submitted.body), state: "PENDING" };
        const response = await c.call("PATCH", W + "/approval-requests/" + c.made.otherApproval.id, { json: { state: "APPROVED" } });
        if (ok(response)) c.made.otherApproval.state = "APPROVED";
        return { response };
    }),

    define("time_off.policies_list", "time_off", "GET", W + "/time-off/policies", (c) => c.call("GET", W + "/time-off/policies")),
    define("time_off.request_own", "time_off", "POST", W + "/time-off/policies/{policyId}/requests", async (c) => {
        const response = await c.call("POST", W + "/time-off/policies/" + c.fx.policy + "/requests", {
            json: { note: FIXTURE_PREFIX, timeOffPeriod: { period: { start: c.timeOffDay, days: 1 } } },
        });
        if (ok(response)) c.made.ownTimeOff = idOf(response.body);
        return { response };
    }),
    define("time_off.requests_list", "time_off", "POST", W + "/time-off/requests", (c) =>
        c.call("POST", W + "/time-off/requests", { json: { page: 1, pageSize: 50, statuses: ["ALL"] } }),
    ),
    define("time_off.withdraw_own", "time_off", "DELETE", W + "/time-off/policies/{policyId}/requests/{requestId}", async (c) => {
        if (!c.made.ownTimeOff) return null;
        const response = await c.call("DELETE", W + "/time-off/policies/" + c.fx.policy + "/requests/" + c.made.ownTimeOff);
        if (ok(response)) c.made.ownTimeOff = null;
        return { response };
    }),
    define("time_off.approve_other", "time_off", "PATCH", W + "/time-off/policies/{policyId}/requests/{requestId}", async (c) => {
        const requested = await c.call("POST", W + "/time-off/policies/" + c.fx.policy + "/users/" + c.other + "/requests", {
            as: "owner",
            json: { note: FIXTURE_PREFIX, timeOffPeriod: { period: { start: at(c.timeOffDay, 1, 0).slice(0, 10), days: 1 } } },
        });
        if (!ok(requested)) return null;
        c.made.otherTimeOff = { id: idOf(requested.body), decided: false };
        const response = await c.call("PATCH", W + "/time-off/policies/" + c.fx.policy + "/requests/" + c.made.otherTimeOff.id, { json: { status: "APPROVED" } });
        if (ok(response)) c.made.otherTimeOff.decided = true;
        return { response };
    }),
    define("time_off.balance_own", "time_off", "GET", W + "/time-off/balance/user/{userId}", (c) => c.call("GET", W + "/time-off/balance/user/" + c.self)),

    define("expenses.list", "expenses", "GET", W + "/expenses", (c) => c.call("GET", W + "/expenses", { query: { "page-size": "50" } })),
    define("expenses.categories_list", "expenses", "GET", W + "/expenses/categories", (c) => c.call("GET", W + "/expenses/categories")),
    define("expense.create_own", "expenses", "POST", W + "/expenses", async (c) => {
        const response = await c.call("POST", W + "/expenses", {
            form: { amount: "12.5", categoryId: c.fx.category, date: at(c.week, 2, 0), userId: c.self, projectId: c.fx.projects.joined, notes: FIXTURE_PREFIX },
        });
        if (ok(response)) c.made.ownExpense = idOf(response.body);
        return { response };
    }),
    define("expense.delete_own", "expenses", "DELETE", W + "/expenses/{expenseId}", async (c) => {
        if (!c.made.ownExpense) return null;
        const response = await c.call("DELETE", W + "/expenses/" + c.made.ownExpense);
        if (ok(response)) c.made.ownExpense = null;
        return { response };
    }),

    define("scheduling.assignments_list", "scheduling", "GET", W + "/scheduling/assignments/all", (c) =>
        c.call("GET", W + "/scheduling/assignments/all", { query: { start: "2024-01-01T00:00:00Z", end: "2024-01-31T00:00:00Z", "page-size": "50" } }),
    ),
    define("scheduling.totals_own", "scheduling", "GET", W + "/scheduling/assignments/users/{userId}/totals", (c) =>
        c.call("GET", W + "/scheduling/assignments/users/" + c.self + "/totals", { query: { start: "2024-01-01T00:00:00Z", end: "2024-01-31T00:00:00Z" } }),
    ),

    define("users.list", "people", "GET", W + "/users", async (c) => {
        const response = await c.call("GET", W + "/users", { query: { "include-roles": "true", "page-size": "50" } });
        if (!ok(response)) return { response };
        const rows = listOf(response.body);
        const others = rows.some((row) => row.id !== c.self);
        const roles = rows.some((row) => Array.isArray(row.roles) && row.roles.length > 0);
        return { response, observed: (rows.length === 0 ? "empty" : others ? "others_listed" : "self_only") + (roles ? ",roles_listed" : ",no_roles") };
    }),
    define("groups.list", "people", "GET", W + "/user-groups", (c) => c.call("GET", W + "/user-groups")),
    define("users.managers_own", "people", "GET", W + "/users/{userId}/managers", async (c) => {
        const response = await c.call("GET", W + "/users/" + c.self + "/managers");
        return { response, observed: ok(response) ? (listOf(response.body).length ? "rows" : "empty") : undefined };
    }),
    define("member_profile.get_own", "people", "GET", W + "/member-profile/{userId}", (c) => c.call("GET", W + "/member-profile/" + c.self)),

    define("custom_fields.list", "admin", "GET", W + "/custom-fields", (c) => c.call("GET", W + "/custom-fields")),
    define("holidays.list", "admin", "GET", W + "/holidays", (c) => c.call("GET", W + "/holidays")),
    define("invoices.list", "admin", "GET", W + "/invoices", (c) => c.call("GET", W + "/invoices")),
    define("webhooks.list", "admin", "GET", W + "/webhooks", (c) => c.call("GET", W + "/webhooks")),
    define("shared_reports.list", "admin", "GET", W + "/shared-reports", (c) => c.call("GET", W + "/shared-reports", { host: REPORTS })),
    // One shared report of the role itself, not public, over a week far in the future so that it holds no time.
    define("shared_report.create_own", "sharing", "POST", W + "/shared-reports", async (c) => {
        const response = await c.call("POST", W + "/shared-reports", {
            host: REPORTS,
            json: sharedReportBody(c.name("shared report")),
        });
        if (ok(response)) c.made.sharedReport = idOf(response.body);
        return { response };
    }),
    define("shared_report.view_own", "sharing", "GET", "/shared-reports/{sharedReportId}", async (c) => {
        if (!c.made.sharedReport) return null;
        return c.call("GET", "/shared-reports/" + c.made.sharedReport, { host: REPORTS, query: { exportType: "JSON_V1" } });
    }),
    define("shared_report.delete_own", "sharing", "DELETE", W + "/shared-reports/{sharedReportId}", async (c) => {
        if (!c.made.sharedReport) return null;
        const response = await c.call("DELETE", W + "/shared-reports/" + c.made.sharedReport, { host: REPORTS });
        if (ok(response)) c.made.sharedReport = null;
        return { response };
    }),

    define("report.weekly_own", "extras", "POST", W + "/reports/weekly", (c) =>
        c.call("POST", W + "/reports/weekly", {
            host: REPORTS,
            json: { dateRangeStart: at(c.ownFixtureWeek, 0, 0), dateRangeEnd: at(c.ownFixtureWeek, 7, 0), weeklyFilter: { group: "USER", subgroup: "TIME" }, users: { ids: [c.self], contains: "CONTAINS", status: "ALL" }, exportType: "JSON", amountShown: "HIDE_AMOUNT" },
        }),
    ),
    define("report.attendance", "extras", "POST", W + "/reports/attendance", (c) =>
        c.call("POST", W + "/reports/attendance", {
            host: REPORTS,
            // This report alone refuses a range that does not end at the last millisecond of a day.
            json: { dateRangeStart: at(c.ownFixtureWeek, 0, 0), dateRangeEnd: at(c.ownFixtureWeek, 6, 0).slice(0, 10) + "T23:59:59.999Z", attendanceFilter: { page: 1, pageSize: 50 } },
        }),
    ),
    define("report.expenses_detailed", "extras", "POST", W + "/reports/expenses/detailed", (c) =>
        c.call("POST", W + "/reports/expenses/detailed", { host: REPORTS, json: { dateRangeStart: at(c.ownFixtureWeek, 0, 0), dateRangeEnd: at(c.ownFixtureWeek, 7, 0) } }),
    ),
    define("holidays.in_period_own", "extras", "GET", W + "/holidays/in-period?assigned-to={userId}", (c) =>
        c.call("GET", W + "/holidays/in-period", { query: { "assigned-to": c.self, start: "2024-01-01T00:00:00Z", end: "2024-01-31T00:00:00Z" } }),
    ),
    define("scheduling.capacity", "extras", "POST", W + "/scheduling/assignments/user-filter/totals", (c) =>
        c.call("POST", W + "/scheduling/assignments/user-filter/totals", { json: { start: "2024-01-01T00:00:00Z", end: "2024-01-31T00:00:00Z", page: 1, pageSize: 50 } }),
    ),
    define("scheduling.project_totals_joined", "extras", "GET", W + "/scheduling/assignments/projects/totals/{projectId}", (c) =>
        c.call("GET", W + "/scheduling/assignments/projects/totals/" + c.fx.projects.joined, { query: { start: "2024-01-01T00:00:00Z", end: "2024-01-31T00:00:00Z" } }),
    ),
    define("project.custom_fields_joined", "extras", "GET", W + "/projects/{projectId}/custom-fields", (c) => c.call("GET", W + "/projects/" + c.fx.projects.joined + "/custom-fields")),
    define("entities.updated", "extras", "GET", W + "/entities/updated?type=PROJECTS", (c) =>
        c.call("GET", W + "/entities/updated", { query: { type: "PROJECTS", start: iso(new Date(Date.now() - 86400000)), end: iso(new Date()) } }),
    ),
    define("invoices.info", "extras", "POST", W + "/invoices/info", (c) => c.call("POST", W + "/invoices/info", { json: { page: 1, pageSize: 50 } })),
    define("tag.get", "extras", "GET", W + "/tags/{tagId}", (c) => c.call("GET", W + "/tags/" + c.fx.tag)),
    define("time_off.policy_get", "extras", "GET", W + "/time-off/policies/{policyId}", (c) => c.call("GET", W + "/time-off/policies/" + c.fx.policy)),
    define("time_off.balance_policy", "extras", "GET", W + "/time-off/balance/policy/{policyId}", (c) => c.call("GET", W + "/time-off/balance/policy/" + c.fx.policy)),
    define("users.info", "extras", "POST", W + "/users/info", (c) => c.call("POST", W + "/users/info", { json: { page: 1, pageSize: 50 } })),
    define("entries.get_many_own", "extras", "POST", W + "/time-entries/batch", (c) =>
        c.call("POST", W + "/time-entries/batch", { json: { timeEntryIds: [c.fx.entries[c.account]] } }),
    ),

    define("entry.create_past_without_tag", "required_fields", "POST", W + "/time-entries", async (c) => {
        const response = await c.call("POST", W + "/time-entries", {
            json: { start: at(c.week, 5, 9), end: at(c.week, 5, 10), projectId: c.fx.projects.joined, taskId: c.fx.tasks.joined, description: FIXTURE_PREFIX + " no tag" },
        });
        if (ok(response)) c.made.entries.push(idOf(response.body));
        return { response };
    }),
    define("entry.create_past_without_description", "required_fields", "POST", W + "/time-entries", async (c) => {
        const response = await c.call("POST", W + "/time-entries", {
            json: { start: at(c.week, 5, 11), end: at(c.week, 5, 12), projectId: c.fx.projects.joined, taskId: c.fx.tasks.joined, tagIds: [c.fx.tag] },
        });
        if (ok(response)) c.made.entries.push(idOf(response.body));
        return { response };
    }),
    define("entry.create_past_with_tag_and_description", "required_fields", "POST", W + "/time-entries", async (c) => {
        const response = await c.call("POST", W + "/time-entries", {
            json: { start: at(c.week, 5, 13), end: at(c.week, 5, 14), projectId: c.fx.projects.joined, taskId: c.fx.tasks.joined, description: FIXTURE_PREFIX + " complete", tagIds: [c.fx.tag] },
        });
        if (ok(response)) c.made.entries.push(idOf(response.body));
        return { response };
    }),
    define("timer.start_without_tag_or_description", "required_fields", "POST", W + "/time-entries", async (c) => {
        const response = await c.call("POST", W + "/time-entries", { json: { start: iso(new Date()), projectId: c.fx.projects.joined, taskId: c.fx.tasks.joined } });
        if (ok(response)) c.made.entries.push(idOf(response.body));
        c.flags.timerWithoutTag = ok(response);
        return { response };
    }),
    define("timer.stop_without_tag_or_description", "required_fields", "PATCH", W + "/user/{userId}/time-entries", (c) =>
        c.flags.timerWithoutTag ? c.call("PATCH", W + "/user/" + c.self + "/time-entries", { json: { end: iso(new Date()) } }) : null,
    ),

    // Last: deleting the own entry would empty the week that the approval cases submit.
    define("entry.delete_own", "entries", "DELETE", W + "/time-entries/{timeEntryId}", async (c) => {
        if (!c.made.ownEntry) return null;
        const response = await c.call("DELETE", W + "/time-entries/" + c.made.ownEntry);
        if (ok(response)) c.made.entries = c.made.entries.filter((id) => id !== c.made.ownEntry);
        return { response };
    }),
    // These run on a project that "prepare-more" has the manager account create, so that the project manager manages it.
    define("entry.create_own_plain", "more_writes", "POST", W + "/user/{userId}/time-entries", async (c) => {
        if (!c.more.project) return null;
        const response = await c.call("POST", W + "/user/" + c.self + "/time-entries", {
            json: { start: at(c.week, 5, 9), end: at(c.week, 5, 10), projectId: c.more.project, description: FIXTURE_PREFIX + " plain" },
        });
        if (ok(response)) {
            c.made.plainEntry = { id: idOf(response.body), billable: response.body?.billable === true };
            c.made.entries.push(c.made.plainEntry.id);
        }
        return { response };
    }),
    define("entries.bulk_edit_own", "more_writes", "PUT", W + "/user/{userId}/time-entries", (c) => {
        if (!c.made.plainEntry) return null;
        return c.call("PUT", W + "/user/" + c.self + "/time-entries", {
            json: [{ id: c.made.plainEntry.id, start: at(c.week, 5, 10), end: at(c.week, 5, 11), projectId: c.more.project, billable: c.made.plainEntry.billable, description: FIXTURE_PREFIX + " plain, edited in bulk" }],
        });
    }),
    define("entry.duplicate_own", "more_writes", "POST", W + "/user/{userId}/time-entries/{timeEntryId}/duplicate", async (c) => {
        if (!c.made.plainEntry) return null;
        const response = await c.call("POST", W + "/user/" + c.self + "/time-entries/" + c.made.plainEntry.id + "/duplicate");
        if (ok(response)) c.made.entries.push(idOf(Array.isArray(response.body) ? response.body[0] : response.body));
        return { response };
    }),
    // The rate of the account that created the project, which is a member of it.
    define("project.user_rate_set", "more_writes", "PUT", W + "/projects/{projectId}/users/{userId}/hourly-rate", (c) =>
        c.more.project && c.manager ? c.call("PUT", W + "/projects/" + c.more.project + "/users/" + c.manager + "/hourly-rate", { json: { amount: 100 } }) : null,
    ),
    define("assignment.create", "more_writes", "POST", W + "/scheduling/assignments/recurring", async (c) => {
        if (!c.more.project || !c.manager) return null;
        const response = await c.call("POST", W + "/scheduling/assignments/recurring", { json: { userId: c.manager, projectId: c.more.project, start: FAR_START, end: FAR_END, hoursPerDay: 1 } });
        if (ok(response)) c.made.assignment = idOf(Array.isArray(response.body) ? response.body[0] : response.body);
        return { response };
    }),
    define("assignment.update", "more_writes", "PATCH", W + "/scheduling/assignments/recurring/{assignmentId}", (c) =>
        c.made.assignment ? c.call("PATCH", W + "/scheduling/assignments/recurring/" + c.made.assignment, { json: { start: FAR_START, end: FAR_END, hoursPerDay: 2 } }) : null,
    ),
    define("assignment.delete", "more_writes", "DELETE", W + "/scheduling/assignments/recurring/{assignmentId}", async (c) => {
        if (!c.made.assignment) return null;
        const response = await c.call("DELETE", W + "/scheduling/assignments/recurring/" + c.made.assignment);
        if (ok(response)) c.made.assignment = null;
        return { response };
    }),

    define("project.user_rate_set_switch_on", "rates_on", "PUT", W + "/projects/{projectId}/users/{userId}/hourly-rate", (c) =>
        c.more.project && c.manager ? c.call("PUT", W + "/projects/" + c.more.project + "/users/" + c.manager + "/hourly-rate", { json: { amount: 100 } }) : null,
    ),
    define("task.rate_set_switch_on", "rates_on", "PUT", W + "/projects/{projectId}/tasks/{taskId}/hourly-rate", (c) => setTaskRate(c, "hourly-rate")),
    define("task.cost_rate_set_switch_on", "rates_on", "PUT", W + "/projects/{projectId}/tasks/{taskId}/cost-rate", (c) => setTaskRate(c, "cost-rate")),
    define("project.user_cost_rate_set_switch_on", "rates_on", "PUT", W + "/projects/{projectId}/users/{userId}/cost-rate", (c) => setMemberCostRate(c)),

    // One client of the workspace, and one expense that the owner recorded for the member on that project.
    define("client.get", "single_reads", "GET", W + "/clients/{clientId}", (c) => (c.more.client ? c.call("GET", W + "/clients/" + c.more.client) : null)),
    define("expense.get_of_member", "single_reads", "GET", W + "/expenses/{expenseId}", (c) => (c.more.expense ? c.call("GET", W + "/expenses/" + c.more.expense) : null)),
    define("invoice.get_unknown", "single_reads", "GET", W + "/invoices/{invoiceId}", (c) => c.call("GET", W + "/invoices/" + UNKNOWN_ID)),
    define("webhook.get_unknown", "single_reads", "GET", W + "/webhooks/{webhookId}", (c) => c.call("GET", W + "/webhooks/" + UNKNOWN_ID)),

    // The owner logs an hour for the other user, submits that week for them and approves it; the role withdraws the approval.
    define("approval.withdraw_approval_other", "approval_withdraw", "PATCH", W + "/approval-requests/{approvalRequestId}", async (c) => {
        if (!c.openProject) return null;
        const entry = await c.call("POST", W + "/user/" + c.other + "/time-entries", {
            as: "owner",
            json: { start: at(c.otherWeek, 3, 9), end: at(c.otherWeek, 3, 10), projectId: c.openProject, description: FIXTURE_PREFIX + " to approve" },
        });
        if (!ok(entry)) return null;
        c.made.otherEntries.push(idOf(entry.body));
        const submitted = await c.call("POST", W + "/approval-requests/users/" + c.other, { as: "owner", json: { period: c.fx.approvalPeriod, periodStart: at(c.otherWeek, 0, 0) } });
        if (!ok(submitted)) return null;
        c.made.otherApproval = { id: idOf(submitted.body), state: "PENDING" };
        const route = W + "/approval-requests/" + c.made.otherApproval.id;
        const approved = await c.call("PATCH", route, { as: "owner", json: { state: "APPROVED" } });
        if (!ok(approved)) return null;
        c.made.otherApproval.state = "APPROVED";
        const response = await c.call("PATCH", route, { json: { state: "WITHDRAWN_APPROVAL" } });
        if (ok(response)) c.made.otherApproval = null;
        return { response };
    }),

    define("scheduling.assignments_list_switch_on", "switches_on", "GET", W + "/scheduling/assignments/all", (c) =>
        c.call("GET", W + "/scheduling/assignments/all", { query: { start: "2024-01-01T00:00:00Z", end: "2024-01-31T00:00:00Z", "page-size": "50" } }),
    ),
    define("entry.create_for_other_switch_on", "switches_on", "POST", W + "/user/{userId}/time-entries", async (c) => {
        if (!c.openProject) return null;
        const response = await c.call("POST", W + "/user/" + c.other + "/time-entries", {
            json: { start: at(c.otherWeek, 4, 11), end: at(c.otherWeek, 4, 12), projectId: c.openProject, description: FIXTURE_PREFIX + " for other, switch on" },
        });
        if (ok(response)) c.made.otherEntries.push(idOf(response.body));
        return { response };
    }),
    define("entry.update_other_switch_on", "switches_on", "PUT", W + "/time-entries/{timeEntryId}", (c) => {
        const id = c.made.otherEntries.at(-1);
        if (!id) return null;
        return c.call("PUT", W + "/time-entries/" + id, {
            json: { start: at(c.otherWeek, 4, 12), end: at(c.otherWeek, 4, 13), projectId: c.openProject, description: FIXTURE_PREFIX + " for other, switch on, edited" },
        });
    }),
    define("entry.delete_other_switch_on", "switches_on", "DELETE", W + "/time-entries/{timeEntryId}", async (c) => {
        const id = c.made.otherEntries.at(-1);
        if (!id) return null;
        const response = await c.call("DELETE", W + "/time-entries/" + id);
        if (ok(response)) c.made.otherEntries.pop();
        return { response };
    }),
    define("scheduling.project_totals_switch_on", "switches_on", "GET", W + "/scheduling/assignments/projects/totals/{projectId}", (c) =>
        c.openProject ? c.call("GET", W + "/scheduling/assignments/projects/totals/" + c.openProject, { query: { start: "2024-01-01T00:00:00Z", end: "2024-01-31T00:00:00Z" } }) : null,
    ),
    // Writes that the web app offers to whoever manages a project or the workspace, on records made for the case and on
    // the project of "prepare-more". Where the role may not make or prepare the record, the owner does.
    define("task.delete", "manage_writes", "DELETE", W + "/projects/{projectId}/tasks/{taskId}", async (c) => {
        if (!c.more.project) return null;
        const tasks = W + "/projects/" + c.more.project + "/tasks";
        const name = c.name("task-to-delete");
        const id = await madeByRoleOrOwner(c, tasks, { name });
        if (!id) return null;
        // Clockify deletes a task only once it is done.
        const done = { json: { name, status: "DONE" } };
        if (!ok(await c.call("PUT", tasks + "/" + id, done)) && !ok(await c.call("PUT", tasks + "/" + id, { as: "owner", ...done }))) return null;
        return c.call("DELETE", tasks + "/" + id);
    }),
    define("tag.update", "manage_writes", "PUT", W + "/tags/{tagId}", async (c) => {
        const id = await madeByRoleOrOwner(c, W + "/tags", { name: c.name("tag-to-edit") });
        if (!id) return null;
        c.made.tags.push(id);
        c.made.tag = id;
        return c.call("PUT", W + "/tags/" + id, { json: { name: c.name("tag-edited") } });
    }),
    define("tag.delete", "manage_writes", "DELETE", W + "/tags/{tagId}", async (c) => {
        if (!c.made.tag) return null;
        const response = await c.call("DELETE", W + "/tags/" + c.made.tag);
        if (ok(response)) c.made.tags = c.made.tags.filter((id) => id !== c.made.tag);
        return { response };
    }),
    define("client.update", "manage_writes", "PUT", W + "/clients/{clientId}", async (c) => {
        const id = await madeByRoleOrOwner(c, W + "/clients", { name: c.name("client-to-edit") });
        if (!id) return null;
        c.made.clients.push(id);
        c.made.client = id;
        // The edit archives the client, because Clockify deletes a client only once it is archived.
        const archived = { json: { name: c.name("client-archived"), archived: true } };
        const response = await c.call("PUT", W + "/clients/" + id, archived);
        if (!ok(response)) await c.call("PUT", W + "/clients/" + id, { as: "owner", ...archived });
        return { response };
    }),
    define("client.delete", "manage_writes", "DELETE", W + "/clients/{clientId}", async (c) => {
        if (!c.made.client) return null;
        const response = await c.call("DELETE", W + "/clients/" + c.made.client);
        if (ok(response)) c.made.clients = c.made.clients.filter((id) => id !== c.made.client);
        return { response };
    }),
    define("expense_category.create", "manage_writes", "POST", W + "/expenses/categories", async (c) => {
        const response = await c.call("POST", W + "/expenses/categories", { json: { name: c.name("category") } });
        if (ok(response)) c.made.categories.push(idOf(response.body));
        return { response };
    }),
    // A project manager archives and deletes a project that it created, which makes it that project's manager.
    define("project.delete_managed", "manage_writes", "DELETE", W + "/projects/{projectId}", async (c) => {
        if (c.role !== "project_manager") return null;
        const name = c.name("project-to-delete");
        const created = await c.call("POST", W + "/projects", { json: { name, isPublic: false } });
        if (!ok(created)) return null;
        const id = idOf(created.body);
        c.made.projects.push(id);
        if (!ok(await c.call("PUT", W + "/projects/" + id, { json: { name, archived: true } }))) return null;
        const response = await c.call("DELETE", W + "/projects/" + id);
        if (ok(response)) c.made.projects = c.made.projects.filter((made) => made !== id);
        return { response };
    }),
    define("task.rate_set", "manage_writes", "PUT", W + "/projects/{projectId}/tasks/{taskId}/hourly-rate", (c) => setTaskRate(c, "hourly-rate")),
    define("task.cost_rate_set", "manage_writes", "PUT", W + "/projects/{projectId}/tasks/{taskId}/cost-rate", (c) => setTaskRate(c, "cost-rate")),
    define("project.user_cost_rate_set", "manage_writes", "PUT", W + "/projects/{projectId}/users/{userId}/cost-rate", (c) => setMemberCostRate(c)),
    define("project.template_set", "manage_writes", "PATCH", W + "/projects/{projectId}/template", async (c) => {
        if (!c.more.project) return null;
        const route = W + "/projects/" + c.more.project + "/template";
        const response = await c.call("PATCH", route, { json: { isTemplate: true } });
        if (ok(response)) await c.call("PATCH", route, { as: "owner", json: { isTemplate: false } });
        return { response };
    }),
    // This route replaces the whole member list. The body names the one member that the project has, so it changes nothing.
    define("project.memberships_replace", "manage_writes", "PATCH", W + "/projects/{projectId}/memberships", (c) =>
        c.more.project && c.manager ? c.call("PATCH", W + "/projects/" + c.more.project + "/memberships", { json: { memberships: [{ userId: c.manager }] } }) : null,
    ),
    // An archived project that the owner made and that the role does not manage.
    define("project.delete_not_managed", "manage_writes", "DELETE", W + "/projects/{projectId}", async (c) => {
        const name = c.name("project-archived");
        const created = await c.call("POST", W + "/projects", { as: "owner", json: { name, isPublic: true } });
        if (!ok(created)) return null;
        const id = idOf(created.body);
        c.made.projects.push(id);
        if (!ok(await c.call("PUT", W + "/projects/" + id, { as: "owner", json: { name, archived: true } }))) return null;
        const response = await c.call("DELETE", W + "/projects/" + id);
        if (ok(response)) c.made.projects = c.made.projects.filter((made) => made !== id);
        return { response };
    }),

    // The role logs an hour, submits its week and logs a second hour. It adds that hour to the submission twice: with the
    // body that the reference documents, and with the type of the request named as well. Then it withdraws the submission.
    define("approval.resubmit_own_without_type", "own_resubmit", "POST", W + "/approval-requests/resubmit-entries-for-approval", async (c) => {
        const projectId = c.more.project ?? c.openProject;
        if (!projectId) return null;
        const log = async (hour) => {
            const entry = await c.call("POST", W + "/user/" + c.self + "/time-entries", {
                json: { start: at(c.week, 6, hour), end: at(c.week, 6, hour + 1), projectId, description: FIXTURE_PREFIX + " resubmit" },
            });
            if (ok(entry)) c.made.entries.push(idOf(entry.body));
            return ok(entry);
        };
        if (!(await log(9))) return null;
        const submitted = await c.call("POST", W + "/approval-requests", { json: submittedPeriod(c) });
        if (!ok(submitted)) return null;
        c.made.ownApproval = idOf(submitted.body);
        if (!(await log(11))) return null;
        return c.call("POST", W + "/approval-requests/resubmit-entries-for-approval", { json: submittedPeriod(c) });
    }),
    define("approval.resubmit_own", "own_resubmit", "POST", W + "/approval-requests/resubmit-entries-for-approval", async (c) => {
        if (!c.made.ownApproval) return null;
        const response = await c.call("POST", W + "/approval-requests/resubmit-entries-for-approval", { json: { ...submittedPeriod(c), type: "TIMESHEET" } });
        if (ok(response)) c.made.ownApproval = idOf(response.body) ?? c.made.ownApproval;
        const withdrawn = await c.call("PATCH", W + "/approval-requests/" + c.made.ownApproval, { json: { state: "WITHDRAWN_SUBMISSION" } });
        if (ok(withdrawn)) c.made.ownApproval = null;
        return { response };
    }),

    // What a manager of people does for a team member or for the team. The weeks are later ones than those of the fixtures.
    define("approval.submit_for_other", "team_writes", "POST", W + "/approval-requests/users/{userId}", async (c) => {
        const week = weeksAfter(c.otherWeek, 1);
        if (!(await ownerLogsForOther(c, week, "to submit"))) return null;
        const response = await c.call("POST", W + "/approval-requests/users/" + c.other, { json: { period: c.fx.approvalPeriod, periodStart: at(week, 0, 0) } });
        if (ok(response)) c.made.approvals.push({ id: idOf(response.body), state: "PENDING" });
        return { response };
    }),
    define("expense.create_for_other", "team_writes", "POST", W + "/expenses", (c) => createExpenseForOther(c)),
    define("time_off.request_for_other", "team_writes", "POST", W + "/time-off/policies/{policyId}/users/{userId}/requests", async (c) => {
        if (!c.more.policy) return null;
        const response = await c.call("POST", W + "/time-off/policies/" + c.more.policy + "/users/" + c.other + "/requests", {
            json: { note: FIXTURE_PREFIX, timeOffPeriod: { period: { start: at(c.timeOffDay, 2, 0).slice(0, 10), days: 1 } } },
        });
        if (ok(response)) c.made.requestedForOther = idOf(response.body);
        return { response };
    }),
    define("time_off.balance_change", "team_writes", "PATCH", W + "/time-off/balance/policy/{policyId}", (c) =>
        c.more.policy ? c.call("PATCH", W + "/time-off/balance/policy/" + c.more.policy, { json: { note: FIXTURE_PREFIX, userIds: [c.other], value: 1 } }) : null,
    ),
    define("time_off.policy_create", "team_writes", "POST", W + "/time-off/policies", async (c) => {
        const response = await c.call("POST", W + "/time-off/policies", { json: policyBody(c.name("policy")) });
        if (ok(response)) c.made.policies.push(idOf(response.body));
        return { response };
    }),
    define("group.create", "team_writes", "POST", W + "/user-groups", async (c) => {
        const response = await c.call("POST", W + "/user-groups", { json: { name: c.name("group") } });
        if (ok(response)) c.made.groups.push(idOf(response.body));
        return { response };
    }),
    // The group that "prepare-more" has the owner create. The edit sends the name that the group has.
    // The body carries the group's own name, which Clockify refuses as a duplicate (400) to a caller who may rename groups;
    // a 403 is a refusal that comes before that check.
    define("group.update", "team_writes", "PUT", W + "/user-groups/{groupId}", (c) => (c.more.group ? c.call("PUT", W + "/user-groups/" + c.more.group, { json: { name: c.more.groupName } }) : null)),
    define("group.add_user", "team_writes", "POST", W + "/user-groups/{groupId}/users", (c) => (c.more.group ? c.call("POST", W + "/user-groups/" + c.more.group + "/users", { json: { userId: c.other } }) : null)),
    define("group.delete", "team_writes", "DELETE", W + "/user-groups/{groupId}", async (c) => {
        if (!c.more.group) return null;
        const response = await c.call("DELETE", W + "/user-groups/" + c.more.group);
        if (ok(response)) c.more.group = null;
        return { response };
    }),
    // No route sets a workspace rate back to empty, so the rate is asked for a user that does not exist: a 403 is a
    // refusal that comes before the lookup, and no rate can change.
    define("user.rate_set_unknown", "team_writes", "PUT", W + "/users/{userId}/hourly-rate", (c) => c.call("PUT", W + "/users/" + UNKNOWN_ID + "/hourly-rate", { json: { amount: 100 } })),

    // Expenses go through approval with a type of their own.
    define("approval.submit_own_expense", "expense_approvals", "POST", W + "/approval-requests/{approvalRequestId}", async (c) => {
        if (!c.more.project || !c.more.categoryId) return null;
        const week = weeksAfter(c.week, 1);
        const expense = await c.call("POST", W + "/expenses", { form: expenseForm(c, c.self, at(week, 2, 0)) });
        if (!ok(expense)) return null;
        c.made.expenses.push(idOf(expense.body));
        const response = await c.call("POST", W + "/approval-requests/EXPENSE", { json: { period: c.fx.approvalPeriod, periodStart: at(week, 0, 0) } });
        if (ok(response)) {
            const id = idOf(response.body);
            const withdrawn = await c.call("PATCH", W + "/approval-requests/" + id, { json: { state: "WITHDRAWN_SUBMISSION" } });
            if (!ok(withdrawn)) c.made.approvals.push({ id, state: "PENDING" });
        }
        return { response };
    }),
    define("approval.approve_other_expense", "expense_approvals", "PATCH", W + "/approval-requests/{approvalRequestId}", async (c) => {
        if (!c.more.project || !c.more.categoryId) return null;
        const week = weeksAfter(c.otherWeek, 2);
        const expense = await c.call("POST", W + "/expenses", { as: "owner", form: expenseForm(c, c.other, at(week, 2, 0)) });
        if (!ok(expense)) return null;
        c.made.expenses.push(idOf(expense.body));
        const submitted = await c.call("POST", W + "/approval-requests/users/" + c.other + "/EXPENSE", { as: "owner", json: { period: c.fx.approvalPeriod, periodStart: at(week, 0, 0) } });
        if (!ok(submitted)) return null;
        const request = { id: idOf(submitted.body), state: "PENDING" };
        c.made.approvals.push(request);
        const response = await c.call("PATCH", W + "/approval-requests/" + request.id, { json: { state: "APPROVED" } });
        if (ok(response)) request.state = "APPROVED";
        return { response };
    }),

    // The same addition for expenses: the role records an expense, submits it, records a second one, adds that to the
    // submission with the expense type and withdraws the submission.
    define("approval.resubmit_own_expense", "expense_resubmit", "POST", W + "/approval-requests/resubmit-entries-for-approval", async (c) => {
        if (!c.more.project || !c.more.categoryId) return null;
        const week = weeksAfter(c.week, 2);
        const record = async (day) => {
            const expense = await c.call("POST", W + "/expenses", { form: expenseForm(c, c.self, at(week, day, 0)) });
            if (ok(expense)) c.made.expenses.push(idOf(expense.body));
            return ok(expense);
        };
        const period = { period: c.fx.approvalPeriod, periodStart: at(week, 0, 0) };
        if (!(await record(2))) return null;
        const submitted = await c.call("POST", W + "/approval-requests/EXPENSE", { json: period });
        if (!ok(submitted)) return null;
        const request = { id: idOf(submitted.body), state: "PENDING" };
        c.made.approvals.push(request);
        if (!(await record(3))) return null;
        const response = await c.call("POST", W + "/approval-requests/resubmit-entries-for-approval", { json: { ...period, type: "EXPENSE" } });
        const withdrawn = await c.call("PATCH", W + "/approval-requests/" + request.id, { json: { state: "WITHDRAWN_SUBMISSION" } });
        if (ok(withdrawn)) c.made.approvals = c.made.approvals.filter((made) => made !== request);
        return { response };
    }),

    // With "Edit time and expenses for others" on: an expense for the other user is made, changed and deleted.
    // What the manager of a project or of a user does, asked for by a role that may be neither.
    define("project.update_not_managed", "others_writes", "PUT", W + "/projects/{projectId}", async (c) => {
        const name = c.name("project-of-others");
        const created = await c.call("POST", W + "/projects", { as: "owner", json: { name, isPublic: true } });
        if (!ok(created)) return null;
        c.made.projects.push(idOf(created.body));
        return c.call("PUT", W + "/projects/" + idOf(created.body), { json: { name, isPublic: true, note: "edited by the probe" } });
    }),
    // The rate of a project is a field of the project update. The project is the one that the manager's account made.
    // The owner sets another rate first: Clockify lets an update pass that keeps the rate, and judges one that changes it.
    define("project.rate_set", "others_writes", "PUT", W + "/projects/{projectId}", (c) => setProjectRate(c)),
    define("approval.resubmit_for_other_without_type", "others_writes", "POST", W + "/approval-requests/users/{userId}/resubmit-entries-for-approval", async (c) => {
        const week = weeksAfter(c.otherWeek, 3);
        if (!(await ownerLogsForOther(c, week, "submitted for the user"))) return null;
        const submitted = await c.call("POST", W + "/approval-requests/users/" + c.other, { as: "owner", json: { period: c.fx.approvalPeriod, periodStart: at(week, 0, 0) } });
        if (!ok(submitted)) return null;
        c.made.approvals.push({ id: idOf(submitted.body), state: "PENDING" });
        if (!(await ownerLogsForOther(c, week, "logged after the submission"))) return null;
        c.made.submittedForOther = week;
        return c.call("POST", W + "/approval-requests/users/" + c.other + "/resubmit-entries-for-approval", { json: { period: c.fx.approvalPeriod, periodStart: at(week, 0, 0) } });
    }),
    define("approval.resubmit_for_other", "others_writes", "POST", W + "/approval-requests/users/{userId}/resubmit-entries-for-approval", (c) =>
        c.made.submittedForOther
            ? c.call("POST", W + "/approval-requests/users/" + c.other + "/resubmit-entries-for-approval", {
                  json: { period: c.fx.approvalPeriod, periodStart: at(c.made.submittedForOther, 0, 0), type: "TIMESHEET" },
              })
            : null,
    ),
    // A category and a time off policy that the owner makes for the run. Each edit carries a new name, so that a caller
    // who may edit is not told that the name exists.
    define("expense_category.update", "admin_writes", "PUT", W + "/expenses/categories/{categoryId}", async (c) => {
        const name = c.name("category-of-owner");
        const created = await c.call("POST", W + "/expenses/categories", { as: "owner", json: { name } });
        if (!ok(created)) return null;
        c.made.categoryOfOwner = idOf(created.body);
        c.made.categories.push(c.made.categoryOfOwner);
        return c.call("PUT", W + "/expenses/categories/" + c.made.categoryOfOwner, { json: { name: name + ", edited" } });
    }),
    define("expense_category.archive", "admin_writes", "PATCH", W + "/expenses/categories/{categoryId}/status", (c) =>
        c.made.categoryOfOwner ? c.call("PATCH", W + "/expenses/categories/" + c.made.categoryOfOwner + "/status", { json: { archived: true } }) : null,
    ),
    define("expense_category.delete", "admin_writes", "DELETE", W + "/expenses/categories/{categoryId}", async (c) => {
        if (!c.made.categoryOfOwner) return null;
        const response = await c.call("DELETE", W + "/expenses/categories/" + c.made.categoryOfOwner);
        if (ok(response)) c.made.categories = c.made.categories.filter((id) => id !== c.made.categoryOfOwner);
        return { response };
    }),
    define("time_off.policy_update", "admin_writes", "PUT", W + "/time-off/policies/{policyId}", async (c) => {
        const name = c.name("policy-of-owner");
        const created = await c.call("POST", W + "/time-off/policies", { as: "owner", json: policyBody(name) });
        if (!ok(created)) return null;
        c.made.policyOfOwner = idOf(created.body);
        c.made.policies.push(c.made.policyOfOwner);
        // The update replaces the policy: the fields of the creation without the time unit, and the three more it requires.
        const { timeUnit, ...fields } = policyBody(name + ", edited");
        return c.call("PUT", W + "/time-off/policies/" + c.made.policyOfOwner, { json: { ...fields, allowHalfDay: false, archived: false, hasExpiration: false } });
    }),
    // A grant of one day to the other account under that policy, and the list of its grants.
    define("time_off.balance_assignment_create", "admin_writes", "POST", W + "/time-off/balance/assignment", (c) =>
        c.made.policyOfOwner ? c.call("POST", W + "/time-off/balance/assignment", { json: { policyId: c.made.policyOfOwner, userIds: [c.other], balance: 1, note: "Granted by the role probe" } }) : null,
    ),
    define("time_off.balance_assignments_list", "admin_writes", "GET", W + "/time-off/balance/assignment/user/{userId}/policy/{policyId}", (c) =>
        c.made.policyOfOwner ? c.call("GET", W + "/time-off/balance/assignment/user/" + c.other + "/policy/" + c.made.policyOfOwner) : null,
    ),
    define("time_off.policy_archive", "admin_writes", "PATCH", W + "/time-off/policies/{policyId}", (c) =>
        c.made.policyOfOwner ? c.call("PATCH", W + "/time-off/policies/" + c.made.policyOfOwner, { json: { status: "ARCHIVED" } }) : null,
    ),
    define("time_off.policy_delete", "admin_writes", "DELETE", W + "/time-off/policies/{policyId}", async (c) => {
        if (!c.made.policyOfOwner) return null;
        const response = await c.call("DELETE", W + "/time-off/policies/" + c.made.policyOfOwner);
        if (ok(response)) c.made.policies = c.made.policies.filter((id) => id !== c.made.policyOfOwner);
        return { response };
    }),
    // The rate of a user that exists. The owner is not sent it: no route sets a rate back to empty.
    define("user.rate_set", "admin_writes", "PUT", W + "/users/{userId}/hourly-rate", (c) =>
        c.role === "owner" ? null : c.call("PUT", W + "/users/" + c.other + "/hourly-rate", { json: { amount: 100 } }),
    ),

    // Every write on a project, by a project manager who does not manage it.
    define(
        "project.estimate_not_managed",
        "others_project_writes",
        "PATCH",
        W + "/projects/{projectId}/estimate",
        onProjectOfOwner((c, project) =>
            c.call("PATCH", project.route + "/estimate", { json: { timeEstimate: { active: true, estimate: "PT10H", type: "MANUAL", includeNonBillable: true }, budgetEstimate: { active: false } } }),
        ),
    ),
    define(
        "project.add_member_not_managed",
        "others_project_writes",
        "POST",
        W + "/projects/{projectId}/memberships",
        onProjectOfOwner((c, project) => c.call("POST", project.route + "/memberships", { json: { userIds: [c.other] } })),
    ),
    define(
        "project.memberships_replace_not_managed",
        "others_project_writes",
        "PATCH",
        W + "/projects/{projectId}/memberships",
        onProjectOfOwner((c, project) => c.call("PATCH", project.route + "/memberships", { json: { memberships: [{ userId: project.owner }] } })),
    ),
    define(
        "project.template_set_not_managed",
        "others_project_writes",
        "PATCH",
        W + "/projects/{projectId}/template",
        onProjectOfOwner(async (c, project) => {
            const response = await c.call("PATCH", project.route + "/template", { json: { isTemplate: true } });
            if (ok(response)) await c.call("PATCH", project.route + "/template", { as: "owner", json: { isTemplate: false } });
            return { response };
        }),
    ),
    define(
        "project.user_rate_set_not_managed",
        "others_project_writes",
        "PUT",
        W + "/projects/{projectId}/users/{userId}/hourly-rate",
        onProjectOfOwner((c, project) => c.call("PUT", project.route + "/users/" + project.owner + "/hourly-rate", { json: { amount: 100 } })),
    ),
    define(
        "project.user_cost_rate_set_not_managed",
        "others_project_writes",
        "PUT",
        W + "/projects/{projectId}/users/{userId}/cost-rate",
        onProjectOfOwner((c, project) => c.call("PUT", project.route + "/users/" + project.owner + "/cost-rate", { json: { amount: 100 } })),
    ),
    define(
        "task.rate_set_not_managed",
        "others_project_writes",
        "PUT",
        W + "/projects/{projectId}/tasks/{taskId}/hourly-rate",
        onProjectOfOwner((c, project) => c.call("PUT", project.route + "/tasks/" + project.task + "/hourly-rate", { json: { amount: 100 } })),
    ),
    define(
        "task.cost_rate_set_not_managed",
        "others_project_writes",
        "PUT",
        W + "/projects/{projectId}/tasks/{taskId}/cost-rate",
        onProjectOfOwner((c, project) => c.call("PUT", project.route + "/tasks/" + project.task + "/cost-rate", { json: { amount: 100 } })),
    ),
    define(
        "task.update_not_managed",
        "others_project_writes",
        "PUT",
        W + "/projects/{projectId}/tasks/{taskId}",
        onProjectOfOwner((c, project) => c.call("PUT", project.route + "/tasks/" + project.task, { json: { name: project.taskName + ", edited" } })),
    ),
    // Clockify deletes a task only once it is done, so the owner closes it first.
    define(
        "task.delete_not_managed",
        "others_project_writes",
        "DELETE",
        W + "/projects/{projectId}/tasks/{taskId}",
        onProjectOfOwner(async (c, project) => {
            if (!ok(await c.call("PUT", project.route + "/tasks/" + project.task, { as: "owner", json: { name: project.taskName, status: "DONE" } }))) return null;
            return c.call("DELETE", project.route + "/tasks/" + project.task);
        }),
    ),

    // With the rates switch on for the project manager: the rate of a project, through the project update.
    define("project.rate_set_switch_on", "project_rate_on", "PUT", W + "/projects/{projectId}", (c) => setProjectRate(c)),

    define("expense.create_for_other_switch_on", "expenses_for_others_on", "POST", W + "/expenses", (c) => createExpenseForOther(c)),
    define("expense.update_other_switch_on", "expenses_for_others_on", "PUT", W + "/expenses/{expenseId}", (c) =>
        c.made.otherExpense
            ? c.call("PUT", W + "/expenses/" + c.made.otherExpense, { form: { ...expenseForm(c, c.other, at(weeksAfter(c.otherWeek, 2), 4, 0)), notes: FIXTURE_PREFIX + " edited", changeFields: "NOTES" } })
            : null,
    ),
    define("expense.delete_other_switch_on", "expenses_for_others_on", "DELETE", W + "/expenses/{expenseId}", async (c) => {
        if (!c.made.otherExpense) return null;
        const response = await c.call("DELETE", W + "/expenses/" + c.made.otherExpense);
        if (ok(response)) {
            c.made.expenses = c.made.expenses.filter((id) => id !== c.made.otherExpense);
            c.made.otherExpense = null;
        }
        return { response };
    }),

    // With "Approve timesheets" on for the project manager: the owner logs an hour for the other user on the project of
    // "prepare-more" and submits that week; the role lists what is pending, approves the week and withdraws the approval.
    define("approvals.list_pending_switch_on", "approver_on", "GET", W + "/approval-requests", async (c) => {
        const week = weeksAfter(c.otherWeek, 1);
        if (!c.more.project || !(await ownerLogsForOther(c, week, "to approve"))) return null;
        const submitted = await c.call("POST", W + "/approval-requests/users/" + c.other, { as: "owner", json: { period: c.fx.approvalPeriod, periodStart: at(week, 0, 0) } });
        if (!ok(submitted)) return null;
        c.made.toApprove = { id: idOf(submitted.body), state: "PENDING" };
        c.made.approvals.push(c.made.toApprove);
        const response = await c.call("GET", W + "/approval-requests", { query: { status: "PENDING", "page-size": "50" } });
        return { response, observed: ok(response) ? (listOf(response.body).length ? "rows" : "empty") : undefined };
    }),
    define("approval.approve_other_switch_on", "approver_on", "PATCH", W + "/approval-requests/{approvalRequestId}", async (c) => {
        if (!c.made.toApprove) return null;
        const response = await c.call("PATCH", W + "/approval-requests/" + c.made.toApprove.id, { json: { state: "APPROVED" } });
        if (ok(response)) c.made.toApprove.state = "APPROVED";
        return { response };
    }),
    define("approval.withdraw_approval_other_switch_on", "approver_on", "PATCH", W + "/approval-requests/{approvalRequestId}", async (c) => {
        if (c.made.toApprove?.state !== "APPROVED") return null;
        const response = await c.call("PATCH", W + "/approval-requests/" + c.made.toApprove.id, { json: { state: "WITHDRAWN_APPROVAL" } });
        if (ok(response)) c.made.approvals = c.made.approvals.filter((request) => request !== c.made.toApprove);
        return { response };
    }),
    // Last of all: whoever creates a project becomes its project manager, and a project manager is allowed more.
    // The last routes that the list of web app actions names: entries deleted in one request, a submission of expenses
    // for another user, a user taken out of a group, the totals of the schedule, an assignment copied, its repetition
    // changed and the schedule published, a shared report edited, manager rights given and taken back, a project made
    // from a template, a profile and a status edited, the cost rate of a user, the rates of the workspace and an invoice.
    define("entries.delete_many_own", "named_writes", "DELETE", W + "/user/{userId}/time-entries", async (c) => {
        const week = weeksAfter(c.week, 6);
        const entry = await c.call("POST", W + "/time-entries", { json: { start: at(week, 3, 9), end: at(week, 3, 10), projectId: c.openProject, description: FIXTURE_PREFIX + " to delete" } });
        if (!ok(entry)) return null;
        const id = idOf(entry.body);
        c.made.entries.push(id);
        const response = await c.call("DELETE", W + "/user/" + c.self + "/time-entries", { query: { "time-entry-ids": id } });
        if (ok(response)) c.made.entries.splice(c.made.entries.indexOf(id), 1);
        return { response };
    }),
    define("entries.delete_many_other", "named_writes", "DELETE", W + "/user/{userId}/time-entries", async (c) => {
        const before = c.made.otherEntries.length;
        if (!(await ownerLogsForOther(c, weeksAfter(c.otherWeek, 6), "to delete"))) return null;
        const id = c.made.otherEntries[before];
        const response = await c.call("DELETE", W + "/user/" + c.other + "/time-entries", { query: { "time-entry-ids": id } });
        if (ok(response)) c.made.otherEntries.splice(before, 1);
        return { response };
    }),
    define("approval.submit_for_other_expense", "named_writes", "POST", W + "/approval-requests/users/{userId}/{type}", async (c) => {
        if (!c.more.project || !c.more.categoryId) return null;
        const week = weeksAfter(c.otherWeek, 7);
        const expense = await c.call("POST", W + "/expenses", { as: "owner", form: expenseForm(c, c.other, at(week, 2, 0)) });
        if (!ok(expense)) return null;
        c.made.expenses.push(idOf(expense.body));
        const response = await c.call("POST", W + "/approval-requests/users/" + c.other + "/EXPENSE", { json: { period: c.fx.approvalPeriod, periodStart: at(week, 0, 0) } });
        if (ok(response)) c.made.approvals.push({ id: idOf(response.body), state: "PENDING" });
        return { response };
    }),
    define("group.remove_user", "named_writes", "DELETE", W + "/user-groups/{groupId}/users/{userId}", async (c) => {
        const group = await c.call("POST", W + "/user-groups", { as: "owner", json: { name: c.name("group-of-owner") } });
        if (!ok(group)) return null;
        const id = idOf(group.body);
        c.made.groups.push(id);
        const added = await c.call("POST", W + "/user-groups/" + id + "/users", { as: "owner", json: { userId: c.other } });
        if (!ok(added)) return null;
        return c.call("DELETE", W + "/user-groups/" + id + "/users/" + c.other);
    }),
    define("scheduling.project_totals_all", "named_writes", "GET", W + "/scheduling/assignments/projects/totals", (c) =>
        c.call("GET", W + "/scheduling/assignments/projects/totals", { query: { start: FAR_START, end: FAR_END } }),
    ),
    define("scheduling.project_totals_search", "named_writes", "POST", W + "/scheduling/assignments/projects/totals", (c) =>
        c.call("POST", W + "/scheduling/assignments/projects/totals", { json: { start: FAR_START, end: FAR_END } }),
    ),
    // The owner assigns the manager account to its project, far in the future and not published. The role copies the
    // assignment to itself, or to the other account when it is the assigned one.
    define("assignment.copy", "named_writes", "POST", W + "/scheduling/assignments/{assignmentId}/copy", async (c) => {
        if (!c.more.project || !c.manager) return null;
        const created = await c.call("POST", W + "/scheduling/assignments/recurring", { as: "owner", json: { userId: c.manager, projectId: c.more.project, start: FAR_START, end: FAR_END, hoursPerDay: 1 } });
        if (!ok(created)) return null;
        c.made.assignmentOfOwner = idOf(Array.isArray(created.body) ? created.body[0] : created.body);
        add(c.made.assignments, c.made.assignmentOfOwner);
        const response = await c.call("POST", W + "/scheduling/assignments/" + c.made.assignmentOfOwner + "/copy", { json: { userId: c.self === c.manager ? c.other : c.self, seriesUpdateOption: "THIS_ONE" } });
        if (ok(response)) for (const row of [].concat(response.body ?? [])) add(c.made.assignments, idOf(row));
        return { response };
    }),
    define("assignment.series_change", "named_writes", "PUT", W + "/scheduling/assignments/series/{assignmentId}", (c) =>
        c.made.assignmentOfOwner ? c.call("PUT", W + "/scheduling/assignments/series/" + c.made.assignmentOfOwner, { json: { repeat: false, weeks: 1 } }) : null,
    ),
    // Nobody is notified.
    define("assignments.publish", "named_writes", "PUT", W + "/scheduling/assignments/publish", (c) =>
        c.call("PUT", W + "/scheduling/assignments/publish", { json: { start: FAR_START, end: FAR_END, notifyUsers: false } }),
    ),
    define("shared_report.update", "named_writes", "PUT", W + "/shared-reports/{sharedReportId}", async (c) => {
        const name = c.name("shared report of owner");
        if (!c.made.sharedReport) {
            const created = await c.call("POST", W + "/shared-reports", { as: "owner", host: REPORTS, json: sharedReportBody(name) });
            if (!ok(created)) return null;
            c.made.sharedReport = idOf(created.body);
        }
        return c.call("PUT", W + "/shared-reports/" + c.made.sharedReport, { host: REPORTS, json: sharedReportBody(name + ", edited") });
    }),
    define("member_profile.update_own", "named_writes", "PATCH", W + "/member-profile/{userId}", (c) => sameCapacity(c, c.self)),
    define("member_profile.update_other", "named_writes", "PATCH", W + "/member-profile/{userId}", (c) => sameCapacity(c, c.other)),
    // The other account is active and is set to active.
    define("user.status_set", "named_writes", "PUT", W + "/users/{userId}", (c) => c.call("PUT", W + "/users/" + c.other, { json: { status: "ACTIVE" } })),
    // No route sets a rate back to empty, so the owner is not sent these three. The workspace is sent the rates it has.
    define("user.cost_rate_set", "named_writes", "PUT", W + "/users/{userId}/cost-rate", (c) =>
        c.role === "owner" ? null : c.call("PUT", W + "/users/" + c.other + "/cost-rate", { json: { amount: 100 } }),
    ),
    define("workspace.rate_set_same", "named_writes", "PUT", W + "/hourly-rate", async (c) => {
        if (c.role === "owner") return null;
        const amount = (await workspaceOf(c))?.hourlyRate?.amount;
        return typeof amount === "number" ? c.call("PUT", W + "/hourly-rate", { json: { amount } }) : null;
    }),
    define("workspace.cost_rate_set_same", "named_writes", "PUT", W + "/cost-rate", async (c) => {
        if (c.role === "owner") return null;
        const amount = (await workspaceOf(c))?.costRate?.amount;
        return typeof amount === "number" ? c.call("PUT", W + "/cost-rate", { json: { amount } }) : null;
    }),
    define("invoice.create", "named_writes", "POST", W + "/invoices", async (c) => {
        const currency = (await workspaceOf(c))?.hourlyRate?.currency;
        if (!c.more.client || !currency) return null;
        const response = await c.call("POST", W + "/invoices", { json: { clientId: c.more.client, currency, issuedDate: FAR_START, dueDate: FAR_END, number: "RP" + Date.now() } });
        if (ok(response)) add(c.made.invoices, idOf(response.body));
        return { response };
    }),
    // Manager rights on the project that a project manager manages. For every other role the owner makes a project,
    // a public one: the rights go only to a user who can see the project. No role makes one itself here: that would
    // make it a project manager for the cases that follow.
    define("user.role_grant", "manager_rights", "POST", W + "/users/{userId}/roles", async (c) => {
        if (c.role === "project_manager") c.made.grantProject = c.more.project;
        else {
            const project = await c.call("POST", W + "/projects", { as: "owner", json: { name: c.name("project-of-owner"), isPublic: true } });
            if (ok(project)) {
                c.made.grantProject = idOf(project.body);
                add(c.made.projects, c.made.grantProject);
            }
        }
        if (!c.made.grantProject) return null;
        const response = await c.call("POST", W + "/users/" + c.other + "/roles", { json: { role: "PROJECT_MANAGER", entityId: c.made.grantProject } });
        if (ok(response)) c.made.roleGranted = true;
        return { response };
    }),
    define("user.role_revoke", "manager_rights", "DELETE", W + "/users/{userId}/roles", async (c) => {
        if (!c.made.grantProject) return null;
        const route = W + "/users/" + c.other + "/roles";
        const grant = { role: "PROJECT_MANAGER", entityId: c.made.grantProject };
        if (!c.made.roleGranted) {
            const granted = await c.call("POST", route, { as: "owner", json: grant });
            if (!ok(granted)) return null;
            c.made.roleGranted = true;
        }
        const response = await c.call("DELETE", route, { json: grant });
        if (ok(response)) c.made.roleGranted = false;
        return { response };
    }),
    // The owner marks that project as a template for the one request and takes the mark back. This case is the last of
    // its group: a role that makes a project becomes its project manager.
    define("project.create_from_template", "manager_rights", "POST", W + "/projects/from-template", async (c) => {
        if (!c.made.grantProject) return null;
        const template = W + "/projects/" + c.made.grantProject + "/template";
        const marked = await c.call("PATCH", template, { as: "owner", json: { isTemplate: true } });
        if (!ok(marked)) return null;
        const response = await c.call("POST", W + "/projects/from-template", { json: { name: c.name("project-from-template"), templateProjectId: c.made.grantProject, isPublic: false } });
        if (ok(response)) add(c.made.projects, idOf(response.body));
        await c.call("PATCH", template, { as: "owner", json: { isTemplate: false } });
        return { response };
    }),

    define("project.create", "projects", "POST", W + "/projects", async (c) => {
        const response = await c.call("POST", W + "/projects", { json: { name: c.name("project"), isPublic: false } });
        if (ok(response)) c.made.projects.push(idOf(response.body));
        return { response };
    }),]);

export function groupsOf(profile) {
    const all = [...new Set(PROBE_CASES.map((probeCase) => probeCase.group))];
    const groups = PROFILES[profile].groups;
    return groups === "all" ? all.filter((group) => !ONE_PROFILE_GROUPS.includes(group)) : all.filter((group) => groups.includes(group));
}

const WEEK_DAYS = ["SUNDAY", "MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY", "SATURDAY"];
// Weeks far in the past, one per account, so that a submitted or approved week touches nothing else.
const OWN_WEEK = { owner: "2024-01-21", member: "2024-01-07", manager: "2024-01-14", team_manager: "2024-01-28" };
const FIXTURE_WEEK = { owner: "2024-02-18", member: "2024-02-04", manager: "2024-02-11", team_manager: "2024-02-25" };
const weekOf = (sunday, weekStart) => at(sunday, Math.max(0, WEEK_DAYS.indexOf(weekStart)), 0).slice(0, 10);

const readPin = (name) => JSON.parse(fs.readFileSync(path.join(root, "spec/evidence", name), "utf8"));

// The role-test workspace is pinned by the sha256 of its id in spec/evidence/role-test-workspace-fingerprint.json, the
// format of the evidence sandbox's pin. Any other workspace stops the run here, before the first request, whatever the
// ACK and the keys say; rolePin is for tests.
export function readEnvironment(env, { rolePin = readPin("role-test-workspace-fingerprint.json") } = {}) {
    const workspaceId = (env.CLOCKIFY_ROLES_WORKSPACE_ID ?? "").trim();
    if (!/^[0-9a-f]{24}$/.test(workspaceId)) throw new ProbeStop("workspace_id_missing");
    const digest = createHash("sha256").update(workspaceId).digest("hex");
    if (JSON.stringify(readPin("live-sandbox-fingerprint.json")).includes(digest)) throw new ProbeStop("this_is_the_live_evidence_sandbox");
    if (rolePin?.algorithm !== "sha256" || !/^[0-9a-f]{64}$/.test(rolePin?.workspaceIdSha256 ?? "") || rolePin.workspaceIdSha256 !== digest) throw new ProbeStop("not_the_pinned_role_test_workspace");
    if (env.CLOCKIFY_ROLE_PROBE_ACK !== "1") throw new ProbeStop("set_CLOCKIFY_ROLE_PROBE_ACK_to_1");
    const keys = {};
    for (const [role, name] of Object.entries(ROLE_KEYS)) keys[ACCOUNT[role]] = (env[name] ?? "").trim();
    if (!keys.owner) throw new ProbeStop("owner_key_missing");
    return { workspaceId, keys };
}

// The routes outside a workspace that a run may call: the account, its workspaces, and a shared report by id.
const GLOBAL_ROUTE = /^\/(user|workspaces|shared-reports\/\{id\})$/;

export function createCaller({ client, workspaceId, keys, role, debug }) {
    return async function call(method, route, { as = "role", query, json, form, host = API, label, accept } = {}) {
        const account = as === "role" ? ACCOUNT[role] : as;
        const key = keys[account];
        if (!key) throw new ProbeStop("key_missing", account);
        const url = new URL(host + route.replace("{workspaceId}", workspaceId));
        const template = route.replace(/[0-9a-f]{24}/g, "{id}");
        const scoped = /\/workspaces\/([^/]+)/.exec(url.pathname);
        if (scoped ? scoped[1] !== workspaceId : !GLOBAL_ROUTE.test(template)) throw new ProbeStop("foreign_workspace", template);
        for (const [name, value] of Object.entries(query ?? {})) {
            for (const item of Array.isArray(value) ? value : [value]) url.searchParams.append(name, item);
        }
        const headers = { "X-Api-Key": key };
        let body;
        if (json !== undefined) {
            headers["Content-Type"] = "application/json";
            body = JSON.stringify(json);
        } else if (form !== undefined) {
            body = new FormData();
            for (const [name, value] of Object.entries(form)) body.set(name, value);
        }
        const response = await client.request(url, { method, headers, body }, { account, method, route: template, step: label ?? "", accept });
        debug?.({ label: label ?? "", as, method, route: template, status: response.status, code: response.body?.code ?? null, message: typeof response.body?.message === "string" ? response.body.message.slice(0, 300) : "", keys: response.body && typeof response.body === "object" && !Array.isArray(response.body) ? Object.keys(response.body).slice(0, 40) : Array.isArray(response.body) ? ["[" + response.body.length + "]"] : [] });
        return response;
    };
}

const need = (response, what) => {
    if (!ok(response)) throw new ProbeStop("fixture_write_failed", what + " " + response.status);
    return response.body;
};

async function setup({ call, workspaceId, state }) {
    const workspaces = need(await call("GET", "/workspaces", { as: "owner" }), "workspaces");
    const workspace = workspaces.find((row) => row.id === workspaceId);
    if (!workspace) throw new ProbeStop("workspace_not_found");
    state.plan = workspace.featureSubscriptionType ?? null;
    state.weekStart = workspace.workspaceSettings?.weekStart ?? "MONDAY";
    state.approvalPeriod = workspace.workspaceSettings?.approvalSettings?.approvalPeriod ?? "WEEKLY";
    const tagName = FIXTURE_PREFIX + " " + state.run;
    const names = { joined: tagName + " joined", hidden: tagName + " hidden", public: tagName + " public", taskJoined: tagName + " task" };
    state.fixtures = { names, projects: {}, tasks: {}, entries: {}, grants: [] };
    const fx = state.fixtures;
    const save = () => state.save();
    const members = [state.users.member, state.users.manager, state.users.team_manager].filter(Boolean).map((userId) => ({ userId, membershipType: "PROJECT", membershipStatus: "ACTIVE" }));
    fx.projects.joined = need(await call("POST", W + "/projects", { as: "owner", json: { name: names.joined, isPublic: false, billable: false, memberships: members } }), "project").id;
    save();
    fx.projects.hidden = need(await call("POST", W + "/projects", { as: "owner", json: { name: names.hidden, isPublic: false, billable: false } }), "project").id;
    save();
    fx.projects.public = need(await call("POST", W + "/projects", { as: "owner", json: { name: names.public, isPublic: true, billable: false } }), "project").id;
    save();
    for (const name of ["joined", "hidden", "public"]) {
        fx.tasks[name] = need(await call("POST", W + "/projects/" + fx.projects[name] + "/tasks", { as: "owner", json: { name: names.taskJoined } }), "task").id;
        save();
    }
    fx.tag = need(await call("POST", W + "/tags", { as: "owner", json: { name: tagName } }), "tag").id;
    save();
    fx.category = need(await call("POST", W + "/expenses/categories", { as: "owner", json: { name: tagName } }), "category").id;
    save();
    fx.policy = need(
        await call("POST", W + "/time-off/policies", {
            as: "owner",
            json: policyBody(tagName),
        }),
        "policy",
    ).id;
    save();
    for (const account of ["member", "manager", "team_manager", "owner"].filter((name) => state.users[name])) {
        const week = weekOf(FIXTURE_WEEK[account], state.weekStart);
        fx.entries[account] = need(
            await call("POST", W + "/user/" + state.users[account] + "/time-entries", {
                as: "owner",
                json: { start: at(week, 2, 9), end: at(week, 2, 10), projectId: fx.projects.joined, taskId: fx.tasks.joined, description: FIXTURE_PREFIX + " fixture" },
            }),
            "entry",
        ).id;
        save();
    }
}

// The manager account is project manager of the joined project during the project manager passes only.
async function setGrant({ call, state }, on) {
    const fx = state.fixtures;
    const has = fx.grants.includes("joined");
    if (on === has) return;
    need(await call(on ? "POST" : "DELETE", W + "/users/" + state.users.manager + "/roles", { as: "owner", json: { role: "PROJECT_MANAGER", entityId: fx.projects.joined } }), "role");
    fx.grants = on ? ["joined"] : [];
    state.save();
}

async function quiet(call, method, route, options) {
    try {
        const response = await call(method, route, { as: "owner", ...options });
        return ok(response);
    } catch (error) {
        if (error instanceof ProbeStop) throw error;
        return false;
    }
}

async function cleanPass(c, leftovers) {
    const left = (kind, done) => {
        if (!done) leftovers.push(kind);
    };
    if (c.made.ownApproval) left("approval", await quiet(c.call, "PATCH", W + "/approval-requests/" + c.made.ownApproval, { json: { state: "WITHDRAWN_SUBMISSION" } }));
    if (c.made.otherApproval) {
        const route = W + "/approval-requests/" + c.made.otherApproval.id;
        if (c.made.otherApproval.state === "APPROVED") left("approval", await quiet(c.call, "PATCH", route, { json: { state: "WITHDRAWN_APPROVAL" } }));
        else left("approval", await quiet(c.call, "PATCH", route, { json: { state: "REJECTED" } }));
    }
    for (const request of c.made.approvals) {
        left("approval", await quiet(c.call, "PATCH", W + "/approval-requests/" + request.id, { json: { state: request.state === "APPROVED" ? "WITHDRAWN_APPROVAL" : "REJECTED" } }));
    }
    if (c.made.requestedForOther) left("time_off_request", await quiet(c.call, "DELETE", W + "/time-off/policies/" + c.more.policy + "/requests/" + c.made.requestedForOther));
    for (const id of c.made.expenses) left("expense", await quiet(c.call, "DELETE", W + "/expenses/" + id));
    if (c.made.ownTimeOff) left("time_off_request", await quiet(c.call, "DELETE", W + "/time-off/policies/" + c.fx.policy + "/requests/" + c.made.ownTimeOff));
    if (c.made.otherTimeOff && !c.made.otherTimeOff.decided) left("time_off_request", await quiet(c.call, "DELETE", W + "/time-off/policies/" + c.fx.policy + "/requests/" + c.made.otherTimeOff.id));
    if (c.made.ownExpense) left("expense", await quiet(c.call, "DELETE", W + "/expenses/" + c.made.ownExpense));
    if (c.made.assignment) left("assignment", await quiet(c.call, "DELETE", W + "/scheduling/assignments/recurring/" + c.made.assignment));
    for (const id of c.made.assignments) left("assignment", await quiet(c.call, "DELETE", W + "/scheduling/assignments/recurring/" + id));
    for (const id of c.made.invoices) left("invoice", await quiet(c.call, "DELETE", W + "/invoices/" + id));
    if (c.made.roleGranted) left("role", await quiet(c.call, "DELETE", W + "/users/" + c.other + "/roles", { json: { role: "PROJECT_MANAGER", entityId: c.made.grantProject } }));
    if (c.made.sharedReport) left("shared_report", await quiet(c.call, "DELETE", W + "/shared-reports/" + c.made.sharedReport, { host: REPORTS }));
    if (c.made.entries.length) left("entry", await quiet(c.call, "DELETE", W + "/user/" + c.self + "/time-entries", { query: { "time-entry-ids": c.made.entries } }));
    if (c.made.otherEntries.length) left("entry", await quiet(c.call, "DELETE", W + "/user/" + c.other + "/time-entries", { query: { "time-entry-ids": c.made.otherEntries } }));
    for (const id of c.made.tags) left("tag", await quiet(c.call, "DELETE", W + "/tags/" + id));
    for (const id of c.made.clients) {
        await quiet(c.call, "PUT", W + "/clients/" + id, { json: { name: c.name("client-archived"), archived: true } });
        left("client", await quiet(c.call, "DELETE", W + "/clients/" + id));
    }
    for (const id of c.made.projects) {
        await quiet(c.call, "PUT", W + "/projects/" + id, { json: { name: c.name("project-archived"), archived: true } });
        left("project", await quiet(c.call, "DELETE", W + "/projects/" + id));
    }
    for (const id of c.made.categories) {
        await quiet(c.call, "PATCH", W + "/expenses/categories/" + id + "/status", { json: { archived: true } });
        left("expense_category", await quiet(c.call, "DELETE", W + "/expenses/categories/" + id));
    }
    for (const id of c.made.policies) {
        await quiet(c.call, "PATCH", W + "/time-off/policies/" + id, { json: { status: "ARCHIVED" } });
        left("time_off_policy", await quiet(c.call, "DELETE", W + "/time-off/policies/" + id));
    }
    for (const id of c.made.groups) left("group", await quiet(c.call, "DELETE", W + "/user-groups/" + id));
}

async function runPass({ call, workspaceId, state, role, profile, only, debug }) {
    const groups = groupsOf(profile).filter((group) => !only || only.includes(group));
    const usesFixtures = groups.some((group) => !NO_FIXTURE_GROUPS.includes(group));
    if (usesFixtures && !state.fixtures?.policy) throw new ProbeStop("run_setup_first");
    const account = ACCOUNT[role];
    const otherAccount = OTHER[role];
    if (usesFixtures) await setGrant({ call, state }, role === "project_manager");
    state.passes = (state.passes ?? 0) + 1;
    state.save();
    const suffix = profile + role.slice(0, 2) + state.passes;
    const c = {
        call,
        workspaceId,
        fx: { ...state.fixtures, approvalPeriod: state.approvalPeriod },
        self: state.users[account],
        other: state.users[otherAccount],
        otherAccount,
        account,
        // A public project that is not a fixture, for the groups that run without fixtures.
        openProject: state.openProject,
        // What "prepare-more" made: a project the manager account created and a task on it, a client, an expense of the
        // member and its category, a time off policy and a user group.
        more: state.more ?? {},
        manager: state.users.manager,
        week: weekOf(OWN_WEEK[account], state.weekStart),
        otherWeek: weekOf(FIXTURE_WEEK[otherAccount], state.weekStart),
        // The week of the fixture entry of the account under test, so that its own report has a row in every profile.
        ownFixtureWeek: weekOf(FIXTURE_WEEK[account], state.weekStart),
        timeOffDay: at("2031-03-03", state.passes * 7, 0).slice(0, 10),
        name: (kind) => [FIXTURE_PREFIX, state.run, kind, suffix, Math.random().toString(36).slice(2, 6)].join(" "),
        role,
        made: { projects: [], tags: [], clients: [], entries: [], otherEntries: [], expenses: [], approvals: [], categories: [], policies: [], groups: [], assignments: [], invoices: [] },
        flags: {},
    };
    const recorder = createRecorder({ role, profile, plan: state.plan });
    const leftovers = [];
    let stopped = null;
    try {
        for (const probeCase of PROBE_CASES) {
            if (!groups.includes(probeCase.group)) continue;
            debug?.({ case: probeCase.id });
            const result = await probeCase.run(c);
            if (result === null) recorder.record(probeCase, null, "prerequisite_missing");
            else if ("response" in result) recorder.record(probeCase, result.response, result.observed);
            else recorder.record(probeCase, result);
        }
    } catch (error) {
        if (!(error instanceof ProbeStop)) throw error;
        stopped = error;
    }
    try {
        await cleanPass(c, leftovers);
    } catch (error) {
        if (!(error instanceof ProbeStop)) throw error;
        leftovers.push("cleanup_stopped_" + error.reason);
    }
    if (stopped) throw new ProbeStop(stopped.reason, "after " + recorder.rows.length + " cases; leftovers: " + (leftovers.join(",") || "none"));
    return { rows: recorder.rows, groups, leftovers };
}

async function teardown({ call, state }) {
    const fx = state.fixtures ?? {};
    const results = {};
    if (fx.grants?.length) await setGrant({ call, state }, false);
    // A submission that somebody else made cannot be withdrawn by an admin, only rejected.
    const pending = await call("GET", W + "/approval-requests", { as: "owner", query: { status: "PENDING", "page-size": "200" } });
    for (const row of ok(pending) ? listOf(pending.body) : []) {
        const start = row.approvalRequest?.dateRange?.start ?? "";
        if (start >= "2024-01-01" && start < "2024-03-01") results["approval_" + Object.keys(results).length] = await quiet(call, "PATCH", W + "/approval-requests/" + row.approvalRequest.id, { json: { state: "REJECTED" } });
    }
    const entryIds = Object.entries(fx.entries ?? {});
    for (const [account, id] of entryIds) results["entry_" + account] = await quiet(call, "DELETE", W + "/user/" + state.users[account] + "/time-entries", { query: { "time-entry-ids": [id] } });
    if (fx.policy) {
        await quiet(call, "PATCH", W + "/time-off/policies/" + fx.policy, { json: { status: "ARCHIVED" } });
        results.policy = await quiet(call, "DELETE", W + "/time-off/policies/" + fx.policy);
    }
    if (fx.category) {
        await quiet(call, "PATCH", W + "/expenses/categories/" + fx.category + "/status", { json: { archived: true } });
        results.category = await quiet(call, "DELETE", W + "/expenses/categories/" + fx.category);
    }
    if (fx.tag) results.tag = await quiet(call, "DELETE", W + "/tags/" + fx.tag);
    for (const [name, id] of Object.entries(fx.projects ?? {})) {
        await quiet(call, "PUT", W + "/projects/" + id, { json: { name: fx.names[name], archived: true } });
        results["project_" + name] = await quiet(call, "DELETE", W + "/projects/" + id);
    }
    return results;
}

// The records of the groups more_writes and single_reads. The manager account creates the project, which makes it the
// project manager of that project; run this while the account is a project manager.
async function prepareMore({ call, state }) {
    if (state.more?.project) throw new ProbeStop("more_exists");
    const more = {};
    state.more = more;
    const project = need(await call("POST", W + "/projects", { as: "manager", json: { name: [FIXTURE_PREFIX, state.run, "more"].join(" "), isPublic: true } }), "project");
    more.project = project.id;
    more.projectName = project.name;
    state.save();
    const moreName = [FIXTURE_PREFIX, state.run, "more"].join(" ");
    more.task = need(await call("POST", W + "/projects/" + more.project + "/tasks", { as: "manager", json: { name: moreName } }), "task").id;
    state.save();
    more.client = listOf(need(await call("GET", W + "/clients", { as: "owner", query: { "page-size": "1" } }), "clients"))[0]?.id ?? null;
    let category = listOf(need(await call("GET", W + "/expenses/categories", { as: "owner", query: { "page-size": "50" } }), "categories"), "categories").find((row) => row.archived !== true)?.id;
    if (!category) {
        category = need(await call("POST", W + "/expenses/categories", { as: "owner", json: { name: [FIXTURE_PREFIX, state.run, "more"].join(" ") } }), "category").id;
        more.category = category;
    }
    more.categoryId = category;
    state.save();
    const expense = need(
        await call("POST", W + "/expenses", { as: "owner", form: { amount: "12.5", categoryId: category, date: at(FIXTURE_WEEK.member, 2, 0), userId: state.users.member, projectId: more.project, notes: FIXTURE_PREFIX } }),
        "expense",
    );
    more.expense = idOf(expense);
    state.save();
    more.policy = need(await call("POST", W + "/time-off/policies", { as: "owner", json: policyBody(moreName) }), "policy").id;
    state.save();
    const group = need(await call("POST", W + "/user-groups", { as: "owner", json: { name: moreName } }), "group");
    more.group = group.id;
    more.groupName = group.name;
    state.save();
    return { project: true, task: true, client: more.client !== null, categoryCreated: more.category !== undefined, expense: more.expense !== null, policy: true, group: true };
}

async function teardownMore({ call, state }) {
    const more = state.more ?? {};
    const results = {};
    if (more.expense) results.expense = await quiet(call, "DELETE", W + "/expenses/" + more.expense);
    if (more.category) {
        await quiet(call, "PATCH", W + "/expenses/categories/" + more.category + "/status", { json: { archived: true } });
        results.category = await quiet(call, "DELETE", W + "/expenses/categories/" + more.category);
    }
    if (more.policy) {
        await quiet(call, "PATCH", W + "/time-off/policies/" + more.policy, { json: { status: "ARCHIVED" } });
        results.policy = await quiet(call, "DELETE", W + "/time-off/policies/" + more.policy);
    }
    if (more.group) results.group = await quiet(call, "DELETE", W + "/user-groups/" + more.group);
    if (more.project) {
        await quiet(call, "PUT", W + "/projects/" + more.project, { json: { name: more.projectName, archived: true } });
        results.project = await quiet(call, "DELETE", W + "/projects/" + more.project);
    }
    if (Object.values(results).every(Boolean)) {
        delete state.more;
        state.save();
    }
    return results;
}

// One list per kind of record; counts what still carries the fixture prefix.
async function verifyClean({ call, state }) {
    const count = (response, pick, ...keys) => (ok(response) ? listOf(response.body, ...keys).filter(pick).length : -1);
    const named = (row) => typeof row.name === "string" && row.name.startsWith(FIXTURE_PREFIX);
    const noted = (field) => (row) => typeof row[field] === "string" && row[field].startsWith(FIXTURE_PREFIX);
    const left = {};
    left.projects = count(await call("GET", W + "/projects", { as: "owner", query: { name: FIXTURE_PREFIX, "page-size": "200" } }), named);
    left.tags = count(await call("GET", W + "/tags", { as: "owner", query: { name: FIXTURE_PREFIX, "page-size": "200" } }), named);
    left.clients = count(await call("GET", W + "/clients", { as: "owner", query: { name: FIXTURE_PREFIX, "page-size": "200" } }), named);
    left.expenseCategories = count(await call("GET", W + "/expenses/categories", { as: "owner", query: { "page-size": "200" } }), named, "categories");
    left.timeOffPolicies = count(await call("GET", W + "/time-off/policies", { as: "owner", query: { "page-size": "200" } }), named);
    left.timeOffRequests = count(await call("POST", W + "/time-off/requests", { as: "owner", json: { page: 1, pageSize: 200, statuses: ["ALL"] } }), noted("note"), "requests");
    left.expenses = count(await call("GET", W + "/expenses", { as: "owner", query: { "page-size": "200" } }), noted("notes"), "expenses.expenses");
    left.pendingApprovals = count(await call("GET", W + "/approval-requests", { as: "owner", query: { status: "PENDING", "page-size": "200" } }), () => true);
    left.entries = count(
        await call("POST", W + "/reports/detailed", {
            as: "owner",
            host: REPORTS,
            json: { dateRangeStart: "2024-01-01T00:00:00Z", dateRangeEnd: "2024-03-01T00:00:00Z", detailedFilter: { page: 1, pageSize: 200 }, exportType: "JSON", amountShown: "HIDE_AMOUNT" },
        }),
        noted("description"),
        "timeentries",
        "timeEntries",
    );
    for (const account of Object.keys(state.users)) {
        left["runningTimer_" + account] = count(await call("GET", W + "/user/" + state.users[account] + "/time-entries", { as: "owner", query: { "in-progress": "true" } }), noted("description"));
    }
    return left;
}

function openState(file) {
    const state = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
    Object.defineProperty(state, "save", { enumerable: false, value: () => fs.writeFileSync(file, JSON.stringify(state, null, 2) + "\n", { mode: 0o600 }) });
    return state;
}

function option(args, name) {
    const index = args.indexOf("--" + name);
    return index === -1 ? undefined : args[index + 1];
}

async function main() {
    const [command, ...args] = process.argv.slice(2);
    if (command === "plan" || command === undefined) {
        const profile = option(args, "profile") ?? "a";
        const groups = groupsOf(profile);
        const cases = PROBE_CASES.filter((probeCase) => groups.includes(probeCase.group)).map(({ id, group, method, route }) => ({ id, group, method, route }));
        console.log(JSON.stringify({ profile, label: PROFILES[profile].label, cases }, null, 2));
        return;
    }
    const stateFile = option(args, "state");
    if (!stateFile) throw new ProbeStop("state_file_missing");
    const { workspaceId, keys } = readEnvironment(process.env);
    const state = openState(stateFile);
    const role = option(args, "role") ?? "owner";
    const profile = option(args, "profile") ?? "a";
    const debugFile = option(args, "debug");
    const debug = debugFile ? (line) => fs.appendFileSync(debugFile, JSON.stringify(line) + "\n", { mode: 0o600 }) : undefined;
    const ledgerFile = option(args, "ledger");
    const onRequest = ledgerFile ? (line) => fs.appendFileSync(ledgerFile, JSON.stringify(line) + "\n", { mode: 0o600 }) : undefined;
    const client = createPacedClient({ budget: Number(option(args, "budget") ?? 130), minIntervalMs: Number(option(args, "interval") ?? 1100), onRequest });
    const call = createCaller({ client, workspaceId, keys, role, debug });
    const summary = { command, role, profile };
    try {
        if (command === "setup") {
            if (state.fixtures?.policy) throw new ProbeStop("fixtures_exist");
            state.run = Math.random().toString(36).slice(2, 7);
            state.users = {};
            for (const account of ["owner", "member", "manager", "team_manager"].filter((name) => keys[name])) {
                const who = need(await call("GET", "/user", { as: account }), "user");
                if (who.activeWorkspace !== workspaceId) throw new ProbeStop("wrong_active_workspace", account);
                state.users[account] = who.id;
                const running = need(await call("GET", W + "/user/" + who.id + "/time-entries", { as: account, query: { "in-progress": "true" } }), "timer");
                if (running.length) throw new ProbeStop("a_timer_is_running", account);
            }
            state.save();
            await setup({ call, workspaceId, state });
            summary.fixtures = "created";
        } else if (command === "run") {
            // A state file made before the team manager had an account of its own lacks its user.
            const account = ACCOUNT[role];
            if (state.users && !state.users[account]) {
                const who = need(await call("GET", "/user", { as: account }), "user");
                if (who.activeWorkspace !== workspaceId) throw new ProbeStop("wrong_active_workspace", account);
                state.users[account] = who.id;
                state.save();
            }
            const result = await runPass({ call, workspaceId, state, role, profile, only: option(args, "only")?.split(","), debug });
            const matrixFile = option(args, "matrix");
            if (matrixFile) {
                const current = fs.existsSync(matrixFile) ? JSON.parse(fs.readFileSync(matrixFile, "utf8")) : null;
                const merged = mergeMatrix(current, { role, profile, plan: state.plan, groups: result.groups, rows: result.rows, workspace: workspaceFingerprint(workspaceId), measuredOn: new Date().toISOString().slice(0, 10) });
                fs.writeFileSync(matrixFile, JSON.stringify(merged, null, 2) + "\n");
            }
            summary.cases = result.rows.length;
            summary.leftovers = result.leftovers;
            summary.statuses = result.rows.reduce((counts, row) => ({ ...counts, [String(row.status)]: (counts[String(row.status)] ?? 0) + 1 }), {});
        } else if (command === "teardown") {
            summary.deleted = await teardown({ call, state });
            if (Object.values(summary.deleted).every(Boolean)) {
                delete state.fixtures;
                state.save();
            }
        } else if (command === "prepare-more") {
            summary.more = await prepareMore({ call, state });
        } else if (command === "teardown-more") {
            summary.deleted = await teardownMore({ call, state });
        } else if (command === "verify-clean") {
            summary.left = await verifyClean({ call, state });
        } else {
            throw new ProbeStop("unknown_command", command);
        }
    } finally {
        summary.requests = client.count;
        console.log(JSON.stringify(summary));
    }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
    main().catch((error) => {
        console.error(error instanceof ProbeStop ? "role-access-probe stopped: " + error.message : error);
        process.exitCode = 1;
    });
}
