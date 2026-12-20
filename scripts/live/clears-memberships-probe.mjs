#!/usr/bin/env node
// Companion to clears-probe.mjs: whether PATCH projects/{id}/memberships replaces the member set. On a temporary
// project it sets two members, reads them, sends a list without the second, and reads again. The read keeps the
// members in the order the full list names them, so memberships[1] is the member the update leaves out.
// Developer workspace, owner API key; the project is removed again.
//
// Usage: CLOCKIFY_DEV_API_KEY=… node scripts/live/clears-memberships-probe.mjs --workspace <id> --out <file>
import { existsSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { parseArgs } from "node:util";
import { redactor } from "./invoice-units-probe.mjs";
import { refusal } from "./unknowns-probe.mjs";
import { pick, requestOf, settingsSnapshot } from "./clears-probe.mjs";

const BASE = "https://developer.clockify.me/api/v1";
const DEVELOPER_WORKSPACE = "69bda6b317a0c5babe34b4ff";
const SETTINGS_LOCK = `${homedir()}/clockify-platform/mission/runs/R12/settings.lock`;

async function main() {
    const { values } = parseArgs({ options: { workspace: { type: "string" }, out: { type: "string" } } });
    const key = process.env.CLOCKIFY_DEV_API_KEY;
    if (!key || values.workspace !== DEVELOPER_WORKSPACE || !values.out) {
        throw new Error("usage: CLOCKIFY_DEV_API_KEY=… --workspace <developer id> --out <file>");
    }
    const ws = values.workspace;
    const redact = redactor(ws);
    redact(ws);
    const headers = { "X-Api-Key": key, "Content-Type": "application/json" };
    async function send(method, path, body) {
        if (method !== "GET") while (existsSync(SETTINGS_LOCK)) await new Promise((r) => setTimeout(r, 5000));
        for (let wait = 1000; ; wait = Math.min(wait * 2, 10_000)) {
            const response = await fetch(`${BASE}/workspaces/${ws}${path}`, { method, headers, body: body && JSON.stringify(body) });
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
    const rows = [];
    async function call(name, operationId, method, template, path, body, { project, entity, readAs } = {}) {
        const { status, data } = await send(method, path, body);
        const kept = status >= 300 ? refusal(data) : project ? project(data) : data?.id ? { id: data.id } : null;
        rows.push(redact({ case: name, operationId, method, path: "/workspaces/{workspaceId}" + template, status,
            request: requestOf(`/workspaces/${ws}${path}`, body), response: kept, ...(entity && { entity }), ...(readAs && { readAs }) }));
        return { status, data };
    }

    while (existsSync(SETTINGS_LOCK)) await new Promise((r) => setTimeout(r, 5000));
    const info = (await send("GET", "")).data;
    if (info?.id !== ws) throw new Error("The key does not open the named workspace");
    const plan = String(info.featureSubscriptionType).split("_")[0];
    const startSettings = redact(settingsSnapshot(info));
    const users = (await send("GET", "/users?page-size=200")).data;
    const kept = users.find((u) => u.name === "George Regular")?.id, dropped = users.find((u) => u.name === "Pete Regular")?.id;
    if (!kept || !dropped) throw new Error("The test users are missing");
    const mark = `zz-measure-clears-set-${Date.now().toString(36)}`;
    let projectId;
    try {
        const created = await call("project", "createProject", "POST", "/projects", "/projects", { name: mark, isPublic: false });
        if (created.status !== 201) throw new Error("project create answered " + created.status);
        projectId = created.data.id;
        const pp = `/projects/${projectId}`;
        const order = [kept, dropped];
        const read = (p) => ({ memberships: order.map((id) => (p?.memberships ?? []).find((m) => m.userId === id)).filter(Boolean)
            .map((m) => pick(m, ["userId", "membershipStatus"])) });
        const write = ["updateProjectMemberships", "PATCH", "/projects/{projectId}/memberships", `${pp}/memberships`];
        const full = await call("memberships.set", ...write, { memberships: [{ userId: kept }, { userId: dropped }] });
        if (full.status >= 300) throw new Error("the two-member update answered " + full.status);
        await call("memberships.before.memberships[1]", "getProjectById", "GET", "/projects/{projectId}", pp, undefined, { project: read });
        await call("memberships.omit.memberships[1]", ...write, { memberships: [{ userId: kept }] },
            { entity: { omitted: "memberships[1]" }, readAs: "memberships[1]" });
        await call("memberships.after.memberships[1]", "getProjectById", "GET", "/projects/{projectId}", pp, undefined, { project: read });
    } finally {
        if (projectId) {
            await call("cleanup.project-archive", "updateProject", "PUT", "/projects/{projectId}", `/projects/${projectId}`, { archived: true });
            const gone = await call("cleanup.project", "deleteProject", "DELETE", "/projects/{projectId}", `/projects/${projectId}`);
            console.log(gone.status < 300 ? "cleanup complete." : "cleanup INCOMPLETE: " + gone.status);
        }
    }
    const endSettings = redact(settingsSnapshot((await send("GET", "")).data));
    if (JSON.stringify(endSettings) !== JSON.stringify(startSettings)) throw new Error("Workspace settings changed during the batch; discard and redo it");
    writeFileSync(values.out, JSON.stringify({
        description: "A project membership update whose list leaves out one of two members, recorded on developer.clockify.me " +
            "with the owner API key. Reads keep the two members in the order the full list names them (userId, " +
            "membershipStatus), so memberships[1] is the member left out. The project was removed.",
        environment: "developer",
        recordedAt: new Date().toISOString(),
        producer: "scripts/live/clears-memberships-probe.mjs",
        context: { role: "owner", plan, tokenType: "apiKey", workspaceSettings: startSettings },
        rows,
    }, null, 1) + "\n");
    for (const r of rows) console.log(r.case, r.status, JSON.stringify(r.response));
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
