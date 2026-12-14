import {
    ADDITIONAL_SETTINGS,
    CAPABILITY_ACTIONS,
    CAPABILITY_PROFILES,
    CAPABILITY_ROLES,
    CAPABILITY_ROWS,
    CAPABILITY_SETTINGS,
    CAPABILITY_SOURCES,
    type CAPABILITY_TIERS,
    CREATION_POLICIES,
    CREATION_SWITCHES,
    HISTORICAL_PLAN,
    HISTORICAL_ROWS,
    IRRELEVANT_SETTINGS,
    MANAGER_WRITES,
    RELEVANT_SETTINGS,
    PLAN_REQUIREMENTS,
    PLAN_SOURCES,
    ROLE_LIMITS,
    SETTINGS_EVIDENCE,
} from "./internal/capability-data.js";
import {
    emptyMatch, expandedSettings, includesPlan, outsideControls, planDetails, transportConflict, unknownCapability, type LookupContext,
} from "./internal/capability-result.js";
import type { IdInput } from "./internal/domain-ids.js";
import type { ClockifyRegion, ClockifyRegionHost } from "./internal/routing.js";
import type { OperationName } from "./operations.js";
import type { ClockifyApi, SharedReportType } from "./requests.js";
import { looksLikeClockifyId } from "./resolve.js";

export { parseCapabilityEntity } from "./internal/capability-entity.js";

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
    /** A timer POST with the client's current UTC second, or a start about one minute earlier. */
    readonly timerStart?: "current" | "backdated";
    readonly approved?: boolean;
    readonly locked?: boolean;
    readonly archived?: boolean;
    /** Whether a project is supplied on an entry. */
    readonly project?: boolean;
    /** Presence of the observed required custom field in the workspace. */
    readonly requiredCustomField?: boolean;
    /** A custom field value is supplied in a per-user creation or entry replacement. */
    readonly customFieldSupplied?: boolean;
    /** When supplying a checkbox, false is distinct from an omitted field. */
    readonly customFieldChecked?: boolean;
    /** Workspace default of the visible checkbox, independent of the submitted value. */
    readonly checkboxDefault?: boolean | null;
    /** State of the workspace Kiosk feature at the time of the custom-field probe. */
    readonly kiosk?: boolean;
    /** Exact all-zero add-on ID used to check an empty webhook filter. */
    readonly addonFilter?: "zero-id";
    /** Preserve a supplied task. A taskless observation does not cover a task-linked entry. */
    readonly task?: boolean;
    readonly visibility?: "public" | "private";
    /** projects.create sends a name and omits isPublic. No explicit visibility is requested. */
    readonly usesProjectDefault?: true;
    /** A visibility change in projects.update, distinct from the project's current visibility. */
    readonly requestedVisibility?: "public" | "private";
    /** The write requests a monetary budget for a project or task. */
    readonly budget?: boolean;
    /** The write sets a time estimate on a project or task. */
    readonly timeEstimate?: boolean;
    /** The request sets a project hourly rate, including an explicit zero rate. */
    readonly hourlyRate?: boolean;
    /** The request sets a labor cost rate. */
    readonly costRate?: boolean;
    /** A task embedded in a new project requests a rate or billable status. */
    readonly taskRate?: boolean;
    /** The request assigns project members, uses specific groups or sets a client currency. */
    readonly projectAccess?: boolean;
    readonly userGroups?: boolean;
    readonly clientCurrency?: boolean;
    /** The requested type, independent of whether the timer is running. */
    readonly entryType?: "REGULAR" | "BREAK";
    readonly approvalType?: "TIMESHEET" | "EXPENSE" | "TIMESHEET_AND_EXPENSE";
    readonly importExpenses?: boolean;
    /** Optional shared report type, export format and report controls. */
    readonly reportType?: SharedReportType;
    readonly exportType?: "CSV" | "XLSX" | "JSON" | "JSON_V1" | "PDF" | "ZIP";
    readonly rounding?: boolean;
    readonly timeAudit?: boolean;
    /** Report status filters set to a value other than ALL. */
    readonly filterByApproval?: boolean;
    readonly filterByInvoice?: boolean;
    /** The requested report covers more than 31 local calendar days. */
    readonly over31Days?: boolean;
    /** Role granted by users.giveRole. Context.role is the caller. */
    readonly assignedRole?: "WORKSPACE_ADMIN" | "TEAM_MANAGER" | "PROJECT_MANAGER";
    /** Whether the caller manages the target project. */
    readonly managed?: boolean;
    /** Whether the team manager manages the user whose time or expenses are being written. */
    readonly managedUser?: boolean;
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
    /** Whether this edit changes the existing billable flag. */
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
    /** The user's sole effective role. Omit for combined roles or additional grants such as financial management. */
    readonly role?: WorkspaceRole;
    readonly plan?: string;
    /** Replay the 30-field settings projection in recordings made for SDK 0.11. Leave unset for workspace responses. */
    readonly recordedSettings?: "0.11";
    /** Raw workspaceSettings from workspaces.get. Missing switches are not assumed to be off. */
    readonly settings?: Readonly<Record<string, unknown>>;
    readonly tokenType?: "apiKey" | "addonToken";
    /** Routing input. Only a conflict with the bound transport prevents a lookup. */
    readonly region?: ClockifyRegion | ClockifyRegionHost;
    readonly entity?: CapabilityEntity;
    /** Replay an exact historical role-access-matrix case, separately from current workspace settings. */
    readonly historical?: { readonly profile: string; readonly case: string };
}

