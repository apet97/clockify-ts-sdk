#!/usr/bin/env node
// Measures how Clockify answers a GET of one record whose ID is malformed (not a 24-character hexadecimal ID), next to
// a well-formed ID that names no record, for the records add-ons read: project, task, client, tag and time entry.
// Developer workspace, one owner API key. One synthetic project holds the task reads; it is removed again.
//
// Usage: CLOCKIFY_DEV_API_KEY=… node scripts/live/unknown-ids-malformed-probe.mjs --workspace <id> --out <file>
// The key is read from the environment only and never written.
import { writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { redactor } from "./invoice-units-probe.mjs";
import { MISSING, refusal } from "./unknowns-probe.mjs";

const BASE = "https://developer.clockify.me/api/v1";
const ALLOWED = new Set(["69bda6b317a0c5babe34b4ff", "6b1dfdbdb943e372855a918b"]);
// Two malformed shapes (a short word, and 24 characters that are not hexadecimal), shared with the model checks.
import { malformedIds as MALFORMED } from "../model/recorded-path.mjs";

async function main() {
    const { values } = parseArgs({ options: { workspace: { type: "string" }, out: { type: "string" } } });
    const key = process.env.CLOCKIFY_DEV_API_KEY;
    if (!key || !values.workspace || !values.out) throw new Error("usage: CLOCKIFY_DEV_API_KEY=… --workspace <id> --out <file>");
    const ws = values.workspace;
    if (!ALLOWED.has(ws)) throw new Error("Not a test workspace");
    const redact = redactor(ws);
    redact(ws);
    const headers = { "X-Api-Key": key, "Content-Type": "application/json" };
    const info = await fetch(`${BASE}/workspaces/${ws}`, { headers }).then((r) => r.json());
    if (info?.id !== ws) throw new Error("The key does not open the named workspace");
    const plan = String(info.featureSubscriptionType).split("_")[0];
    const rows = [];
    async function call(name, operationId, method, template, path, body, entity) {
        const response = await fetch(`${BASE}/workspaces/${ws}${path}`, { method, headers, body: body && JSON.stringify(body) });
        const text = await response.text();
        let data = null;
        try { data = text ? JSON.parse(text) : null; } catch { data = null; }
        rows.push(redact({ case: name, operationId, method, path: "/workspaces/{workspaceId}" + template, status: response.status,
            request: { path: `/workspaces/${ws}${path}`, ...(body && { body }) },
            response: response.status < 300 ? (data?.id ? { id: data.id } : null) : refusal(data) ?? (text ? { text: text.slice(0, 200) } : null),
            ...(entity && { entity }) }));
        await new Promise((r) => setTimeout(r, 200));
        return { status: response.status, data };
    }
    const tag = "zz-malformed-" + Date.now().toString(36);
    let project;
    try {
        const made = await call("project", "createProject", "POST", "/projects", "/projects", { name: tag, isPublic: false });
        if (made.status !== 201) throw new Error("project create answered " + made.status);
        project = made.data.id;
        const reads = [
            ["project", "getProjectById", "/projects/{projectId}", (id) => `/projects/${id}`],
            ["project-tasks", "findTasksOnProject", "/projects/{projectId}/tasks", (id) => `/projects/${id}/tasks`],
            ["task", "getTaskById", "/projects/{projectId}/tasks/{taskId}", (id) => `/projects/${project}/tasks/${id}`],
            ["client", "getWorkspacesWorkspaceIdClientsClientId", "/clients/{clientId}", (id) => `/clients/${id}`],
            ["tag", "getWorkspacesWorkspaceIdTagsTagId", "/tags/{tagId}", (id) => `/tags/${id}`],
            ["entry", "getWorkspacesWorkspaceIdTimeEntriesTimeEntryId", "/time-entries/{timeEntryId}", (id) => `/time-entries/${id}`],
        ];
        for (const [kind, operationId, template, path] of reads) {
            await call(`missing.${kind}`, operationId, "GET", template, path(MISSING), undefined, { missingId: true });
            for (const [i, id] of MALFORMED.entries())
                await call(`malformed.${i}.${kind}`, operationId, "GET", template, path(id), undefined, { malformedId: true });
        }
    } finally {
        if (project) {
            await call("cleanup.project-archive", "updateProject", "PUT", "/projects/{projectId}", `/projects/${project}`, { archived: true });
            const gone = await call("cleanup.project", "deleteProject", "DELETE", "/projects/{projectId}", `/projects/${project}`);
            console.log(gone.status < 300 ? "cleanup complete." : "cleanup INCOMPLETE: " + gone.status);
        }
    }
    writeFileSync(values.out, JSON.stringify({
        description: "Answers to a GET of one project, task, client, tag or time entry by a malformed ID (a short word, and 24 " +
            "non-hexadecimal characters) and by a well-formed 24-character hexadecimal ID that names no record, recorded on " +
            "developer.clockify.me with one owner API key. The project created for the task reads was removed.",
        environment: "developer",
        recordedAt: new Date().toISOString(),
        producer: "scripts/live/unknown-ids-malformed-probe.mjs",
        context: { role: "owner", plan, tokenType: "apiKey" },
        rows,
    }, null, 1) + "\n");
    for (const r of rows) console.log(r.case, r.status, JSON.stringify(r.response));
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
