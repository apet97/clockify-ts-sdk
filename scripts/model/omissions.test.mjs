import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { measuredUnits } from "./recordings.mjs";
import { omissionOutcome, omissionStatement, verifyMeasuredOmission } from "./measured.mjs";

const id = "000000000000000000000007";
const read = (value) => ({ row: { method: "GET", status: 200, request: { path: "/workspaces/000000000000000000000001/holidays" }, response: [{ id, ...value }] } });
const write = (status, body, omitted = "occursAnnually", readPath = "occursAnnually") => ({
    row: { status, read: readPath, entity: { omitted }, request: { path: "/workspaces/000000000000000000000001/holidays/" + id, body } },
});

test("an omitted field read back at another value is a reset to that value", () => {
    assert.deepEqual(omissionOutcome(read({ occursAnnually: true }), write(200, { name: "x" }), read({ occursAnnually: false })),
        { field: "occursAnnually", onOmit: "reset", to: false });
});

test("null, absent and an emptied list read back as cleared", () => {
    const users = (value) => read({ userIds: value });
    const omit = write(200, { name: "x" }, "users", "userIds");
    assert.deepEqual(omissionOutcome(users(["a"]), omit, users([])), { field: "users", onOmit: "cleared" });
    assert.deepEqual(omissionOutcome(users(["a"]), omit, users(null)), { field: "users", onOmit: "cleared" });
});

test("a 4xx that leaves the field unchanged is a refusal; a 5xx or 403 decides nothing", () => {
    const same = read({ occursAnnually: true });
    assert.deepEqual(omissionOutcome(same, write(400, {}), same), { field: "occursAnnually", onOmit: "refused" });
    assert.equal(omissionOutcome(same, write(500, {}), same), undefined);
    assert.equal(omissionOutcome(same, write(403, {}), same), undefined);
    assert.equal(omissionOutcome(same, write(400, {}), read({ occursAnnually: false })), undefined);
});

test("a kept default-like value and a request that sends the field are not claimable", () => {
    assert.equal(omissionOutcome(read({ occursAnnually: false }), write(200, {}), read({ occursAnnually: false })), undefined);
    assert.equal(omissionOutcome(read({ occursAnnually: true }), write(200, { occursAnnually: true }), read({ occursAnnually: false })), undefined);
    assert.deepEqual(omissionOutcome(read({ occursAnnually: "x" }), write(200, {}), read({ occursAnnually: "x" })),
        { field: "occursAnnually", onOmit: "kept" });
});

test("a nested omission checks only the parent object it names", () => {
    const omit = write(200, { approve: { requiresApproval: true } }, "approve.userIds", "approve.userIds");
    assert.deepEqual(omissionOutcome(read({ approve: { userIds: ["a"] } }), omit, read({ approve: { userIds: [] } })),
        { field: "approve.userIds", onOmit: "cleared" });
});

test("the statement follows the value", () => {
    assert.equal(omissionStatement({ field: "a", onOmit: "reset", to: 0 }), "In the recorded update, omitting a reset it to 0.");
    assert.equal(omissionStatement({ field: "a", onOmit: "refused" }), "In the recorded update, omitting a was refused and the record was left unchanged.");
});

test("a bulk update of one record is read back by that record's id", () => {
    const entry = (value) => ({ row: { method: "GET", status: 200, request: { path: "/workspaces/000000000000000000000001/time-entries/" + id }, response: { id, ...value } } });
    const bulk = (body) => ({ row: { status: 200, read: "description", entity: { omitted: "description" },
        request: { path: "/workspaces/000000000000000000000001/user/000000000000000000000003/time-entries", body } } });
    assert.deepEqual(omissionOutcome(entry({ description: "x1" }), bulk([{ id, billable: true }]), entry({ description: "" })),
        { field: "description", onOmit: "reset", to: "" });
    assert.equal(omissionOutcome(entry({ description: "x1" }), bulk([{ id, description: "x1" }]), entry({ description: "" })), undefined);
    assert.equal(omissionOutcome(entry({ description: "x1" }), bulk([{ id: "000000000000000000000008" }]), entry({ description: "" })), undefined);
    assert.equal(omissionOutcome(entry({ description: "x1" }), bulk([{ id }, { id: "000000000000000000000008" }]), entry({ description: "" })), undefined);
});

test("every clears claim citing an omissions recording agrees with its rows", () => {
    const root = new URL("../../", import.meta.url);
    const read = path => JSON.parse(readFileSync(new URL(path, root), "utf8"));
    const records = new Map();
    const corpus = { cite(location) {
        const [path, at] = location.split("#rows/");
        if (!records.has(path)) records.set(path, { pool: "measured", feature: "omissions", rows: measuredUnits(read(path), "omissions") });
        const record = records.get(path);
        return { row: record.rows[Number(at)], record, index: Number(at), run: record };
    } };
    let checked = 0;
    for (const name of readdirSync(new URL("spec/model/operations/", root))) {
        const op = read("spec/model/operations/" + name);
        for (const c of op.claims.clears ?? []) {
            if (c.label !== "observed" || !c.evidence?.[0]?.rows?.[0]?.startsWith("spec/evidence/recordings/omissions-")) continue;
            verifyMeasuredOmission(corpus, op, c);
            checked++;
        }
    }
    assert.ok(checked > 0);
});
