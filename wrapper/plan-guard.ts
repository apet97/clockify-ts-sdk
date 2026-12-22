// Plan-aware refusals made before a request is sent. The matrix lives in
// spec/model/plans.json and reaches this module through the
// generated capability data; nothing here restates a tier.
import type { Action, CapabilityEntity, CapabilityPlan } from "./capabilities.js";
import {
    CAPABILITY_TIERS, OWNER_STATED_PLAN_FACTS, PLAN_ALIASES, PLAN_FEATURE_FLAGS, PLAN_NAME_PATTERN, PLAN_REQUIREMENTS,
    PLAN_RECORDED_FLAGS, PLAN_SETTINGS, PLAN_UNAVAILABLE,
} from "./internal/capability-data.js";
import { includesPlan } from "./internal/capability-result.js";
import { canonical } from "./internal/plan-digest.js";
import { iterAll, readCompleteRecord } from "./iter.js";
import { callOperation, type OperationCall, type OperationInput, type OperationName } from "./operations.js";
import { latch } from "./src/core/request.js";
import { brandErrorClass } from "./src/errors/brand.js";
import { ClockifyApiError, type ClockifyApiClient } from "./src/index.js";

const NOT_SENT = Symbol.for("@apet97/clockify115-sdk.notSent");
const planName = new RegExp(PLAN_NAME_PATTERN);

/** The tier of a featureSubscriptionType such as ENTERPRISE_YEAR_2021, or null when it names no known tier. */
export function normalizePlan(name: string | null | undefined): CapabilityPlan | null {
    if (typeof name !== "string") return null;
    if (Object.hasOwn(PLAN_ALIASES, name)) return PLAN_ALIASES[name] ?? null;
    const tier = planName.exec(name)?.[1];
    return CAPABILITY_TIERS.find((value) => value === tier) ?? null;
}

/** The plan facts of one workspace, read once from workspaces.get. */
export interface WorkspacePlanFacts {
    readonly supplied: string | null;
    readonly plan: CapabilityPlan | null;
    /** WorkspaceDtoV1.features. null when the response did not carry the list. */
    readonly features: ReadonlySet<string> | null;
    readonly settings: Readonly<Record<string, unknown>>;
}

export function workspacePlanFacts(workspace: {
    readonly featureSubscriptionType?: unknown; readonly features?: unknown; readonly workspaceSettings?: unknown;
}): WorkspacePlanFacts {
    const supplied = typeof workspace.featureSubscriptionType === "string" ? workspace.featureSubscriptionType : null;
    const features = Array.isArray(workspace.features) && workspace.features.every((flag) => typeof flag === "string")
        ? new Set<string>(workspace.features) : null;
    const settings = workspace.workspaceSettings !== null && typeof workspace.workspaceSettings === "object"
        ? workspace.workspaceSettings as Record<string, unknown> : {};
    return { supplied, plan: normalizePlan(supplied), features, settings };
}

const tierOf = (feature: string): CapabilityPlan | undefined =>
    Object.values(PLAN_FEATURE_FLAGS).find((entry) => entry?.feature === feature)?.plan;

/** Feature flags (WorkspaceDtoV1.features) that carry a reviewed feature. */
export function featureFlags(feature: string): readonly string[] {
    return Object.entries(PLAN_FEATURE_FLAGS).filter(([, entry]) => entry?.feature === feature).map(([flag]) => flag);
}

/**
 * Whether a reviewed feature exists on the workspace. A workspace features list decides when it names a flag
 * for the feature; otherwise the plan tier decides. Returns null when neither is known.
 */
export function featureAvailable(facts: WorkspacePlanFacts, feature: string, minimum?: CapabilityPlan): boolean | null {
    const flags = featureFlags(feature);
    if (facts.features && flags.length) return flags.some((flag) => facts.features!.has(flag));
    const required = minimum ?? tierOf(feature);
    if (!facts.plan || !required) return null;
    return includesPlan(facts.plan, required);
}

