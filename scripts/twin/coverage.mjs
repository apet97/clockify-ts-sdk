#!/usr/bin/env node
// One table for all operations of the corrected spec: does the twin answer a recorded successful request as Clockify
// did, with which row as the proof, for which roles, and does it give the recorded refusals.
//   node scripts/twin/coverage.mjs --check   fails on a changed table, a missing reason or a stale reason
//   node scripts/twin/coverage.mjs --write   writes docs/twin-coverage.md and spec/evidence/twin-coverage.json
// The state of an operation is computed: every recording is replayed through the twin (coverage-replay.mjs). A person
// writes only the reason for an operation without an answer, in spec/evidence/twin-coverage-reasons.json.
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { Worker } from "node:worker_threads";

import { createClockifyEmulator } from "../../testkit/emulator.mjs";
import { isDirectInvocation } from "../live/live-evidence-attestation.mjs";
import { recordingInventory } from "../emulator-agreement.mjs";
import { measuredFolders } from "./coverage-replay.mjs";

const root = new URL("../../", import.meta.url);
const table = "docs/twin-coverage.md";
const data = "spec/evidence/twin-coverage.json";
const reasonsFile = "spec/evidence/twin-coverage-reasons.json";
const read = path => readFileSync(new URL(path, root), "utf8");
const success = status => status >= 200 && status < 300;
const sum = facts => facts.reduce((total, { count }) => total + count, 0);

const domains = {
    "Workspaces, webhooks and other administration": ["workspaces", "workspaceDeprecated", "webhooks", "auditLogReport", "entityChangesExperimental", "files"],
    "Users, groups, clients and tags": ["users", "userGroups", "memberProfiles", "clients", "tags"],
    "Projects, tasks and custom fields": ["projects", "tasks", "customFields", "templateDeprecated"],
    "Time entries": ["timeEntries"],
    "Invoices and expenses": ["invoices", "invoiceItems", "invoicePayments", "invoiceSettings", "expenses", "expenseCategories"],
    "Time off, holidays, scheduling and approvals": ["timeOff", "timeOffPolicies", "balances", "balanceAssignment", "holidays", "scheduling", "schedulingDeprecated", "approvals"],
    "Reports": ["reports", "expenseReport", "sharedReports"],
};
const roles = ["owner", "admin", "team_manager", "project_manager", "member"];

/** The boundary of the live rules that forbids a measurement. */
export const boundaries = ["an invitation", "an email", "a change of a user", "a production-only host", "a real approval", "a record outside the test workspace"];

class CoverageError extends Error {}

/** The 175 operations, in the order of the table: by domain, then by resource, then as the spec lists them. */
export function operations() {
    const all = JSON.parse(read("spec/surface/operation-parity.json")).operations.map(({ method, path, sdk }) => {
        const name = sdk.replace(/^client\./, ""), resource = name.split(".")[0];
        const domain = Object.keys(domains).find(key => domains[key].includes(resource));
        if (!domain) throw new CoverageError("Add the resource " + resource + " to a domain in scripts/twin/coverage.mjs");
        return { name, resource, domain, method, path };
    });
    const order = Object.values(domains).flat();
    return all.sort((a, b) => order.indexOf(a.resource) - order.indexOf(b.resource));
}

/** Every recording: the cassettes of the agreement gate and the measured recordings with rows. */
export function recordingFiles() {
    const measured = measuredFolders.flatMap(folder => readdirSync(new URL(folder, root)).filter(name => name.endsWith(".json")).sort().map(name => folder + name));
    return [...[...recordingInventory().records.values()].sort((a, b) => b.calls - a.calls).map(({ cassette }) => cassette), ...measured];
}

