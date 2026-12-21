#!/usr/bin/env node
// Turns the rows of write-errors recordings (scripts/live/write-refusals-probe.mjs) into observed errors claims: one
// outcome claim (status and code) and, for a refusal with a message, one message claim per probe row. Registers each
// recording in the ledger and the twin's pinned inputs. Rerunning replaces the claims it wrote before.
//
// Usage: node scripts/live/write-errors-claims.mjs spec/evidence/recordings/write-errors-<area>.json …
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { probeStatements } from "../model/measured.mjs";
import { splitOf } from "../twin/split.mjs";

const root = new URL("../../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");
const write = (path, data) => writeFileSync(new URL(path, root), JSON.stringify(data, null, 2) + "\n");
const catalog = JSON.parse(read("spec/surface/operation-parity.json")).operations;
const routes = new Map(catalog.map((op) => [op.method + " " + op.path, op.operationId]));
const sha = (text) => createHash("sha256").update(text).digest("hex");
const slug = (text) => text.replace(/[^A-Za-z0-9_-]+/g, "-");

// Clockify picks one violation at random when a body breaks several rules. Five sends per role and probe
// (scripts/live/write-refusals-probe.mjs --minimal --all-roles --repeat 5 and --repeat 10, spec/evidence/samples/write-refusals-repeat-*.json)
// never varied the status or code. Where a request's sends (its area row and its repeats) gave more than one message, the
// message claim lists every answer seen and cites every send.
const samplesDir = "spec/evidence/samples/";
export const SAMPLE_FILES = readdirSync(new URL(samplesDir, root)).filter((n) => /^write-refusals-repeat-[a-z]+(?:-10)?\.json$/.test(n)).sort()
    .map((n) => samplesDir + n);
const answerOf = (row) => ({ status: row.status, code: row.response?.code ?? null, message: row.response?.message ?? null });
const groupKey = (operationId, state, role) => [operationId, state.probe, state.field ?? "", role].join("|");
export function sampledGroups(samples) {
    const groups = new Map();
    for (const [file, data] of samples) {
        for (const [index, row] of data.rows.entries()) {
            if (!row.entity?.probe) continue;
            const operationId = routes.get(row.method + " " + row.path);
            const key = groupKey(operationId, row.entity, row.role ?? data.context.role);
            const group = groups.get(key) ?? { rows: [], answers: [] };
            group.rows.push(`${file}#rows/${index}`);
            const answer = answerOf(row);
            if (!group.answers.some((a) => JSON.stringify(a) === JSON.stringify(answer))) group.answers.push(answer);
            groups.set(key, group);
        }
    }
    // Redacted record IDs differ between recordings; answers that differ only in them are one answer.
    const shape = (a) => JSON.stringify({ ...a, message: a.message?.replace(/\b[0-9a-f]{24}\b/g, "{id}") ?? null });
    return new Map([...groups].filter(([, g]) => new Set(g.answers.map(shape)).size > 1));
}
const AREAS = ["approvals", "calendar", "config", "expenses", "expenses-roles", "invoices", "people", "timeoff"];
const AREA_FILES = AREAS.map((area) => `spec/evidence/recordings/write-errors-${area}.json`);
// Every send counts: the area recording's row and its five repeats.
const varying = sampledGroups([...AREA_FILES, ...SAMPLE_FILES].map((file) => [file, JSON.parse(read(file))]));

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
        const sampled = varying.get(groupKey(operationId, state, role));
        if (sampled) {
            list.push({ id: base + ".message", family: "errors", subject: "message", of: base + ".outcome", statement: message, context, label: "observed",
                value: { oneOf: sampled.answers, samples: sampled.rows.length }, evidence: [{ kind: "recording", rows: sampled.rows }] });
        } else if (row.status >= 300 && typeof row.response?.message === "string") {
            list.push({ id: base + ".message", family: "errors", subject: "message", of: base + ".outcome", statement: message, context, label: "observed",
                value: { template: row.response.message }, evidence });
        }
        out.set(operationId, list);
    }
    return out;
}

// The twin answers an owner's write whose body is an empty object the way Clockify did (testkit/emulator.mjs): the one
// answer, or the first of several. Expense create and update are left out: their multipart bodies were validated in no
// fixed order across separate runs as well. `roles` lists every role key whose empty-body sends (area recordings and
// repeat samples) all got the owner's status and code, and among their messages the one the twin gives.
const sdkAction = new Map(catalog.map((op) => [op.operationId, op.sdk.replace(/^client\./, "")]));
const unstable = new Set(["createExpense", "updateExpense"]);
const ROLE_ORDER = ["owner", "admin", "team_manager", "project_manager", "member"];
export function twinTable(recordings, samples = []) {
    const table = {};
    for (const data of recordings) {
        for (const row of data.rows) {
            if (row.entity?.probe !== "empty-body" || (row.role ?? data.context.role) !== "owner" || row.status < 400) continue;
            const operationId = routes.get(row.method + " " + row.path);
            if (unstable.has(operationId)) continue;
            table[sdkAction.get(operationId)] = varying.get(groupKey(operationId, row.entity, "owner"))?.answers[0] ?? answerOf(row);
        }
    }
    const sent = new Map();
    for (const data of [...recordings, ...samples]) {
        for (const row of data.rows) {
            if (row.entity?.probe !== "empty-body") continue;
            const key = sdkAction.get(routes.get(row.method + " " + row.path)) + "|" + (row.role ?? data.context.role);
            sent.set(key, [...(sent.get(key) ?? []), answerOf(row)]);
        }
    }
    for (const [action, answer] of Object.entries(table)) {
        answer.roles = ROLE_ORDER.filter((role) => {
            const answers = sent.get(action + "|" + role);
            return answers?.length && answers.every((a) => a.status === answer.status && a.code === answer.code) &&
                answers.some((a) => a.message === answer.message);
        });
    }
    return Object.fromEntries(Object.entries(table).sort(([a], [b]) => a.localeCompare(b)));
}

