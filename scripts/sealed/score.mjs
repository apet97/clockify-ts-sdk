#!/usr/bin/env node
// Scores a sealed set: replays its walk through one stateful twin (scripts/sealed/replay-walk.mjs) and prints
// counts for each operation, family and metric. It never prints a row, a request or a response, also when it fails.
//
// Usage: node scripts/sealed/score.mjs <set folder>
// The first run on a set writes its SHA-256 and its first-contact score to spec/evidence/sealed-scores.json,
// next to the in-sample score of the same operations from spec/evidence/emulator-agreement.json. A later run
// on the same set is a repeat: it is counted and the first-contact score stays. See the sealed-set rule in AGENTS.md.
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { operationIndex } from "../emulator-agreement-recordings.mjs";
import { isDirectInvocation, writeFileAtomic } from "../live/live-evidence-attestation.mjs";
import { METRICS, replayWalk } from "./replay-walk.mjs";

const root = new URL("../../", import.meta.url);
const AGREEMENT = "spec/evidence/emulator-agreement.json";
// The agreement report has no stateful replay. Its nearest counts for each operation: the status of the twin's
// in-memory fetch ("transport"), the numeric code and the response fields.
const IN_SAMPLE = { status: "transport", code: "code", fields: "fields" };
const METHOD = "One twin replays the whole walk in order, set up only from the walk's context rows. Each cell counts matched of compared rows. " +
    "An answer that the twin does not model (501) counts as a different status, and so does each later request on a record that the twin did not make. " +
    "The in-sample counts are the nearest ones in " + AGREEMENT + ", which answers each row from its own rebuilt state: " +
    "status there is the status of the twin's in-memory fetch.";
const pair = (cell) => (cell ? cell.matched + "/" + cell.compared : "-");
const sorted = (groups) => Object.fromEntries(Object.entries(groups).sort(([a], [b]) => (a < b ? -1 : 1)));

/** Counts only: totals, by operation and by role. */
function tally(results) {
    const empty = () => ({ rows: 0, abstained: 0, ...Object.fromEntries(METRICS.map((name) => [name, { compared: 0, matched: 0 }])) });
    const totals = empty(), byOperation = {}, byRole = {};
    for (const { operation, role, abstained, metrics } of results) {
        for (const group of [totals, byOperation[operation] ??= empty(), byRole[role] ??= empty()]) {
            group.rows++;
            if (abstained) group.abstained++;
            for (const [name, same] of Object.entries(metrics)) {
                group[name].compared++;
                if (same) group[name].matched++;
            }
        }
    }
    return { totals, byOperation: sorted(byOperation), byRole: sorted(byRole) };
}

// Set 1 has these families only. The first half of every later walk is the walk that recorded it (scripts/sealed/walk.mjs).
const SET_1 = ["clients", "projects", "tags", "tasks", "timeEntries"];
/** Counts for each family (the part of an operation name before the dot), then for the families of set 1 and the others. */
function families(byOperation) {
    const groups = {};
    const add = (name, group) => {
        const into = groups[name] ??= { rows: 0, abstained: 0, ...Object.fromEntries(METRICS.map((key) => [key, { compared: 0, matched: 0 }])) };
        into.rows += group.rows;
        into.abstained += group.abstained;
        for (const key of METRICS) for (const part of ["compared", "matched"]) into[key][part] += group[key][part];
    };
    const entries = Object.entries(byOperation).map(([name, group]) => [name.split(".")[0], group]);
    for (const [family, group] of entries) add("family " + family, group);
    for (const old of [true, false]) {
        for (const [family, group] of entries) {
            if (SET_1.includes(family) === old) add(old ? "families of set 1 (" + SET_1.join(", ") + ")" : "other families", group);
        }
    }
    return groups;
}

const inSampleOf = (group) => ({ rows: group.rows,
    ...Object.fromEntries(Object.entries(IN_SAMPLE).map(([name, source]) => [name, group[source]])) });

