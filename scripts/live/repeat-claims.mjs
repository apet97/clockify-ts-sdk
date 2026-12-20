#!/usr/bin/env node
// Registers the repeat recordings (spec/evidence/recordings/repeats-*.json) in the ledger and the twin's pinned
// inputs, and writes each measured operation's observed repeatSafe claim in place of its unknown one.
// A repeat counts only when its first request succeeded; scripts/model/measured.mjs checks every claim again.
//
// Usage: node scripts/live/repeat-claims.mjs
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { repeatStatement, repeatValue } from "../model/measured.mjs";

const root = new URL("../../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root));
const write = (path, text) => writeFileSync(new URL(path, root), text);
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const parity = JSON.parse(read("spec/surface/operation-parity.json"));
const opOf = new Map(parity.operations.map((op) => [op.method + " " + op.path, op.operationId]));

const files = readdirSync(new URL("spec/evidence/recordings/", root)).filter((name) => /^repeats-[a-z0-9-]+\.json$/.test(name)).sort()
    // A fixes batch re-measures what an earlier batch could not decide; it is read last and wins.
    .sort((a, b) => Number(a.includes("fixes")) - Number(b.includes("fixes")) || a.localeCompare(b))
    .map((name) => "spec/evidence/recordings/" + name);

// Ledger and pinned inputs.
const ledgerPath = "spec/evidence/live-probe-ledger.json";
const ledger = JSON.parse(read(ledgerPath));
const list = ledger.additional;
for (const file of files) {
    const bytes = read(file);
    const entry = { cassette: file, sha256: sha(bytes), feature: "repeats", pool: "measured", calls: JSON.parse(bytes).rows.length };
    const at = list.findIndex((item) => item.cassette === file);
    if (at >= 0) list[at] = entry;
    else list.push(entry);
}
write(ledgerPath, JSON.stringify(ledger, null, 2) + "\n");
const pinnedPath = "scripts/twin/baseline-inputs.json";
const pinned = JSON.parse(read(pinnedPath));
pinned[ledgerPath] = sha(read(ledgerPath));
for (const file of files) pinned[file] = sha(read(file));
write(pinnedPath, JSON.stringify(Object.fromEntries(Object.entries(pinned).sort(([a], [b]) => a.localeCompare(b))), null, 2) + "\n");

// Claims.
const done = new Map();
for (const file of files) {
    const data = JSON.parse(read(file));
    const settings = data.context.settings;
    if (!settings || settings.unchanged !== true || settings.lockSeen !== false ||
        JSON.stringify(settings.before) !== JSON.stringify(settings.after)) throw new Error(file + " is not a clean run: record it again");
    const rows = data.rows.map((row, index) => ({ row: { ...row, operationId: opOf.get(row.method + " " + row.path) }, index }));
    const seen = new Set();
    const firsts = rows.filter((o) => /^repeat\..+\.first$/.test(o.row.case));
    for (const first of firsts) {
        const label = first.row.case.slice(0, -".first".length);
        const group = rows.filter((o) => o.row.case.startsWith(label + ".") && /\.(first|second|after-first|after-second)$/.test(o.row.case.slice(label.length)));
        const opId = first.row.operationId;
        if (seen.has(opId) || first.row.status < 200 || first.row.status >= 300) continue;
        const opPath = "spec/model/operations/" + opId + ".json";
        const op = JSON.parse(read(opPath));
        const effect = op.claims.effect.find((c) => c.id === opId + ".effect");
        const isRead = effect?.label === "documented" && effect.value?.kind === "read";
        const parts = isRead ? ["first", "second"] : ["first", "after-first", "second", "after-second"];
        const ordered = parts.map((p) => group.find((o) => o.row.case === label + "." + p));
        if (ordered.some((o) => !o)) continue;
        const value = repeatValue(ordered, isRead);
        const claim = {
            // The owner's claim keeps the plain id; another role's claim names the role.
            id: opId + ".repeatSafe" + (data.context.role === "owner" ? "" : "." + data.context.role),
            family: "repeatSafe",
            statement: repeatStatement(isRead, value),
            context: { role: data.context.role, plan: data.context.plan, tokenType: data.context.tokenType, environment: "developer" },
            label: "observed",
            evidence: [{ kind: "recording", rows: ordered.map((o) => file + "#rows/" + o.index) }],
            value,
        };
        op.claims.repeatSafe = [claim, ...op.claims.repeatSafe.filter((c) => c.id !== claim.id && c.label !== "unknown")];
        write(opPath, JSON.stringify(op, null, 2) + "\n");
        done.set(opId, value);
        seen.add(opId);
    }
}
for (const [opId, value] of done) console.log(opId.padEnd(60), value.repeat, JSON.stringify(value.answer));
console.log(done.size, "operations");
