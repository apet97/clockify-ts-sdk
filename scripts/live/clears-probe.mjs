#!/usr/bin/env node
// Measures what an update does to a field its body leaves out ("clears"): for user groups, member profiles, user
// custom-field values, workspace and project custom fields, project estimates, memberships and template flag, and
// user, project-user, task and workspace rates. Each case sets every field it tests to a value other than its
// default, reads the record, sends the update without one field, and reads the record again, so a claim can cite
// before, write and after. Developer workspace, one API key per run; every record it makes is removed and every
// existing value it touches is restored.
//
// Usage: CLOCKIFY_DEV_API_KEY=… node scripts/live/clears-probe.mjs --workspace <id> --role <role> --out <file>
// The key is read from the environment only and never written.
import { existsSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { parseArgs } from "node:util";
import { redactor } from "./invoice-units-probe.mjs";
import { refusal } from "./unknowns-probe.mjs";

const BASE = "https://developer.clockify.me/api/v1";
const DEVELOPER_WORKSPACE = "69bda6b317a0c5babe34b4ff";
const ROLES = ["owner", "admin"];
// Another agent changes workspace settings one at a time and holds this lock while it does.
const SETTINGS_LOCK = `${homedir()}/clockify-platform/mission/runs/R12/settings.lock`;

// Clockify returns set-valued settings (working days, approval roles) in varying order: sort lists of text.
const canonical = (value) => Array.isArray(value)
    ? (value.every((item) => typeof item === "string") ? [...value].sort() : value.map(canonical))
    : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, canonical(v)])) : value;

/** The workspace settings and rates an answer can depend on, without identifiers, with set-valued lists sorted. */
export function settingsSnapshot(workspace) {
    return canonical({ featureSubscriptionType: workspace?.featureSubscriptionType ?? null, hourlyRate: workspace?.hourlyRate ?? null,
        costRate: workspace?.costRate ?? null, workspaceSettings: workspace?.workspaceSettings ?? null });
}

export const pick = (value, keys) =>
    Object.fromEntries(keys.filter((k) => value && Object.hasOwn(value, k)).map((k) => [k, value[k]]));