export type CapabilityPlan = (typeof CAPABILITY_TIERS)[number];

export interface CapabilityMatch {
    readonly plan: {
        readonly supplied: string | null;
        readonly normalized: CapabilityPlan | null;
        /** Documented alias, when the supplied plan was normalized. */
        readonly source?: string;
        readonly recorded?: string;
        readonly recordedSource?: string;
        /** Documents why a recorded plan applies to this tier. */
        readonly inheritanceSource?: string;
    };
    /** A redacted recording and zero-based row, or a named historical case. */
    readonly recordedCase?: string;
    /** The caller's workspace read when the owner saw a different creation policy. */
    readonly callerSettingsSource?: string;
    /** Owner policy used to select controls for the caller-specific workspace read. */
    readonly ownerCreationPolicy?: string;
    /** A second source corroborating a role inference. It is not a settings match. */
    readonly corroboratingCase?: string;
    /** Same creation request with the team manager's grant disabled and enabled. */
    readonly creationControls?: { readonly disabled: string; readonly enabled: string };
    /** Additional fields absent from both an older recording and this context. */
    readonly unrecordedSettings?: readonly string[];
    /** Paths of display and identifying data excluded from the permission projection. No values are retained. */
    readonly omittedMetadata?: readonly string[];
    readonly matchedSettings: readonly string[];
    /** Controls that changed this action for at least one measured role. */
    readonly relevantSettings: Readonly<Record<string, string>>;
    /** Setting name to the ledger-backed comparison proving irrelevance. */
    readonly ignoredSettings: Readonly<Record<string, string>>;
    /** Missing or different switches in the nearest otherwise compatible case. */
    readonly blockedSettings: readonly string[];
}

type ObservedMatch = CapabilityMatch & { readonly recordedCase: string };

/** Narrow on evidence to access the corresponding proof and recovery details. */
export type Capability = {
    readonly status: "unknown";
    readonly evidence: "none";
    readonly reason: string;
    readonly match: CapabilityMatch;
    readonly source?: never;
    readonly recovery?: never;
    readonly requiredPlan?: never;
    readonly requiredFeatures?: never;
} | {
    readonly status: "restricted";
    readonly evidence: "documented";
    readonly reason: "plan_feature_unavailable";
    readonly requiredPlan: CapabilityPlan;
    readonly requiredFeatures: readonly string[];
    readonly recovery: string;
    readonly source: string;
    readonly match: CapabilityMatch;
} | ({
    readonly evidence: "inferred";
    readonly source: string;
    readonly match: CapabilityMatch & { readonly corroboratingCase: string };
    readonly requiredPlan?: never;
    readonly requiredFeatures?: never;
} & (
    | { readonly status: "supported"; readonly reason?: never; readonly recovery?: never }
    | { readonly status: "restricted"; readonly reason: "role_permission_unavailable"; readonly recovery: string }
)) | ({
    readonly evidence: "observed";
    readonly source: string;
    readonly match: ObservedMatch;
    readonly requiredPlan?: never;
    readonly requiredFeatures?: never;
} & (
    | { readonly status: "supported"; readonly reason?: never; readonly recovery?: never }
    | { readonly status: "restricted"; readonly reason: string; readonly recovery: string }
));

