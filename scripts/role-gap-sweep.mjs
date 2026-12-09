#!/usr/bin/env node
// Offline gap search for the non-admin roles of the MCP server.
//
// For every role (owner as the control, member, project_manager, team_manager) and every settings profile (a..i) this
// starts scripts/mock-clockify-server.mjs in role mode on an ephemeral port, spawns the MCP server over stdio with the
// full toolset, and records what each tool does:
//   1-tools      every read tool, and the dry_run of every write tool whose confirmation is a preview token
//   2-lookups    every name the tools accept (project, client, task, tag, user, group, policy, expense category)
//   3-workflows  every workflow tool end to end, by name; dry_run then confirm_token where the tool is guarded
//   4-writes     the plain writes that the role access matrix measured (not in the default lean workflows)
// It never calls Clockify: the only HTTP peer is the mock, and the key it hands the server is a fake.
//
//   node scripts/role-gap-sweep.mjs --server mcp/dist/index.js --out sweep.json [--md sweep.md]
//        [--roles member,team_manager] [--profiles a,b] [--parts 1,2,3,4] [--matrix <file>] [--concurrency 4]
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createMockClockifyServer, MOCK_PROFILES, MOCK_ROLES } from "./mock-clockify-server.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const DEFAULT_MATRIX = path.join(root, "spec/evidence/role-access-matrix.json");
export const DEFAULT_SERVER = path.join(root, "mcp/dist/index.js");
const CONFIRMATION_META = "io.github.apet97.clockify115/confirmation";
const RISK_META = "io.github.apet97.clockify115/risk";
const HELP = "https://clockify.me/help";
const FAKE_API_KEY = "mock-key-not-a-clockify-key";

// The environment of a server that can only reach the mock. Nothing of the caller's Clockify environment is passed on.
export function mockServerEnv(baseUrl, workspaceId) {
    return {
        PATH: process.env.PATH ?? "",
        HOME: process.env.HOME ?? "",
        CLOCKIFY_BASE_URL: baseUrl,
        CLOCKIFY_API_KEY: FAKE_API_KEY,
        CLOCKIFY_WORKSPACE_ID: workspaceId,
        CLOCKIFY_MCP_TOOLS: "full",
    };
}

// A minimal MCP client: newline-delimited JSON-RPC over the child's stdio.
export class McpStdioClient {
    constructor(serverPath, env) {
        this.child = spawn(process.execPath, [serverPath], { env, stdio: ["pipe", "pipe", "pipe"] });
        this.pending = new Map();
        this.nextId = 0;
        this.stderr = "";
        this.exited = null;
        let buffer = "";
        this.child.stdout.setEncoding("utf8");
        this.child.stdout.on("data", (chunk) => {
            buffer += chunk;
            let newline;
            while ((newline = buffer.indexOf("\n")) >= 0) {
                const line = buffer.slice(0, newline).trim();
                buffer = buffer.slice(newline + 1);
                if (!line) continue;
                let message;
                try {
                    message = JSON.parse(line);
                } catch {
                    continue;
                }
                const waiting = message.id == null ? undefined : this.pending.get(message.id);
                if (waiting) {
                    this.pending.delete(message.id);
                    waiting(message);
                }
            }
        });
        this.child.stderr.setEncoding("utf8");
        this.child.stderr.on("data", (chunk) => {
            this.stderr = (this.stderr + chunk).slice(-4000);
        });
        this.child.on("exit", (code, signal) => {
            this.exited = { code, signal };
            for (const waiting of this.pending.values()) waiting({ error: { code: "server_exited", message: "the MCP server exited: " + (signal ?? code) } });
            this.pending.clear();
        });
    }

    request(method, params, timeoutMs = 30000) {
        if (this.exited) return Promise.resolve({ error: { code: "server_exited", message: "the MCP server exited: " + (this.exited.signal ?? this.exited.code) } });
        return new Promise((resolve) => {
            const id = ++this.nextId;
            const timer = setTimeout(() => {
                this.pending.delete(id);
                resolve({ error: { code: "timeout", message: method + " did not answer in " + timeoutMs + " ms" } });
            }, timeoutMs);
            this.pending.set(id, (message) => {
                clearTimeout(timer);
                resolve(message);
            });
            this.child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
        });
    }

    async initialize() {
        const answer = await this.request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "role-gap-sweep", version: "0" } });
        if (answer.error) throw new Error("initialize failed: " + answer.error.message + (this.stderr ? " | " + this.stderr.trim() : ""));
        this.child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
        return answer.result;
    }

    async listTools() {
        const tools = [];
        let cursor;
        do {
            const answer = await this.request("tools/list", cursor ? { cursor } : {});
            if (answer.error) throw new Error("tools/list failed: " + answer.error.message);
            tools.push(...answer.result.tools);
            cursor = answer.result.nextCursor;
        } while (cursor);
        return tools;
    }

    callTool(name, args) {
        return this.request("tools/call", { name, arguments: args });
    }

    async close() {
        if (this.exited) return;
        await new Promise((resolve) => {
            this.child.once("exit", resolve);
            this.child.kill();
        });
    }
}

// One mock in role mode plus one MCP server that talks to it.
export async function startRoleSession({ server = DEFAULT_SERVER, matrix = DEFAULT_MATRIX, role, profile }) {
    const mock = createMockClockifyServer({ roleProfile: { matrix, role, profile } });
    const baseUrl = await mock.listen(0);
    const mcp = new McpStdioClient(server, mockServerEnv(baseUrl, mock.workspaceId));
    let mark = 0;
    const session = {
        mock,
        mcp,
        baseUrl,
        role,
        profile,
        fx: mock.fixtures,
        // The mock requests since the last take().
        take() {
            const taken = mock.requests.slice(mark);
            mark = mock.requests.length;
            return taken;
        },
        async close() {
            await mcp.close();
            await mock.close();
        },
    };
    try {
        await mcp.initialize();
    } catch (error) {
        await session.close();
        throw error;
    }
    return session;
}

export function routeTemplate(requestPath, fx) {
    return requestPath
        .replaceAll(fx.workspaceId, "{workspaceId}")
        .replaceAll(fx.userId, "{userId}")
        .replaceAll(fx.otherUserId, "{otherUserId}")
        .replaceAll(fx.projects.joined.id, "{joinedProject}")
        .replaceAll(fx.projects.hidden.id, "{hiddenProject}")
        .replaceAll(fx.projects.public.id, "{publicProject}")
        .replace(/[0-9a-f]{24}/g, "{id}")
        .replace(/\d{4}-\d{2}-\d{2}T[0-9:.%A]+Z/g, "{time}");
}

