import { requiredEntryFields, type RequiredEntryField } from "./timer.js";

/** Workspace settings used for permission diagnostics. These switches alone do not identify the affected roles. */
export interface WorkspaceAccess {
    requiredFields: RequiredEntryField[];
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

/**
 * Read access settings from a workspace response. Absent settings return `undefined`.
 * For compatibility with MCP diagnostics, unreported `onlyAdmins*` switches default to
 * `false` and missing lists of pages and required fields default to empty. Do not treat
 * those defaults as proof of permission.
 */
export function readWorkspaceAccess(workspace: unknown): WorkspaceAccess | undefined {
    const settings = (workspace as { workspaceSettings?: Record<string, unknown> } | null)?.workspaceSettings;
    if (settings == null || typeof settings !== "object") return undefined;
    const pages = settings.adminOnlyPages;
    const approval = settings.approvalSettings as { approvalEnabled?: unknown; approvalPeriod?: unknown; approvalRoles?: unknown } | undefined;
    const expenseApproval = settings.expenseApprovalSettings as { approvalRoles?: unknown; approvalEnabled?: unknown } | undefined;
    const stringList = (value: unknown) => (Array.isArray(value) ? value.filter((role): role is string => typeof role === "string") : undefined);
    const approvalRoles = stringList(approval?.approvalRoles);
    const expenseApprovalRoles = stringList(expenseApproval?.approvalRoles);
    const scheduling = settings.schedulingSettings as { everyoneCanSeeAllAssignments?: unknown } | undefined;
    return {
        requiredFields: requiredEntryFields(settings),
        adminOnlyPages: stringList(pages) ?? [],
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