/** Replays the recordings on threads. VERIFY_MAX_WORKERS caps them. */
export async function replayAll(files) {
    const queue = [...files], results = new Map();
    const threads = Math.min(Number(process.env.VERIFY_MAX_WORKERS) || 4, availableParallelism(), files.length);
    const workers = Array.from({ length: threads }, () => new Worker(new URL("coverage-replay.mjs", import.meta.url), { workerData: { coverage: true } }));
    try {
        await Promise.all(workers.map(worker => new Promise((resolve, reject) => {
            const next = () => queue.length ? worker.postMessage(queue.shift()) : resolve();
            worker.on("error", reject).on("message", ({ file, error, ...found }) => {
                if (error) return reject(new CoverageError(error));
                results.set(file, found);
                next();
            });
            next();
        })));
    } finally {
        await Promise.all(workers.map(worker => worker.terminate()));
    }
    return files.map(file => results.get(file));
}

/** The recorded successes that do not match, by cause, the largest group first. A sealed recording states no cause. */
const causesOf = facts => [...Map.groupBy(facts.filter(({ result, why }) => result !== "same" && why), ({ result, why }) => result + ": " + why)]
    .map(([, group]) => ({ rows: sum(group), result: group[0].result, why: group[0].why.replace(/\s+/g, " ").slice(0, 240), example: group[0].example }))
    .sort((a, b) => a.result.localeCompare(b.result, "en") || b.rows - a.rows);

/** One entry for each operation, from the facts of every recording (coverage-replay.mjs, `collector`). */
export function coverage(list, results) {
    const shown = new Map();
    for (const [action, known] of results.flatMap(result => result.shown)) {
        if (!shown.has(action)) shown.set(action, new Set());
        for (const field of known) shown.get(action).add(field);
    }
    const facts = Map.groupBy(results.flatMap(result => result.facts), ({ action }) => action);
    const unknown = [...facts.keys()].filter(action => !list.some(({ name }) => name === action));
    if (unknown.length) throw new CoverageError("A recording names an operation that the spec does not have: " + unknown.join(", "));
    return list.map(({ name, domain, resource, method, path }) => {
        // A field that the twin sends and that no recorded success of the operation has is a guess of the twin.
        const judged = (facts.get(name) ?? []).map(fact => {
            const guessed = fact.unproven.filter(field => !shown.get(name)?.has(field));
            if (guessed.length) return { ...fact, result: "different", why: fact.sealed ? "" : "the twin sends " +
                guessed.slice(0, 4).join(", ") + (guessed.length > 4 ? " and " + (guessed.length - 4) + " more" : "") + ", which no recorded reply has" };
            return fact.bare && fact.unproven.length ? { ...fact, result: "not compared", why: fact.sealed ? "" : "the recording does not keep the reply" } : fact;
        });
        const accepted = judged.filter(({ status }) => success(status)), refused = judged.filter(({ status }) => !success(status));
        const compared = accepted.filter(({ result }) => result !== "not compared"), same = compared.filter(({ result }) => result === "same");
        // The proof must show fields: an empty list or a bare ID proves nothing. Only when no recorded success shows a
        // field may the proof be a success without a body.
        const needsFields = [...shown.get(name) ?? []].some(field => !/^(?:\[\])?\.id /.test(field));
        const proofs = same.filter(({ sealed, weight, bare }) => !sealed && (weight > 0 || (!needsFields && bare)));
        const [proof] = proofs.toSorted((a, b) => b.weight - a.weight);
        const kinds = [...Map.groupBy(refused.filter(({ result }) => result !== "not compared"), ({ status, code }) => status + (code === null ? "" : "/" + code))]
            .sort(([a], [b]) => a.localeCompare(b, "en", { numeric: true }))
            .map(([kind, group]) => ({ kind, compared: sum(group), same: sum(group.filter(({ result }) => result === "same")) }));
        // The proof is a cassette, and every full reply that shows fields differs from the twin's.
        const full = compared.filter(({ reduced, weight }) => !reduced && weight > 0);
        const [difference] = proof?.reduced && !full.some(({ result }) => result === "same") ? causesOf(full) : [];
        return { name, domain, resource, method, path, answered: Boolean(proof), ...(proof && { proof: proof.example, proofFields: proof.weight }),
            ...(difference && { onlyReduced: { rows: sum(full), rowsOfCause: difference.rows, why: difference.why, example: difference.example } }),
            success: { recorded: sum(accepted), compared: sum(compared), same: sum(same) },
            refusals: kinds,
            roles: { answered: roles.filter(role => proofs.some(fact => fact.role === role)),
                notAnswered: roles.filter(role => compared.some(fact => fact.role === role) && !proofs.some(fact => fact.role === role)) },
            ...(!proof && { acceptedOtherwise: sum(judged.filter(fact => fact.accepted && fact.result === "different")), withoutFields: sum(same) }),
            causes: causesOf(accepted).slice(0, 3) };
    });
}

