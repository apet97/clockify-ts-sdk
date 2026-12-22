import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { tsImport } from "tsx/esm/api";

import { compilePlans } from "./lib/capability-plans.mjs";

const { canPerform, capabilitySnapshot, capabilityActions } = await tsImport("../wrapper/capabilities.ts", import.meta.url);
const table = JSON.parse(readFileSync(new URL("../spec/model/plans.json", import.meta.url)));

const excluded = {
    FREE: [],
    BASIC: ["FREE"],
    STANDARD: ["FREE", "BASIC"],
    PRO: ["FREE", "BASIC", "STANDARD"],
    ENTERPRISE: ["FREE", "BASIC", "STANDARD", "TRIAL", "PRO"],
};

function expectUpgrade(action, context, required) {
    const answer = canPerform(action, context);
    const label = JSON.stringify([action, context]);
    assert.equal(answer.status, "restricted", label);
    assert.equal(answer.evidence, "documented", label);
    assert.equal(answer.reason, "plan_feature_unavailable", label);
    assert.equal(answer.requiredPlan, required, label);
    assert.match(answer.recovery, /upgrade/i, label);
    assert.ok(answer.recovery.toUpperCase().includes(required), label);
    if (required === "ENTERPRISE") assert.doesNotMatch(answer.recovery, /higher/i);
    assert.equal(answer.source, "spec/model/plans.json#/actions/" + action, label);
    assert.ok(answer.match, label);
}

test("every reviewed action and entity variant has a plan boundary and no implied grant", () => {
    assert.deepEqual(Object.keys(table.actions).sort(), [...capabilityActions].sort());
    for (const [action, row] of Object.entries(table.actions)) {
        for (const { plan, field, value } of [row, ...(row.when ?? [])]) {
            const context = field ? { entity: { [field]: value } } : {};
            for (const tier of ["FREE", "BASIC", "STANDARD", "TRIAL", "PRO", "ENTERPRISE"]) {
                const lookup = { ...context, plan: tier };
                if (excluded[plan].includes(tier)) expectUpgrade(action, lookup, plan);
                else assert.equal(canPerform(action, lookup).status, "unknown", action);
            }
        }
    }
});

test("report status filters require the feature being filtered", () => {
    for (const action of ["reports.detailed", "reports.summary", "reports.weekly"]) {
        const plan = "BASIC";
        assert.equal(canPerform(action, { plan }).status, "unknown");
        assert.equal(canPerform(action, { plan, entity: { filterByApproval: false, filterByInvoice: false } }).status, "unknown");
        expectUpgrade(action, { plan, entity: { filterByInvoice: true } }, "STANDARD");
        expectUpgrade(action, { plan, entity: { filterByApproval: true } }, "STANDARD");
        expectUpgrade(action, { plan, entity: { filterByInvoice: true, measure: "COST" } }, "PRO");
        assert.equal(canPerform(action, { plan: "STANDARD", entity: { filterByInvoice: true } }).status, "unknown");
    }
});

test("audit-log refusals on Pro and trial identify a missing feature for every role", () => {
    for (const role of ["owner", "member", "team_manager", "project_manager"]) {
        const context = { role, tokenType: "apiKey", region: "euc1" };
        for (const plan of ["PRO", "TRIAL"]) {
            expectUpgrade("auditLogReport.search", { ...context, plan }, "ENTERPRISE");
        }
        const enterprise = canPerform("auditLogReport.search", { ...context, plan: "ENTERPRISE" });
        assert.equal(enterprise.status, "unknown");
        assert.equal(enterprise.evidence, "none");
    }
});

test("the snapshot differentiates billing, time off, cost reporting and core functionality", () => {
    const basic = capabilitySnapshot({ plan: "BASIC" });
    assert.equal(basic["invoices.create"].requiredPlan, "STANDARD");
    assert.equal(basic["invoiceItems.import"].requiredPlan, "STANDARD");
    assert.equal(basic["balances.getForUser"].requiredPlan, "STANDARD");
    assert.equal(basic["tasks.updateBillableRate"].requiredPlan, "STANDARD");
    assert.equal(basic["tasks.updateCostRate"].requiredPlan, "PRO");
    assert.equal(basic["expenses.downloadReceipt"].requiredPlan, "PRO");
    assert.equal(basic["projects.updateEstimate"].status, "unknown");
    assert.equal(basic["reports.summary"].status, "unknown");
    const free = capabilitySnapshot({ plan: "FREE" });
    assert.equal(free["webhooks.create"].status, "unknown");
    assert.equal(free["sharedReports.view"].status, "unknown");
    assert.equal(free["sharedReports.create"].requiredPlan, "BASIC");
    assert.equal(free["templateDeprecated.createMany"].status, "unknown");
    assert.equal(free["projects.createFromTemplate"].requiredPlan, "BASIC");
});

