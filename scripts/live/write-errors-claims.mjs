#!/usr/bin/env node
// Turns the rows of write-errors recordings (scripts/live/write-refusals-probe.mjs) into observed errors claims: one
// outcome claim (status and code) and, for a refusal with a message, one message claim per probe row. Registers each
// recording in the ledger and the twin's pinned inputs. Rerunning replaces the claims it wrote before.
//
// Usage: node scripts/live/write-errors-claims.mjs spec/evidence/recordings/write-errors-<area>.json …
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { probeStatements } from "../model/measured.mjs";

const root = new URL("../../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");
const write = (path, data) => writeFileSync(new URL(path, root), JSON.stringify(data, null, 2) + "\n");
const catalog = JSON.parse(read("spec/surface/operation-parity.json")).operations;
const routes = new Map(catalog.map((op) => [op.method + " " + op.path, op.operationId]));
const sha = (text) => createHash("sha256").update(text).digest("hex");
const slug = (text) => text.replace(/[^A-Za-z0-9_-]+/g, "-");

export function claimsFor(file, data) {
    const out = new Map();
    for (const [index, row] of data.rows.entries()) {
        const state = row.entity;
        if (!state?.probe) continue;
        const operationId = routes.get(row.method + " " + row.path);
        if (!operationId) throw new Error("Unknown route " + row.method + " " + row.path);
        const role = row.role ?? data.context.role;
        const context = { role, plan: data.context.plan, tokenType: data.context.tokenType, environment: "developer", state };
        const base = [operationId, state.probe + (state.field ? "-" + slug(state.field) : "") + (role !== "owner" ? "-" + role : "")].join(".");
        const [statement, message] = probeStatements[state.probe];
        const evidence = [{ kind: "recording", rows: [`${file}#rows/${index}`] }];
        const code = row.status >= 400 && Number.isInteger(row.response?.code) ? row.response.code : undefined;
        const list = out.get(operationId) ?? [];
        list.push({ id: base + ".outcome", family: "errors", subject: "outcome", statement, context, label: "observed",
            value: { status: row.status, ...(code !== undefined && { code }) }, evidence });
        if (row.status >= 300 && typeof row.response?.message === "string" &&
            !varyingMessages.has([operationId, state.probe, state.field ?? "", role].join("|"))) {
            list.push({ id: base + ".message", family: "errors", subject: "message", of: base + ".outcome", statement: message, context, label: "observed",
                value: { template: row.response.message }, evidence });
        }
        out.set(operationId, list);
    }
    return out;
}

// The twin answers an owner's write whose body is an empty object the way Clockify did (testkit/emulator.mjs), for each
// operation with exactly one measured answer. Expense create and update are left out: their multipart bodies are
// validated in no fixed order (two runs named different missing fields).
const sdkAction = new Map(catalog.map((op) => [op.operationId, op.sdk.replace(/^client\./, "")]));
const unstable = new Set(["createExpense", "updateExpense"]);
// Clockify picks one violation at random when a body breaks several rules. Five samples per role and probe
// (scripts/live/write-refusals-probe.mjs --minimal --all-roles --repeat 5, spec/evidence/samples/write-refusals-repeat-*.json)
// never varied the status or code, but some operation|probe|field|role groups gave more than one message. Those keep no
// single message claim and no twin answer until the claim value can hold the set of answers.
export function varyingMessageGroups(samples) {
    const seen = new Map();
    for (const data of samples) {
        for (const row of data.rows) {
            if (!row.entity?.probe) continue;
            const key = [row.operationId, row.entity.probe, row.entity.field ?? "", row.role ?? data.context.role].join("|");
            seen.set(key, (seen.get(key) ?? new Set()).add(row.response?.message ?? ""));
        }
    }
    return new Set([...seen].filter(([, messages]) => messages.size > 1).map(([key]) => key));
}
const samplesDir = new URL("spec/evidence/samples/", root);
const varyingMessages = varyingMessageGroups(readdirSync(samplesDir).filter((n) => /^write-refusals-repeat-[a-z]+\.json$/.test(n))
    .map((n) => JSON.parse(readFileSync(new URL(n, samplesDir), "utf8"))));
