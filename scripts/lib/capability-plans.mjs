import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const file = "spec/model/plans.json";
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
    return { tiers, aliases, requirements, roles, sources: references, ...compileSettings(table, rank) };
}

const official = () => JSON.parse(readFileSync(new URL("../../spec/official/clockify.official.2026-12-18.openapi.json", import.meta.url)));

/** Check the Feature flag, workspace setting and unavailable-answer tables against the official schema. */
function compileSettings(table, rank) {
    const { tiers, sources } = table;
    const schemas = official().components.schemas;
    const flagNames = schemas.Feature.oneOf[0].enum;
    const settingNames = Object.keys(schemas.WorkspaceSettingsDtoV1.properties);
    const tierOf = (feature) => feature === null ? tiers[0] : rank.has(feature) ? tiers[rank.get(feature)] : null;
    const cited = (ids) => Array.isArray(ids) && ids.length && ids.every((id) => Object.hasOwn(sources, id));

    const { featureFlags, settings, unavailable, planNames, ownerStated } = table;
    assert(cited(featureFlags?.sources) && cited(settings?.sources) && cited(planNames?.sources), "missing plan table evidence");
    assert.deepEqual(Object.keys(featureFlags.flags).sort(), [...flagNames].sort(), "feature flags differ from the official Feature enum");
    const flags = {};
    for (const [flag, feature] of Object.entries(featureFlags.flags)) {
        assert(feature === null || rank.has(feature), "unknown feature for flag " + flag);
        flags[flag] = feature === null ? null : { feature, plan: tierOf(feature) };
    }
    const recordedFlags = {};
    for (const [plan, source] of Object.entries(featureFlags.recorded)) {
        assert(tiers.includes(plan), "unknown plan in the recorded feature flags " + plan);
        recordedFlags[plan] = JSON.parse(readFileSync(new URL("../../" + source, import.meta.url))).features;
        for (const flag of recordedFlags[plan]) assert(Object.hasOwn(flags, flag), "unknown feature flag " + flag + " in " + source);
    }
    assert.deepEqual(Object.keys(settings.keys).sort(), [...settingNames].sort(), "settings differ from WorkspaceSettingsDtoV1");
    const settingRules = {};
    for (const [key, { feature, on, note }] of Object.entries(settings.keys)) {
        assert(feature === null || feature === "unknown" || rank.has(feature), "unknown feature for setting " + key);
        assert(note === undefined || typeof note === "string", "invalid note for setting " + key);
        if (feature !== null && feature !== "unknown") {
            assert(Array.isArray(on) && on.length && on.every((rule) => Array.isArray(rule.notIn) &&
                Object.keys(rule).every((name) => name === "notIn" || (name === "path" && typeof rule.path === "string"))),
            "setting " + key + " needs the values that use its feature");
        }
        settingRules[key] = feature === null ? { plan: tiers[0] } : feature === "unknown" ? { plan: null } :
            { plan: tierOf(feature), feature, on };
    }
    assert.equal(new RegExp(planNames.pattern).test(planNames.observed.value), true, "observed plan name does not match");
    const { features: answers } = unavailable;
    for (const [feature, answer] of Object.entries(answers)) {
        assert(rank.has(feature), "unknown feature with an unavailable answer " + feature);
        const recorded = answer.featureOff ?? answer.settingOn;
        assert(recorded && Number.isInteger(recorded.status) && recorded.label === "recorded" && typeof recorded.source === "string",
            "unrecorded answer for " + feature);
    }
    for (const fact of ownerStated) assert(tiers.includes(fact.plan) && typeof fact.fact === "string", "invalid owner-stated fact");
    return {
        flags, recordedFlags, settingRules, planPattern: planNames.pattern,
        unavailable: { features: answers, onPlan: compilePlanAnswers(table) }, ownerStated,
    };
}

