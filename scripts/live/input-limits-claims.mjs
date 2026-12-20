#!/usr/bin/env node
// Writes the observed .input-<case>.outcome/.message claims of the input-limits recordings into the operation sources
// (spec/model/operations/*.json, errors family). It replaces the claims it wrote before, so a new recording can be
// cited by running it again. The first row of each operation and case decides; scripts/model/measured.mjs verifies.
//
// Usage: node scripts/live/input-limits-claims.mjs
import { readFileSync, writeFileSync } from "node:fs";

const root = new URL("../../", import.meta.url);
export const FILES = ["spec/evidence/recordings/input-limits.json", "spec/evidence/recordings/input-limits-more.json",
    ...["admin", "team-manager", "project-manager", "member"].flatMap((role) =>
        [`spec/evidence/recordings/input-limits-${role}.json`, `spec/evidence/recordings/input-limits-${role}-more.json`])];
const STATEMENT = "A write whose input is the named limit case was answered with this status and code.";
const MESSAGE = "A write whose input is the named limit case was answered with this message.";

export function inputClaims(file, recording) {
    const seen = new Set(), claims = new Map();
    recording.rows.forEach((row, index) => {
        const input = row.entity?.input;
        if (typeof input !== "string" || seen.has(row.operationId + " " + input)) return;
        seen.add(row.operationId + " " + input);
        const { role } = recording.context;
        const context = { role, plan: recording.context.plan, tokenType: "apiKey", environment: "developer", state: { input } };
        const evidence = [{ kind: "recording", rows: [`${file}#rows/${index}`] }];
        const id = `${row.operationId}.input-${input}${role === "owner" ? "" : ".as-" + role.replace("_", "-")}`;
        const code = row.status >= 400 && Number.isInteger(row.response?.code) ? { code: row.response.code } : {};
        const list = claims.get(row.operationId) ?? [];
        list.push({ id: id + ".outcome", family: "errors", subject: "outcome", statement: STATEMENT, context, label: "observed",
            value: { status: row.status, ...code }, evidence });
        if (row.status >= 400 && typeof row.response?.message === "string")
            list.push({ id: id + ".message", family: "errors", subject: "message", of: id + ".outcome", statement: MESSAGE, context,
                label: "observed", value: { template: row.response.message }, evidence });
        claims.set(row.operationId, list);
    });
    return claims;
}

function main() {
    const all = new Map();
    for (const file of FILES) {
        for (const [op, list] of inputClaims(file, JSON.parse(readFileSync(new URL(file, root))))) {
            const known = new Set((all.get(op) ?? []).map((c) => c.id));
            all.set(op, [...(all.get(op) ?? []), ...list.filter((c) => !known.has(c.id))]);
        }
    }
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
