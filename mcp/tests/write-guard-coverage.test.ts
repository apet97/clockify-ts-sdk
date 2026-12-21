import { findOperation } from "@apet97/clockify115-sdk/operations";
import { describe, expect, it } from "vitest";

import { exactOperations } from "../src/exact/catalog.js";
import { TOOL_RISK_BY_NAME } from "../src/tool-risk.js";

/** Curated write tools that call guardSdkWrite with their SDK request (tests/write-guard.test.ts refuses each). */
const CURATED_GUARDED = [
    "clockify_entries_delete", "clockify_entries_log", "clockify_entries_update", "clockify_projects_create", "clockify_projects_update",
    "clockify_timer_start",
];

/** Write tools that run their target's guard: clockify_tools_write calls the target tool itself. */
const DELEGATES = ["clockify_tools_write"];

/**
 * Curated write tools not yet guarded: their arguments are not the operation's input, so guardExactWrite skips them.
 * Give one a mapper to its operation input, then take it off this list.
 */
const NOT_YET_GUARDED = [
    "clockify_apply_plan", "clockify_approvals_resubmit", "clockify_approvals_submit", "clockify_approvals_submit_for_user_with_type",
    "clockify_approvals_submit_with_type", "clockify_approvals_update_state", "clockify_clients_create", "clockify_clients_delete",
    "clockify_clients_update", "clockify_create_work_package", "clockify_custom_fields_create", "clockify_custom_fields_delete",
    "clockify_custom_fields_update", "clockify_demo_cleanup", "clockify_demo_seed", 
    "clockify_entries_mark_invoiced", "clockify_expenses_categories_archive",
    "clockify_expenses_categories_create", "clockify_expenses_categories_delete", "clockify_expenses_categories_update",
    "clockify_expenses_create", "clockify_expenses_delete", "clockify_expenses_update", "clockify_fix_entry", "clockify_groups_add_member",
    "clockify_groups_create", "clockify_groups_delete", "clockify_groups_remove_member", "clockify_groups_update", "clockify_holidays_create",
    "clockify_holidays_delete", "clockify_holidays_update", "clockify_invoice_client_work", "clockify_invoices_create",
    "clockify_invoices_delete", "clockify_invoices_import_time", "clockify_invoices_items_add", "clockify_invoices_items_delete",
    "clockify_invoices_payments_create", "clockify_invoices_payments_delete", "clockify_invoices_update", "clockify_invoices_update_status",
    "clockify_log_work", "clockify_member_profile_update", "clockify_project_custom_fields_remove", "clockify_project_custom_fields_update",
    "clockify_projects_delete", "clockify_projects_estimates_update", "clockify_projects_memberships_update",
    "clockify_projects_set_member_rate", "clockify_projects_templates_mark", "clockify_record_expense",
    "clockify_request_time_off", "clockify_schedule_work", "clockify_scheduling_assignments_create", "clockify_scheduling_assignments_delete",
    "clockify_scheduling_assignments_update", "clockify_scheduling_copy", "clockify_scheduling_publish", "clockify_setup_webhook",
    "clockify_shared_reports_create", "clockify_shared_reports_delete", "clockify_shared_reports_update", "clockify_start_work",
    "clockify_stop_work", "clockify_switch_work", "clockify_tags_create", "clockify_tags_delete", "clockify_tags_update",
    "clockify_tasks_create", "clockify_tasks_delete", "clockify_tasks_set_rate", "clockify_tasks_update",
    "clockify_time_off_balance_assignments_create", "clockify_time_off_balance_assignments_delete",
    "clockify_time_off_balance_assignments_update", "clockify_time_off_balances_update", "clockify_time_off_policies_archive",
    "clockify_time_off_policies_create", "clockify_time_off_policies_update", "clockify_time_off_requests_create_for_user",
    "clockify_time_off_requests_delete", "clockify_time_off_requests_submit", "clockify_time_off_requests_update_status",
    "clockify_timer_stop", "clockify_users_grant_role", "clockify_users_invite", "clockify_users_revoke_role",
    "clockify_users_set_member_rate", "clockify_users_set_status", "clockify_webhooks_create", "clockify_webhooks_delete",
    "clockify_webhooks_update",
];

/** The rule guardExactWrite applies: an exact tool whose operation guardWrite resolves to a write. */
function guarded(name: string): boolean {
    const operation = name.startsWith("clockify_api_") ? findOperation(name) : undefined;
    return operation !== undefined && operation.effect !== "read";
}

describe("MCP write guard coverage", () => {
    const curated = Object.entries(TOOL_RISK_BY_NAME).filter(([, risk]) => risk !== "read").map(([name]) => name);
    const exact = [...exactOperations().values()].filter(({ risk }) => risk !== "read").map(({ name }) => name);

    it("guards every exact write tool", () => {
        expect(exact.length).toBeGreaterThan(0);
        expect(exact.filter((name) => !guarded(name))).toEqual([]);
    });

    it("lists every curated write tool the guard does not cover, and none it covers", () => {
        const unguarded = curated.filter((name) => !guarded(name) && !DELEGATES.includes(name) && !CURATED_GUARDED.includes(name)).sort();
        expect(CURATED_GUARDED.filter((name) => !curated.includes(name))).toEqual([]);
        expect(unguarded).toEqual([...NOT_YET_GUARDED].sort());
    });
});