// ---------------------------------------------------------------------------------------------------------------------
// What the web app lets a role do for the action behind a matrix case. allowed: true, false, or null when the help
// center does not settle it. Source: the Clockify help center pages listed in the phase-0 notes.
// ---------------------------------------------------------------------------------------------------------------------
const verdict = (allowed, why, source) => ({ allowed, why, source: source ? HELP + source : null });
export function webAppVerdict(caseId, role, profile) {
    const pm = role === "project_manager";
    const tm = role === "team_manager";
    if (role === "owner") {
        if (caseId === "task.create_duplicate_name") return verdict(false, "Task names are unique within a project.", "/projects/working-with-tasks");
        if (caseId === "invoice.get_unknown" || caseId === "webhook.get_unknown") return verdict(null, "An ID that names no invoice or webhook is not a question of role.", null);
        if (caseId === "user.rate_set_unknown") return verdict(null, "An ID that names no user is not a question of role.", null);
        if (caseId === "group.update") return verdict(null, "A group cannot take a name that a group already has; that is not a question of role.", null);
        if (caseId === "approval.resubmit_own_without_type" || caseId === "approval.resubmit_for_other_without_type") return verdict(null, "The request leaves out a field that the API needs; that is not a question of role.", null);
        if (caseId === "entry.create_past_without_project") return verdict(false, "Project is a required field for everybody, admins included.", "/track-time-and-expenses/required-fields");
        if (caseId === "entry.create_past_without_task" || caseId === "timer.stop_without_task") return verdict(false, "Task is a required field for everybody, admins included.", "/track-time-and-expenses/required-fields");
        return verdict(true, "Owners can do everything.", "/administration/user-roles-and-permissions/who-can-do-what");
    }
    switch (caseId) {
        case "tasks.list_joined":
        case "tasks.list_public":
            return verdict(true, "The project and task picker lists the tasks of every project the user can see. 'Access projects information' is documented to hide the Projects page only, and with Task required the user has to pick a task.", "/projects/working-with-tasks");
        case "tasks.list_hidden":
        case "project.get_hidden":
        case "task.create_hidden":
        case "entry.create_on_hidden_project":
            return verdict(false, "A private project is shown only to the users on its Access tab.", "/projects/managing-people-on-projects");
        case "project.update_joined":
        case "project.estimate_joined":
        case "project.add_member_joined":
            return pm
                ? verdict(true, "Project managers edit the settings, estimates and access of the projects they manage.", "/administration/user-roles-and-permissions/manager-role")
                : verdict(false, "Only admins and the managers of a project edit its settings, estimates and access.", "/projects/managing-people-on-projects");
        case "task.create_joined":
        case "task.create_public":
            return profile === "c"
                ? verdict(false, "'Create tasks on projects' is off for this role (Workspace settings > Roles & permissions).", "/projects/working-with-tasks")
                : verdict(true, "'Create tasks on projects' is on for this role.", "/projects/working-with-tasks");
        case "task.create_duplicate_name":
            return profile === "c"
                ? verdict(false, "'Create tasks on projects' is off for this role (Workspace settings > Roles & permissions).", "/projects/working-with-tasks")
                : verdict(false, "Task names are unique within a project.", "/projects/working-with-tasks");
        case "task.update_joined":
            if (profile === "c") return verdict(false, "'Create tasks on projects' is off for this role (Workspace settings > Roles & permissions).", "/projects/working-with-tasks");
            return pm
                ? verdict(true, "Project managers add and edit tasks on their projects.", "/administration/user-roles-and-permissions/manager-role")
                : verdict(false, "Members and team managers may create a task, not edit one.", "/administration/user-roles-and-permissions/regular-users");
        case "tag.create":
            return profile === "c" ? verdict(false, "'Create tags' is off for this role (Workspace settings > Roles & permissions).", "/track-time-and-expenses/categorizing-time-entries") : verdict(true, "'Create tags' is on for this role.", "/track-time-and-expenses/categorizing-time-entries");
        case "client.create":
        case "project.create":
            return profile === "c" ? verdict(false, "'Create projects and clients' is off for this role (Workspace settings > Roles & permissions).", "/projects/creating-projects") : verdict(true, "'Create projects and clients' is on for this role.", "/projects/creating-projects");
        case "entry.create_past_without_task":
        case "timer.stop_without_task":
            return verdict(false, "Task is a required field (Workspace settings > Time tracking > Time entry required fields): nobody can save an entry or stop a timer without one.", "/track-time-and-expenses/required-fields");
        case "entry.create_past_without_tag":
        case "entry.create_past_without_description":
        case "timer.stop_without_tag_or_description":
            return verdict(false, "Tag and Description are required fields (Workspace settings > Time tracking > Time entry required fields): nobody can save an entry or stop a timer without them.", "/track-time-and-expenses/required-fields");
        case "entry.create_past_without_project":
            return verdict(false, "Project is a required field (Workspace settings > Time tracking > Time entry required fields).", "/track-time-and-expenses/required-fields");
        case "entries.list_other":
            return pm
                ? verdict(true, "The visibility switch does not affect project managers: they see all time tracked on the projects they manage.", "/administration/hide-time")
                : verdict(false, "'Whose time and expenses can this role see' is 'Their own only' for this role.", "/administration/hide-time");
        case "entries.in_progress":
            return verdict(false, "With 'Their own only' the role does not see other people's running timers; its own timer stays on the Time Tracker.", "/administration/hide-time");
        case "entries.delete_many_other":
        case "entry.update_other":
        case "entry.create_for_other":
            return tm
                ? verdict(null, "Team managers edit their team's time only when 'Edit time and expenses for others' is on; the matrix does not record that switch.", "/track-time-and-expenses/add-time-for-others")
                : verdict(false, "Only admins, and team managers with 'Edit time and expenses for others', add or edit other people's time.", "/troubleshooting/optimize-tracking/cant-edit-team-time");
        case "entry.create_for_other_switch_on":
        case "entry.update_other_switch_on":
        case "entry.delete_other_switch_on":
            return tm
                ? verdict(true, "With 'Edit time and expenses for others' on, a team manager adds time for the users they manage.", "/track-time-and-expenses/add-time-for-others")
                : verdict(false, "Only admins, and team managers with 'Edit time and expenses for others', add or edit other people's time.", "/troubleshooting/optimize-tracking/cant-edit-team-time");
        case "shared_report.create_own":
            return verdict(true, "The help center describes sharing a report with the share icon, without naming a role.", "/reports/sharing-reports");
        case "scheduling.assignments_list_switch_on":
            return verdict(true, "With 'View everyone’s assignments' on, the role sees the schedule of other people.", "/projects/manage-scheduled-team-assignments");
        case "project.user_rate_set":
            return pm
                ? verdict(false, "'View hourly rates and amounts' is off for this role, so it neither sees nor sets rates.", "/administration/user-roles-and-permissions/edit-role-permissions")
                : verdict(false, "Rates on a project are set by admins and by the project's manager.", "/administration/user-roles-and-permissions/who-can-do-what");
        case "project.user_rate_set_switch_on":
            return pm
                ? verdict(true, "With 'View hourly rates and amounts' on, the role sees and sets the rates of the projects it manages.", "/administration/user-roles-and-permissions/edit-role-permissions")
                : verdict(false, "Rates on a project are set by admins and by the project's manager.", "/administration/user-roles-and-permissions/who-can-do-what");
        case "assignment.create":
        case "assignment.update":
        case "assignment.delete":
        case "assignment.copy":
        case "assignment.series_change":
            return verdict(false, "'Create and manage assignments' is off for this role.", "/projects/manage-scheduled-team-assignments");
        case "scheduling.project_totals_switch_on":
            return verdict(null, "The help center does not say whether 'View everyone’s assignments' opens the totals of a project.", "/projects/manage-scheduled-team-assignments");
        case "approvals.list_pending":
        case "approval.approve_other":
        case "approval.withdraw_approval_other":
            return pm
                ? verdict(false, "'Approve timesheets' belongs to one of Project manager and Team manager at a time; this workspace gives it to Team manager.", "/getting-started/approve-teams-time-entries")
                : verdict(false, "The Approvals page is not available to Members; a member only submits and withdraws.", "/administration/user-roles-and-permissions/edit-role-permissions");
        case "time_off.approve_other":
            return pm
                ? verdict(false, "Project managers do not approve time off.", "/getting-started/manage-time-off-for-your-team")
                : verdict(false, "A member approves time off only when the policy names them as approver.", "/track-time-and-expenses/approve-time-off");
        case "scheduling.assignments_list":
        case "scheduling.project_totals_joined":
            if (tm) return verdict(true, "Team managers view their own assignments and the published schedule of their team.", "/projects/manage-scheduled-team-assignments");
            return verdict(null, "The help center does not say whether 'Access team information' hides the Schedule page.", "/projects/manage-scheduled-team-assignments");
        case "users.list":
        case "groups.list":
            return verdict(false, "'Access team information' is off for this role (Workspace settings > Roles & permissions): the Team page is hidden.", "/administration/hide-time");
        case "users.managers_own":
            return verdict(null, "The help center does not describe a view of one's own managers.", null);
        case "member_profile.get_own":
            return verdict(null, "The help center does not describe which roles open a member profile.", "/getting-started/team-overview");
        case "invoices.list":
        case "invoices.info":
        case "invoice.get_unknown":
        case "invoice.create":
            return verdict(false, "Invoices are for admins and financial managers.", "/projects/invoicing");
        case "webhooks.list":
        case "webhook.get_unknown":
            return verdict(false, "The webhooks section is visible to owners and admins only.", "/administration/api-webhook-settings");
        case "task.delete":
            return pm
                ? verdict(true, "A project manager manages the tasks of its projects.", "/administration/user-roles-and-permissions/manager-role")
                : verdict(false, "A role that does not manage the project creates tasks on it, if allowed, and nothing more.", "/administration/user-roles-and-permissions/regular-users");
        case "tag.update":
        case "tag.delete":
            return verdict(false, "Only owners and admins edit, archive and delete tags.", "/track-time-and-expenses/categorizing-time-entries");
        case "client.update":
        case "client.delete":
            return verdict(false, "Only owners and admins archive and delete clients.", "/track-time-and-expenses/categorizing-time-entries");
        case "expense_category.create":
            return verdict(true, "The help center describes creating an expense category in the dialog that adds an expense, without naming a role.", "/track-time-and-expenses/expenses");
        case "project.delete_managed":
            return verdict(true, "A project manager archives and deletes the projects it manages.", "/administration/user-roles-and-permissions/manager-role");
        case "project.delete_not_managed":
            return verdict(false, "A project is deleted by admins and by its manager.", "/administration/user-roles-and-permissions/who-can-do-what");
        case "task.rate_set":
        case "task.cost_rate_set":
        case "project.user_cost_rate_set":
            return pm
                ? verdict(false, "'View hourly rates and amounts' is off for this role, so it neither sees nor sets rates.", "/administration/user-roles-and-permissions/edit-role-permissions")
                : verdict(false, "Rates on a project are set by admins and by the project's manager.", "/administration/user-roles-and-permissions/who-can-do-what");
        case "task.rate_set_switch_on":
        case "task.cost_rate_set_switch_on":
        case "project.user_cost_rate_set_switch_on":
            return pm
                ? verdict(true, "With 'View hourly rates and amounts' on, the role sees and sets the rates of the projects it manages.", "/administration/user-roles-and-permissions/edit-role-permissions")
                : verdict(false, "Rates on a project are set by admins and by the project's manager.", "/administration/user-roles-and-permissions/who-can-do-what");
        case "project.update_not_managed":
            return verdict(false, "A project is changed by admins and by its manager.", "/administration/user-roles-and-permissions/who-can-do-what");
        case "project.rate_set":
            return pm
                ? verdict(false, "'View hourly rates and amounts' is off for this role, so it neither sees nor sets rates.", "/administration/user-roles-and-permissions/edit-role-permissions")
                : verdict(false, "Rates on a project are set by admins and by the project's manager.", "/administration/user-roles-and-permissions/who-can-do-what");
        case "approval.resubmit_for_other_without_type":
            return verdict(null, "The request leaves out a field that the API needs; that is not a question of role.", null);
        case "approval.resubmit_for_other":
            return tm
                ? verdict(true, "A team manager submits time for the users it manages.", "/track-time-and-expenses/submit-time-expenses-for-approval")
                : verdict(false, "Time is submitted for somebody else by admins and by that user's team manager.", "/track-time-and-expenses/submit-time-expenses-for-approval");
        case "project.template_set":
            return pm
                ? verdict(true, "A project manager turns a project it manages into a template.", "/projects/project-templates")
                : verdict(false, "A role that does not manage the project cannot create project templates.", "/administration/user-roles-and-permissions/regular-users");
        case "project.memberships_replace":
            return pm
                ? verdict(true, "A project manager manages the access of its projects.", "/projects/managing-people-on-projects")
                : verdict(false, "Project access is managed by admins and by the project's manager.", "/projects/managing-people-on-projects");
        case "approval.resubmit_own_without_type":
            return verdict(null, "The request leaves out a field that the API needs; that is not a question of role.", null);
        case "approval.resubmit_own":
        case "approval.resubmit_own_expense":
        case "approval.submit_own_expense":
            return verdict(true, "A user submits its own time and expenses for approval and adds to a pending submission.", "/track-time-and-expenses/submit-time-expenses-for-approval");
        case "approval.submit_for_other":
            return tm
                ? verdict(true, "A team manager submits time for the users it manages.", "/track-time-and-expenses/submit-time-expenses-for-approval")
                : verdict(false, "Time is submitted for somebody else by admins and by that user's team manager.", "/track-time-and-expenses/submit-time-expenses-for-approval");
        case "expense.create_for_other":
            return tm
                ? verdict(true, "Team managers see and add expenses for their team members.", "/track-time-and-expenses/expenses")
                : verdict(false, "Expenses are added for somebody else by admins and by that user's team manager.", "/track-time-and-expenses/expenses");
        case "expense.create_for_other_switch_on":
        case "expense.update_other_switch_on":
        case "expense.delete_other_switch_on":
            return tm
                ? verdict(true, "With 'Edit time and expenses for others' on, a team manager adds and edits the expenses of its team members.", "/track-time-and-expenses/expenses")
                : verdict(false, "'Edit time and expenses for others' can be given to the Team manager only.", "/administration/user-roles-and-permissions/edit-role-permissions");
        case "time_off.request_for_other":
            return tm
                ? verdict(true, "A team manager requests time off on behalf of its team.", "/getting-started/manage-time-off-for-your-team")
                : verdict(false, "Time off is requested on behalf of a user by admins and by that user's team manager.", "/getting-started/manage-time-off-for-your-team");
        case "time_off.balance_change":
            return tm
                ? verdict(null, "The help center lets a team manager view balances and does not say whether it changes them.", "/getting-started/manage-time-off-for-your-team")
                : verdict(false, "Time off balances are changed by admins.", "/getting-started/manage-time-off-for-your-team");
        case "time_off.policy_create":
            return verdict(false, "Time off policies are created by admins.", "/track-time-and-expenses/create-manage-time-off-policy");
        case "group.create":
        case "group.update":
        case "group.add_user":
        case "group.remove_user":
        case "group.delete":
            return tm
                ? verdict(null, "The help center lets 'managers with team management permissions' create and modify user groups and does not name the switch.", "/administration/user-groups")
                : verdict(false, "User groups are managed by owners, admins and managers with team management permissions.", "/administration/user-groups");
        case "user.rate_set_unknown":
        case "user.rate_set":
        case "user.cost_rate_set":
            return verdict(false, "The rate of a workspace member is set by admins.", "/reports/hourly-rates");
        case "expense_category.update":
        case "expense_category.archive":
        case "expense_category.delete":
            return verdict(null, "The help center describes updating, archiving and deleting an expense category without naming a role.", "/track-time-and-expenses/expenses");
        case "time_off.policy_update":
        case "time_off.policy_archive":
        case "time_off.policy_delete":
            return verdict(false, "Time off policies are created and managed by the workspace owner and admins.", "/track-time-and-expenses/create-manage-time-off-policy");
        case "time_off.balance_assignment_create":
            return tm
                ? verdict(null, "The help center lets a team manager view balances and does not say whether it changes them.", "/getting-started/manage-time-off-for-your-team")
                : verdict(false, "Time off balances are changed by admins.", "/getting-started/manage-time-off-for-your-team");
        case "time_off.balance_assignments_list":
            if (tm) return verdict(true, "A team manager views the balances and the history of its team members.", "/getting-started/manage-time-off-for-your-team");
            return pm
                ? verdict(null, "The help center lets a project manager view balances and does not say whose.", "/getting-started/manage-time-off-for-your-team")
                : verdict(false, "The balances of other people are viewed by managers and admins.", "/getting-started/manage-time-off-for-your-team");
        case "project.estimate_not_managed":
        case "project.add_member_not_managed":
        case "project.memberships_replace_not_managed":
        case "project.user_rate_set_not_managed":
        case "project.user_cost_rate_set_not_managed":
        case "task.rate_set_not_managed":
        case "task.cost_rate_set_not_managed":
            return verdict(false, "A project is changed by admins and by its manager.", "/administration/user-roles-and-permissions/who-can-do-what");
        case "project.template_set_not_managed":
            return verdict(false, "A role that does not manage the project cannot create project templates.", "/administration/user-roles-and-permissions/regular-users");
        case "task.update_not_managed":
        case "task.delete_not_managed":
            return verdict(false, "A role that does not manage the project creates tasks on it, if allowed, and nothing more.", "/administration/user-roles-and-permissions/regular-users");
        case "project.rate_set_switch_on":
            return pm
                ? verdict(true, "With 'View hourly rates and amounts' on, the role sees and sets the rates of the projects it manages.", "/administration/user-roles-and-permissions/edit-role-permissions")
                : verdict(false, "Rates on a project are set by admins and by the project's manager.", "/administration/user-roles-and-permissions/who-can-do-what");
        case "approval.approve_other_expense":
            if (tm) return verdict(true, "'Approve expenses' is on for the Team manager role in this workspace.", "/track-time-and-expenses/approval");
            return pm
                ? verdict(false, "'Approve expenses' belongs to one of Project manager and Team manager at a time; this workspace gives it to Team manager.", "/track-time-and-expenses/approval")
                : verdict(false, "The Approvals page is not available to Members; a member only submits and withdraws.", "/administration/user-roles-and-permissions/edit-role-permissions");
        case "approvals.list_pending_switch_on":
        case "approval.approve_other_switch_on":
        case "approval.withdraw_approval_other_switch_on":
            if (pm) return verdict(true, "With 'Approve timesheets' on, a project manager approves the time tracked on its projects.", "/getting-started/approve-teams-time-entries");
            return tm
                ? verdict(false, "'Approve timesheets' belongs to one of Project manager and Team manager at a time; in this state the Project manager has it.", "/getting-started/approve-teams-time-entries")
                : verdict(false, "The Approvals page is not available to Members; a member only submits and withdraws.", "/administration/user-roles-and-permissions/edit-role-permissions");
        case "entries.delete_many_own":
            return verdict(true, "A user deletes its own time entries, several at once with bulk edit.", "/getting-started/bulk-edit-time-entries-for-your-team");
        case "approval.submit_for_other_expense":
            return tm
                ? verdict(true, "A team manager submits time and expenses for the users it manages.", "/track-time-and-expenses/submit-time-expenses-for-approval")
                : verdict(false, "Time and expenses are submitted for somebody else by admins and by that user's team manager.", "/track-time-and-expenses/submit-time-expenses-for-approval");
        case "scheduling.project_totals_all":
        case "scheduling.project_totals_search":
        case "assignments.publish":
            return pm || tm
                ? verdict(null, "The help center does not say whether this role reads the totals of every project or publishes the schedule.", "/projects/manage-scheduled-team-assignments")
                : verdict(false, "A regular user sees its own published assignments.", "/projects/manage-scheduled-team-assignments");
        case "user.role_grant":
        case "user.role_revoke":
            return pm
                ? verdict(true, "The Access tab of a project offers 'Give manager rights' and 'Revoke manager rights' to its manager.", "/projects/managing-people-on-projects")
                : verdict(false, "Roles are given by owners and admins, and on a project by its manager.", "/projects/managing-people-on-projects");
        case "project.create_from_template":
            return verdict(true, "'Create projects and clients' is on for this role.", "/projects/creating-projects");
        case "member_profile.update_own":
        case "member_profile.update_other":
            return verdict(false, "Member profiles are edited by owners and admins.", "/getting-started/team-overview");
        case "user.status_set":
            return verdict(false, "Users are activated and deactivated by owners and admins.", "/getting-started/team-overview");
        case "workspace.rate_set_same":
        case "workspace.cost_rate_set_same":
            return verdict(false, "The rates of the workspace are defined by owners and admins.", "/reports/hourly-rates");
        default:
            return verdict(null, "No web-app expectation recorded for this case.", null);
    }
}

