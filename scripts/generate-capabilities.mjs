#!/usr/bin/env node
// Compile only registered, scoped probes and explicitly named historical cases.
// The generated SDK module contains neither the wire bodies nor the account keys.
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

import { checkElevationEvidence } from "./live/elevation-evidence.mjs";
import { sha256Hex } from "./live/live-evidence-attestation.mjs";

const root = new URL("../", import.meta.url);
const read = (file) => readFileSync(new URL(file, root));
const matrixPath = "spec/evidence/role-access-matrix.json";
const output = "wrapper/internal/capability-data.ts";
const roles = ["owner", "team_manager", "project_manager", "member"];
const record = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const success = (status) => Number.isInteger(status) && status >= 200 && status < 300;

// Clockify can return the same approval roles or admin pages in a different order.
function canonical(value) {
    if (Array.isArray(value)) {
        return value.map(canonical).sort((a, b) => {
            const left = JSON.stringify(a);
            const right = JSON.stringify(b);
            return left < right ? -1 : left > right ? 1 : 0;
        });
    }
    if (!record(value)) return value;
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
}

function outcome(action, row) {
    if (success(row.status)) return ["supported"];
    if (action === "timeEntries.create" && row.observed === "omission-refused" && row.status === 400 &&
        row.code === 501 && row.entity?.requiredCustomField === true) return ["restricted", "required-custom-field"];
    const entry = action.startsWith("timeEntries.");
    if (entry && row.status === 403 && row.code === 1003) return ["restricted", "locked"];
    if (entry && row.status === 403 && row.code === 4005) return ["restricted", "approved"];
    if (row.status === 400 || row.status === 403) {
        if (["required-field", "archived", "locked"].includes(row.observed)) return ["restricted", row.observed];
        if (row.status === 403) return ["restricted"];
    }
    return undefined;
}

function historicalRows(matrix, names) {
    const cases = new Map();
    for (const row of matrix.rows) {
        const name = names.get(row.method + " " + row.route.split("?")[0]);
        const role = roles.indexOf(row.role);
        if (!name || role < 0 || !Object.hasOwn(matrix.profiles, row.profile) || row.plan !== matrix.plan) {
            throw new Error("unrecognized historical route, role, profile or plan");
        }
        const key = JSON.stringify([name, row.profile, row.case]);
        if (!cases.has(key)) cases.set(key, roles.map(() => undefined));
        const observed = cases.get(key);
        const status = success(row.status) || row.status === 403 ? row.status : null;
        const code = status === 403 && (row.code === 4005 || row.code === 1003) ? row.code : null;
        // Preserve disagreement as unknown, even if a later observation repeats one answer.
        const previous = observed[role];
        observed[role] = previous && (previous.status !== status || previous.code !== code)
            ? { status: null, code: null } : { status, code };
    }
    const rows = [];
    for (const [key, observations] of cases) {
        const statuses = observations.map((value) => value?.status ?? null);
        const codes = observations.map((value) => value?.code ?? null);
        if (statuses.some(Boolean)) rows.push([...JSON.parse(key), statuses, ...(codes.some(Boolean) ? [codes] : [])]);
    }
    return rows;
}

