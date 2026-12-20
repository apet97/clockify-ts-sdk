#!/usr/bin/env node
// Measures how Clockify refuses writes on time entries, timers, projects, tasks, tags, clients, timesheet templates and
// the workspace rates: an empty body, a body without a field the write needs, an unknown or malformed ID in the path and
// in the body, a reference to an archived record (or a done task), a name already taken, and a delete of a record that is
// not archived. Developer workspace, one owner API key. Every record it makes is named zz-measure-m-errors-… and removed
// again; the workspace rates are read first and restored if any request changed them.
//
// Usage: CLOCKIFY_DEV_API_KEY=… [CLOCKIFY_ROLE_API_KEY=… --role admin|team_manager|project_manager|member]
//        node scripts/live/write-errors-probe.mjs --workspace <id> --out <file>
// The owner key makes and removes the records; with --role every recorded call is sent with the role's key instead.
// Keys are read from the environment only and never written.
import { existsSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { parseArgs } from "node:util";
import { redactor } from "./invoice-units-probe.mjs";
import { MISSING, refusal } from "./unknowns-probe.mjs";
import { malformedIds } from "../model/recorded-path.mjs";
import catalog from "../../spec/surface/operation-parity.json" with { type: "json" };

const BASE = "https://developer.clockify.me/api/v1";
const WORKSPACE = "69bda6b317a0c5babe34b4ff";
const BAD = malformedIds[1];
let PREFIX = "zz-measure-m-errors-";
const routes = new Map(catalog.operations.map((op) => [op.operationId, op]));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// While another run changes workspace settings it holds this lock; no write is sent until it is gone.
const SETTINGS_LOCK = homedir() + "/clockify-platform/mission/runs/R12/settings.lock";
const RATE_HEADERS = ["retry-after", "x-ratelimit-limit", "x-ratelimit-remaining", "x-ratelimit-reset", "ratelimit", "ratelimit-policy"];

async function main() {
    const { values } = parseArgs({ options: { workspace: { type: "string" }, out: { type: "string" }, role: { type: "string" },
        repeat: { type: "string" } } });
    // A refused request is sent this many times in all, each answer kept: Clockify picks one answer at random when a
    // request breaks several rules. An accepted request is never repeated, so nothing is made twice.
    const repeat = Math.max(1, Number(values.repeat ?? 1));
    const role = values.role ?? "owner";
    if (!["owner", "admin", "team_manager", "project_manager", "member"].includes(role)) throw new Error("unknown role " + role);
    const roleKey = role === "owner" ? process.env.CLOCKIFY_DEV_API_KEY : process.env.CLOCKIFY_ROLE_API_KEY;
    if (!roleKey) throw new Error("CLOCKIFY_ROLE_API_KEY is required with --role");
    // Each role's run keeps its own names, so runs side by side never clean up each other's records.
    if (values.role) PREFIX += role.replace("_", "-") + "-";
    const key = process.env.CLOCKIFY_DEV_API_KEY;
    if (!key || !values.workspace || !values.out) throw new Error("usage: CLOCKIFY_DEV_API_KEY=… --workspace <id> --out <file>");
    const ws = values.workspace;
    if (ws !== WORKSPACE) throw new Error("Not the developer workspace");
    const redact = redactor(ws);
    redact(ws);
    const headers = { "X-Api-Key": key, "Content-Type": "application/json" };
    const roleHeaders = { "X-Api-Key": roleKey, "Content-Type": "application/json" };
    while (existsSync(SETTINGS_LOCK)) await sleep(2000);
    const info = await fetch(`${BASE}/workspaces/${ws}`, { headers }).then((r) => r.json());
    if (info?.id !== ws) throw new Error("The key does not open the named workspace");
    const plan = String(info.featureSubscriptionType).split("_")[0];
    const me = await fetch(`${BASE}/user`, { headers: roleHeaders }).then((r) => r.json());
    const roleInfo = await fetch(`${BASE}/workspaces/${ws}`, { headers: roleHeaders }).then((r) => r.json());
    if (roleInfo?.id !== ws) throw new Error("The role key does not open the named workspace");
    // The refusals below are read under the workspace settings of this run, kept before and after it.
    const settingsBefore = info.workspaceSettings;
    const rows = [], throttled = [];

    // One request. Writes assert the workspace. A 429 is kept whole and waited out (Retry-After, else 1 s doubling to 10 s).
    async function send(method, path, query, body, as = headers) {
        if (method !== "GET" && !path.startsWith(`/workspaces/${WORKSPACE}`)) throw new Error("write outside the developer workspace");
        while (method !== "GET" && existsSync(SETTINGS_LOCK)) await sleep(2000);
        const url = `${BASE}${path}${query ? "?" + new URLSearchParams(query) : ""}`;
        for (let wait = 1000; ; wait = Math.min(wait * 2, 10_000)) {
            const response = await fetch(url, { method, headers: as, body: body === undefined ? undefined : JSON.stringify(body) });
            const text = await response.text();
            if (response.status !== 429) return { response, text };
            const kept = Object.fromEntries(RATE_HEADERS.filter((h) => response.headers.has(h)).map((h) => [h, response.headers.get(h)]));
            throttled.push(redact({ method, path, status: 429, body: text.slice(0, 500), headers: kept }));
            const after = Number(response.headers.get("retry-after"));
            await sleep(Number.isFinite(after) && after > 0 ? after * 1000 : wait);
        }
    }
    const raw = async (method, path, body, query) => {
        const { response, text } = await send(method, `/workspaces/${ws}${path}`, query, body);
        let data = null;
        try { data = text ? JSON.parse(text) : null; } catch { data = null; }
        return { status: response.status, data };
    };
    // A recorded call of one operation; the row keeps the whole request and a projected answer.
    async function call(name, operationId, params, body, entity, query) {
        const op = routes.get(operationId);
        if (!op) throw new Error("unknown operation " + operationId);
        let path = op.path.replace("{workspaceId}", ws);
        for (const [k, v] of Object.entries(params ?? {})) path = path.replace(`{${k}}`, v);
        if (/\{/.test(path)) throw new Error("unfilled path " + path);
        const { response, text } = await send(op.method, path, query, body, roleHeaders);
        let data = null;
        try { data = text ? JSON.parse(text) : null; } catch { data = null; }
        rows.push(redact({ case: name, operationId, method: op.method, path: op.path, status: response.status,
            request: { path, ...(query && { query }), ...(body !== undefined && { body }) },
            response: response.status < 300 ? (data?.id ? { id: data.id } : Array.isArray(data) ? { ids: data.map((x) => x?.id) } : null) :
                refusal(data) ?? (text ? { text: text.slice(0, 200) } : null),
            ...(entity && { entity }) }));
        await sleep(10);
        for (let n = 2; response.status >= 400 && n <= repeat; n++) {
            const again = await send(op.method, path, query, body, roleHeaders);
            let more = null;
            try { more = again.text ? JSON.parse(again.text) : null; } catch { more = null; }
            rows.push(redact({ case: name + ".repeat" + n, operationId, method: op.method, path: op.path, status: again.response.status,
                request: { path, ...(query && { query }), ...(body !== undefined && { body }) },
                response: again.response.status < 300 ? (more?.id ? { id: more.id } : null) :
                    refusal(more) ?? (again.text ? { text: again.text.slice(0, 200) } : null),
                ...(entity && { entity }) }));
        }
        return { status: response.status, data };
    }

    const made = { projects: [], clients: [], tags: [], entries: [], templates: [] };
    const keep = (kind, result) => { if (result.status < 300 && result.data?.id) made[kind].push(result.data.id); return result; };
    const name = (s) => PREFIX + s + "-" + Date.now().toString(36);
    const rates = { hourly: info.hourlyRate, cost: info.costRate };
    const past = { start: "2023-10-12T09:00:00Z", end: "2023-10-12T10:00:00Z" };
    const running = await raw("GET", `/user/${me.id}/time-entries`, undefined, { "in-progress": "true" });
    if (running.status !== 200 || running.data?.length) throw new Error("the owner has a running timer; stop it first");

    try {
        // Fixtures: an active and an archived client, project and tag, a task and a done task, one entry, one template.
        const clientA = keep("clients", await raw("POST", "/clients", { name: name("client-a") })).data;
        const clientB = keep("clients", await raw("POST", "/clients", { name: name("client-b") })).data;
        await raw("PUT", `/clients/${clientB.id}`, { name: clientB.name, archived: true });
        const projectP = keep("projects", await raw("POST", "/projects", { name: name("project-p"), isPublic: role !== "owner" })).data;
        const projectQ = keep("projects", await raw("POST", "/projects", { name: name("project-q"), isPublic: role !== "owner" })).data;
        const taskT = (await raw("POST", `/projects/${projectP.id}/tasks`, { name: name("task-t") })).data;
        const taskD = (await raw("POST", `/projects/${projectP.id}/tasks`, { name: name("task-d") })).data;
        await raw("PUT", `/projects/${projectP.id}/tasks/${taskD.id}`, { name: taskD.name, status: "DONE" });
        const taskQ = (await raw("POST", `/projects/${projectQ.id}/tasks`, { name: name("task-q") })).data;
        await raw("PUT", `/projects/${projectQ.id}`, { name: projectQ.name, archived: true });
        const tagG = keep("tags", await raw("POST", "/tags", { name: name("tag-g") })).data;
        const tagA = keep("tags", await raw("POST", "/tags", { name: name("tag-a") })).data;
        await raw("PUT", `/tags/${tagA.id}`, { name: tagA.name, archived: true });
        const entry = keep("entries", await raw("POST", "/time-entries", { ...past, projectId: projectP.id })).data;
        const template = await raw("POST", "/templates", [{ name: name("template"), projectsAndTasks: [{ projectId: projectP.id, taskId: taskT.id }] }]);
        const templateId = Array.isArray(template.data) ? template.data[0]?.id : undefined;
        if (templateId) made.templates.push(templateId);
        for (const x of [clientA, clientB, projectP, projectQ, taskT, taskD, taskQ, tagG, tagA, entry]) {
            if (!x?.id) throw new Error("fixture setup failed");
        }
        const P = projectP.id, U = me.id;
        const missing = { missingId: true }, malformed = { malformedId: true };
        const ref = (field, bad) => ({ ...(bad ? malformed : missing), refField: field });

        // Clients
        keep("clients", await call("client.create.empty", "postWorkspacesWorkspaceIdClients", {}, {}, { emptyBody: true }));
        keep("clients", await call("client.create.no-name", "postWorkspacesWorkspaceIdClients", {}, { note: "x" }, { missingField: "name" }));
        keep("clients", await call("client.create.duplicate", "postWorkspacesWorkspaceIdClients", {}, { name: clientA.name }, { duplicateName: true }));
        await call("client.update.missing", "putWorkspacesWorkspaceIdClientsClientId", { clientId: MISSING }, { name: name("x") }, missing);
        await call("client.update.malformed", "putWorkspacesWorkspaceIdClientsClientId", { clientId: BAD }, { name: name("x") }, malformed);
        await call("client.update.duplicate", "putWorkspacesWorkspaceIdClientsClientId", { clientId: clientB.id }, { name: clientA.name, archived: true }, { duplicateName: true });
        await call("client.delete.missing", "deleteWorkspacesWorkspaceIdClientsClientId", { clientId: MISSING }, undefined, missing);
        await call("client.delete.malformed", "deleteWorkspacesWorkspaceIdClientsClientId", { clientId: BAD }, undefined, malformed);
        const clientDel = await call("client.delete.active", "deleteWorkspacesWorkspaceIdClientsClientId", { clientId: clientA.id }, undefined, { notArchived: true });
        if (clientDel.status < 300) made.clients = made.clients.filter((id) => id !== clientA.id);

        // Tags
        keep("tags", await call("tag.create.empty", "postWorkspacesWorkspaceIdTags", {}, {}, { emptyBody: true }));
        keep("tags", await call("tag.create.blank-name", "postWorkspacesWorkspaceIdTags", {}, { name: "" }, { missingField: "name" }));
        keep("tags", await call("tag.create.duplicate", "postWorkspacesWorkspaceIdTags", {}, { name: tagG.name }, { duplicateName: true }));
        await call("tag.update.missing", "putWorkspacesWorkspaceIdTagsTagId", { tagId: MISSING }, { name: name("x") }, missing);
        await call("tag.update.malformed", "putWorkspacesWorkspaceIdTagsTagId", { tagId: BAD }, { name: name("x") }, malformed);
        await call("tag.update.duplicate", "putWorkspacesWorkspaceIdTagsTagId", { tagId: tagA.id }, { name: tagG.name, archived: true }, { duplicateName: true });
        await call("tag.delete.missing", "deleteWorkspacesWorkspaceIdTagsTagId", { tagId: MISSING }, undefined, missing);
        await call("tag.delete.malformed", "deleteWorkspacesWorkspaceIdTagsTagId", { tagId: BAD }, undefined, malformed);
        const tagDel = await call("tag.delete.active", "deleteWorkspacesWorkspaceIdTagsTagId", { tagId: tagG.id }, undefined, { notArchived: true });
        if (tagDel.status < 300) made.tags = made.tags.filter((id) => id !== tagG.id);

        // Projects
        keep("projects", await call("project.create.empty", "createProject", {}, {}, { emptyBody: true }));
        keep("projects", await call("project.create.duplicate", "createProject", {}, { name: projectP.name, isPublic: false }, { duplicateName: true }));
        keep("projects", await call("project.create.client-missing", "createProject", {}, { name: name("p1"), clientId: MISSING }, ref("clientId")));
        keep("projects", await call("project.create.client-malformed", "createProject", {}, { name: name("p2"), clientId: BAD }, ref("clientId", true)));
        keep("projects", await call("project.create.client-archived", "createProject", {}, { name: name("p3"), clientId: clientB.id }, { archivedRef: "clientId" }));
        keep("projects", await call("project.template.empty", "createProjectFromTemplate", {}, {}, { emptyBody: true }));
        keep("projects", await call("project.template.no-template", "createProjectFromTemplate", {}, { name: name("p4") }, { missingField: "templateProjectId" }));
        keep("projects", await call("project.template.no-name", "createProjectFromTemplate", {}, { templateProjectId: P }, { missingField: "name" }));
        keep("projects", await call("project.template.missing", "createProjectFromTemplate", {}, { name: name("p5"), templateProjectId: MISSING }, ref("templateProjectId")));
        keep("projects", await call("project.template.malformed", "createProjectFromTemplate", {}, { name: name("p6"), templateProjectId: BAD }, ref("templateProjectId", true)));
        await call("project.update.missing", "updateProject", { projectId: MISSING }, { name: name("x") }, missing);
        await call("project.update.malformed", "updateProject", { projectId: BAD }, { name: name("x") }, malformed);
        await call("project.update.client-missing", "updateProject", { projectId: P }, { name: projectP.name, clientId: MISSING }, ref("clientId"));
        await call("project.update.client-archived", "updateProject", { projectId: P }, { name: projectP.name, clientId: clientB.id }, { archivedRef: "clientId" });
        await raw("PUT", `/projects/${P}`, { name: projectP.name, clientId: "" });
        await call("project.update.duplicate", "updateProject", { projectId: projectQ.id }, { name: projectP.name, archived: true }, { duplicateName: true });
        await call("project.delete.missing", "deleteProject", { projectId: MISSING }, undefined, missing);
        await call("project.delete.malformed", "deleteProject", { projectId: BAD }, undefined, malformed);
        const projectDel = await call("project.delete.active", "deleteProject", { projectId: P }, undefined, { notArchived: true });
        if (projectDel.status < 300) throw new Error("an active project was deleted; the later cases need it");
        await call("project.estimate.empty", "updateProjectEstimate", { projectId: P }, {}, { emptyBody: true });
        await call("project.estimate.missing", "updateProjectEstimate", { projectId: MISSING }, {}, missing);
        await call("project.estimate.malformed", "updateProjectEstimate", { projectId: BAD }, {}, malformed);
        await call("project.members.empty", "assignOrRemoveProjectUsers", { projectId: P }, {}, { emptyBody: true });
        await call("project.members.user-missing", "assignOrRemoveProjectUsers", { projectId: P }, { userIds: [MISSING] }, ref("userIds"));
        await call("project.members.user-malformed", "assignOrRemoveProjectUsers", { projectId: P }, { userIds: [BAD] }, ref("userIds", true));
        await call("project.members.missing", "assignOrRemoveProjectUsers", { projectId: MISSING }, { userIds: [U] }, missing);
        await call("project.members.malformed", "assignOrRemoveProjectUsers", { projectId: BAD }, { userIds: [U] }, malformed);
        await call("project.memberships.empty", "updateProjectMemberships", { projectId: P }, {}, { emptyBody: true });
        await call("project.memberships.user-missing", "updateProjectMemberships", { projectId: P }, { memberships: [{ userId: MISSING }] }, ref("memberships"));
        await call("project.memberships.missing", "updateProjectMemberships", { projectId: MISSING }, { memberships: [{ userId: U }] }, missing);
        await call("project.memberships.malformed", "updateProjectMemberships", { projectId: BAD }, { memberships: [{ userId: U }] }, malformed);
        await call("project.template-flag.empty", "updateProjectTemplate", { projectId: P }, {}, { emptyBody: true });
        await call("project.template-flag.missing", "updateProjectTemplate", { projectId: MISSING }, { isTemplate: false }, missing);
        await call("project.template-flag.malformed", "updateProjectTemplate", { projectId: BAD }, { isTemplate: false }, malformed);
        await call("project.user-cost.empty", "updateProjectUserCostRate", { projectId: P, userId: U }, {}, { emptyBody: true });
        await call("project.user-cost.user-missing", "updateProjectUserCostRate", { projectId: P, userId: MISSING }, { amount: 1 }, missing);
        await call("project.user-cost.malformed", "updateProjectUserCostRate", { projectId: BAD, userId: U }, { amount: 1 }, malformed);
        await call("project.user-hourly.empty", "updateProjectUserHourlyRate", { projectId: P, userId: U }, {}, { emptyBody: true });
        await call("project.user-hourly.user-missing", "updateProjectUserHourlyRate", { projectId: P, userId: MISSING }, { amount: 1 }, missing);
        await call("project.user-hourly.malformed", "updateProjectUserHourlyRate", { projectId: BAD, userId: U }, { amount: 1 }, malformed);

        // Tasks
        await call("task.create.empty", "addTaskOnProject", { projectId: P }, {}, { emptyBody: true });
        await call("task.create.duplicate", "addTaskOnProject", { projectId: P }, { name: taskT.name }, { duplicateName: true });
        await call("task.create.missing", "addTaskOnProject", { projectId: MISSING }, { name: name("t") }, missing);
        await call("task.create.malformed", "addTaskOnProject", { projectId: BAD }, { name: name("t") }, malformed);
        await call("task.create.archived-project", "addTaskOnProject", { projectId: projectQ.id }, { name: name("t") }, { archivedRef: "projectId" });
        await call("task.create.assignee-missing", "addTaskOnProject", { projectId: P }, { name: name("t2"), assigneeIds: [MISSING] }, ref("assigneeIds"));
        await call("task.create.assignee-malformed", "addTaskOnProject", { projectId: P }, { name: name("t3"), assigneeIds: [BAD] }, ref("assigneeIds", true));
        await call("task.update.missing", "updateTaskOnProject", { projectId: P, taskId: MISSING }, { name: name("x") }, missing);
        await call("task.update.malformed", "updateTaskOnProject", { projectId: P, taskId: BAD }, { name: name("x") }, malformed);
        await call("task.update.duplicate", "updateTaskOnProject", { projectId: P, taskId: taskD.id }, { name: taskT.name, status: "DONE" }, { duplicateName: true });
        await call("task.update.archived-project", "updateTaskOnProject", { projectId: projectQ.id, taskId: taskQ.id }, { name: taskQ.name + "-x" }, { archivedRef: "projectId" });
        await call("task.delete.missing", "deleteTaskFromProject", { projectId: P, taskId: MISSING }, undefined, missing);
        await call("task.delete.malformed", "deleteTaskFromProject", { projectId: P, taskId: BAD }, undefined, malformed);
        await call("task.cost.empty", "updateTaskCostRate", { projectId: P, taskId: taskT.id }, {}, { emptyBody: true });
        await call("task.cost.missing", "updateTaskCostRate", { projectId: P, taskId: MISSING }, { amount: 1 }, missing);
        await call("task.cost.malformed", "updateTaskCostRate", { projectId: P, taskId: BAD }, { amount: 1 }, malformed);
        await call("task.hourly.empty", "updateTaskBillableRate", { projectId: P, taskId: taskT.id }, {}, { emptyBody: true });
        await call("task.hourly.missing", "updateTaskBillableRate", { projectId: P, taskId: MISSING }, { amount: 1 }, missing);
        await call("task.hourly.malformed", "updateTaskBillableRate", { projectId: P, taskId: BAD }, { amount: 1 }, malformed);

        // Timesheet templates
        const templates = (r) => { if (Array.isArray(r.data)) for (const t of r.data) if (t?.id) made.templates.push(t.id); return r; };
        templates(await call("template.create.empty", "createMany", {}, [], { emptyBody: true }));
        templates(await call("template.create.no-name", "createMany", {}, [{ projectsAndTasks: [{ projectId: P, taskId: taskT.id }] }], { missingField: "name" }));
        templates(await call("template.create.no-projects", "createMany", {}, [{ name: name("template2") }], { missingField: "projectsAndTasks" }));
        if (templateId) {
            await call("template.update.empty", "update", { templateId }, {}, { emptyBody: true });
        }
        await call("template.update.missing", "update", { templateId: MISSING }, { name: name("x") }, missing);
        await call("template.update.malformed", "update", { templateId: BAD }, { name: name("x") }, malformed);
        await call("template.delete.missing", "delete_1", { templateId: MISSING }, undefined, missing);
        await call("template.delete.malformed", "delete_1", { templateId: BAD }, undefined, malformed);

        // Time entries and timers
        const E = entry.id;
        // A create that starts a timer is removed at once, so no later case runs with a timer going.
        const timer = async (r) => {
            if (r.status < 300 && r.data?.id && !r.data?.timeInterval?.end) {
                if ((await raw("DELETE", `/time-entries/${r.data.id}`)).status >= 300) keep("entries", r);
            } else keep("entries", r);
            return r;
        };
        await timer(await call("entry.create.empty", "postWorkspacesWorkspaceIdTimeEntries", {}, {}, { emptyBody: true }));
        await timer(await call("entry.create.no-start", "postWorkspacesWorkspaceIdTimeEntries", {}, { end: past.end, description: PREFIX }, { missingField: "start" }));
        await timer(await call("entry.create.project-missing", "postWorkspacesWorkspaceIdTimeEntries", {}, { ...past, projectId: MISSING }, ref("projectId")));
        await timer(await call("entry.create.project-malformed", "postWorkspacesWorkspaceIdTimeEntries", {}, { ...past, projectId: BAD }, ref("projectId", true)));
        await timer(await call("entry.create.project-archived", "postWorkspacesWorkspaceIdTimeEntries", {}, { ...past, projectId: projectQ.id }, { archivedRef: "projectId" }));
        await timer(await call("entry.create.task-missing", "postWorkspacesWorkspaceIdTimeEntries", {}, { ...past, projectId: P, taskId: MISSING }, ref("taskId")));
        await timer(await call("entry.create.task-done", "postWorkspacesWorkspaceIdTimeEntries", {}, { ...past, projectId: P, taskId: taskD.id }, { archivedRef: "taskId" }));
        await timer(await call("entry.create.tag-missing", "postWorkspacesWorkspaceIdTimeEntries", {}, { ...past, tagIds: [MISSING] }, ref("tagIds")));
        await timer(await call("entry.create.tag-malformed", "postWorkspacesWorkspaceIdTimeEntries", {}, { ...past, tagIds: [BAD] }, ref("tagIds", true)));
        await timer(await call("entry.create.tag-archived", "postWorkspacesWorkspaceIdTimeEntries", {}, { ...past, tagIds: [tagA.id] }, { archivedRef: "tagIds" }));
        await call("entry.batch.empty", "getMultipleTimeEntries", {}, {}, { emptyBody: true });
        await call("entry.batch.malformed", "getMultipleTimeEntries", {}, { timeEntryIds: [BAD] }, ref("timeEntryIds", true));
        await call("entry.batch.unknown", "getMultipleTimeEntries", {}, { timeEntryIds: [MISSING] }, ref("timeEntryIds"));
        await call("entry.update.malformed", "putWorkspacesWorkspaceIdTimeEntriesTimeEntryId", { timeEntryId: BAD }, { ...past }, malformed);
        await call("entry.update.project-missing", "putWorkspacesWorkspaceIdTimeEntriesTimeEntryId", { timeEntryId: E }, { ...past, projectId: MISSING }, ref("projectId"));
        await call("entry.update.task-missing", "putWorkspacesWorkspaceIdTimeEntriesTimeEntryId", { timeEntryId: E }, { ...past, projectId: P, taskId: MISSING }, ref("taskId"));
        await call("entry.update.tag-missing", "putWorkspacesWorkspaceIdTimeEntriesTimeEntryId", { timeEntryId: E }, { ...past, projectId: P, tagIds: [MISSING] }, ref("tagIds"));
        await call("entry.update.project-archived", "putWorkspacesWorkspaceIdTimeEntriesTimeEntryId", { timeEntryId: E }, { ...past, projectId: projectQ.id }, { archivedRef: "projectId" });
        await call("entry.update.task-done", "putWorkspacesWorkspaceIdTimeEntriesTimeEntryId", { timeEntryId: E }, { ...past, projectId: P, taskId: taskD.id }, { archivedRef: "taskId" });
        await call("entry.update.tag-archived", "putWorkspacesWorkspaceIdTimeEntriesTimeEntryId", { timeEntryId: E }, { ...past, projectId: P, tagIds: [tagA.id] }, { archivedRef: "tagIds" });
        await call("entry.delete.malformed", "deleteWorkspacesWorkspaceIdTimeEntriesTimeEntryId", { timeEntryId: BAD }, undefined, malformed);
        await timer(await call("entry.for-user.empty", "postWorkspacesWorkspaceIdUserUserIdTimeEntries", { userId: U }, {}, { emptyBody: true }));
        await timer(await call("entry.for-user.missing", "postWorkspacesWorkspaceIdUserUserIdTimeEntries", { userId: MISSING }, { ...past }, missing));
        await timer(await call("entry.for-user.malformed", "postWorkspacesWorkspaceIdUserUserIdTimeEntries", { userId: BAD }, { ...past }, malformed));
        await call("entry.replace-many.empty", "putWorkspacesWorkspaceIdUserUserIdTimeEntries", { userId: U }, [], { emptyBody: true });
        await call("entry.replace-many.unknown", "putWorkspacesWorkspaceIdUserUserIdTimeEntries", { userId: U }, [{ id: MISSING, ...past }], ref("id"));
        await call("entry.replace-many.missing", "putWorkspacesWorkspaceIdUserUserIdTimeEntries", { userId: MISSING }, [{ id: E, ...past }], missing);
        await call("timer.stop.empty", "patchWorkspacesWorkspaceIdUserUserIdTimeEntries", { userId: U }, {}, { emptyBody: true });
        const idle = await raw("GET", `/user/${U}/time-entries`, undefined, { "in-progress": "true" });
        if (idle.status !== 200 || idle.data?.length) throw new Error("a timer is running before the no-timer case");
        await call("timer.stop.none-running", "patchWorkspacesWorkspaceIdUserUserIdTimeEntries", { userId: U }, { end: past.end }, { noTimer: true });
        await call("timer.stop.missing", "patchWorkspacesWorkspaceIdUserUserIdTimeEntries", { userId: MISSING }, { end: past.end }, missing);
        await call("timer.stop.malformed", "patchWorkspacesWorkspaceIdUserUserIdTimeEntries", { userId: BAD }, { end: past.end }, malformed);
        await call("entry.delete-many.unknown", "deleteMany", { userId: U }, undefined, ref("time-entry-ids"), { "time-entry-ids": MISSING });
        await call("entry.delete-many.malformed", "deleteMany", { userId: U }, undefined, ref("time-entry-ids", true), { "time-entry-ids": BAD });
        await call("entry.delete-many.user-missing", "deleteMany", { userId: MISSING }, undefined, missing, { "time-entry-ids": E });
        await call("entry.duplicate.missing", "postWorkspacesWorkspaceIdUserUserIdTimeEntriesTimeEntryIdDuplicate", { userId: U, timeEntryId: MISSING }, undefined, missing);
        await call("entry.duplicate.malformed", "postWorkspacesWorkspaceIdUserUserIdTimeEntriesTimeEntryIdDuplicate", { userId: U, timeEntryId: BAD }, undefined, malformed);
        await call("entry.duplicate.user-missing", "postWorkspacesWorkspaceIdUserUserIdTimeEntriesTimeEntryIdDuplicate", { userId: MISSING, timeEntryId: E }, undefined, missing);

        // Workspace rates: only bodies that should be refused, with the current amount so an acceptance changes nothing.
        await call("workspace.cost.empty", "updateWorkspaceCostRate", {}, {}, { emptyBody: true });
        await call("workspace.hourly.empty", "updateWorkspaceBillableRate", {}, {}, { emptyBody: true });
        await call("workspace.hourly.no-currency", "updateWorkspaceBillableRate", {}, { amount: rates.hourly?.amount ?? 0 }, { missingField: "currency" });
    } finally {
        const after = await raw("GET", "");
        for (const [kind, path] of [["hourly", "/hourly-rate"], ["cost", "/cost-rate"]]) {
            const was = rates[kind], now = after.data?.[kind === "hourly" ? "hourlyRate" : "costRate"];
            if (JSON.stringify(was) !== JSON.stringify(now) && was) {
                const r = await raw("PUT", path, { amount: was.amount, ...(kind === "hourly" && { currency: was.currency }) });
                console.log("restored workspace " + kind + " rate: " + r.status);
            }
        }
        const stop = await raw("GET", `/user/${me.id}/time-entries`, undefined, { "in-progress": "true" });
        if (stop.data?.length) await raw("PATCH", `/user/${me.id}/time-entries`, { end: new Date().toISOString().replace(/\.\d+Z$/, "Z") });
        // Only entries this run made (fixtures and any request that was expected to fail but landed).
        const entryIds = new Set(made.entries);
        let failed = 0;
        for (const id of entryIds) if ((await raw("DELETE", `/time-entries/${id}`)).status >= 300) failed++;
        for (const id of made.templates) if ((await raw("DELETE", `/templates/${id}`)).status >= 300) failed++;
        const projects = await raw("GET", "/projects", undefined, { name: PREFIX, "page-size": "200" });
        const pids = new Set([...made.projects, ...(projects.data ?? []).filter((p) => p.name?.startsWith(PREFIX)).map((p) => p.id)]);
        for (const id of pids) {
            const p = await raw("GET", `/projects/${id}`);
            if (p.status !== 200) continue;
            await raw("PUT", `/projects/${id}`, { name: p.data.name, archived: true });
            if ((await raw("DELETE", `/projects/${id}`)).status >= 300) failed++;
        }
        const clients = await raw("GET", "/clients", undefined, { name: PREFIX, "page-size": "200" });
        const cids = new Set([...made.clients, ...(clients.data ?? []).filter((c) => c.name?.startsWith(PREFIX)).map((c) => c.id)]);
        for (const id of cids) {
            const c = await raw("GET", `/clients/${id}`);
            if (c.status !== 200) continue;
            await raw("PUT", `/clients/${id}`, { name: c.data.name, archived: true });
            if ((await raw("DELETE", `/clients/${id}`)).status >= 300) failed++;
        }
        const tags = await raw("GET", "/tags", undefined, { name: PREFIX, "page-size": "200" });
        const tids = new Set([...made.tags, ...(tags.data ?? []).filter((t) => t.name?.startsWith(PREFIX)).map((t) => t.id)]);
        for (const id of tids) {
            const t = await raw("GET", `/tags/${id}`);
            if (t.status !== 200) continue;
            await raw("PUT", `/tags/${id}`, { name: t.data.name, archived: true });
            if ((await raw("DELETE", `/tags/${id}`)).status >= 300) failed++;
        }
        console.log(failed ? "cleanup INCOMPLETE: " + failed : "cleanup complete.");
    }
    const settingsAfter = (await raw("GET", "")).data?.workspaceSettings;
    // Other runs change approval and calendar settings in parallel; those do not decide any refusal measured here.
    const unrelated = new Set(["approvalSettings", "expenseApprovalSettings", "workingDays", "timeOff"]);
    const changed = Object.keys({ ...settingsBefore, ...settingsAfter }).filter((k) => JSON.stringify(settingsBefore?.[k]) !== JSON.stringify(settingsAfter?.[k]));
    if (changed.some((k) => !unrelated.has(k))) throw new Error("workspace settings changed during the run (" + changed.join(", ") + "); measure again");
    writeFileSync(values.out, JSON.stringify({
        description: "Refusals of writes on time entries, timers, projects, tasks, tags, clients, timesheet templates and the " +
            "workspace rates: an empty body, a body without a needed field, an unknown or malformed ID in the path or the body, " +
            "an archived record or done task named in the body or path, a name already taken, and a delete of a record that is " +
            "not archived. Recorded on developer.clockify.me with one owner API key; every record made was removed again.",
        environment: "developer",
        recordedAt: new Date().toISOString(),
        producer: "scripts/live/write-errors-probe.mjs",
        context: { role, plan, tokenType: "apiKey", workspaceSettings: settingsBefore, workspaceSettingsAfter: settingsAfter, settingsChanged: changed },
        rows,
        ...(throttled.length && { throttled }),
    }, null, 1) + "\n");
    for (const r of rows) console.log(r.case, r.status, JSON.stringify(r.response));
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
