import assert from "node:assert/strict";
import { test } from "node:test";
import { listItems, mask, orderedSettings, pageSummary } from "./reads-probe.mjs";

test("mask keeps nulls, keys, IDs, enums, instants and zz-measure names and hides other text", () => {
    const out = mask({ id: "69bda6b317a0c5babe34b4ff", name: "zz-measure-reads-x", email: "a@b.c", note: null, status: "ACTIVE",
        start: "2023-10-17T20:00:00Z", estimate: "PT1H", color: "#03A9F4", currency: "USD", amount: 5, tags: [{ name: "Alice" }] });
    assert.deepEqual(out, { id: "69bda6b317a0c5babe34b4ff", name: "zz-measure-reads-x", email: "redacted", note: null, status: "ACTIVE",
        start: "2023-10-17T20:00:00Z", estimate: "PT1H", color: "#03A9F4", currency: "USD", amount: 5, tags: [{ name: "redacted" }] });
});

test("page summaries count bare arrays and named envelopes", () => {
    assert.deepEqual(pageSummary([{ id: "a" }, { id: "b" }]), { count: 2, firstId: "a" });
    assert.deepEqual(pageSummary({ categories: [] }, "categories"), { count: 0, firstId: null });
    assert.equal(listItems({ categories: [] }), null);
    assert.equal(pageSummary({ message: "x" }), null);
    assert.deepEqual(pageSummary({ expenses: { expenses: [{ id: "e" }], count: 1 } }, "expenses.expenses"), { count: 1, firstId: "e" });
    assert.deepEqual(pageSummary([{ approvalRequest: { id: "r" } }]), { count: 1, firstId: "r" });
});

test("settings compare without list order", () => {
    assert.deepEqual(orderedSettings({ workingDays: ["TUESDAY", "MONDAY"], a: { b: [2, 1] } }),
        orderedSettings({ a: { b: [1, 2] }, workingDays: ["MONDAY", "TUESDAY"] }));
});
