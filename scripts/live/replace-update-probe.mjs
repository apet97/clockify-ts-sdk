#!/usr/bin/env node
// Measures how Clockify answers a PUT update of a tag, client, task or time entry whose body omits the field the
// replace needs (name, or start for a time entry), next to the same PUT with the field. Tags also get an empty name
// and a read-back after the refusal. Developer workspace, one owner API key; every record it makes is removed again.
//
// Usage: CLOCKIFY_DEV_API_KEY=… node scripts/live/replace-update-probe.mjs --workspace <id> --out <file>
// The key is read from the environment only and never written.
import { writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { redactor } from "./invoice-units-probe.mjs";
import { refusal } from "./unknowns-probe.mjs";

const BASE = "https://developer.clockify.me/api/v1";
const DEVELOPER_WORKSPACE = "69bda6b317a0c5babe34b4ff";

async function main() {
    const { values } = parseArgs({ options: { workspace: { type: "string" }, out: { type: "string" } } });
    const key = process.env.CLOCKIFY_DEV_API_KEY;
    if (!key || !values.workspace || !values.out) throw new Error("usage: CLOCKIFY_DEV_API_KEY=… --workspace <id> --out <file>");
    const ws = values.workspace;
    if (ws !== DEVELOPER_WORKSPACE) throw new Error("Not the developer workspace");
    const redact = redactor(ws);
    redact(ws);
    const headers = { "X-Api-Key": key, "Content-Type": "application/json" };
    const info = await fetch(`${BASE}/workspaces/${ws}`, { headers }).then((r) => r.json());
    if (info?.id !== ws) throw new Error("The key does not open the named workspace");
    const plan = String(info.featureSubscriptionType).split("_")[0];
    const rows = [];
    async function call(name, operationId, method, template, path, body, entity) {
        if (method !== "GET" && ws !== DEVELOPER_WORKSPACE) throw new Error("Refusing a write outside the developer workspace");
        const response = await fetch(`${BASE}/workspaces/${ws}${path}`, { method, headers, body: body && JSON.stringify(body) });
        const text = await response.text();
        let data = null;
        try { data = text ? JSON.parse(text) : null; } catch { data = null; }
        const kept = response.status < 300
            ? (data?.id ? { id: data.id, ...(typeof data.archived === "boolean" && { archived: data.archived }) } : null)
            : refusal(data) ?? (text ? { text: text.slice(0, 200) } : null);
        rows.push(redact({ case: name, operationId, method, path: "/workspaces/{workspaceId}" + template, status: response.status,
            request: { path: `/workspaces/${ws}${path}`, ...(body && { body }) }, response: kept, ...(entity && { entity }) }));
        await new Promise((r) => setTimeout(r, 200));
        return { status: response.status, data };
    }
    const mark = "zz-replace-" + Date.now().toString(36);
    const made = {};
    try {
        // Tag: omitted name, empty name, read-back, then the full replace.
        const tag = await call("tag", "postWorkspacesWorkspaceIdTags", "POST", "/tags", "/tags", { name: mark });
        if (tag.status !== 201) throw new Error("tag create answered " + tag.status);
        made.tag = tag.data.id;
        const tagPath = `/tags/${made.tag}`, tagTemplate = "/tags/{tagId}", tagOp = "putWorkspacesWorkspaceIdTagsTagId";
        await call("omitted.tag", tagOp, "PUT", tagTemplate, tagPath, { archived: true }, { omitted: "name" });
        await call("empty.tag", tagOp, "PUT", tagTemplate, tagPath, { name: "", archived: true });
        await call("readback.tag", "getWorkspacesWorkspaceIdTagsTagId", "GET", tagTemplate, tagPath);
        await call("full.tag", tagOp, "PUT", tagTemplate, tagPath, { name: mark, archived: true });

        // Client: omitted name, then the full replace.
        const client = await call("client", "postWorkspacesWorkspaceIdClients", "POST", "/clients", "/clients", { name: mark });
        if (client.status !== 201) throw new Error("client create answered " + client.status);
        made.client = client.data.id;
        const clientPath = `/clients/${made.client}`, clientTemplate = "/clients/{clientId}", clientOp = "putWorkspacesWorkspaceIdClientsClientId";
        await call("omitted.client", clientOp, "PUT", clientTemplate, clientPath, { archived: true }, { omitted: "name" });
        await call("full.client", clientOp, "PUT", clientTemplate, clientPath, { name: mark, archived: true });

        // Project (holds the task and entry), task: omitted name, then the full replace.
        const project = await call("project", "createProject", "POST", "/projects", "/projects", { name: mark, isPublic: false });
        if (project.status !== 201) throw new Error("project create answered " + project.status);
        made.project = project.data.id;
        const task = await call("task", "addTaskOnProject", "POST", "/projects/{projectId}/tasks", `/projects/${made.project}/tasks`, { name: mark });
        if (task.status !== 201) throw new Error("task create answered " + task.status);
        made.task = task.data.id;
        const taskPath = `/projects/${made.project}/tasks/${made.task}`, taskTemplate = "/projects/{projectId}/tasks/{taskId}";
        await call("omitted.task", "updateTaskOnProject", "PUT", taskTemplate, taskPath, { status: "DONE" }, { omitted: "name" });
        await call("full.task", "updateTaskOnProject", "PUT", taskTemplate, taskPath, { name: mark, status: "DONE" });

        // Time entry: omitted start, then the full replace.
        const start = "2023-10-12T08:00:00Z", end = "2023-10-12T09:00:00Z";
        const entry = await call("entry", "postWorkspacesWorkspaceIdTimeEntries", "POST", "/time-entries", "/time-entries",
            { start, end, projectId: made.project, description: mark });
        if (entry.status !== 201) throw new Error("entry create answered " + entry.status);
        made.entry = entry.data.id;
        const entryPath = `/time-entries/${made.entry}`, entryTemplate = "/time-entries/{timeEntryId}", entryOp = "putWorkspacesWorkspaceIdTimeEntriesTimeEntryId";
        await call("omitted.entry", entryOp, "PUT", entryTemplate, entryPath, { end, projectId: made.project, description: mark + "-b" }, { omitted: "start" });
        await call("full.entry", entryOp, "PUT", entryTemplate, entryPath, { start, end, projectId: made.project, description: mark + "-c" });
    } finally {
        const gone = [];
        if (made.entry) gone.push(await call("cleanup.entry", "deleteWorkspacesWorkspaceIdTimeEntriesTimeEntryId", "DELETE", "/time-entries/{timeEntryId}", `/time-entries/${made.entry}`));
        if (made.task) gone.push(await call("cleanup.task", "deleteTask", "DELETE", "/projects/{projectId}/tasks/{taskId}", `/projects/${made.project}/tasks/${made.task}`));
        if (made.project) {
            await call("cleanup.project-archive", "updateProject", "PUT", "/projects/{projectId}", `/projects/${made.project}`, { archived: true });
            gone.push(await call("cleanup.project", "deleteProject", "DELETE", "/projects/{projectId}", `/projects/${made.project}`));
        }
        if (made.client) {
            await call("cleanup.client-archive", "putWorkspacesWorkspaceIdClientsClientId", "PUT", "/clients/{clientId}", `/clients/${made.client}`, { name: mark, archived: true });
            gone.push(await call("cleanup.client", "deleteWorkspacesWorkspaceIdClientsClientId", "DELETE", "/clients/{clientId}", `/clients/${made.client}`));
        }
        if (made.tag) gone.push(await call("cleanup.tag", "deleteWorkspacesWorkspaceIdTagsTagId", "DELETE", "/tags/{tagId}", `/tags/${made.tag}`));
        const left = gone.filter((g) => g.status >= 300).map((g) => g.status);
        console.log(left.length ? "cleanup INCOMPLETE: " + left.join(", ") : "cleanup complete.");
    }
    writeFileSync(values.out, JSON.stringify({
        description: "Answers to a PUT update of a tag, client, task or time entry whose body omits the field a replace needs " +
            "(name; start for a time entry), next to the same PUT with it, recorded on developer.clockify.me with one owner " +
            "API key. The tag also gets an empty name and a read-back after the refusal. Every record made was removed.",
        environment: "developer",
        recordedAt: new Date().toISOString(),
        producer: "scripts/live/replace-update-probe.mjs",
        context: { role: "owner", plan, tokenType: "apiKey" },
        rows,
    }, null, 1) + "\n");
    for (const r of rows) console.log(r.case, r.status, JSON.stringify(r.response));
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
