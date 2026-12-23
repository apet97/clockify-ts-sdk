import {
    ADDITIONAL_SETTINGS,
    ADMIN_MODEL,
    CAPABILITY_PROFILES,
    CAPABILITY_ROLES,
    CAPABILITY_ROWS,
    CAPABILITY_SETTINGS,
    CAPABILITY_SOURCES,
    type CAPABILITY_TIERS,
    COMBINED_ROWS,
    CREATION_POLICIES,
    CREATION_SWITCHES,
    DERIVED_ENTRY_ANCHORS,
    DERIVED_EXCLUSIONS,
    DERIVED_FIELD_ANCHORS,
    DERIVED_FIXED_SETTINGS,
    DERIVED_MODULE_RULES,
    DERIVED_MONOTONICITY,
    DERIVED_ROLE_ANCHORS,
    HISTORICAL_PLAN,
    HISTORICAL_ROWS,
    IRRELEVANT_SETTINGS,
    MANAGER_WRITES,
    MEDIATED_SETTINGS,
    OBSERVED,
    RELEVANT_SETTINGS,
    PLAN_REQUIREMENTS,
    PLAN_SOURCES,
    ROLE_LIMITS,
    ROLE_PLANS,
    SCOPED_IRRELEVANT_SETTINGS,
    SETTINGS_EVIDENCE,
    UNLOCKED_SETTINGS,
} from "./internal/capability-data.js";
import {
    derivedCapability, emptyMatch, expandedSettings, expenseWithoutProject, includesPlan, outsideControls, ownerForAdmin, planDetails, roleRefusal,
    transportConflict, unionCapability, unknownCapability, type DerivedRule, type LookupContext, type UnknownCapability,
} from "./internal/capability-result.js";
import { invalidSettings } from "./internal/capability-settings.js";
import type { IdInput } from "./internal/domain-ids.js";
import type { ClockifyRegion, ClockifyRegionHost } from "./internal/routing.js";
import { OPERATION_NAMES } from "./operations-data.js";
import type { OperationName } from "./operations.js";
import type { ClockifyApi, SharedReportType } from "./requests.js";
import { looksLikeClockifyId } from "./resolve.js";

export { parseCapabilityEntity } from "./internal/capability-entity.js";
export type { DerivedRule } from "./internal/capability-result.js";

/** Stable dotted SDK operation names, including the generated read and write methods. */
export type Action = OperationName;
export const capabilityActions: readonly Action[] = Object.freeze([...OPERATION_NAMES]);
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
    /** Role granted or removed by users.giveRole or users.removeRole. Context.role identifies the caller. */
    readonly assignedRole?: "WORKSPACE_ADMIN" | "TEAM_MANAGER" | "PROJECT_MANAGER";
    /** Role of the user whose role or status changes. An admin can't demote or deactivate another admin. */
    readonly targetRole?: "admin" | "owner" | "other";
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
    /** The user's sole effective role. Use roles for a combination and omit both for additional grants such as financial management. */
    readonly role?: WorkspaceRole;
    /** All roles of a user with several. Supply either this or role. Without a recording of the same combination,
     * the answer follows from each role's own answer and is unknown if any of those is unknown. */
    readonly roles?: readonly WorkspaceRole[];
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

