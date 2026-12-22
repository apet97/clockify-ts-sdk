import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { twinResults } from "../../scripts/live/probe-queue.mjs";
import { parseQuestions } from "../../scripts/live/probe-run.mjs";

const folder = "scripts/live/questions/";
const root = new URL("../../", import.meta.url);
const noManager = "Not measured: no user of the developer workspace holds the project manager role.";
const reasons = {
    "project-manager-lists-other": noManager, "invoice-get-project-manager": noManager, "policy-get-project-manager": noManager,
    "policy-group-of-member-member": "The twin does not add a user to a group, so it cannot make this record.",
};

test("the twin gives Clockify's recorded answer to every probe question, and refuses none", async (t) => {
    const directory = mkdtempSync(join(tmpdir(), "probe-questions-")), queue = join(directory, "queue.jsonl");
    const before = process.env.CLOCKIFY_TWIN_PROBE_QUEUE;
    process.env.CLOCKIFY_TWIN_PROBE_QUEUE = queue;
    t.after(() => {
        if (before === undefined) delete process.env.CLOCKIFY_TWIN_PROBE_QUEUE;
        else process.env.CLOCKIFY_TWIN_PROBE_QUEUE = before;
        rmSync(directory, { recursive: true });
    });
    const asked = new Set();
    for (const name of readdirSync(new URL(folder, root)).filter(file => file.endsWith(".jsonl"))) {
        for (const { operation } of parseQuestions(readFileSync(new URL(folder + name, root), "utf8"))) asked.add(operation);
        for (const { id, open, recorded, model } of await twinResults(folder + name)) {
            assert.deepEqual([recorded.differs, model.differs], [[], []], name + " " + id + ": " + (recorded.refused ?? model.refused ?? ""));
            if (open) assert.ok(reasons[id], name + " " + id + " is open: " + (model.unasked ?? recorded.unasked));
        }
    }
    // The queue holds only steps that make or remove a record, and the read that shows a record is gone.
    const refused = existsSync(queue) ? readFileSync(queue, "utf8").trim().split("\n").map(line => JSON.parse(line)) : [];
    assert.deepEqual(refused.filter(({ operation, reason }) => asked.has(operation) && !/deleted record|holds no record/.test(reason)), []);
});
