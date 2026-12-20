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

/** The answer for a call whose feature the plan lacks: inferred from the feature-off recording, else documented text. */
export function planAnswer(features) {
    return matrix().unavailableAnswer(features?.[0] ?? "", "plan");
}

let catalog;
/**
 * Clockify validates a request body (400) before its plan or feature gate (spec/evidence/plan-unavailable-20261220.json#/rows/9).
 * Returns the reply for a body that lacks a field the official schema requires, or undefined. The text is inferred:
 * recorded replies name the field ("Invoice number is required").
 */
export function bodyRefusal(action, method, body) {
    if (!["POST", "PUT", "PATCH"].includes(method)) return;
    catalog ??= createRequire(import.meta.url)("tsx/cjs/api").require("../wrapper/operations.ts", import.meta.url);
    const operation = catalog.operations().get(action);
    if (!operation) return;
    const problem = catalog.operationInputProblems(operation, { body: body ?? undefined })
        .find(text => text.startsWith("body") && text.endsWith(" is missing"));
    if (!problem) return;
    const field = problem.slice(0, -" is missing".length).split(".").at(-1);
    const name = field === "body" ? "Request body" : field.slice(0, 1).toUpperCase() + field.slice(1);
    return { status: 400, body: { code: 501, message: name + " is required" }, label: "inferred" };
}

/** The owner-stated Free rule: a project PUT must send isPublic true. Returns the plan refusal, or undefined. */
export function ownerStatedRefusal(action, plan, body) {
    if (action !== "projects.update") return;
    const normalized = tier(plan);
    if (!normalized) return;
    try {
        matrix().checkPlan(action, { supplied: plan, plan: normalized, features: null, settings: {} }, { body });
    } catch (error) {
        if (error?.name !== "PlanUnavailableError") throw error;
        return { requiredPlan: error.requiredPlan, answer: { ...error.answer, label: "owner-stated" } };
    }
}
