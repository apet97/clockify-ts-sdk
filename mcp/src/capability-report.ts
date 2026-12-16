import { canPerform, type Action, type Capability, type CapabilityContext, type CapabilityEntity, type CombinedRoleEvidence,
    type DerivedRule, type WorkspaceRole } from "@apet97/clockify115-sdk/capabilities";
import { measuredRole, measuredRoles, type WorkspaceAccess, type WorkspaceCaller } from "@apet97/clockify115-sdk/workspace-access";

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
    rule?: DerivedRule;
    /** Recorded refusals the rule rests on, at most MAX_DERIVED_FROM. */
    derivedFrom?: readonly string[];
    /** How many recordings there are when derivedFrom lists only some of them. */
    derivedFromCount?: number;
    /** Every role of a caller with several. The decision takes all of them into account. */
    combinedRoles?: readonly WorkspaceRole[];
    combinedEvidence?: Readonly<Record<string, CombinedRoleEvidence & { derivedFromCount?: number }>>;
}

const MAX_DERIVED_FROM = 3;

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

function roleLabel(caller: Caller, roles: readonly string[] | undefined): string {
    if (!roles) return "unknown";
    const label = (role: WorkspaceRole) => role === "admin" ? "workspace admin" : role.replace("_", " ");
    const names = caller?.map(label) ?? roles.map(code => {
        const role = measuredRole([code]);
        return role ? label(role) : code;
    });
    return names.sort().join(" and ");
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

type Caller = readonly WorkspaceRole[] | undefined;

function holdsRole(caller: Caller, ...roles: WorkspaceRole[]): boolean {
    return roles.some(role => caller?.includes(role));
}

function anchors(recordings: readonly string[]) {
    return {
        derivedFrom: recordings.slice(0, MAX_DERIVED_FROM),
        ...(recordings.length > MAX_DERIVED_FROM && { derivedFromCount: recordings.length }),
    };
}

function provenance(result: Capability): Pick<AccessStatement, "rule" | "derivedFrom" | "derivedFromCount" | "combinedEvidence"> {
    if (result.evidence === "derived") return { rule: result.rule, ...anchors(result.derivedFrom) };
    const roles = Object.entries(result.match.combinedEvidence ?? {});
    if (!roles.some(([, proof]) => proof.derivedFrom)) return {};
    return { combinedEvidence: Object.fromEntries(roles.map(([role, proof]) =>
        [role, proof.derivedFrom ? { ...proof, ...anchors(proof.derivedFrom) } : proof])) };
}

/** Each sentence describes one SDK question. Conditions are examples, never guesses about a selected record. */
export function accessReport(known: WorkspaceCaller["roles"], access: WorkspaceAccess | undefined, facts: Facts = {}): AccessReport {
    const caller = measuredRoles(known);
    const combined = caller && caller.length > 1 ? caller : undefined;
    const roles = typeof known === "string" ? undefined : known;
    const admin = roles?.some(code => ["OWNER", "WORKSPACE_OWN", "WORKSPACE_ADMIN"].includes(code)) ?? null;
    const statements: AccessStatement[] = [];
    const ask = (action: Action, text: string, help: string, entity?: CapabilityEntity, conditional = false) => {
        const result = canPerform(action, { ...facts, tokenType: "apiKey", ...(caller && { roles: caller }), ...(entity && { entity }) });
        const state = result.status === "supported" ? "allowed" : result.status === "restricted" ? "denied" :
            caller && conditional ? "conditional" : "unknown";
        statements.push({
            action, state, text, evidence: result.evidence, source: result.source ?? help,
            ...(entity && { entity }), ...(result.reason && { reason: result.reason }),
            ...(result.recovery && { recovery: result.recovery }),
            ...provenance(result), ...(combined && { combinedRoles: combined }),
        });
    };
    const project = { archived: false, visibility: "public" } as const;
    const task = { ...project, managed: holdsRole(caller, "owner", "admin", "project_manager") };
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
    const managesUsers = !admin && holdsRole(caller, "team_manager");
    const managesProjects = !admin && holdsRole(caller, "project_manager");
    ask("timeEntries.createForUser", (managesUsers ? "add time for a user you manage " : "add another user's time ") + scope,
        "matrix:entry.update_other", { ...own, subject: "other", ...(managesUsers && { managedUser: true }) }, managesUsers);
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
        const hint = [
            ...(managesUsers && holders?.includes("TEAM_MANAGER") ? [" for users you manage"] : []),
            ...(managesProjects && holders?.includes("PROJECT_MANAGER") && kind === "TIMESHEET" ? [" on projects you manage"] : []),
        ].join(" or");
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
    if (access && !admin) {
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
        if (managesUsers && access.managersEditTeamTime === false) {
            limits.push({ setting: ROLE_SETTINGS.editOthersTime.name, where: ROLE_SETTINGS.editOthersTime.where, effect: "The team manager switch for editing other people's time is off.", state: "applies", source: "docs:the-switches-in-the-api" });
        }
        if (access.everyoneSeesAssignments === false) {
            maybe(ROLE_SETTINGS.assignmentsVisibility, 'Off for at least one role, which is then refused the assignments of other people. A role with "Create and manage assignments" still sees them.', "docs:view-everyones-assignments-and-edit-time-and-expenses-for-others-on");
        }
        if (access.onlyAdminsSeeAllTimeEntries) maybe(ROLE_SETTINGS.timeVisibility, ownOnlyEffect(roles), "docs:their-own-only");
    }
    return {
        role: roleLabel(caller, roles), roles: typeof known === "string" ? known : [...known], admin,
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
