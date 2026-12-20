import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const file = "spec/evidence/capability-plans.json";
const read = () => JSON.parse(readFileSync(new URL("../../" + file, import.meta.url)));

const fields = new Map([
    ["subject", ["self", "other"]],
    ["visibility", ["public", "private"]],
    ["requestedVisibility", ["public", "private"]],
    ["assignedRole", ["WORKSPACE_ADMIN", "TEAM_MANAGER", "PROJECT_MANAGER"]],
    ["measure", ["HIDE_AMOUNT", "EARNED", "COST", "PROFIT"]],
    ["fieldTarget", ["TIMEENTRY", "USER"]],
    ["entryType", ["REGULAR", "BREAK"]],
    ["approvalType", ["TIMESHEET", "EXPENSE", "TIMESHEET_AND_EXPENSE"]],
    ["exportType", ["CSV", "XLSX", "JSON", "JSON_V1", "PDF", "ZIP"]],
    ["reportType", ["INVOICE_TIME", "ATTENDANCE_DETAILED", "ATTENDANCE_SUMMARY", "APPROVAL_DETAILED",
        "APPROVAL_SUMMARY", "BALANCE_LIST", "INVOICE_AMOUNT_LIST", "INVOICE_DETAILED", "TIMEOFF_DETAILED",
        "TIMEOFF_HOLIDAY", "TIMEOFF_BALANCE", "ASSIGNMENT_LIST", "ASSIGNMENT_SCHEDULE", "EXPENSE_DETAILED",
        "EXPENSE_SUMMARY"]],
    ...["billable", "changesBillable", "customFieldSupplied", "budget", "timeEstimate", "hourlyRate",
        "costRate", "taskRate", "projectAccess", "userGroups", "clientCurrency", "importExpenses",
        "rounding", "timeAudit", "filterByApproval", "filterByInvoice", "over31Days"].map((field) => [field, [true, false]]),
]);

/** Check the reviewed minimum for every catalog action against the cumulative feature table. */
export function compilePlans(actions, table = read()) {
    const { tiers, aliases, introduced, sources } = table;
    assert.equal(table.schemaVersion, 1, "unsupported plan table");
    assert.equal(table.catalog, "spec/surface/operation-parity.json", "unexpected operation catalog");
    assert.deepEqual(tiers, ["FREE", "BASIC", "STANDARD", "PRO", "ENTERPRISE"], "unexpected tier order");
    assert.deepEqual(aliases, { TRIAL: "PRO" }, "only the trial has a documented equivalent");
    assert.deepEqual(Object.keys(introduced).sort(), [...tiers].sort(), "incomplete plan feature map");
    assert.deepEqual(Object.keys(table.actions).sort(), [...actions].sort(), "plan table differs from operation catalog");

    for (const [name, { evidence, url, fact }] of Object.entries(sources)) {
        assert.equal(evidence, "documented", "undocumented plan source " + name);
        assert(typeof fact === "string" && fact.trim(), "missing fact for " + name);
        assert(["https://clockify.me", "https://docs.clockify.me"].includes(new URL(url).origin),
            "expected a Clockify URL for " + name);
    }
    const references = {};
    for (const name of ["trial", "cumulative", "region", "audit"]) {
        assert(Object.hasOwn(sources, name), "missing plan source " + name);
        references[name] = file + "#/sources/" + name;
    }

    const rank = new Map();
    for (const [index, tier] of tiers.entries()) {
        for (const [feature, ids] of Object.entries(introduced[tier])) {
            assert(!rank.has(feature), "multiple minimum plans for " + feature);
            assert(Array.isArray(ids) && ids.length && ids.every((id) => typeof id === "string" && Object.hasOwn(sources, id)),
                "missing feature evidence for " + feature);
            rank.set(feature, index);
        }
    }

    function validate(action, { plan, features }) {
        assert(Array.isArray(features) && features.length && features.every((name) => rank.has(name)),
            "unknown or missing feature for " + action);
        const minimum = Math.max(...features.map((name) => rank.get(name)));
        assert.equal(plan, tiers[minimum], "incorrect minimum for " + action);
        return minimum;
    }

    // The lowest tier on which each role exists. A role answers alike on every tier that has it.
    const roleTable = table.roles;
    assert.deepEqual(Object.keys(roleTable ?? {}).sort(), ["features", "scope", "sources"], "unexpected role plan table");
    assert(Array.isArray(roleTable.sources) && roleTable.sources.length &&
        roleTable.sources.every((id) => Object.hasOwn(sources, id)), "missing role plan evidence");
    assert.deepEqual(Object.keys(roleTable.features).sort(),
        ["admin", "member", "owner", "project_manager", "team_manager"], "role plan table differs from the roles");
    const roles = {};
    for (const [role, feature] of Object.entries(roleTable.features)) {
        assert(rank.has(feature), "unknown feature for role " + role);
        roles[role] = tiers[rank.get(feature)];
    }
    references.roles = file + "#/roles";

    const requirements = {};
    for (const action of actions) {
        const row = table.actions[action];
        assert(Object.keys(row).every((key) => ["plan", "features", "when", "note"].includes(key)),
            "unexpected plan rule for " + action);
        const minimum = validate(action, row);
        const { plan, features, when } = row;
        const requirement = { plan, features, source: file + "#/actions/" + action };
        if (when !== undefined) {
            assert(Array.isArray(when) && when.length, "empty conditional requirements for " + action);
            const conditions = new Set();
            for (const condition of when) {
                const { field, value } = condition;
                assert.deepEqual(Object.keys(condition).sort(), ["features", "field", "plan", "value"],
                    "unexpected condition fields for " + action);
                assert(fields.get(field)?.includes(value), "invalid entity condition for " + action);
                const key = JSON.stringify([field, value]);
                assert(!conditions.has(key), "duplicate entity condition for " + action);
                conditions.add(key);
                assert(validate(action, condition) > minimum, "redundant plan condition for " + action);
            }
            requirement.when = when;
        }
        requirements[action] = requirement;
    }
    return { tiers, aliases, requirements, roles, sources: references };
}

