// The plan matrix (spec/model/plans.json) as the twin applies it: which Feature flags and settings a plan has,
// and what Clockify answers when a feature is unavailable. The rules come from the SDK's plan guard.
import { createRequire } from "node:module";

let guard;
function matrix() {
    if (!guard) {
        const { require: load } = createRequire(import.meta.url)("tsx/cjs/api");
        guard = load("../wrapper/plan-guard.ts", import.meta.url);
    }
    return guard;
}

const tier = (plan) => matrix().normalizePlan(plan);

/** The plan that decides for the name that a workspace shows: ENTERPRISE for ENTERPRISE_YEAR_2021 (live-roles.json row 4). An unknown name stays. */
export const planOf = (name) => name === "TRIAL" ? name : tier(name) ?? name;

/** WorkspaceDtoV1.features for a plan, or undefined for a plan without a documented tier. */
export function planFeatures(plan) {
    const normalized = tier(plan);
    return normalized ? [...matrix().planFeatureFlags(normalized)] : undefined;
}

/** Settings the plan cannot hold, switched off; other settings unchanged. */
export function planSettings(plan, settings) {
    const normalized = tier(plan);
    return normalized ? matrix().settingsForPlan(normalized, settings) : settings;
}

/** Throw a TypeError naming the first setting in the patch whose feature the plan lacks. */
export function refuseUnavailableSettings(plan, patch) {
    const normalized = tier(plan);
    if (!normalized) return;
    const facts = { supplied: plan, plan: normalized, features: null, settings: {} };
    for (const [key, value] of Object.entries(patch)) {
        try {
            matrix().checkSetting(facts, key, value);
        } catch (error) {
            if (error?.name !== "PlanUnavailableError") throw error;
            throw new TypeError("The " + plan + " plan has no " + error.features.join(", ") + " feature, so " + key +
                " cannot be set to " + JSON.stringify(value) + ". It needs " + error.requiredPlan + ".");
        }
    }
}

let catalog;
/** The entry of an operation in the SDK's catalogue, with the schema of its input. */
export function catalogued(action) {
    catalog ??= createRequire(import.meta.url)("tsx/cjs/api").require("../wrapper/operations.ts", import.meta.url);
    return catalog.operations().get(action);
}

/**
 * The reply for a body that lacks a field the official schema requires, on a plan without the feature, or undefined. It is
 * inferred twice. The order: Clockify validates a body before it refuses a feature that an ENTERPRISE workspace switched
 * off (spec/evidence/plan-unavailable-20261220.json#/rows/9), and no recording shows it for a plan gate. The text: recorded
 * replies name the field ("Invoice number is required").
 */
export function bodyRefusal(action, method, body) {
    if (!["POST", "PUT", "PATCH"].includes(method)) return;
    const operation = catalogued(action);
    if (!operation) return;
    const problem = catalog.operationInputProblems(operation, { body: body ?? undefined })
        .find(text => text.startsWith("body") && text.endsWith(" is missing"));
    if (!problem) return;
    const field = problem.slice(0, -" is missing".length).split(".").at(-1);
    const name = field === "body" ? "Request body" : field.slice(0, 1).toUpperCase() + field.slice(1);
    return { status: 400, body: { code: 501, message: name + " is required" }, label: "inferred" };
}

// The stored record that an update replaces: the table and the path parameter that names it.
const replaced = {
    "projects.update": ["projects", "projectId"], "tasks.update": ["tasks", "taskId"],
    "timeEntries.update": ["entries", "timeEntryId"], "clients.update": ["clients", "clientId"],
};

// The records that a request names, for the operations that look them up before the plan gate.
const named = {
    "approvals.updateStatus": ({ path, state }) => [state.approvals, [path.approvalRequestId]],
    "timeEntries.deleteMany": ({ query, state }) => [state.entries, [query["time-entry-ids"]].flat()],
};

// A search of the audit log on TRIAL: 401 without a body, for the owner and for each other role (capabilities-audit-member-20261213085618556.json
// row 11, ...-project-manager-20261213085650581.json row 11, ...-team-manager-20261213085634869.json row 11).
const auditLog = { status: 401, body: null, label: "recorded",
    source: "spec/evidence/cassettes/elevation/capabilities-access-20261213044148188.json#rows/3" };

/**
 * The plan gate that this request meets, or undefined: { requiredPlan, features, answer }. `answer` is what Clockify
 * answers, or undefined when no recording shows it. The stored record tells a change from a value that an update sends
 * back. `kept` marks an update that only sends back a paid rate, break or field value: no recording shows if it is accepted.
 */
export function planRefusal(action, plan, { body, query, path, state, userId, role, tokenType }) {
    const normalized = tier(plan);
    if (!normalized) return;
    const [table, key] = replaced[action] ?? [];
    const current = table && state[table].find(row => row.id === path[key]);
    const target = action === "timeEntries.update" ? current?.userId : action.startsWith("timeEntries.") ? path.userId : undefined;
    const entity = target ? { subject: target === userId ? "self" : "other" } : {};
    const gate = (stored) => {
        try {
            matrix().checkPlan(action, { supplied: plan, plan: normalized, features: null, settings: {} }, { body, query, path }, entity, stored);
        } catch (error) {
            if (error?.name !== "PlanUnavailableError") throw error;
            return error;
        }
    };
    const error = gate(current);
    if (!error) {
        const kept = current && gate();
        return kept && { requiredPlan: kept.requiredPlan, features: kept.features, kept: true };
    }
    const { requiredPlan, features } = error;
    if (action === "auditLogReport.search" && plan === "TRIAL" && tokenType === "apiKey") return { requiredPlan, features, answer: auditLog };
    const lookup = matrix().planLookup(action, normalized);
    const [records, ids] = lookup ? named[action]({ path, query, state }) : [];
    const answer = lookup && ids.some(id => !records.some(row => row.id === id)) ? lookup : error.answer;
    // The recordings are the owner's, with an API key.
    return { requiredPlan, features, answer: answer && { ...answer, label: role === "owner" && tokenType === "apiKey" ? answer.label : "inferred" } };
}