/** The answer Clockify gives for an unavailable feature, with its evidence label. */
export interface UnavailableAnswer {
    readonly status: number;
    readonly body: Readonly<Record<string, unknown>>;
    /**
     * recorded: this request, on this plan or with the feature switched off, sent with the owner's API key.
     * inferred: the answer that every recorded request of the feature got, for another request or plan, or for a request that also lacks another feature.
     */
    readonly label: "recorded" | "inferred";
    readonly source: string;
}

/** One request that the plan gates: the operation, and the condition of the plan table that it meets. */
export interface PlanNeed {
    readonly action: Action;
    readonly field?: keyof CapabilityEntity;
    readonly value?: boolean | string;
    /** The project that the request names, for a sentence that repeats it. */
    readonly projectId?: unknown;
}

const planRow = (need: PlanNeed) => PLAN_UNAVAILABLE.onPlan.rows
    .find((row) => row.action === need.action && row.field === need.field && row.value === need.value);

/** The answer of an operation that looks an unknown record up before the plan gate. A recording without a body does not show the whole answer. */
export function planLookup(action: Action, plan: CapabilityPlan | null): UnavailableAnswer | undefined {
    const { lookups, plan: recordedPlan } = PLAN_UNAVAILABLE.onPlan;
    const row = lookups.find((candidate) => candidate.action === action);
    return row && { status: row.status, body: row.body ?? { message: "unknown: the recording holds the status " + String(row.status) + " and no body." },
        label: row.body && plan === recordedPlan ? "recorded" : "inferred", source: row.source };
}

/**
 * What Clockify answers without the feature: with its switch off, or on a plan that lacks it. On a plan, the recorded
 * answer to `need` comes first, then the answer that every recorded request of the feature got. Undefined when no
 * recording shows one, or when the recorded requests got different ones, as for billable rates.
 */
export function unavailableAnswer(feature: string, cause: "plan" | "featureOff", need?: PlanNeed, plan?: CapabilityPlan | null): UnavailableAnswer | undefined {
    if (cause === "featureOff") {
        const recorded = PLAN_UNAVAILABLE.features[feature]?.featureOff;
        return recorded && { status: recorded.status, body: recorded.body, label: "recorded", source: recorded.source };
    }
    const exact = need && planRow(need);
    const same = PLAN_UNAVAILABLE.onPlan.rows.filter((candidate) => candidate.feature === feature);
    const answers = new Set(same.map(({ status, body }) => canonical({ status, body })));
    const row = exact ?? (answers.size === 1 ? same[0] : undefined);
    if (!row) return undefined;
    // A sentence can repeat the project or the refused value ("Export type: CSV is not supported …"): take this request's.
    let text = String(row.body.message);
    if (typeof need?.projectId === "string") text = text.replace("project with id {id}", "project with id " + need.projectId);
    if (row !== exact && typeof row.value === "string" && typeof need?.value === "string") text = text.replace(row.value, need.value);
    const body = { ...row.body, message: text };
    return { status: row.status, body, label: row === exact && plan === PLAN_UNAVAILABLE.onPlan.plan ? "recorded" : "inferred", source: row.source };
}

export class PlanUnavailableError extends Error {
    readonly code = "plan_feature_unavailable";
    constructor(
        readonly action: Action | null,
        readonly plan: string | null,
        readonly requiredPlan: CapabilityPlan,
        readonly features: readonly string[],
        /** What Clockify would answer, so callers can handle both alike. Undefined when no recording shows it. */
        readonly answer: UnavailableAnswer | undefined,
        readonly recovery: string,
        readonly source: string,
        readonly setting?: string,
    ) {
        super((action ? action : "Setting " + String(setting)) + " needs " + features.join(", ") + " (" + requiredPlan +
            "); the workspace plan is " + (plan ?? "unknown") + ".");
        this.name = "PlanUnavailableError";
    }
}
brandErrorClass(PlanUnavailableError, "PlanUnavailableError");

