#!/usr/bin/env node
// Measures clients, tags, user groups and custom fields in the developer workspace, with the API keys of its people.
//
// Each section makes its own zz-dir- records, sends its requests one at a time, keeps every answer as a row, and removes
// the records before it ends, also when it fails. A row holds the whole request and the answer. A listed record that the
// run did not make is left out and counted in `dropped`. Text that the run did not send is masked.
// Every request goes through checkTarget (developer-recording.mjs), so it reaches the pinned workspace only.
//
// Usage: node scripts/live/directory-probe.mjs <section> --out <recording.json>
// The keys come from the maintainer's key file (roleKeys in scripts/sealed/live-walk.mjs). They are never written.
// A row holds the role that the caller has in the workspace, not the name of its key. The run stops before the first recorded
// request when a caller holds another role than `callers` (directory-callers.mjs) states.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { setTimeout as wait } from "node:timers/promises";
import { parseArgs } from "node:util";

import { roleKeys } from "../sealed/live-walk.mjs";
import { DEVELOPER_WORKSPACE as ws, checkTarget, evidenceText } from "./developer-recording.mjs";
import { callers, checkCallers, labelOf } from "./directory-callers.mjs";
import { sections } from "./directory-sections.mjs";
import { redactor } from "./invoice-units-probe.mjs";

const api = "https://developer.clockify.me/api/v1/workspaces/" + ws;
const settingsLock = homedir() + "/clockify-platform/mission/runs/R12/settings.lock";
const { operations } = JSON.parse(readFileSync(new URL("../../spec/surface/operation-parity.json", import.meta.url), "utf8"));
const routes = operations.map(({ method, path, operationId }) => ({ method, path, operationId, parts: path.split("/"),
    literals: path.split("/").filter(part => !part.startsWith("{")).length })).sort((a, b) => b.literals - a.literals);
