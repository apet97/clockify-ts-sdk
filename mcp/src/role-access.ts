import type { ClockifyErrorCode } from "@apet97/clockify115-sdk/error-codes";

import type { RecoveryHint } from "./result.js";

export type RequiredField = "project" | "task" | "tag" | "description";

/** The workspace settings that decide what a role may do over the API. */
export interface WorkspaceAccess {
    requiredFields: RequiredField[];
    adminOnlyPages: string[];
    onlyAdminsCreateProject: boolean;
    onlyAdminsCreateTask: boolean;
    onlyAdminsCreateTag: boolean;
    onlyAdminsSeeAllTimeEntries: boolean;
    onlyAdminsSeeBillableRates: boolean;
    /** "Edit time and expenses for others": whether a team manager may add or change the time of the users they manage. */
    managersEditTeamTime?: boolean;
    /** "View everyone’s assignments": whether a role that does not manage assignments sees other people's. */
    everyoneSeesAssignments?: boolean;
    /** The timesheet approval period, when timesheets are approved in the workspace. */
    approvalPeriod?: string;
    weekStart?: string;
}

export type WorkspaceAccessMemo = (options?: { fresh?: boolean }) => Promise<WorkspaceAccess | undefined>;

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
    const required: Array<[string, RequiredField]> = [
        ["forceProjects", "project"],
        ["forceTasks", "task"],
        ["forceTags", "tag"],
        ["forceDescription", "description"],
    ];
    const pages = settings.adminOnlyPages;
    const approval = settings.approvalSettings as { approvalEnabled?: unknown; approvalPeriod?: unknown } | undefined;
    const scheduling = settings.schedulingSettings as { everyoneCanSeeAllAssignments?: unknown } | undefined;
    return {
        requiredFields: required.filter(([key]) => settings[key] === true).map(([, field]) => field),
        adminOnlyPages: Array.isArray(pages) ? pages.filter((page): page is string => typeof page === "string") : [],
        onlyAdminsCreateProject: settings.onlyAdminsCreateProject === true,
        onlyAdminsCreateTask: settings.onlyAdminsCreateTask === true,
        onlyAdminsCreateTag: settings.onlyAdminsCreateTag === true,
        onlyAdminsSeeAllTimeEntries: settings.onlyAdminsSeeAllTimeEntries === true,
        onlyAdminsSeeBillableRates: settings.onlyAdminsSeeBillableRates === true,
        ...(typeof settings.canManagerEditUsersTime === "boolean" ? { managersEditTeamTime: settings.canManagerEditUsersTime } : {}),
        ...(typeof scheduling?.everyoneCanSeeAllAssignments === "boolean" ? { everyoneSeesAssignments: scheduling.everyoneCanSeeAllAssignments } : {}),
        ...(approval?.approvalEnabled === true && typeof approval.approvalPeriod === "string" ? { approvalPeriod: approval.approvalPeriod } : {}),
        ...(typeof settings.weekStart === "string" ? { weekStart: settings.weekStart } : {}),
    };
}

/** One read of the workspace settings for the session; `fresh` reads them again. */
export function createWorkspaceAccessMemo(readWorkspace: () => Promise<unknown>): WorkspaceAccessMemo {
    let cached: Promise<WorkspaceAccess | undefined> | undefined;
    return (options) => {
        if (cached === undefined || options?.fresh) {
            const lookup = readWorkspace().then(readWorkspaceAccess);
            cached = lookup;
            lookup.catch(() => {
                if (cached === lookup) cached = undefined;
            });
        }
        return cached;
    };
}

interface EntryFields {
    projectId?: string | undefined;
    taskId?: string | undefined;
    tagIds?: readonly string[] | undefined;
    description?: string | undefined;
}

export function missingRequiredFields(access: WorkspaceAccess | undefined, entry: EntryFields): RequiredField[] {
    if (!access) return [];
    const present: Record<RequiredField, boolean> = {
        project: Boolean(entry.projectId),
        task: Boolean(entry.taskId),
        tag: (entry.tagIds?.length ?? 0) > 0,
        description: Boolean(entry.description?.trim()),
    };
    return access.requiredFields.filter((field) => !present[field]);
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
export function requiredFieldsRefused(detail: string): RequiredField[] {
    const fields: RequiredField[] = [];
    for (const field of ["project", "task", "tag", "description"] as const) {
        if (new RegExp(`\\b${field}s? (?:is|are) (?:either )?required`, "i").test(detail)) fields.push(field);
    }
    return fields;
}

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
}

