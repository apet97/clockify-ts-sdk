import {
    CAPABILITY_ACTIONS,
    CAPABILITY_PROFILES,
    CAPABILITY_ROLES,
    CAPABILITY_ROWS,
    CAPABILITY_SOURCES,
    HISTORICAL_PLAN,
    HISTORICAL_ROWS,
} from "./internal/capability-data.js";
import type { IdInput } from "./internal/domain-ids.js";
import type { ClockifyRegion } from "./internal/routing.js";
import type { OperationName } from "./operations.js";
import { looksLikeClockifyId } from "./resolve.js";

/** Stable dotted SDK operation names, including the generated read and write methods. */
export type Action = OperationName;
export const capabilityActions: readonly Action[] = Object.freeze([...CAPABILITY_ACTIONS]);
export type WorkspaceRole = (typeof CAPABILITY_ROLES)[number];

export interface CapabilityEntity {
    readonly subject?: "self" | "other";
    /** Target user. When provided, the actor ID must be known and agree with any subject. */
    readonly userId?: IdInput<"user">;
    /** A running timer and a completed time entry share the same POST route. */
    readonly mode?: "manual" | "timer";
    readonly approved?: boolean;
    readonly locked?: boolean;
    readonly archived?: boolean;
    /** Whether a project is supplied on an entry. */
    readonly project?: boolean;
    /** A visible, required workspace TIMEENTRY text field is omitted. */
    readonly requiredCustomField?: boolean;
    /** State of the workspace Kiosk feature at the time of the custom-field probe. */
    readonly kiosk?: boolean;
    /** Preserve a supplied task. A taskless observation does not cover a task-linked entry. */
    readonly task?: boolean;
    readonly visibility?: "public" | "private";
    /** Whether the caller manages the target project. */
    readonly managed?: boolean;
}

export interface CapabilityContext {
    /** Caller identity for comparing a target user with measured self/other cases. */
    readonly userId?: IdInput<"user">;
    readonly role?: WorkspaceRole;
    readonly plan?: string;
    /** Raw workspaceSettings from workspaces.get. Missing switches are not assumed to be off. */
    readonly settings?: Readonly<Record<string, unknown>>;
    readonly tokenType?: "apiKey" | "addonToken";
    readonly region?: ClockifyRegion;
    readonly entity?: CapabilityEntity;
    /** Replay an exact historical role-access-matrix case, separately from current workspace settings. */
    readonly historical?: { readonly profile: string; readonly case: string };
}

export interface Capability {
    readonly status: "supported" | "restricted" | "unknown";
    readonly evidence: "observed" | "documented" | "inferred" | "none";
    readonly reason?: string;
    readonly requiredRole?: WorkspaceRole;
    readonly recovery?: string;
    /** Repository evidence path and observation reference. */
    readonly source?: string;
}

export type CapabilitySnapshot = Readonly<Record<Action, Capability>>;

const noEvidence: Capability = Object.freeze({
    status: "unknown",
    evidence: "none",
    reason: "No observation covers this action and context.",
});

const restrictions = {
    locked: ["The time entry is in a locked period.", "Choose a date outside the locked period."],
    approved: ["The timesheet period is approved.", "Ask an approver to withdraw the approval before editing."],
    archived: ["Clockify refused the archived project.", "Choose an active project."],
    "required-custom-field": ["A required custom text field is missing.", "Complete the required field in Clockify."],
    "required-field": ["A required project is missing.", "Supply a project."],
    role: ["Clockify refused this request for this role and settings.", "Check the workspace permissions for this action."],
} as const;

function result(supported: boolean, source: string, cause: keyof typeof restrictions = "role"): Capability {
    if (supported) return { status: "supported", evidence: "observed", source };
    const [reason, recovery] = restrictions[cause];
    return { status: "restricted", evidence: "observed", reason, recovery, source };
}

function matches(actual: unknown, expected: unknown, subset = false): boolean {
    if (actual === expected) return true;
    if (Array.isArray(expected)) {
        // adminOnlyPages and approvalRoles are unordered string lists on the wire.
        if (!Array.isArray(actual) || actual.length !== expected.length || !actual.every((v) => typeof v === "string")) return false;
        return [...actual].sort().every((v, i) => v === expected[i]);
    }
    if (!actual || !expected || typeof actual !== "object" || typeof expected !== "object" || Array.isArray(actual)) return false;
    const keys = Object.keys(expected);
    return (subset || keys.length === Object.keys(actual).length) &&
        keys.every((key) => Object.hasOwn(actual, key) && matches(Reflect.get(actual, key), Reflect.get(expected, key), subset));
}

function resolve(context: CapabilityContext): (action: Action) => Capability {
    const { role, plan, region, tokenType, settings, entity, historical } = context;
    if (role === undefined || !plan || region !== "global" || tokenType !== "apiKey") return () => noEvidence;
    if (historical) {
        if (settings !== undefined || entity !== undefined || plan !== HISTORICAL_PLAN) return () => noEvidence;
        const index = CAPABILITY_ROLES.indexOf(role);
        return (action) => {
            const row = HISTORICAL_ROWS.find(([name, profile, scenario]) =>
                name === action && profile === historical.profile && scenario === historical.case);
            const status = row?.[3][index];
            if (status == null) return noEvidence;
            const code = row?.[4]?.[index];
            return result(status >= 200 && status < 300,
                "spec/evidence/role-access-matrix.json#" + [historical.profile, role, historical.case].join("/"),
                code === 4005 ? "approved" : code === 1003 ? "locked" : "role");
        };
    }
    const profiles = CAPABILITY_PROFILES.flatMap((p, index) =>
        plan === p.plan && matches(settings, p.settings, true) ? [index] : []);
    if (profiles.length !== 1) return () => noEvidence;
    let entityState = entity ?? {};
    if (entity?.userId !== undefined) {
        const { userId, ...state } = entity;
        const valid = (id: unknown): id is string => typeof id === "string" && id.length === 24 && looksLikeClockifyId(id);
        if (!valid(context.userId) || !valid(userId)) return () => noEvidence;
        // IDs differing only in case do not establish two different accounts.
        if (context.userId !== userId && context.userId.toLowerCase() === userId.toLowerCase()) return () => noEvidence;
        const subject = context.userId === userId ? "self" : "other";
        if (state.subject !== undefined && state.subject !== subject) return () => noEvidence;
        entityState = { ...state, subject };
    }
    return (action) => {
        const row = CAPABILITY_ROWS.find(([name, r, p, state]) =>
            name === action && role === r && p === profiles[0] && matches(entityState, state));
        if (!row) return noEvidence;
        return result(row[4] === "supported", CAPABILITY_SOURCES[row[5]]! + "#rows/" + String(row[6]), row[7]);
    };
}

/** Pure lookup. A successful probe only establishes the outcome under the recorded conditions. */
export function canPerform(action: Action, context: CapabilityContext): Capability {
    return resolve(context)(action);
}

/** Evaluate every catalog operation against the same immutable view of the supplied context. */
export function capabilitySnapshot(context: CapabilityContext): CapabilitySnapshot {
    const lookup = resolve(context);
    return Object.freeze(Object.fromEntries(capabilityActions.map((name) => [name, Object.freeze(lookup(name))]))) as CapabilitySnapshot;
}
