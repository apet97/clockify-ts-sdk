import { canPerform, type Action, type Capability, type CapabilityContext, type CapabilityEntity } from "@apet97/clockify115-sdk/capabilities";
import { measuredRole, type WorkspaceAccess, type WorkspaceCaller } from "@apet97/clockify115-sdk/workspace-access";

import { ROLE_SETTINGS, fieldList, type RequiredField } from "./workspace-diagnostics.js";

export interface AccessLimit {
    setting: string;
    where: string;
    effect: string;
    state: "applies" | "conditional";
    source: string;
}

export type AccessState = "allowed" | "denied" | "conditional" | "unknown";

export interface AccessStatement {
    action: Action;
    state: AccessState;
    text: string;
    /** When no decision was possible this points to contextual help only. */
    source: string;
    evidence: Capability["evidence"];
    entity?: CapabilityEntity;
    reason?: string;
    recovery?: string;
}

export interface AccessReport {
    role: string;
    roles: string[] | "hidden" | "unknown";
    admin: boolean | null;
    plan?: string;
    requiredFields: RequiredField[];
    limits: AccessLimit[];
    can: string[];
    cannot: string[];
    statements: AccessStatement[];
    settings?: "fresh" | "cached";
}

function roleLabel(roles: WorkspaceCaller["roles"]): string {
    if (typeof roles === "string") return "unknown";
    const names = new Map([
        ["WORKSPACE_OWN", "owner"], ["OWNER", "owner"], ["WORKSPACE_ADMIN", "workspace admin"],
        ["PROJECT_MANAGER", "project manager"], ["TEAM_MANAGER", "team manager"],
    ]);
    if (!roles.length) return "member";
    if (measuredRole(roles) === "owner") return "owner";
    return roles.map(role => names.get(role) ?? role).sort().join(" and ");
}

type Facts = Pick<CapabilityContext, "plan" | "settings" | "userId">;
type RoleSetting = (typeof ROLE_SETTINGS)[keyof typeof ROLE_SETTINGS];

function ownOnlyEffect(roles: readonly string[] | undefined): string {
    const team = roles?.includes("TEAM_MANAGER");
    const projects = roles?.includes("PROJECT_MANAGER");
    const start = "Where Their own only is selected for your role, check ";
    if (team && projects) return start + "users you manage and reports on projects you manage separately.";
    if (team) return start + "the entries and reports of users you manage separately.";
    if (projects) return start + "reports on projects you manage separately.";
    return roles ? start + "your own time first." : start + "the permissions for your specific role.";
}

