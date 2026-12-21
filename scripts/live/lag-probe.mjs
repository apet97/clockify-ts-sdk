#!/usr/bin/env node
// Measures read-after-write visibility in the developer workspace.
//
// One owner API key, synthetic records named zz-measure-lag-…, every record
// removed again. Each scenario repeats one write (create, update or delete)
// several times in parallel. After each write answers, every read path of the
// scenario (single GET, the list, a search or filter) is probed at 0, 50, 100,
// 250, 500, 1000, 2000 and 5000 ms until it shows the change. A read row keeps
// only the record the probe looks for, so the recording holds no other data.
//
// Usage: CLOCKIFY_DEV_API_KEY=… node scripts/live/lag-probe.mjs --workspace <id> --group <name> --out <file> [--reps 10]
// The key is read from the environment only and never written.
import { createHash } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { parseArgs } from "node:util";

const BASE = "https://developer.clockify.me/api/v1";
const DEV_WORKSPACE = "69bda6b317a0c5babe34b4ff";
export const PROBES_MS = [0, 50, 100, 250, 500, 1000, 2000, 5000];
const LOCK = homedir() + "/clockify-platform/mission/runs/R12/settings.lock";
const ID = /(?<![a-f0-9])[a-f0-9]{24}(?![a-f0-9])/g;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function redactor() {
    const seen = new Map();
    const swap = (text) => text.replace(ID, (id) => {
        if (!seen.has(id)) seen.set(id, String(seen.size + 1).padStart(24, "0"));
        return seen.get(id);
    });
    return (value) => JSON.parse(swap(JSON.stringify(value)));
}

const get = (value, field) => field.split(".").reduce((x, k) => (x && typeof x === "object" ? x[k] : undefined), value);

// Keep the probed record only: its id and the field a change is judged by.
export function projectItem(item, field, read = {}) {
    if (!item || typeof item !== "object") return null;
    const out = { id: item[read.idKey ?? "id"] };
    if (field) out[field] = (read.extract ? read.extract(item) : get(item, field)) ?? null;
    return out;
}

function listOf(data, key) {
    if (Array.isArray(data)) return data;
    if (data && typeof data === "object") {
        if (key && Array.isArray(data[key])) return data[key];
        for (const value of Object.values(data)) if (Array.isArray(value)) return value;
    }
    return [];
}