/**
 * Marks an operation that the twin answers although no recorded success could be compared. Only an operation that
 * needs no record and no body can be asked without a recording.
 */
export async function askWithoutRecording(entries) {
    const twin = createClockifyEmulator({ role: "owner", plan: "ENTERPRISE", rateLimit: false });
    try {
        for (const entry of entries) {
            const path = entry.path.replace("{workspaceId}", twin.workspaceId);
            if (entry.answered || entry.success.compared || path.includes("{")) continue;
            const { ok } = await twin.fetch(path, { method: entry.method, ...(entry.method !== "GET" && { body: "{}", headers: { "Content-Type": "application/json" } }) });
            if (ok) entry.withoutRecording = true;
        }
        return entries;
    } finally {
        await twin.close();
    }
}

/** The problems of the reasons file against the computed table. */
export function reasonProblems(entries, reasons) {
    const problems = [];
    for (const { name, answered } of entries) {
        if (!answered && !Object.hasOwn(reasons, name)) problems.push(name + " has neither an answer with a recording behind it nor a reason");
        if (answered && Object.hasOwn(reasons, name)) problems.push(name + " has a stale reason: the twin now answers it");
    }
    for (const [name, { kind, boundary, reason, ...rest }] of Object.entries(reasons)) {
        const invalid = !entries.some(entry => entry.name === name) ? "is not an operation of the spec"
            : !["open", "cannot be measured"].includes(kind) ? 'needs the kind "open" or "cannot be measured"'
            : typeof reason !== "string" || !reason.trim() ? "needs a reason"
            : kind === "cannot be measured" && !boundaries.includes(boundary) ? "needs a boundary: " + boundaries.join(", ")
            : Object.keys(rest).length || (kind === "open" && boundary !== undefined) ? "has a key that this file does not use" : undefined;
        if (invalid) problems.push(name + " " + invalid);
    }
    return problems;
}

export const count = (entries, reasons) => ({ operations: entries.length, answered: entries.filter(({ answered }) => answered).length,
    cannotBeMeasured: entries.filter(({ name, answered }) => !answered && reasons[name]?.kind === "cannot be measured").length,
    open: entries.filter(({ name, answered }) => !answered && reasons[name]?.kind !== "cannot be measured").length,
    onlyReduced: entries.filter(({ onlyReduced }) => onlyReduced).length });

const link = reference => {
    const [file, row] = reference.split("#rows/");
    return "[" + file.split("/").at(-1).replace(/\.json$/, "") + " row " + row + "](../" + file + ")";
};
const cell = text => text.replaceAll("|", "\\|").replaceAll("<", "&lt;").replaceAll("{", "&#123;");
const roleName = role => role.replace("_", " ");
const number = value => value.toLocaleString("en-US");

function refusalCell(kinds) {
    if (!kinds.length) return "none recorded";
    const missing = kinds.filter(({ same }) => !same).map(({ kind }) => kind);
    return (kinds.length - missing.length) + " of " + kinds.length +
        (missing.length ? ", not " + missing.slice(0, 3).join(", ") + (missing.length > 3 ? " and " + (missing.length - 3) + " more" : "") : "");
}

