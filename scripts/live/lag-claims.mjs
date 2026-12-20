#!/usr/bin/env node
// Writes observed lag claims into spec/model/operations from lag recordings.
// One claim per operation and read path; it cites every write of the
// operation in the recording and every probe of that path after one.
//
// Usage: node scripts/live/lag-claims.mjs spec/evidence/recordings/lag-<group>.json …
import { readFileSync, writeFileSync } from "node:fs";
import catalog from "../../spec/surface/operation-parity.json" with { type: "json" };
import { lagClaimId, lagStatement, lagSummary } from "../model/measured.mjs";

const routes = new Map(catalog.operations.map((op) => [op.method + " " + op.path, op.operationId]));
const READS = ["by-id", "list", "search"];

export function lagClaims(location, recording) {
    const rows = recording.rows.map((row) => ({ ...row, operationId: routes.get(row.method + " " + row.path) }));
    const indexed = rows.map((row, index) => ({ row, index }));
    const context = { role: recording.context.role, plan: recording.context.plan, tokenType: recording.context.tokenType, environment: "developer" };
    const claims = new Map();
    for (const operationId of new Set(rows.filter((r) => r.probe?.write === true).map((r) => r.operationId))) {
        const writes = indexed.filter(({ row }) => row.probe?.write === true && row.operationId === operationId).map(({ index }) => index);
        for (const read of READS) {
            const cited = indexed.filter(({ row, index }) => writes.includes(index) || (writes.includes(row.probe?.of) && row.probe.read === read));
            if (cited.length === writes.length) continue;
            const value = lagSummary(operationId, read, cited, rows);
            if (!value) {
                console.warn(`${operationId} ${read}: no complete probe; not claimed`);
                continue;
            }
            if (!claims.has(operationId)) claims.set(operationId, []);
            claims.get(operationId).push({
                id: lagClaimId(operationId, read, context.role), family: "lag", statement: lagStatement(value), context, label: "observed", value,
                evidence: [{ kind: "recording", rows: cited.map(({ index }) => `${location}#rows/${index}`) }],
            });
        }
    }
    return claims;
}

if (import.meta.url === `file://${process.argv[1]}`) {
    for (const location of process.argv.slice(2)) {
        const claims = lagClaims(location, JSON.parse(readFileSync(location, "utf8")));
        for (const [operationId, list] of claims) {
            const file = `spec/model/operations/${operationId}.json`;
            const op = JSON.parse(readFileSync(file, "utf8"));
            const kept = op.claims.lag.filter((c) => c.label !== "unknown" && !list.some((n) => n.id === c.id));
            op.claims.lag = [...kept, ...list].sort((a, b) => a.id.localeCompare(b.id));
            writeFileSync(file, JSON.stringify(op, null, 2) + "\n");
            console.log(`${operationId}: ${list.map((c) => `${c.value.read} ${c.value.visibleByMs}ms/${c.value.writes}w/${c.value.staleReads}s`).join(", ")}`);
        }
    }
}
