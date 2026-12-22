#!/usr/bin/env node
// Twin differential: runs one small generated walk (scripts/sealed/walk.mjs) from a fresh seed on the developer
// workspace, replays the recording through the twin, and names each operation and metric that differs.
// (scripts/live/check-live-differential.mjs is another check: it compares Clockify's answers with the OpenAPI spec.)
//
// Usage: node scripts/live/differential.mjs [--seed <text>]
// Each run appends one line for the run and one line for each difference to spec/evidence/differential-findings.jsonl.
// A line holds the operation, the role, the shape of the request and the status and code of both answers, never a
// value. --seed repeats the walk of an earlier line. The walk makes records named zz-sdk-test-… with dates
// in 2033, and deletes them before the run ends. During the run output/walks/ holds a file that names the walk. It stays
// when records are left, and "node scripts/sealed/clean.mjs <file>" deletes them.
import { randomBytes } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { parseArgs } from "node:util";

import { operationIndex } from "../emulator-agreement-recordings.mjs";
import { cleanupLine, noteWalk, roleKeys, runWalk, stopSignal } from "../sealed/live-walk.mjs";
import { replayWalk } from "../sealed/replay-walk.mjs";
import { generateWalk } from "../sealed/walk.mjs";
import { isDirectInvocation } from "./live-evidence-attestation.mjs";

const root = new URL("../../", import.meta.url);
const STEPS = 380; // Half of them cover clients, projects, tasks, tags and time entries (scripts/sealed/walk.mjs).
// These requests send a body and only read: reports, the invoice filter, the time-off request list and the scheduling totals.
const READS_BY_POST = /^\/workspaces\/\{workspaceId\}\/(?:reports\/.*|invoices\/info|time-off\/requests|scheduling\/assignments\/.*totals)$/;
const ok = (status) => status >= 200 && status < 300;

/** The types in a value, with no value: an ID, a time and any other text are told apart. */
function shape(value) {
    if (Array.isArray(value)) return [...new Set(value.map((item) => JSON.stringify(shape(item))))].sort().map((text) => JSON.parse(text));
    if (value !== null && typeof value === "object") return Object.fromEntries(Object.keys(value).sort().map((key) => [key, shape(value[key])]));
    if (typeof value === "string") return /^[0-9a-f]{24}$/i.test(value) ? "id" : /^\d{4}-\d\d-\d\dT/.test(value) ? "date-time" : "string";
    return value === null ? "null" : typeof value;
}

/** The records that a step names. */
function references(value, found = []) {
    if (Array.isArray(value)) for (const item of value) references(item, found);
    else if (value !== null && typeof value === "object") {
        if (typeof value.ref === "string") found.push(value.ref);
        else for (const item of Object.values(value)) references(item, found);
    }
    return found;
}

/**
 * One finding for each kind of difference in a run. `results` come from replayWalk, `steps` holds the walk step
 * behind each row. `afterEarlierDifference` marks a request on a record that one side wrote and the other refused,
 * and every list or report after any such write: an earlier line can then explain the difference.
 */
export function findings({ seed, run, steps, results }) {
    const apart = new Set(), found = new Map();
    let oneSided = false;
    for (const result of results) {
        const row = run.rows[result.row], step = steps[result.row];
        const named = [...references([step.params, step.query, step.body]), ...(step.needs ? [step.needs] : [])];
        const reads = row.method === "GET" || (row.method === "POST" && READS_BY_POST.test(row.path));
        const list = reads && !row.path.endsWith("}");
        const differs = Object.entries(result.metrics).filter(([, same]) => !same).map(([metric]) => metric);
        if (differs.length) {
            const finding = {
                seed, recordedAt: run.recordedAt, operation: result.operation, method: row.method, path: row.path, role: row.role,
                intent: step.intent, queryKeys: Object.keys(row.request.query).sort(),
                ...(row.request.body !== undefined && { bodyShape: shape(row.request.body) }),
                differs, twin: result.twin, observed: result.live, twinDoesNotModel: result.abstained,
                ...(result.metrics.fields === false && {
                    fields: [...new Set(result.differences.map(([kind, pointer]) => kind + " " + pointer.replace(/\/\d+(?=\/|$)/g, "/*")))].sort() }),
                afterEarlierDifference: named.some((alias) => apart.has(alias)) || (list && oneSided),
            };
            const key = JSON.stringify(finding);
            found.set(key, { ...finding, count: (found.get(key)?.count ?? 0) + 1 });
        }
        if (!reads && ok(result.live.status) !== ok(result.twin.status)) {
            // A refusal step that one side accepts names no record, but the lists show what it made.
            oneSided = true;
            for (const alias of step.bind ? [step.bind] : named) apart.add(alias);
        }
    }
    return [...found.values()];
}

const line = (finding) => [finding.operation, "as " + finding.role, "(" + finding.intent + ")", finding.method, finding.path,
    finding.queryKeys.length ? "?" + finding.queryKeys.join("&") : "", finding.bodyShape ? JSON.stringify(finding.bodyShape) : "",
    "differs in " + finding.differs.join(", ") + ":", "twin " + finding.twin.status + (finding.twin.code === null ? "" : " code " + finding.twin.code) +
    (finding.twinDoesNotModel ? " (not modeled)" : "") + ",", "Clockify " + finding.observed.status + (finding.observed.code === null ? "" : " code " + finding.observed.code),
    finding.fields ? "[" + finding.fields.join("; ") + "]" : "", finding.count > 1 ? "x" + finding.count : "",
    finding.afterEarlierDifference ? "(after an earlier difference)" : ""].filter(Boolean).join(" ");

if (isDirectInvocation(process.argv[1], import.meta.filename)) {
    const { values } = parseArgs({ options: { seed: { type: "string" } } });
    const seed = values.seed ?? randomBytes(8).toString("hex");
    const signal = stopSignal();
    const walk = generateWalk({ seed, steps: STEPS });
    const folder = new URL("output/walks/", root), note = new URL(walk.prefix + "walk.json", folder);
    mkdirSync(folder, { recursive: true });
    noteWalk(note, walk);
    const { run, steps, roles, excluded, cleanup, stopped } = await runWalk({ walk, keys: roleKeys(), feature: "developer-walk", signal });
    if (!cleanup.left) rmSync(note);
    console.log("seed " + seed + ": " + run.rows.length + " calls as " + roles.join(", "));
    console.log(cleanupLine(cleanup));
    for (const [role, reason] of Object.entries(excluded)) console.log("ran without " + role + ": " + reason);
    if (stopped) {
        console.error("the run stopped (" + stopped + "); nothing was compared");
        process.exitCode = 1;
    } else {
        const catalog = JSON.parse(readFileSync(new URL("spec/surface/operation-parity.json", root), "utf8"));
        const results = await replayWalk(run, operationIndex(catalog.operations));
        const found = findings({ seed, run, steps, results });
        const differing = found.reduce((total, finding) => total + finding.count, 0);
        appendFileSync(new URL("spec/evidence/differential-findings.jsonl", root), [
            { kind: "run", seed, recordedAt: run.recordedAt, steps: STEPS, roles, compared: results.length, differing, cleanup },
            ...found.map((finding) => ({ kind: "finding", ...finding })),
        ].map((entry) => JSON.stringify(entry) + "\n").join(""));
        console.log(differing + " of " + results.length + " compared answers differ, in " + found.length + " kinds:");
        for (const finding of found) console.log("  " + line(finding));
    }
    if (cleanup.left) process.exitCode = 1;
}