/** The first lines tell what the table proves; the reader finds each operation under its resource. */
export function renderTable(entries, reasons) {
    const totals = count(entries, reasons);
    const lines = ["# What the twin answers", "",
        "<!-- Generated by scripts/twin/coverage.mjs --write. Do not edit. -->", "",
        "This table lists all " + totals.operations + " operations of the [corrected spec](../spec/corrected/clockify.corrected.openapi.yaml). " +
        "It tells which of them the [twin](testkit.md) answers with a recorded Clockify reply behind the answer.", "",
        "| State | Operations |", "| --- | ---: |",
        "| Answered, with a recording as the proof | " + totals.answered + " |",
        "| Cannot be measured | " + totals.cannotBeMeasured + " |",
        "| Open | " + totals.open + " |", "",
        "For " + totals.onlyReduced + " of the answered operations, only the reduced reply of a cassette matches. " +
        "The table marks them `yes, reduced reply`, and [their differences](#only-a-reduced-reply-matches) are listed below.", "",
        "The script sends every recorded request to the twin and compares the two replies. No state is written by hand.", "",
        "- **Success.** `yes` means that at least one recorded successful request gets the recorded status and the recorded fields from the twin. " +
        "Each field must have a type that a recording shows. A field that no recording shows is a difference. " +
        "A difference names a field by its path, with the type when the type matters; `[]` stands for the items of a list. " +
        "The cassettes keep a fixed set of fields, and a field outside that set is not compared there. `yes, no body` means that no recorded success shows a body, so only the status is compared. " +
        "`yes, reduced reply` means that only a cassette matches: the twin's reply differs from every full recorded reply that shows fields.",
        "- **Rows that match.** The recorded successes that match, of those that can be compared. A row cannot be compared when the recorder " +
        "kept only a summary of the reply, or when the request names a record that the recording does not show.",
        "- **Refusals.** The kinds of recorded refusal, by HTTP status and body code, that the twin gives for at least one recorded request.",
        "- **Roles.** The roles with a matching success. `not` lists the roles for which a recorded success has no match.",
        "- **Proof.** One recorded row that matches. The link opens the recording; the number is the zero-based index in its `rows`.", "",
        "The counts of each kind and the largest differences are in [twin-coverage.json](../" + data + "). " +
        "The table compares statuses, body codes and fields. [Emulator agreement](emulator-agreement.md) compares roles, plans and settings in more detail.", "",
        "Some recordings are held out to score the twin. Their rows count in the numbers. The table shows none of their differences, and none of them is a proof."];
    const without = entries.filter(({ answered }) => !answered);
    const kindOf = name => reasons[name]?.kind ?? "open";
    const list = (kind, title, intro, text) => {
        const found = without.filter(({ name }) => kindOf(name) === kind);
        lines.push("", "## " + title, "", found.length ? intro : "None.");
        for (const [domain, group] of Map.groupBy(found, entry => entry.domain)) {
            lines.push("", "### " + title + ": " + domain, "");
            for (const entry of group) lines.push("- `" + entry.name + "` (" + entry.method + " `" + entry.path + "`). " + text(entry));
        }
    };
    list("open", "Open", "The twin gives none of these operations a success with a recording behind it. Each one needs a fix in the twin, a recording, or both.",
        ({ name, causes: [cause], acceptedOtherwise, withoutFields, withoutRecording }) => cell(reasons[name]?.reason ?? "No reason is written.") +
            (withoutFields ? " " + number(withoutFields) + " recorded successes match, but none of them shows a field." : "") +
            (acceptedOtherwise ? " The twin accepts " + number(acceptedOtherwise) + " recorded requests and answers them in another way than Clockify." : "") +
            (withoutRecording ? " The twin answers a plain request with a success, and no recording shows Clockify's reply." : "") +
            (cause ? (cause.result === "different" ? " Largest difference: " : " Not compared: ") + number(cause.rows) + (cause.rows === 1 ? " row, " : " rows, ") +
                cell(cause.why).replace(/\.$/, "") + " (" + link(cause.example) + ")." : ""));
    list("cannot be measured", "Cannot be measured", "The rules for live calls forbid a successful request. The twin gives no success either. The table below counts the recorded refusals.",
        ({ name }) => "Boundary: " + cell(reasons[name].boundary) + ". " + cell(reasons[name].reason));
    const reduced = entries.filter(({ onlyReduced }) => onlyReduced);
    lines.push("", "## Only a reduced reply matches", "", reduced.length ? "The twin answers these operations as a cassette shows them. " +
        "The full recorded replies have a difference that the cassette cannot show. Each line gives the largest one." : "None.", "");
    for (const { name, onlyReduced: { rows, rowsOfCause, why, example } } of reduced) {
        lines.push("- `" + name + "`. Full replies that match: 0 of " + number(rows) + ". Largest difference: " +
            number(rowsOfCause) + (rowsOfCause === 1 ? " row, " : " rows, ") + cell(why).replace(/\.$/, "") + " (" + link(example) + ").");
    }
    lines.push("", "## All operations");
    for (const [resource, group] of Map.groupBy(entries, entry => entry.resource)) {
        lines.push("", "### `" + resource + "`", "", "| Operation | Success | Rows that match | Refusals | Roles | Proof |", "| --- | --- | ---: | --- | --- | --- |");
        for (const { name, answered, success: rows, refusals, roles: { answered: held, notAnswered }, proof, proofFields, onlyReduced } of group) {
            lines.push("| " + ["`" + name.slice(resource.length + 1) + "`", answered ? (onlyReduced ? "yes, reduced reply" : proofFields ? "yes" : "yes, no body") : kindOf(name),
                rows.compared ? number(rows.same) + " of " + number(rows.compared) : "none compared", refusalCell(refusals),
                [held.map(roleName).join(", "), notAnswered.length ? "not " + notAnswered.map(roleName).join(", ") : ""].filter(Boolean).join("; ") || "—",
                proof ? link(proof) : "—"].join(" | ") + " |");
        }
    }
    return lines.join("\n") + "\n";
}