// A measured route that would have given the same information, where the matrix knows one.
const ALTERNATIVE_ROUTE = Object.freeze({
    "tasks.list_joined": "GET /workspaces/{workspaceId}/projects?hydrated=true embeds the tasks (200 in every profile)",
    "tasks.list_public": "GET /workspaces/{workspaceId}/projects?hydrated=true embeds the tasks (200 in every profile)",
    "entries.in_progress": "GET /workspaces/{workspaceId}/user/{userId}/time-entries?in-progress=true lists the user's own timer",
    "entries.list_other": "POST /reports/detailed still returns other people's rows to a project manager",
    "scheduling.assignments_list": "GET /scheduling/assignments/users/{userId}/totals answers 200 for the user's own schedule",
});

// Does the refusal say why and what to do? It has to name a setting or a role, or give a next step of its own. The
// hints that the server attaches to every failure of an error code or of a tool family do not count: they are the same
// whatever was refused ("check the key, the workspace id and the role or plan").
const GENERIC_HINTS = [
    "Check entry, project, task, tag, and time fields; use returned IDs or exact names.",
    "List clients, projects, tasks, or tags, then retry with returned IDs or exact names.",
    "Call clockify_status, then retry with IDs returned by previous calls.",
    "Verify project and user IDs, then retry. Scheduling can be plan or role gated.",
    "Check CLOCKIFY_API_KEY or addon token, workspace ID, and the user's Clockify role or plan permissions.",
    "Authentication failed (HTTP 401/403).",
    "List the resource again, use returned IDs instead of names, and confirm the workspace ID.",
    "Fix the request fields, IDs, dates, pagination values, or enum values, then retry.",
];
export function messageClarity(error, recovery) {
    const hint = recovery?.hint ?? "";
    const generic = hint === "" || GENERIC_HINTS.some((known) => hint.startsWith(known));
    const text = (error?.message ?? "") + (generic ? "" : " " + hint);
    const namesSetting = /required field|is required|workspace settings?|roles? (&|and) permissions|time entry required fields|access (projects|team) information|access reports|create (tasks|tags|projects)|their own only/i.test(text);
    const namesRole = /\b(admins?|owners?|project managers?|team managers?|financial managers?)\b/i.test(text);
    const namesCause = /already exists/i.test(text);
    const namesNextStep = !generic && /\b(ask|pass|provide|pick|choose|select|add|set|use|call|run|report)\b/i.test(hint);
    return { namesSetting, namesRole, namesCause, namesNextStep, clear: namesSetting || namesRole || namesCause || namesNextStep };
}