test("mixed operations depend on the requested features and require all of them", () => {
    const free = { plan: "FREE" };
    const own = { subject: "self", customFieldSupplied: false };
    const other = { ...own, subject: "other" };
    const action = "timeEntries.createForUser";
    assert.equal(canPerform(action, { ...free, entity: own }).status, "unknown");
    expectUpgrade(action, { ...free, entity: other }, "BASIC");
    expectUpgrade(action, { ...free, entity: { ...other, customFieldSupplied: true } }, "PRO");
    assert.equal(canPerform("timeEntries.startTimer", { ...free, entity: { subject: "self" } }).status, "unknown");
    expectUpgrade("timeEntries.startTimer", { ...free, entity: { subject: "other" } }, "BASIC");
    expectUpgrade("projects.create", { ...free, entity: { visibility: "private" } }, "BASIC");
    assert.equal(canPerform("projects.create", { ...free, entity: { visibility: "public" } }).status, "unknown");
    expectUpgrade("timeEntries.create", { ...free, entity: { billable: true } }, "BASIC");
    const customField = (action) => table.actions[action].when.filter(({ field }) => field === "customFieldSupplied");
    assert.deepEqual(customField("timeEntries.create"), customField("timeEntries.createForUser"));
    expectUpgrade("timeEntries.create", { ...free, entity: { customFieldSupplied: true } }, "PRO");
    expectUpgrade("timeEntries.update", { ...free, entity: { changesBillable: true } }, "BASIC");
    assert.equal(canPerform("timeEntries.update", {
        ...free, entity: { billable: true, changesBillable: false },
    }).status, "unknown");
    // A FREE workspace answered this one with 200 (spec/evidence/plan-free-20261222.json).
    assert.equal(canPerform("reports.summary", { ...free, entity: { measure: "EARNED" } }).status, "unknown");
    assert.equal(canPerform("reports.summary", { ...free, entity: { measure: "HIDE_AMOUNT" } }).status, "unknown");
    expectUpgrade("reports.summary", { plan: "STANDARD", entity: { measure: "COST" } }, "PRO");
    const revenue = canPerform("reports.summary", { plan: "STANDARD", entity: { measure: "EARNED" } });
    assert.equal(revenue.status, "unknown");
});

test("project changes and new roles use the requested feature independently of current state", () => {
    const free = { role: "owner", plan: "FREE" };
    assert.equal(canPerform("projects.update", { ...free, entity: { visibility: "private" } }).status, "unknown");
    expectUpgrade("projects.update", { ...free, entity: { visibility: "public", requestedVisibility: "private" } }, "BASIC");
    expectUpgrade("projects.updateEstimate", { plan: "STANDARD", entity: { budget: true } }, "PRO");
    assert.equal(canPerform("projects.updateEstimate", { plan: "BASIC", entity: { budget: false } }).status, "unknown");
    expectUpgrade("users.giveRole", { ...free, entity: { assignedRole: "PROJECT_MANAGER" } }, "BASIC");
    expectUpgrade("users.giveRole", { plan: "BASIC", entity: { assignedRole: "TEAM_MANAGER" } }, "STANDARD");
    assert.equal(canPerform("users.giveRole", { ...free, entity: { assignedRole: "WORKSPACE_ADMIN" } }).status, "unknown");
    assert.equal(canPerform("users.removeRole", { ...free, entity: { assignedRole: "TEAM_MANAGER" } }).status, "unknown");
});

