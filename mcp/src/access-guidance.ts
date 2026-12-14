import { canPerform, capabilityActions, type Action } from "@apet97/clockify115-sdk/capabilities";
import type { WorkspaceAccess } from "@apet97/clockify115-sdk/workspace-access";

import { accessFacts, ROLE_SETTINGS, switchOn } from "./workspace-diagnostics.js";

/** Tool spellings for operations with a different SDK name. No permissions live here. */
const aliases: Record<string, Action> = {
    audit_log_search: "auditLogReport.search",
    approvals_update_state: "approvals.updateStatus",
    expenses_categories_create: "expenseCategories.create",
    invoices_import_time: "invoiceItems.import",
    invoices_items_add: "invoiceItems.create",
    invoices_items_delete: "invoiceItems.delete",
    invoices_payments_create: "invoicePayments.create",
    invoices_payments_list: "invoicePayments.list",
    invoices_payments_delete: "invoicePayments.delete",
    scheduling_assignments_list: "scheduling.list",
    scheduling_assignments_list_per_project: "scheduling.listPerProject",
    scheduling_assignments_create: "scheduling.createRecurring",
    scheduling_assignments_update: "scheduling.updateRecurring",
    scheduling_assignments_delete: "scheduling.deleteRecurring",
    projects_memberships_update: "projects.updateMemberships",
    projects_estimates_update: "projects.updateEstimate",
    projects_templates_mark: "projects.updateTemplate",
    entries_log: "timeEntries.create", entries_get: "timeEntries.get",
    entries_list: "timeEntries.listForUser", entries_delete: "timeEntries.delete", entries_update: "timeEntries.update",
    timer_start: "timeEntries.create", timer_stop: "timeEntries.updateForUser",
    time_off_balances_update: "balances.update", time_off_balances_list: "balances.listForPolicy",
    time_off_requests_list: "timeOff.list", time_off_requests_submit: "timeOff.submit",
    time_off_requests_create_for_user: "timeOff.submitForUser",
    time_off_requests_update_status: "timeOff.changeTimeOffRequestStatus",
    time_off_requests_delete: "timeOff.withdraw",
};
const operations = new Map(capabilityActions.map(action => [
    "clockify_" + action.replaceAll(".", "_").replace(/[A-Z]/g, code => "_" + code.toLowerCase()), action,
]));
for (const [name, action] of Object.entries(aliases)) operations.set("clockify_" + name, action);

const SETTINGS = "Workspace settings > Roles & permissions";
const WHO = "Ask a workspace owner or admin";
const STATUS = "clockify_status lists the SDK checks for this workspace.";
export const FORBIDDEN_HINT = "Clockify refused this request (HTTP 403). Check your role and workspace. " + STATUS;

export function explainsSwitchedOffFeature(tool: string): boolean {
    return tool === "clockify_projects_set_member_rate" || tool === "clockify_tasks_set_rate";
}

export function hasRecoveryHint(tool: string): boolean {
    return operations.has(tool) || explainsSwitchedOffFeature(tool) ||
        ["clockify_create_work_package", "clockify_invoice_client_work", "clockify_setup_webhook", "clockify_scheduling_capacity",
            "clockify_schedule_work", "clockify_webhooks_delivery_diagnose", "clockify_webhooks_events"].includes(tool) ||
        tool.startsWith("clockify_groups_");
}

export function permissionHint(tool: string, access: WorkspaceAccess | undefined, workspaceId?: string): string | undefined {
    if (!hasRecoveryHint(tool)) return;
    const action = operations.get(tool);
    if (action && workspaceId) {
        // A verified plan exclusion is independent of the caller. A 403 alone
        // cannot establish the actor, the target or the value of a UI switch.
        const result = canPerform(action, accessFacts(access, workspaceId));
        if (result.evidence === "documented") return result.recovery + " " + STATUS;
    }
    return guidance(tool, access) + " " + STATUS;
}