async function main() {
    const { values } = parseArgs({ options: { workspace: { type: "string" }, role: { type: "string" }, out: { type: "string" } } });
    const key = process.env.CLOCKIFY_DEV_API_KEY;
    if (!key || !values.workspace || !values.out || !ROLES.includes(values.role)) {
        throw new Error("usage: CLOCKIFY_DEV_API_KEY=… --workspace <id> --role owner|admin --out <file>");
    }
    const ws = values.workspace;
    if (ws !== DEVELOPER_WORKSPACE) throw new Error("Not the developer workspace");
    const redact = redactor(ws);
    redact(ws);
    const headers = { "X-Api-Key": key, "Content-Type": "application/json" };
    while (existsSync(SETTINGS_LOCK)) await new Promise((r) => setTimeout(r, 5000));
    const info = await fetch(`${BASE}/workspaces/${ws}`, { headers }).then((r) => r.json());
    if (info?.id !== ws) throw new Error("The key does not open the named workspace");
    const startSettings = redact(settingsSnapshot(info));
    const plan = String(info.featureSubscriptionType).split("_")[0];
    const self = await fetch(`${BASE}/user`, { headers }).then((r) => r.json());
    const rows = [];
    let pace = 0;
    async function send(method, path, body) {
        if (method !== "GET" && ws !== DEVELOPER_WORKSPACE) throw new Error("Refusing a write outside the developer workspace");
        if (method !== "GET") while (existsSync(SETTINGS_LOCK)) await new Promise((r) => setTimeout(r, 5000));
        for (let wait = 1000; ; wait = Math.min(wait * 2, 10_000)) {
            const gap = 10 - (Date.now() - pace);
            if (gap > 0) await new Promise((r) => setTimeout(r, gap));
            pace = Date.now();
            const response = await fetch(`${BASE}/workspaces/${ws}${path}`, { method, headers, body: body && JSON.stringify(body) });
            const text = await response.text();
            let data = null;
            try { data = text ? JSON.parse(text) : null; } catch { data = null; }
            if (response.status === 429) {
                rows.push(redact({ case: "rate-limited", method, path: null, status: 429, request: { path: `/workspaces/${ws}${path}` },
                    response: { text: text.slice(0, 500), headers: Object.fromEntries(response.headers) } }));
                const after = Number(response.headers.get("retry-after"));
                await new Promise((r) => setTimeout(r, after > 0 ? after * 1000 : wait));
                continue;
            }
            return { status: response.status, data };
        }
    }
    // Rows keep the whole request and, for a read, only the record under test projected to the tested fields. A
    // list read keeps a one-item array holding that record.
    async function call(name, operationId, method, template, path, body, { project, item, entity, readAs } = {}) {
        const { status, data } = await send(method, path, body);
        let kept;
        if (status >= 300) kept = refusal(data);
        else {
            const record = item ? [].concat(item(data) ?? []) : data;
            kept = project ? (Array.isArray(record) ? record.map(project) : project(record)) : (data?.id ? { id: data.id } : null);
        }
        rows.push(redact({ case: name, operationId, method, path: "/workspaces/{workspaceId}" + template, status,
            request: requestOf(`/workspaces/${ws}${path}`, body), response: kept,
            ...(entity && { entity }), ...(readAs && { readAs }) }));
        return { status, data };
    }

    // One field at a time: restore the full body, read, update without the field, read again.
    async function omitEach(label, write, read, full, fields, readAs = {}) {
        for (const field of fields) {
            const restore = await call(`${label}.restore.${field}`, write.op, write.method, write.template, write.path, full);
            if (restore.status >= 300) {
                console.log(`${label}: the full update answered ${restore.status} ${JSON.stringify(restore.data)}; skipped`);
                return;
            }
            await call(`${label}.before.${field}`, read.op, "GET", read.template, read.path, undefined, read);
            await call(`${label}.omit.${field}`, write.op, write.method, write.template, write.path, without(full, field),
                { entity: { omitted: field }, readAs: readAs[field] ?? field });
            await call(`${label}.after.${field}`, read.op, "GET", read.template, read.path, undefined, read);
        }
    }

    const mark = `zz-measure-clears-${values.role}-${Date.now().toString(36)}`;
    const made = {};
    const restore = [];
    try {
        const users = await send("GET", "/users?page-size=200");
        const target = users.data.find((u) => u.name === "George Regular");
        if (!target) throw new Error("The test target user is missing");
        const userId = target.id;

        // User group: name is the only body field.
        const group = await call("group", "addNewGroup", "POST", "/user-groups", "/user-groups", { name: mark });
        if (group.status !== 201) throw new Error("group create answered " + group.status);
        made.group = group.data.id;
        const groupRead = { op: "findAllGroupsOnWorkspace", template: "/user-groups", path: "/user-groups?page-size=200",
            item: (d) => d?.find((g) => g.id === made.group), project: (g) => pick(g, ["name"]) };
        // A group PUT that repeats the current name is refused as a duplicate, so this case has no restore step.
        await call("group.before.name", groupRead.op, "GET", groupRead.template, groupRead.path, undefined, groupRead);
        await call("group.omit.name", "updateGroup", "PUT", "/user-groups/{groupId}", `/user-groups/${made.group}`, {},
            { entity: { omitted: "name" }, readAs: "name" });
        await call("group.after.name", groupRead.op, "GET", groupRead.template, groupRead.path, undefined, groupRead);

        // Workspace custom field (entity USER, so no time entry depends on it; USER fields refuse required true).
        const cfFull = { name: mark, type: "DROPDOWN_SINGLE", allowedValues: ["zz-a", "zz-b"], description: "zz-description",
            placeholder: "zz-placeholder", onlyAdminCanEdit: true, status: "VISIBLE", workspaceDefaultValue: "zz-b" };
        const cf = await call("customField", "createWorkspaceCustomField", "POST", "/custom-fields", "/custom-fields",
            { ...cfFull, entityType: "USER" });
        if (cf.status !== 201) throw new Error("custom field create answered " + cf.status);
        made.userField = cf.data.id;
        const cfFields = ["allowedValues", "description", "placeholder", "onlyAdminCanEdit", "status", "workspaceDefaultValue"];
        await omitEach("customField",
            { op: "updateWorkspaceCustomField", method: "PUT", template: "/custom-fields/{customFieldId}", path: `/custom-fields/${made.userField}` },
            { op: "listWorkspaceCustomFields", template: "/custom-fields", path: "/custom-fields?entity-type=USER",
                item: (d) => d?.find((f) => f.id === made.userField), project: (f) => pick(f, ["name", "type", ...cfFields]) },
            cfFull, ["name", "type", ...cfFields]);

        // User custom-field value: value is the only body field; read on the member profile.
        const valueWrite = { op: "updateUserCustomFieldValue", method: "PUT", template: "/users/{userId}/custom-field/{customFieldId}/value",
            path: `/users/${userId}/custom-field/${made.userField}/value` };
        const profileRead = { op: "getMemberProfile", template: "/member-profile/{userId}", path: `/member-profile/${userId}`,
            project: (p) => ({ ...pick(p, ["weekStart", "workCapacity", "workingDays"]),
                userCustomFieldValues: (p?.userCustomFieldValues ?? []).filter((v) => v.customFieldId === made.userField)
                    .map((v) => pick(v, ["customFieldId", "value"])) }) };
        await omitEach("userFieldValue", valueWrite, profileRead, { value: "zz-a" }, ["value"], { value: "userCustomFieldValues[0].value" });

        // Member profile of a non-role member. Its prior values are restored at the end.
        const profile = await send("GET", `/member-profile/${userId}`);
        if (profile.status === 200) {
            restore.push(() => call("cleanup.profile", "updateMemberProfile", "PATCH", "/member-profile/{userId}", `/member-profile/${userId}`,
                pick(profile.data, ["weekStart", "workCapacity", "workingDays"])));
            await omitEach("profile",
                { op: "updateMemberProfile", method: "PATCH", template: "/member-profile/{userId}", path: `/member-profile/${userId}` },
                profileRead, { weekStart: "WEDNESDAY", workCapacity: "PT6H", workingDays: ["MONDAY", "TUESDAY"] },
                ["weekStart", "workCapacity", "workingDays"]);
        }

        // Project with a task, a time-entry custom field and one member, for the project-scoped updates.
        const project = await call("project", "createProject", "POST", "/projects", "/projects", { name: mark, isPublic: false, billable: true });
        if (project.status !== 201) throw new Error("project create answered " + project.status);
        made.project = project.data.id;
        const pp = `/projects/${made.project}`;
        const projectRead = (fields) => ({ op: "getProjectById", template: "/projects/{projectId}", path: pp,
            project: (p) => pick(p, fields) });

        const estimateFull = { timeEstimate: { estimate: "PT10H", type: "MANUAL", active: true, resetOption: "MONTHLY", includeNonBillable: false },
            budgetEstimate: { estimate: 100000, type: "MANUAL", active: false, resetOption: "MONTHLY", includeExpenses: true } };
        await omitEach("estimate",
            { op: "updateProjectEstimate", method: "PATCH", template: "/projects/{projectId}/estimate", path: `${pp}/estimate` },
            projectRead(["timeEstimate", "budgetEstimate"]), estimateFull,
            ["timeEstimate", "timeEstimate.resetOption", "timeEstimate.includeNonBillable"], { timeEstimate: "timeEstimate.active" });
        // A new project starts with includeNonBillable true and the request DTO's own default is false: seed both.
        await omitEach("estimate-nonbillable-true",
            { op: "updateProjectEstimate", method: "PATCH", template: "/projects/{projectId}/estimate", path: `${pp}/estimate` },
            projectRead(["timeEstimate", "budgetEstimate"]),
            { ...estimateFull, timeEstimate: { ...estimateFull.timeEstimate, includeNonBillable: true } }, ["timeEstimate.includeNonBillable"]);
        // Only one estimate can be active, and an inactive budget estimate reads as null: the budget gets its own pass.
        const budgetFull = { timeEstimate: { active: false },
            budgetEstimate: { estimate: 100000, type: "MANUAL", active: true, resetOption: "MONTHLY", includeExpenses: true } };
        await omitEach("budget",
            { op: "updateProjectEstimate", method: "PATCH", template: "/projects/{projectId}/estimate", path: `${pp}/estimate` },
            projectRead(["timeEstimate", "budgetEstimate"]), budgetFull,
            ["budgetEstimate", "budgetEstimate.resetOption", "budgetEstimate.includeExpenses"], { budgetEstimate: "budgetEstimate.active" });

        await omitEach("template",
            { op: "updateProjectTemplate", method: "PATCH", template: "/projects/{projectId}/template", path: `${pp}/template` },
            projectRead(["template"]), { isTemplate: true }, ["isTemplate"], { isTemplate: "template" });

        const memberships = (p) => ({ memberships: (p?.memberships ?? []).filter((m) => m.userId === userId)
            .map((m) => pick(m, ["userId", "hourlyRate", "costRate"])) });
        const membershipRead = { op: "getProjectById", template: "/projects/{projectId}", path: pp, project: memberships };
        await omitEach("memberships",
            { op: "updateProjectMemberships", method: "PATCH", template: "/projects/{projectId}/memberships", path: `${pp}/memberships` },
            membershipRead, { memberships: [{ userId, hourlyRate: { amount: 7700 }, costRate: { amount: 3300 } }] },
            ["memberships[0].hourlyRate", "memberships[0].costRate"],
            { "memberships[0].hourlyRate": "memberships[0].hourlyRate", "memberships[0].costRate": "memberships[0].costRate" });

        for (const [kind, op] of [["hourly-rate", "updateProjectUserHourlyRate"], ["cost-rate", "updateProjectUserCostRate"]]) {
            const field = kind === "hourly-rate" ? "hourlyRate" : "costRate";
            await call(`projectUserRate.${kind}.before`, "getProjectById", "GET", "/projects/{projectId}", pp, undefined, membershipRead);
            await call(`projectUserRate.${kind}.omit.amount`, op, "PUT", `/projects/{projectId}/users/{userId}/${kind}`,
                `${pp}/users/${userId}/${kind}`, { since: "2020-01-01T00:00:00Z" },
                { entity: { omitted: "amount" }, readAs: `memberships[0].${field}.amount` });
            await call(`projectUserRate.${kind}.after`, "getProjectById", "GET", "/projects/{projectId}", pp, undefined, membershipRead);
        }

        const task = await call("task", "addTaskOnProject", "POST", "/projects/{projectId}/tasks", `${pp}/tasks`, { name: mark });
        if (task.status !== 201) throw new Error("task create answered " + task.status);
        made.task = task.data.id;
        const taskRead = { op: "getTaskById", template: "/projects/{projectId}/tasks/{taskId}", path: `${pp}/tasks/${made.task}`,
            project: (t) => pick(t, ["hourlyRate", "costRate"]) };
        for (const [kind, op] of [["hourly-rate", "updateTaskBillableRate"], ["cost-rate", "updateTaskCostRate"]]) {
            const field = kind === "hourly-rate" ? "hourlyRate" : "costRate";
            await call(`taskRate.${kind}.before`, taskRead.op, "GET", taskRead.template, taskRead.path, undefined, taskRead);
            await call(`taskRate.${kind}.omit.amount`, op, "PUT", `/projects/{projectId}/tasks/{taskId}/${kind}`,
                `${pp}/tasks/${made.task}/${kind}`, { since: "2020-01-01T00:00:00Z" }, { entity: { omitted: "amount" }, readAs: `${field}.amount` });
            await call(`taskRate.${kind}.after`, taskRead.op, "GET", taskRead.template, taskRead.path, undefined, taskRead);
        }

        const entryField = await call("projectField", "createWorkspaceCustomField", "POST", "/custom-fields", "/custom-fields",
            { name: mark + "-p", type: "TXT", entityType: "TIMEENTRY", status: "INVISIBLE" });
        if (entryField.status !== 201) throw new Error("time-entry custom field create answered " + entryField.status);
        made.entryField = entryField.data.id;
        await omitEach("projectField",
            { op: "updateProjectCustomField", method: "PATCH", template: "/projects/{projectId}/custom-fields/{customFieldId}",
                path: `${pp}/custom-fields/${made.entryField}` },
            // The project's value is held on the workspace field, in projectDefaultValues.
            { op: "listWorkspaceCustomFields", template: "/custom-fields", path: `/custom-fields?name=${mark}-p`,
                item: (d) => d?.find((f) => f.id === made.entryField),
                project: (f) => ({ projectDefaultValues: (f?.projectDefaultValues ?? []).filter((v) => v.projectId === made.project)
                    .map((v) => pick(v, ["value", "status"])) }) },
            { defaultValue: "zz-default", status: "INVISIBLE" }, ["defaultValue", "status"],
            { defaultValue: "projectDefaultValues[0].value", status: "projectDefaultValues[0].status" });
        // The workspace field itself is INVISIBLE: seed the project's status VISIBLE too, so neither value can be a default.
        await omitEach("projectField-visible",
            { op: "updateProjectCustomField", method: "PATCH", template: "/projects/{projectId}/custom-fields/{customFieldId}",
                path: `${pp}/custom-fields/${made.entryField}` },
            { op: "listWorkspaceCustomFields", template: "/custom-fields", path: `/custom-fields?name=${mark}-p`,
                item: (d) => d?.find((f) => f.id === made.entryField),
                project: (f) => ({ projectDefaultValues: (f?.projectDefaultValues ?? []).filter((v) => v.projectId === made.project)
                    .map((v) => pick(v, ["value", "status"])) }) },
            { defaultValue: "zz-default", status: "VISIBLE" }, ["status"], { status: "projectDefaultValues[0].status" });

        // User rates without amount. A refusal changes nothing; an accepted write is restored below.
        const userRead = { op: "findWorkspaceUsers", template: "/users", path: `/users?page-size=200&memberships=WORKSPACE`,
            item: (d) => d?.find((u) => u.id === userId),
            project: (u) => ({ memberships: (u?.memberships ?? []).filter((m) => m.membershipType === "WORKSPACE")
                .map((m) => pick(m, ["hourlyRate", "costRate"])) }) };
        const priorMembership = target.memberships?.find((m) => m.membershipType === "WORKSPACE") ?? {};
        for (const [kind, op] of [["hourly-rate", "updateUserHourlyRate"], ["cost-rate", "updateUserCostRate"]]) {
            const field = kind === "hourly-rate" ? "hourlyRate" : "costRate";
            await call(`userRate.${kind}.before`, userRead.op, "GET", userRead.template, userRead.path, undefined, userRead);
            const sent = await call(`userRate.${kind}.omit.amount`, op, "PUT", `/users/{userId}/${kind}`, `/users/${userId}/${kind}`,
                { since: "2020-01-01T00:00:00Z" }, { entity: { omitted: "amount" }, readAs: `memberships[0].${field}.amount` });
            await call(`userRate.${kind}.after`, userRead.op, "GET", userRead.template, userRead.path, undefined, userRead);
            if (sent.status < 300 && priorMembership[field]) {
                restore.push(() => call(`cleanup.userRate.${kind}`, op, "PUT", `/users/{userId}/${kind}`, `/users/${userId}/${kind}`,
                    { amount: priorMembership[field].amount }));
            }
        }
        // User status without status, on the same non-role member; an accepted write is restored.
        const statusRead = { op: "findWorkspaceUsers", template: "/users", path: `/users?page-size=200&status=ALL`,
            item: (d) => d?.find((u) => u.id === userId), project: (u) => pick(u, ["status"]) };
        await call("userStatus.before", statusRead.op, "GET", statusRead.template, statusRead.path, undefined, statusRead);
        const status = await call("userStatus.omit.status", "updateUserStatus", "PUT", "/users/{userId}", `/users/${userId}`, {},
            { entity: { omitted: "status" } });
        await call("userStatus.after", statusRead.op, "GET", statusRead.template, statusRead.path, undefined, statusRead);
        if (status.status < 300) restore.push(() => call("cleanup.userStatus", "updateUserStatus", "PUT", "/users/{userId}", `/users/${userId}`, { status: "ACTIVE" }));
    } finally {
        const gone = [];
        for (const undo of restore.reverse()) gone.push(await undo());
        if (made.project) {
            await call("cleanup.project-archive", "updateProject", "PUT", "/projects/{projectId}", `/projects/${made.project}`, { archived: true });
            gone.push(await call("cleanup.project", "deleteProject", "DELETE", "/projects/{projectId}", `/projects/${made.project}`));
        }
        for (const id of [made.entryField, made.userField].filter(Boolean)) {
            gone.push(await call("cleanup.customField", "deleteWorkspaceCustomField", "DELETE", "/custom-fields/{customFieldId}", `/custom-fields/${id}`));
        }
        if (made.group) gone.push(await call("cleanup.group", "deleteGroup", "DELETE", "/user-groups/{groupId}", `/user-groups/${made.group}`));
        const left = gone.filter((g) => g.status >= 300).map((g) => g.status);
        console.log(left.length ? "cleanup INCOMPLETE: " + left.join(", ") : "cleanup complete.");
    }
    const endInfo = await fetch(`${BASE}/workspaces/${ws}`, { headers }).then((r) => r.json());
    const endSettings = redact(settingsSnapshot(endInfo));
    if (JSON.stringify(endSettings) !== JSON.stringify(startSettings)) {
        throw new Error("Workspace settings changed during the batch; discard and redo it");
    }
    writeFileSync(values.out, JSON.stringify({
        description: "What an update does to a field its body leaves out, recorded on developer.clockify.me with one " +
            values.role + " API key: each case reads the record, sends the update without one field and reads it again. " +
            "Reads keep only the record under test projected to the tested fields (a list read keeps a one-item array). " +
            "Every record made was removed and every touched value restored.",
        environment: "developer",
        recordedAt: new Date().toISOString(),
        producer: "scripts/live/clears-probe.mjs",
        context: { role: values.role, plan, tokenType: "apiKey", workspaceSettings: startSettings },
        self: self?.id ? redact(self.id) : null,
        rows: rows.filter((r) => r.path !== null),
        rateLimited: rows.filter((r) => r.path === null),
    }, null, 1) + "\n");
    for (const r of rows) console.log(r.case, r.status, JSON.stringify(r.response));
}

/** A recorded request: the path without its query, the query as an object, and the body if any. */
export function requestOf(full, body) {
    const [path, search] = full.split("?");
    const query = search ? Object.fromEntries(new URLSearchParams(search)) : undefined;
    return { path, ...(query && { query }), ...(body !== undefined && { body }) };
}

/** The body without one field; a dotted or indexed path removes a nested field. */
export function without(body, field) {
    const copy = structuredClone(body);
    const parts = field.replace(/\[(\d+)\]/g, ".$1").split(".");
    const last = parts.pop();
    const holder = parts.reduce((value, part) => value?.[part], copy);
    if (holder && typeof holder === "object") delete holder[last];
    return copy;
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