test("ordinary requests do not inherit restrictions from unrelated premium options", () => {
    const free = { plan: "FREE" };
    const standard = { plan: "STANDARD" };
    assert.equal(canPerform("reports.summary", { ...free, entity: { exportType: "PDF" } }).status, "unknown");
    expectUpgrade("reports.summary", { ...free, entity: { exportType: "XLSX" } }, "BASIC");
    expectUpgrade("reports.detailed", { ...free, entity: { over31Days: true } }, "BASIC");
    expectUpgrade("reports.weekly", { ...free, entity: { exportType: "CSV", rounding: true } }, "STANDARD");
    expectUpgrade("reports.summary", { ...standard, entity: { fieldTarget: "USER" } }, "PRO");
    expectUpgrade("timeEntries.update", { ...standard, entity: { customFieldSupplied: true } }, "PRO");
    expectUpgrade("clients.update", { ...standard, entity: { clientCurrency: true } }, "PRO");
    // A FREE workspace accepted a billable task (spec/evidence/plan-free-20261222.json).
    assert.equal(canPerform("tasks.create", { ...free, entity: { billable: true } }).status, "unknown");
    expectUpgrade("tasks.update", { ...free, entity: { budget: true } }, "PRO");
    expectUpgrade("projects.create", { ...free, entity: { timeEstimate: true } }, "BASIC");
    const rate = canPerform("projects.create", { ...free, entity: { hourlyRate: true, billable: true, costRate: true } });
    assert.equal(rate.requiredPlan, "PRO");
    assert.equal(rate.requiredFeatures.filter((name) => name === "billable-rates").length, 1);
    expectUpgrade("invoiceItems.import", { ...standard, entity: { importExpenses: true } }, "PRO");
    assert.equal(canPerform("invoiceItems.import", { ...standard, entity: { importExpenses: false } }).status, "unknown");
    expectUpgrade("approvals.submitWithType", { ...standard, entity: { approvalType: "EXPENSE" } }, "PRO");
    assert.equal(canPerform("approvals.submitWithType", { ...standard, entity: { approvalType: "TIMESHEET" } }).status, "unknown");
    expectUpgrade("sharedReports.create", { ...standard, entity: { reportType: "EXPENSE_DETAILED" } }, "PRO");
    assert.equal(canPerform("sharedReports.view", { ...free, entity: { reportType: "EXPENSE_DETAILED" } }).status, "unknown");
});

test("an unknown subscription does not mean Free", () => {
    for (const plan of [undefined, "", "OTHER", "GOLD_2021", "PROFESSIONAL", "constructor", "__proto__"]) {
        assert.equal(canPerform("auditLogReport.search", { plan }).status, "unknown");
        assert.equal(canPerform("invoices.create", { plan }).status, "unknown");
    }
    // A FeaturePlan name carries its tier as the leading word (spec/model/plans.json#/planNames).
    for (const plan of ["PRO_TRIAL", "PRO_2021", "STANDARD_2021"]) {
        assert.equal(canPerform("auditLogReport.search", { plan }).requiredPlan, "ENTERPRISE");
    }
});

test("catalog gaps, missing documentation and contradictory tier claims stop generation", () => {
    for (const change of [
        (data) => { delete data.actions["tasks.create"]; },
        (data) => { data.actions["tasks.unknown"] = data.actions["tasks.create"]; },
        (data) => { delete data.sources.region; },
        (data) => { data.sources.audit.evidence = "observed"; },
        (data) => { data.introduced.STANDARD.invoicing = ["missing"]; },
        (data) => { data.introduced.BASIC.expenses = ["subscriptions"]; },
        (data) => { data.actions["tasks.updateCostRate"].plan = "STANDARD"; },
        (data) => { data.actions["reports.summary"].when[0].field = "unknown"; },
        (data) => { data.actions["reports.summary"].when[0].unless = "owner"; },
        (data) => { data.actions["projects.create"].requires = "ENTERPRISE"; },
    ]) {
        const copy = structuredClone(table);
        change(copy);
        assert.throws(() => compilePlans(capabilityActions, copy), assert.AssertionError);
    }
});

test("unknown identities suppress subject assumptions, not independent feature requirements", () => {
    const userId = "1".repeat(24);
    const incomplete = { plan: "FREE", entity: { userId, subject: "other" } };
    assert.equal(canPerform("timeEntries.createForUser", incomplete).status, "unknown");
    expectUpgrade("timeEntries.createForUser", { plan: "BASIC", entity: { userId, customFieldSupplied: true } }, "PRO");
    expectUpgrade("timeEntries.createForUser", {
        ...incomplete, userId, entity: { ...incomplete.entity, entryType: "BREAK" },
    }, "BASIC");
    const historical = { profile: "a", case: "invoice.create" };
    assert.equal(canPerform("invoices.create", { plan: "BASIC", settings: {}, historical }).status, "unknown");
    assert.equal(canPerform("invoices.create", { plan: "BASIC", entity: {}, historical }).status, "unknown");
});