function createClient(key, ws, redact, rows) {
    let backoff = 1000;
    async function send(method, path, { query, body } = {}) {
        if (ws !== DEV_WORKSPACE) throw new Error("Refusing to call outside the developer workspace");
        const qs = query ? "?" + new URLSearchParams(query).toString() : "";
        for (;;) {
            if (method !== "GET") while (existsSync(LOCK)) await sleep(5000);
            const response = await fetch(`${BASE}/workspaces/${ws}${path}${qs}`, {
                method, headers: { "X-Api-Key": key, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
                body: body === undefined ? undefined : JSON.stringify(body),
            });
            const text = await response.text();
            let data = null;
            try { data = text ? JSON.parse(text) : null; } catch { data = null; }
            if (response.status === 429) {
                rows.push(redact({ case: "rate-limited", method, path: null, status: 429, request: { path: `/workspaces/${ws}${path}` },
                    response: { body: text.slice(0, 500), headers: Object.fromEntries(response.headers) } }));
                const hint = Number(response.headers.get("retry-after"));
                await sleep(Number.isFinite(hint) && hint > 0 ? hint * 1000 : backoff);
                backoff = Math.min(backoff * 2, 10_000);
                continue;
            }
            backoff = 1000;
            return { status: response.status, data, query };
        }
    }
    return send;
}

// A scenario names its write and read paths. `prepare` makes what the write
// needs; `write` returns the id of the probed record and the change to see;
// `cleanup` removes everything. Read paths return a template and a request.
function scenarios(ctx) {
    const { tag, me } = ctx;
    const name = (s) => `${tag}-${s}-${Math.random().toString(36).slice(2, 8)}`;
    const byId = (template, path, field, idKey) => ({ read: "by-id", operationId: null, template, path, field, single: true, idKey });
    const entryWindow = { start: "2021-03-03T00:00:00Z", end: "2021-03-04T00:00:00Z" };
    const entryBody = (d) => ({ start: "2021-03-03T10:00:00Z", end: "2021-03-03T11:00:00Z", description: d, projectId: ctx.project });

    const simple = (res, base, extra = {}) => {
        const T = `/workspaces/{workspaceId}/${res}`;
        const Tid = `${T}/{${extra.param}}`;
        const reads = (id, value, field) => [
            { read: "by-id", template: Tid, path: `/${res}/${id}`, field, single: true },
            { read: "list", template: T, path: `/${res}`, query: { "page-size": "5000" }, field },
            { read: "search", template: T, path: `/${res}`, query: { name: value, "page-size": "200" }, field },
        ];
        return {
            [`${base}.create`]: {
                operationId: extra.create, change: "created", method: "POST", template: T,
                async run(send) {
                    const value = name(res);
                    const r = await send("POST", `/${res}`, { body: { name: value, ...(extra.body ?? {}) } });
                    return { status: r.status, body: { name: value, ...(extra.body ?? {}) }, path: `/${res}`, id: r.data?.id, field: "name", value,
                        reads: reads(r.data?.id, value, "name"), cleanup: [r.data?.id] };
                },
            },
            [`${base}.update`]: {
                operationId: extra.update, change: "updated", method: "PUT", template: Tid,
                async run(send) {
                    const first = name(res), value = name(res);
                    const made = await send("POST", `/${res}`, { body: { name: first, ...(extra.body ?? {}) } });
                    const id = made.data?.id;
                    const body = { name: value, ...(extra.updateBody ?? {}) };
                    const r = await send("PUT", `/${res}/${id}`, { body });
                    return { status: r.status, body, path: `/${res}/${id}`, id, field: "name", value, reads: reads(id, value, "name"), cleanup: [id] };
                },
            },
            [`${base}.delete`]: {
                operationId: extra.delete, change: "deleted", method: "DELETE", template: Tid,
                async run(send) {
                    const value = name(res);
                    const made = await send("POST", `/${res}`, { body: { name: value, ...(extra.body ?? {}) } });
                    const id = made.data?.id;
                    if (extra.archive) await send("PUT", `/${res}/${id}`, { body: { name: value, archived: true, ...(extra.archiveBody ?? {}) } });
                    const r = await send("DELETE", `/${res}/${id}`);
                    return { status: r.status, path: `/${res}/${id}`, id, field: null, value: null, reads: reads(id, value, null), cleanup: [] };
                },
            },
        };
    };

    const removeSimple = (res, archive) => async (send, id) => {
        if (archive) await send("PUT", `/${res}/${id}`, archive(id));
        await send("DELETE", `/${res}/${id}`);
    };

    const TT = "/workspaces/{workspaceId}/projects/{projectId}/tasks";
    const taskReads = (id, value, field) => [
        { read: "by-id", template: TT + "/{taskId}", path: `/projects/${ctx.project}/tasks/${id}`, field, single: true },
        { read: "list", template: TT, path: `/projects/${ctx.project}/tasks`, query: { "page-size": "5000" }, field },
        { read: "search", template: TT, path: `/projects/${ctx.project}/tasks`, query: { name: value, "page-size": "200" }, field },
    ];
    const ET = "/workspaces/{workspaceId}/user/{userId}/time-entries";
    const entryReads = (id, value, field) => [
        { read: "by-id", template: "/workspaces/{workspaceId}/time-entries/{timeEntryId}", path: `/time-entries/${id}`, field, single: true },
        { read: "list", template: ET, path: `/user/${me}/time-entries`, query: { ...entryWindow, "page-size": "1000" }, field },
        { read: "search", template: ET, path: `/user/${me}/time-entries`, query: { ...entryWindow, description: value, "page-size": "200" }, field },
    ];
    const newEntry = async (send, d) => (await send("POST", "/time-entries", { body: entryBody(d) })).data?.id;
    const GT = "/workspaces/{workspaceId}/user-groups";
    const groupReads = (value, field, list) => [
        { read: "list", template: GT, path: "/user-groups", query: { "page-size": "5000" }, field, list },
        { read: "search", template: GT, path: "/user-groups", query: { name: value, "page-size": "200" }, field, list },
    ];

    return {
        core: {
            ...simple("clients", "clients", { param: "clientId", create: "postWorkspacesWorkspaceIdClients",
                update: "putWorkspacesWorkspaceIdClientsClientId", delete: "deleteWorkspacesWorkspaceIdClientsClientId", archive: true }),
            ...simple("tags", "tags", { param: "tagId", create: "postWorkspacesWorkspaceIdTags",
                update: "putWorkspacesWorkspaceIdTagsTagId", delete: "deleteWorkspacesWorkspaceIdTagsTagId", archive: true }),
            ...simple("projects", "projects", { param: "projectId", create: "createProject", update: "updateProject",
                delete: "deleteProject", archive: true, body: { isPublic: false } }),
            "tasks.create": {
                operationId: "addTaskOnProject", change: "created", method: "POST", template: TT,
                async run(send) {
                    const value = name("task");
                    const r = await send("POST", `/projects/${ctx.project}/tasks`, { body: { name: value } });
                    return { status: r.status, body: { name: value }, path: `/projects/${ctx.project}/tasks`, id: r.data?.id, field: "name", value,
                        reads: taskReads(r.data?.id, value, "name"), cleanup: [r.data?.id] };
                },
            },
            "tasks.update": {
                operationId: "updateTaskOnProject", change: "updated", method: "PUT", template: TT + "/{taskId}",
                async run(send) {
                    const id = (await send("POST", `/projects/${ctx.project}/tasks`, { body: { name: name("task") } })).data?.id;
                    const value = name("task");
                    const r = await send("PUT", `/projects/${ctx.project}/tasks/${id}`, { body: { name: value } });
                    return { status: r.status, body: { name: value }, path: `/projects/${ctx.project}/tasks/${id}`, id, field: "name", value,
                        reads: taskReads(id, value, "name"), cleanup: [id] };
                },
            },
            "tasks.delete": {
                operationId: "deleteTaskFromProject", change: "deleted", method: "DELETE", template: TT + "/{taskId}",
                async run(send) {
                    const value = name("task");
                    const id = (await send("POST", `/projects/${ctx.project}/tasks`, { body: { name: value } })).data?.id;
                    await send("PUT", `/projects/${ctx.project}/tasks/${id}`, { body: { name: value, status: "DONE" } });
                    const r = await send("DELETE", `/projects/${ctx.project}/tasks/${id}`);
                    return { status: r.status, path: `/projects/${ctx.project}/tasks/${id}`, id, field: null, value: null,
                        reads: taskReads(id, value, null), cleanup: [] };
                },
            },
        },
        entries: {
            "entries.create": {
                operationId: "postWorkspacesWorkspaceIdTimeEntries", change: "created", method: "POST", template: "/workspaces/{workspaceId}/time-entries",
                async run(send) {
                    const value = name("entry"), body = entryBody(value);
                    const r = await send("POST", "/time-entries", { body });
                    return { status: r.status, body, path: "/time-entries", id: r.data?.id, field: "description", value,
                        reads: entryReads(r.data?.id, value, "description"), cleanup: [r.data?.id] };
                },
            },
            "entries.createForUser": {
                operationId: "postWorkspacesWorkspaceIdUserUserIdTimeEntries", change: "created", method: "POST", template: ET,
                async run(send) {
                    const value = name("entry"), body = entryBody(value);
                    const r = await send("POST", `/user/${me}/time-entries`, { body });
                    return { status: r.status, body, path: `/user/${me}/time-entries`, id: r.data?.id, field: "description", value,
                        reads: entryReads(r.data?.id, value, "description"), cleanup: [r.data?.id] };
                },
            },
            "entries.duplicate": {
                operationId: "postWorkspacesWorkspaceIdUserUserIdTimeEntriesTimeEntryIdDuplicate", change: "created", method: "POST",
                template: ET + "/{timeEntryId}/duplicate",
                async run(send) {
                    const value = name("entry");
                    const source = await newEntry(send, value);
                    const r = await send("POST", `/user/${me}/time-entries/${source}/duplicate`);
                    // The search matches the source too; a probe looks for the duplicate's id only.
                    return { status: r.status, path: `/user/${me}/time-entries/${source}/duplicate`, id: r.data?.id, field: "description", value,
                        reads: entryReads(r.data?.id, value, "description"), cleanup: [r.data?.id, source] };
                },
            },
            "entries.update": {
                operationId: "putWorkspacesWorkspaceIdTimeEntriesTimeEntryId", change: "updated", method: "PUT",
                template: "/workspaces/{workspaceId}/time-entries/{timeEntryId}",
                async run(send) {
                    const id = await newEntry(send, name("entry"));
                    const value = name("entry"), body = entryBody(value);
                    const r = await send("PUT", `/time-entries/${id}`, { body });
                    return { status: r.status, body, path: `/time-entries/${id}`, id, field: "description", value,
                        reads: entryReads(id, value, "description"), cleanup: [id] };
                },
            },
            "entries.bulkUpdate": {
                operationId: "putWorkspacesWorkspaceIdUserUserIdTimeEntries", change: "updated", method: "PUT", template: ET,
                async run(send) {
                    const id = await newEntry(send, name("entry"));
                    const value = name("entry");
                    const body = [{ id, ...entryBody(value), billable: false, tagIds: [] }];
                    const r = await send("PUT", `/user/${me}/time-entries`, { body });
                    return { status: r.status, body, path: `/user/${me}/time-entries`, id, field: "description", value,
                        reads: entryReads(id, value, "description"), cleanup: [id] };
                },
            },
            "entries.delete": {
                operationId: "deleteWorkspacesWorkspaceIdTimeEntriesTimeEntryId", change: "deleted", method: "DELETE",
                template: "/workspaces/{workspaceId}/time-entries/{timeEntryId}",
                async run(send) {
                    const value = name("entry");
                    const id = await newEntry(send, value);
                    const r = await send("DELETE", `/time-entries/${id}`);
                    return { status: r.status, path: `/time-entries/${id}`, id, field: null, value: null, reads: entryReads(id, value, null), cleanup: [] };
                },
            },
            "entries.deleteMany": {
                operationId: "deleteMany", change: "deleted", method: "DELETE", template: ET,
                async run(send) {
                    const value = name("entry");
                    const id = await newEntry(send, value);
                    const r = await send("DELETE", `/user/${me}/time-entries`, { query: { "time-entry-ids": id } });
                    return { status: r.status, path: `/user/${me}/time-entries`, query: { "time-entry-ids": id }, id, field: null, value: null,
                        reads: entryReads(id, value, null), cleanup: [] };
                },
            },
        },
        people: {
            "groups.create": {
                operationId: "addNewGroup", change: "created", method: "POST", template: GT,
                async run(send) {
                    const value = name("group");
                    const r = await send("POST", "/user-groups", { body: { name: value } });
                    return { status: r.status, body: { name: value }, path: "/user-groups", id: r.data?.id, field: "name", value,
                        reads: groupReads(value, "name"), cleanup: [r.data?.id] };
                },
            },
            "groups.update": {
                operationId: "updateGroup", change: "updated", method: "PUT", template: GT + "/{groupId}",
                async run(send) {
                    const id = (await send("POST", "/user-groups", { body: { name: name("group") } })).data?.id;
                    const value = name("group");
                    const r = await send("PUT", `/user-groups/${id}`, { body: { name: value } });
                    return { status: r.status, body: { name: value }, path: `/user-groups/${id}`, id, field: "name", value,
                        reads: groupReads(value, "name"), cleanup: [id] };
                },
            },
            "groups.delete": {
                operationId: "deleteGroup", change: "deleted", method: "DELETE", template: GT + "/{groupId}",
                async run(send) {
                    const value = name("group");
                    const id = (await send("POST", "/user-groups", { body: { name: value } })).data?.id;
                    const r = await send("DELETE", `/user-groups/${id}`);
                    return { status: r.status, path: `/user-groups/${id}`, id, field: null, value: null, reads: groupReads(value, null), cleanup: [] };
                },
            },
            "groups.addUser": {
                operationId: "addUsersToGroup", change: "updated", method: "POST", template: GT + "/{groupId}/users",
                async run(send) {
                    const value = name("group");
                    const id = (await send("POST", "/user-groups", { body: { name: value } })).data?.id;
                    const r = await send("POST", `/user-groups/${id}/users`, { body: { userId: me } });
                    return { status: r.status, body: { userId: me }, path: `/user-groups/${id}/users`, id, field: "userIds", value: [me],
                        reads: groupReads(value, "userIds"), cleanup: [id] };
                },
            },
            "groups.removeUser": {
                operationId: "removeUserFromGroup", change: "updated", method: "DELETE", template: GT + "/{groupId}/users/{userId}",
                async run(send) {
                    const value = name("group");
                    const id = (await send("POST", "/user-groups", { body: { name: value } })).data?.id;
                    await send("POST", `/user-groups/${id}/users`, { body: { userId: me } });
                    const r = await send("DELETE", `/user-groups/${id}/users/${me}`);
                    return { status: r.status, path: `/user-groups/${id}/users/${me}`, id, field: "userIds", value: [],
                        reads: groupReads(value, "userIds"), cleanup: [id] };
                },
            },
            ...holidays(ctx, name),
            ...webhooks(ctx, name),
        },
        more: more(ctx, name),
    };
}

function more(ctx, name) {
    const { me } = ctx;
    const P = "/workspaces/{workspaceId}/projects";
    const project = async (send) => (await send("POST", "/projects", { body: { name: name("project"), isPublic: false, clientId: ctx.client } })).data?.id;
    const projectReads = (id, field, extract) => [
        { read: "by-id", template: P + "/{projectId}", path: `/projects/${id}`, field, single: true, extract },
    ];
    const member = (uid, k) => (p) => p.memberships?.find((m) => m.userId === uid)?.[k]?.amount ?? null;
    const projectWrite = (key, operationId, method, tpl, path, body, field, value, extract) => ({
        [key]: { operationId, change: "updated", method, template: P + "/{projectId}" + tpl, kind: "projects",
            async run(send) {
                const id = await project(send);
                const r = await send(method, `/projects/${id}${path(id)}`, { body });
                return { status: r.status, body, path: `/projects/${id}${path(id)}`, id, field, value, reads: projectReads(id, field, extract), cleanup: [id] };
            } },
    });
    const TK = P + "/{projectId}/tasks/{taskId}";
    const taskRate = (key, operationId, leaf, amount) => ({
        [key]: { operationId, change: "updated", method: "PUT", template: TK + "/" + leaf, kind: "projects",
            async run(send) {
                const pid = await project(send);
                const tid = (await send("POST", `/projects/${pid}/tasks`, { body: { name: name("task") } })).data?.id;
                const r = await send("PUT", `/projects/${pid}/tasks/${tid}/${leaf}`, { body: { amount } });
                const field = leaf === "hourly-rate" ? "hourlyRate.amount" : "costRate.amount";
                return { status: r.status, body: { amount }, path: `/projects/${pid}/tasks/${tid}/${leaf}`, id: tid, field, value: amount,
                    reads: [{ read: "by-id", template: TK, path: `/projects/${pid}/tasks/${tid}`, field, single: true },
                        { read: "list", template: P + "/{projectId}/tasks", path: `/projects/${pid}/tasks`, field }], cleanup: [pid] };
            } },
    });
    const CF = "/workspaces/{workspaceId}/custom-fields";
    const cfReads = (value, field) => [
        { read: "list", template: CF, path: "/custom-fields", field },
        { read: "search", template: CF, path: "/custom-fields", query: { name: value }, field },
    ];
    const EC = "/workspaces/{workspaceId}/expenses/categories";
    const ecReads = (value, field) => [
        { read: "list", template: EC, path: "/expenses/categories", query: { "page-size": "5000" }, field },
        { read: "search", template: EC, path: "/expenses/categories", query: { name: value, "page-size": "200" }, field },
    ];
    const IV = "/workspaces/{workspaceId}/invoices";
    const invoiceBody = (number) => ({ clientId: ctx.client, currency: "USD", number, issuedDate: "2023-10-12T00:00:00Z", dueDate: "2023-10-26T00:00:00Z" });
    const newInvoice = async (send) => (await send("POST", "/invoices", { body: invoiceBody(name("inv").slice(-20)) })).data?.id;
    const ivReads = (id, field, extract) => [
        { read: "by-id", template: IV + "/{invoiceId}", path: `/invoices/${id}`, field, single: true, extract },
        { read: "list", template: IV, path: "/invoices", query: { "page-size": "1000" }, field, extract, list: "invoices" },
        { read: "search", template: IV + "/info", method: "POST", path: "/invoices/info", body: { page: 1, pageSize: 100 }, field, extract, list: "invoices" },
    ];
    const TP = "/workspaces/{workspaceId}/time-off/policies";
    const policyBody = (n) => ({ name: n, timeUnit: "DAYS", allowNegativeBalance: true, everyoneIncludingNew: false, color: "#8BC34A",
        approve: { requiresApproval: true, teamManagers: true, specificMembers: false, userIds: [] },
        users: { contains: "CONTAINS", ids: [me], status: "ALL" }, userGroups: { contains: "CONTAINS", ids: [], status: "ALL" } });
    const newPolicy = async (send, n) => (await send("POST", "/time-off/policies", { body: policyBody(n) })).data?.id;
    const tpReads = (id, value, field) => [
        { read: "by-id", template: TP + "/{policyId}", path: `/time-off/policies/${id}`, field, single: true },
        { read: "list", template: TP, path: "/time-off/policies", query: { "page-size": "200" }, field },
        { read: "search", template: TP, path: "/time-off/policies", query: { name: value, "page-size": "200" }, field },
    ];
    const RQ = "/workspaces/{workspaceId}/time-off/requests";
    const rqRead = (field) => [{ read: "list", template: RQ, method: "POST", path: "/time-off/requests",
        body: { page: 1, pageSize: 200, statuses: ["ALL"], start: "2099-07-01T00:00:00Z", end: "2099-07-31T00:00:00Z" }, field, list: "requests" }];
    const rqBody = { timeOffPeriod: { period: { start: "2099-07-01T00:00:00Z", end: "2099-07-01T23:59:59Z" } }, note: "zz-measure-lag" };
    const SA = "/workspaces/{workspaceId}/scheduling/assignments";
    const saRead = (field) => [{ read: "list", template: SA + "/all", path: "/scheduling/assignments/all",
        query: { start: "2099-06-01T00:00:00Z", end: "2099-06-04T00:00:00Z", "page-size": "200" }, field }];
    const newAssignment = async (send, pid) => {
        const r = await send("POST", "/scheduling/assignments/recurring", { body: { userId: me, projectId: pid, start: "2099-06-01T00:00:00Z", end: "2099-06-03T00:00:00Z", hoursPerDay: 1 } });
        return Array.isArray(r.data) ? r.data[0]?.id : r.data?.id;
    };
    return {
        ...projectWrite("projects.estimate", "updateProjectEstimate", "PATCH", "/estimate", () => "/estimate",
            { timeEstimate: { active: true, estimate: "PT10H", type: "MANUAL", includeNonBillable: true }, budgetEstimate: { active: false } }, "timeEstimate.estimate", "PT10H"),
        ...projectWrite("projects.template", "updateProjectTemplate", "PATCH", "/template", () => "/template", { isTemplate: true }, "template", true),
        ...projectWrite("projects.memberships", "updateProjectMemberships", "PATCH", "/memberships", () => "/memberships",
            { memberships: [{ userId: me, hourlyRate: { amount: 1234 } }] }, "memberships.hourlyRate", 1234, member(me, "hourlyRate")),
        ...projectWrite("projects.assignUsers", "assignOrRemoveProjectUsers", "POST", "/memberships", () => "/memberships",
            { userIds: [ctx.other], remove: false }, "memberships.other", true, (p) => p.memberships?.some((m) => m.userId === ctx.other) ?? null),
        ...projectWrite("projects.userHourlyRate", "updateProjectUserHourlyRate", "PUT", "/users/{userId}/hourly-rate", () => `/users/${me}/hourly-rate`,
            { amount: 1500 }, "memberships.hourlyRate", 1500, member(me, "hourlyRate")),
        ...projectWrite("projects.userCostRate", "updateProjectUserCostRate", "PUT", "/users/{userId}/cost-rate", () => `/users/${me}/cost-rate`,
            { amount: 700 }, "memberships.costRate", 700, member(me, "costRate")),
        // Task rates answered 403 "Access Denied" to the owner in this workspace; not probed.
        "customFields.create": { operationId: "createWorkspaceCustomField", change: "created", method: "POST", template: CF, kind: "customFields",
            async run(send) {
                const value = name("cf").slice(-30), body = { name: value, type: "TXT" };
                const r = await send("POST", "/custom-fields", { body });
                return { status: r.status, body, path: "/custom-fields", id: r.data?.id, field: "name", value, reads: cfReads(value, "name"), cleanup: [r.data?.id] };
            } },
        "customFields.update": { operationId: "updateWorkspaceCustomField", change: "updated", method: "PUT", template: CF + "/{customFieldId}", kind: "customFields",
            async run(send) {
                const id = (await send("POST", "/custom-fields", { body: { name: name("cf").slice(-30), type: "TXT" } })).data?.id;
                const value = name("cf").slice(-30), body = { name: value, type: "TXT" };
                const r = await send("PUT", `/custom-fields/${id}`, { body });
                return { status: r.status, body, path: `/custom-fields/${id}`, id, field: "name", value, reads: cfReads(value, "name"), cleanup: [id] };
            } },
        "customFields.delete": { operationId: "deleteWorkspaceCustomField", change: "deleted", method: "DELETE", template: CF + "/{customFieldId}", kind: "customFields",
            async run(send) {
                const value = name("cf").slice(-30);
                const id = (await send("POST", "/custom-fields", { body: { name: value, type: "TXT" } })).data?.id;
                const r = await send("DELETE", `/custom-fields/${id}`);
                return { status: r.status, path: `/custom-fields/${id}`, id, field: null, value: null, reads: cfReads(value, null), cleanup: [] };
            } },
        "projectCustomFields.update": { operationId: "updateProjectCustomField", change: "updated", method: "PATCH", template: P + "/{projectId}/custom-fields/{customFieldId}", kind: "projects",
            async run(send) {
                const pid = await project(send);
                const cf = (await send("POST", "/custom-fields", { body: { name: name("cf").slice(-30), type: "TXT" } })).data?.id;
                const body = { defaultValue: "zz-measure-lag-default", status: "VISIBLE" };
                const r = await send("PATCH", `/projects/${pid}/custom-fields/${cf}`, { body });
                return { status: r.status, body, path: `/projects/${pid}/custom-fields/${cf}`, id: cf, field: "defaultValue", value: "zz-measure-lag-default",
                    reads: [{ read: "list", template: P + "/{projectId}/custom-fields", path: `/projects/${pid}/custom-fields`, field: "defaultValue", wrap: true,
                        extract: (v) => listOf(v.data).find((x) => x?.id === cf)?.projectDefaultValues?.find((d) => d?.projectId === pid)?.value ?? null }],
                    cleanup: [pid], extra: [["customFields", cf]] };
            } },
        "projectCustomFields.remove": { operationId: "removeProjectCustomField", change: "updated", method: "DELETE", template: P + "/{projectId}/custom-fields/{customFieldId}", kind: "projects",
            async run(send) {
                const pid = await project(send);
                const cf = (await send("POST", "/custom-fields", { body: { name: name("cf").slice(-30), type: "TXT" } })).data?.id;
                await send("PATCH", `/projects/${pid}/custom-fields/${cf}`, { body: { defaultValue: "zz-measure-lag-default", status: "VISIBLE" } });
                const r = await send("DELETE", `/projects/${pid}/custom-fields/${cf}`);
                return { status: r.status, path: `/projects/${pid}/custom-fields/${cf}`, id: cf, field: "defaultValue", value: null,
                    reads: [{ read: "list", template: P + "/{projectId}/custom-fields", path: `/projects/${pid}/custom-fields`, field: "defaultValue", wrap: true,
                        extract: (v) => listOf(v.data).find((x) => x?.id === cf)?.projectDefaultValues?.find((d) => d?.projectId === pid)?.value ?? null }],
                    cleanup: [pid], extra: [["customFields", cf]] };
            } },
        "expenseCategories.create": { operationId: "addExpenseCategory", change: "created", method: "POST", template: EC, kind: "expenseCategories",
            async run(send) {
                const value = name("cat"), r = await send("POST", "/expenses/categories", { body: { name: value } });
                return { status: r.status, body: { name: value }, path: "/expenses/categories", id: r.data?.id, field: "name", value, reads: ecReads(value, "name"), cleanup: [r.data?.id] };
            } },
        "expenseCategories.update": { operationId: "updateExpenseCategory", change: "updated", method: "PUT", template: EC + "/{categoryId}", kind: "expenseCategories",
            async run(send) {
                const id = (await send("POST", "/expenses/categories", { body: { name: name("cat") } })).data?.id;
                const value = name("cat"), r = await send("PUT", `/expenses/categories/${id}`, { body: { name: value } });
                return { status: r.status, body: { name: value }, path: `/expenses/categories/${id}`, id, field: "name", value, reads: ecReads(value, "name"), cleanup: [id] };
            } },
        "expenseCategories.archive": { operationId: "archiveExpenseCategory", change: "updated", method: "PATCH", template: EC + "/{categoryId}/status", kind: "expenseCategories",
            async run(send) {
                const value = name("cat"), id = (await send("POST", "/expenses/categories", { body: { name: value } })).data?.id;
                const r = await send("PATCH", `/expenses/categories/${id}/status`, { body: { archived: true } });
                return { status: r.status, body: { archived: true }, path: `/expenses/categories/${id}/status`, id, field: "archived", value: true,
                    reads: [{ ...ecReads(value, "archived")[1], query: { name: value, archived: "true", "page-size": "200" } }], cleanup: [id] };
            } },
        "expenseCategories.delete": { operationId: "deleteExpenseCategory", change: "deleted", method: "DELETE", template: EC + "/{categoryId}", kind: "expenseCategories",
            async run(send) {
                const value = name("cat"), id = (await send("POST", "/expenses/categories", { body: { name: value } })).data?.id;
                await send("PATCH", `/expenses/categories/${id}/status`, { body: { archived: true } });
                const r = await send("DELETE", `/expenses/categories/${id}`);
                return { status: r.status, path: `/expenses/categories/${id}`, id, field: null, value: null,
                    reads: [{ ...ecReads(value, null)[1], query: { name: value, archived: "true", "page-size": "200" } }, ecReads(value, null)[0]], cleanup: [] };
            } },
        "invoices.create": { operationId: "addInvoice", change: "created", method: "POST", template: IV, kind: "invoices",
            async run(send) {
                const value = name("inv").slice(-20), body = invoiceBody(value), r = await send("POST", "/invoices", { body });
                return { status: r.status, body, path: "/invoices", id: r.data?.id, field: null, value: null, reads: ivReads(r.data?.id, null), cleanup: [r.data?.id] };
            } },
        "invoices.update": { operationId: "updateInvoice", change: "updated", method: "PUT", template: IV + "/{invoiceId}", kind: "invoices",
            async run(send) {
                const id = await newInvoice(send);
                const number = name("inv").slice(-20);
                const body = { ...invoiceBody(number), taxPercent: 0, tax2Percent: 0, discountPercent: 0, note: "zz-measure-lag-note" };
                const r = await send("PUT", `/invoices/${id}`, { body });
                return { status: r.status, body, path: `/invoices/${id}`, id, field: "number", value: number, reads: ivReads(id, "number"), cleanup: [id] };
            } },
        "invoices.status": { operationId: "changeInvoiceStatus", change: "updated", method: "PATCH", template: IV + "/{invoiceId}/status", kind: "invoices",
            async run(send) {
                const id = (await send("POST", "/invoices", { body: { ...invoiceBody(name("inv").slice(-20)), dueDate: "2099-10-26T00:00:00Z" } })).data?.id;
                const body = { invoiceStatus: "SENT" };
                const r = await send("PATCH", `/invoices/${id}/status`, { body });
                return { status: r.status, body, path: `/invoices/${id}/status`, id, field: "status", value: "SENT", reads: ivReads(id, "status"), cleanup: [id] };
            } },
        "invoices.duplicate": { operationId: "duplicateInvoice", change: "created", method: "POST", template: IV + "/{invoiceId}/duplicate", kind: "invoices",
            async run(send) {
                const source = await newInvoice(send), r = await send("POST", `/invoices/${source}/duplicate`);
                return { status: r.status, path: `/invoices/${source}/duplicate`, id: r.data?.id, field: null, value: null, reads: ivReads(r.data?.id, null), cleanup: [r.data?.id, source] };
            } },
        "invoices.delete": { operationId: "deleteInvoice", change: "deleted", method: "DELETE", template: IV + "/{invoiceId}", kind: "invoices",
            async run(send) {
                const id = await newInvoice(send), r = await send("DELETE", `/invoices/${id}`);
                return { status: r.status, path: `/invoices/${id}`, id, field: null, value: null, reads: ivReads(id, null), cleanup: [] };
            } },
        "invoices.addItem": { operationId: "addInvoiceItem", change: "updated", method: "POST", template: IV + "/{invoiceId}/items", kind: "invoices",
            async run(send) {
                const id = await newInvoice(send), body = { description: "zz-measure-lag-item", quantity: 100, unitPrice: 1000, itemType: "Service", applyTaxes: "TAX1TAX2" };
                const r = await send("POST", `/invoices/${id}/items`, { body });
                return { status: r.status, body, path: `/invoices/${id}/items`, id, field: "items.count", value: 1,
                    reads: ivReads(id, "items.count", (v) => v.items?.length ?? 0).slice(0, 1), cleanup: [id] };
            } },
        "invoices.deleteItem": { operationId: "deleteInvoiceItem", change: "updated", method: "DELETE", template: IV + "/{invoiceId}/items/{order}", kind: "invoices",
            async run(send) {
                const id = await newInvoice(send);
                const added = await send("POST", `/invoices/${id}/items`, { body: { description: "zz-measure-lag-item", quantity: 100, unitPrice: 1000, itemType: "Service", applyTaxes: "TAX1TAX2" } });
                const order = added.data?.items?.[0]?.order ?? 1;
                const r = await send("DELETE", `/invoices/${id}/items/${order}`);
                return { status: r.status, path: `/invoices/${id}/items/${order}`, id, field: "items.count", value: 0,
                    reads: ivReads(id, "items.count", (v) => v.items?.length ?? 0).slice(0, 1), cleanup: [id] };
            } },
        "invoices.addPayment": { operationId: "addInvoicePayment", change: "updated", method: "POST", template: IV + "/{invoiceId}/payments", kind: "invoices",
            async run(send) {
                const id = await newInvoice(send);
                await send("POST", `/invoices/${id}/items`, { body: { description: "zz-measure-lag-item", quantity: 100, unitPrice: 1000, itemType: "Service", applyTaxes: "TAX1TAX2" } });
                const body = { amount: 100, paymentDate: "2023-10-13T00:00:00Z", note: "zz-measure-lag" };
                const r = await send("POST", `/invoices/${id}/payments`, { body });
                return { status: r.status, body, path: `/invoices/${id}/payments`, id, field: "payments.count", value: 1,
                    reads: [{ read: "list", single: true, template: IV + "/{invoiceId}/payments", path: `/invoices/${id}/payments`, field: "payments.count",
                        extract: (v) => listOf(v.data).length, wrap: true }], cleanup: [id] };
            } },
        "invoices.deletePayment": { operationId: "deleteInvoicePayment", change: "updated", method: "DELETE", template: IV + "/{invoiceId}/payments/{paymentId}", kind: "invoices",
            async run(send) {
                const id = await newInvoice(send);
                await send("POST", `/invoices/${id}/items`, { body: { description: "zz-measure-lag-item", quantity: 100, unitPrice: 1000, itemType: "Service", applyTaxes: "TAX1TAX2" } });
                await send("POST", `/invoices/${id}/payments`, { body: { amount: 100, paymentDate: "2023-10-13T00:00:00Z", note: "zz-measure-lag" } });
                const list = await send("GET", `/invoices/${id}/payments`);
                const pay = listOf(list.data)[0]?.id;
                const r = await send("DELETE", `/invoices/${id}/payments/${pay}`);
                return { status: r.status, path: `/invoices/${id}/payments/${pay}`, id, field: "payments.count", value: 0,
                    reads: [{ read: "list", single: true, template: IV + "/{invoiceId}/payments", path: `/invoices/${id}/payments`, field: "payments.count",
                        extract: (v) => listOf(v.data).length, wrap: true }], cleanup: [id] };
            } },
        "policies.create": { operationId: "createTimeOffPolicy", change: "created", method: "POST", template: TP, kind: "policies",
            async run(send) {
                const value = name("policy"), body = policyBody(value), r = await send("POST", "/time-off/policies", { body });
                return { status: r.status, body, path: "/time-off/policies", id: r.data?.id, field: "name", value, reads: tpReads(r.data?.id, value, "name"), cleanup: [r.data?.id] };
            } },
        "policies.update": { operationId: "updateTimeOffPolicy", change: "updated", method: "PUT", template: TP + "/{policyId}", kind: "policies",
            async run(send) {
                const id = await newPolicy(send, name("policy"));
                const value = name("policy"); const { timeUnit, ...fields } = policyBody(value);
                const body = { ...fields, allowHalfDay: false, archived: false, hasExpiration: false };
                const r = await send("PUT", `/time-off/policies/${id}`, { body });
                return { status: r.status, body, path: `/time-off/policies/${id}`, id, field: "name", value, reads: tpReads(id, value, "name"), cleanup: [id] };
            } },
        "policies.status": { operationId: "changeTimeOffPolicyStatus", change: "updated", method: "PATCH", template: TP + "/{policyId}", kind: "policies",
            async run(send) {
                const value = name("policy"), id = await newPolicy(send, value);
                const r = await send("PATCH", `/time-off/policies/${id}`, { body: { status: "ARCHIVED" } });
                return { status: r.status, body: { status: "ARCHIVED" }, path: `/time-off/policies/${id}`, id, field: "archived", value: true,
                    reads: tpReads(id, value, "archived").slice(0, 1), cleanup: [id] };
            } },
        "policies.delete": { operationId: "deleteTimeOffPolicy", change: "deleted", method: "DELETE", template: TP + "/{policyId}", kind: "policies",
            async run(send) {
                const value = name("policy"), id = await newPolicy(send, value);
                await send("PATCH", `/time-off/policies/${id}`, { body: { status: "ARCHIVED" } });
                const r = await send("DELETE", `/time-off/policies/${id}`);
                return { status: r.status, path: `/time-off/policies/${id}`, id, field: null, value: null, reads: tpReads(id, value, null), cleanup: [] };
            } },
        "balances.update": { operationId: "updateBalance", change: "updated", method: "PATCH", template: "/workspaces/{workspaceId}/time-off/balance/policy/{policyId}", kind: "policies",
            async run(send) {
                const id = await newPolicy(send, name("policy")), body = { note: "zz-measure-lag", userIds: [me], value: 3 };
                const r = await send("PATCH", `/time-off/balance/policy/${id}`, { body });
                return { status: r.status, body, path: `/time-off/balance/policy/${id}`, id: me, field: "balance", value: 3,
                    reads: [{ read: "list", template: "/workspaces/{workspaceId}/time-off/balance/policy/{policyId}", path: `/time-off/balance/policy/${id}`, field: "balance", idKey: "userId" }], cleanup: [id] };
            } },
        "requests.create": { operationId: "createTimeOffRequest", change: "created", method: "POST", template: TP + "/{policyId}/requests", kind: "policies",
            async run(send) {
                const pid = await newPolicy(send, name("policy"));
                const r = await send("POST", `/time-off/policies/${pid}/requests`, { body: rqBody });
                return { status: r.status, body: rqBody, path: `/time-off/policies/${pid}/requests`, id: r.data?.id, field: null, value: null, reads: rqRead(null), cleanup: [pid],
                    extra: r.data?.id ? [["requests", `${pid}/requests/${r.data.id}`]] : [] };
            } },
        "requests.createForUser": { operationId: "createTimeOffRequestForUser", change: "created", method: "POST", template: TP + "/{policyId}/users/{userId}/requests", kind: "policies",
            async run(send) {
                const pid = await newPolicy(send, name("policy"));
                const r = await send("POST", `/time-off/policies/${pid}/users/${me}/requests`, { body: rqBody });
                return { status: r.status, body: rqBody, path: `/time-off/policies/${pid}/users/${me}/requests`, id: r.data?.id, field: null, value: null, reads: rqRead(null), cleanup: [pid],
                    extra: r.data?.id ? [["requests", `${pid}/requests/${r.data.id}`]] : [] };
            } },
        "requests.status": { operationId: "changeTimeOffRequestStatus", change: "updated", method: "PATCH", template: TP + "/{policyId}/requests/{requestId}", kind: "policies",
            async run(send) {
                const pid = await newPolicy(send, name("policy"));
                const rid = (await send("POST", `/time-off/policies/${pid}/requests`, { body: rqBody })).data?.id;
                const r = await send("PATCH", `/time-off/policies/${pid}/requests/${rid}`, { body: { status: "APPROVED" } });
                return { status: r.status, body: { status: "APPROVED" }, path: `/time-off/policies/${pid}/requests/${rid}`, id: rid, field: "status.statusType", value: "APPROVED",
                    reads: rqRead("status.statusType"), cleanup: [pid], extra: rid ? [["requests", `${pid}/requests/${rid}`]] : [] };
            } },
        "requests.delete": { operationId: "deleteTimeOffRequest", change: "deleted", method: "DELETE", template: TP + "/{policyId}/requests/{requestId}", kind: "policies",
            async run(send) {
                const pid = await newPolicy(send, name("policy"));
                const rid = (await send("POST", `/time-off/policies/${pid}/requests`, { body: rqBody })).data?.id;
                const r = await send("DELETE", `/time-off/policies/${pid}/requests/${rid}`);
                return { status: r.status, path: `/time-off/policies/${pid}/requests/${rid}`, id: rid, field: null, value: null, reads: rqRead(null), cleanup: [pid] };
            } },
        "assignments.create": { operationId: "createRecurringAssignment", change: "created", method: "POST", template: SA + "/recurring", kind: "projects", concurrency: 1,
            async run(send) {
                const pid = await project(send);
                const body = { userId: me, projectId: pid, start: "2099-06-01T00:00:00Z", end: "2099-06-03T00:00:00Z", hoursPerDay: 1 };
                const r = await send("POST", "/scheduling/assignments/recurring", { body });
                const id = Array.isArray(r.data) ? r.data[0]?.id : r.data?.id;
                return { status: r.status, body, path: "/scheduling/assignments/recurring", id, field: null, value: null, reads: saRead(null), cleanup: [pid], extra: id ? [["assignments", id]] : [] };
            } },
        "assignments.update": { operationId: "updateRecurringAssignment", change: "updated", method: "PATCH", template: SA + "/recurring/{assignmentId}", kind: "projects", concurrency: 1,
            async run(send) {
                const pid = await project(send), id = await newAssignment(send, pid);
                const body = { start: "2099-06-01T00:00:00Z", end: "2099-06-03T00:00:00Z", hoursPerDay: 2, seriesUpdateOption: "THIS_ONE" };
                const r = await send("PATCH", `/scheduling/assignments/recurring/${id}`, { body });
                return { status: r.status, body, path: `/scheduling/assignments/recurring/${id}`, id, field: "hoursPerDay", value: 2, reads: saRead("hoursPerDay"), cleanup: [pid], extra: id ? [["assignments", id]] : [] };
            } },
        "assignments.period": { operationId: "changeRecurringPeriod", change: "updated", method: "PUT", template: SA + "/series/{assignmentId}", kind: "projects", concurrency: 1,
            async run(send) {
                const pid = await project(send), id = await newAssignment(send, pid);
                const body = { repeat: true, weeks: 2 };
                const r = await send("PUT", `/scheduling/assignments/series/${id}`, { body });
                return { status: r.status, body, path: `/scheduling/assignments/series/${id}`, id, field: null, value: null, reads: saRead(null), cleanup: [pid], extra: id ? [["assignments", id]] : [] };
            } },
        "assignments.copy": { operationId: "copyScheduledAssignment", change: "created", method: "POST", template: SA + "/{assignmentId}/copy", kind: "projects", concurrency: 1,
            async run(send) {
                const pid = await project(send), source = await newAssignment(send, pid);
                const body = { userId: me, seriesUpdateOption: "THIS_ONE" };
                const r = await send("POST", `/scheduling/assignments/${source}/copy`, { body });
                const id = Array.isArray(r.data) ? r.data[0]?.id : r.data?.id;
                return { status: r.status, body, path: `/scheduling/assignments/${source}/copy`, id, field: null, value: null, reads: saRead(null), cleanup: [pid],
                    extra: [source, id].filter(Boolean).map((x) => ["assignments", x]) };
            } },
        "assignments.delete": { operationId: "deleteRecurringAssignment", change: "deleted", method: "DELETE", template: SA + "/recurring/{assignmentId}", kind: "projects", concurrency: 1,
            async run(send) {
                const pid = await project(send), id = await newAssignment(send, pid);
                const r = await send("DELETE", `/scheduling/assignments/recurring/${id}`, { query: { seriesUpdateOption: "THIS_ONE" } });
                return { status: r.status, path: `/scheduling/assignments/recurring/${id}`, query: { seriesUpdateOption: "THIS_ONE" }, id, field: null, value: null, reads: saRead(null), cleanup: [pid] };
            } },
    };
}

function holidays(ctx, name) {
    const HT = "/workspaces/{workspaceId}/holidays";
    const body = (value) => ({ name: value, datePeriod: { startDate: "2099-06-01", endDate: "2099-06-01" }, occursAnnually: false,
        everyoneIncludingNew: false, users: { contains: "CONTAINS", ids: [ctx.me], status: "ACTIVE" },
        userGroups: { contains: "CONTAINS", ids: [], status: "ACTIVE" }, color: "#9C27B0",
        automaticTimeEntryCreation: { enabled: false, defaultEntities: {} } });
    const reads = (field) => [
        { read: "list", template: HT, path: "/holidays", field },
        { read: "search", template: HT + "/in-period", path: "/holidays/in-period",
            query: { "assigned-to": ctx.me, start: "2099-06-01T00:00:00Z", end: "2099-06-02T00:00:00Z" }, field },
    ];
    return {
        "holidays.create": {
            operationId: "createHoliday", change: "created", method: "POST", template: HT,
            async run(send) {
                const value = name("holiday");
                const r = await send("POST", "/holidays", { body: body(value) });
                return { status: r.status, body: body(value), path: "/holidays", id: r.data?.id, field: "name", value, reads: reads("name"), cleanup: [r.data?.id] };
            },
        },
        "holidays.update": {
            operationId: "updateHoliday", change: "updated", method: "PUT", template: HT + "/{holidayId}",
            async run(send) {
                const id = (await send("POST", "/holidays", { body: body(name("holiday")) })).data?.id;
                const value = name("holiday");
                const r = await send("PUT", `/holidays/${id}`, { body: body(value) });
                return { status: r.status, body: body(value), path: `/holidays/${id}`, id, field: "name", value, reads: reads("name"), cleanup: [id] };
            },
        },
        "holidays.delete": {
            operationId: "deleteHoliday", change: "deleted", method: "DELETE", template: HT + "/{holidayId}",
            async run(send) {
                const id = (await send("POST", "/holidays", { body: body(name("holiday")) })).data?.id;
                const r = await send("DELETE", `/holidays/${id}`);
                return { status: r.status, path: `/holidays/${id}`, id, field: null, value: null, reads: reads(null), cleanup: [] };
            },
        },
    };
}

function webhooks(ctx, name) {
    const WT = "/workspaces/{workspaceId}/webhooks";
    const body = (value) => ({ name: value.slice(0, 30), url: "https://example.com/zz-measure-lag",
        triggerSourceType: "WORKSPACE_ID", triggerSource: [ctx.ws], webhookEvent: "NEW_CLIENT" });
    const reads = (id, field) => [
        { read: "by-id", template: WT + "/{webhookId}", path: `/webhooks/${id}`, field, single: true },
        { read: "list", template: WT, path: "/webhooks", field, list: "webhooks" },
    ];
    return {
        "webhooks.create": {
            operationId: "createWebhook", change: "created", method: "POST", template: WT, concurrency: 1,
            async run(send) {
                const value = name("hook").slice(0, 30);
                const r = await send("POST", "/webhooks", { body: body(value) });
                return { status: r.status, body: body(value), path: "/webhooks", id: r.data?.id, field: "name", value, reads: reads(r.data?.id, "name"), cleanup: [r.data?.id] };
            },
        },
        "webhooks.update": {
            operationId: "updateWebhook", change: "updated", method: "PUT", template: WT + "/{webhookId}", concurrency: 1,
            async run(send) {
                const id = (await send("POST", "/webhooks", { body: body(name("hook")) })).data?.id;
                const value = name("hook").slice(0, 30);
                const r = await send("PUT", `/webhooks/${id}`, { body: body(value) });
                return { status: r.status, body: body(value), path: `/webhooks/${id}`, id, field: "name", value, reads: reads(id, "name"), cleanup: [id] };
            },
        },
        "webhooks.token": {
            operationId: "patchWorkspacesWorkspaceIdWebhooksWebhookIdToken", change: "updated", method: "PATCH", template: WT + "/{webhookId}/token", concurrency: 1,
            async run(send) {
                const id = (await send("POST", "/webhooks", { body: body(name("hook")) })).data?.id;
                const r = await send("PATCH", `/webhooks/${id}/token`);
                // The token is a secret: the probe compares a digest and never records it.
                return { status: r.status, path: `/webhooks/${id}/token`, id, field: "authToken", value: "new-token",
                    secret: r.data?.authToken ? digest(r.data.authToken) : "missing", reads: reads(id, "authToken"), cleanup: [id] };
            },
        },
        "webhooks.delete": {
            operationId: "deleteWebhook", change: "deleted", method: "DELETE", template: WT + "/{webhookId}", concurrency: 1,
            async run(send) {
                const id = (await send("POST", "/webhooks", { body: body(name("hook")) })).data?.id;
                const r = await send("DELETE", `/webhooks/${id}`);
                return { status: r.status, path: `/webhooks/${id}`, id, field: null, value: null, reads: reads(id, null), cleanup: [] };
            },
        },
    };
}

// Sorted keys and sorted lists, so equal settings give equal digests.
export function canonical(value) {
    if (Array.isArray(value)) return value.map(canonical).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
    if (value && typeof value === "object") return Object.fromEntries(Object.keys(value).sort().map((k) => [k, canonical(value[k])]));
    return value;
}

const digest = (text) => "sha256:" + createHash("sha256").update(String(text)).digest("hex").slice(0, 16);

const cleaners = {
    clients: (send, id) => send("PUT", `/clients/${id}`, { body: { archived: true, name: "zz-measure-lag-gone-" + id } }).then(() => send("DELETE", `/clients/${id}`)),
    tags: (send, id) => send("PUT", `/tags/${id}`, { body: { archived: true, name: "zz-measure-lag-gone-" + id } }).then(() => send("DELETE", `/tags/${id}`)),
    projects: (send, id) => send("PUT", `/projects/${id}`, { body: { archived: true } }).then(() => send("DELETE", `/projects/${id}`)),
    tasks: (send, id, ctx) => send("PUT", `/projects/${ctx.project}/tasks/${id}`, { body: { name: "zz-measure-lag-gone-" + id, status: "DONE" } })
        .then(() => send("DELETE", `/projects/${ctx.project}/tasks/${id}`)),
    entries: (send, id) => send("DELETE", `/time-entries/${id}`),
    groups: (send, id) => send("DELETE", `/user-groups/${id}`),
    holidays: (send, id) => send("DELETE", `/holidays/${id}`),
    webhooks: (send, id) => send("DELETE", `/webhooks/${id}`),
    customFields: (send, id) => send("DELETE", `/custom-fields/${id}`),
    expenseCategories: (send, id) => send("PATCH", `/expenses/categories/${id}/status`, { body: { archived: true } }).then(() => send("DELETE", `/expenses/categories/${id}`)),
    invoices: (send, id) => send("DELETE", `/invoices/${id}`),
    policies: (send, id) => send("PATCH", `/time-off/policies/${id}`, { body: { status: "ARCHIVED" } }).then(() => send("DELETE", `/time-off/policies/${id}`)),
    requests: (send, path) => send("DELETE", `/time-off/policies/${path}`),
    assignments: (send, id) => send("DELETE", `/scheduling/assignments/recurring/${id}`, { query: { seriesUpdateOption: "THIS_ONE" } }),
    clients: (send, id) => send("PUT", `/clients/${id}`, { body: { archived: true, name: "zz-measure-lag-gone-" + id } }).then(() => send("DELETE", `/clients/${id}`)),
};

// Whether a read answer shows the change. Exported for the model checker's tests.
export function visible(change, field, value, status, item) {
    if (change === "deleted") return status < 300 ? item === null : status === 404 || status === 400;
    if (status >= 300 || !item) return false;
    if (change === "created" && !field) return true;
    const seen = item[field];
    return JSON.stringify(seen) === JSON.stringify(value);
}

async function main() {
    const { values } = parseArgs({ options: { workspace: { type: "string" }, out: { type: "string" }, group: { type: "string" },
        reps: { type: "string", default: "10" }, only: { type: "string" }, role: { type: "string", default: "owner" } } });
    // The role's key writes and reads; the owner's key makes the shared fixtures and reads workspace settings.
    const key = process.env.CLOCKIFY_DEV_API_KEY, ownerKey = process.env.CLOCKIFY_DEV_OWNER_API_KEY ?? key;
    const role = values.role;
    if (!["owner", "admin", "team_manager", "project_manager", "member"].includes(role)) throw new Error("Unknown role " + role);
    if (!key || values.workspace !== DEV_WORKSPACE || !values.out || !values.group) {
        throw new Error("usage: CLOCKIFY_DEV_API_KEY=… --workspace " + DEV_WORKSPACE + " --group <core|entries|people> --out <file>");
    }
    const ws = values.workspace, reps = Number(values.reps);
    const redact = redactor();
    redact({ ws });
    const recorded = [], noise = [], batches = {};
    const send = createClient(key, ws, redact, noise);
    const ownerSend = createClient(ownerKey, ws, redact, noise);
    const refusals = [];
    const snapshot = async () => {
        const info = (await ownerSend("GET", "")).data;
        if (info?.id !== ws) throw new Error("The key does not open the named workspace");
        const settings = canonical(info.workspaceSettings);
        return { plan: String(info.featureSubscriptionType).split("_")[0], settings: digest(JSON.stringify(settings)), raw: settings };
    };
    const snapshots = {};
    const before = await snapshot();
    const me = (await fetch(`${BASE}/user`, { headers: { "X-Api-Key": key } }).then((r) => r.json())).id;
    const tag = "zz-measure-lag-" + Date.now();
    const ctx = { tag, me, ws };
    const madeShared = [];
    if (values.group === "core" || values.group === "entries") {
        ctx.project = (await ownerSend("POST", "/projects", { body: { name: tag + "-project", isPublic: role !== "owner" } })).data?.id;
        madeShared.push(["projects", ctx.project]);
    }
    if (values.group === "more") {
        ctx.client = (await ownerSend("POST", "/clients", { body: { name: tag + "-client" } })).data?.id;
        madeShared.push(["clients", ctx.client]);
        const users = (await ownerSend("GET", "/users", { query: { "page-size": "50", status: "ACTIVE" } })).data ?? [];
        ctx.other = users.find((u) => u.id !== me)?.id;
    }
    const build = () => ({
        description: "Read-after-write visibility, recorded on developer.clockify.me with one " + role + " API key (fixtures by the owner). Each write was repeated " +
            reps + " times; after it answered, each read path was probed at " + PROBES_MS.join(", ") + " ms until it showed the change. " +
            "Read rows keep the probed record only. Every record was removed.",
        environment: "developer",
        recordedAt: new Date().toISOString(),
        producer: "scripts/live/lag-probe.mjs",
        // settings: every workspaceSettings snapshot (GET /workspaces/{id}, keys and lists sorted) by digest. Each batch
        // names its snapshot before and after; they are equal, and no settings lock existed during the batch.
        context: { role, plan: before.plan, tokenType: "apiKey", settings: snapshots },
        batches,
        rows: recorded,
        // Repetitions whose prerequisite write was refused to this role: the probed write was never sent.
        refusals,
    });
    const all = scenarios(ctx)[values.group];
    const left = [];
    try {
        for (const [scenario, spec] of Object.entries(all)) {
            if (values.only && !values.only.split(",").includes(scenario)) continue;
            const kind = spec.kind ?? scenario.split(".")[0];
          for (let attempt = 0; ; attempt++) {
            // A batch starts only while no settings change is in progress and is discarded if one starts during it.
            while (existsSync(LOCK)) await sleep(1000);
            let lockSeen = false;
            const watch = setInterval(() => { if (existsSync(LOCK)) lockSeen = true; }, 200);
            const opening = await snapshot();
            const rows = [];
            const runOne = async (rep) => {
                let first = null;
                const tracked = async (method, path, options) => {
                    const answer = await send(method, path, options);
                    if (answer.status >= 300 && !first) first = { method, path, status: answer.status, code: answer.data?.code ?? null,
                        message: typeof answer.data?.message === "string" ? answer.data.message.slice(0, 200) : null };
                    return answer;
                };
                const result = await spec.run(tracked);
                if (String(result.path).includes("undefined")) {
                    refusals.push(redact({ scenario, rep, prerequisite: first }));
                    for (const id of result.cleanup ?? []) if (id) await cleaners[kind](send, id, ctx).catch(() => {});
                    return;
                }
                result.answered = performance.now();
                const writeRow = rows.length;
                rows.push(redact({ case: `${scenario}#${rep}`, method: spec.method, path: spec.template, status: result.status,
                    request: { path: `/workspaces/${ws}${result.path}`, ...(result.query ? { query: result.query } : {}),
                        ...(result.body === undefined ? {} : { body: result.body }) },
                    response: { id: result.id ?? null },
                    probe: { write: true, change: spec.change, id: result.id ?? null, field: result.field, value: result.value } }));
                const mine = [...(result.extra ?? []), ...result.cleanup.filter(Boolean).map((id) => [kind, id])];
                left.push(...mine);
                try {
                    if (result.status < 300) await probe(result, writeRow, rep);
                } finally {
                    for (const item of mine) {
                        await cleaners[item[0]](send, item[1], ctx).catch(() => {});
                        left.splice(left.indexOf(item), 1);
                    }
                }
            };
            const probe = (result, writeRow, rep) => {
                const answered = result.answered;
                return Promise.all(result.reads.map(async (read) => {
                    for (const at of PROBES_MS) {
                        const wait = at - (performance.now() - answered);
                        if (wait > 0) await sleep(wait);
                        const sentMs = Math.round(performance.now() - answered);
                        const r = await send(read.method ?? "GET", read.path, { query: read.query, body: read.body });
                        const receivedMs = Math.round(performance.now() - answered);
                        let item = null;
                        if (r.status < 300) {
                            const idKey = read.idKey ?? "id";
                            const found = read.wrap ? { id: result.id, data: r.data } : read.single ? r.data : listOf(r.data, read.list).find((x) => x?.[idKey] === result.id);
                            item = found && found[idKey] === result.id ? projectItem(found, read.field, read) : null;
                            if (item && result.secret && read.field) item[read.field] = digest(item[read.field]) === result.secret ? "new-token" : "other-token";
                        }
                        const shown = visible(spec.change, read.field, result.value, r.status, item);
                        rows.push(redact({ case: `${scenario}#${rep}/${read.read}@${at}`, method: read.method ?? "GET", path: read.template, status: r.status,
                            request: { path: `/workspaces/${ws}${read.path}`, ...(read.query ? { query: read.query } : {}), ...(read.body ? { body: read.body } : {}) },
                            response: r.status < 300 ? (read.single ? item : (item ? [item] : [])) : { code: r.data?.code ?? null },
                            probe: { of: writeRow, read: read.read, atMs: at, sentMs, receivedMs } }));
                        if (shown) break;
                    }
                }));
            };
            const width = spec.concurrency ?? reps;
            for (let start = 0; start < reps; start += width) {
                await Promise.all(Array.from({ length: Math.min(width, reps - start) }, (_, i) => runOne(start + i)));
            }
            const closing = await snapshot();
            clearInterval(watch);
            if (existsSync(LOCK)) lockSeen = true;
            console.log(`${scenario}: ${rows.filter((r) => r.probe.write).map((r) => r.status).join(",")} | reads ${rows.length - reps}`);
            if (lockSeen || closing.settings !== opening.settings || closing.plan !== opening.plan) {
                console.log(`${scenario}: ${lockSeen ? "settings lock seen" : "workspace settings changed"} during the batch; discarded, repeating it.`);
                if (attempt >= 30) throw new Error("No clean batch for " + scenario);
                continue;
            }
            const offset = recorded.length;
            for (const row of rows) {
                if (row.probe.of !== undefined) row.probe.of += offset;
                recorded.push(row);
            }

            snapshots[opening.settings] = redact(opening.raw);
            batches[scenario] = { before: opening.settings, after: closing.settings };
            writeFileSync(values.out + ".partial", JSON.stringify(build(), null, 1) + "\n");
            break;
          }
        }
    } finally {
        for (const [kind, id] of left.reverse()) await cleaners[kind](send, id, ctx).catch(() => {});
        for (const [kind, id] of madeShared) await cleaners[kind](ownerSend, id, ctx).catch(() => {});
    }
    const after = await snapshot();
    const recording = build();
    writeFileSync(values.out, JSON.stringify(recording, null, 1) + "\n");
    if (noise.length) writeFileSync(values.out.replace(/\.json$/, "") + ".429.json", JSON.stringify(noise, null, 1) + "\n");
    console.log(`Recorded ${recorded.length} calls; ${noise.length} rate-limited answers.`);
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