/** One role's own proof within a combination of roles. */
export interface CombinedRoleEvidence {
    readonly status: "supported" | "restricted" | "unknown";
    readonly evidence: "observed" | "derived" | "inferred" | "documented" | "none";
    readonly source: string;
    readonly corroboratingCase?: string;
    readonly derivedRule?: DerivedRule;
    readonly derivedFrom?: readonly string[];
}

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
    /** Evidence used for each role of a combination that was not recorded itself. */
    readonly combinedRoles?: Readonly<Record<string, string>>;
    /** How each of those roles was answered, including the rule behind a derived refusal. */
    readonly combinedEvidence?: Readonly<Record<string, CombinedRoleEvidence>>;
    /** The inference behind a derived refusal and the recorded refusals it rests on. */
    readonly derivedRule?: DerivedRule;
    readonly derivedFrom?: readonly string[];
    /** Same creation request with the team manager's grant disabled and enabled. */
    readonly creationControls?: { readonly disabled: string; readonly enabled: string };
    /** Additional fields absent from both an older recording and this context. */
    readonly unrecordedSettings?: readonly string[];
    /** Paths of display and identifying data excluded from the permission projection. No values are retained. */
    readonly omittedMetadata?: readonly string[];
    readonly matchedSettings: readonly string[];
    /** Controls that changed this action for at least one measured role. One of them can still appear in ignoredSettings
     * when comparisons for this role alone never changed the answer. */
    readonly relevantSettings: Readonly<Record<string, string>>;
    /** Setting name to the ledger-backed comparison proving irrelevance. */
    readonly ignoredSettings: Readonly<Record<string, string>>;
    /** Different settings whose effect the supplied entity fact already states, with the recorded comparison.
     * For example, entity.locked covers two different lock dates. */
    readonly mediatedSettings?: Readonly<Record<string, string>>;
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
    | { readonly status: "restricted"; readonly reason: string; readonly recovery: string }
)) | {
    readonly status: "restricted";
    readonly evidence: "derived";
    /** The rule carrying a recorded module, role, required field or entry policy refusal. */
    readonly rule: DerivedRule;
    /** Recorded refusals, as a redacted recording and zero-based row. */
    readonly derivedFrom: readonly string[];
    readonly reason: string;
    readonly recovery: string;
    readonly source: string;
    readonly match: CapabilityMatch & {
        readonly derivedRule: DerivedRule;
        readonly derivedFrom: readonly string[];
    };
    readonly requiredPlan?: never;
    readonly requiredFeatures?: never;
} | ({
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
        "Supply tagIds for each entry, or use timeEntries.update with tagIds. A bulk update without tagIds also clears the tags that an entry has."],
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
    "expense-project": expenseWithoutProject,
    role: roleRefusal,
} as const;

function result(supported: boolean, source: string, match: ObservedMatch, cause: keyof typeof restrictions = "role"): Extract<Capability, { evidence: "observed" }> {
    if (supported) return { status: "supported", evidence: "observed", source, match };
    const [reason, recovery] = restrictions[cause];
    return { status: "restricted", evidence: "observed", reason, recovery, source, match };
}

function refusalCause(action: Action, [profile, , , , reason]: Case, state: CapabilityEntity): keyof typeof restrictions {
    // While expenses are off, Clockify refuses them for that reason, with a project too.
    if (action === "expenses.create" && state.subject === "self" && state.project === false && !reason &&
        settingValue(CAPABILITY_PROFILES[profile]!.settings, "expensesEnabled") !== false) return "expense-project";
    return action === "timeEntries.startTimer" && reason === "required-tag" ? "bulk-required-tag" : reason ?? "role";
}

function matches(actual: unknown, expected: unknown, subset = false): boolean {
    if (actual === expected) return true;
    if (Array.isArray(expected)) {
        if (!Array.isArray(actual) || actual.length !== expected.length || !actual.every((v) => typeof v === "string")) return false;
        const values = subset ? [...actual].sort() : [...actual];
        return values.every((v, i) => v === expected[i]);
    }
    if (!actual || !expected || typeof actual !== "object" || typeof expected !== "object" || Array.isArray(actual)) return false;
    const keys = Object.keys(expected);
    return (subset || keys.length === Object.keys(actual).length) &&
        keys.every((key) => Object.hasOwn(actual, key) && matches(Reflect.get(actual, key), Reflect.get(expected, key), subset));
}

function byAction<Row extends readonly [Action, ...unknown[]]>(rows: readonly Row[]) {
    const groups = new Map<Action, Row[]>();
    for (const row of rows) {
        const group = groups.get(row[0]);
        if (group) group.push(row);
        else groups.set(row[0], [row]);
    }
    return groups;
}

type ObservedRow = (typeof COMBINED_ROWS)[number];
type Case = ObservedRow[3][number];
const holds = (role: string, name: WorkspaceRole) => role.split("+").includes(name);
const manages = (role: string) => holds(role, "team_manager") || holds(role, "project_manager");
function anchorRows(anchors: typeof DERIVED_ROLE_ANCHORS) {
    const rows = new Map<ObservedRow, readonly Case[]>();
    for (const [position, ...indexes] of anchors) {
        const row = CAPABILITY_ROWS[position]!;
        rows.set(row, indexes.map((index) => row[3][index]!));
    }
    return rows;
}
type PlanDetails = CapabilityMatch["plan"];

