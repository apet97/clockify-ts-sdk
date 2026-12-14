import type { Capability, CapabilityContext, CapabilityMatch, CapabilityPlan } from "../capabilities.js";

import { ADDITIONAL_SETTINGS, CAPABILITY_TIERS, PLAN_ALIASES, PLAN_SOURCES } from "./capability-data.js";

// Only explicit replay can use a narrower recording. A partial workspace
// response might otherwise look identical to a projection that predates a
// relevant field, such as timeOff.active. Newer groups always take precedence.
const additionalGroups = [...new Set(ADDITIONAL_SETTINGS.map(key => key.split(".")[0]!))];
export function expandedSettings(settings: CapabilityContext["settings"]): boolean {
    return !!settings && additionalGroups.some(key => Object.hasOwn(settings, key));
}

/** A routing or credential conflict invalidates even a plan-only answer. */
export const transportConflict = Symbol("transportConflict");
/** A planner can prove a write is outside the recorded controls while
 * still knowing the plan and the caller's base role. */
export const outsideControls = Symbol("outsideControls");
export type LookupContext = CapabilityContext & {
    [transportConflict]?: "region" | "tokenType";
    [outsideControls]?: string;
};

export function planDetails(plan: string | undefined): CapabilityMatch["plan"] {
    const supplied = plan ?? null;
    const alias = plan && Object.hasOwn(PLAN_ALIASES, plan) ? PLAN_ALIASES[plan] : undefined;
    const normalized = alias ?? CAPABILITY_TIERS.find((tier) => tier === plan) ?? null;
    return { supplied, normalized, ...(alias && { source: PLAN_SOURCES.trial }) };
}

export function emptyMatch(plan: CapabilityMatch["plan"]): CapabilityMatch {
    return { plan, matchedSettings: [], relevantSettings: {}, ignoredSettings: {}, blockedSettings: [] };
}

export function unknownCapability(reason: string, match: CapabilityMatch): Capability {
    return { status: "unknown", evidence: "none", reason, match };
}

export function unconfirmedCapability(context: CapabilityContext, reason: string): Capability {
    return unknownCapability(reason, emptyMatch(planDetails(context.plan)));
}

export function includesPlan(actual: CapabilityPlan, required: CapabilityPlan): boolean {
    return CAPABILITY_TIERS.indexOf(actual) >= CAPABILITY_TIERS.indexOf(required);
}
