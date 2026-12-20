#!/usr/bin/env node
// Companion to clears-probe.mjs. (1) Repeats the project estimate, template and membership omissions with a project
// manager's API key on a temporary project the owner makes and grants that manager; only the manager's calls are
// recorded. (2) Sends an approval-request status update without its state, with the owner key, on a pending request,
// reading it before and after. Developer workspace; every record made is removed and the role grant goes with it.
//
// Usage: CLOCKIFY_DEV_API_KEY=<owner> CLOCKIFY_ROLE_API_KEY=<project manager> node scripts/live/clears-roles-probe.mjs \
//   --workspace <id> --out-role <file> --out-owner <file>
import { existsSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { parseArgs } from "node:util";
import { redactor } from "./invoice-units-probe.mjs";
import { refusal } from "./unknowns-probe.mjs";
import { pick, requestOf, settingsSnapshot, without } from "./clears-probe.mjs";

const BASE = "https://developer.clockify.me/api/v1";
const DEVELOPER_WORKSPACE = "69bda6b317a0c5babe34b4ff";
const SETTINGS_LOCK = `${homedir()}/clockify-platform/mission/runs/R12/settings.lock`;

async function main() {
    const { values } = parseArgs({ options: { workspace: { type: "string" }, "out-role": { type: "string" }, "out-owner": { type: "string" } } });
    const ownerKey = process.env.CLOCKIFY_DEV_API_KEY, roleKey = process.env.CLOCKIFY_ROLE_API_KEY;
    if (!ownerKey || !roleKey || values.workspace !== DEVELOPER_WORKSPACE || !values["out-role"] || !values["out-owner"]) {
        throw new Error("usage: CLOCKIFY_DEV_API_KEY=… CLOCKIFY_ROLE_API_KEY=… --workspace <developer id> --out-role <file> --out-owner <file>");
    }
    const ws = values.workspace;
    const redact = redactor(ws);
    redact(ws);
    const keys = { owner: ownerKey, project_manager: roleKey };
    async function send(role, method, path, body) {
        if (method !== "GET") while (existsSync(SETTINGS_LOCK)) await new Promise((r) => setTimeout(r, 5000));
        for (let wait = 1000; ; wait = Math.min(wait * 2, 10_000)) {
            const response = await fetch(`${BASE}/workspaces/${ws}${path}`, { method,
                headers: { "X-Api-Key": keys[role], "Content-Type": "application/json" }, body: body && JSON.stringify(body) });
            const text = await response.text();
            let data = null;
            try { data = text ? JSON.parse(text) : null; } catch { data = null; }
            if (response.status === 429) {
                console.log("429", path, JSON.stringify(Object.fromEntries(response.headers)), text.slice(0, 300));
                const after = Number(response.headers.get("retry-after"));
                await new Promise((r) => setTimeout(r, after > 0 ? after * 1000 : wait));
                continue;
            }
            return { status: response.status, data };
        }
    }
    const rows = { owner: [], project_manager: [] };
    async function call(role, name, operationId, method, template, path, body, { project, item, entity, readAs } = {}) {
        const { status, data } = await send(role, method, path, body);
        let kept;
        if (status >= 300) kept = refusal(data);
        else {
            const record = item ? [].concat(item(data) ?? []) : data;
            kept = project ? (Array.isArray(record) ? record.map(project) : project(record)) : (data?.id ? { id: data.id } : null);
        }
        rows[role].push(redact({ case: name, operationId, method, path: "/workspaces/{workspaceId}" + template, status,
            request: requestOf(`/workspaces/${ws}${path}`, body), response: kept, ...(entity && { entity }), ...(readAs && { readAs }) }));
        return { status, data };
    }
    async function omitEach(role, label, write, read, full, fields, readAs = {}) {
        for (const field of fields) {
            const restore = await call(role, `${label}.restore.${field}`, write.op, write.method, write.template, write.path, full);
            if (restore.status >= 300) {
                console.log(`${label}: the full update answered ${restore.status} ${JSON.stringify(restore.data)}; skipped`);
                return;
            }
            await call(role, `${label}.before.${field}`, read.op, "GET", read.template, read.path, undefined, read);
            await call(role, `${label}.omit.${field}`, write.op, write.method, write.template, write.path, without(full, field),
                { entity: { omitted: field }, readAs: readAs[field] ?? field });
            await call(role, `${label}.after.${field}`, read.op, "GET", read.template, read.path, undefined, read);
        }
    }

    while (existsSync(SETTINGS_LOCK)) await new Promise((r) => setTimeout(r, 5000));
    const info = (await send("owner", "GET", "")).data;
    if (info?.id !== ws) throw new Error("The key does not open the named workspace");
    const plan = String(info.featureSubscriptionType).split("_")[0];
    const startSettings = redact(settingsSnapshot(info));
    const manager = (await fetch(`${BASE}/user`, { headers: { "X-Api-Key": roleKey } }).then((r) => r.json())).id;
    const users = (await send("owner", "GET", "/users?page-size=200")).data;
    const userId = users.find((u) => u.name === "George Regular")?.id;
    if (!manager || !userId) throw new Error("The test users are missing");
    const mark = `zz-measure-clears-pm-${Date.now().toString(36)}`;
    let projectId;
    try {
        // Owner setup, not recorded: a private project with the manager and the target member, managed by the manager.
        const project = await send("owner", "POST", "/projects", { name: mark, isPublic: false, billable: true });
        if (project.status !== 201) throw new Error("project create answered " + project.status);
        projectId = project.data.id;
        const added = await send("owner", "PATCH", `/projects/${projectId}/memberships`, { memberships: [{ userId: manager }, { userId }] });
        const granted = await send("owner", "POST", `/users/${manager}/roles`, { role: "PROJECT_MANAGER", entityId: projectId });
        console.log("setup", added.status, granted.status);
        const pp = `/projects/${projectId}`;
        const projectRead = (fields) => ({ op: "getProjectById", template: "/projects/{projectId}", path: pp, project: (p) => pick(p, fields) });
        const role = "project_manager";
        await omitEach(role, "estimate",
            { op: "updateProjectEstimate", method: "PATCH", template: "/projects/{projectId}/estimate", path: `${pp}/estimate` },
            projectRead(["timeEstimate", "budgetEstimate"]),
            { timeEstimate: { estimate: "PT10H", type: "MANUAL", active: true, resetOption: "MONTHLY", includeNonBillable: false },
                budgetEstimate: { estimate: 100000, type: "MANUAL", active: false, resetOption: "MONTHLY", includeExpenses: true } },
            ["timeEstimate", "timeEstimate.resetOption", "timeEstimate.includeNonBillable"], { timeEstimate: "timeEstimate.active" });
        await omitEach(role, "estimate-nonbillable-true",
            { op: "updateProjectEstimate", method: "PATCH", template: "/projects/{projectId}/estimate", path: `${pp}/estimate` },
            projectRead(["timeEstimate", "budgetEstimate"]),
            { timeEstimate: { estimate: "PT10H", type: "MANUAL", active: true, resetOption: "MONTHLY", includeNonBillable: true },
                budgetEstimate: { estimate: 100000, type: "MANUAL", active: false, resetOption: "MONTHLY", includeExpenses: true } },
            ["timeEstimate.includeNonBillable"]);
        await omitEach(role, "template",
            { op: "updateProjectTemplate", method: "PATCH", template: "/projects/{projectId}/template", path: `${pp}/template` },
            projectRead(["template"]), { isTemplate: true }, ["isTemplate"], { isTemplate: "template" });
        const membershipRead = { op: "getProjectById", template: "/projects/{projectId}", path: pp,
            project: (p) => ({ memberships: (p?.memberships ?? []).filter((m) => m.userId === userId).map((m) => pick(m, ["userId", "hourlyRate", "costRate"])) }) };
        await omitEach(role, "memberships",
            { op: "updateProjectMemberships", method: "PATCH", template: "/projects/{projectId}/memberships", path: `${pp}/memberships` },
            membershipRead, { memberships: [{ userId: manager }, { userId, hourlyRate: { amount: 7700 }, costRate: { amount: 3300 } }] },
            ["memberships[1].hourlyRate", "memberships[1].costRate"],
            { "memberships[1].hourlyRate": "memberships[0].hourlyRate", "memberships[1].costRate": "memberships[0].costRate" });

        // Approval request status without state, owner key, on a pending request; a refusal changes nothing.
        const pendingRead = { op: "getApprovalRequests", template: "/approval-requests", path: "/approval-requests?status=PENDING&page-size=50" };
        const pending = (await send("owner", "GET", pendingRead.path)).data;
        const requestId = pending?.[0]?.approvalRequest?.id;
        if (requestId) {
            const read = { ...pendingRead, item: (d) => d?.find((r) => r.approvalRequest?.id === requestId),
                project: (r) => ({ status: pick(r.approvalRequest?.status, ["state", "note"]) }) };
            await call("owner", "approval.before.state", read.op, "GET", read.template, read.path, undefined, read);
            await call("owner", "approval.omit.state", "updateApprovalRequest", "PATCH", "/approval-requests/{approvalRequestId}",
                `/approval-requests/${requestId}`, {}, { entity: { omitted: "state" }, readAs: "status.state" });
            await call("owner", "approval.after.state", read.op, "GET", read.template, read.path, undefined, read);
        }
    } finally {
        if (projectId) {
            await send("owner", "DELETE", `/users/${manager}/roles`, { role: "PROJECT_MANAGER", entityId: projectId });
            await send("owner", "PUT", `/projects/${projectId}`, { archived: true });
            const gone = await send("owner", "DELETE", `/projects/${projectId}`);
            console.log(gone.status < 300 ? "cleanup complete." : "cleanup INCOMPLETE: " + gone.status);
        }
    }
    const endSettings = redact(settingsSnapshot((await send("owner", "GET", "")).data));
    if (JSON.stringify(endSettings) !== JSON.stringify(startSettings)) throw new Error("Workspace settings changed during the batch; discard and redo it");
    for (const [role, out] of [["project_manager", values["out-role"]], ["owner", values["out-owner"]]]) {
        writeFileSync(out, JSON.stringify({
            description: role === "owner"
                ? "An approval-request status update without its state, on a pending request, read before and after, recorded on " +
                  "developer.clockify.me with the owner API key. Reads keep only that request's status (a one-item array)."
                : "Project estimate, template and membership updates that leave one field out, sent by a project manager of a " +
                  "temporary project on developer.clockify.me, each read before and after. Reads keep only the tested fields. " +
                  "The owner made and removed the project and the grant; those calls are not recorded.",
            environment: "developer",
            recordedAt: new Date().toISOString(),
            producer: "scripts/live/clears-roles-probe.mjs",
            context: { role, plan, tokenType: "apiKey", workspaceSettings: startSettings },
            rows: rows[role],
        }, null, 1) + "\n");
    }
    for (const role of Object.keys(rows)) for (const r of rows[role]) if (!r.case.includes(".restore.")) console.log(role, r.case, r.status, JSON.stringify(r.response));
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