/** Each sentence describes one SDK question. Conditions are examples, never guesses about a selected record. */
export function accessReport(known: WorkspaceCaller["roles"], access: WorkspaceAccess | undefined, facts: Facts = {}): AccessReport {
    const role = measuredRole(known);
    const roles = typeof known === "string" ? undefined : known;
    const admin = roles?.some(code => ["OWNER", "WORKSPACE_OWN", "WORKSPACE_ADMIN"].includes(code)) ?? null;
    const statements: AccessStatement[] = [];
    const ask = (action: Action, text: string, help: string, entity?: CapabilityEntity, conditional = false) => {
        const result = canPerform(action, { ...facts, tokenType: "apiKey", ...(role && { role }), ...(entity && { entity }) });
        const state = result.status === "supported" ? "allowed" : result.status === "restricted" ? "denied" :
            role && conditional ? "conditional" : "unknown";
        statements.push({
            action, state, text, evidence: result.evidence, source: result.source ?? help,
            ...(entity && { entity }), ...(result.reason && { reason: result.reason }),
            ...(result.recovery && { recovery: result.recovery }),
        });
    };
    const project = { archived: false, visibility: "public" } as const;
    const task = { ...project, managed: role === "owner" || role === "project_manager" };
    const target = task.managed ? "an active public project you manage" : "an active public project you do not manage";
    const own = { ...project, subject: "self", approved: false, locked: false, project: true,
        tag: true, task: true, taskStatus: "ACTIVE" } as const;
    const kiosk = typeof facts.settings?.kioskEnabled === "boolean" ? { kiosk: facts.settings.kioskEnabled } : {};
    const entry = { ...own, ...kiosk, description: true };
    const scope = "on an active public project with a tag and an active task in an unlocked, unapproved period";
    ask("timeEntries.create", "log time manually with a description " + scope, "matrix:entry.create_on_public_project",
        { ...entry, mode: "manual" });
    ask("timeEntries.create", "start your own timer now " + scope, "docs:time-entries",
        { ...own, mode: "timer", timerStart: "current" });
    ask("timeEntries.updateForUser", "stop your own timer " + scope, "docs:time-entries", { ...own, running: true });
    ask("timeEntries.update", "edit your own entry with a description " + scope, "matrix:entry.update_own", entry);
    ask("timeEntries.delete", "delete your own entry " + scope, "matrix:entry.delete_own", own);
    const managed = role === "team_manager";
    ask("timeEntries.createForUser", (managed ? "add time for a user you manage " : "add another user's time ") + scope,
        "matrix:entry.update_other", { ...own, subject: "other", ...(managed && { managedUser: true }) }, managed);
    ask("projects.create", "create an explicitly public project", "docs:projects");
    ask("projects.updateEstimate", "change the estimate on " + target, "docs:projects", task);
    ask("tasks.create", "create tasks on " + target, "docs:tasks-tags-and-clients", task, true);
    ask("clients.create", "create a client", "docs:tasks-tags-and-clients");
    ask("tags.create", "create a tag", "docs:tasks-tags-and-clients");
    ask("reports.summary", "read your own summary without amounts on an active public project", "docs:reports",
        { ...project, subject: "self", measure: "HIDE_AMOUNT", project: true });
    ask("sharedReports.create", "create a private shared report without recipients", "docs:reports", { visibility: "private" });
    ask("expenses.create", "record your own expenses without a project as non-billable", "matrix:expense.create_own",
        { subject: "self", project: false, billable: false });
    ask("invoices.list", "list invoices", "matrix:invoices.list");
    ask("webhooks.list", "list workspace webhooks", "docs:everything-else");
    ask("timeOff.submit", "request time off", "docs:time-off-expenses-and-scheduling", { subject: "self" }, true);
    ask("approvals.submit", "submit your own timesheet", "docs:approvals", { subject: "self" }, true);
    for (const kind of ["TIMESHEET", "EXPENSE"] as const) {
        const names = kind === "TIMESHEET" ? "timesheets" : "expenses";
        const holders = kind === "TIMESHEET" ? access?.approvalRoles : access?.expenseApprovalRoles;
        const hint = role === "team_manager" && holders?.includes("TEAM_MANAGER") ? " for users you manage" :
            role === "project_manager" && holders?.includes("PROJECT_MANAGER") && kind === "TIMESHEET" ? " on projects you manage" : "";
        const assignment = holders?.includes("PROJECT_MANAGER") ? "project manager" :
            holders?.includes("TEAM_MANAGER") ? "team manager" : undefined;
        ask("approvals.updateStatus", "approve other people's " + names + hint +
            (assignment ? " (configured role " + assignment + ")" : ""), "docs:approvals",
            { subject: "other", approvalType: kind }, holders === undefined);
    }
    const requiredFields = access?.requiredFields ?? [];
    const limits: AccessLimit[] = [];
    if (requiredFields.length > 0) {
        limits.push({
            setting: ROLE_SETTINGS.requiredFields.name, where: ROLE_SETTINGS.requiredFields.where,
            effect: "Supply " + fieldList(requiredFields) + " before saving a completed entry or stopping a timer.",
            state: "applies", source: "docs:where-the-permissions-are-set",
        });
    }
    const tm = role === "team_manager";
    if (access && !admin) {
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
            limits.push({ setting: ROLE_SETTINGS.editOthersTime.name, where: ROLE_SETTINGS.editOthersTime.where, effect: "The team manager switch for editing other people's time is off.", state: "applies", source: "docs:the-switches-in-the-api" });
        }
        if (access.everyoneSeesAssignments === false) {
            maybe(ROLE_SETTINGS.assignmentsVisibility, 'Off for at least one role, which is then refused the assignments of other people. A role with "Create and manage assignments" still sees them.', "docs:view-everyones-assignments-and-edit-time-and-expenses-for-others-on");
        }
        if (access.onlyAdminsSeeAllTimeEntries) maybe(ROLE_SETTINGS.timeVisibility, ownOnlyEffect(roles), "docs:their-own-only");
    }
    return {
        role: roleLabel(known), roles: typeof known === "string" ? known : [...known], admin,
        ...(facts.plan && { plan: facts.plan }), requiredFields, limits, statements,
        can: statements.filter(statement => statement.state === "allowed").map(statement => statement.text),
        cannot: statements.filter(statement => statement.state === "denied").map(statement => statement.text),
    };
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