export interface AccessReport {
    /** The role in plain words. */
    role: string;
    /** The roles as the API names them; "hidden" when the user list is closed to the role. */
    roles: string[] | "hidden" | "unknown";
    admin: boolean;
    requiredFields: RequiredField[];
    limits: AccessLimit[];
    can: string[];
    cannot: string[];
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
        });
    }
    if (admin) {
        return {
            role: roleLabel(known, admin),
            roles: [...(roles ?? [])],
            admin,
            requiredFields,
            limits,
            can: ["everything the workspace plan allows"],
            cannot: [],
        };
    }
    const can = [
        "track and log time on public projects and on projects you belong to",
        "edit and delete your own entries",
        "submit your own timesheet, request time off, record your own expenses",
    ];
    const cannot = ["invoices and webhooks (owners and admins only)", "create a shared report link through the API (in the web app: Reports, then the share icon)"];
    const teamManager = roles?.includes("TEAM_MANAGER") ?? false;
    if (teamManager && access?.managersEditTeamTime === true) can.push("add or change time for the users you manage");
    else cannot.push("add or change another user's time");
    if (roles?.includes("PROJECT_MANAGER")) can.push("change the projects you manage: tasks, estimate, members");
    else cannot.push("change a project's settings, estimate or members (its manager or an admin can)");
    if (roles?.includes("TEAM_MANAGER")) can.push("see and approve your team's timesheets and time off");
    else cannot.push("approve other people's timesheets or time off");
    if (access) {
        const closed = (setting: RoleSetting, effect: string) => limits.push({ setting: setting.name, where: setting.where, effect });
        if (access.adminOnlyPages.includes("PROJECT")) {
            closed(ROLE_SETTINGS.projectsInformation, "Off for at least one role, which is then refused the task lists. The time tools and clockify_tasks_list read the tasks from the project instead.");
        }
        if (access.adminOnlyPages.includes("TEAM")) {
            closed(ROLE_SETTINGS.teamInformation, "Off for at least one role, which is then refused the user and group lists. Pass user IDs, or use your own name.");
        }
        if (access.onlyAdminsCreateProject) closed(ROLE_SETTINGS.createProjects, "Creating projects and clients is refused.");
        if (access.onlyAdminsCreateTask) closed(ROLE_SETTINGS.createTasks, "Creating and editing tasks is refused.");
        if (access.onlyAdminsCreateTag) closed(ROLE_SETTINGS.createTags, "Creating tags is refused.");
        if (access.onlyAdminsSeeBillableRates) closed(ROLE_SETTINGS.rates, "Rates and amounts are left out of entries and reports for this role.");
        if (teamManager && access.managersEditTeamTime === false) {
            closed(ROLE_SETTINGS.editOthersTime, "Off: a team manager cannot add or change time for the users they manage.");
        }
        if (access.everyoneSeesAssignments === false) {
            closed(ROLE_SETTINGS.assignmentsVisibility, 'Off for at least one role, which is then refused the assignments of other people. A role with "Create and manage assignments" still sees them.');
        }
        if (access.onlyAdminsSeeAllTimeEntries) {
            closed(ROLE_SETTINGS.timeVisibility, 'Set to "Their own only": other people\'s entries are refused and reports show only your own time.');
        }
    }
    return { role: roleLabel(known, admin), roles: typeof known === "string" ? known : [...known], admin, requiredFields, limits, can, cannot };
}

/** The report in one line, for a diagnostic check. */
export function accessSummary(report: AccessReport): string {
    const required = report.requiredFields.length > 0 ? ` Required on every time entry: ${report.requiredFields.join(", ")}.` : "";
    const switches = report.limits.filter((limit) => limit.setting !== ROLE_SETTINGS.requiredFields.name);
    const limits =
        switches.length > 0
            ? ` Switches that limit this role: ${switches.map((limit) => `"${limit.setting}" (${limit.where})`).join(", ")}.`
            : "";
    return `Role: ${report.role}.${required}${limits}`;
}