export type SettingsConflictReason =
    | "required-project" | "required-task" | "required-tags" | "required-description" | "required-custom-field"
    | "force-timer" | "feature-off";

/** A request the workspace settings would refuse, or a timer they would leave unstoppable. */
export class SettingsConflictError extends Error {
    readonly code = "settings_conflict";
    constructor(
        readonly action: Action,
        readonly setting: string,
        readonly reason: SettingsConflictReason,
        readonly recovery: string,
        readonly answer?: UnavailableAnswer,
    ) {
        super(action + " conflicts with the workspace setting " + setting + " (" + reason + ").");
        this.name = "SettingsConflictError";
    }
}
brandErrorClass(SettingsConflictError, "SettingsConflictError");

const record = (value: unknown): Readonly<Record<string, unknown>> =>
    value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};

const DAY_MS = 86_400_000;

/** Whether the two bounds of a report are more than 31 days apart. Clockify reads the digits of a bound as local time. */
function over31Days(body: Readonly<Record<string, unknown>>): boolean {
    if (body.dateRangeType !== undefined && body.dateRangeType !== "ABSOLUTE") return false;
    const local = (value: unknown) => typeof value === "string" ? Date.parse(value.slice(0, 19) + "Z") : NaN;
    return local(body.dateRangeEnd) - local(body.dateRangeStart) > 31 * DAY_MS;
}

const replaces = new Set<Action>(["projects.update", "tasks.update", "timeEntries.update", "clients.update"]);

/** The parts of a time entry whose plan gate no recording shows: a custom field value and the type BREAK. */
const unrecordedParts = ["customFields", "type"];
const entryWrites = new Set<Action>(["timeEntries.create", "timeEntries.createForUser", "timeEntries.update"]);

/**
 * Entity facts a plan condition reads, taken from the request body. An explicit entity wins. An update sends back what
 * the record already holds, so `current`, the stored record, tells a change from a kept value. Without it, an update
 * claims no change of its billable status, estimate, budget, groups or currency, but a rate, a break or a custom field
 * value that it sends counts as a change. The request does not show who the caller is (`subject`), the entries that a
 * bulk update replaces, or the days of a report with a relative dateRangeType.
 */
