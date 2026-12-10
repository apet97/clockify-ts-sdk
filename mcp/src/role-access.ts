import type { ClockifyErrorCode } from "@apet97/clockify115-sdk/error-codes";
import { entryLacks, requiredEntryFields, requiredFieldsNamed, type RequiredEntryField } from "@apet97/clockify115-sdk/timer";

import type { RecoveryHint } from "./result.js";

export type RequiredField = RequiredEntryField;

/** The workspace settings that decide what a role may do over the API. */
export interface WorkspaceAccess {
    requiredFields: RequiredField[];
    adminOnlyPages: string[];
    onlyAdminsCreateProject: boolean;
    onlyAdminsCreateTask: boolean;
    /** Whether the settings carried `onlyAdminsCreateTask`; when they did not, `onlyAdminsCreateTask` is false by default. */
    onlyAdminsCreateTaskKnown?: boolean;
    onlyAdminsCreateTag: boolean;
    onlyAdminsSeeAllTimeEntries: boolean;
    onlyAdminsSeeBillableRates: boolean;
    /** "Edit time and expenses for others": whether a team manager may add or change the time of the users they manage. */
    managersEditTeamTime?: boolean;
    /** "View everyone’s assignments": whether a role that does not manage assignments sees other people's. */
    everyoneSeesAssignments?: boolean;
    /** The timesheet approval period, when timesheets are approved in the workspace. */
    approvalPeriod?: string;
    /** Whether timesheets are approved in the workspace, when the settings say. */
    approvalEnabled?: boolean;
    /** The roles that approve timesheets, `approvalSettings.approvalRoles`: PROJECT_MANAGER or TEAM_MANAGER, and ADMIN. */
    approvalRoles?: string[];
    /** The roles that approve expenses, `expenseApprovalSettings.approvalRoles`. */
    expenseApprovalRoles?: string[];
    /** `expenseApprovalSettings.approvalEnabled`: false when expenses are not approved in this workspace. */
    expenseApprovalEnabled?: boolean;
    weekStart?: string;
}

export type WorkspaceAccessMemo = ((options?: { fresh?: boolean }) => Promise<WorkspaceAccess | undefined>) & {
    /** The newest read that succeeded, without reading again; undefined when none has. */
    lastGood?: () => Promise<WorkspaceAccess | undefined> | undefined;
};

const ROLES_PAGE = "Workspace settings > Roles & permissions";
const TIME_TRACKING_PAGE = "Workspace settings > Time tracking";
const WHO = "Ask a workspace owner or admin";

/** Web-app switches, by the names the web app shows. */
export const ROLE_SETTINGS = {
    projectsInformation: { name: "Access projects information", where: ROLES_PAGE },
    createTasks: { name: "Create tasks on projects", where: ROLES_PAGE },
    createProjects: { name: "Create projects and clients", where: ROLES_PAGE },
    createTags: { name: "Create tags", where: ROLES_PAGE },
    teamInformation: { name: "Access team information", where: ROLES_PAGE },
    timeVisibility: { name: "Whose time and expenses can this role see", where: ROLES_PAGE },
    rates: { name: "View hourly rates and amounts", where: ROLES_PAGE },
    requiredFields: { name: "Time entry required fields", where: TIME_TRACKING_PAGE },
    editOthersTime: { name: "Edit time and expenses for others", where: ROLES_PAGE },
    assignmentsVisibility: { name: "View everyone’s assignments", where: ROLES_PAGE },
} as const;

type RoleSetting = (typeof ROLE_SETTINGS)[keyof typeof ROLE_SETTINGS];

const switchOn = (setting: RoleSetting): string =>
    `${WHO} to turn on "${setting.name}" for your role (${setting.where})`;

/** An error that carries its own next step. */
export class GuidedError extends Error {
    readonly code: ClockifyErrorCode;
    readonly recovery: RecoveryHint;

    constructor(code: ClockifyErrorCode, message: string, recovery: RecoveryHint, options?: ErrorOptions) {
        super(message, options);
        this.name = "GuidedError";
        this.code = code;
        this.recovery = recovery;
    }
}

/** A role setting closes the list, and no other route gave the answer. */
export class RoleRestrictedError extends GuidedError {
    readonly statusCode = 403;

