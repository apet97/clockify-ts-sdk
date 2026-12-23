import type { CapabilityContext, WorkspaceRole } from "./capabilities.js";
import { paging } from "./generated/behavior-policy.js";
import type { IdInput } from "./internal/domain-ids.js";
import { isRecord } from "./internal/is-record.js";
import { readPage } from "./iter.js";
import type { ClockifyApiClient } from "./src/index.js";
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
    /**
     * `expenseApprovalSettings.approvalPeriod`, also when expenses are not approved. While it differs from the period of the time, Clockify refuses
     * a person's own approval request without a type.
     */
    expenseApprovalPeriod?: string;
    weekStart?: string;
}

/**
 * Read access settings from a workspace response. Absent settings return `undefined`.
 * For compatibility with MCP diagnostics, unreported `onlyAdmins*` switches default to
 * `false` and missing lists of pages and required fields default to empty. Do not treat
 * those defaults as proof of permission.
 */
export function readWorkspaceAccess(workspace: unknown): WorkspaceAccess | undefined {
    if (!isRecord(workspace) || !isRecord(workspace.workspaceSettings)) return undefined;
    const settings = workspace.workspaceSettings;
    const approval = isRecord(settings.approvalSettings) ? settings.approvalSettings : undefined;
    const expenseApproval = isRecord(settings.expenseApprovalSettings) ? settings.expenseApprovalSettings : undefined;
    const scheduling = isRecord(settings.schedulingSettings) ? settings.schedulingSettings : undefined;
    const stringList = (value: unknown) => (Array.isArray(value) ? value.filter((role): role is string => typeof role === "string") : undefined);
    const approvalRoles = stringList(approval?.approvalRoles);
    const expenseApprovalRoles = stringList(expenseApproval?.approvalRoles);
    return {
        requiredFields: requiredEntryFields(settings),
        adminOnlyPages: stringList(settings.adminOnlyPages) ?? [],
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
        ...(typeof expenseApproval?.approvalPeriod === "string" ? { expenseApprovalPeriod: expenseApproval.approvalPeriod } : {}),
        ...(typeof settings.weekStart === "string" ? { weekStart: settings.weekStart } : {}),
    };
}

/** The signed-in user and the facts for a permission lookup. */
export interface WorkspaceCaller {
    /** Role codes as Clockify returned them. */
    readonly roles: readonly string[] | "hidden" | "unknown";
    /** Holds `role` for a single measured role, `roles` for a combination, and neither when a role is hidden or not measured. */
    readonly context: CapabilityContext & { readonly userId: IdInput<"user"> };
}

/** Resolve role codes without treating a missing list as a regular member. */
export function measuredRole(roles: WorkspaceCaller["roles"]): WorkspaceRole | undefined {
    const measured = measuredRoles(roles);
    return measured?.length === 1 ? measured[0] : undefined;
}

const measuredCodes: ReadonlyMap<string, WorkspaceRole> = new Map([
    ["WORKSPACE_OWN", "owner"], ["OWNER", "owner"], ["WORKSPACE_ADMIN", "admin"],
    ["TEAM_MANAGER", "team_manager"], ["PROJECT_MANAGER", "project_manager"],
]);

/**
 * Resolve every role code, for a user with several roles. One unrecognized code
 * leaves the whole list undefined, because it can add permissions of its own.
 * An owner who is also listed as an admin is only an owner, as in `measuredRole`.
 */
export function measuredRoles(roles: WorkspaceCaller["roles"]): readonly WorkspaceRole[] | undefined {
    if (!Array.isArray(roles)) return undefined;
    if (roles.length === 0) return ["member"];
    const measured = new Set<WorkspaceRole>();
    for (const code of roles) {
        const role = typeof code === "string" && measuredCodes.get(code);
        if (!role || measured.has(role)) return undefined;
        measured.add(role);
    }
    if (measured.has("owner")) measured.delete("admin");
    return [...measured];
}

/** Read the matching caller from users.list with include-roles enabled. */
export function readWorkspaceRoles(
    users: unknown, workspaceId: IdInput<"workspace">, userId: IdInput<"user">,
): WorkspaceCaller["roles"] {
    if (!Array.isArray(users) || !workspaceId || !userId) return "unknown";
    const matches = users.filter((user: unknown) => isRecord(user) && user.id === userId);
    if (matches.length !== 1) return "unknown";
    const self: unknown = matches[0];
    if (!isRecord(self) || (self.workspaceId !== undefined && self.workspaceId !== workspaceId) ||
        self.status !== "ACTIVE" || !Array.isArray(self.roles)) return "unknown";
    if (self.memberships != null) {
        if (!Array.isArray(self.memberships)) return "unknown";
        if (!self.memberships.every(isRecord)) return "unknown";
        const memberships = self.memberships.filter(item => item.membershipType === "WORKSPACE");
        const here = memberships.filter(item => item.targetId === workspaceId);
        if (memberships.length && (here.length !== 1 || here[0]?.membershipStatus !== "ACTIVE" ||
            (here[0].userId !== undefined && here[0].userId !== userId))) return "unknown";
    }
    const codes = new Set<string>();
    for (const item of self.roles) {
        if (!isRecord(item) || typeof item.role !== "string" || !/^[A-Z][A-Z0-9_]*$/.test(item.role) ||
            (item.workspaceId !== undefined && item.workspaceId !== workspaceId) ||
            (item.userId !== undefined && item.userId !== userId) || codes.has(item.role)) return "unknown";
        codes.add(item.role);
    }
    return [...codes];
}

/**
 * Bind the signed-in user to a fresh workspace response. Listing roles is
 * optional for a plan exclusion. A missing workspace or actor is an error.
 */
export async function loadWorkspaceCaller(client: ClockifyApiClient, workspaceId: IdInput<"workspace">): Promise<WorkspaceCaller> {
    if (!workspaceId.trim()) throw new TypeError("A workspace ID is required.");
    const { data: self, partial: partialUser, lastPageHeader: finalUser } = await readPage(client.users.getCurrentUser());
    const userId: unknown = self.id;
    if (partialUser || finalUser === false || typeof userId !== "string" || !userId.trim()) throw new TypeError("Clockify did not identify the current user.");
    const { data: workspace, partial: partialWorkspace, lastPageHeader: finalWorkspace } = await readPage(client.workspaces.get({ workspaceId }));
    const { workspaceSettings: settings, featureSubscriptionType: plan } = workspace;
    if (partialWorkspace || finalWorkspace === false || workspace.id !== workspaceId || !isRecord(settings) || !plan) {
        throw new TypeError("The workspace, settings and plan could not be confirmed.");
    }
    let roles: WorkspaceCaller["roles"];
    try {
        const { data: users, partial, lastPageHeader } = await readPage(client.users.list({ workspaceId, "include-roles": true, "page-size": paging.workspaceRoles,
            ...(self.email && { email: self.email }) }));
        roles = partial || lastPageHeader === false || users.length > paging.workspaceRoles ? "unknown" : readWorkspaceRoles(users, workspaceId, userId);
    } catch (error) {
        if (!isRecord(error) || error.statusCode !== 403) throw error;
        roles = "hidden";
    }
    const measured = measuredRoles(roles);
    const role = measured?.[0];
    const held = role && measured.length === 1 ? { role } : measured && { roles: measured };
    return { roles, context: { userId, settings, plan, ...held } };
}
