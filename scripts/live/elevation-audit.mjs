// One non-owner request per run. A dedicated-host 401 halts the shared
// transport, so finish and verify cleanup before contacting that host.
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual as equal } from "node:util";

import { confirmSettings, failRun, runElevation } from "./elevation.mjs";

const roles = { member: null, team_manager: "TEAM_MANAGER", project_manager: "PROJECT_MANAGER" };
const audit = "auditLogReport.search";
const workspace = "workspaces.get";
const root = "https://api.clockify.me/api/v1/workspaces/";
const auditRoot = "https://auditlog-api.api.clockify.me/v1/workspaces/";
const id = (value) => typeof value === "string" && /^[a-f0-9]{24}$/.test(value);
const interval = { start: "2026-11-12T10:00:00Z", end: "2026-11-12T10:01:00Z" };
const routes = {
    [workspace]: ["GET", ""],
    "webhooks.list": ["GET", "/webhooks"],
    "users.list": ["GET", "/users"],
    "customFields.listForWorkspace": ["GET", "/custom-fields"],
    "timeEntries.create": ["POST", "/time-entries"],
    "timeEntries.get": ["GET", "/time-entries/{timeEntryId}"],
    "timeEntries.delete": ["DELETE", "/time-entries/{timeEntryId}"],
    "timeEntries.listForUser": ["GET", "/user/{userId}/time-entries"],
    [audit]: ["POST", "/audit-log"],
};

function filter(userId) {
    return {
        actions: ["CREATE_TAG"], authors: { contains: "CONTAINS", authorIds: [userId] },
        start: "2026-11-08T00:00:00Z", end: "2026-11-14T23:59:59.999Z", "page-size": 5,
    };
}

function sameMinute(entry, workspaceId, description) {
    return entry?.workspaceId === workspaceId && entry.description === description && id(entry.id) && id(entry.userId) &&
        entry.isLocked === false && !entry.approvalRequestId && !entry.projectId && !entry.taskId && !entry.tagIds?.length &&
        Date.parse(entry.timeInterval?.start) === Date.parse(interval.start) &&
        Date.parse(entry.timeInterval?.end) === Date.parse(interval.end);
}