export const renderData = (entries, reasons) => JSON.stringify({ schemaVersion: 1, counts: count(entries, reasons) }, null, 2).slice(0, -2) +
    ',\n  "operations": [\n' + entries.map(entry => "    " + JSON.stringify(entry)).join(",\n") + "\n  ]\n}\n";

export const render = (entries, reasons) => [[table, renderTable(entries, reasons)], [data, renderData(entries, reasons)]];

/** What fails `--check`: a problem of the reasons, or a generated file that differs from the computed one. */
export function failures(entries, reasons, contents) {
    return [...reasonProblems(entries, reasons), ...render(entries, reasons).filter(([file, text]) => contents(file) !== text)
        .map(([file]) => file + " is not current. Run node scripts/twin/coverage.mjs --write")];
}

async function main(args) {
    const [mode = "--check"] = args;
    if (args.length > 1 || !["--check", "--write"].includes(mode)) throw new CoverageError("use --check or --write");
    const entries = await askWithoutRecording(coverage(operations(), await replayAll(recordingFiles())));
    const reasons = JSON.parse(read(reasonsFile));
    if (mode === "--write") for (const [file, text] of render(entries, reasons)) writeFileSync(new URL(file, root), text);
    const totals = count(entries, reasons);
    console.log("Twin coverage: " + totals.answered + " of " + totals.operations + " operations are answered with a recording, " +
        totals.cannotBeMeasured + " cannot be measured, " + totals.open + " are open.");
    const failed = failures(entries, reasons, file => existsSync(new URL(file, root)) ? read(file) : undefined);
    if (failed.length) throw new CoverageError(failed.join("\n"));
}

if (isDirectInvocation(process.argv[1], import.meta.filename)) {
    try {
        await main(process.argv.slice(2));
    } catch (error) {
        console.error(error instanceof CoverageError ? error.message : error);
        process.exitCode = 1;
    }
}