export type CapabilitySnapshot = Readonly<Record<Action, Capability>>;

const restrictions = {
    "force-timer": ["Clockify refused this request with Force timer enabled.", "Use a current timer for new work. Ask a workspace admin about corrections."],
    locked: ["The time entry is in a locked period.", "Choose a date outside the locked period."],
    approved: ["The timesheet period is approved.", "Ask an approver to withdraw the approval before editing."],
    archived: ["Clockify refused the archived project.", "Choose an active project."],
    "required-custom-field": ["A required custom text field is missing.", "Complete the required field in Clockify."],
    "required-number-field": ["A required custom number field is missing.", "Complete the required field in Clockify."],
    "required-typed-field": ["A required custom field is missing.", "Complete the required field in Clockify."],
    "required-field": ["A required project is missing.", "Supply a project."],
    "required-tag": ["A required tag is missing.", "Supply a tag."],
    "bulk-required-tag": ["Clockify required a tag on the bulk entry update.",
        "The bulk request has no tagIds field. Check timeEntries.update for the individual entry and supply its tag IDs."],
    "required-task": ["A required task is missing.", "Supply a task."],
    "task-without-project": ["Clockify refused this task without its project under the observed settings.",
        "Include the project that owns this task."],
    "required-description": ["A required description is missing.", "Supply a description."],
    "duplicate-requirement": ["Clockify refused to duplicate this entry after a field became required.",
        "Check the original entry for missing required fields before duplicating it."],
    "active-task": ["Clockify refused deletion of the active task.", "Complete the task before deleting it."],
    "active-project": ["Clockify refused deletion of the active project.", "Archive the project before deleting it."],
    "active-client": ["Clockify refused deletion of the active client.", "Archive the client before deleting it."],
    "billable-change": ["Clockify refused changing this entry from nonbillable to billable.",
        "Keep the original billable value or check the role's billable status permission."],
    "billable-create": ["Clockify refused creating this entry as billable.",
        "Log a nonbillable entry or check this role's billable status permission."],
    "cost-report": ["Clockify refused this report measure while workspace cost rates were off.",
        "Hide amounts, request earnings or enable cost rates and check access again."],
    "entry-combination": ["Clockify refused this entry for the observed project and task state.",
        "Check project access and try an active public project with no completed task."],
    "visible-field": ["Clockify refused to remove this workspace-visible field from the project.",
        "Review its workspace status and project override."],
    role: ["Clockify refused this request for this role and settings.", "Check the workspace permissions for this action."],
} as const;

function result(supported: boolean, source: string, match: ObservedMatch, cause: keyof typeof restrictions = "role"): Capability {
    if (supported) return { status: "supported", evidence: "observed", source, match };
    const [reason, recovery] = restrictions[cause];
    return { status: "restricted", evidence: "observed", reason, recovery, source, match };
}

