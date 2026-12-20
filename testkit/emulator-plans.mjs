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