    constructor(message: string, recovery: RecoveryHint, options?: ErrorOptions) {
        super("role_access_restricted", message, recovery, options);
        this.name = "RoleRestrictedError";
    }
}

export function isForbidden(err: unknown): boolean {
    return (err as { statusCode?: unknown } | null)?.statusCode === 403;
}

export function readWorkspaceAccess(workspace: unknown): WorkspaceAccess | undefined {
    const settings = (workspace as { workspaceSettings?: Record<string, unknown> } | null)?.workspaceSettings;
    if (settings == null || typeof settings !== "object") return undefined;
    const pages = settings.adminOnlyPages;
    const approval = settings.approvalSettings as { approvalEnabled?: unknown; approvalPeriod?: unknown; approvalRoles?: unknown } | undefined;
    const expenseApproval = settings.expenseApprovalSettings as { approvalRoles?: unknown; approvalEnabled?: unknown } | undefined;
    const roleList = (value: unknown) => (Array.isArray(value) ? value.filter((role): role is string => typeof role === "string") : undefined);
    const approvalRoles = roleList(approval?.approvalRoles);
    const expenseApprovalRoles = roleList(expenseApproval?.approvalRoles);
    const scheduling = settings.schedulingSettings as { everyoneCanSeeAllAssignments?: unknown } | undefined;
    return {
        requiredFields: requiredEntryFields(settings),
        adminOnlyPages: Array.isArray(pages) ? pages.filter((page): page is string => typeof page === "string") : [],
        onlyAdminsCreateProject: settings.onlyAdminsCreateProject === true,
        onlyAdminsCreateTask: settings.onlyAdminsCreateTask === true,
        onlyAdminsCreateTaskKnown: typeof settings.onlyAdminsCreateTask === "boolean",
        onlyAdminsCreateTag: settings.onlyAdminsCreateTag === true,
        onlyAdminsSeeAllTimeEntries: settings.onlyAdminsSeeAllTimeEntries === true,
        onlyAdminsSeeBillableRates: settings.onlyAdminsSeeBillableRates === true,
        ...(typeof settings.canManagerEditUsersTime === "boolean" ? { managersEditTeamTime: settings.canManagerEditUsersTime } : {}),
        ...(typeof scheduling?.everyoneCanSeeAllAssignments === "boolean" ? { everyoneSeesAssignments: scheduling.everyoneCanSeeAllAssignments } : {}),
        ...(approval?.approvalEnabled === true && typeof approval.approvalPeriod === "string" ? { approvalPeriod: approval.approvalPeriod } : {}),
        ...(typeof approval?.approvalEnabled === "boolean" ? { approvalEnabled: approval.approvalEnabled } : {}),
        ...(approvalRoles ? { approvalRoles } : {}),
        ...(expenseApprovalRoles ? { expenseApprovalRoles } : {}),
        ...(typeof expenseApproval?.approvalEnabled === "boolean" ? { expenseApprovalEnabled: expenseApproval.approvalEnabled } : {}),
        ...(typeof settings.weekStart === "string" ? { weekStart: settings.weekStart } : {}),
    };
}

/**
 * One read of the workspace settings for the session; `fresh` reads them again. A failed read leaves the last good
 * one in place, so a tool that does not need the newest settings still gets them.
 */
export function createWorkspaceAccessMemo(readWorkspace: () => Promise<unknown>): WorkspaceAccessMemo {
    let cached: Promise<WorkspaceAccess | undefined> | undefined;
    let lastGood: Promise<WorkspaceAccess | undefined> | undefined;
    // Reads are numbered as they start, so an older read that ends late does not replace a newer one.
    let started = 0;
    let newestGood = 0;
    const memo = (options?: { fresh?: boolean }) => {
        if (cached === undefined || options?.fresh) {
            const order = ++started;
            const lookup = readWorkspace().then(readWorkspaceAccess);
            cached = lookup;
            lookup.then(
                () => {
                    if (order < newestGood) return;
                    newestGood = order;
                    lastGood = lookup;
                },
                () => {
                    if (cached === lookup) cached = lastGood;
                },
            );
        }
        return cached;
    };
    return Object.assign(memo, { lastGood: () => lastGood });
}

/**
 * The settings for a diagnostic, read again: an admin may just have changed them. When that read fails, the session's
 * earlier read is used and labelled "cached".
 */
