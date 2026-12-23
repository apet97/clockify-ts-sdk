import type { Capability, CapabilityContext, CapabilityMatch, CapabilityPlan, CombinedRoleEvidence } from "../capabilities.js";

import { ADDITIONAL_SETTINGS, CAPABILITY_TIERS, PLAN_ALIASES, PLAN_NAME_PATTERN, PLAN_SOURCES } from "./capability-data.js";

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
    // A FeaturePlan name such as ENTERPRISE_YEAR_2021 carries its tier as the leading word (PLAN_NAME_PATTERN).
    const tier = plan === undefined ? undefined : new RegExp(PLAN_NAME_PATTERN).exec(plan)?.[1];
    const normalized = alias ?? CAPABILITY_TIERS.find((value) => value === tier) ?? null;
    return { supplied, normalized, ...(alias && { source: PLAN_SOURCES.trial }) };
}

export function emptyMatch(plan: CapabilityMatch["plan"]): CapabilityMatch {
    return { plan, matchedSettings: [], relevantSettings: {}, ignoredSettings: {}, blockedSettings: [] };
}

/** Why a refusal without a recording of its own follows from a recorded one. */
export type DerivedRule = "disabled-module" | "refused-role" | "required-field" | "entry-policy";

export type UnknownCapability = Extract<Capability, { status: "unknown" }>;

export function unknownCapability(reason: string, match: CapabilityMatch): UnknownCapability {
    return { status: "unknown", evidence: "none", reason, match };
}

export const roleRefusal = ["Clockify refused this request for this role and settings.", "Check the workspace permissions for this action."] as const;

/**
 * A role that sees no expense without a project is told to name one: with a project the same roles create it. Without one
 * Clockify's answer is "User assigned to expense does not have permissions to view the expense's project"
 * (live-expense-writes.json rows 102 and 122; with a project rows 59 and 60, live-project-manager.json row 62).
 */
export const expenseWithoutProject = ["Clockify refused this expense without a project for this role.", "Supply a project that this user can see."] as const;

function refusesRole(answer: Capability): boolean {
    if (answer.evidence === "derived") return answer.rule === "refused-role";
    return answer.status === "restricted" && (answer.reason === roleRefusal[0] ||
        answer.reason === expenseWithoutProject[0] || answer.reason === "role_permission_unavailable");
}

export function derivedCapability(
    anchors: readonly [string, ...string[]], match: CapabilityMatch,
    ...[rule, cause, hint]: ["disabled-module", string] | ["refused-role"] | ["refused-role" | "required-field" | "entry-policy", string, string]
): Extract<Capability, { evidence: "derived" }> {
    const refused = "Clockify refused this request under settings that are no stricter than these.";
    const [reason, recovery] = rule === "disabled-module"
        ? ["Clockify refused this action even for the workspace owner while " + cause + ".",
            "Ask a workspace owner or administrator to change this workspace setting."]
        : cause !== undefined && hint !== undefined ? [refused + " " + cause, hint]
            : ["Clockify refused this role under settings that are no stricter than these.", roleRefusal[1]];
    const derivedFrom = [...anchors];
    return {
        status: "restricted", evidence: "derived", rule, derivedFrom, reason, recovery, source: anchors[0],
        match: { ...match, derivedRule: rule, derivedFrom },
    };
}

const permissionSource = "spec/evidence/capability-roles.json#/sources/permissions";
type Known = Exclude<Capability, UnknownCapability>;
const citation = (answer: Known) => answer.evidence === "derived" ? answer.source : answer.match.corroboratingCase ?? answer.source;

function roleEvidence(answer: Known): CombinedRoleEvidence {
    const { status, evidence, source, match: { corroboratingCase } } = answer;
    return {
        status, evidence, source, ...(corroboratingCase !== undefined && { corroboratingCase }),
        ...(answer.evidence === "derived" && { derivedRule: answer.rule, derivedFrom: answer.derivedFrom }),
    };
}

export function unionCapability(entries: readonly (readonly [role: string, answer: Capability])[], match: CapabilityMatch): Capability {
    const answers: Known[] = [];
    const unmeasured: string[] = [];
    const combinedRoles: Record<string, string> = {};
    const combinedEvidence: Record<string, CombinedRoleEvidence> = {};
    for (const [role, answer] of entries) {
        if (answer.status === "unknown") unmeasured.push(role);
        else {
            answers.push(answer);
            combinedRoles[role] = citation(answer);
            combinedEvidence[role] = roleEvidence(answer);
        }
    }
    const [first] = answers;
    if (!first || unmeasured.length) return unknownCapability("No answer for " + unmeasured.join(" or ") + " in this combination of roles.", match);
    const supported = answers.find((answer) => answer.status === "supported");
    const other = answers.find((answer) => answer.status === "restricted" && !refusesRole(answer));
    if (supported && other) return unknownCapability("The combined roles disagree for a reason other than the role.", match);
    const cause = supported ?? other ?? first;
    const { recordedCase: _single, derivedRule: _rule, derivedFrom: _refusals, corroboratingCase: _model, ...shared } = cause.match;
    const combined = { ...shared, combinedRoles, combinedEvidence };
    if (supported) return { status: "supported", evidence: "inferred", source: permissionSource,
        match: { ...combined, corroboratingCase: citation(supported) } };
    if (first.evidence === "derived" && answers.every((answer) => answer.evidence === "derived" && answer.rule === first.rule)) {
        const derivedFrom = [...new Set(answers.flatMap((answer) => answer.match.derivedFrom ?? []))];
        return { ...first, derivedFrom, match: { ...combined, derivedRule: first.rule, derivedFrom } };
    }
    return { status: "restricted", evidence: "inferred", source: permissionSource,
        reason: other?.reason ?? (first.reason === expenseWithoutProject[0] ? first.reason : "role_permission_unavailable"), recovery: cause.recovery ?? roleRefusal[1],
        match: { ...combined, corroboratingCase: citation(cause) } };
}

/** The owner's answer applied to an admin. Only an admin's own recording is an observation. */
export function ownerForAdmin(answer: Capability, source: string): Capability {
    if (answer.evidence === "derived") return { ...answer, match: { ...answer.match, corroboratingCase: source } };
    if (answer.evidence !== "observed" && answer.evidence !== "inferred") return answer;
    const { recordedCase: _owner, ...match } = answer.match;
    const proof = { evidence: "inferred", source, match: { ...match, corroboratingCase: answer.evidence === "observed"
        ? answer.source : answer.match.corroboratingCase } } as const;
    return answer.status === "supported" ? { ...proof, status: "supported" } :
        { ...proof, status: "restricted", reason: answer.reason, recovery: answer.recovery };
}

export function unconfirmedCapability(context: CapabilityContext, reason: string): Capability {
    return unknownCapability(reason, emptyMatch(planDetails(context.plan)));
}

export function includesPlan(actual: CapabilityPlan, required: CapabilityPlan): boolean {
    return CAPABILITY_TIERS.indexOf(actual) >= CAPABILITY_TIERS.indexOf(required);
}