function guidance(tool: string, access: WorkspaceAccess | undefined): string {
    if (explainsSwitchedOffFeature(tool)) {
        return `${WHO} to check "${ROLE_SETTINGS.rates.name}" for the Project manager role (${SETTINGS}) and confirm the project assignment.`;
    }
    if (tool === "clockify_tasks_delete") {
        return "Ask the project's manager or a workspace administrator to delete the task. To close it, clockify_tasks_update sets its status to DONE.";
    }
    if (tool.startsWith("clockify_tasks_")) {
        if (["clockify_tasks_list", "clockify_tasks_get"].includes(tool) && access?.adminOnlyPages.includes("PROJECT")) {
            return `${switchOn(ROLE_SETTINGS.projectsInformation)}. clockify_log_work can also look for tasks included on the project.`;
        }
        if (access?.onlyAdminsCreateTask) return switchOn(ROLE_SETTINGS.createTasks) + ".";
        return "Check the task and your project membership under Projects > the project > Access.";
    }
    if (["clockify_projects_create", "clockify_clients_create", "clockify_create_work_package"].includes(tool)) {
        return switchOn(ROLE_SETTINGS.createProjects) + ".";
    }
    if (tool === "clockify_tags_create") return switchOn(ROLE_SETTINGS.createTags) + ".";
    if (tool.startsWith("clockify_projects_")) return WHO + " to check your project permissions under Projects > the project > Access.";
    if (tool.startsWith("clockify_users_") || tool.startsWith("clockify_groups_")) {
        if (access?.adminOnlyPages.includes("TEAM")) return switchOn(ROLE_SETTINGS.teamInformation) + ".";
        return WHO + " to check team access and the target user or group.";
    }
    if (tool.startsWith("clockify_entries_") || tool.startsWith("clockify_timer_")) {
        if (access?.onlyAdminsSeeAllTimeEntries) {
            return `Check "${ROLE_SETTINGS.timeVisibility.name}" and "Their own only" under ${SETTINGS}. ${WHO} to confirm your access.`;
        }
        const reported = access?.managersEditTeamTime;
        const observed = reported === undefined ? "" : reported ? " is on" : " is off";
        return `"${ROLE_SETTINGS.editOthersTime.name}"${observed} (${SETTINGS}). Check the team manager role and the users they manage. ${WHO} to check the affected period.`;
    }
    if (["clockify_tags_update", "clockify_tags_delete", "clockify_clients_update", "clockify_clients_delete"].includes(tool)) {
        return "Tags and clients have separate create and edit permissions. " + WHO + " to check this change.";
    }
    if (tool === "clockify_expenses_categories_create") {
        return WHO + " to add the expense category. clockify_expenses_categories_list shows existing categories.";
    }
    if (tool.startsWith("clockify_expenses_")) {
        return `Another user's expenses can depend on the team manager assignment. Check "${ROLE_SETTINGS.editOthersTime.name}" under ${SETTINGS}.`;
    }
    if (tool.startsWith("clockify_approvals_")) {
        return `Check "Approve timesheets" or "Approve expenses" under ${SETTINGS}. Confirm the user's team manager or the project's manager if submitted for another user. clockify_approvals_submit submits your own timesheet.`;
    }
    if (tool.startsWith("clockify_time_off_")) {
        return `For time off policies and balances, ask a workspace owner or admin to check the policy. Verify who approves the request in that policy. clockify_request_time_off files your own request.`;
    }
    if (tool.startsWith("clockify_invoice")) return WHO + " to check invoice management access and the workspace plan.";
    if (tool.includes("webhook")) return WHO + " to check webhook access and the workspace limit.";
    if (tool === "clockify_shared_reports_create") {
        return `Check report visibility, recipients and "${ROLE_SETTINGS.rates.name}" under ${SETTINGS}. In the web app, open Reports and check the share icon.`;
    }
    if (tool === "clockify_scheduling_assignments_list_per_project") {
        return `Check "Create and manage assignments" under ${SETTINGS}. clockify_scheduling_assignments_list returns assignments, not these totals.`;
    }
    if (tool.startsWith("clockify_schedul")) {
        if (["clockify_scheduling_assignments_list", "clockify_scheduling_capacity"].includes(tool) &&
            access?.everyoneSeesAssignments === false) {
            return `"${ROLE_SETTINGS.assignmentsVisibility.name}" is off. ${switchOn(ROLE_SETTINGS.assignmentsVisibility)}.`;
        }
        return `Check "View everyone’s assignments" and "Create and manage assignments" under ${SETTINGS}.`;
    }
    return "Check your role, the requested workspace and any required feature.";
}