export function compileCapabilities({ operations, matrix, captures }) {
    // The operation catalog generator consumes this same operation-parity.json SDK mapping.
    const byId = new Map();
    const byRoute = new Map();
    for (const { operationId, sdk, method, path } of operations) {
        if (!sdk.startsWith("client.")) throw new Error("unexpected catalog SDK name");
        const action = sdk.slice("client.".length);
        byId.set(operationId, action);
        byRoute.set(method + " " + path, action);
    }
    const actions = [...byId.values()];
    if ([new Set(actions).size, byRoute.size, byId.size].some((size) => size !== operations.length)) {
        throw new Error("ambiguous operation catalog");
    }
    const observations = new Map();
    for (const { cassette, run } of captures) {
        const requiredField = run.feature === "testkit" && run.rows.some((row) =>
            row.case === "custom-field-read" && row.observed === "ui-kiosk-off-required-checked" &&
            row.status === 200 && Array.isArray(row.response) && row.response.some((field) =>
                field.required === true && field.type === "TXT" && field.status === "VISIBLE" && field.entityType === "TIMEENTRY"));
        if (run.feature !== "capabilities" && !requiredField) continue;
        for (const [index, row] of run.rows.entries()) {
            if (requiredField ? !["required-field-public-project", "required-field-no-project"].includes(row.case)
                : row.case !== "probe" && row.case !== "settings-probe") continue;
            const action = byId.get(row.operationId);
            if (!action || action !== byRoute.get(row.method + " " + row.path)) throw new Error("unknown probe operation");
            const { role, plan, region, tokenType } = row;
            const settings = run.settings[row.settings];
            if (!roles.includes(role) || !plan || plan === "unknown" || region !== "global" || tokenType !== "apiKey"
                || !record(settings) || !Object.keys(settings).length || !record(row.entity)) continue;
            const result = outcome(action, row);
            if (!result) continue;
            const profile = canonical({ plan, region, tokenType, settings });
            const entity = { ...row.entity };
            if (action === "timeEntries.create" && row.request?.body) {
                const body = row.request.body;
                entity.mode = body.end ? "manual" : "timer";
                if (requiredField || body.taskId) entity.task = Boolean(body.taskId);
                if (body.projectId) {
                    const project = run.rows.find((r) => r.case === (requiredField ? "custom-field-project" : "setup") &&
                        r.response?.id === body.projectId);
                    if (requiredField && typeof project?.response?.archived === "boolean") entity.archived = project.response.archived;
                    if (typeof project?.response?.public !== "boolean") continue;
                    entity.visibility = project.response.public ? "public" : "private";
                }
            }
            const key = JSON.stringify([action, role, profile, canonical(entity)]);
            const previous = observations.get(key);
            if (previous === undefined) observations.set(key, { result, cassette, index });
            else if (previous !== null && JSON.stringify(previous.result) !== JSON.stringify(result)) observations.set(key, null);
        }
    }
    const profiles = [];
    const sources = [];
    const rows = [];
    for (const [key, observation] of observations) {
        if (observation === null) continue;
        const [action, role, profile, entity] = JSON.parse(key);
        const { result: [status, reason], cassette, index } = observation;
        let profileId = profiles.findIndex((item) => JSON.stringify(item) === JSON.stringify(profile));
        if (profileId < 0) profileId = profiles.push(profile) - 1;
        if (!sources.includes(cassette)) sources.push(cassette);
        rows.push([action, role, profileId, entity, status, sources.indexOf(cassette), index, ...(reason ? [reason] : [])]);
    }
    return { actions, profiles, sources, rows, historical: historicalRows(matrix, byRoute), plan: matrix.plan };
}

function registeredCaptures() {
    const ledger = "spec/evidence/live-probe-ledger.json";
    const snapshot = read(ledger);
    checkElevationEvidence();
    if (!read(ledger).equals(snapshot)) throw new Error("ledger changed while compiling capabilities");
    return JSON.parse(snapshot).elevation.runs.filter((run) => ["capabilities", "testkit"].includes(run.feature)).map(({ cassette, sha256 }) => {
        const bytes = read(cassette);
        if (sha256Hex(bytes) !== sha256) throw new Error("capture changed while compiling capabilities");
        return { cassette, run: JSON.parse(bytes) };
    });
}

const lines = (items) => items.map((item) => "    " + JSON.stringify(item) + ",").join("\n");

function render({ actions, profiles, sources, rows, historical, plan }) {
    return `// Generated by scripts/generate-capabilities.mjs. Do not edit.
import type { OperationName } from "../operations.js";

export const CAPABILITY_ACTIONS: readonly OperationName[] = [
${lines(actions)}
];
export const CAPABILITY_ROLES = ${JSON.stringify(roles)} as const;
export const CAPABILITY_PROFILES: readonly {
    readonly plan: string;
    readonly region: "global";
    readonly tokenType: "apiKey";
    readonly settings: Readonly<Record<string, unknown>>;
}[] = [
${lines(profiles)}
];
export const CAPABILITY_SOURCES: readonly string[] = [
${lines(sources)}
];
// Both source and row are zero-based. A repeated observation links to its first occurrence.
export const CAPABILITY_ROWS: readonly (readonly [
    action: OperationName, role: (typeof CAPABILITY_ROLES)[number], profile: number,
    entity: Readonly<Record<string, unknown>>, status: "supported" | "restricted",
    source: number, row: number, reason?: "required-field" | "required-custom-field" | "archived" | "locked" | "approved",
])[] = [
${lines(rows)}
];

// ${matrixPath}, indexed by explicit profile and case only.
// Status and code columns follow CAPABILITY_ROLES. A null means no definite answer.
export const HISTORICAL_PLAN = ${JSON.stringify(plan)};
export const HISTORICAL_ROWS: readonly (readonly [
    action: OperationName, profile: string, caseName: string,
    statuses: readonly (number | null)[], codes?: readonly (number | null)[],
])[] = [
${lines(historical)}
];
`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const data = compileCapabilities({
        operations: JSON.parse(read("spec/surface/operation-parity.json")).operations,
        matrix: JSON.parse(read(matrixPath)),
        captures: registeredCaptures(),
    });
    const content = render(data);
    if (process.argv.includes("--check")) {
        if (read(output).toString() !== content) throw new Error("Regenerate " + output + " with node scripts/generate-capabilities.mjs");
    } else {
        writeFileSync(new URL(output, root), content);
    }
    console.log(`${data.actions.length} actions, ${data.rows.length} observations, ${data.historical.length} historical cases`);
}