function table(score, inSample) {
    const names = Object.keys(IN_SAMPLE);
    const head = ["operation", "rows", ...METRICS, "twin 501", "| in-sample rows", ...names];
    const line = (name, here, there) => [name, here.rows, ...METRICS.map((key) => pair(here[key])), here.abstained,
        "| " + (there?.rows ?? "-"), ...names.map((key) => pair(there?.[key]))];
    const body = [head, ...Object.entries(score.byOperation).map(([name, group]) => line(name, group, inSample.byOperation[name])),
        line("all walk rows", score.totals, inSample.sameOperations)];
    const widths = head.map((_, column) => Math.max(...body.map((cells) => String(cells[column]).length)));
    return body.map((cells) => cells.map((cell, column) => String(cell).padEnd(widths[column])).join("  ").trimEnd());
}

/**
 * Scores the set in `folder` and returns the lines to print. `scores` is the scores file, `agreement` the parsed
 * in-sample report and `actionFor` the operation lookup.
 */
export async function scoreSet({ folder, scores, agreement, actionFor }) {
    const id = basename(resolve(folder));
    const bytes = readFileSync(resolve(folder, "rows.json"));
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const file = existsSync(scores) ? JSON.parse(readFileSync(scores, "utf8")) : { schemaVersion: 1, method: METHOD, sets: [] };
    const known = file.sets.find((set) => set.id === id || set.sha256 === sha256);
    if (known && (known.id !== id || known.sha256 !== sha256)) throw new Error("set id and rows do not match the scores file");
    if (known?.retired) return ["Set " + id + " is retired. Record a new set."];
    const run = JSON.parse(bytes);
    const score = tally(await replayWalk(run, actionFor));
    const shared = Object.keys(score.byOperation).filter((name) => agreement.byAction[name]);
    const sum = (groups) => groups.reduce((total, group) => ({ rows: total.rows + group.rows,
        ...Object.fromEntries(Object.keys(IN_SAMPLE).map((name) => [name, { compared: total[name].compared + group[name].compared,
            matched: total[name].matched + group[name].matched }])) }));
    const byOperation = Object.fromEntries(shared.map((name) => [name, inSampleOf(agreement.byAction[name])]));
    const inSample = known?.inSample ?? { source: AGREEMENT, inputSha256: agreement.inputSha256, metrics: IN_SAMPLE,
        allRows: inSampleOf(agreement.totals), heldOut: inSampleOf(agreement.cohorts.heldOut),
        sameOperations: sum(Object.values(byOperation)), byOperation };
    if (known) known.repeats++;
    else file.sets.push({ id, sha256, calls: run.rows.length, retired: false, repeats: 0, firstContact: score, inSample });
    writeFileAtomic(scores, JSON.stringify(file, null, 2) + "\n");
    const summary = (name, group) => name + ": rows " + group.rows + ", " +
        METRICS.map((key) => key + " " + (group[key].compared ? pair(group[key]) : "-")).join(", ") + ", twin 501 " + group.abstained;
    return [
        known ? "REPEAT " + known.repeats + " of set " + id + ". This is not a first-contact score: the scores file keeps the first one."
            : "FIRST CONTACT with set " + id + " (SHA-256 " + sha256 + "). The score is written to the scores file.",
        METHOD, "",
        ...table(score, inSample), "",
        ...Object.entries(families(score.byOperation)).map(([name, group]) => summary(name, group)), "",
        ...Object.entries(score.byRole).map(([role, group]) => summary("role " + role, group)),
    ];
}

if (isDirectInvocation(process.argv[1], import.meta.filename)) {
    try {
        const [folder] = process.argv.slice(2);
        if (!folder) throw new Error("usage");
        const catalog = JSON.parse(readFileSync(new URL("spec/surface/operation-parity.json", root), "utf8"));
        const lines = await scoreSet({ folder, scores: fileURLToPath(new URL("spec/evidence/sealed-scores.json", root)),
            agreement: JSON.parse(readFileSync(new URL(AGREEMENT, root), "utf8")), actionFor: operationIndex(catalog.operations) });
        console.log(lines.join("\n"));
    } catch {
        // No detail: an error text can quote the rows.
        console.error("The sealed set could not be scored. Usage: node scripts/sealed/score.mjs <set folder>");
        process.exitCode = 1;
    }
}
