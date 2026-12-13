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
import type { ClockifyApi } from "./requests.js";
import { looksLikeClockifyId } from "./resolve.js";

/** Stable dotted SDK operation names, including the generated read and write methods. */
export type Action = OperationName;
export const capabilityActions: readonly Action[] = Object.freeze([...CAPABILITY_ACTIONS]);
export type WorkspaceRole = (typeof CAPABILITY_ROLES)[number];
type DocumentType = ClockifyApi.ChangeTrackerDocumentType;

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
    /** Presence of the observed required custom field in the workspace. */
    readonly requiredCustomField?: boolean;
    /** A value was supplied for that field on the observed per-user entry request. */
    readonly customFieldSupplied?: boolean;
    /** When supplying a checkbox, false is distinct from an omitted field. */
    readonly customFieldChecked?: boolean;
    /** Workspace default of the visible checkbox, independent of the submitted value. */
    readonly checkboxDefault?: boolean | null;
    /** State of the workspace Kiosk feature at the time of the custom-field probe. */
    readonly kiosk?: boolean;
    /** Preserve a supplied task. A taskless observation does not cover a task-linked entry. */
    readonly task?: boolean;
    readonly visibility?: "public" | "private";
    /** Whether the caller manages the target project. */
    readonly managed?: boolean;
    /** Team manager creation switches for tags, tasks, projects and clients in the UI. */
    readonly teamManagerCreation?: boolean;
    /** The caller's manager-role billable switch when member edits are disabled. */
    readonly managerBillableEdit?: boolean;
    /** Manager role's entry visibility when the workspace restricts member visibility. */
    readonly managerEntryVisibility?: "all" | "public" | "own";
    /** Explicit membership for an observed private project. */
    readonly projectMember?: boolean;
    readonly taskStatus?: "ACTIVE" | "DONE";
    readonly running?: boolean;
    /** Presence of a tag or nonblank description on an entry. */
    readonly tag?: boolean;
    readonly description?: boolean;
    readonly billable?: boolean;
    /** Whether this edit changes a completed entry's existing billable flag. */
    readonly changesBillable?: boolean;
    readonly invoiced?: boolean;
    readonly recurring?: boolean;
    readonly published?: boolean;
    readonly notifyUsers?: boolean;
    readonly measure?: "HIDE_AMOUNT" | "EARNED" | "COST" | "PROFIT";
    /** Type or repeated types selected on a change-history request, in request order. */
    readonly changes?: DocumentType | readonly [DocumentType, DocumentType, ...DocumentType[]];
    readonly invoiceStatus?: "UNSENT";
    readonly approvalState?: "PENDING" | "APPROVED" | "WITHDRAWN_APPROVAL";
    readonly policyScope?: "none" | "emptyGroup";
    readonly empty?: boolean;
    readonly groupOnly?: boolean;
    readonly receipt?: boolean;
    readonly fieldTarget?: "TIMEENTRY" | "USER";
    readonly onlyAdminCanEdit?: boolean;
    readonly fieldType?: ClockifyApi.CustomFieldType;
    /** Workspace state of a custom field explicitly enabled on the test project. */
    readonly fieldStatus?: "INACTIVE" | "VISIBLE";
    /** A project-specific custom-field default is supplied or already confirmed. */
    readonly fieldOverride?: boolean;
    readonly template?: boolean;
    readonly webhookEvent?: "NEW_TAG";
    /** An identical replacement observed against a previously approved entry. */
    readonly unchanged?: boolean;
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
    "required-number-field": ["A required custom number field is missing.", "Complete the required field in Clockify."],
    "required-typed-field": ["A required custom field is missing.", "Complete the required field in Clockify."],
    "required-field": ["A required project is missing.", "Supply a project."],
    "required-tag": ["A required tag is missing.", "Supply a tag."],
    "required-task": ["A required task is missing.", "Supply a task."],
    "task-without-project": ["Clockify refused this task without its project under the observed settings.",
        "Include the project that owns this task."],
    "required-description": ["A required description is missing.", "Supply a description."],
    "active-task": ["Clockify refused deletion of the active task.", "Complete the task before deleting it."],
    "active-project": ["Clockify refused deletion of the active project.", "Archive the project before deleting it."],
    "active-client": ["Clockify refused deletion of the active client.", "Archive the client before deleting it."],
    "billable-change": ["Clockify refused changing this entry from nonbillable to billable.",
        "Keep the original billable value or check the role's billable status permission."],
    "entry-combination": ["Clockify refused this entry for the observed project and task state.",
        "Check project access and try an active public project with no completed task."],
    "visible-field": ["Clockify refused to remove this workspace-visible field from the project.",
        "Review its workspace status and project override."],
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
        // Entity arrays are query values. Only settings arrays ignore order.
        const values = subset ? [...actual].sort() : [...actual];
        return values.every((v, i) => v === expected[i]);
    }
    if (!actual || !expected || typeof actual !== "object" || typeof expected !== "object" || Array.isArray(actual)) return false;
    const keys = Object.keys(expected);
    return (subset || keys.length === Object.keys(actual).length) &&
        keys.every((key) => Object.hasOwn(actual, key) && matches(Reflect.get(actual, key), Reflect.get(expected, key), subset));
}

// A snapshot asks about every operation. Index the immutable generated rows
// once, retaining their original order and evidence references within an action.
function byAction<Row extends readonly [Action, ...unknown[]]>(rows: readonly Row[]) {
    const groups = new Map<Action, Row[]>();
    for (const row of rows) {
        const group = groups.get(row[0]);
        if (group) group.push(row);
        else groups.set(row[0], [row]);
    }
    return groups;
}

const current = /* @__PURE__ */ byAction(CAPABILITY_ROWS);
const previous = /* @__PURE__ */ byAction(HISTORICAL_ROWS);

function resolve(context: CapabilityContext): (action: Action) => Capability {
    const { role, plan, region, tokenType, settings, entity, historical } = context;
    if (role === undefined || !plan || region !== "global" || tokenType !== "apiKey") return () => noEvidence;
    if (historical) {
        if (settings !== undefined || entity !== undefined || plan !== HISTORICAL_PLAN) return () => noEvidence;
        const index = CAPABILITY_ROLES.indexOf(role);
        return (action) => {
            const row = previous.get(action)?.find(([, profile, scenario]) =>
                profile === historical.profile && scenario === historical.case);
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
        const row = current.get(action)?.find(([, r, p, state]) =>
            role === r && p === profiles[0] && matches(entityState, state));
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