export async function diagnosticAccess(memo: WorkspaceAccessMemo | undefined): Promise<{ access: WorkspaceAccess | undefined; settings?: "fresh" | "cached" }> {
    if (memo === undefined) return { access: undefined };
    try {
        const access = await memo({ fresh: true });
        if (access !== undefined) lastDiagnostic.set(memo, access);
        return { access, settings: "fresh" };
    } catch {
        // Only a read that already succeeded is used: a new read here would not be "cached". A provider without
        // lastGood keeps the settings of its last diagnostic.
        const access = (await memo.lastGood?.()?.catch(() => undefined)) ?? lastDiagnostic.get(memo);
        return access === undefined ? { access } : { access, settings: "cached" };
    }
}

const lastDiagnostic = new WeakMap<WorkspaceAccessMemo, WorkspaceAccess>();

interface EntryFields {
    projectId?: string | undefined;
    taskId?: string | undefined;
    tagIds?: readonly string[] | undefined;
    description?: string | undefined;
}

export function missingRequiredFields(access: WorkspaceAccess | undefined, entry: EntryFields): RequiredField[] {
    return access ? entryLacks(access.requiredFields, entry) : [];
}

const FIELD_ARGS: Record<RequiredField, string> = {
    project: "project or project_id",
    task: "task or task_id",
    tag: "tag or tag_ids",
    description: "description",
};

function fieldList(fields: readonly RequiredField[]): string {
    const named = fields.map((field) => `a ${field}`);
    return named.length > 1 ? `${named.slice(0, -1).join(", ")} and ${named.at(-1)}` : (named[0] ?? "");
}

export function requiredFieldsMessage(fields: readonly RequiredField[]): string {
    return `This workspace requires ${fieldList(fields)} on every time entry.`;
}

export function requiredFieldsHint(fields: readonly RequiredField[]): string {
    const setting = ROLE_SETTINGS.requiredFields;
    return `Pass ${fields.map((field) => FIELD_ARGS[field]).join(", ")}. The rule is "${setting.name}" (${setting.where}); only a workspace owner or admin can change it.`;
}

/** Clockify's own refusal of an entry that lacks a required field. */
export const requiredFieldsRefused: (detail: string) => RequiredField[] = requiredFieldsNamed;

export function missingRequiredFieldsError(fields: readonly RequiredField[], recovery?: Partial<RecoveryHint>): GuidedError {
    return new GuidedError("invalid_request", requiredFieldsMessage(fields), {
        hint: requiredFieldsHint(fields),
        retryable: false,
        ...recovery,
    });
}

export function taskLookupRestricted(taskName: string, tried: readonly string[], cause: unknown): RoleRestrictedError {
    return new RoleRestrictedError(
        `Cannot look up the task ${JSON.stringify(taskName)}: this role may not read the project's tasks. Tried: ${tried.join("; ")}.`,
        {
            hint: `${switchOn(ROLE_SETTINGS.projectsInformation)}, or pass task_id.`,
            retryable: false,
        },
        { cause },
    );
}

export function userLookupRestricted(userName: string, cause: unknown): RoleRestrictedError {
    return new RoleRestrictedError(
        `Cannot look up the user ${JSON.stringify(userName)}: this role may not read the workspace's user list. Tried: the user list (refused); your own name and email (no match).`,
        {
            hint: `${switchOn(ROLE_SETTINGS.teamInformation)}, or pass user_id.`,
            retryable: false,
        },
        { cause },
    );
}

interface PermissionRule {
    tools: RegExp;
    when?: (access: WorkspaceAccess) => boolean;
    /** Clockify words this refusal as a switched-off feature ("Enable rates in your workspace settings"). */
    switchedOffFeature?: true;
    hint: string;
}

const OWN_WORK = "clockify_status lists what this role can do.";