const AREAS = ["approvals", "calendar", "config", "expenses", "expenses-roles", "invoices", "people", "timeoff"];
// Clockify picks one of several violations at random when a body has more than one, so an operation whose owner and
// admin answers to the same empty body differ has no single answer and stays out of the table.
export function twinTable(recordings) {
    const seen = new Map();
    for (const data of recordings) {
        for (const row of data.rows) {
            const role = row.role ?? data.context.role;
            if (row.entity?.probe !== "empty-body" || !["owner", "admin"].includes(role)) continue;
            const operationId = routes.get(row.method + " " + row.path);
            if (unstable.has(operationId) || varyingMessages.has([operationId, "empty-body", "", role].join("|"))) continue;
            const answer = { status: row.status, code: row.response?.code ?? null, message: row.response?.message ?? null };
            seen.set(operationId, [...(seen.get(operationId) ?? []), answer]);
        }
    }
    const table = {};
    for (const [operationId, answers] of seen) {
        const [first] = answers;
        if (first.status < 400 || answers.some((a) => JSON.stringify(a) !== JSON.stringify(first))) continue;
        table[sdkAction.get(operationId)] = first;
    }
    return Object.fromEntries(Object.entries(table).sort(([a], [b]) => a.localeCompare(b)));
}

function main(files) {
    const ledger = JSON.parse(read("spec/evidence/live-probe-ledger.json"));
    const pins = JSON.parse(read("scripts/twin/baseline-inputs.json"));
    for (const file of files) {
        const text = read(file);
        const data = JSON.parse(text);
        const entry = { cassette: file, sha256: sha(text), feature: "outcomes", pool: "measured", calls: data.rows.length };
        const at = ledger.additional.findIndex((r) => r.cassette === file);
        if (at >= 0) ledger.additional[at] = entry;
        else {
            ledger.additional.push(entry);
            ledger.additional.sort((a, b) => a.cassette.localeCompare(b.cassette));
        }
        pins[file] = sha(text);
        for (const [operationId, claims] of claimsFor(file, data)) {
            const path = `spec/model/operations/${operationId}.json`;
            const model = JSON.parse(read(path));
            const kept = model.claims.errors.filter((c) => !c.evidence.some((e) => e.rows?.some((r) => r.startsWith(file + "#"))));
            const seen = new Set(kept.map((c) => c.id));
            for (const c of claims) if (seen.has(c.id)) throw new Error("Duplicate claim id " + c.id);
            model.claims.errors = [...kept, ...claims];
            write(path, model);
        }
    }
    const all = readdirSync(new URL("spec/evidence/recordings/", root)).filter((n) => AREAS.some((a) => n === `write-errors-${a}.json`))
        .map((n) => JSON.parse(read("spec/evidence/recordings/" + n)));
    writeFileSync(new URL("testkit/emulator-write-refusals.mjs", root),
        "// Generated by scripts/live/write-errors-claims.mjs from spec/evidence/recordings/write-errors-*.json. Do not edit.\n" +
        "// An owner's write whose JSON body is an empty object, answered as Clockify answered it (status, body code, message).\n" +
        "export const EMPTY_BODY_REFUSALS = Object.freeze(" + JSON.stringify(twinTable(all), null, 4) + ");\n");
    write("spec/evidence/live-probe-ledger.json", ledger);
    pins["spec/evidence/live-probe-ledger.json"] = sha(read("spec/evidence/live-probe-ledger.json"));
    write("scripts/twin/baseline-inputs.json", Object.fromEntries(Object.entries(pins).sort(([a], [b]) => a.localeCompare(b))));
}

if (import.meta.url === `file://${process.argv[1]}`) main(process.argv.slice(2));