export function planEntity(action: Action, input: OperationInput = {}, current?: Readonly<Record<string, unknown>>): CapabilityEntity {
    type Mutable = { -readonly [Key in keyof CapabilityEntity]?: CapabilityEntity[Key] };
    const body = record(input.body), query = record(input.query), path = record(input.path);
    const approvalType = body.approvalType ?? query.approvalType ?? path.approvalType;
    const isPublic = body.isPublic;
    const update = replaces.has(action);
    const given = (value: unknown) => value !== undefined && value !== null && !(Array.isArray(value) && value.length === 0);
    const kept = (field: string) => current !== undefined && JSON.stringify(body[field]) === JSON.stringify(current[field] ?? null);
    /** The request brings this value: a create that sends it, or an update that is known to change it. */
    const brings = (field: string) => given(body[field]) && (update ? current !== undefined && !kept(field) : true);
    /** A rate that the request sets. A stored rate also has its currency, so only the amount tells a change; a since date sets a dated rate. */
    const setsRate = (field: string) => given(body[field]) &&
        !(current && record(body[field]).since === undefined && record(body[field]).amount === record(current[field]).amount);
    const list = (field: string) => Array.isArray(body[field]) ? body[field].map(record) : [];
    const entity: Mutable = {};
    if (approvalType === "TIMESHEET" || approvalType === "EXPENSE" || approvalType === "TIMESHEET_AND_EXPENSE") entity.approvalType = approvalType;
    if (typeof isPublic === "boolean") {
        if (action === "projects.update") entity.requestedVisibility = isPublic ? "public" : "private";
        else entity.visibility = isPublic ? "public" : "private";
    }
    if (setsRate("hourlyRate")) entity.hourlyRate = true;
    if (setsRate("costRate")) entity.costRate = true;
    if (body.billable === true) entity.billable = true;
    if (update && body.billable === true && brings("billable")) entity.changesBillable = true;
    if (body.type === "BREAK" && current?.type !== "BREAK") entity.entryType = "BREAK";
    if (action.startsWith("timeEntries.")) {
        const stored = Array.isArray(current?.customFieldValues) ? current.customFieldValues.map(record) : [];
        const has = (sent: Readonly<Record<string, unknown>>) => stored.some((field) =>
            field.customFieldId === sent.customFieldId && JSON.stringify(field.value) === JSON.stringify(sent.value));
        if (list("customFields").some((sent) => !has(sent))) entity.customFieldSupplied = true;
    }
    if (action.startsWith("tasks.")) {
        if (brings("estimate")) entity.timeEstimate = true;
        if (brings("budgetEstimate")) entity.budget = true;
        if (brings("userGroupIds")) entity.userGroups = true;
    }
    if (action === "projects.create") {
        if (given(body.estimate)) entity.timeEstimate = true;
        if (given(body.memberships)) entity.projectAccess = true;
        if (list("tasks").some((task) => given(task.hourlyRate) || given(task.costRate))) entity.taskRate = true;
        if (list("tasks").some((task) => given(task.costRate))) entity.costRate = true;
        if (list("tasks").some((task) => given(task.budgetEstimate))) entity.budget = true;
        if (list("tasks").some((task) => given(task.userGroupIds)) ||
            list("memberships").some((member) => member.membershipType === "USERGROUP")) entity.userGroups = true;
    }
    if (action === "projects.updateEstimate" && record(body.budgetEstimate).active === true) entity.budget = true;
    if (action === "projects.updateMemberships" && list("memberships").some((member) => given(member.costRate))) entity.costRate = true;
    if (action === "workspaces.addLimitedUsersWithInfo") {
        if (list("users").some((user) => given(user.costRate))) entity.costRate = true;
        if (list("users").some((user) => given(user.userCustomFields))) entity.fieldTarget = "USER";
    }
    if (action === "projects.list" && given(query.userGroups)) entity.userGroups = true;
    if (action === "users.filterWorkspaceUsers" && given(body.userGroups)) entity.userGroups = true;
    if (action.startsWith("reports.")) {
        const amounts: readonly unknown[] = Array.isArray(body.amounts) ? body.amounts : [];
        const measure = (["COST", "PROFIT"] as const).find((value) => body.amountShown === value || amounts.includes(value));
        if (measure) entity.measure = measure;
        if (given(body.approvalState) && body.approvalState !== "ALL") entity.filterByApproval = true;
        if (given(body.invoicingState) && body.invoicingState !== "ALL") entity.filterByInvoice = true;
        if (body.rounding === true) entity.rounding = true;
        if (given(record(body.userGroups).ids)) entity.userGroups = true;
        if (Object.keys(record(record(body.detailedFilter).auditFilter)).length) entity.timeAudit = true;
        // Both kinds of field need the same plan, so one names the gate.
        if (given(body.customFields)) entity.fieldTarget = "TIMEENTRY";
        else if (given(body.userCustomFields)) entity.fieldTarget = "USER";
        if (over31Days(body)) entity.over31Days = true;
    }
    if (action === "clients.update" && brings("currencyId")) entity.clientCurrency = true;
    if (action === "invoiceItems.import" && body.importExpenses === true) entity.importExpenses = true;
    if (action === "sharedReports.create" || action === "sharedReports.update") {
        const rule = PLAN_REQUIREMENTS[action].when?.find(({ field, value }) => field === "reportType" && value === body.type);
        if (rule) entity.reportType = rule.value as NonNullable<CapabilityEntity["reportType"]>;
    }
    if (action === "users.giveRole" && (body.role === "PROJECT_MANAGER" || body.role === "TEAM_MANAGER")) entity.assignedRole = body.role;
    if (action === "memberProfiles.update" && given(body.userCustomFields)) entity.fieldTarget = "USER";
    const exportTypes = ["CSV", "XLSX", "JSON", "JSON_V1", "PDF", "ZIP"] as const;
    const exportType = exportTypes.find((value) => value === body.exportType);
    if (exportType) entity.exportType = exportType;
    return entity;
}