// Each rule follows a row of spec/evidence/role-access-matrix.json.
const PERMISSION_RULES: readonly PermissionRule[] = [
    {
        tools: /^clockify_(?:projects_set_member_rate|tasks_set_rate)$/,
        switchedOffFeature: true,
        hint: `A rate on a project or on one of its tasks is set by an owner, an admin, or the project's manager while "${ROLE_SETTINGS.rates.name}" is on for the Project manager role (${ROLES_PAGE}). ${WHO} to turn it on or to set the rate.`,
    },
    {
        tools: /^clockify_tasks_delete$/,
        hint: "A task is deleted by the project's manager, an admin or the owner. To close the task instead, clockify_tasks_update sets its status to DONE.",
    },
    {
        tools: /^clockify_tasks_(?:list|get)$/,
        when: (access) => access.adminOnlyPages.includes("PROJECT"),
        hint: `This role may not read task lists: "${ROLE_SETTINGS.projectsInformation.name}" is off. ${switchOn(ROLE_SETTINGS.projectsInformation)}. clockify_log_work, clockify_start_work and clockify_fix_entry still accept a task name.`,
    },
    {
        tools: /^clockify_tasks_/,
        when: (access) => access.onlyAdminsCreateTask,
        hint: `This role may not add or change tasks: "${ROLE_SETTINGS.createTasks.name}" is off. ${switchOn(ROLE_SETTINGS.createTasks)}, or ask them to add the task.`,
    },
    {
        tools: /^clockify_tasks_/,
        hint: `This role may not read or change tasks on this project. A user works with tasks on public projects and on projects they belong to; an admin or the project's manager can add the user under Projects > the project > Access.`,
    },
    {
        tools: /^clockify_(?:projects_create|clients_create|create_work_package)$/,
        when: (access) => access.onlyAdminsCreateProject,
        hint: `This role may not create projects or clients: "${ROLE_SETTINGS.createProjects.name}" is off. ${switchOn(ROLE_SETTINGS.createProjects)}, or ask them to create it.`,
    },
    {
        tools: /^clockify_tags_create$/,
        when: (access) => access.onlyAdminsCreateTag,
        hint: `This role may not create tags: "${ROLE_SETTINGS.createTags.name}" is off. ${switchOn(ROLE_SETTINGS.createTags)}, or ask them to create the tag.`,
    },
    {
        tools: /^clockify_projects_/,
        hint: `Only the project's manager, an admin or the owner can change or open this project. An admin can give manager rights under Projects > the project > Access.`,
    },
    {
        tools: /^clockify_(?:users|groups|user_groups)_/,
        when: (access) => access.adminOnlyPages.includes("TEAM"),
        hint: `This role may not read users or groups: "${ROLE_SETTINGS.teamInformation.name}" is off. ${switchOn(ROLE_SETTINGS.teamInformation)}.`,
    },
    {
        tools: /^clockify_(?:users|groups|user_groups)_/,
        hint: "Only a workspace owner or admin can manage users and groups.",
    },
    {
        tools: /^clockify_(?:entries|timer)_/,
        when: (access) => access.onlyAdminsSeeAllTimeEntries,
        hint: `This role sees only its own time: "${ROLE_SETTINGS.timeVisibility.name}" is set to "Their own only" (${ROLES_PAGE}). ${WHO} to widen it. Your own entries stay readable.`,
    },
    {
        tools: /^clockify_(?:entries|timer)_/,
        when: (access) => access.managersEditTeamTime === false,
        hint: `Another user's time is for workspace owners and admins to add or change: "${ROLE_SETTINGS.editOthersTime.name}" is off, so a team manager may not either. ${WHO} to turn it on for the Team manager role (${ROLES_PAGE}), or to make the change. Your own entries stay editable.`,
    },
    {
        tools: /^clockify_(?:entries|timer)_/,
        when: (access) => access.managersEditTeamTime === true,
        hint: `"${ROLE_SETTINGS.editOthersTime.name}" is on, so a team manager adds and changes time for the users they manage. This user is not one of yours, or your role is not team manager; an owner or admin can make the change. Your own entries stay editable.`,
    },
    {
        tools: /^clockify_(?:entries|timer)_/,
        hint: `Another user's time is for workspace owners and admins to add or change, and for a team manager while "Edit time and expenses for others" is on (${ROLES_PAGE}). Your own entries stay editable.`,
    },
    {
        tools: /^clockify_(?:tags|clients)_(?:update|delete)$/,
        hint: `Tags and clients are edited, archived and deleted by workspace owners and admins only. ${WHO} to make the change.`,
    },
    {
        tools: /^clockify_expenses_categories_create$/,
        hint: `Clockify's API creates an expense category for workspace owners and admins only. ${WHO} to add it; clockify_expenses_categories_list shows the categories that exist.`,
    },
    {
        tools: /^clockify_expenses_(?:create|update|delete)$/,
        hint: `Another user's expenses are for workspace owners and admins to add or change, and for that user's team manager while "${ROLE_SETTINGS.editOthersTime.name}" is on (${ROLES_PAGE}). ${WHO} to turn it on for the Team manager role, or to make the change. Your own expenses stay editable.`,
    },
    {
        tools: /^clockify_approvals_/,
        hint: `Other people's timesheets and expenses are approved by owners and admins, and by the one manager role that holds "Approve timesheets" or "Approve expenses" (${ROLES_PAGE}): the user's team manager, or the project's manager. Time is submitted for another user by owners, admins and that user's team manager. clockify_approvals_submit submits your own.`,
    },
    {
        tools: /^clockify_time_off_/,
        hint: "Time off policies and balances are changed by workspace owners and admins only. A user's team manager approves that user's requests and files requests on their behalf. clockify_request_time_off files your own request.",
    },
    {
        tools: /invoice/,
        hint: "Invoices are open to workspace owners and admins only. Ask one of them to create or send the invoice.",
    },
    {
        tools: /webhook/,
        hint: "Webhooks are open to workspace owners and admins only. Ask one of them to set the webhook up.",
    },
    {
        tools: /^clockify_shared_reports_create$/,
        hint: "Clockify's API creates a shared report for workspace owners and admins only. In the web app you can share one yourself: open the report under Reports and click the share icon. Or ask an owner or admin to create the link.",
    },
    {
        tools: /^clockify_scheduling_assignments_list_per_project$/,
        hint: `Clockify opens the schedule totals of a project to owners, admins and a role with "Create and manage assignments" (${ROLES_PAGE}). "${ROLE_SETTINGS.assignmentsVisibility.name}" opens the assignment list (clockify_scheduling_assignments_list), not these totals. ${WHO}.`,
    },
    {
        tools: /^clockify_scheduling_(?:assignments_list|capacity)$/,
        when: (access) => access.everyoneSeesAssignments === false,
        hint: `This role may not see other people's assignments: "${ROLE_SETTINGS.assignmentsVisibility.name}" is off. ${switchOn(ROLE_SETTINGS.assignmentsVisibility)}. A role with "Create and manage assignments" sees them too.`,
    },
    {
        tools: /^clockify_(?:scheduling|schedule)_/,
        hint: `This role may not see or change these assignments. The switches are "View everyone’s assignments" and "Create and manage assignments" (${ROLES_PAGE}). ${WHO}.`,
    },
];

