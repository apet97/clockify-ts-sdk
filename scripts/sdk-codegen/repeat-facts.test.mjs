import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { loadRepeatFacts } from "./repeat-facts.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function repeatClaim(id, repeat, status, extra = {}) {
    return {
        id, family: "repeatSafe", label: "observed",
        context: { role: "owner", tokenType: "apiKey" },
        value: { repeat, answer: { status, code: status } },
        ...extra,
    };
}

function facts(operations) {
    const dir = mkdtempSync(path.join(tmpdir(), "repeat-facts-"));
    try {
        mkdirSync(path.join(dir, "operations"));
        for (const op of operations) {
            writeFileSync(path.join(dir, "operations", op.operationId + ".json"), JSON.stringify(op));
        }
        return loadRepeatFacts(dir);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

function op(operationId, repeatSafe) {
    return {
        operationId, official: { method: "PUT" },
        claims: { effect: [{ id: operationId + ".effect", label: "documented", value: { kind: "update" } }], repeatSafe },
    };
}

test("a safe repeat claim counts as evidence only when the repeat answered 2xx", () => {
    const got = facts([
        op("ok200", [repeatClaim("ok200.repeatSafe", "safe", 200)]),
        op("ok204", [repeatClaim("ok204.repeatSafe", "safe", 204)]),
        op("failed500", [repeatClaim("failed500.repeatSafe", "safe", 500)]),
        op("failed404", [repeatClaim("failed404.repeatSafe", "safe", 404)]),
        op("failed400", [repeatClaim("failed400.repeatSafe", "safe", 400)]),
        op("noAnswer", [{ ...repeatClaim("noAnswer.repeatSafe", "safe", 200), value: { repeat: "safe" } }]),
    ]);
    assert.deepEqual(got.get("ok200").repeatEvidence, [{ repeat: "safe", label: "observed", tokenType: "apiKey" }]);
    assert.deepEqual(got.get("ok204").repeatEvidence, [{ repeat: "safe", label: "observed", tokenType: "apiKey" }]);
    for (const id of ["failed500", "failed404", "failed400", "noAnswer"]) {
        assert.equal(got.get(id).repeatEvidence, undefined, id + " must not unlock a resend");
    }
});

test("an unsafe repeat claim blocks whatever its answer", () => {
    const got = facts([op("unsafe500", [repeatClaim("unsafe500.repeatSafe", "unsafe", 500)])]);
    assert.deepEqual(got.get("unsafe500").repeatEvidence, [{ repeat: "unsafe", label: "observed", tokenType: "apiKey" }]);
});

test("an inferred safe claim counts as observed only when its sources are 2xx safe observations", () => {
    const inferred = (id, from) => ({
        id, family: "repeatSafe", label: "inferred", rule: "same-route-family", derivedFrom: [from],
        context: { tokenType: "apiKey" }, value: { repeat: "safe" },
    });
    const got = facts([
        op("src200", [repeatClaim("src200.repeatSafe", "safe", 200)]),
        op("src500", [repeatClaim("src500.repeatSafe", "safe", 500)]),
        op("fromOk", [inferred("fromOk.repeatSafe", "src200.repeatSafe")]),
        op("fromFailed", [inferred("fromFailed.repeatSafe", "src500.repeatSafe")]),
    ]);
    assert.equal(got.get("fromOk").repeatEvidence[0].from, "observed");
    assert.equal(got.get("fromFailed").repeatEvidence[0].from, "other");
});

test("no committed operation keeps safe repeat evidence from a non-2xx repeat", () => {
    const dir = path.join(root, "spec/model/operations");
    const claims = new Map(readdirSync(dir).filter((name) => name.endsWith(".json"))
        .flatMap((name) => JSON.parse(readFileSync(path.join(dir, name), "utf8")).claims?.repeatSafe ?? [])
        .map((claim) => [claim.id, claim]));
    const loaded = loadRepeatFacts(path.join(root, "spec/model"));
    for (const [operationId, fact] of loaded) {
        const safeObserved = (fact.repeatEvidence ?? []).filter((e) => e.repeat === "safe" && e.label === "observed");
        if (safeObserved.length === 0) continue;
        const sources = [...claims.values()].filter((c) => c.id.startsWith(operationId + ".repeatSafe") &&
            c.label === "observed" && c.value?.repeat === "safe");
        assert.ok(sources.some((c) => c.value.answer.status >= 200 && c.value.answer.status < 300), operationId);
    }
});