// The twin answers a write whose well-formed path ID names no record it holds the way Clockify answered the missing-id
// probe (testkit/emulator.mjs): per operation, path parameter and role key, the status and code every send got and the
// first message seen, with the probe's ID in the message replaced by {id}. A role whose sends disagreed is left out.
// Only tuning-split files feed it (scripts/twin/split.mjs), so twin:measured's held-out sessions stay unseen.
export function missingIdTable(files) {
    const sent = new Map();
    for (const data of files.filter(([file]) => splitOf(file) === "tuning").map(([, data]) => data)) {
        for (const row of data.rows) {
            if (row.entity?.probe !== "missing-id" || !row.entity.field) continue;
            const action = sdkAction.get(routes.get(row.method + " " + row.path));
            const id = (row.request?.path ?? "").split("/")[row.path.split("/").indexOf("{" + row.entity.field + "}")];
            if (!action || !id) continue;
            const answer = answerOf(row);
            if (typeof answer.message === "string") answer.message = answer.message.replaceAll(id, "{id}");
            const key = [action, row.entity.field, row.role ?? data.context.role].join("|");
            sent.set(key, [...(sent.get(key) ?? []), answer]);
        }
    }
    const table = {};
    for (const [key, answers] of [...sent].sort(([a], [b]) => a.localeCompare(b))) {
        const [action, field, role] = key.split("|");
        const [first] = answers;
        if (!answers.every((a) => a.status === first.status && a.code === first.code)) continue;
        ((table[action] ??= {})[field] ??= {})[role] = first;
    }
    return table;
}

export const missingIdFiles = () => [...AREA_FILES, ...SAMPLE_FILES].map((file) => [file, JSON.parse(read(file))]);

export function writeTwinTable() {
    const all = readdirSync(new URL("spec/evidence/recordings/", root)).filter((n) => AREAS.some((a) => n === `write-errors-${a}.json`))
        .map((n) => JSON.parse(read("spec/evidence/recordings/" + n)));
    const samples = SAMPLE_FILES.map((file) => JSON.parse(read(file)));
    writeFileSync(new URL("testkit/emulator-write-refusals.mjs", root),
        "// Generated by scripts/live/write-errors-claims.mjs from spec/evidence/recordings/write-errors-*.json and\n" +
        "// spec/evidence/samples/write-refusals-repeat-*.json. Do not edit.\n" +
        "// A write whose JSON body is an empty object, answered as Clockify answered it (status, body code, message), for the roles listed.\n" +
        "export const EMPTY_BODY_REFUSALS = Object.freeze(" + JSON.stringify(twinTable(all, samples), null, 4) + ");\n" +
        "// A write whose well-formed path ID names no record, answered as Clockify answered it: action, path parameter, role key.\n" +
        "export const MISSING_ID_REFUSALS = Object.freeze(" + JSON.stringify(missingIdTable(missingIdFiles()), null, 4) + ");\n");
}

function main(files) {
    const ledger = JSON.parse(read("spec/evidence/live-probe-ledger.json"));
    const pins = JSON.parse(read("scripts/twin/baseline-inputs.json"));
    for (const file of SAMPLE_FILES) {
        const text = read(file);
        const entry = { cassette: file, sha256: sha(text), feature: "outcomes", pool: "measured", calls: JSON.parse(text).rows.length };
        ledger.additional = [...ledger.additional.filter((r) => r.cassette !== file), entry].sort((a, b) => a.cassette.localeCompare(b.cassette));
        pins[file] = sha(text);
    }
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
            const ids = new Set(claims.map((c) => c.id));
            const kept = model.claims.errors.filter((c) => !c.evidence.some((e) => e.rows?.some((r) => r.startsWith(file + "#"))) &&
                !(ids.has(c.id) && c.evidence.some((e) => e.rows?.some((r) => r.startsWith(samplesDir)))));
            const seen = new Set(kept.map((c) => c.id));
            for (const c of claims) if (seen.has(c.id)) throw new Error("Duplicate claim id " + c.id);
            model.claims.errors = [...kept, ...claims];
            write(path, model);
        }
    }
    // A varying group no area recording has a row for (the owner's empty expense bodies were left out of the full matrix)
    // takes its outcome from its first send.
    const covered = new Set(files.flatMap((file) => [...claimsFor(file, JSON.parse(read(file))).values()].flat().map((c) => c.id)));
    for (const file of SAMPLE_FILES) {
        const data = JSON.parse(read(file));
        for (const [operationId, claims] of claimsFor(file, data)) {
            const fresh = claims.filter((c) => !covered.has(c.id) && (c.subject === "message" ? c.value.oneOf : claims.some((m) => m.of === c.id && m.value.oneOf)));
            if (!fresh.length) continue;
            fresh.forEach((c) => covered.add(c.id));
            const path = `spec/model/operations/${operationId}.json`;
            const model = JSON.parse(read(path));
            const ids = new Set(fresh.map((c) => c.id));
            model.claims.errors = [...model.claims.errors.filter((c) => !ids.has(c.id)), ...fresh];
            write(path, model);
        }
    }
    writeTwinTable();
    write("spec/evidence/live-probe-ledger.json", ledger);
    pins["spec/evidence/live-probe-ledger.json"] = sha(read("spec/evidence/live-probe-ledger.json"));
    write("scripts/twin/baseline-inputs.json", Object.fromEntries(Object.entries(pins).sort(([a], [b]) => a.localeCompare(b))));
}

if (import.meta.url === `file://${process.argv[1]}`) main(process.argv.slice(2));