/** Throw PlanUnavailableError when the workspace plan lacks a feature this call needs. `current`: see planEntity. */
export function checkPlan(
    action: Action, facts: WorkspacePlanFacts, input: OperationInput = {}, entity?: CapabilityEntity,
    current?: Readonly<Record<string, unknown>>,
): void {
    // An action name from untyped callers may have no entry.
    const rule = PLAN_REQUIREMENTS[action] as (typeof PLAN_REQUIREMENTS)[Action] | undefined;
    if (!rule) return;
    const state = { ...planEntity(action, input, current), ...entity };
    const whole: PlanNeed = { action };
    const needs: { feature: string; plan: CapabilityPlan; need: PlanNeed }[] =
        rule.features.map((feature) => ({ feature, plan: rule.plan, need: whole }));
    for (const { field, value, features, plan } of rule.when ?? []) {
        const need = { action, field, value };
        if (state[field] === value) for (const feature of features) needs.push({ feature, plan, need });
    }
    for (const fact of OWNER_STATED_PLAN_FACTS) {
        // Owner-stated: a Free project PUT must send isPublic true, because Free has public projects only.
        if (fact.action === action && facts.plan === fact.plan && action === "projects.update" &&
            record(input.body).isPublic !== true && state.requestedVisibility === undefined) {
            needs.push({ feature: fact.feature, plan: "BASIC", need: { action } });
        }
    }
    const missing = needs.filter(({ feature, plan }) => featureAvailable(facts, feature, plan) === false);
    if (!missing.length) return;
    const required = missing.reduce((top, { plan }) => includesPlan(top, plan) ? top : plan, missing[0]!.plan);
    const features = [...new Set(missing.map(({ feature }) => feature))];
    const name = required.slice(0, 1) + required.slice(1).toLowerCase();
    // Each recorded request met one gate, so no recording shows which of several gates Clockify checks first.
    const single = new Set(missing.map(({ need }) => need)).size === 1;
    const answers = missing.map(({ feature, need }) => unavailableAnswer(feature, "plan", { ...need, projectId: record(input.path).projectId }, facts.plan));
    const answer = answers.find((candidate) => candidate?.label === "recorded") ?? answers.find((candidate) => candidate);
    throw new PlanUnavailableError(action, facts.supplied, required, features,
        answer && !single ? { ...answer, label: "inferred" } : answer,
        "Upgrade the workspace to " + name + (required === "ENTERPRISE" ? "" : " or a higher plan") + ", or leave this call out.",
        rule.source);
}

/**
 * checkPlan for a write that a guard is about to send, without the stored record. An update sends back what the entry holds, and no
 * recording shows a custom field value or a break on a plan without them, neither a new one nor a kept one. So a refusal that rests
 * only on these is `unrecorded` and no reason to keep the write back. A fact that the caller states in `entity` still counts.
 */
export function judgePlan(
    action: Action, facts: WorkspacePlanFacts, input: OperationInput = {}, entity?: CapabilityEntity,
): { readonly refusal?: PlanUnavailableError; readonly unrecorded?: PlanUnavailableError } {
    const refused = (sent: OperationInput) => {
        try {
            checkPlan(action, facts, sent, entity);
        } catch (error) {
            if (error instanceof PlanUnavailableError) return error;
            throw error;
        }
        return undefined;
    };
    const refusal = refused(input);
    if (!refusal || !entryWrites.has(action)) return refusal ? { refusal } : {};
    const rest = Object.fromEntries(Object.entries(record(input.body)).filter(([field]) => !unrecordedParts.includes(field)));
    const recorded = refused({ ...input, body: rest });
    return recorded ? { refusal: recorded } : { unrecorded: refusal };
}

