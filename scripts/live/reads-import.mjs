#!/usr/bin/env node
// Turn a raw-reads worker log (one JSON row per line: op, role, request, response with the body as text)
// into one measured recording per role, in the format reads-sweep.mjs writes.
// Keeps only developer-host answers; masks text, redacts identifiers, and stores the
// workspace settings snapshot given with --settings (the worker stores none; take one at import time and say so).
// Usage: node scripts/live/reads-import.mjs --rows <rows.jsonl> --settings <settings.json> --plan <PLAN> --out-prefix <path-prefix>
import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { redactor } from "./invoice-units-probe.mjs";
import { mask } from "./reads-probe.mjs";
import { resolve } from "./reads-writes.mjs";
import { matchesPath } from "../model/recorded-path.mjs";

const WS = "69bda6b317a0c5babe34b4ff";
const ROLES = ["owner", "admin", "team_manager", "project_manager", "member"];

const standIns = new Map();
const standIn = (name) => {
    if (!standIns.has(name)) standIns.set(name, "fff" + String(standIns.size + 1).padStart(21, "0"));
    return standIns.get(name);
};

// One worker row as a recording row, or null when it is not a developer-host answer to a catalog route.
export function importRow(raw, workspaceId = WS) {
    // Rows without a host come from a worker whose every call is checked against developer.clockify.me.
    if (typeof raw.request?.path !== "string" || (raw.request.host ?? "developer.clockify.me") !== "developer.clockify.me" || !ROLES.includes(raw.role) || typeof raw.response?.status !== "number") return null;
    const [pathname, search = ""] = raw.request.path.replace(/^\/(api|report)(?=\/v1\/)/, "").replace(/^\/v1/, "").split("?");
    // The worker logs other path IDs as named placeholders ({projectId}, {adminUserId}); each name stands for one
    // stable stand-in identifier, which redaction then numbers like any other.
    const concrete = pathname.replaceAll("{workspaceId}", workspaceId)
        .replace(/\{([A-Za-z]+)\}/g, (_, name) => standIn(name));
    const route = resolve(raw.request.method, concrete);
    // The recording format holds workspace routes only (GET /user and GET /workspaces stay out).
    // The method and route decide the operation; worker op names are sometimes aliases (getLoggedUser).
    if (!route || !route.template.startsWith("/workspaces/{workspaceId}")) return null;
    // The official audit-log search lives on its own host; the workers' developer-host variants are not it.
    if (route.operationId === "searchAuditLogs") return null;
    let body = raw.response.body ?? null;
    if (typeof body === "string") try { body = body ? JSON.parse(body) : null; } catch { body = null; }
    // Query values keep sizes, pages, enums and instants; free text such as an email or a name is masked.
    const query = Object.fromEntries([...new URLSearchParams(search)].map(([k, v]) => [k, /^\d+$/.test(v) ? v : mask(v)]));
    return {
        case: `imported.${raw.op}${raw.note ? "." + raw.note : ""}`, operationId: route.operationId, method: raw.request.method, path: route.template,
        status: raw.response.status,
        request: { path: concrete, ...Object.keys(query).length ? { query } : {}, ...raw.request.body ? { body: mask(raw.request.body) } : {} },
        headers: {}, response: mask(body),
    };
}

async function main() {
    const { values } = parseArgs({ options: { label: { type: "string", default: "raw-reads" }, rows: { type: "string" }, settings: { type: "string" }, plan: { type: "string" }, "out-prefix": { type: "string" } } });
    if (!values.rows || !values.settings || !values.plan || !values["out-prefix"]) throw new Error("usage: --rows --settings --plan --out-prefix");
    const settings = JSON.parse(readFileSync(values.settings, "utf8"));
    const raws = readFileSync(values.rows, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
    for (const role of ROLES) {
        const rows = raws.filter((r) => r.role === role).map((r) => importRow(r)).filter(Boolean);
        if (!rows.length) continue;
        const redact = redactor(WS);
        // Rows whose path the worker filled with no ID ("undefined") or an unknown enum stay out.
        const kept = redact(rows).filter((r) => matchesPath(r.path, r.request.path, r.operationId));
        const out = `${values["out-prefix"]}-${role.replaceAll("_", "-")}.json`;
        writeFileSync(out, JSON.stringify({
            description: "Answers recorded by a " + values.label + " worker on developer.clockify.me with one " + role + " API key, imported by " +
                "scripts/live/reads-import.mjs. Text other than identifiers, enums, instants and amounts is masked as redacted; nulls and missing keys are as answered. " +
                "Path identifiers the worker logged as named placeholders are stand-ins. The worker stored no settings snapshot: context.workspaceSettings was read with the owner key at import time, with no settings lock held.",
            environment: "developer", recordedAt: raws.find((r) => r.role === role).at, producer: "scripts/live/reads-import.mjs",
            context: { role, plan: values.plan, tokenType: "apiKey", workspaceSettings: redact(settings) }, refusals: [], rows: kept,
        }, null, 1) + "\n");
        console.log(out, kept.length, "of", rows.length);
    }
}
if (import.meta.url === `file://${process.argv[1]}`) await main();
