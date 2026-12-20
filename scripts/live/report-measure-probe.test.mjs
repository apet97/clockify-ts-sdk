import test from "node:test";
import assert from "node:assert/strict";
import { compact, requestOf, sanitize, settingsSnapshot } from "./report-measure-probe.mjs";

test("personal fields leave the evidence and our own zz- labels stay", () => {
    assert.deepEqual(sanitize({ userName: "Ana", userEmail: "a@x", projectName: "zz-measure-reports-1-A", description: "lunch",
        nested: [{ name: "Bob", _id: "1" }] }), { projectName: "zz-measure-reports-1-A", nested: [{ _id: "1" }] });
});

test("a report keeps only what the claims read, and a query leaves the path", () => {
    const summary = compact("generateSummaryReport", { totals: [{ _id: "", totalTime: 60, totalAmount: 1.5, extra: 1 }],
        groupOne: [{ _id: "p", duration: 60, color: "#fff", children: [{ _id: "u", duration: 60, nameLowerCase: "x" }] }], donutChart: [] });
    assert.deepEqual(summary, { keys: ["donutChart", "groupOne", "totals"], totals: [{ totalTime: 60, totalAmount: 1.5 }],
        groupOne: [{ _id: "p", duration: 60, children: [{ _id: "u", duration: 60 }] }] });
    assert.deepEqual(requestOf("/shared-reports/1?exportType=JSON"), { path: "/shared-reports/1", query: { exportType: "JSON" } });
});

test("the settings snapshot names what report answers depend on", () => {
    const snap = settingsSnapshot({ workspaceSettings: { round: { round: "Round to nearest", minutes: "15" }, onlyAdminsSeeBillableRates: true },
        currencies: [{ id: "x", code: "USD", isDefault: true }] });
    assert.deepEqual(snap.round, { round: "Round to nearest", minutes: "15" });
    assert.equal(snap.onlyAdminsSeeBillableRates, true);
    assert.deepEqual(snap.currencies, [{ code: "USD", isDefault: true }]);
    assert.equal(snap.timeRoundingInReports, null);
});