const plainText = /^(?:|zz-.*|[A-Z][A-Z0-9_]*|[0-9a-f]{24}|\d{4}-\d\d-\d\d(?:T[\d:.]+Z)?|PT[\dHMS.]*|#[0-9A-Fa-f]{6})$/s;

function routeOf(method, tail) {
    const parts = ("/workspaces/" + ws + tail).split("/");
    return routes.find(route => route.method === method && route.parts.length === parts.length &&
        route.parts.every((part, i) => part.startsWith("{") || part === parts[i]));
}

async function main() {
    const { values, positionals } = parseArgs({ allowPositionals: true, options: { out: { type: "string" } } });
    const section = sections[positionals[0]];
    if (!section || !values.out) throw new Error("usage: <" + Object.keys(sections).join("|") + "> --out <file>");
    const named = roleKeys();
    const keys = Object.fromEntries(Object.entries(callers).filter(([, { key }]) => named[key]).map(([caller, { key }]) => [caller, named[key]]));
    const redact = redactor(ws), rows = [], made = [], sent = new Set(), stamp = Date.now().toString(36);
    redact(ws);
    let workspaceName;

    async function send(role, method, tail, query = [], body) {
        const search = new URLSearchParams(query);
        const url = api + tail + (search.size ? "?" + search : "");
        checkTarget(url);
        while (method !== "GET" && existsSync(settingsLock)) await wait(2000);
        for (;;) {
            await wait(500);
            const response = await fetch(url, { method, redirect: "error", headers: { "X-Api-Key": keys[role],
                ...(body !== undefined && { "Content-Type": "application/json" }) }, body: body === undefined ? undefined : JSON.stringify(body) });
            const text = await response.text();
            if (response.status === 429) { await wait(30_000); continue; }
            let data = null;
            try { data = text ? JSON.parse(text) : null; } catch { data = null; }
            return { status: response.status, data, lastPage: response.headers.get("Last-Page") };
        }
    }
    const note = value => {
        if (typeof value === "string") sent.add(value);
        else if (value && typeof value === "object") Object.values(value).forEach(note);
    };
    const mine = item => typeof item?.name === "string" ? item.name.startsWith("zz-") : made.some(record => record.id === item?.id);
    function clean(value, key) {
        if (typeof value === "string") {
            if (key === "message") return workspaceName ? value.replaceAll(workspaceName, "zz-workspace") : value;
            return plainText.test(value) || sent.has(value) ? value : "redacted";
        }
        if (Array.isArray(value)) return value.map(item => clean(item, key));
        if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, item]) => [k, clean(item, k)]));
        return value;
    }
    /** One recorded request. The row keeps the request as sent and the answer without other people's records. */
    async function call(role, name, method, tail, { query, body } = {}) {
        note(body);
        note(Object.fromEntries(query ?? []));
        const route = routeOf(method, tail);
        if (!route) throw new Error("no operation for " + method + " " + tail);
        const { status, data, lastPage } = await send(role, method, tail, query, body);
        const kept = Array.isArray(data) ? data.filter(mine) : data;
        const dropped = Array.isArray(data) ? data.length - kept.length : 0;
        const parameters = {};
        for (const [key, value] of query ?? []) parameters[key] = Object.hasOwn(parameters, key) ? [parameters[key], value].flat() : value;
        const malformed = ("/workspaces/" + ws + tail).split("/").some((part, i) => route.parts[i].startsWith("{") && !/^[0-9a-f]{24}$/.test(part));
        rows.push(redact({ case: name, ...labelOf(role), operationId: route.operationId, method, path: route.path, status, ...(malformed && { entity: { malformedId: true } }),
            ...(lastPage !== null && { headers: { "last-page": lastPage } }),
            request: { path: "/workspaces/" + ws + tail, ...(query && { query: parameters }), ...(body !== undefined && { body }) },
            response: clean(kept), ...(dropped && { dropped }) }));
        console.info(rows.length - 1, role, name, method, status, JSON.stringify(rows.at(-1).response)?.slice(0, 260), dropped || "");
        return { status, data };
    }
    /** A recorded create whose record the run removes at the end. `undo` lists the requests that remove it. */
    async function make(role, name, tail, body, undo) {
        const answer = await call(role, name, "POST", tail, { body });
        const { id } = answer.data ?? {};
        if (answer.status < 300 && id) made.push({ id, tail: tail + "/" + id, undo: undo?.(answer.data) });
        return id;
    }
    const actor = async (role, project) => {
        const day = "2023-10-17T0" + Object.keys(keys).indexOf(role);
        const { data } = await send(role, "POST", "/time-entries", [], { start: day + ":00:00Z", end: day + ":10:00Z", projectId: project, description: "zz-dir-actor" });
        if (data?.id) await send(role, "DELETE", "/time-entries/" + data.id);
        return data?.userId;
    };

    const workspace = (await send("owner", "GET", "")).data;
    workspaceName = workspace.name;
    const { workspaceSettings } = workspace;
    const roles = Object.keys(keys);
    const check = { name: "zz-dir-" + stamp + "-callers", isPublic: true }, ids = {};
    const { data: open } = await send("owner", "POST", "/projects", [], check);
    try {
        for (const caller of roles) ids[caller] = await actor(caller, open?.id);
    } finally {
        if (open?.id) await send("owner", "PUT", "/projects/" + open.id, [], { ...check, archived: true });
        if (open?.id) await send("owner", "DELETE", "/projects/" + open.id);
    }
    checkCallers((await send("owner", "GET", "/users", [["include-roles", "true"], ["page-size", "200"]])).data, ids);
    const recordedAt = new Date().toISOString();
    let failure;
    try {
        await section.run({ call, make, send, actor, made, roles, prefix: "zz-dir-" + stamp + "-" });
    } catch (error) {
        failure = error;
    }
    const left = [];
    for (const record of made.reverse()) {
        for (const [method, tail, body] of record.undo ?? []) await send("owner", method, tail, [], body);
        await send("owner", "DELETE", record.tail);
        const kind = record.tail.slice(0, record.tail.lastIndexOf("/"));
        const listOnly = /\/(?:user-groups|custom-fields)$/.test(kind);
        const { status, data } = await send("owner", "GET", listOnly ? kind : record.tail, listOnly ? [["page-size", "200"], ["entity-type", "TIMEENTRY"], ["entity-type", "USER"]] : []);
        if (listOnly ? !Array.isArray(data) || data.some(item => item.id === record.id) : status === 200) left.push(record.tail);
    }
    console.info(left.length ? "cleanup INCOMPLETE: " + left.join(" ") : "cleanup complete: " + made.length + " records");
    const run = { description: section.description, environment: "developer", recordedAt, producer: "scripts/live/directory-probe.mjs",
        context: { plan: String(workspace.featureSubscriptionType).split("_")[0], tokenType: "apiKey",
            workspaceSettings: { onlyAdminsCreateProject: workspaceSettings.onlyAdminsCreateProject, onlyAdminsCreateTag: workspaceSettings.onlyAdminsCreateTag,
                onlyAdminsCreateTask: workspaceSettings.onlyAdminsCreateTask, entityCreationPermissions: workspaceSettings.entityCreationPermissions,
                forceProjects: workspaceSettings.forceProjects, isProjectPublicByDefault: workspaceSettings.isProjectPublicByDefault, adminOnlyPages: workspaceSettings.adminOnlyPages } }, rows };
    writeFileSync(values.out, evidenceText(run, Object.values(keys)));
    if (failure) throw failure;
    if (left.length) process.exitCode = 1;
}

await main();