/** Keep the review copy adjacent to the source used by the compiler. */
export function renderPlanTable({ requirements, tiers }, table = read()) {
    const code = value => "`" + value + "`";
    const text = value => value.replaceAll("|", "\\|").replaceAll("\n", " ");
    const link = (id, label = id.replace(/[A-Z]/g, letter => " " + letter.toLowerCase())) =>
        "[" + label + "](" + table.sources[id].url + ")";
    const names = features => features.map(code).join(", ");
    const condition = ({ field, value, plan, features }) =>
        code(field + " = " + String(value)) + " → " + plan + " (" + names(features) + ")";
    const entries = Object.keys(requirements).sort();
    const lines = [
        "# Workspace plan requirements",
        "",
        "Generated from the [reviewed evidence](./capability-plans.json) and the [operation catalog](../surface/operation-parity.json). " +
            "Run `node scripts/generate-capabilities.mjs` after editing the evidence.",
        "",
        table.scope, "", table.evaluation, "",
        "The " + link("trial", "free trial") + " includes Pro features. " + link("cumulative", "Plan tiers") +
            " are cumulative. " + link("region", "Data regions") + " determine hosting. " +
            "Use the [feature list](#features-by-plan) to check the source for each requirement.",
        "",
        "## Actions",
        "",
        "| SDK action | Minimum | Features | Additional requirements | Scope |",
        "| --- | --- | --- | --- | --- |",
    ];
    for (const name of entries) {
        const { plan, features, when = [] } = requirements[name];
        lines.push("| " + [code(name), plan, names(features), when.map(condition).join("<br>") || "—",
            text(table.actions[name].note ?? "—")].join(" | ") + " |");
    }
    lines.push("", "## Roles by plan", "", text(table.roles.scope), "",
        "| Role | First tier | Clockify sources |", "| --- | --- | --- |");
    for (const [role, feature] of Object.entries(table.roles.features)) {
        const tier = tiers.find(name => Object.hasOwn(table.introduced[name], feature));
        lines.push("| " + [code(role), tier, table.introduced[tier][feature].map(id => link(id)).join(", ")].join(" | ") + " |");
    }
    lines.push("", "## Features by plan", "",
        "| First tier | Feature | Clockify sources |", "| --- | --- | --- |");
    for (const tier of tiers) {
        for (const feature of Object.keys(table.introduced[tier]).sort()) {
            const sources = table.introduced[tier][feature].map(id => link(id)).join(", ");
            lines.push("| " + [tier, code(feature), sources].join(" | ") + " |");
        }
    }
    return lines.join("\n") + "\n";
}
