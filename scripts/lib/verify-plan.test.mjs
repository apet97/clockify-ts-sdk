import assert from "node:assert/strict";
import test from "node:test";

import { commandsForPhase } from "./verify-plan.mjs";

const makeTargets = (phase) =>
    commandsForPhase(phase).flatMap(({ command, args }) => (command === "make" ? args : []));
const times = (phase, target) => makeTargets(phase).filter((other) => other === target).length;

test("both phases compare the generated client once and end with one performance gate", () => {
    for (const phase of ["fast", "full"]) {
        assert.equal(times(phase, "generator-comparison"), 1);
        assert.equal(times(phase, "performance-budgets"), 1);
        assert.deepEqual(commandsForPhase(phase).at(-1), { command: "make", args: ["performance-budgets"] });
    }
});

test("the slow proofs run in the full phase only", () => {
    for (const target of ["build-determinism", "codegen-determinism", "coverage-run", "mutation-ci", "pack-smoke"]) {
        assert.deepEqual([times("fast", target), times("full", target)], [0, 1], target);
    }
});

test("an unknown phase fails", () => {
    assert.throws(() => commandsForPhase("unknown"), /unsupported verify phase/i);
});