/** True when a setting value uses its feature (PLAN_SETTINGS on rules). */
export function settingUsesFeature(key: string, value: unknown): boolean {
    const rule = PLAN_SETTINGS[key];
    if (!rule?.on || value === undefined) return false;
    return rule.on.some(({ path, notIn }) => {
        const selected = path === undefined ? value : record(value)[path];
        if (selected === undefined) return false;
        return !notIn.some((off) => JSON.stringify(off) === JSON.stringify(selected));
    });
}

/** Throw PlanUnavailableError when a setting value needs a feature the plan does not have. */
export function checkSetting(facts: WorkspacePlanFacts, key: string, value: unknown): void {
    const rule = PLAN_SETTINGS[key];
    if (!rule?.feature || !rule.plan || !settingUsesFeature(key, value)) return;
    if (featureAvailable(facts, rule.feature, rule.plan) !== false) return;
    throw new PlanUnavailableError(null, facts.supplied, rule.plan, [rule.feature], undefined,
        "Leave " + key + " at its default on this plan, or upgrade the workspace.",
        "spec/model/plans.json#/settings/keys/" + key, key);
}

/** The parts of a workspace custom field (customFields.listForWorkspace) the stranded-timer check reads. */
export interface RequiredFieldFacts {
    readonly id?: string;
    readonly name?: string;
    readonly required?: boolean;
    readonly status?: string;
    readonly entityType?: string;
    readonly workspaceDefaultValue?: unknown;
    readonly projectDefaultValues?: readonly { readonly projectId?: string; readonly status?: string | null; readonly value?: unknown }[] | null;
}

const entryCreates = new Set<Action>(["timeEntries.create", "timeEntries.createForUser"]);
const moduleSwitches: Readonly<Record<string, string>> = Object.fromEntries(
    Object.entries(PLAN_UNAVAILABLE.features).filter(([, entry]) => entry.featureOff).map(([feature, entry]) => [feature, entry.setting]));

/** Why Clockify will refuse to stop a timer that it starts. */
export interface TimerWarning {
    /** The timer starts before the lock date, or it lacks fields that the workspace requires. */
    readonly reason: "lock-date" | "required-fields";
    /** The fields that it lacks: "project", "task", "tag", "description" or the ID of a custom field. */
    readonly missing: readonly string[];
    readonly text: string;
}

/**
 * Throw SettingsConflictError for a write the current settings refuse: a finished entry without a required project,
 * task, tag, description or custom field, and under Force timer a new entry of the caller with an end time. There an
 * owner can still add an entry for a person and give a stored entry its end, so checkRole answers for those two. Pass
 * the workspace custom fields to check required ones.
 *
 * Clockify starts a timer without a required field and refuses to stop it until the field is set. So such a start is
 * not refused, and the return value is the warning about it.
 */
