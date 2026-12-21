import assert from "node:assert/strict";
import test from "node:test";

import { helperOperations } from "./generate-helper-operations.mjs";

const helper = (name, type) => `export async function* ${name}(resource: ${type}, userId: string) { yield userId; }\n`;
const both = [["dates.ts",
    helper("entriesStartingIn", 'Pick<Workspace["timeEntries"], "listForUser">') +
    helper("entriesInPeriod", 'Pick<Workspace["timeEntries"], "listForUser">')]];

test("an exported helper declares the operations of the scoped resource it takes", () => {
    const manifest = helperOperations([...both, ["other.ts",
        helper("tagged", 'Pick<\n    Workspace["tags"],\n    "list" | "create"\n>') +
        "export function plain(value: string) { return value; }\n" +
        'function internal(resource: Pick<Workspace["tags"], "delete">) { return resource; }\n']]);
    assert.deepEqual(manifest.helpers, {
        entriesInPeriod: { uses: ["timeEntries.listForUser"] },
        entriesStartingIn: { uses: ["timeEntries.listForUser"] },
        tagged: { uses: ["tags.create", "tags.list"] },
    });
    assert.deepEqual(manifest.wallClockWindows, {
        "timeEntries.listForUser": { helpers: ["entriesInPeriod", "entriesStartingIn"] },
    });
});

test("a wall-clock operation without its helper fails the build", () => {
    assert.throws(() => helperOperations([["dates.ts", helper("entriesStartingIn", 'Pick<Workspace["timeEntries"], "listForUser">')]]),
        /entriesInPeriod is not a helper that calls timeEntries\.listForUser/);
    assert.throws(() => helperOperations([[both[0][0], both[0][1].replaceAll("listForUser", "get")]]),
        /is not a helper that calls timeEntries\.listForUser/);
});
