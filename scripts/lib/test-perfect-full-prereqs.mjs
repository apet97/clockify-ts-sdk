import assert from "node:assert/strict";
import test from "node:test";

import {
    parsePerfectFullPrereqs,
    perfectFullRunsLocalMutation,
} from "./perfect-full-prereqs.mjs";

test("perfectFullRunsLocalMutation matches only the exact `mutation` prerequisite token", () => {
    assert.equal(
        perfectFullRunsLocalMutation(
            "perfect-full: mutation-safety official-openapi-drift",
        ),
        false,
    );

    assert.equal(
        perfectFullRunsLocalMutation(
            "perfect-full: mutation-safety mutation-ci performance-budgets mutation",
        ),
        true,
    );

    assert.equal(
        perfectFullRunsLocalMutation(
            "perfect-full: mutation-safety mutation size mutation-ci",
        ),
        true,
    );

    assert.equal(
        perfectFullRunsLocalMutation("perfect-full: mutation-ci mutation-safety"),
        false,
    );
});

test("parsePerfectFullPrereqs returns an empty array for a target with no prerequisites", () => {
    assert.deepEqual(parsePerfectFullPrereqs("perfect-full:"), []);
});