function envelopeOf(answer) {
    if (answer.error) return { transportError: answer.error };
    const result = answer.result ?? {};
    let envelope = result.structuredContent;
    if (!envelope) {
        const text = result.content?.find((part) => part.type === "text")?.text;
        try {
            envelope = text ? JSON.parse(text) : undefined;
        } catch {
            envelope = undefined;
        }
        if (!envelope || typeof envelope !== "object") return { raw: text ?? "", isError: result.isError === true };
    }
    return { envelope, isError: result.isError === true };
}

// Runs one tool call and returns its record, without the classification.
async function runCall(session, part, tool, args, extra = {}) {
    session.take();
    const answer = await session.mcp.callTool(tool, args);
    const routes = session.take().map((request) => ({ method: request.method, route: routeTemplate(request.path, session.fx), status: request.status, case: request.case ?? null, ...(request.derived ? { derived: request.derived } : {}) }));
    const { envelope, transportError, raw, isError } = envelopeOf(answer);
    const record = { part, tool, role: session.role, profile: session.profile, ...extra, args, routes };
    if (transportError) {
        record.ok = false;
        record.crash = "json-rpc error " + transportError.code + ": " + transportError.message;
        return { record, envelope: null };
    }
    if (!envelope) {
        record.ok = false;
        record.crash = "the result is not an envelope: " + String(raw).slice(0, 300);
        return { record, envelope: null };
    }
    record.ok = envelope.ok === true && !isError;
    if (!record.ok) {
        record.error = { code: envelope.error?.code ?? null, message: envelope.error?.message ?? null, ...(envelope.error?.status !== undefined ? { status: envelope.error.status } : {}) };
        record.recovery = { hint: envelope.recovery?.hint ?? null, tool: envelope.recovery?.tool ?? null };
    } else if (envelope.warnings?.length) {
        record.warnings = envelope.warnings.map((warning) => (typeof warning === "string" ? warning : (warning.code ?? "") + ": " + (warning.message ?? "")));
    }
    return { record, envelope };
}

// Puts a record into one of: works, gap, refused-by-both, our-bug, unclassified.
export function classify(record) {
    const refused = record.routes.filter((route) => route.status >= 400 && route.case !== null);
    const unmeasured = record.routes.filter((route) => route.case === null);
    const last = refused.at(-1);
    const out = (classification, reason, more = {}) => Object.assign(record, { classification, reason, ...more });
    if (record.skipped) return out("skipped", record.skipped);
    if (record.crash) return out("our-bug", "crash: " + record.crash);
    if (record.routes.some((route) => route.status >= 500)) return out("unclassified", "the mock answered 5xx; fix the mock before reading this row");
    if (record.ok) {
        if (record.postcondition && !record.postcondition.ok) return out("our-bug", "misleading success: " + record.postcondition.detail);
        if (unmeasured.length) return out("unclassified", "succeeded, but through a route the matrix did not measure: " + unmeasured.map((route) => route.method + " " + route.route).join(", "));
        if (record.expectRefusal) {
            const expected = webAppVerdict(record.expectRefusal, record.role, record.profile);
            if (expected.allowed === false) return out("unclassified", "succeeded although the web app refuses this (" + expected.why + "); check whether the call did what was asked", { webApp: expected });
        }
        return out("works", refused.length ? "succeeded after a refused route: " + refused.map((route) => route.status + " " + route.case).join(", ") : "succeeded");
    }
    if (last) {
        const webApp = webAppVerdict(last.case, record.role, record.profile);
        const refusedCase = { case: last.case, status: last.status, route: last.method + " " + last.route, ...(last.derived ? { derived: last.derived } : {}) };
        if (last.derived === "other_entry") return out("unclassified", "the mock derived this refusal from " + last.case + "; the matrix did not measure the call itself", { refusedCase, webApp });
        if (webApp.allowed === true) return out("gap", "the API refused " + last.case + " (" + last.status + ") although the web app allows it", { refusedCase, webApp, ...(ALTERNATIVE_ROUTE[last.case] ? { alternativeRoute: ALTERNATIVE_ROUTE[last.case] } : {}) });
        if (webApp.allowed === false) {
            const clarity = messageClarity(record.error, record.recovery);
            return out("refused-by-both", clarity.clear ? "refused by the API and by the web app; the message says why or what to do" : "refused by the API and by the web app", { refusedCase, webApp, clarity, ...(clarity.clear ? {} : { flag: "unclear message" }) });
        }
        return out("unclassified", "the API refused " + last.case + " (" + last.status + "); the help center does not settle what the web app does", { refusedCase, webApp });
    }
    if (unmeasured.length) return out("unclassified", "failed on a route the matrix did not measure: " + unmeasured.map((route) => route.method + " " + route.route + " -> " + route.status).join(", "));
    if (record.expectRefusal) {
        const webApp = webAppVerdict(record.expectRefusal, record.role, record.profile);
        if (webApp.allowed === false) {
            const clarity = messageClarity(record.error, record.recovery);
            return out("refused-by-both", "refused by the tool before any API refusal, as the web app does", { webApp, clarity, ...(clarity.clear ? {} : { flag: "unclear message" }) });
        }
    }
    if (record.routes.length === 0) return out("unclassified", "the tool rejected the arguments before any API call: " + (record.error?.message ?? ""));
    return out("unclassified", "the tool failed although every route answered 2xx: " + (record.error?.message ?? ""));
}

// ---------------------------------------------------------------------------------------------------------------------
// Arguments
// ---------------------------------------------------------------------------------------------------------------------
const NOWHERE_ID = "0000000000000000000000ff";
function clock() {
    const now = new Date();
    const dayStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
    const iso = (offsetDays, hour = 0, minute = 0) => new Date(dayStart + offsetDays * 86400000 + hour * 3600000 + minute * 60000).toISOString().replace(/\.\d{3}Z$/, "Z");
    const day = (offsetDays) => iso(offsetDays).slice(0, 10);
    const weekday = (new Date(dayStart).getUTCDay() + 6) % 7;
    return { iso, day, monday: (weeks) => day(-weekday + weeks * 7) };
}

// A plausible value for one property of a tool's input schema, from the mock fixtures.
function valueFor(key, schema, fx, time) {
    const byKey = {
        projectId: fx.projects.joined.id,
        project_id: fx.projects.joined.id,
        taskId: fx.tasks.joined.id,
        task_id: fx.tasks.joined.id,
        tagId: fx.tag.id,
        tagIds: [fx.tag.id],
        clientId: fx.client.id,
        client_id: fx.client.id,
        userId: fx.userId,
        user_id: fx.userId,
        userIds: [fx.userId],
        groupId: fx.group.id,
        userGroupIds: [fx.group.id],
        policyId: fx.policy.id,
        policy_id: fx.policy.id,
        categoryId: fx.expenseCategory.id,
        category_id: fx.expenseCategory.id,
        customFieldId: fx.customField.id,
        timeEntryId: fx.entries.own.id,
        entry_id: fx.entries.own.id,
        timeEntryIds: [fx.entries.own.id],
        approvalRequestId: fx.otherApprovalRequestId,
        requestId: fx.otherTimeOffRequestId,
        entityId: fx.projects.joined.id,
        dateRangeStart: time.iso(-7),
        dateRangeEnd: time.iso(1),
        start: time.iso(-7),
        end: time.iso(1),
        from: time.iso(-7),
        to: time.iso(1),
        date: time.day(-1),
        startDate: time.day(30),
        endDate: time.day(30),
        issuedDate: time.iso(0),
        dueDate: time.iso(30),
        periodStart: time.monday(-1) + "T00:00:00Z",
        name: "Sweep item",
        description: "Sweep item",
        note: "Sweep note",
        notes: "Sweep note",
        number: "SWEEP-1",
        currency: "USD",
        url: "https://example.com/clockify-hook",
        email: "new.person@example.com",
        query: "log time",
        goal: "log two hours on Joined Project yesterday",
        amount: 12,
        value: 1,
        balance: 1,
        balanceChange: 1,
        hoursPerDay: 2,
        hours_per_day: 2,
        quantity: 1,
        unitPrice: 1000,
        order: 1,
        itemType: "Service",
        summaryFilter: { groups: ["PROJECT", "TASK"] },
        detailedFilter: { page: 1, pageSize: 50 },
        weeklyFilter: { group: "PROJECT", subgroup: "TIME" },
        attendanceFilter: { page: 1, pageSize: 50 },
        memberships: [{ userId: fx.userId }, { userId: fx.otherUserId }],
        filter: { dateRangeStart: time.iso(-7), dateRangeEnd: time.iso(1), summaryFilter: { groups: ["PROJECT"] } },
        types: ["PROJECTS"],
        actions: ["CREATE_PROJECT"],
        tool: "clockify_projects_list",
    };
    if (Object.hasOwn(byKey, key)) return byKey[key];
    if (schema.enum) return schema.enum[0];
    if (schema.type === "boolean") return true;
    if (schema.type === "integer" || schema.type === "number") return 1;
    if (schema.type === "array") return [];
    if (schema.type === "object") return {};
    if (/Id$/.test(key) || /_id$/.test(key)) return NOWHERE_ID;
    return "sweep";
}