export function checkSettings(
    action: Action, settings: Readonly<Record<string, unknown>>, input: OperationInput = {},
    customFields: readonly RequiredFieldFacts[] = [],
): TimerWarning | undefined {
    // An action name from untyped callers may have no entry.
    const rule = PLAN_REQUIREMENTS[action] as (typeof PLAN_REQUIREMENTS)[Action] | undefined;
    for (const feature of rule?.features ?? []) {
        const setting = moduleSwitches[feature];
        if (setting && settings[setting] === false) {
            throw new SettingsConflictError(action, setting, "feature-off", "Ask an admin to turn on " + setting + ".",
                unavailableAnswer(feature, "featureOff"));
        }
    }
    if (!entryCreates.has(action)) return undefined;
    const body = record(input.body);
    const timer = body.end === undefined || body.end === null;
    if (action === "timeEntries.create" && settings.timeTrackingMode === "STOPWATCH_ONLY" && !timer) {
        const recorded = PLAN_UNAVAILABLE.features["force-timer"]?.settingOn;
        throw new SettingsConflictError(action, "timeTrackingMode", "force-timer", "Start a timer instead of sending an end time.",
            recorded && { status: recorded.status, body: recorded.body, label: "recorded", source: recorded.source });
    }
    const blank = (value: unknown) => value === undefined || value === null || (typeof value === "string" && !value.trim()) ||
        (Array.isArray(value) && !value.length);
    const required: [string, string, SettingsConflictReason, string][] = [
        ["forceProjects", "projectId", "required-project", "project"], ["forceTasks", "taskId", "required-task", "task"],
        ["forceTags", "tagIds", "required-tags", "tag"], ["forceDescription", "description", "required-description", "description"],
    ];
    const missing: { readonly name: string; readonly setting: string; readonly reason: SettingsConflictReason; readonly supply: string; readonly needs: string }[] = [];
    for (const [setting, field, reason, name] of required) {
        if (settings[setting] === true && blank(body[field])) missing.push({ name, setting, reason, supply: field, needs: `${field} (${setting})` });
    }
    // Measured (m-settings): a required custom field lets a timer start (201), then its stop answers 400 code 501.
    // A field that is inactive, or inactive on the entry's project, or that has a default value, is not checked.
    const supplied = Array.isArray(body.customFields) ? body.customFields.map(record) : [];
    for (const field of customFields) {
        if (field.required !== true || !field.id || field.status === "INACTIVE") continue;
        if (field.entityType !== undefined && field.entityType !== "TIMEENTRY") continue;
        const onProject = (field.projectDefaultValues ?? []).find((entry) => entry.projectId === body.projectId);
        if (onProject?.status === "INACTIVE" || !blank(onProject?.value) || !blank(field.workspaceDefaultValue)) continue;
        if (supplied.some((value) => value.customFieldId === field.id && !blank(value.value))) continue;
        const needs = "a value for custom field " + JSON.stringify(field.name ?? field.id) + " (customFieldId " + field.id + ")";
        missing.push({ name: field.id, setting: "customFields." + field.id + ".required", reason: "required-custom-field", supply: needs + " in customFields", needs });
    }
    const [first] = missing;
    if (!first) return undefined;
    if (!timer) throw new SettingsConflictError(action, first.setting, first.reason, `Supply ${first.supply}.`);
    const it = missing.length > 1 ? "them" : "it";
    return { reason: "required-fields", missing: missing.map(({ name }) => name), text: `This workspace requires ${missing.map(({ needs }) => needs).join(" and ")}, and this timer starts without ${it}. ` +
        `Clockify accepts the start and then refuses to stop the timer (400 code 501) until timeEntries.update sets ${it}.` };
}

/** Whether a call's settings check reads the workspace custom fields: an entry create on a plan that can have them. */
export function readsRequiredFields(action: Action, facts: WorkspacePlanFacts): boolean {
    return entryCreates.has(action) && featureAvailable(facts, "custom-fields") !== false;
}

/** Every custom field of a workspace, for checkSettings. A refused read (401 or 403) gives none. */
export async function readRequiredFields(client: ClockifyApiClient, workspaceId: string): Promise<RequiredFieldFacts[]> {
    const all: RequiredFieldFacts[] = [];
    const pages = iterAll((request: { page?: number; "page-size"?: number }) =>
        client.customFields.listForWorkspace({ workspaceId, ...request }), {}, {
        onPartialPage() { throw new Error("The workspace custom fields could not be read completely."); },
        onTruncated() { throw new Error("The workspace custom fields could not be read completely."); },
    });
    try {
        for await (const field of pages) all.push(field);
    } catch (error) {
        // A refused read (401/403, e.g. a token without CUSTOM_FIELDS_READ) skips only the custom-field check.
        if (error instanceof ClockifyApiError && (error.statusCode === 401 || error.statusCode === 403)) return [];
        throw error;
    }
    return all;
}