/** The recorded answers of a workspace on a lower plan: each row is one gated request, with the feature that it needs. */
function compilePlanAnswers(table) {
    const source = table.unavailable.onPlan;
    const { context, rows } = JSON.parse(readFileSync(new URL("../../" + source, import.meta.url)));
    assert(table.tiers.includes(context.plan), "unknown plan in " + source);
    return {
        plan: context.plan,
        // An operation that answered for an unknown record looks the record up before the plan gate. A request that names no
        // record shows no such order: the refused search of the audit log had an empty `authors`, so it may be about the body.
        lookups: rows.flatMap(({ case: action, path, status, response, outcome }, index) =>
            outcome !== "other" || !/\{(?!workspaceId\})/.test(path) ? [] :
            [{ action, status, ...(response.message && { body: response }), source: source + "#/rows/" + index }]),
        rows: rows.flatMap(({ case: action, when, status, response, outcome }, index) => {
            assert(["refused", "answered", "other"].includes(outcome), "unlabelled plan answer " + index);
            if (outcome === "other") return [];
            assert((outcome === "refused") === (status >= 400), "status and outcome differ in row " + index);
            assert(outcome === "answered" || typeof response.message === "string", "no recorded sentence in row " + index);
            assert(!when || Object.keys(when).length === 1, "row " + index + " meets several conditions");
            const rule = table.actions[action];
            const [field, value] = when ? Object.entries(when)[0] : [];
            const need = when ? rule.when?.find((row) => row.field === field && row.value === value) : rule;
            const feature = need && need.plan !== context.plan ? need.features[0] :
                when ? undefined : table.ownerStated.find((fact) => fact.action === action)?.feature;
            // A recording outranks the documents: the table states a requirement exactly where the plan refuses the request.
            assert((feature !== undefined) === (outcome === "refused"), action + ": the plan table contradicts row " + index + " of " + source);
            return feature ? [{ action, ...(when && { field, value }), feature, status, body: response, source: source + "#/rows/" + index }] : [];
        }),
    };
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
        "Generated from the [reviewed evidence](./plans.json) and the [operation catalog](../surface/operation-parity.json). " +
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
    const tierOf = feature => tiers.find(name => Object.hasOwn(table.introduced[name], feature));
    const featureSources = feature => table.introduced[tierOf(feature)][feature].map(id => link(id)).join(", ");
    lines.push("", "## Feature flags by plan", "", text(table.featureFlags.scope), "",
        "| Feature flag | First tier | Feature | Clockify sources |", "| --- | --- | --- | --- |");
    for (const [flag, feature] of Object.entries(table.featureFlags.flags).sort()) {
        lines.push("| " + (feature === null ? [code(flag), "not documented", "—", link("featureEnum", "Feature enum")] :
            [code(flag), tierOf(feature), code(feature), featureSources(feature)]).join(" | ") + " |");
    }
    lines.push("", "## Workspace settings by plan", "", text(table.settings.scope), "",
        "| Setting | First tier | Feature | Values that use it | Clockify sources |", "| --- | --- | --- | --- | --- |");
    const values = on => on.map(({ path, notIn }) => (path ? code(path) + " " : "") + "not " + notIn.map(value => code(JSON.stringify(value))).join(" or ")).join("; ");
    for (const [key, { feature, on, note }] of Object.entries(table.settings.keys).sort()) {
        const cells = feature === null ? ["FREE", "—", "any", link("workspaceSettings", "workspace settings")] :
            feature === "unknown" ? ["not documented", "—", "—", link("workspaceSettings", "workspace settings")] :
                [tierOf(feature), code(feature), values(on), featureSources(feature)];
        lines.push("| " + [code(key), ...cells].join(" | ") + (note ? " " + text(note) : "") + " |");
    }
    const cell = value => code(JSON.stringify(value)).replaceAll("|", "\\|");
    lines.push("", "## Answers when a feature is unavailable", "", text(table.unavailable.scope), "",
        "| Feature | Switch | Recorded answer with the switch off or the setting on | Evidence |", "| --- | --- | --- | --- |");
    for (const [feature, answer] of Object.entries(table.unavailable.features)) {
        const recorded = answer.featureOff ?? answer.settingOn;
        lines.push("| " + [code(feature), code(answer.setting), recorded.status + " " + cell(recorded.body) +
            " (" + code(recorded.action) + ")", recorded.source].join(" | ") + " |");
    }
    const onPlan = compilePlanAnswers(table);
    lines.push("", "### Recorded on the " + onPlan.plan + " plan", "",
        "| SDK action | Request | Feature | Answer | Evidence |", "| --- | --- | --- | --- | --- |");
    for (const { action, field, value, feature, status, body, source } of onPlan.rows) {
        lines.push("| " + [code(action), field ? code(field + " = " + String(value)) : "—", code(feature),
            status + " " + cell(body), source].join(" | ") + " |");
    }
    lines.push("", "## Owner-stated facts", "");
    for (const fact of table.ownerStated) lines.push("- " + fact.plan + ", " + code(fact.action) + ": " + text(fact.fact));
    return lines.join("\n") + "\n";
}