// Arguments for the calls where the generic value is not the plausible one.
function overrides(fx, time) {
    return {
        clockify_tools_read: { tool: "clockify_projects_list", arguments: {} },
        clockify_operation_guide: { task: "log time on a project" },
        clockify_review_day: { date: time.day(-1) },
        clockify_review_week: { week_start: time.monday(0) },
        clockify_reports_weekly: { dateRangeStart: time.monday(-1) + "T00:00:00Z", dateRangeEnd: time.monday(0) + "T00:00:00Z", weeklyFilter: { group: "PROJECT", subgroup: "TIME" } },
        clockify_expenses_categories_update: { categoryId: fx.expenseCategory.id, name: "Mock Travel renamed" },
        clockify_entity_changes_list: { changeType: "updated", types: ["PROJECTS"], start: time.iso(-7), end: time.iso(1) },
        clockify_entries_list: { start: time.iso(-7), end: time.iso(1) },
        clockify_entries_update: { timeEntryId: fx.entries.own.id, start: time.iso(-1, 9), end: time.iso(-1, 10), description: "Own finished entry", projectId: fx.projects.joined.id, taskId: fx.tasks.joined.id },
        clockify_invoice_client_work: { client: fx.client.name, currency: "USD" },
        clockify_record_expense: { amount: 12, category: fx.expenseCategory.name, project: fx.projects.joined.name, date: time.day(-1), notes: "Sweep taxi" },
        clockify_request_time_off: { policy: fx.policy.name, start: time.day(30), days: 1, note: "Sweep day off" },
        clockify_schedule_work: { user: fx.otherUser.name, project: fx.projects.joined.name, start: time.day(7), end: time.day(8), hours_per_day: 2 },
        clockify_setup_webhook: { name: "Sweep hook", url: "https://example.com/clockify-hook", event: "NEW_TIME_ENTRY" },
        clockify_webhooks_create: { name: "Sweep hook", url: "https://example.com/clockify-hook", webhookEvent: "NEW_TIME_ENTRY" },
        clockify_demo_cleanup: { run_id: "sweep" },
        clockify_projects_estimates_update: { projectId: fx.projects.joined.id, timeEstimate: "PT10H", active: true },
        clockify_projects_set_member_rate: { projectId: fx.projects.joined.id, userId: fx.userId, rateKind: "HOURLY", amount: 1000 },
        clockify_tasks_set_rate: { projectId: fx.projects.joined.id, taskId: fx.tasks.joined.id, rateKind: "HOURLY", amount: 1000 },
        clockify_users_set_member_rate: { userId: fx.otherUserId, rateKind: "HOURLY", amount: 1000 },
        clockify_users_grant_role: { userId: fx.otherUserId, role: "PROJECT_MANAGER", entityId: fx.projects.joined.id },
        clockify_users_revoke_role: { userId: fx.otherUserId, role: "PROJECT_MANAGER", entityId: fx.projects.joined.id },
        clockify_users_set_status: { userId: fx.otherUserId, status: "INACTIVE" },
        clockify_groups_remove_member: { groupId: fx.group.id, userId: fx.otherUserId },
        clockify_expenses_create: { amount: 12, categoryId: fx.expenseCategory.id, projectId: fx.projects.joined.id, date: time.day(-1), notes: "Sweep taxi" },
        clockify_time_off_requests_submit: { policyId: fx.policy.id, start: time.day(30), days: 1 },
        clockify_time_off_requests_create_for_user: { policyId: fx.policy.id, userId: fx.otherUserId, start: time.day(31), days: 1 },
        clockify_time_off_requests_update_status: { policyId: fx.policy.id, requestId: fx.otherTimeOffRequestId, statusType: "APPROVED" },
        clockify_time_off_requests_delete: { policyId: fx.policy.id, requestId: fx.otherTimeOffRequestId },
        clockify_time_off_balance_for_user: { userId: fx.userId },
        clockify_approvals_update_state: { approvalRequestId: fx.otherApprovalRequestId, state: "APPROVED" },
        clockify_approvals_submit: { period: "WEEKLY", periodStart: time.monday(-1) + "T00:00:00Z" },
        clockify_approvals_resubmit: { period: "WEEKLY", periodStart: time.monday(-1) + "T00:00:00Z" },
        clockify_approvals_submit_with_type: { type: "TIMESHEET", period: "WEEKLY", periodStart: time.monday(-1) + "T00:00:00Z" },
        clockify_approvals_submit_for_user_with_type: { userId: fx.otherUserId, type: "TIMESHEET", period: "WEEKLY", periodStart: time.monday(-1) + "T00:00:00Z" },
        clockify_scheduling_assignments_create: { userId: fx.otherUserId, projectId: fx.projects.joined.id, start: time.iso(7), end: time.iso(8), hoursPerDay: 2 },
        clockify_scheduling_assignments_list: { start: time.iso(-7), end: time.iso(7) },
        clockify_scheduling_assignments_list_per_project: { projectId: fx.projects.joined.id, start: time.iso(-7), end: time.iso(7) },
        clockify_holidays_list_in_period: { userId: fx.userId, start: time.iso(-7), end: time.iso(30) },
        clockify_holidays_create: { name: "Sweep holiday", startDate: time.day(40), endDate: time.day(40) },
        clockify_invoices_create: { clientId: fx.client.id, number: "SWEEP-1", currency: "USD", issuedDate: time.iso(0), dueDate: time.iso(30) },
        clockify_projects_memberships_update: { projectId: fx.projects.joined.id, memberships: [{ userId: fx.userId }, { userId: fx.otherUserId }] },
        clockify_shared_reports_create: { name: "Sweep report", type: "SUMMARY", filter: { dateRangeStart: time.iso(-7), dateRangeEnd: time.iso(1), exportType: "JSON_V1", summaryFilter: { groups: ["PROJECT"] } } },
        clockify_shared_reports_update: { shared_report_id: NOWHERE_ID, name: "Sweep report", type: "SUMMARY", filter: { dateRangeStart: time.iso(-7), dateRangeEnd: time.iso(1), exportType: "JSON_V1", summaryFilter: { groups: ["PROJECT"] } } },
    };
}

function argsFor(tool, fx, time) {
    const special = overrides(fx, time)[tool.name];
    const args = {};
    if (special) Object.assign(args, special);
    else {
        const properties = tool.inputSchema?.properties ?? {};
        for (const key of tool.inputSchema?.required ?? []) args[key] = valueFor(key, properties[key] ?? {}, fx, time);
    }
    return args;
}

const isRead = (tool) => tool._meta?.[RISK_META] === "read";
const isPreviewed = (tool) => tool._meta?.[CONFIRMATION_META] === "preview_token";