/** A guard that reads the workspace plan, features and settings once, then refuses unavailable calls up front. */
export interface PlanGuard {
    /** Read the workspace once. Later calls reuse the same read. */
    facts(): Promise<WorkspacePlanFacts>;
    /**
     * Throw PlanUnavailableError or SettingsConflictError for a call the workspace cannot do. The result is a warning
     * when Clockify starts this timer and then refuses to stop it (checkSettings).
     */
    check(action: Action, input?: OperationInput, entity?: CapabilityEntity): Promise<TimerWarning | undefined>;
    /** Check, then send the call through callOperation. An error of the check proves that nothing was sent. */
    call<Name extends OperationName>(action: Name, input?: OperationInput): OperationCall<Name> extends PromiseLike<unknown>
        ? Promise<Awaited<OperationCall<Name>>> : Promise<unknown>;
}

export function planGuard(client: ClockifyApiClient, workspaceId: string): PlanGuard {
    let read: Promise<WorkspacePlanFacts> | undefined;
    const facts = () => read ??= (async () => {
        const workspace = await readCompleteRecord(client.workspaces.get({ workspaceId }));
        if (workspace.id !== workspaceId) throw new Error("The workspace plan could not be confirmed.");
        return workspacePlanFacts(workspace);
    })().catch((error: unknown) => {
        read = undefined;
        throw error;
    });
    let fieldsRead: Promise<RequiredFieldFacts[]> | undefined;
    const fields = () => fieldsRead ??= readRequiredFields(client, workspaceId).catch((error: unknown) => {
        fieldsRead = undefined;
        throw error;
    });
    const check = async (action: Action, input: OperationInput = {}, entity?: CapabilityEntity) => {
        const current = await facts();
        const { refusal } = judgePlan(action, current, input, entity);
        if (refusal) throw refusal;
        // Custom fields are read once, only for an entry create on a plan that can have them.
        return checkSettings(action, current.settings, input, readsRequiredFields(action, current) ? await fields() : []);
    };
    return {
        facts,
        check,
        call: (async (action: OperationName, input: OperationInput = {}) => {
            try {
                await check(action, input);
            } catch (error) {
                // The mark of a client's write policy: this error came before the call was sent.
                latch(error, NOT_SENT, true);
                throw error;
            }
            return await callOperation(client, action, { workspaceId, ...input });
        }) as PlanGuard["call"],
    };
}

/** The Feature flags a workspace on this tier carries: the recorded list, else every flag whose documented tier the plan includes. */
export function planFeatureFlags(plan: CapabilityPlan): readonly string[] {
    return PLAN_RECORDED_FLAGS[plan] ?? Object.entries(PLAN_FEATURE_FLAGS)
        .filter(([, entry]) => entry !== null && includesPlan(plan, entry.plan)).map(([flag]) => flag).sort();
}

/** Settings a plan cannot hold, with each switched to the first value that leaves its feature off. */
export function settingsForPlan(plan: CapabilityPlan, settings: Readonly<Record<string, unknown>>): Record<string, unknown> {
    const facts: WorkspacePlanFacts = { supplied: plan, plan, features: null, settings };
    const out: Record<string, unknown> = { ...settings };
    for (const [key, value] of Object.entries(settings)) {
        const rule = PLAN_SETTINGS[key];
        if (!rule?.feature || !rule.plan || !rule.on || !settingUsesFeature(key, value)) continue;
        if (featureAvailable(facts, rule.feature, rule.plan) !== false) continue;
        let next: unknown = value;
        for (const { path, notIn } of rule.on) {
            if (path === undefined) next = notIn[0];
            else if (next !== null && typeof next === "object") next = { ...next, [path]: notIn[0] };
        }
        out[key] = next;
    }
    return out;
}
