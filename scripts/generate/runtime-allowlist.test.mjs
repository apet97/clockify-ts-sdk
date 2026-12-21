// The runtime stage emits ./behavior's data from an explicit field allowlist and fails on any other field.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { BUNDLE } from "./paths.mjs";
import { generate, runtimeClaim } from "./stages/runtime.mjs";

const bundle = JSON.parse(readFileSync(new URL("../../" + BUNDLE, import.meta.url), "utf8"));
const run = (change) => {
    const copy = structuredClone(bundle);
    change(copy);
    return generate({ inputs: new Map([[BUNDLE, JSON.stringify(copy)]]) });
};

test("a claim field outside the runtime and evidence lists fails the runtime stage", () => {
    assert.throws(() => run((b) => { b.operations[0].operation.claims.effect[0].samples = [1]; }),
        /has field samples, outside the runtime allowlist: add it to RUNTIME_CLAIM_FIELDS/);
});

test("a context field outside ClaimContext fails the runtime stage, in a claim's context or a seen context", () => {
    assert.throws(() => run((b) => { b.operations[0].operation.claims.errors.find((c) => c.context.role).context.userId = "u1"; }),
        /has field userId, outside the runtime allowlist: add it to RUNTIME_CONTEXT_FIELDS/);
    assert.throws(() => run((b) => { b.contexts[b.seen[Object.keys(b.seen)[0]][0]].apiKey = "k"; }),
        /has field apiKey, outside the runtime allowlist: add it to RUNTIME_CONTEXT_FIELDS/);
});

test("evidence and other roles' raw rows stay out of the generated data", () => {
    const data = run(() => {}).get("wrapper/generated/behavior-data.ts");
    for (const word of ['"statement"', '"evidence"', '"derivedFrom"', "recordings/"]) assert.ok(!data.includes(word), word);
    const dropped = bundle.operations.flatMap(({ operation }) => Object.entries(operation.claims)
        .flatMap(([family, claims]) => claims.filter((claim) => !runtimeClaim(family, claim))));
    assert.ok(dropped.length > 0);
    for (const claim of dropped) assert.notEqual(claim.context.role ?? "owner", "owner", claim.id);
});