/** A 403 means the key works and the role does not reach. */
export const FORBIDDEN_HINT =
    "Clockify refused this for your role (HTTP 403); the key itself works. clockify_status lists your role and the workspace settings that limit it. Ask a workspace owner or admin when you need the access.";

/** Whether a 403 on this tool has a rule of its own; when it has none, the settings are not read. */
export function hasPermissionRule(tool: string): boolean {
    return PERMISSION_RULES.some((rule) => rule.tools.test(tool));
}

/** Whether the rule of this tool also explains a 403 that Clockify words as a switched-off feature. */
export function explainsSwitchedOffFeature(tool: string): boolean {
    return PERMISSION_RULES.some((rule) => rule.switchedOffFeature === true && rule.tools.test(tool));
}

/** What to tell the user when Clockify answers 403 to a tool. */
export function permissionHint(tool: string, access: WorkspaceAccess | undefined): string | undefined {
    const rule = PERMISSION_RULES.find(
        (candidate) => candidate.tools.test(tool) && (candidate.when === undefined || (access !== undefined && candidate.when(access))),
    );
    return rule ? `${rule.hint} ${OWN_WORK}` : undefined;
}

export interface AccessLimit {
    setting: string;
    where: string;
    effect: string;
    /** "applies" when the workspace says it holds for this caller; "conditional" when the value does not name the role it limits. */
    state?: "applies" | "conditional";
    /** The matrix row (`matrix:<case>`) or the heading of docs/roles-and-permissions.md (`docs:<anchor>`) it rests on. */
    source?: string;
}

export type AccessState = "allowed" | "denied" | "conditional" | "unknown";

