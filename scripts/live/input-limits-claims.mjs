#!/usr/bin/env node
// Writes the observed .input-<case>.outcome/.message claims of the input-limits recordings into the operation sources
// (spec/model/operations/*.json, errors family). It replaces the claims it wrote before, so a new recording can be
// cited by running it again. The first row of each operation and case decides; scripts/model/measured.mjs verifies.
//
// The repeat run (input-limits-repeats.json, scripts/live/input-limits-repeats-probe.mjs) sent three refused inputs that
// break two rules five times each. Clockify names one broken rule at random, so a single row is no claim of its message:
// where the five sends were one request, the owner claim becomes { oneOf, samples } citing all five; where they were not,
// and for the other roles' single sends, only the status and code are claimed. The repeat run also set a USER field's
// value past 3000 characters with the owner and the admin key on the same field and user; those two rows decide that
// case, and the other roles' rows (made on another field) are not claimed.
//
// Usage: node scripts/live/input-limits-claims.mjs
import { readFileSync, writeFileSync } from "node:fs";

const root = new URL("../../", import.meta.url);
export const FILES = ["spec/evidence/recordings/input-limits.json", "spec/evidence/recordings/input-limits-more.json",
    ...["admin", "team-manager", "project-manager", "member"].flatMap((role) =>
        [`spec/evidence/recordings/input-limits-${role}.json`, `spec/evidence/recordings/input-limits-${role}-more.json`])];
const REPEATS = "spec/evidence/recordings/input-limits-repeats.json";
const REPEATS_ADMIN = "spec/evidence/recordings/input-limits-repeats-admin.json";
const LIKE_FOR_LIKE = "updateUserCustomFieldValue value-length-3001";
const STATEMENT = "A write whose input is the named limit case was answered with this status and code.";
const MESSAGE = "A write whose input is the named limit case was answered with this message.";

// The probe's own record names (zz-measure-*) become the verifier's {name} slot, so a message template holds for any name.
const template = (message) => message.replace(/zz-measure-[a-z0-9-]+/g, "{name}");
const answer = (row) => ({ status: row.status, code: row.response?.code ?? null, message: row.response?.message ?? null });
const key = (variant) => JSON.stringify(variant);

// The repeat run's groups of five sends: operation and input to the rows (with their indexes).
function repeatGroups(recording) {
    const groups = new Map();
    recording.rows.forEach((row, index) => {
        if (typeof row.entity?.input !== "string" || !/\.\d+$/.test(row.case)) return;
        const name = row.operationId + " " + row.entity.input;
        groups.set(name, [...(groups.get(name) ?? []), { row, index }]);
    });
    return groups;
}

export function inputClaims(file, recording, { random = new Set(), skip = new Set() } = {}) {
    const seen = new Set(), claims = new Map();
    recording.rows.forEach((row, index) => {
        const input = row.entity?.input;
        if (typeof input !== "string" || seen.has(row.operationId + " " + input)) return;
        seen.add(row.operationId + " " + input);
        if (skip.has(row.operationId + " " + input)) return;
        const { role } = recording.context;
        const context = { role, plan: recording.context.plan, tokenType: "apiKey", environment: "developer", state: { input } };
        const evidence = [{ kind: "recording", rows: [`${file}#rows/${index}`] }];
        const id = `${row.operationId}.input-${input}${role === "owner" ? "" : ".as-" + role.replace("_", "-")}`;
        const code = row.status >= 400 && Number.isInteger(row.response?.code) ? { code: row.response.code } : {};
        const list = claims.get(row.operationId) ?? [];
        list.push({ id: id + ".outcome", family: "errors", subject: "outcome", statement: STATEMENT, context, label: "observed",
            value: { status: row.status, ...code }, evidence });
        if (row.status >= 400 && typeof row.response?.message === "string" && !random.has(row.operationId + " " + input))
            list.push({ id: id + ".message", family: "errors", subject: "message", of: id + ".outcome", statement: MESSAGE, context,
                label: "observed", value: { template: template(row.response.message) }, evidence });
        claims.set(row.operationId, list);
    });
    return claims;
}

// The owner claims of the repeat run: one-of answers, and the like-for-like custom-field value case.
export function repeatClaims(recording) {
    const random = new Set(), claims = new Map();
    const add = (op, claim) => claims.set(op, [...(claims.get(op) ?? []), claim]);
    const context = (input) => ({ role: recording.context.role, plan: recording.context.plan, tokenType: "apiKey", environment: "developer",
        state: { input } });
    for (const [name, group] of repeatGroups(recording)) {
        const variants = [...new Map(group.map(({ row }) => [key(answer(row)), answer(row)])).values()];
        if (variants.length < 2) continue;
        random.add(name);
        const [op, input] = name.split(" ");
        const oneRequest = new Set(group.map(({ row }) => JSON.stringify(row.request))).size === 1;
        if (oneRequest) add(op, { id: `${op}.input-${input}.outcome`, family: "errors", subject: "outcome", statement: STATEMENT,
            context: context(input), label: "observed", value: { oneOf: variants, samples: group.length },
            evidence: [{ kind: "recording", rows: group.map(({ index }) => `${REPEATS}#rows/${index}`) }] });
    }
    return { random, claims };
}

function main() {
    const read = (file) => JSON.parse(readFileSync(new URL(file, root)));
    const all = new Map();
    const merge = (claims) => {
        for (const [op, list] of claims) {
            const known = new Set((all.get(op) ?? []).map((c) => c.id));
            all.set(op, [...(all.get(op) ?? []), ...list.filter((c) => !known.has(c.id))]);
        }
    };
    const repeats = repeatClaims(read(REPEATS));
    merge(repeats.claims);
    const likeForLike = new Set([LIKE_FOR_LIKE]);
    merge(inputClaims(REPEATS, { ...read(REPEATS), rows: read(REPEATS).rows.map((row) =>
        likeForLike.has(row.operationId + " " + row.entity?.input) ? row : {}) }));
    merge(inputClaims(REPEATS_ADMIN, read(REPEATS_ADMIN)));
    for (const file of FILES) merge(inputClaims(file, read(file), { random: repeats.random, skip: likeForLike }));
    let count = 0;
    for (const [op, list] of all) {
        const path = new URL(`spec/model/operations/${op}.json`, root);
        const source = JSON.parse(readFileSync(path));
        const kept = (source.claims.errors ?? []).filter((c) => !/\.input-[^.]+(\.as-[a-z-]+)?\.(outcome|message)$/.test(c.id));
        source.claims.errors = [...kept, ...list];
        writeFileSync(path, JSON.stringify(source, null, 2) + "\n");
        count += list.length;
    }
    console.log(`${count} claims on ${all.size} operations`);
}

if (import.meta.url === `file://${process.argv[1]}`) main();