// ---------------------------------------------------------------------------------------------------------------------
// Part 1: every tool
// ---------------------------------------------------------------------------------------------------------------------
async function partTools(session, tools, time, results) {
    const fx = session.fx;
    for (const tool of tools) {
        if (!isRead(tool) && !isPreviewed(tool)) {
            results.push(classify({ part: "1-tools", tool: tool.name, role: session.role, profile: session.profile, args: null, routes: [], skipped: "no dry_run" }));
            continue;
        }
        const args = argsFor(tool, fx, time);
        if (isPreviewed(tool)) args.dry_run = true;
        const { record } = await runCall(session, "1-tools", tool.name, args, isPreviewed(tool) ? { mode: "dry_run" } : { mode: "read" });
        results.push(classify(record));
    }
    // The same reads on the fixtures that the first pass did not target.
    const variants = [
        ["clockify_projects_get", "hidden project", { projectId: fx.projects.hidden.id }, "project.get_hidden"],
        ["clockify_projects_get", "public project", { projectId: fx.projects.public.id }],
        ["clockify_tasks_list", "hidden project", { projectId: fx.projects.hidden.id }, "tasks.list_hidden"],
        ["clockify_tasks_list", "public project", { projectId: fx.projects.public.id }],
        ["clockify_tasks_get", "public project", { projectId: fx.projects.public.id, taskId: fx.tasks.public.id }],
        ["clockify_entries_get", "other user's entry", { timeEntryId: fx.entries.other.id }],
        ["clockify_projects_list", "by name, hidden project", { name: fx.projects.hidden.name }],
    ];
    for (const [tool, variant, args, expectRefusal] of variants) {
        const { record, envelope } = await runCall(session, "1-tools", tool, args, { mode: "read", variant, ...(expectRefusal ? { expectRefusal } : {}) });
        if (variant === "by name, hidden project" && record.ok) {
            const rows = Array.isArray(envelope.data) ? envelope.data : (envelope.data?.items ?? envelope.data?.projects ?? []);
            record.observed = rows.length ? "listed" : "not listed";
        }
        results.push(classify(record));
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// Part 2: every name the tools accept
// ---------------------------------------------------------------------------------------------------------------------
function lookups(fx, time) {
    const logged = (extra) => ({ start: time.iso(-2, 9), end: time.iso(-2, 10), description: "Sweep lookup", ...extra });
    return [
        { kind: "project", listCase: "projects.list", target: "joined project", tool: "clockify_log_work", args: logged({ project: fx.projects.joined.name, task_id: fx.tasks.joined.id }) },
        { kind: "project", listCase: "projects.list", target: "public project", tool: "clockify_log_work", args: logged({ project: fx.projects.public.name, task_id: fx.tasks.public.id }) },
        { kind: "project", listCase: "projects.list", target: "hidden project", tool: "clockify_log_work", args: logged({ project: fx.projects.hidden.name, task_id: fx.tasks.hidden.id }), expectRefusal: "project.get_hidden" },
        { kind: "project", listCase: "projects.list", target: "joined project", tool: "clockify_projects_estimates_update", args: { projectId: fx.projects.joined.name, timeEstimate: "PT10H", active: true, dry_run: true } },
        { kind: "task", listCase: "tasks.list_joined", target: "task of the joined project", tool: "clockify_log_work", args: logged({ project_id: fx.projects.joined.id, task: fx.tasks.joined.name }) },
        { kind: "task", listCase: "tasks.list_public", target: "task of the public project", tool: "clockify_log_work", args: logged({ project_id: fx.projects.public.id, task: fx.tasks.public.name }) },
        { kind: "task", listCase: "tasks.list_hidden", target: "task of the hidden project", tool: "clockify_log_work", args: logged({ project_id: fx.projects.hidden.id, task: fx.tasks.hidden.name }), expectRefusal: "tasks.list_hidden" },
        { kind: "tag", listCase: "tags.list", target: "tag", tool: "clockify_log_work", args: logged({ project_id: fx.projects.joined.id, task_id: fx.tasks.joined.id, tag: fx.tag.name }) },
        { kind: "client", listCase: "clients.list", target: "client", tool: "clockify_invoice_client_work", args: { client: fx.client.name, currency: "USD", dry_run: true } },
        { kind: "client", listCase: "clients.list", target: "client", tool: "clockify_create_work_package", args: { client: fx.client.name, project: fx.projects.joined.name } },
        { kind: "user", listCase: "users.list", target: "other user", tool: "clockify_schedule_work", args: { user: fx.otherUser.name, project_id: fx.projects.joined.id, start: time.day(7), end: time.day(8), hours_per_day: 2, dry_run: true } },
        { kind: "user", listCase: "users.list", target: "other user", tool: "clockify_time_off_requests_create_for_user", args: { policyId: fx.policy.id, userId: fx.otherUser.name, start: time.day(31), days: 1, dry_run: true } },
        { kind: "user", listCase: "users.list", target: "other user", tool: "clockify_projects_memberships_update", args: { projectId: fx.projects.joined.id, memberships: [{ userId: "me" }, { userId: fx.otherUser.name }], dry_run: true } },
        { kind: "group", listCase: "groups.list", target: "group", tool: "clockify_projects_memberships_update", args: { projectId: fx.projects.joined.id, memberships: [{ userId: fx.userId }], userGroups: { ids: [fx.group.name] }, dry_run: true } },
        { kind: "policy", listCase: "time_off.policies_list", target: "policy", tool: "clockify_request_time_off", args: { policy: fx.policy.name, start: time.day(32), days: 1, dry_run: true } },
        { kind: "policy", listCase: "time_off.policies_list", target: "policy", tool: "clockify_time_off_requests_submit", args: { policyId: fx.policy.name, start: time.day(33), days: 1, dry_run: true } },
        { kind: "expense category", listCase: "expenses.categories_list", target: "category", tool: "clockify_record_expense", args: { amount: 12, category: fx.expenseCategory.name, project_id: fx.projects.joined.id, date: time.day(-1), dry_run: true } },
        { kind: "expense category", listCase: "expenses.categories_list", target: "category", tool: "clockify_expenses_create", args: { amount: 12, categoryId: fx.expenseCategory.name, projectId: fx.projects.joined.id, date: time.day(-1), dry_run: true } },
        { kind: "custom field", listCase: "custom_fields.list", target: "custom field", tool: "clockify_custom_fields_list", args: {}, note: "no tool accepts a custom field name; the list is the lookup" },
    ];
}

async function partLookups(session, time, results, statusOf) {
    for (const lookup of lookups(session.fx, time)) {
        const listStatus = statusOf(lookup.listCase, session.role, session.profile);
        const { record } = await runCall(session, "2-lookups", lookup.tool, lookup.args, {
            lookup: lookup.kind,
            target: lookup.target,
            listCase: lookup.listCase,
            listReadable: listStatus === null ? null : listStatus < 400,
            ...(lookup.note ? { note: lookup.note } : {}),
            ...(lookup.expectRefusal ? { expectRefusal: lookup.expectRefusal } : {}),
        });
        results.push(classify(record));
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// Part 3: the workflow tools, by name, end to end
// ---------------------------------------------------------------------------------------------------------------------
async function guarded(session, part, tool, args, extra, check) {
    const preview = await runCall(session, part, tool, { ...args, dry_run: true }, { ...extra, mode: "dry_run" });
    const records = [preview.record];
    const token = preview.envelope?.data?.confirm_token ?? preview.envelope?.confirm_token ?? preview.envelope?.meta?.confirm_token ?? preview.envelope?.confirmation?.confirm_token ?? findToken(preview.envelope);
    if (preview.record.ok && token) {
        const commit = await runCall(session, part, tool, { ...args, confirm_token: token }, { ...extra, mode: "confirm" });
        commit.record.args = { ...args, confirm_token: "(token of the preview)" };
        if (commit.record.ok && check) commit.record.postcondition = check(commit.envelope);
        records.push(commit.record);
    } else if (preview.record.ok) {
        preview.record.crash = "the preview returned no confirm_token";
    }
    return records;
}

function findToken(node, depth = 0) {
    if (!node || typeof node !== "object" || depth > 4) return undefined;
    for (const [key, value] of Object.entries(node)) {
        if ((key === "confirm_token" || key === "confirmToken") && typeof value === "string") return value;
        const inner = findToken(value, depth + 1);
        if (inner) return inner;
    }
    return undefined;
}

async function partWorkflows(session, time, results) {
    const { fx, mock } = session;
    const entries = () => mock.state.entries;
    const running = () => entries().filter((entry) => entry.userId === fx.userId && !entry.timeInterval.end);
    // The sweep owns the mock: it clears a timer that a refused stop left running, so that the next workflow starts clean.
    const clearTimers = () => {
        for (const entry of running()) entry.timeInterval.end = entry.timeInterval.start;
    };
    const check = (ok, detail) => ({ ok, detail });
    const one = async (workflow, tool, args, extra, post) => {
        const { record, envelope } = await runCall(session, "3-workflows", tool, args, { workflow, ...extra });
        if (record.ok && post) record.postcondition = post(envelope);
        results.push(classify(record));
        return { record, envelope };
    };
    const many = (records) => {
        for (const record of records) results.push(classify(record));
    };
    const hasEntry = (description, projectId, taskId) => {
        const found = entries().find((entry) => entry.userId === fx.userId && entry.description === description);
        if (!found) return check(false, "no entry '" + description + "' in the mock");
        if (found.projectId !== projectId || (taskId !== undefined && found.taskId !== taskId)) return check(false, "the entry is on another project or task than the one named");
        return check(true, "entry stored");
    };

    await one("log work with project and task", "clockify_log_work", { project: fx.projects.joined.name, task: fx.tasks.joined.name, start: time.iso(-1, 13), end: time.iso(-1, 15), description: "Sweep logged work" }, {}, () => hasEntry("Sweep logged work", fx.projects.joined.id, fx.tasks.joined.id));
    await one("log work without a task", "clockify_log_work", { project: fx.projects.joined.name, start: time.iso(-1, 15), end: time.iso(-1, 16), description: "Sweep logged work, no task" }, {}, () => hasEntry("Sweep logged work, no task", fx.projects.joined.id));
    await one("log work without a project", "clockify_log_work", { start: time.iso(-1, 16), end: time.iso(-1, 17), description: "Sweep logged work, no project" }, {}, () => check(entries().some((entry) => entry.description === "Sweep logged work, no project"), "entry stored"));
    await one("log work on the public project", "clockify_log_work", { project: fx.projects.public.name, task: fx.tasks.public.name, start: time.iso(-1, 17), end: time.iso(-1, 18), description: "Sweep logged work, public" }, {}, () => hasEntry("Sweep logged work, public", fx.projects.public.id, fx.tasks.public.id));
    await one("log work on the hidden project", "clockify_log_work", { project: fx.projects.hidden.name, task: fx.tasks.hidden.name, start: time.iso(-1, 18), end: time.iso(-1, 19), description: "Sweep logged work, hidden" }, { expectRefusal: "project.get_hidden" }, () => hasEntry("Sweep logged work, hidden", fx.projects.hidden.id, fx.tasks.hidden.id));

    clearTimers();
    await one("start a timer with project and task", "clockify_start_work", { project: fx.projects.joined.name, task: fx.tasks.joined.name, description: "Sweep timer" }, {}, () => check(running().some((entry) => entry.description === "Sweep timer" && entry.taskId === fx.tasks.joined.id), "the timer runs on the named task"));
    await one("stop the timer", "clockify_stop_work", {}, {}, () => check(running().length === 0, running().length === 0 ? "no timer runs" : "a timer still runs"));
    clearTimers();
    await one("switch work: first timer", "clockify_start_work", { project: fx.projects.joined.name, task: fx.tasks.joined.name, description: "Sweep timer before the switch" }, {});
    await one("switch work", "clockify_switch_work", { project: fx.projects.public.name, task: fx.tasks.public.name, description: "Sweep timer after the switch" }, {}, () => {
        const now = running();
        return check(now.length === 1 && now[0].description === "Sweep timer after the switch", now.length === 1 ? "one timer runs: " + now[0].description : now.length + " timers run");
    });
    await one("switch work: stop", "clockify_stop_work", {}, {}, () => check(running().length === 0, running().length === 0 ? "no timer runs" : "a timer still runs"));
    clearTimers();
    const started = await one("timer without a task: start", "clockify_start_work", { project: fx.projects.joined.name, description: "Sweep timer, no task" }, {}, () => check(running().some((entry) => entry.description === "Sweep timer, no task"), "the timer runs"));
    const stopped = await one("timer without a task: stop", "clockify_stop_work", {}, {}, () => check(running().length === 0, running().length === 0 ? "no timer runs" : "the tool says ok but the timer still runs"));
    if (!stopped.record.ok && started.record.ok) {
        const entryId = started.envelope?.ids?.entryId ?? running()[0]?.id;
        await one("timer without a task: add the task by name", "clockify_fix_entry", { entry_id: entryId, task: fx.tasks.joined.name }, {}, () => check(entries().find((entry) => entry.id === entryId)?.taskId === fx.tasks.joined.id, "the task is on the running entry"));
        await one("timer without a task: stop after the fix", "clockify_stop_work", {}, {}, () => check(running().length === 0, running().length === 0 ? "no timer runs" : "the tool says ok but the timer still runs"));
    }
    clearTimers();

    await one("fix an entry found by its description", "clockify_fix_entry", { exact_description: fx.entries.own.description, start_after: time.iso(-3), new_description: "Own finished entry, fixed" }, {}, () => check(entries().some((entry) => entry.id === fx.entries.own.id && entry.description === "Own finished entry, fixed"), "the description changed"));
    await one("fix an entry: move it to a task by name", "clockify_fix_entry", { entry_id: fx.entries.own.id, project: fx.projects.public.name, task: fx.tasks.public.name }, {}, () => check(entries().find((entry) => entry.id === fx.entries.own.id)?.taskId === fx.tasks.public.id, "the entry is on the named task"));
    await one("review yesterday", "clockify_review_day", { date: "yesterday", include_entries: true }, {}, (envelope) => check((envelope.data?.totals?.entries ?? 0) > 0, "entries of yesterday: " + (envelope.data?.totals?.entries ?? 0)));
    await one("review this week", "clockify_review_week", { include_entries: true }, {});

    many(await guarded(session, "3-workflows", "clockify_request_time_off", { policy: fx.policy.name, start: time.day(35), days: 1, note: "Sweep day off" }, { workflow: "request time off" }, () => check(mock.state.timeOffRequests.some((request) => request.userId === fx.userId && request.note === "Sweep day off"), "the request is stored")));
    many(await guarded(session, "3-workflows", "clockify_record_expense", { amount: 12, category: fx.expenseCategory.name, project: fx.projects.joined.name, date: time.day(-1), notes: "Sweep taxi" }, { workflow: "record an expense" }, (envelope) => check(Boolean(envelope.ids?.expenseId ?? envelope.data?.id), "the expense has an id")));
    many(await guarded(session, "3-workflows", "clockify_approvals_submit", { period: "WEEKLY", periodStart: time.monday(-1) + "T00:00:00Z" }, { workflow: "submit last week for approval" }, () => check(mock.state.approvals.some((request) => request.owner.userId === fx.userId), "the submission is stored")));
    many(await guarded(session, "3-workflows", "clockify_schedule_work", { user: session.role === "member" ? fx.user.name : fx.otherUser.name, project: fx.projects.joined.name, start: time.day(7), end: time.day(8), hours_per_day: 2 }, { workflow: "schedule work" }));
    many(await guarded(session, "3-workflows", "clockify_invoice_client_work", { client: fx.client.name, currency: "USD" }, { workflow: "invoice a client", expectRefusal: "invoices.list" }));
    many(await guarded(session, "3-workflows", "clockify_setup_webhook", { name: "Sweep hook", url: "https://example.com/clockify-hook", event: "NEW_TIME_ENTRY" }, { workflow: "set up a webhook", expectRefusal: "webhooks.list" }));
}

// ---------------------------------------------------------------------------------------------------------------------
// Part 4: the plain writes that the matrix measured
// ---------------------------------------------------------------------------------------------------------------------
async function partWrites(session, time, results) {
    const { fx, mock } = session;
    const check = (ok, detail) => ({ ok, detail });
    const one = async (action, tool, args, extra = {}, post) => {
        const { record, envelope } = await runCall(session, "4-writes", tool, args, { action, ...extra });
        if (record.ok && post) record.postcondition = post(envelope);
        results.push(classify(record));
        return { record, envelope };
    };
    const many = (records) => {
        for (const record of records) results.push(classify(record));
    };
    const taskOn = (projectId, name) => check(mock.state.projects.some((project) => project.id === projectId) && session.mock.requests.some((request) => request.method === "POST" && request.status === 201 && request.path.endsWith("/projects/" + projectId + "/tasks")), "the task was created (" + name + ")");

    await one("add a task to the joined project", "clockify_tasks_create", { projectId: fx.projects.joined.id, name: "Sweep task" }, {}, () => taskOn(fx.projects.joined.id, "Sweep task"));
    await one("add a task whose name exists", "clockify_tasks_create", { projectId: fx.projects.joined.id, name: fx.tasks.joined.name }, { expectRefusal: "task.create_duplicate_name" });
    await one("add a task to the public project", "clockify_tasks_create", { projectId: fx.projects.public.id, name: "Sweep task" }, {}, () => taskOn(fx.projects.public.id, "Sweep task"));
    await one("add a task to the hidden project", "clockify_tasks_create", { projectId: fx.projects.hidden.id, name: "Sweep task" }, { expectRefusal: "task.create_hidden" });
    await one("edit a task of the joined project", "clockify_tasks_update", { projectId: fx.projects.joined.id, taskId: fx.tasks.joined.id, estimate: "PT3H" });
    await one("create a project, task and tag by name", "clockify_create_work_package", { project: fx.projects.joined.name, task: "Sweep package task", tag: "Sweep package tag" });
    await one("create a tag", "clockify_tags_create", { name: "Sweep tag" });
    await one("create a client", "clockify_clients_create", { name: "Sweep client" });
    await one("create a project", "clockify_projects_create", { name: "Sweep project" });
    await one("edit the joined project", "clockify_projects_update", { projectId: fx.projects.joined.id, note: "edited by the sweep" });
    many(await guarded(session, "4-writes", "clockify_projects_estimates_update", { projectId: fx.projects.joined.name, timeEstimate: "PT10H", active: true }, { action: "change the estimate of the joined project" }));
    await one("log an entry by ids", "clockify_entries_log", { description: "Sweep entry by ids", start: time.iso(-3, 9), end: time.iso(-3, 10), projectId: fx.projects.joined.id, taskId: fx.tasks.joined.id });
    await one("log an entry by ids, no task", "clockify_entries_log", { description: "Sweep entry by ids, no task", start: time.iso(-3, 10), end: time.iso(-3, 11), projectId: fx.projects.joined.id });
    await one("start a timer by ids", "clockify_timer_start", { description: "Sweep timer by ids", projectId: fx.projects.joined.id, taskId: fx.tasks.joined.id });
    await one("stop the timer", "clockify_timer_stop", {});
    many(await guarded(session, "4-writes", "clockify_entries_update", { timeEntryId: fx.entries.other.id, start: time.iso(-1, 11), end: time.iso(-1, 12), description: "Other finished entry, edited" }, { action: "edit the other user's entry" }));
    many(await guarded(session, "4-writes", "clockify_approvals_update_state", { approvalRequestId: fx.otherApprovalRequestId, state: "APPROVED" }, { action: "approve the other user's week" }, () => check(mock.state.approvals.find((request) => request.id === fx.otherApprovalRequestId)?.status.state === "APPROVED", "the request is approved")));
    many(await guarded(session, "4-writes", "clockify_approvals_update_state", { approvalRequestId: fx.otherApprovalRequestId, state: "WITHDRAWN_APPROVAL" }, { action: "withdraw the approval of the other user's week" }));
    many(await guarded(session, "4-writes", "clockify_projects_set_member_rate", { projectId: fx.projects.joined.id, userId: fx.userId, rateKind: "HOURLY", amount: 10 }, { action: "set a rate on the joined project" }));
    many(await guarded(session, "4-writes", "clockify_time_off_requests_update_status", { policyId: fx.policy.id, requestId: fx.otherTimeOffRequestId, statusType: "APPROVED" }, { action: "approve the other user's time off" }));
    many(await guarded(session, "4-writes", "clockify_shared_reports_create", { name: "Sweep shared report", type: "SUMMARY", filter: { dateRangeStart: time.iso(-7), dateRangeEnd: time.iso(1), exportType: "JSON_V1", summaryFilter: { groups: ["PROJECT"] } } }, { action: "share a report" }, () => check(mock.state.sharedReports.some((report) => report.name === "Sweep shared report"), "the shared report exists")));
    const ownEntry = mock.state.entries.find((entry) => entry.userId === fx.userId && entry.description === "Sweep entry by ids");
    if (ownEntry) many(await guarded(session, "4-writes", "clockify_entries_delete", { timeEntryId: ownEntry.id }, { action: "delete an own entry" }, () => check(!mock.state.entries.includes(ownEntry), "the entry is gone")));

    // The writes measured last: what the manager of a project or of people may do, and what stays with admins. The
    // deletions come at the end, so that every call before them finds its record.
    const act = async (action, tool, args) => many(await guarded(session, "4-writes", tool, args, { action }));
    const week = { period: "WEEKLY", periodStart: time.monday(-1) + "T00:00:00Z" };
    const joined = fx.projects.joined.id;
    await act("submit the own week", "clockify_approvals_submit", week);
    await act("add time to the submitted week", "clockify_approvals_resubmit", week);
    await act("submit the own expenses of a week", "clockify_approvals_submit_with_type", { ...week, type: "EXPENSE" });
    await act("submit a week of the other user", "clockify_approvals_submit_for_user_with_type", { ...week, userId: fx.otherUserId, type: "TIMESHEET" });
    await act("record an expense for the other user", "clockify_expenses_create", { amount: 12, categoryId: fx.expenseCategory.id, projectId: joined, date: time.day(-2), notes: "Sweep expense for the other user", userId: fx.otherUserId });
    await act("request time off for the other user", "clockify_time_off_requests_create_for_user", { policyId: fx.policy.id, userId: fx.otherUserId, start: time.day(40), days: 1 });
    await act("change a time off balance", "clockify_time_off_balances_update", { policyId: fx.policy.id, userIds: [fx.otherUserId], value: 1, note: "Sweep balance" });
    await act("create a time off policy", "clockify_time_off_policies_create", { name: "Sweep policy" });
    await one("create a user group", "clockify_groups_create", { name: "Sweep group" });
    await one("rename a user group", "clockify_groups_update", { groupId: fx.group.id, name: "Sweep group, renamed" });
    await one("add the other user to a group", "clockify_groups_add_member", { groupId: fx.group.id, userId: fx.otherUserId });
    await act("set the workspace rate of the other user", "clockify_users_set_member_rate", { userId: fx.otherUserId, rateKind: "HOURLY", amount: 10 });
    await act("create an expense category", "clockify_expenses_categories_create", { name: "Sweep category" });
    await one("rename a tag", "clockify_tags_update", { tagId: fx.tag.id, name: "Sweep tag, renamed" });
    await one("archive a client", "clockify_clients_update", { clientId: fx.client.id, name: fx.client.name, archived: true });
    await act("set the rate of a task", "clockify_tasks_set_rate", { projectId: joined, taskId: fx.tasks.joined.id, rateKind: "HOURLY", amount: 10 });
    await act("set the cost rate of a task", "clockify_tasks_set_rate", { projectId: joined, taskId: fx.tasks.joined.id, rateKind: "COST", amount: 10 });
    await act("set a cost rate on the joined project", "clockify_projects_set_member_rate", { projectId: joined, userId: fx.userId, rateKind: "COST", amount: 10 });
    await one("edit the public project", "clockify_projects_update", { projectId: fx.projects.public.id, note: "edited by the sweep" });
    await act("make the joined project a template", "clockify_projects_templates_mark", { projectId: joined, isTemplate: true });
    await act("replace the members of the joined project", "clockify_projects_memberships_update", { projectId: joined, memberships: [{ userId: fx.userId }] });
    await act("grant a balance to the other user", "clockify_time_off_balance_assignments_create", { policyId: fx.policy.id, userIds: [fx.otherUserId], balance: 1, note: "Sweep grant" });
    await one("list the balance grants of the other user", "clockify_time_off_balance_assignments_list", { policyId: fx.policy.id, userId: fx.otherUserId });
    await act("rename an expense category", "clockify_expenses_categories_update", { categoryId: fx.expenseCategory.id, name: "Sweep category, renamed" });
    await act("archive an expense category", "clockify_expenses_categories_archive", { categoryId: fx.expenseCategory.id, archived: true });
    await act("delete an expense category", "clockify_expenses_categories_delete", { categoryId: fx.expenseCategory.id });
    await act("archive a time off policy", "clockify_time_off_policies_archive", { policyId: fx.policy.id, archived: true });
    // A project manager on a project of others. The other roles are measured there by the calls on the joined project.
    if (session.role === "project_manager") {
        const others = { projectId: fx.projects.public.id };
        const task = { ...others, taskId: fx.tasks.public.id };
        await act("set an estimate on the public project", "clockify_projects_estimates_update", { ...others, timeEstimate: "PT10H", active: true });
        await act("make the public project a template", "clockify_projects_templates_mark", { ...others, isTemplate: true });
        await act("replace the members of the public project", "clockify_projects_memberships_update", { ...others, memberships: [{ userId: fx.otherUserId }] });
        await act("set a rate on the public project", "clockify_projects_set_member_rate", { ...others, userId: fx.otherUserId, rateKind: "HOURLY", amount: 10 });
        await act("set the rate of a task of the public project", "clockify_tasks_set_rate", { ...task, rateKind: "HOURLY", amount: 10 });
        await one("rename a task of the public project", "clockify_tasks_update", { ...task, name: "Sweep task, renamed" });
        await act("delete a task of the public project", "clockify_tasks_delete", task);
    }
    // The routes of the last round that a tool reaches.
    await act("take the other user out of a group", "clockify_groups_remove_member", { groupId: fx.group.id, userId: fx.otherUserId });
    await act("submit the expenses of the other user", "clockify_approvals_submit_for_user_with_type", { ...week, userId: fx.otherUserId, type: "EXPENSE" });
    await one("edit the own member profile", "clockify_member_profile_update", { userId: fx.userId, workCapacity: "PT8H" });
    await one("edit the member profile of the other user", "clockify_member_profile_update", { userId: fx.otherUserId, workCapacity: "PT8H" });
    await act("set the status of the other user", "clockify_users_set_status", { userId: fx.otherUserId, status: "ACTIVE" });
    await act("set the cost rate of the other user", "clockify_users_set_member_rate", { userId: fx.otherUserId, rateKind: "COST", amount: 10 });
    await act("publish the schedule", "clockify_scheduling_publish", { start: time.iso(0), end: time.iso(14), notifyUsers: false });
    await act("create an invoice", "clockify_invoices_create", { clientId: fx.client.id, number: "SWEEP-2", currency: "USD", issuedDate: time.iso(0), dueDate: time.iso(30) });
    await act("delete a user group", "clockify_groups_delete", { groupId: fx.group.id });
    await act("delete a tag", "clockify_tags_delete", { tagId: fx.tag.id });
    await act("delete a client", "clockify_clients_delete", { clientId: fx.client.id });
    await act("delete a task of the joined project", "clockify_tasks_delete", { projectId: joined, taskId: fx.tasks.joined.id });
    await act("delete the public project", "clockify_projects_delete", { projectId: fx.projects.public.id });
    await act("delete the joined project", "clockify_projects_delete", { projectId: joined });
}

// ---------------------------------------------------------------------------------------------------------------------
// Running and reporting
// ---------------------------------------------------------------------------------------------------------------------
export async function sweepOne({ server, matrix, matrixData, role, profile, parts }) {
    const session = await startRoleSession({ server, matrix: matrixData ?? matrix, role, profile });
    const results = [];
    const time = clock();
    const statusOf = (caseId, forRole, forProfile) => {
        const rows = matrixData.rows.filter((row) => row.case === caseId && row.role === forRole);
        return (rows.find((row) => row.profile === forProfile) ?? rows.find((row) => row.profile === "a"))?.status ?? null;
    };
    try {
        const tools = await session.mcp.listTools();
        if (parts.includes("1")) await partTools(session, tools, time, results);
        if (parts.includes("2")) await partLookups(session, time, results, statusOf);
        if (parts.includes("3")) await partWorkflows(session, time, results);
        if (parts.includes("4")) await partWrites(session, time, results);
        return { results, toolCount: tools.length };
    } finally {
        await session.close();
    }
}

export function summarize(results) {
    const count = (rows) => {
        const totals = {};
        for (const row of rows) {
            const key = row.flag ? row.classification + " (" + row.flag + ")" : row.classification;
            totals[key] = (totals[key] ?? 0) + 1;
        }
        return Object.fromEntries(Object.entries(totals).sort());
    };
    const by = {};
    for (const row of results) (by[row.role + "/" + row.profile] ??= []).push(row);
    return { total: count(results), byRoleProfile: Object.fromEntries(Object.entries(by).map(([key, rows]) => [key, count(rows)])) };
}

// One line per root cause: the same class, refused case (or error text) and tool-side message, over all roles and profiles.
export function rootCauses(results) {
    const groups = new Map();
    for (const row of results) {
        if (row.role === "owner" || row.classification === "works" || row.classification === "skipped") continue;
        if (row.classification === "refused-by-both" && !row.flag) continue;
        const normal = (text) => String(text ?? "").replace(/[0-9a-f]{24}/g, "{id}").replace(/"[^"]*"/g, '"…"').replace(/\d{4}-\d{2}-\d{2}[T0-9:.Z]*/g, "{date}");
        const cause = row.refusedCase?.case ?? (row.classification === "unclassified" ? normal(row.reason).slice(0, 120) : normal(row.error?.message ?? row.reason).slice(0, 120));
        const key = [row.classification, row.flag ?? "", cause, normal(row.error?.message), row.recovery?.hint ?? ""].join("|");
        if (!groups.has(key)) groups.set(key, { classification: row.classification, flag: row.flag ?? null, cause, refusedCase: row.refusedCase ?? null, error: row.error ? { code: row.error.code, message: normal(row.error.message) } : null, recovery: row.recovery ?? null, webApp: row.webApp ?? null, alternativeRoute: row.alternativeRoute ?? null, reason: row.reason, where: new Set(), tools: new Set() });
        const group = groups.get(key);
        group.where.add(row.role + "/" + row.profile);
        group.tools.add(row.tool + (row.mode === "confirm" ? " (confirm)" : row.mode === "dry_run" ? " (dry_run)" : ""));
    }
    return [...groups.values()].map((group) => ({ ...group, where: [...group.where].sort(), tools: [...group.tools].sort() }));
}

function markdown(report) {
    const cell = (text) => String(text ?? "").replace(/\|/g, "\\|").replace(/\n/g, " ");
    const lines = ["# Role gap sweep", "", "Server: " + report.meta.server, "", "Counts: " + Object.entries(report.summary.total).map(([key, value]) => key + " " + value).join(", "), ""];
    const order = ["our-bug", "gap", "refused-by-both", "unclassified"];
    for (const classification of order) {
        const rows = report.rootCauses.filter((group) => group.classification === classification);
        if (!rows.length) continue;
        lines.push("## " + classification + (classification === "refused-by-both" ? " with an unclear message" : ""), "", "| Role / profile | Tools | What happens now | Web app | Other measured route |", "|---|---|---|---|---|");
        for (const group of rows) {
            const now = group.error ? (group.refusedCase ? group.refusedCase.status + " on " + group.refusedCase.case + "; " : "") + "code " + group.error.code + "; message: " + group.error.message + "; hint: " + (group.recovery?.hint ?? "none") + (group.recovery?.tool ? " (" + group.recovery.tool + ")" : "") : group.reason;
            lines.push("| " + cell(group.where.join(", ")) + " | " + cell(group.tools.join(", ")) + " | " + cell(now) + " | " + cell(group.webApp ? (group.webApp.allowed === true ? "allows: " : group.webApp.allowed === false ? "refuses: " : "unknown: ") + group.webApp.why : "") + " | " + cell(group.alternativeRoute ?? "") + " |");
        }
        lines.push("");
    }
    return lines.join("\n") + "\n";
}

function option(args, name) {
    const index = args.indexOf("--" + name);
    return index === -1 ? undefined : args[index + 1];
}

async function main() {
    const args = process.argv.slice(2);
    const server = path.resolve(option(args, "server") ?? DEFAULT_SERVER);
    const matrix = path.resolve(option(args, "matrix") ?? DEFAULT_MATRIX);
    const roles = (option(args, "roles") ?? MOCK_ROLES.join(",")).split(",");
    const profiles = (option(args, "profiles") ?? MOCK_PROFILES.join(",")).split(",");
    const parts = (option(args, "parts") ?? "1,2,3,4").split(",");
    const concurrency = Number(option(args, "concurrency") ?? 4);
    if (!fs.existsSync(server)) throw new Error("no server entry at " + server);
    const matrixData = JSON.parse(fs.readFileSync(matrix, "utf8"));
    const jobs = roles.flatMap((role) => profiles.map((profile) => ({ role, profile })));
    const done = new Array(jobs.length);
    let next = 0;
    let toolCount = 0;
    await Promise.all(
        Array.from({ length: Math.min(concurrency, jobs.length) }, async () => {
            while (next < jobs.length) {
                const index = next++;
                const outcome = await sweepOne({ server, matrix, matrixData, ...jobs[index], parts });
                done[index] = outcome.results;
                toolCount = outcome.toolCount;
            }
        }),
    );
    const results = done.flat();
    const report = {
        meta: { server: path.relative(root, server), matrix: path.relative(root, matrix), roles, profiles, parts, toolCount },
        summary: summarize(results),
        rootCauses: rootCauses(results),
        results,
    };
    const out = option(args, "out");
    if (out) fs.writeFileSync(out, JSON.stringify(report, null, 1) + "\n");
    const md = option(args, "md");
    if (md) fs.writeFileSync(md, markdown(report));
    console.log("role gap sweep: " + results.length + " calls, " + toolCount + " tools, " + jobs.length + " role/profile runs");
    for (const [key, value] of Object.entries(report.summary.total)) console.log("  " + key + ": " + value);
    console.log("  root causes outside 'works' (non-owner): " + report.rootCauses.length);
    if (out) console.log("wrote " + out);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
    main().catch((error) => {
        console.error(error instanceof Error ? error.message : String(error));
        process.exitCode = 1;
    });
}
