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
// (scripts/live/write-refusals-probe.mjs --minimal --all-roles --repeat 5, 2026-12-21) never varied the status or code but
// gave more than one message for these operation|probe|field|role groups, so they keep no single message claim until
// the claim value can hold the set of answers.
const varyingMessages = new Set([
    "addInvoiceItem|empty-body||admin",
    "addInvoiceItem|empty-body||member",
    "addInvoiceItem|empty-body||owner",
    "addInvoiceItem|empty-body||project_manager",
    "addInvoiceItem|empty-body||team_manager",
    "addInvoice|empty-body||admin",
    "addInvoice|empty-body||member",
    "addInvoice|empty-body||owner",
    "addInvoice|empty-body||project_manager",
    "addInvoice|empty-body||team_manager",
    "createBalanceAssignment|empty-body||admin",
    "createBalanceAssignment|empty-body||member",
    "createBalanceAssignment|empty-body||owner",
    "createBalanceAssignment|empty-body||project_manager",
    "createBalanceAssignment|empty-body||team_manager",
    "createExpense|empty-body||admin",
    "createExpense|empty-body||member",
    "createExpense|empty-body||owner",
    "createExpense|empty-body||project_manager",
    "createExpense|empty-body||team_manager",
    "createHoliday|empty-body||admin",
    "createHoliday|empty-body||member",
    "createHoliday|empty-body||owner",
    "createHoliday|empty-body||project_manager",
    "createHoliday|empty-body||team_manager",
    "createRecurringAssignment|empty-body||admin",
    "createRecurringAssignment|empty-body||member",
    "createRecurringAssignment|empty-body||owner",
    "createRecurringAssignment|empty-body||project_manager",
    "createRecurringAssignment|empty-body||team_manager",
    "createTimeOffPolicy|empty-body||admin",
    "createTimeOffPolicy|empty-body||member",
    "createTimeOffPolicy|empty-body||owner",
    "createTimeOffPolicy|empty-body||project_manager",
    "createTimeOffPolicy|empty-body||team_manager",
    "createWebhook|empty-body||admin",
    "createWebhook|empty-body||member",
    "createWebhook|empty-body||owner",
    "createWebhook|empty-body||project_manager",
    "createWebhook|empty-body||team_manager",
    "giveUserManagerRole|empty-body||admin",
    "giveUserManagerRole|empty-body||member",
    "giveUserManagerRole|empty-body||owner",
    "giveUserManagerRole|empty-body||project_manager",
    "giveUserManagerRole|empty-body||team_manager",
    "importInvoiceItems|empty-body||member",
    "importInvoiceItems|empty-body||owner",
    "importInvoiceItems|empty-body||project_manager",
    "importInvoiceItems|empty-body||team_manager",
    "publishAssignments|empty-body||admin",
    "publishAssignments|empty-body||owner",
    "publishAssignments|empty-body||project_manager",
    "publishAssignments|empty-body||team_manager",
    "removeUserManagerRole|empty-body||admin",
    "removeUserManagerRole|empty-body||member",
    "removeUserManagerRole|empty-body||owner",
    "removeUserManagerRole|empty-body||project_manager",
    "removeUserManagerRole|empty-body||team_manager",
    "updateExpense|empty-body||admin",
    "updateExpense|empty-body||member",
    "updateExpense|empty-body||owner",
    "updateExpense|empty-body||project_manager",
    "updateExpense|empty-body||team_manager",
    "updateHoliday|empty-body||admin",
    "updateHoliday|empty-body||member",
    "updateHoliday|empty-body||project_manager",
    "updateHoliday|empty-body||team_manager",
    "updateInvoice|empty-body||admin",
    "updateInvoice|empty-body||member",
    "updateInvoice|empty-body||owner",
    "updateInvoice|empty-body||project_manager",
    "updateInvoice|empty-body||team_manager",
    "updateRecurringAssignment|empty-body||admin",
    "updateRecurringAssignment|empty-body||member",
    "updateRecurringAssignment|empty-body||owner",
    "updateRecurringAssignment|empty-body||project_manager",
    "updateRecurringAssignment|empty-body||team_manager",
    "updateTimeOffPolicy|empty-body||admin",
    "updateTimeOffPolicy|empty-body||member",
    "updateTimeOffPolicy|empty-body||owner",
    "updateTimeOffPolicy|empty-body||project_manager",
    "updateTimeOffPolicy|empty-body||team_manager",
    "updateWebhook|empty-body||admin",
    "updateWebhook|empty-body||member",
    "updateWebhook|empty-body||owner",
    "updateWebhook|empty-body||project_manager",
    "updateWebhook|empty-body||team_manager",
]);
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