export interface AccessStatement {
    state: AccessState;
    text: string;
    /** The matrix row (`matrix:<case>`) or the heading of docs/roles-and-permissions.md (`docs:<anchor>`) it rests on. */
    source: string;
}

export interface AccessReport {
    /** The role in plain words. */
    role: string;
    /** The roles as the API names them; "hidden" when the user list is closed to the role. */
    roles: string[] | "hidden" | "unknown";
    admin: boolean;
    requiredFields: RequiredField[];
    limits: AccessLimit[];
    /** The texts of the allowed statements. */
    can: string[];
    /** The texts of the denied statements. */
    cannot: string[];
    /** Every statement, allowed, denied, conditional or unknown, with what it rests on. */
    statements: AccessStatement[];
    /** "fresh" when the settings were read for this report; "cached" when that read failed and an earlier one was used. */
    settings?: "fresh" | "cached";
}

const ADMIN_ROLES = new Set(["OWNER", "WORKSPACE_ADMIN"]);

function roleLabel(roles: readonly string[] | "hidden" | "unknown", admin: boolean): string {
    if (admin) return "owner or admin";
    if (roles === "hidden") return "not an admin";
    if (roles === "unknown") return "unknown";
    const managed = [
        ...(roles.includes("PROJECT_MANAGER") ? ["project manager"] : []),
        ...(roles.includes("TEAM_MANAGER") ? ["team manager"] : []),
    ];
    return managed.length > 0 ? managed.join(" and ") : "member";
}

const SWITCHES_DOC = "docs:the-switches-in-the-api";

/** Who approves timesheets or expenses: the holder of the approval role, read from the workspace when it says. */
function approvalStatement(
    kind: "timesheets" | "expenses",
    roles: readonly string[] | undefined,
    approvalRoles: readonly string[] | undefined,
): AccessStatement {
    const pm = roles?.includes("PROJECT_MANAGER") ?? false;
    const tm = roles?.includes("TEAM_MANAGER") ?? false;
    const anyone = `approve other people's ${kind}`;
    const proven = kind === "timesheets" ? "approval.approve_other" : "approval.approve_other_expense";
    if (roles === undefined) return { state: "unknown", text: anyone, source: `matrix:${proven}` };
    if (!pm && !tm) return { state: "denied", text: anyone, source: `matrix:${proven}` };
    if (approvalRoles === undefined) {
        return {
            state: "conditional",
            text: `approve other people's ${kind} if Approve ${kind} is given to your role (Project manager or Team manager, one of the two)`,
            source: SWITCHES_DOC,
        };
    }
    if (pm && approvalRoles.includes("PROJECT_MANAGER")) {
        if (kind === "expenses") {
            // Measured for timesheets only: which expenses a project manager may approve is not known.
            return { state: "unknown", text: "approve expenses: Approve expenses is given to the Project manager role, but which expenses that covers was not measured", source: "docs:approve-timesheets-given-to-the-project-manager" };
        }
        return { state: "allowed", text: `approve ${kind} that hold time on projects you manage`, source: "matrix:approval.approve_other_switch_on" };
    }
    if (tm && approvalRoles.includes("TEAM_MANAGER")) {
        return { state: "allowed", text: `approve the ${kind} of the users you manage`, source: `matrix:${proven}` };
    }
    const holder = approvalRoles.includes("PROJECT_MANAGER") ? "Project manager" : approvalRoles.includes("TEAM_MANAGER") ? "Team manager" : "owners and admins";
    return {
        state: "denied",
        text: `${anyone} (Approve ${kind} is given to the ${holder} role)`,
        source: approvalRoles.includes("PROJECT_MANAGER") ? "matrix:approval.approve_other_switch_on" : `matrix:${proven}`,
    };
}

/** What "Their own only" leaves to this role: the setting does not say which role it is set for. */
function ownOnlyEffect(roles: readonly string[] | undefined): string {
    const where = "Where it is set to Their own only for your role";
    if (roles === undefined) {
        return `${where}: a member sees only their own time; a project manager still sees the time on projects they manage in reports, and a team manager the time of the users they manage.`;
    }
    const pm = roles.includes("PROJECT_MANAGER");
    const tm = roles.includes("TEAM_MANAGER");
    if (tm && pm) return `${where}: you still see the entries and reports of the users you manage, and reports still show the time on projects you manage; other people's entries are refused.`;
    if (tm) return `${where}: you still see the entries and reports of the users you manage; other people's time is refused.`;
    if (pm) return `${where}: other people's entries are refused; reports still show the time on projects you manage.`;
    return `${where}: other people's entries are refused and reports show only your own time.`;
}

