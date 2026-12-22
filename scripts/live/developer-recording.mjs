#!/usr/bin/env node
// Records twin-coverage sessions in the pinned developer workspace.
//
// One owner API key (CLOCKIFY_DEV_API_KEY, environment only, never written), synthetic
// zz-sdk-test- records only, and every record removed again. `as(role, key)` sends as another
// role with that role's key; the owner's read of the workspace names the plan and settings.
// Each request goes through the same redaction as the elevation captures (projectEvidence):
// selected fields only, file-local ordinal IDs, masked free text. Every request, read or
// write, must target exactly the pinned workspace. The capture is written to
// spec/evidence/cassettes/elevation with environment "developer" and registered with
// elevation-evidence.mjs --register <pool>.
//
// Usage: CLOCKIFY_DEV_API_KEY=… node scripts/live/developer-recording.mjs <session> <variant> [--quiet]
// A held-out variant must run with --quiet: only the row count and cleanup result are printed.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";

import { projectEvidence } from "../../testkit/cassettes.mjs";
import { elevationRoute } from "./elevation.mjs";

export const DEVELOPER_WORKSPACE = "69bda6b317a0c5babe34b4ff";
const evidence = new URL("../../spec/evidence/", import.meta.url);
const hosts = new Map([
    ["https://developer.clockify.me/api/v1", "https://api.clockify.me/api/v1"],
    ["https://developer.clockify.me/report/v1", "https://reports.api.clockify.me/v1"],
]);
const sha = (text) => createHash("sha256").update(text).digest("hex");
// Clockify takes an expense as a form. The recording keeps its fields as an object, like a JSON body.
const forms = new Set(["createExpense", "updateExpense"]);
function formOf(body) {
    const form = new FormData();
    for (const [key, item] of Object.entries(body)) for (const value of [item].flat()) form.append(key, String(value));
    return form;
}

export function developerPin() {
    const pin = JSON.parse(readFileSync(new URL("developer-workspace-fingerprint.json", evidence), "utf8"));
    if (pin.schemaVersion !== 1 || pin.algorithm !== "sha256" || !/^[0-9a-f]{64}$/.test(pin.workspaceIdSha256)) {
        throw new Error("invalid_developer_pin");
    }
    return pin.workspaceIdSha256;
}

/** Throws unless the URL is a developer API route inside exactly the pinned workspace. */
export function checkTarget(url, workspaceId = DEVELOPER_WORKSPACE) {
    if (workspaceId !== DEVELOPER_WORKSPACE || sha(workspaceId) !== developerPin()) throw new Error("invalid_developer_target");
    const parsed = new URL(url);
    for (const base of hosts.keys()) {
        const root = base + "/workspaces/" + DEVELOPER_WORKSPACE;
        if (parsed.origin + parsed.pathname === root || (parsed.origin + parsed.pathname).startsWith(root + "/")) {
            return base;
        }
    }
    throw new Error("route_outside_developer_workspace");
}

export function createSession({ key, feature, quiet = false }) {
    const ws = DEVELOPER_WORKSPACE;
    const { clean, path, query } = projectEvidence(ws, { reports: true, testWorkspace: true });
    const rows = [];
    const settings = {};
    let plan = "unknown", profile = "unknown", observation = "workspace";
    const recordedAt = new Date().toISOString();
    async function call(role, key, method, base, tail, body, extra = {}) {
        const url = base + "/workspaces/" + ws + tail;
        const origin = checkTarget(url);
        const global = hosts.get(origin) + url.slice(origin.length);
        const { op, url: parsed, path: route } = elevationRoute(new Request(global, { method }), path);
        const row = { operationId: op.operationId, role, plan, settings: profile, method: op.method, path: op.path,
            request: { path: route, query: query(parsed.searchParams), ...(body === undefined ? {} : { body: clean(body) }) },
            status: null, response: null, case: observation, region: "global", tokenType: "apiKey", ...extra };
        rows.push(row);
        await wait(350);
        const form = body instanceof FormData || (body !== undefined && forms.has(op.operationId));
        const response = await fetch(url, { method, redirect: "error",
            headers: { "X-Api-Key": key, ...(body === undefined || form ? {} : { "Content-Type": "application/json" }) },
            body: body === undefined || body instanceof FormData ? body : form ? formOf(body) : JSON.stringify(body) });
        const text = await response.text();
        let data = null;
        try { data = text ? JSON.parse(text) : null; } catch { data = null; }
        row.status = response.status;
        const last = response.headers.get("Last-Page")?.trim().toLowerCase();
        if (last === "true" || last === "false") row.lastPage = last === "true";
        if (op.operationId === "getWorkspaceInfo" && response.ok && role === "owner") {
            if (data?.id !== ws) throw new Error("unexpected_workspace");
            // ENTERPRISE_YEAR_2021 and the like: the model names the plan, not the billing period.
            row.plan = plan = String(data.featureSubscriptionType).split("_")[0];
            const projected = clean(data.workspaceSettings ?? {});
            row.settings = profile = "profile-" + sha(JSON.stringify(projected)).slice(0, 12);
            settings[profile] = projected;
        }
        // A payment ID is not always hexadecimal. The recorded path of a payment names the same digest (elevation.mjs).
        const shown = op.operationId === "getInvoicePayments" && Array.isArray(data)
            ? data.map((item) => (/^[a-f0-9]{24}$/.test(item?.id) ? item : { ...item, id: sha(String(item?.id)).slice(0, 24) })) : data;
        if (response.ok) row.response = shown === null ? null : clean(shown);
        else if (Number.isSafeInteger(data?.code)) row.response = { code: row.code = data.code };
        if (!quiet) console.info(op.operationId, row.status, row.code ?? "");
        if ([401, 402, 429].includes(response.status)) throw new Error("live_run_stopped " + response.status);
        return { status: response.status, data, headers: response.headers };
    }
    const api = "https://developer.clockify.me/api/v1", reports = "https://developer.clockify.me/report/v1";
    const hostOf = (tail) => (/^\/(?:shared-)?reports\b/.test(tail) ? reports : api);
    const as = (role, key) => ({
        get: (tail, extra) => call(role, key, "GET", hostOf(tail), tail, undefined, extra),
        send: (method, tail, body, extra) => call(role, key, method, hostOf(tail), tail, body, extra),
        report: (tail, body, extra) => call(role, key, "POST", reports, tail, body, extra),
    });
    return {
        mark(name) { observation = name; },
        ...as("owner", key),
        as,
        cassette() {
            if (rows.some((row) => row.settings === "unknown")) settings.unknown = {};
            return { schemaVersion: 1, workspaceIdSha256: developerPin(), environment: "developer", feature, recordedAt,
                settings, rows };
        },
    };
}

/** The file text of a run. Throws when it holds the workspace ID, a key or another secret. */
export function evidenceText(run, secrets) {
    const text = JSON.stringify(run, null, 2) + "\n";
    if ([DEVELOPER_WORKSPACE, ...secrets].some((secret) => text.includes(secret))) throw new Error("unsafe_evidence");
    return text;
}

export function save(run, label, secrets) {
    const file = new URL("cassettes/elevation/" + run.feature + "-" + label + "-" + run.recordedAt.replace(/\D/g, "") + ".json", evidence);
    writeFileSync(file, evidenceText(run, secrets), { flag: "wx" });
    return file.pathname.split("/").at(-1);
}