function subjectState({ entity, userId: actor }: CapabilityContext): CapabilityEntity | undefined {
    if (entity?.userId === undefined) return entity ?? {};
    const { userId, ...state } = entity;
    const valid = (id: unknown): id is string => typeof id === "string" && id.length === 24 && looksLikeClockifyId(id);
    if (!valid(actor) || !valid(userId)) return;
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
        // A lower tier that has the role and the feature answers as the measured Pro-feature trial did.
        ...(plan.normalized !== null && !includesPlan(plan.normalized, "PRO") && { inheritanceSource: PLAN_SOURCES.roles }),
    };
}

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
    const row = indexes().historical.get(action)?.find(([, profile, scenario]) =>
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

const settingPaths = new Map<string, string[]>();
const metadataPaths = new Set([
    "companyAddress", "customLabels", "projectGroupingLabel", "projectLabel", "taskLabel",
    "breakSettings.defaultBreakEntities", "timeOff.showDefaultPoliciesMessageToUsers",
    "auditLogSettings.timeEntryStartedRecording", "auditLogSettings.projectStartedRecording",
    "auditLogSettings.clientStartedRecording", "auditLogSettings.tagStartedRecording",
    "auditLogSettings.expensesStartedRecording",
]);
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
function settingValue(settings: CapabilityContext["settings"], name: string): unknown {
    if (name === "lockTimeEntries" && settings?.automaticLock != null && settings.lockTimeEntries === null) return;
    if (name.startsWith("adminOnlyPages.")) {
        const pages = settings?.adminOnlyPages;
        return Array.isArray(pages) ? pages.includes(name.slice("adminOnlyPages.".length)) : undefined;
    }
    if (!settingPaths.has(name)) settingPaths.set(name, name.split("."));
    let value: unknown = settings;
    for (const key of settingPaths.get(name)!) {
        if (!value || typeof value !== "object" || !Object.hasOwn(value, key)) return;
        value = Reflect.get(value, key);
    }
    return value;
}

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

function buildIndexes() {
    return {
        current: byAction(CAPABILITY_ROWS),
        combined: byAction(COMBINED_ROWS),
        historical: byAction(HISTORICAL_ROWS),
        policies: anchorRows(DERIVED_ENTRY_ANCHORS),
        refused: anchorRows(DERIVED_ROLE_ANCHORS),
        incomplete: anchorRows(DERIVED_FIELD_ANCHORS),
        fields: recordedFields(),
        pages: new Set(CAPABILITY_SETTINGS.filter((name) => name.startsWith("adminOnlyPages."))
            .map((name) => name.slice("adminOnlyPages.".length))),
        original: indexProfiles(false),
        expanded: indexProfiles(true),
    };
}
let cachedIndexes: ReturnType<typeof buildIndexes> | undefined;
const indexes = () => cachedIndexes ??= buildIndexes();

function compareProfiles({ settings, recordedSettings }: CapabilityContext) {
    const full = recordedSettings !== "0.11" || expandedSettings(settings);
    const { keys, profiles, common } = full ? indexes().expanded : indexes().original;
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
            const fields = indexes().fields.get(key);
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
    function stricter(id: number, key: string) {
        const order = Object.hasOwn(DERIVED_MONOTONICITY, key) ? DERIVED_MONOTONICITY[key] : undefined;
        const supplied = settingValue(settings, key);
        const recorded = settingValue(CAPABILITY_PROFILES[id]!.settings, key);
        if (!order || supplied === undefined || recorded === undefined) return false;
        if ("kind" in order) return recorded === null && supplied !== null;
        const position = (value: unknown) => order.findIndex((item) => item === value);
        return position(recorded) >= 0 && position(supplied) > position(recorded);
    }
    const effective = (values: CapabilityContext["settings"]) => typeof settingValue(values, "lockTimeEntries") === "string" &&
        settingValue(values, "automaticLock") !== undefined;
    const locked = effective(settings);
    const known = settingValue(settings, "lockTimeEntries") !== undefined && settingValue(settings, "automaticLock") !== undefined;
    function mediated(id: number, action: Action, state: CapabilityEntity): readonly string[] {
        const facts = MEDIATED_SETTINGS[action];
        const keys = facts && locked && effective(CAPABILITY_PROFILES[id]!.settings)
            ? Object.keys(facts).filter((key) => typeof state[facts[key]!] === "boolean") : [];
        return known && state.locked === false ? [...new Set([...keys, ...UNLOCKED_SETTINGS[action] ?? []])] : keys;
    }
    return { compare, stricter, mediated, keys, full, extra, metadata };
}

function settingProof(action: Action, role: string, full: boolean, required: readonly string[]) {
    const available = (key: string) => full || !ADDITIONAL_SETTINGS.includes(key);
    const scoped = (SCOPED_IRRELEVANT_SETTINGS[action]?.[role] ?? []).filter((key) => available(key) && !required.includes(key));
    const ignored = new Set((IRRELEVANT_SETTINGS[action] ?? []).filter(available));
    for (const key of required) ignored.delete(key);
    const relevant = (RELEVANT_SETTINGS[action] ?? []).filter(available);
    const base = SETTINGS_EVIDENCE + "#/actions/" + action + "/";
    const links = (kind: string, keys: readonly string[]) =>
        Object.freeze(Object.fromEntries(keys.map((key) => [key, base + kind + "/" + key])));
    const ignoredSettings = Object.freeze({ ...links("irrelevant", [...ignored]), ...links("scoped/" + role, scoped) });
    return { ignored: new Set([...ignored, ...scoped]), ignoredSettings, relevantSettings: links("relevant", relevant) };
}
function lockProof(action: Action, key: string): string {
    const kind = UNLOCKED_SETTINGS[action]?.includes(key) ? "unlocked/" : "relevant/";
    return SETTINGS_EVIDENCE + "#/actions/" + action + "/" + kind + key;
}
const proofs = new Map<string, ReturnType<typeof settingProof>>();

function billableChoice(action: Action, state: CapabilityEntity): boolean {
    return state.managerBillableEdit === undefined &&
        (action === "timeEntries.update" || (action === "timeEntries.create" && state.billable === true));
}

function recordedRow(action: Action, role: string, state: CapabilityEntity): ObservedRow | undefined {
    const rows: readonly ObservedRow[] | undefined = (role.includes("+") ? indexes().combined : indexes().current).get(action);
    return rows?.find(([, actor, entity]) => role === actor && matches(state, entity));
}

function settingsFor(action: Action, role: string, state: CapabilityEntity, full: boolean) {
    const manager = manages(role);
    const team = holds(role, "team_manager");
    const required = [];
    if (manager && (state.subject === "other" || action === "timeEntries.listInProgress") && state.managerEntryVisibility === undefined) {
        required.push("onlyAdminsSeeAllTimeEntries");
    }
    const creationFlag = CREATION_SWITCHES[action];
    if (team && creationFlag && state.teamManagerCreation === undefined) required.push(creationFlag);
    if (manager && billableChoice(action, state)) {
        required.push("onlyAdminsCanChangeBillableStatus");
    }
    if (team && state.subject === "other" && MANAGER_WRITES.includes(action) &&
        state.managedUser === undefined) required.push("canManagerEditUsersTime");
    const scope = SCOPED_IRRELEVANT_SETTINGS[action]?.[role] ? role : "";
    const proofKey = [action, scope, full, ...required].join("/");
    if (!proofs.has(proofKey)) proofs.set(proofKey, settingProof(action, role, full, required));
    return proofs.get(proofKey)!;
}

function coversPlan(profile: number, plan: PlanDetails): boolean {
    const recorded = planDetails(CAPABILITY_PROFILES[profile]!.plan).normalized;
    return recorded === "PRO" || recorded === plan.normalized;
}

function observedResult(
    action: Action, role: string, state: CapabilityEntity, plan: PlanDetails, index: ReturnType<typeof compareProfiles>,
): Extract<Capability, { evidence: "observed" | "none" }> {
    if (!(role.includes("+") ? indexes().combined : indexes().current).has(action)) {
        return unknownCapability("No current observation covers this action.", emptyMatch(plan));
    }
    const group = recordedRow(action, role, state);
    if (!group) return unknownCapability("No observation covers this role and entity state.", emptyMatch(plan));
    const { ignored, ignoredSettings, relevantSettings } = settingsFor(action, role, state, index.full);
    let nearest: Case | undefined, blocked: string[] = [], mediated: string[] = [];
    let distance = Infinity;
    let conflict = false;
    for (const row of group[3]) {
        if (!coversPlan(row[0], plan)) continue;
        const missing = index.compare(row[0]);
        if (!missing) continue;
        const explained = index.mediated(row[0], action, state);
        const blockers = missing.filter((key) => !ignored.has(key) && !explained.includes(key));
        if (nearest && !blockers.length && !blocked.length &&
            (nearest[1] !== row[1] || (nearest[4] ?? undefined) !== (row[4] ?? undefined))) conflict = true;
        if (!nearest || blockers.length < blocked.length || (blockers.length === blocked.length && missing.length < distance)) {
            nearest = row;
            blocked = blockers;
            distance = missing.length;
            mediated = explained.filter((key) => missing.includes(key) && !ignored.has(key));
        }
    }
    if (!nearest) return unknownCapability("No observation covers this set of recorded settings.", {
        ...emptyMatch(plan), ignoredSettings, relevantSettings,
        blockedSettings: [...index.extra, ...ADDITIONAL_SETTINGS.filter((key) => !(IRRELEVANT_SETTINGS[action] ?? []).includes(key))],
    });
    blocked.push(...index.extra);
    const matchedSettings = index.keys.filter((key) => !ignored.has(key) && !blocked.includes(key) && !mediated.includes(key));
    const match = {
        plan, matchedSettings, relevantSettings, ignoredSettings, blockedSettings: blocked.sort(),
        ...(mediated.length > 0 && { mediatedSettings: Object.fromEntries(mediated.map((key) => [key, lockProof(action, key)])) }),
        ...(!index.full && ADDITIONAL_SETTINGS.length > 0 && { unrecordedSettings: [...ADDITIONAL_SETTINGS] }),
        ...(index.metadata.length > 0 && { omittedMetadata: [...index.metadata].sort() }),
    };
    if (blocked.length) return unknownCapability("Missing or different settings prevent a match.", match);
    if (conflict) return unknownCapability("The matching observations disagree.", match);
    const source = CAPABILITY_SOURCES[nearest[2]]! + "#rows/" + String(nearest[3]);
    return result(nearest[1] === OBSERVED.supported, source, {
        ...match, recordedCase: source, plan: recordedPlan(plan, CAPABILITY_PROFILES[nearest[0]]!.plan),
        ...(nearest[5] !== undefined && { callerSettingsSource: CAPABILITY_SOURCES[nearest[2]]! + "#rows/" + String(nearest[5]) }),
        ...(nearest[6] !== undefined && { ownerCreationPolicy: nearest[6] }),
    }, refusalCause(action, nearest, state));
}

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

const excluded = (action: Action, role: WorkspaceRole) =>
    DERIVED_EXCLUSIONS.some((item) => item.action === action && item.roles.includes(role));

function disabledModule(action: Action, role: WorkspaceRole, plan: PlanDetails, settings: CapabilityContext["settings"],
    match: CapabilityMatch): Capability | undefined {
    if (excluded(action, role)) return;
    const rule = DERIVED_MODULE_RULES[action]?.find((item) => item.roles.includes(role) && coversPlan(item.profile, plan) &&
        settingValue(settings, item.setting) === item.value);
    return rule && derivedCapability(rule.derivedFrom, match, "disabled-module",
        rule.setting + " was " + String(rule.value));
}

function carriedRefusal(action: Action, role: WorkspaceRole, state: CapabilityEntity, plan: PlanDetails,
    index: ReturnType<typeof compareProfiles>, match: CapabilityMatch): Capability | undefined {
    if (excluded(action, role) || index.extra.length) return;
    const row = recordedRow(action, role, state);
    if (!row) return;
    const { ignored } = settingsFor(action, role, state, index.full);
    const fixed = DERIVED_FIXED_SETTINGS[action + "/" + role] ?? [];
    const anchorIn = (rows: ReturnType<typeof anchorRows>) => rows.get(row)?.find(([profile]) => {
        const explained = index.mediated(profile, action, state);
        return coversPlan(profile, plan) && index.compare(profile)?.every((key) =>
            ignored.has(key) || explained.includes(key) || (!fixed.includes(key) && index.stricter(profile, key)));
    });
    const source = (anchor: Case) => [CAPABILITY_SOURCES[anchor[2]]! + "#rows/" + String(anchor[3])] as const;
    const policy = anchorIn(indexes().policies);
    if (policy) return derivedCapability(source(policy), match, "entry-policy", ...restrictions[refusalCause(action, policy, state)]);
    const incomplete = anchorIn(indexes().incomplete);
    if (incomplete) return derivedCapability(source(incomplete), match, "required-field", ...restrictions[refusalCause(action, incomplete, state)]);
    const refused = anchorIn(indexes().refused);
    if (!refused) return;
    return refusalCause(action, refused, state) === "expense-project"
        ? derivedCapability(source(refused), match, "refused-role", ...expenseWithoutProject)
        : derivedCapability(source(refused), match, "refused-role");
}

function adminException(action: Action, { targetRole, assignedRole }: CapabilityEntity, plan: PlanDetails): Capability | undefined {
    const rules = [...ADMIN_MODEL.recordedExceptions, ...ADMIN_MODEL.exceptions].filter((item) => item.action === action);
    if (!rules.length) return;
    if (targetRole === undefined) return unknownCapability("Supply targetRole. An admin can't change every user.", emptyMatch(plan));
    const rule = rules.find((item) => item.entity.targetRole === targetRole);
    if (!rule) return;
    if (assignedRole !== undefined && rule.request?.role && assignedRole !== rule.request.role) {
        return unknownCapability("The recorded admin restriction covers a different role assignment.", emptyMatch(plan));
    }
    if (rule.status === "unknown") return unknownCapability(rule.recovery, emptyMatch(plan));
    return {
        status: "restricted", evidence: "inferred", reason: "role_permission_unavailable", recovery: rule.recovery, source: rule.source,
        match: { ...emptyMatch(plan), corroboratingCase: rule.recording ?? rule.source },
    };
}

type Choice = { readonly roles: readonly WorkspaceRole[] } | { readonly invalid: string };
function chosenRoles({ role, roles }: CapabilityContext): Choice {
    if (role !== undefined && roles !== undefined) return { invalid: "Supply either role or roles, not both." };
    const selected = Array.isArray(roles) ? [...new Set<unknown>(roles)] : role === undefined ? [] : [role];
    const known = (value: unknown): value is WorkspaceRole => CAPABILITY_ROLES.some((name) => name === value);
    if (!selected.length || !selected.every(known)) return { invalid: "Missing or unrecognized role." };
    return { roles: selected.sort() };
}

function resolve(context: LookupContext): (action: Action) => Capability {
    const { tokenType, historical } = context;
    const choice = chosenRoles(context);
    const sole = "roles" in choice && choice.roles.length === 1 ? choice.roles[0] : undefined;
    const plan = planDetails(context.plan);
    const invalid = context[transportConflict];
    if (invalid) return () => unknownCapability("Conflicting " + invalid + " on the bound client.", emptyMatch(plan));
    if (!plan.normalized) return () => unknownCapability("Missing or unrecognized workspace plan.", emptyMatch(plan));
    const tier = plan.normalized;
    // Roles that the plan lacks (PLAN_SOURCES.roles): no measured answer can apply to them.
    const absent = "roles" in choice ? choice.roles.find((role) => !includesPlan(tier, ROLE_PLANS[role])) : undefined;
    if (historical && (context.settings !== undefined || context.entity !== undefined)) {
        return () => unknownCapability("Historical cases cannot be combined with settings or entity facts.", emptyMatch(plan));
    }
    const state = subjectState(context);
    const planFacts = state ?? independentFeatures(context.entity);
    const invalidKeys = invalidSettings((key) => settingValue(context.settings, key));
    if (invalidKeys) return () => unknownCapability("Invalid or conflicting workspace settings.", {
        ...emptyMatch(plan), blockedSettings: [...invalidKeys],
    });
    const compare = compareProfiles(context);
    const pages = context.settings?.adminOnlyPages;
    const invalidPages = pages !== undefined && (!Array.isArray(pages) ||
        pages.some((page: unknown) => typeof page !== "string" || !indexes().pages.has(page)) ||
        new Set(pages).size !== pages.length);
    function missingChoice(action: Action, role: string, state: CapabilityEntity, settled: boolean): UnknownCapability | undefined {
        if (!manages(role)) return;
        const team = holds(role, "team_manager");
        const ask = (reason: string, setting: string) => unknownCapability(reason, { ...emptyMatch(plan), blockedSettings: [setting] });
        const creationFlag = CREATION_SWITCHES[action];
        if (team && creationFlag && context.settings?.[creationFlag] === true && state.teamManagerCreation === undefined) {
            return ask("Supply teamManagerCreation from the manager's role permissions.", creationFlag);
        }
        if (team && state.subject === "other" && state.managedUser === undefined &&
            context.settings?.canManagerEditUsersTime === true && MANAGER_WRITES.includes(action)) {
            return ask("Supply managedUser for this team manager and target user.", "canManagerEditUsersTime");
        }
        if (settled) return;
        if ((state.subject === "other" || action === "timeEntries.listInProgress") && state.managerEntryVisibility === undefined &&
            context.settings?.onlyAdminsSeeAllTimeEntries === true) {
            return ask("Supply managerEntryVisibility from the manager's role permissions.", "onlyAdminsSeeAllTimeEntries");
        }
        if (billableChoice(action, state) && context.settings?.onlyAdminsCanChangeBillableStatus === true) {
            return ask("Supply managerBillableEdit from the manager's role permissions.", "onlyAdminsCanChangeBillableStatus");
        }
        return;
    }
    function single(action: Action, role: WorkspaceRole, state: CapabilityEntity): Capability {
        const rule = ROLE_LIMITS[action];
        const corroboratingCase = rule?.subject && rule.subject !== state.subject ? undefined : rule?.cases[role];
        const outside = context[outsideControls];
        const missing = missingChoice(action, role, state, corroboratingCase !== undefined);
        if (missing) return (!outside && disabledModule(action, role, plan, context.settings, missing.match)) || missing;
        const observed = outside ? unknownCapability(outside, emptyMatch(plan)) : observedResult(action, role, state, plan, compare);
        if (observed.status !== "unknown") return observed;
        const exception = role === "admin" ? adminException(action, state, plan) : undefined;
        if (exception) return exception;
        if (!outside) {
            const decision = creationDecision(action, role, state, plan, context.settings, compare) ??
                disabledModule(action, role, plan, context.settings, observed.match) ??
                carriedRefusal(action, role, state, plan, compare, observed.match);
            if (decision) return decision;
        }
        if (role === "admin") {
            const { targetRole, ...facts } = state;
            return ownerForAdmin(single(action, "owner", targetRole === "other" ? facts : state), ADMIN_MODEL.source);
        }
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
    }
    return (action) => {
        if (action === "projects.create" && planFacts.usesProjectDefault && planFacts.visibility !== undefined) {
            const { visibility: _explicit, ...independent } = planFacts;
            return planRestriction(action, plan, independent) ??
                unknownCapability("Conflicting project visibility inputs.", emptyMatch(plan));
        }
        const replay = historical && sole && tokenType === "apiKey" ? historicalCase(action, historical, sole, plan) : undefined;
        const restriction = planRestriction(action, plan, replay?.facts ?? planFacts);
        if (restriction) return replay?.facts ? { ...restriction, match: replay.match } : restriction;
        if (absent) {
            return unknownCapability("The " + absent.replace("_", " ") + " role does not exist on " + tier +
                "; Clockify documents it from " + ROLE_PLANS[absent] + ".",
            { ...emptyMatch(plan), plan: { ...plan, inheritanceSource: PLAN_SOURCES.roles } });
        }
        if (tokenType !== "apiKey") return unknownCapability("Only API keys were measured.", emptyMatch(plan));
        if ("invalid" in choice) return unknownCapability(choice.invalid, emptyMatch(plan));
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
        let target = state;
        if (action === "projects.create" && state.visibility === "public") {
            const { visibility: _visibility, ...facts } = state;
            target = facts;
        }
        if (sole) return single(action, sole, target);
        const combined = choice.roles.join("+");
        if (!context[outsideControls] && !missingChoice(action, combined, target, false)) {
            const observed = observedResult(action, combined, target, plan, compare);
            if (observed.status !== "unknown") return observed;
        }
        return unionCapability(choice.roles.map((role) => [role, single(action, role, target)]), emptyMatch(plan));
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