export function accessReport(known: readonly string[] | "hidden" | "unknown", access: WorkspaceAccess | undefined): AccessReport {
    const roles = typeof known === "string" ? undefined : known;
    const admin = roles?.some((role) => ADMIN_ROLES.has(role)) ?? false;
    const requiredFields = access?.requiredFields ?? [];
    const limits: AccessLimit[] = [];
    if (requiredFields.length > 0) {
        limits.push({
            setting: ROLE_SETTINGS.requiredFields.name,
            where: ROLE_SETTINGS.requiredFields.where,
            effect: `Every time entry needs ${fieldList(requiredFields)}. A timer starts without them but cannot be stopped until they are set.`,
            state: "applies",
            source: "docs:where-the-permissions-are-set",
        });
    }
    const finish = (statements: AccessStatement[]): AccessReport => ({
        role: roleLabel(known, admin),
        roles: typeof known === "string" ? known : [...known],
        admin,
        requiredFields,
        limits,
        can: statements.filter((statement) => statement.state === "allowed").map((statement) => statement.text),
        cannot: statements.filter((statement) => statement.state === "denied").map((statement) => statement.text),
        statements,
    });
    if (admin) {
        return finish([{ state: "allowed", text: "everything the workspace plan allows", source: "docs:the-roles" }]);
    }
    // "hidden": the user list is closed, so the caller is not an admin, but which manager role it holds is not known.
    const notAdmin = known !== "unknown";
    const adminOnly = (text: string, proven: string): AccessStatement => ({ state: notAdmin ? "denied" : "unknown", text, source: `matrix:${proven}` });
    const pm = roles?.includes("PROJECT_MANAGER") ?? false;
    const tm = roles?.includes("TEAM_MANAGER") ?? false;
    const statements: AccessStatement[] = [
        { state: "allowed", text: "log time on public projects and on projects you belong to", source: "matrix:entry.create_on_public_project" },
        { state: "allowed", text: "start and stop your own timer", source: "docs:time-entries" },
        { state: "allowed", text: "edit your own entries", source: "matrix:entry.update_own" },
        { state: "allowed", text: "delete your own entries", source: "matrix:entry.delete_own" },
        access?.approvalEnabled === false
            ? { state: "denied", text: "submit your own timesheet (timesheet approval is off in this workspace)", source: "docs:approvals" }
            : access?.approvalEnabled === true
              ? { state: "allowed", text: "submit your own timesheet", source: "matrix:approval.submit_own" }
              : { state: "conditional", text: "submit your own timesheet if timesheet approval is on", source: "docs:approvals" },
        { state: "allowed", text: "request time off", source: "docs:time-off-expenses-and-scheduling" },
        { state: "allowed", text: "record your own expenses", source: "matrix:expense.create_own" },
        adminOnly("invoices and webhooks (owners and admins only)", "invoices.list"),
        adminOnly("create a shared report link through the API (in the web app: Reports, then the share icon)", "shared_report.create_own"),
    ];
    if (roles === undefined) statements.push({ state: "unknown", text: "add or change another user's time", source: "matrix:entry.update_other" });
    else if (!tm) statements.push({ state: "denied", text: "add or change another user's time", source: "matrix:entry.update_other" });
    else if (access?.managersEditTeamTime === true) statements.push({ state: "allowed", text: "add or change time for the users you manage", source: "matrix:entry.update_other_switch_on" });
    else if (access?.managersEditTeamTime === false) statements.push({ state: "denied", text: "add or change another user's time", source: "matrix:entry.update_other" });
    else statements.push({ state: "conditional", text: "add or change time for the users you manage if Edit time and expenses for others is on", source: SWITCHES_DOC });
    if (pm) {
        statements.push({ state: "allowed", text: "change the estimate and the members of the projects you manage", source: "matrix:project.estimate_joined" });
        if (access?.onlyAdminsCreateTaskKnown === true && !access.onlyAdminsCreateTask) {
            statements.push({ state: "allowed", text: "create and edit tasks on the projects you manage", source: "matrix:task.create_joined" });
        } else {
            statements.push({ state: "conditional", text: "create and edit tasks on the projects you manage if Create tasks on projects is on for your role", source: "docs:creation-switches-off" });
        }
    }
    else statements.push({ state: roles === undefined ? "unknown" : "denied", text: "change a project's settings, estimate or members (its manager or an admin can)", source: "matrix:project.update_not_managed" });
    if (access?.approvalEnabled !== false) statements.push(approvalStatement("timesheets", roles, access?.approvalRoles));
    if (access?.expenseApprovalEnabled !== false) statements.push(approvalStatement("expenses", roles, access?.expenseApprovalRoles));
    statements.push({
        state: "conditional",
        text: "approve time off when a time-off policy names you, or a role you hold, as its approver",
        source: "docs:time-off-expenses-and-scheduling",
    });
    if (access) {
        // These values hold one setting for the workspace and do not say which role a switch is off for.
        const maybe = (setting: RoleSetting, effect: string, source: string) =>
            limits.push({ setting: setting.name, where: setting.where, effect, state: "conditional", source });
        if (access.adminOnlyPages.includes("PROJECT")) {
            maybe(ROLE_SETTINGS.projectsInformation, "Off for at least one role. Where it is off, the task lists are refused; the time tools and clockify_tasks_list read the tasks from the project instead.", "docs:access-projects-information-off");
        }
        if (access.adminOnlyPages.includes("TEAM")) {
            maybe(ROLE_SETTINGS.teamInformation, "Off for at least one role. Where it is off, the user and group lists are refused. Pass user IDs, or use your own name.", "docs:access-reports-access-team-information-and-view-project-status-off");
        }
        if (access.onlyAdminsCreateProject) maybe(ROLE_SETTINGS.createProjects, "Where it is off for your role, creating projects and clients is refused.", "docs:creation-switches-off");
        if (access.onlyAdminsCreateTask) maybe(ROLE_SETTINGS.createTasks, "Where it is off for your role, creating and editing tasks is refused.", "docs:creation-switches-off");
        if (access.onlyAdminsCreateTag) maybe(ROLE_SETTINGS.createTags, "Where it is off for your role, creating tags is refused.", "docs:creation-switches-off");
        if (access.onlyAdminsSeeBillableRates) maybe(ROLE_SETTINGS.rates, "Where it is off for your role, rates and amounts are left out of entries and reports.", "docs:view-hourly-rates-and-amounts-on");
        if (tm && access.managersEditTeamTime === false) {
            limits.push({ setting: ROLE_SETTINGS.editOthersTime.name, where: ROLE_SETTINGS.editOthersTime.where, effect: "Off: a team manager cannot add or change time for the users they manage.", state: "applies", source: "matrix:entry.update_other" });
        }
        if (access.everyoneSeesAssignments === false) {
            maybe(ROLE_SETTINGS.assignmentsVisibility, 'Off for at least one role, which is then refused the assignments of other people. A role with "Create and manage assignments" still sees them.', "docs:view-everyones-assignments-and-edit-time-and-expenses-for-others-on");
        }
        if (access.onlyAdminsSeeAllTimeEntries) maybe(ROLE_SETTINGS.timeVisibility, ownOnlyEffect(roles), "docs:their-own-only");
    }
    return finish(statements);
}

/** The report in one line, for a diagnostic check. */
export function accessSummary(report: AccessReport): string {
    const required = report.requiredFields.length > 0 ? ` Required on every time entry: ${report.requiredFields.join(", ")}.` : "";
    const switches = report.limits.filter((limit) => limit.setting !== ROLE_SETTINGS.requiredFields.name);
    const named = (list: AccessLimit[]) => list.map((limit) => `"${limit.setting}" (${limit.where})`).join(", ");
    const applying = switches.filter((limit) => limit.state !== "conditional");
    const possible = switches.filter((limit) => limit.state === "conditional");
    const limits =
        (applying.length > 0 ? ` Switches that limit this role: ${named(applying)}.` : "") +
        (possible.length > 0 ? ` Switches that may limit this role, where they are off for it: ${named(possible)}.` : "");
    const cached = report.settings === "cached" ? " The settings are cached from an earlier read; reading them again failed." : "";
    return `Role: ${report.role}.${required}${limits}${cached}`;
}
