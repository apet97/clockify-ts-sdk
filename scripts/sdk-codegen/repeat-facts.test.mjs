import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { loadRepeatFacts } from "./repeat-facts.mjs";

const WS = "/workspaces/000000000000000000000001";
const TAG = WS + "/tags/000000000000000000000003";
const RECORDING = "spec/evidence/recordings/repeats-test.json";

// Real-shaped repeat rows, as recorded in spec/evidence/recordings/repeats-*.json.
function rows(label, { firstStatus = 200, secondStatus, secondResponse, afterSecond }) {
    const read = (part, response) => ({ case: "repeat." + label + "." + part, method: "GET", path: "/workspaces/{workspaceId}/tags/{id}",
        status: 400, request: { path: TAG }, response });
    const gone = { absent: true, code: 501, message: "Tag doesn't belong to Workspace" };
    return [
        { case: "repeat." + label + ".first", method: "DELETE", path: "/workspaces/{workspaceId}/tags/{id}", status: firstStatus,
            request: { path: TAG }, response: { id: "000000000000000000000003" } },
        read("after-first", gone),
        { case: "repeat." + label + ".second", method: "DELETE", path: "/workspaces/{workspaceId}/tags/{id}", status: secondStatus,
            request: { path: TAG }, response: secondResponse ?? { code: secondStatus, message: "x" } },
        afterSecond === undefined ? read("after-second", { ...gone, message: "Tag doesn't belong to User" })
            : { ...read("after-second", afterSecond), status: 200 },
    ];
}

const CASES = {
    gone404: { secondStatus: 404 },
    gone400: { secondStatus: 400, secondResponse: { code: 501, message: "Tag doesn't belong to Workspace" } },
    ok200: { secondStatus: 200 },
    limited429: { secondStatus: 429 },
    forbidden403: { secondStatus: 403 },
    failed500: { secondStatus: 500 },
    changed404: { secondStatus: 404, afterSecond: { id: "000000000000000000000003", name: "back" } },
    changed400: { secondStatus: 400, secondResponse: { code: 501, message: "Tag doesn't belong to Workspace" },
        afterSecond: { id: "000000000000000000000003", name: "back" } },
    firstFailed: { firstStatus: 400, secondStatus: 404 },
};

function claimFor(operationId, start, extra = {}) {
    return {
        id: operationId + ".repeatSafe", family: "repeatSafe", label: "observed",
        context: { role: "owner", tokenType: "apiKey" }, value: { repeat: "safe", answer: { status: 0 } },
        evidence: [{ kind: "recording", rows: [0, 1, 2, 3].map((i) => RECORDING + "#rows/" + (start + i)) }],
        ...extra,
    };
}

function op(operationId, repeatSafe, kind = "delete") {
    return { operationId, official: { method: "DELETE" },
        claims: { effect: [{ id: operationId + ".effect", label: "documented", value: { kind } }], repeatSafe } };
}

function load(operations, recordingRows) {
    const dir = mkdtempSync(path.join(tmpdir(), "repeat-facts-"));
    try {
        mkdirSync(path.join(dir, "spec/model/operations"), { recursive: true });
        mkdirSync(path.join(dir, "spec/evidence/recordings"), { recursive: true });
        writeFileSync(path.join(dir, RECORDING), JSON.stringify({ rows: recordingRows }));
        for (const o of operations) writeFileSync(path.join(dir, "spec/model/operations", o.operationId + ".json"), JSON.stringify(o));
        return loadRepeatFacts(path.join(dir, "spec/model"));
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

function fixture() {
    const all = [];
    const operations = [];
    for (const [name, spec] of Object.entries(CASES)) {
        operations.push(op(name, [claimFor(name, all.length)]));
        all.push(...rows(name, spec));
    }
    return { operations, all };
}

const SAFE = [{ repeat: "safe", label: "observed", tokenType: "apiKey" }];

test("a safe write repeat counts only when its rows prove it", () => {
    const { operations, all } = fixture();
    const got = load(operations, all);
    // Kept: first 2xx, state reads unchanged, repeat answered a result (2xx, 404, or Clockify's 400/501 "doesn't belong").
    for (const id of ["gone404", "gone400", "ok200"]) assert.deepEqual(got.get(id).repeatEvidence, SAFE, id);
    // Dropped: the repeat was refused or failed, the state changed, or the first send failed.
    for (const id of ["limited429", "forbidden403", "failed500", "changed404", "changed400", "firstFailed"]) {
        assert.equal(got.get(id).repeatEvidence, undefined, id + " must not unlock a resend");
    }
});

test("a safe claim without its rows counts for nothing", () => {
    const { all } = fixture();
    const got = load([
        op("noRows", [{ ...claimFor("noRows", 0), evidence: [] }]),
        op("missingRow", [claimFor("missingRow", all.length)]),
        op("wrongOrder", [{ ...claimFor("wrongOrder", 0), evidence: [{ kind: "recording", rows: [1, 0, 2, 3].map((i) => RECORDING + "#rows/" + i) }] }]),
    ], all);
    for (const id of ["noRows", "missingRow", "wrongOrder"]) assert.equal(got.get(id).repeatEvidence, undefined, id);
});

test("a cited recording that is missing stops the generator", () => {
    const absent = "spec/evidence/recordings/repeats-absent.json";
    const claim = { ...claimFor("absent", 0), evidence: [{ kind: "recording", rows: [0, 1, 2, 3].map((i) => absent + "#rows/" + i) }] };
    assert.throws(() => load([op("absent", [claim])], []), (error) => error.code === "ENOENT" && error.path.endsWith("repeats-absent.json"));
});

test("an unsafe claim still blocks, and a read is not checked against write rows", () => {
    const got = load([
        op("unsafe", [{ ...claimFor("unsafe", 0), value: { repeat: "unsafe", answer: { status: 500 } }, evidence: [] }]),
        op("aRead", [{ ...claimFor("aRead", 0), evidence: [] }], "read"),
    ], []);
    assert.deepEqual(got.get("unsafe").repeatEvidence, [{ repeat: "unsafe", label: "observed", tokenType: "apiKey" }]);
    assert.deepEqual(got.get("aRead").repeatEvidence, SAFE);
});

test("an inferred claim counts as observed only when its source is a proven repeat", () => {
    const { operations, all } = fixture();
    const inferred = (id, from) => ({ id, family: "repeatSafe", label: "inferred", rule: "same-route-family", derivedFrom: [from],
        context: { tokenType: "apiKey" }, value: { repeat: "safe" } });
    const got = load([...operations,
        op("fromProven", [inferred("fromProven.repeatSafe", "gone400.repeatSafe")]),
        op("fromFailed", [inferred("fromFailed.repeatSafe", "failed500.repeatSafe")]),
    ], all);
    assert.equal(got.get("fromProven").repeatEvidence[0].from, "observed");
    assert.equal(got.get("fromFailed").repeatEvidence[0].from, "other");
});