function matches(actual: unknown, expected: unknown, subset = false): boolean {
    if (actual === expected) return true;
    if (Array.isArray(expected)) {
        // Page, approval role and working day settings are unordered string lists.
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

type Case = (typeof CAPABILITY_ROWS)[number][3][number];
type PlanDetails = CapabilityMatch["plan"];

function subjectState({ entity, userId: actor }: CapabilityContext): CapabilityEntity | undefined {
    if (entity?.userId === undefined) return entity ?? {};
    const { userId, ...state } = entity;
    const valid = (id: unknown): id is string => typeof id === "string" && id.length === 24 && looksLikeClockifyId(id);
    if (!valid(actor) || !valid(userId)) return;
    // IDs differing only in case do not establish two different accounts.
    if (actor !== userId && actor.toLowerCase() === userId.toLowerCase()) return;
    const subject = actor === userId ? "self" : "other";
    if (state.subject !== undefined && state.subject !== subject) return;
    return { ...state, subject };
}

function independentFeatures(entity: CapabilityEntity = {}): CapabilityEntity {
    const { subject: _subject, ...features } = entity;
    return features;
}

function planRestriction(action: Action, plan: PlanDetails, state: CapabilityEntity): Extract<Capability, { evidence: "documented" }> | undefined {
    const tier = plan.normalized;
    if (!tier || !Object.hasOwn(PLAN_REQUIREMENTS, action)) return;
    const rule = PLAN_REQUIREMENTS[action];
    let required = rule.plan;
    const features = [...rule.features];
    for (const condition of rule.when ?? []) {
        if (!Object.hasOwn(state, condition.field) || state[condition.field] !== condition.value) continue;
        if (!includesPlan(required, condition.plan)) required = condition.plan;
        for (const feature of condition.features) if (!features.includes(feature)) features.push(feature);
    }
    if (includesPlan(tier, required)) return;
    const name = required.slice(0, 1) + required.slice(1).toLowerCase();
    return {
        status: "restricted", evidence: "documented", reason: "plan_feature_unavailable",
        requiredPlan: required, requiredFeatures: features, source: rule.source, match: emptyMatch(plan),
        recovery: "Upgrade the workspace to " + name + (required === "ENTERPRISE" ? "" : " or a higher plan") +
            ", then check the role and settings.",
    };
}

function recordedPlan(plan: PlanDetails, recorded: string): PlanDetails {
    return {
        ...plan, recorded,
        ...(recorded === "TRIAL" && { recordedSource: PLAN_SOURCES.trial }),
        ...(plan.normalized === "ENTERPRISE" && recorded !== "ENTERPRISE" && { inheritanceSource: PLAN_SOURCES.cumulative }),
    };
}

// Explicit payloads in scripts/live/role-access-probe.mjs. Only consult these
// after matching the recorded action, profile, exact scenario and caller.
const historicalFeatures: Partial<Record<Action, Record<string, CapabilityEntity>>> = {
    "approvals.submitWithType": { "approval.submit_own_expense": { approvalType: "EXPENSE" } },
    "approvals.submitForUserWithType": { "approval.submit_for_other_expense": { approvalType: "EXPENSE" } },
    "approvals.resubmit": { "approval.resubmit_own_expense": { approvalType: "EXPENSE" } },
    "projects.create": { "project.create": { visibility: "private" } },
    "projects.update": {
        "project.rate_set": { hourlyRate: true },
        "project.rate_set_switch_on": { hourlyRate: true },
    },
    "reports.detailed": { "report.detailed_everyone": { over31Days: true } },
    "tasks.update": { "task.update_joined": { timeEstimate: true } },
    "timeEntries.createForUser": {
        "entry.create_for_other": { subject: "other" },
        "entry.create_for_other_switch_on": { subject: "other" },
    },
    "timeEntries.update": {
        "entry.update_other": { subject: "other" },
        "entry.update_other_switch_on": { subject: "other" },
    },
    "users.giveRole": { "user.role_grant": { assignedRole: "PROJECT_MANAGER" } },
};

function historicalCase(action: Action, historical: NonNullable<CapabilityContext["historical"]>, role: WorkspaceRole, plan: PlanDetails) {
    const row = previous.get(action)?.find(([, profile, scenario]) =>
        profile === historical.profile && scenario === historical.case);
    const actor = CAPABILITY_ROLES.indexOf(role);
    const status = row?.[3][actor];
    if (status == null) return;
    const code = row?.[4]?.[actor];
    const source = "spec/evidence/role-access-matrix.json#" + [historical.profile, role, historical.case].join("/");
    const match = { ...emptyMatch(recordedPlan(plan, HISTORICAL_PLAN)), recordedCase: source };
    const facts = historicalFeatures[action]?.[historical.case];
    const observed = result(status >= 200 && status < 300, source, match, code === 4005 ? "approved" : code === 1003 ? "locked" : "role");
    return { facts, match, observed };
}

const settingPaths = new Map(CAPABILITY_SETTINGS.map((name) => [name, name.split(".")]));
// The recorder excludes names, addresses, display labels, assignment IDs
// and audit timestamps. A new switch must never silently join that list.
const metadataPaths = new Set([
    "companyAddress", "customLabels", "projectGroupingLabel", "projectLabel", "taskLabel",
    "breakSettings.defaultBreakEntities", "timeOff.showDefaultPoliciesMessageToUsers",
    "auditLogSettings.timeEntryStartedRecording", "auditLogSettings.projectStartedRecording",
    "auditLogSettings.clientStartedRecording", "auditLogSettings.tagStartedRecording",
    "auditLogSettings.expensesStartedRecording",
]);
// Schedules compare as a unit. Still check their field names, including
// when the recording for this action happened to have a null schedule.
function recordedFields() {
    const fields = new Map<string, Set<string>>();
    for (const { settings } of CAPABILITY_PROFILES) {
        for (const [key, value] of Object.entries(settings)) {
            if (!fields.has(key)) fields.set(key, new Set());
            if (value && typeof value === "object" && !Array.isArray(value)) {
                for (const name of Object.keys(value)) fields.get(key)!.add(name);
            }
        }
    }
    return fields;
}
const settingFields = /* @__PURE__ */ recordedFields();
const pageChoices = new Set(CAPABILITY_SETTINGS.filter((name) => name.startsWith("adminOnlyPages."))
    .map((name) => name.slice("adminOnlyPages.".length)));
function settingValue(settings: CapabilityContext["settings"], name: string): unknown {
    // Automatic schedules in the ledger always supply an effective cutoff.
    // A null date alongside a schedule cannot establish an unlocked period.
    if (name === "lockTimeEntries" && settings?.automaticLock != null && settings.lockTimeEntries === null) return;
    if (name.startsWith("adminOnlyPages.")) {
        const pages = settings?.adminOnlyPages;
        return Array.isArray(pages) ? pages.includes(settingPaths.get(name)![1]) : undefined;
    }
    let value: unknown = settings;
    for (const key of settingPaths.get(name)!) {
        if (!value || typeof value !== "object" || !Object.hasOwn(value, key)) return;
        value = Reflect.get(value, key);
    }
    return value;
}

// Most profiles differ in one switch. Index those differences once so a
// snapshot can compare the caller's settings to the common values just once.
function indexProfiles(full: boolean) {
    const keys = full ? CAPABILITY_SETTINGS : CAPABILITY_SETTINGS.filter((key) => !ADDITIONAL_SETTINGS.includes(key));
    let common: unknown[] | undefined;
    const profiles = new Map<number, Map<string, unknown>>();
    for (const [id, { settings }] of CAPABILITY_PROFILES.entries()) {
        if (expandedSettings(settings) !== full) continue;
        common ??= keys.map((key) => settingValue(settings, key));
        const changes = new Map<string, unknown>();
        for (const [i, key] of keys.entries()) {
            const value = settingValue(settings, key);
            if (!matches(value, common[i]) || !matches(common[i], value)) changes.set(key, value);
        }
        profiles.set(id, changes);
    }
    return { keys, profiles, common: common ?? [] };
}

const originalIndex = /* @__PURE__ */ indexProfiles(false);
const expandedIndex = /* @__PURE__ */ indexProfiles(true);
function compareProfiles({ settings, recordedSettings }: CapabilityContext) {
    const full = recordedSettings !== "0.11" || expandedSettings(settings);
    const { keys, profiles, common } = full ? expandedIndex : originalIndex;
    let initial: string[] | undefined;
    const cache = new Map<number, string[]>();
    const extra: string[] = [];
    const metadata: string[] = [];
    function outside(path: string) {
        if (metadataPaths.has(path)) metadata.push(path);
        else extra.push(path);
    }
    if (settings) {
        for (const key of Object.keys(settings)) {
            const fields = settingFields.get(key);
            if (!fields) outside(key);
            else if (fields.size) {
                const group = settings[key];
                if (!group || typeof group !== "object" || Array.isArray(group)) continue;
                for (const field of Object.keys(group)) {
                    if (!fields.has(field)) outside(key + "." + field);
                }
            }
        }
    }
    function differs(key: string, expected: unknown) {
        const supplied = settingValue(settings, key);
        return supplied === undefined || !matches(supplied, expected, true);
    }
    function compare(id: number) {
        const prior = cache.get(id);
        if (prior) return prior;
        const changes = profiles.get(id);
        if (!changes) return;
        initial ??= keys.filter((key, i) => differs(key, common[i]));
        const differences = initial.filter((key) => !changes.has(key));
        for (const [key, value] of changes) if (differs(key, value)) differences.push(key);
        cache.set(id, differences);
        return differences;
    }
    return { compare, keys, full, extra, metadata };
}

// Share immutable citations between lookups. Generating links for every
// irrelevant setting dominates large snapshots otherwise.
function settingProof(action: Action, full: boolean, required: readonly string[]) {
    const available = (key: string) => full || !ADDITIONAL_SETTINGS.includes(key);
    const ignored = new Set((IRRELEVANT_SETTINGS[action] ?? []).filter(available));
    // These comparisons held the manager's separate UI choice constant.
    // Without that choice we still need the workspace flag that tells us
    // whether the caller has to supply it. Explain that dependency too.
    for (const key of required) ignored.delete(key);
    const relevant = (RELEVANT_SETTINGS[action] ?? []).filter(available);
    const base = SETTINGS_EVIDENCE + "#/actions/" + action + "/";
    const links = (kind: string, keys: readonly string[]) =>
        Object.freeze(Object.fromEntries(keys.map((key) => [key, base + kind + "/" + key])));
    return { ignored, ignoredSettings: links("irrelevant", [...ignored]), relevantSettings: links("relevant", relevant) };
}
const proofs = new Map<string, ReturnType<typeof settingProof>>();

function billableChoice(action: Action, state: CapabilityEntity): boolean {
    return state.managerBillableEdit === undefined &&
        (action === "timeEntries.update" || (action === "timeEntries.create" && state.billable === true));
}

function observedResult(
    action: Action, role: WorkspaceRole, state: CapabilityEntity, plan: PlanDetails, index: ReturnType<typeof compareProfiles>,
): Capability {
    const cases = current.get(action);
    if (!cases) return unknownCapability("No current observation covers this action.", emptyMatch(plan));
    const group = cases.find(([, actor, entity]) => role === actor && matches(state, entity));
    if (!group) return unknownCapability("No observation covers this role and entity state.", emptyMatch(plan));
    const manager = role.endsWith("_manager");
    const required = [];
    if (manager && (state.subject === "other" || action === "timeEntries.listInProgress") && state.managerEntryVisibility === undefined) {
        required.push("onlyAdminsSeeAllTimeEntries");
    }
    const creationFlag = CREATION_SWITCHES[action];
    if (role === "team_manager" && creationFlag && state.teamManagerCreation === undefined) required.push(creationFlag);
    if (manager && billableChoice(action, state)) {
        required.push("onlyAdminsCanChangeBillableStatus");
    }
    if (role === "team_manager" && state.subject === "other" && MANAGER_WRITES.includes(action) &&
        state.managedUser === undefined) required.push("canManagerEditUsersTime");
    const proofKey = [action, index.full, ...required].join("/");
    if (!proofs.has(proofKey)) proofs.set(proofKey, settingProof(action, index.full, required));
    const { ignored, ignoredSettings, relevantSettings } = proofs.get(proofKey)!;
    let nearest: Case | undefined, blocked: string[] = [];
    let distance = Infinity;
    let conflict = false;
    for (const row of group[3]) {
        const profile = CAPABILITY_PROFILES[row[0]]!;
        const recorded = planDetails(profile.plan).normalized;
        if (recorded !== "PRO" && recorded !== plan.normalized) continue;
        const missing = index.compare(row[0]);
        if (!missing) continue;
        const blockers = missing.filter((key) => !ignored.has(key));
        if (nearest && !blockers.length && !blocked.length &&
            (nearest[1] !== row[1] || (nearest[4] ?? undefined) !== (row[4] ?? undefined))) conflict = true;
        // Prefer an exact recording over an equivalent projection, preserving
        // stable provenance for callers replaying a specific cassette.
        if (!nearest || blockers.length < blocked.length || (blockers.length === blocked.length && missing.length < distance)) {
            nearest = row;
            blocked = blockers;
            distance = missing.length;
        }
    }
    if (!nearest) return unknownCapability("No observation covers this set of recorded settings.", {
        ...emptyMatch(plan), ignoredSettings, relevantSettings,
        blockedSettings: [...index.extra, ...ADDITIONAL_SETTINGS.filter((key) => !(IRRELEVANT_SETTINGS[action] ?? []).includes(key))],
    });
    blocked.push(...index.extra);
    const matchedSettings = index.keys.filter((key) => !ignored.has(key) && !blocked.includes(key));
    const match = {
        plan, matchedSettings, relevantSettings, ignoredSettings, blockedSettings: blocked.sort(),
        ...(!index.full && ADDITIONAL_SETTINGS.length > 0 && { unrecordedSettings: [...ADDITIONAL_SETTINGS] }),
        ...(index.metadata.length > 0 && { omittedMetadata: [...index.metadata].sort() }),
    };
    if (blocked.length) return unknownCapability("Missing or different settings prevent a match.", match);
    if (conflict) return unknownCapability("The matching observations disagree.", match);
    const source = CAPABILITY_SOURCES[nearest[2]]! + "#rows/" + String(nearest[3]);
    const cause = action === "timeEntries.startTimer" && nearest[4] === "required-tag" ? "bulk-required-tag" : nearest[4] ?? undefined;
    return result(nearest[1] === "supported", source, {
        ...match, recordedCase: source, plan: recordedPlan(plan, CAPABILITY_PROFILES[nearest[0]]!.plan),
        ...(nearest[5] !== undefined && { callerSettingsSource: CAPABILITY_SOURCES[nearest[2]]! + "#rows/" + String(nearest[5]) }),
        ...(nearest[6] !== undefined && { ownerCreationPolicy: nearest[6] }),
    }, cause);
}

// The team manager's checkbox can be absent from the workspace DTO.
// For another role, require both a controlled pair and a settings match.
function creationDecision(action: Action, role: WorkspaceRole, state: CapabilityEntity, plan: PlanDetails,
    settings: CapabilityContext["settings"], index: ReturnType<typeof compareProfiles>): Capability | undefined {
    const rule = CREATION_POLICIES[action];
    if (!rule || role === "team_manager" || state.teamManagerCreation !== undefined) return;
    const control = observedResult(action, role, { ...state, teamManagerCreation: true }, plan, index);
    if (control.evidence !== "observed") return;
    const policy = control.match.ownerCreationPolicy ?? settingValue(settings, "entityCreationPermissions." + rule.field);
    const pair = rule.pairs.find((p) => p.role === role && p.policy === policy && matches(state, p.entity));
    if (!pair || control.status !== pair.status) return;
    if (settings?.[rule.flag] !== true && !control.match.callerSettingsSource) return;
    const [disabled, enabled] = pair.cases;
    const match = { ...control.match, corroboratingCase: disabled, creationControls: { disabled, enabled } };
    const proof = { source: rule.source, evidence: "inferred", match } as const;
    return control.status === "supported" ? { ...proof, status: "supported" } : {
        ...proof, status: "restricted", reason: "role_permission_unavailable",
        recovery: "Check the creation permission for this role and any required project access.",
    };
}

function resolve(context: LookupContext): (action: Action) => Capability {
    const { role, tokenType, historical } = context;
    const plan = planDetails(context.plan);
    const invalid = context[transportConflict];
    if (invalid) return () => unknownCapability("Conflicting " + invalid + " on the bound client.", emptyMatch(plan));
    if (!plan.normalized) return () => unknownCapability("Missing or unrecognized workspace plan.", emptyMatch(plan));
    if (historical && (context.settings !== undefined || context.entity !== undefined)) {
        return () => unknownCapability("Historical cases cannot be combined with settings or entity facts.", emptyMatch(plan));
    }
    const state = subjectState(context);
    // Unconfirmed identities invalidate subject-based gates. They do not
    // change whether a request includes a break, a rate or a custom field.
    const planFacts = state ?? independentFeatures(context.entity);
    const compare = compareProfiles(context);
    const pages = context.settings?.adminOnlyPages;
    const invalidPages = pages !== undefined && (!Array.isArray(pages) ||
        pages.some((page: unknown) => typeof page !== "string" || !pageChoices.has(page)) ||
        new Set(pages).size !== pages.length);
    return (action) => {
        if (action === "projects.create" && planFacts.usesProjectDefault && planFacts.visibility !== undefined) {
            const { visibility: _explicit, ...independent } = planFacts;
            return planRestriction(action, plan, independent) ??
                unknownCapability("Conflicting project visibility inputs.", emptyMatch(plan));
        }
        const replay = historical && role && tokenType === "apiKey" ? historicalCase(action, historical, role, plan) : undefined;
        const restriction = planRestriction(action, plan, replay?.facts ?? planFacts);
        if (restriction) return replay?.facts ? { ...restriction, match: replay.match } : restriction;
        if (plan.normalized !== "PRO" && plan.normalized !== "ENTERPRISE") {
            return unknownCapability("No role observations cover this plan.", emptyMatch(plan));
        }
        if (tokenType !== "apiKey") return unknownCapability("Only API keys were measured.", emptyMatch(plan));
        if (!role || !CAPABILITY_ROLES.includes(role)) return unknownCapability("Missing or unrecognized role.", emptyMatch(plan));
        if (historical) return replay?.observed ??
            unknownCapability("No observation covers this historical case and role.", emptyMatch(plan));
        if (!state) return unknownCapability("The actor and target identities could not be confirmed.", emptyMatch(plan));
        if (invalidPages) return unknownCapability("Unrecognized workspace page permissions.", {
            ...emptyMatch(plan), blockedSettings: ["adminOnlyPages"],
        });
        if (state.kiosk !== undefined && context.settings?.kioskEnabled !== undefined &&
            state.kiosk !== context.settings.kioskEnabled) {
            return unknownCapability("The Kiosk setting conflicts with the entry context.", {
                ...emptyMatch(plan), blockedSettings: ["kioskEnabled"],
            });
        }
        const rule = ROLE_LIMITS[action];
        const corroboratingCase = rule?.subject && rule.subject !== state.subject ? undefined : rule?.cases[role];
        // These workspace switches determine which *additional* role facts
        // are required. Projecting a setting away cannot supply a UI choice.
        if (role.endsWith("_manager")) {
            const creationFlag = CREATION_SWITCHES[action];
            if (role === "team_manager" && creationFlag && context.settings?.[creationFlag] === true &&
                state.teamManagerCreation === undefined) {
                return unknownCapability("Supply teamManagerCreation from the manager's role permissions.", {
                    ...emptyMatch(plan), blockedSettings: [creationFlag],
                });
            }
            if (role === "team_manager" && state.subject === "other" && state.managedUser === undefined &&
                context.settings?.canManagerEditUsersTime === true && MANAGER_WRITES.includes(action)) {
                return unknownCapability("Supply managedUser for this team manager and target user.", {
                    ...emptyMatch(plan), blockedSettings: ["canManagerEditUsersTime"],
                });
            }
            // A separate role restriction can settle the question without
            // access to the time-entry controls, e.g. another user's webhook.
            if (!corroboratingCase && (state.subject === "other" || action === "timeEntries.listInProgress") &&
                state.managerEntryVisibility === undefined &&
                context.settings?.onlyAdminsSeeAllTimeEntries === true) {
                return unknownCapability("Supply managerEntryVisibility from the manager's role permissions.", {
                    ...emptyMatch(plan), blockedSettings: ["onlyAdminsSeeAllTimeEntries"],
                });
            }
            if (!corroboratingCase && billableChoice(action, state) && context.settings?.onlyAdminsCanChangeBillableStatus === true) {
                return unknownCapability("Supply managerBillableEdit from the manager's role permissions.", {
                    ...emptyMatch(plan), blockedSettings: ["onlyAdminsCanChangeBillableStatus"],
                });
            }
        }
        // Preserve the original public control. An omitted wire value
        // uses a separate case, even if the workspace defaults to public.
        let target = state;
        if (action === "projects.create" && state.visibility === "public") {
            const { visibility: _visibility, ...facts } = state;
            target = facts;
        }
        const outside = context[outsideControls];
        const observed = outside ? unknownCapability(outside, emptyMatch(plan)) : observedResult(action, role, target, plan, compare);
        if (observed.status !== "unknown") return observed;
        const creation = outside ? undefined : creationDecision(action, role, target, plan, context.settings, compare);
        if (creation) return creation;
        // The published rule must cover the target. Keep the settings
        // that prevented a direct match visible, even for this inference.
        if (!rule || !corroboratingCase) return observed;
        if (rule.subject === "other" && state.managedUser === true) {
            return unknownCapability("Team management is an additional role for this caller.", observed.match);
        }
        if (action.startsWith("tasks.") && state.managed === true && (role === "member" || role === "team_manager")) {
            return unknownCapability("Project management is an additional role for this caller.", observed.match);
        }
        return {
            status: "restricted", evidence: "inferred", reason: "role_permission_unavailable",
            source: rule.source, recovery: rule.recovery,
            match: { ...observed.match, corroboratingCase },
        };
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
