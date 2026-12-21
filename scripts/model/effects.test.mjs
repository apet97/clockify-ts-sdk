import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { measuredUnits } from "./recordings.mjs";
import { verifyMeasuredEffect, effectStatement } from "./measured.mjs";

const root = new URL("../../", import.meta.url);
const read = path => JSON.parse(readFileSync(new URL(path, root), "utf8"));
const files = readdirSync(new URL("spec/evidence/recordings/", root)).filter(name => /^effects-/.test(name));
const records = new Map(files.map(name => {
    const path = "spec/evidence/recordings/" + name;
    return [path, { pool: "measured", feature: "effects", rows: measuredUnits(read(path), "effects") }];
}));
const corpus = { cite(location) {
    const [path, at] = location.split("#rows/");
    const record = records.get(path);
    return { row: record.rows[Number(at)], record, index: Number(at), run: record };
} };

test("every effect and errors claim citing an effects row agrees with it", () => {
    let checked = 0;
    for (const name of readdirSync(new URL("spec/model/operations/", root))) {
        const op = read("spec/model/operations/" + name);
        for (const c of [...(op.claims.effect ?? []), ...(op.claims.errors ?? [])]) {
            if (!c.evidence?.[0]?.rows?.[0]?.startsWith("spec/evidence/recordings/effects-")) continue;
            verifyMeasuredEffect(corpus, op, c);
            checked++;
        }
    }
    assert.ok(checked > 0);
});

test("a claim the row does not show is refused", () => {
    const [path, record] = [...records][0];
    const index = record.rows.findIndex(row => row.status < 300 && row.response && Object.keys(row.response).length);
    const row = record.rows[index], field = Object.keys(row.response)[0];
    const claim = { id: "x", family: "effect", subject: "identity", label: "observed", statement: effectStatement("identity", field),
        context: { role: row.role, plan: row.plan, tokenType: "apiKey", environment: "developer" },
        value: { rule: "echo", from: "body." + field, to: field }, evidence: [{ kind: "recording", rows: [path + "#rows/" + index] }] };
    if (row.readBack) return;
    assert.throws(() => verifyMeasuredEffect(corpus, { operationId: row.operationId }, claim), /disagrees/);
});