export function createAuditProbe(role) {
    if (typeof role !== "string" || !Object.hasOwn(roles, role)) throw new Error("invalid_audit_role");
    let workspaceId;
    let pending = { role: "owner", name: workspace, method: "GET", initial: true };
    let started = false;

    function beforeRequest({ role: sender, op, url, dataSent }) {
        const expected = pending;
        pending = undefined;
        if (!expected || expected.role !== sender || expected.name !== op.name || expected.method !== op.method ||
            !equal(expected.body, dataSent)) throw new Error("unexpected_audit_request");
        if (expected.initial) {
            workspaceId = url.pathname.split("/").at(-1);
            if (!id(workspaceId) || url.href !== root + workspaceId) throw new Error("invalid_audit_workspace");
        } else {
            url.searchParams.sort();
            if (url.href !== expected.url) throw new Error("unexpected_audit_target");
        }
    }

    async function execute(ctx) {
        const { clients, calls, last, mark, prefix } = ctx;
        const settings = ctx.workspace.workspaceSettings;
        if (started || pending || !id(workspaceId) || workspaceId !== ctx.workspaceId || workspaceId !== ctx.workspace.id ||
            ctx.workspace.featureSubscriptionType !== "TRIAL" || !/^zz-sdk-test-\d{17}-$/.test(prefix) ||
            settings?.lockTimeEntries !== null || settings.automaticLock !== null ||
            ["forceProjects", "forceTasks", "forceDescription", "forceTags"].some((k) => settings[k] !== false)) {
            throw new Error("invalid_audit_scope");
        }
        started = true;
        async function send(name, input = {}) {
            const sender = name === "timeEntries.create" || name === audit ? role : "owner";
            const [method, suffix] = routes[name];
            const fields = { ...input };
            const path = suffix.replace(/\{(\w+)\}/g, (_, key) => {
                const value = fields[key];
                if (!id(value)) throw new Error("invalid_audit_target");
                delete fields[key];
                return value;
            });
            const url = new URL((name === audit ? auditRoot : root) + workspaceId + path);
            if (method !== "POST") for (const [key, value] of Object.entries(fields)) url.searchParams.set(key, String(value));
            url.searchParams.sort();
            pending = { role: sender, name, method, url: url.href, body: method === "POST" ? structuredClone(fields) : undefined };
            const [resource, operation] = name.split(".");
            const before = calls();
            try {
                let result;
                let status = name === "timeEntries.create" ? 201 : name === "timeEntries.delete" ? 204 : 200;
                try {
                    result = await clients[sender].workspace(workspaceId)[resource][operation](input);
                } catch (error) {
                    if (name !== audit) throw error;
                    if (error?.statusCode !== 403) {
                        const failure = new Error("audit_request_failed");
                        if (Number.isSafeInteger(error?.statusCode)) failure.statusCode = error.statusCode;
                        throw failure;
                    }
                    status = 403;
                }
                if (pending || calls() !== before + 1 || last().role !== sender || last().status !== status) {
                    throw new Error("unconfirmed_audit_request");
                }
                return result;
            } finally {
                pending = undefined;
            }
        }

        async function stable() {
            mark("audit-settings");
            confirmSettings(ctx, await send(workspace));
        }
        async function roster() {
            mark("audit-roster");
            const users = await send("users.list", { "include-roles": true, "page-size": 200 });
            if (!Array.isArray(users) || users.length >= 200 || last().lastPage === false ||
                users.some((u) => !id(u?.id) || u.id === workspaceId) || new Set(users.map((u) => u.id)).size !== users.length) {
                throw new Error("invalid_audit_roster");
            }
            return users;
        }
        const matches = (u) => u.status === "ACTIVE" && Array.isArray(u.roles) &&
            (role === "member" ? !u.roles.length : u.roles.length === 1 && u.roles[0]?.role === roles[role]);
        const users = await roster();
        if (!users.some(matches)) throw new Error("missing_audit_role");
        mark("audit-fields");
        const fields = await send("customFields.listForWorkspace", { "entity-type": ["TIMEENTRY"], page: 1, "page-size": 200 });
        if (!Array.isArray(fields) || fields.length >= 200 || last().lastPage === false ||
            fields.some((f) => f?.workspaceId !== workspaceId || f.entityType !== "TIMEENTRY" || f.required !== false)) {
            throw new Error("unexpected_audit_fields");
        }
        await stable();
        mark("audit-listeners");
        const hooks = await send("webhooks.list");
        if (hooks?.workspaceWebhookCount !== 0 || !equal(hooks.webhooks, [])) throw new Error("unexpected_audit_listener");

        // The roster alone is ambiguous. Use the role's own verified minute,
        // then remove only that exact entry even if its actor has the wrong role.
        const description = prefix + "audit-" + role.replace("_", "-");
        mark("audit-identity");
        const created = await send("timeEntries.create", { ...interval, description });
        if (!sameMinute(created, workspaceId, description) || created.id === workspaceId ||
            users.some((u) => u.id === created.id) || !users.some((u) => u.id === created.userId)) {
            throw new Error("unverified_audit_identity");
        }
        const { userId, id: timeEntryId } = created;
        const synthetic = last().response?.userId;
        mark("audit-cleanup");
        const current = await send("timeEntries.get", { timeEntryId });
        if (!sameMinute(current, workspaceId, description) || current.id !== timeEntryId || current.userId !== userId) {
            throw new Error("changed_audit_entry");
        }
        await send("timeEntries.delete", { timeEntryId });
        const remaining = await send("timeEntries.listForUser", { userId, description, "page-size": 2 });
        if (!equal(remaining, []) || last().lastPage === false) throw new Error("audit_cleanup_failed");
        const actor = (u) => u.id === userId && matches(u);
        if (!users.some(actor) || !(await roster()).some(actor) ||
            !/^0{20}\d{4}$/.test(synthetic) || synthetic === userId || synthetic !== ctx.project(userId)) {
            throw new Error("unconfirmed_audit_actor");
        }
        await stable();
        const body = filter(userId);
        mark("audit-attempt", { entity: { subject: "self" } });
        const before = calls();
        let data;
        try {
            data = await send(audit, body);
        } finally {
            // The cassette is written on errors too. Retain only the verified
            // request with its synthetic actor and the HTTP status.
            if (calls() > before) {
                last().response = null;
                last().request.body = filter(synthetic);
            }
        }
        const row = last();
        if (row.operationId !== "searchAuditLogs") throw new Error("unexpected_audit_operation");
        if (row.status === 200) {
            if (!Array.isArray(data) || data.length > body["page-size"] || data.some((item) =>
                item?.workspaceId !== workspaceId || item.userId !== userId || item.action !== "CREATE_TAG" ||
                !(Date.parse(item.timestamp) >= Date.parse(body.start) && Date.parse(item.timestamp) <= Date.parse(body.end)))) {
                throw new Error("unverified_audit_result");
            }
            if (!data.length) row.response = [];
            row.observed = data.length ? "audit-content-discarded" : "empty-audit-log";
        }
        await stable();
        row.case = "probe";
        return { status: row.status };
    }
    return { execute, beforeRequest };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    try {
        if (process.argv.length !== 3) throw new Error("invalid_audit_arguments");
        const role = process.argv[2];
        const { execute, beforeRequest } = createAuditProbe(role);
        await runElevation("capabilities", "audit-" + role.replace("_", "-"), execute, { beforeRequest });
    } catch (error) {
        failRun(error);
    }
}
