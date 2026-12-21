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

// One synthetic effects row, cited the way an effects recording is.
const single = row => {
    const record = { pool: "measured", feature: "effects", recordedAt: "2026-12-21", rows: [] };
    return { cite: () => ({ row: { role: "admin", plan: "ENTERPRISE", tokenType: "apiKey", environment: "developer", ...row }, record, index: 0, run: record }) };
};
const claimOf = (subject, value, statement) => ({ id: "x", family: "effect", ...(subject && { subject }), label: "observed", statement, value,
    context: { role: "admin", plan: "ENTERPRISE", tokenType: "apiKey", environment: "developer" },
    evidence: [{ kind: "recording", rows: ["spec/evidence/recordings/effects-x.json#rows/0"] }] });

test("a delete is applied only when a later read no longer finds the record", () => {
    const row = readBack => single({ operationId: "deleteX", method: "DELETE", status: 200, request: { path: "/x" }, response: null, readBack });
    const claim = claimOf(undefined, { kind: "delete" }, effectStatement(undefined, "delete"));
    for (const gone of [{ status: 404 }, { status: 200, listed: false }, { status: 400, code: 501, message: "Tag doesn't belong to Workspace" }])
        assert.doesNotThrow(() => verifyMeasuredEffect(row(gone), { operationId: "deleteX" }, claim));
    for (const kept of [{ status: 200 }, { status: 200, listed: true }, { status: 400, message: "Invalid id" }, undefined])
        assert.throws(() => verifyMeasuredEffect(row(kept), { operationId: "deleteX" }, claim), /disagrees/);
});

test("a create without a body is applied when the answer's new id reads back", () => {
    const row = status => single({ operationId: "dup", method: "POST", status: 201, request: { path: "/x" }, response: { id: "000000000000000000000009" }, readBack: { status } });
    const claim = claimOf(undefined, { kind: "create" }, effectStatement(undefined, "create"));
    assert.doesNotThrow(() => verifyMeasuredEffect(row(200), { operationId: "dup" }, claim));
    assert.throws(() => verifyMeasuredEffect(row(400), { operationId: "dup" }, claim), /disagrees/);
});

test("an echo may name a nested field and show it under another name", () => {
    const row = single({ operationId: "u", method: "PATCH", status: 200, request: { path: "/x", body: { invoiceStatus: "SENT", m: [{ rate: { amount: 15 } }] } },
        response: { m: [{ rate: { amount: 15 } }] }, readBack: { status: 200, body: { status: "SENT" } } });
    const mapped = claimOf("identity", { rule: "echo", from: "body.invoiceStatus", to: "status" }, effectStatement("identity", "invoiceStatus", "status"));
    assert.equal(mapped.statement, "A read after the recorded write showed the submitted invoiceStatus in status.");
    assert.doesNotThrow(() => verifyMeasuredEffect(row, { operationId: "u" }, mapped));
    const nested = claimOf("echo", { rule: "echo", from: "body.m.0.rate.amount", to: "m.0.rate.amount" }, effectStatement("echo", "m.0.rate.amount"));
    assert.doesNotThrow(() => verifyMeasuredEffect(row, { operationId: "u" }, nested));
    const wrong = claimOf("echo", { rule: "echo", from: "body.invoiceStatus", to: "status" }, effectStatement("echo", "invoiceStatus", "status"));
    assert.throws(() => verifyMeasuredEffect(row, { operationId: "u" }, wrong), /disagrees/);
});
