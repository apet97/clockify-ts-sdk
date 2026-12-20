#!/usr/bin/env node
// Companion to clears-probe.mjs for a team manager or a regular member: one update per operation, each leaving out
// one field as the owner batch did, sent with the role's API key on records the owner sets up (a group, a user and a
// time-entry custom field, a project with a task and members, a pending approval request). Only the role's calls are
// recorded (pool measured, feature outcomes): the answer to each omission. The owner reads before and after each
// call, unrecorded, so any update that lands is reported and undone. Every record made is removed.
//
// Usage: CLOCKIFY_DEV_API_KEY=<owner> CLOCKIFY_ROLE_API_KEY=<role> node scripts/live/clears-lower-roles-probe.mjs \
//   --workspace <id> --role team_manager|member --out <file>
import { existsSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { parseArgs } from "node:util";
import { redactor } from "./invoice-units-probe.mjs";
import { refusal } from "./unknowns-probe.mjs";
import { requestOf, settingsSnapshot } from "./clears-probe.mjs";

const BASE = "https://developer.clockify.me/api/v1";
const DEVELOPER_WORKSPACE = "69bda6b317a0c5babe34b4ff";
const SETTINGS_LOCK = `${homedir()}/clockify-platform/mission/runs/R12/settings.lock`;

async function main() {
    const { values } = parseArgs({ options: { workspace: { type: "string" }, role: { type: "string" }, out: { type: "string" } } });
    const ownerKey = process.env.CLOCKIFY_DEV_API_KEY, roleKey = process.env.CLOCKIFY_ROLE_API_KEY;
    if (!ownerKey || !roleKey || values.workspace !== DEVELOPER_WORKSPACE || !["team_manager", "member", "project_manager"].includes(values.role) || !values.out) {
        throw new Error("usage: CLOCKIFY_DEV_API_KEY=… CLOCKIFY_ROLE_API_KEY=… --workspace <developer id> --role team_manager|member|project_manager --out <file>");
    }
    const ws = values.workspace;
    const redact = redactor(ws);
    redact(ws);
    const keys = { owner: ownerKey, role: roleKey };
    async function send(who, method, path, body) {
        if (method !== "GET") while (existsSync(SETTINGS_LOCK)) await new Promise((r) => setTimeout(r, 5000));
        for (let wait = 1000; ; wait = Math.min(wait * 2, 10_000)) {
            const response = await fetch(`${BASE}/workspaces/${ws}${path}`, { method,
                headers: { "X-Api-Key": keys[who], "Content-Type": "application/json" }, body: body && JSON.stringify(body) });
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
    const owner = (method, path, body) => send("owner", method, path, body);
    const rows = [];
    const landed = [];
    // One recorded omission by the role; the owner's unrecorded reads around it tell whether it landed.
    async function omit(operationId, method, template, path, body, field, readPath, undo) {
        const before = readPath && (await owner("GET", readPath)).data;
        const { status, data } = await send("role", method, path, body);
        rows.push(redact({ case: `${values.role}.omit.${field}`, operationId, method, path: "/workspaces/{workspaceId}" + template, status,
            request: requestOf(`/workspaces/${ws}${path}`, body), response: status >= 300 ? refusal(data) : null, entity: { omitted: field } }));
        const after = readPath && (await owner("GET", readPath)).data;
        if (status < 300) {
            landed.push(`${operationId} ${status}${JSON.stringify(before) === JSON.stringify(after) ? " (no change read)" : " (changed)"}`);
            if (undo) await undo(before);
        }
    }

    while (existsSync(SETTINGS_LOCK)) await new Promise((r) => setTimeout(r, 5000));
    const info = (await owner("GET", "")).data;
    if (info?.id !== ws) throw new Error("The key does not open the named workspace");
    const plan = String(info.featureSubscriptionType).split("_")[0];
    const startSettings = redact(settingsSnapshot(info));
    const self = (await fetch(`${BASE}/user`, { headers: { "X-Api-Key": roleKey } }).then((r) => r.json())).id;
    const users = (await owner("GET", "/users?page-size=200")).data;
    const george = users.find((u) => u.name === "George Regular")?.id;
    if (!self || !george) throw new Error("The test users are missing");
    const mark = `zz-measure-clears-${values.role.replace("_", "-")}-${Date.now().toString(36)}`;
    const made = {};
    const since = "2020-01-01T00:00:00Z";
    try {
        made.group = (await owner("POST", "/user-groups", { name: mark })).data?.id;
        made.userField = (await owner("POST", "/custom-fields", { name: mark, type: "TXT", entityType: "USER", status: "VISIBLE",
            description: "zz-description" })).data?.id;
        made.entryField = (await owner("POST", "/custom-fields", { name: mark + "-p", type: "TXT", entityType: "TIMEENTRY", status: "INVISIBLE" })).data?.id;
        made.project = (await owner("POST", "/projects", { name: mark, isPublic: false, billable: true })).data?.id;
        if (!made.group || !made.userField || !made.entryField || !made.project) throw new Error("owner setup failed");
        const pp = `/projects/${made.project}`;
        await owner("PATCH", `${pp}/memberships`, { memberships: [{ userId: george, hourlyRate: { amount: 7700 }, costRate: { amount: 3300 } }, { userId: self }] });
        await owner("PATCH", `${pp}/estimate`, { timeEstimate: { estimate: "PT10H", type: "MANUAL", active: true, resetOption: "MONTHLY", includeNonBillable: false } });
        await owner("PATCH", `${pp}/custom-fields/${made.entryField}`, { defaultValue: "zz-default", status: "VISIBLE" });
        await owner("PATCH", `${pp}/template`, { isTemplate: true });
        made.task = (await owner("POST", `${pp}/tasks`, { name: mark })).data?.id;
        const profile = (await owner("GET", `/member-profile/${self}`)).data ?? {};
        const pending = (await owner("GET", "/approval-requests?status=PENDING&page-size=50")).data;
        const approvalId = pending?.[0]?.approvalRequest?.id;

        // The role's own profile, sent with its current values except weekStart; a landed write changes nothing.
        await omit("updateMemberProfile", "PATCH", "/member-profile/{userId}", `/member-profile/${self}`,
            { workCapacity: profile.workCapacity ?? "PT8H", workingDays: profile.workingDays ?? ["MONDAY"] }, "weekStart", `/member-profile/${self}`,
            async (before) => { if (before) await owner("PATCH", `/member-profile/${self}`, { workCapacity: before.workCapacity, workingDays: before.workingDays }); });
        await omit("updateUserStatus", "PUT", "/users/{userId}", `/users/${george}`, {}, "status");
        await omit("updateUserCustomFieldValue", "PUT", "/users/{userId}/custom-field/{customFieldId}/value",
            `/users/${self}/custom-field/${made.userField}/value`, {}, "value");
        await omit("updateUserHourlyRate", "PUT", "/users/{userId}/hourly-rate", `/users/${george}/hourly-rate`, { since }, "amount");
        await omit("updateUserCostRate", "PUT", "/users/{userId}/cost-rate", `/users/${george}/cost-rate`, { since }, "amount");
        await omit("updateGroup", "PUT", "/user-groups/{groupId}", `/user-groups/${made.group}`, {}, "name");
        await omit("updateWorkspaceCustomField", "PUT", "/custom-fields/{customFieldId}", `/custom-fields/${made.userField}`,
            { name: mark, type: "TXT", status: "VISIBLE" }, "description", "/custom-fields?entity-type=USER");
        await omit("updateProjectCustomField", "PATCH", "/projects/{projectId}/custom-fields/{customFieldId}",
            `${pp}/custom-fields/${made.entryField}`, { status: "VISIBLE" }, "defaultValue");
        if (approvalId) {
            await omit("updateApprovalRequest", "PATCH", "/approval-requests/{approvalRequestId}", `/approval-requests/${approvalId}`, {}, "state",
                "/approval-requests?status=PENDING&page-size=50");
        }
        await omit("updateProjectEstimate", "PATCH", "/projects/{projectId}/estimate", `${pp}/estimate`,
            { timeEstimate: { estimate: "PT10H", type: "MANUAL", active: true, includeNonBillable: false } }, "timeEstimate.resetOption", pp);
        await omit("updateProjectMemberships", "PATCH", "/projects/{projectId}/memberships", `${pp}/memberships`,
            { memberships: [{ userId: george, hourlyRate: { amount: 7700 } }, { userId: self }] }, "memberships[0].costRate", pp);
        await omit("updateProjectUserHourlyRate", "PUT", "/projects/{projectId}/users/{userId}/hourly-rate", `${pp}/users/${george}/hourly-rate`, { since }, "amount");
        await omit("updateProjectUserCostRate", "PUT", "/projects/{projectId}/users/{userId}/cost-rate", `${pp}/users/${george}/cost-rate`, { since }, "amount");
        if (made.task) {
            await omit("updateTaskBillableRate", "PUT", "/projects/{projectId}/tasks/{taskId}/hourly-rate", `${pp}/tasks/${made.task}/hourly-rate`, { since }, "amount");
            await omit("updateTaskCostRate", "PUT", "/projects/{projectId}/tasks/{taskId}/cost-rate", `${pp}/tasks/${made.task}/cost-rate`, { since }, "amount");
        }
        await omit("updateProjectTemplate", "PATCH", "/projects/{projectId}/template", `${pp}/template`, {}, "isTemplate", pp);
    } finally {
        const gone = [];
        if (made.project) {
            await owner("PUT", `/projects/${made.project}`, { archived: true });
            gone.push(await owner("DELETE", `/projects/${made.project}`));
        }
        for (const id of [made.entryField, made.userField].filter(Boolean)) gone.push(await owner("DELETE", `/custom-fields/${id}`));
        if (made.group) gone.push(await owner("DELETE", `/user-groups/${made.group}`));
        const left = gone.filter((g) => g.status >= 300).map((g) => g.status);
        console.log(left.length ? "cleanup INCOMPLETE: " + left.join(", ") : "cleanup complete.");
    }
    const endSettings = redact(settingsSnapshot((await owner("GET", "")).data));
    if (JSON.stringify(endSettings) !== JSON.stringify(startSettings)) throw new Error("Workspace settings changed during the batch; discard and redo it");
    writeFileSync(values.out, JSON.stringify({
        description: "Answers to updates that leave one field out, sent with a " + values.role + " API key on developer.clockify.me, " +
            "one per operation, on records the owner set up and removed (owner calls not recorded).",
        environment: "developer",
        recordedAt: new Date().toISOString(),
        producer: "scripts/live/clears-lower-roles-probe.mjs",
        context: { role: values.role, plan, tokenType: "apiKey", workspaceSettings: startSettings },
        landed,
        rows,
    }, null, 1) + "\n");
    for (const r of rows) console.log(r.operationId, r.status, JSON.stringify(r.response));
    console.log("landed:", landed.join("; ") || "none");
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
