import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import type { ClockifyClient } from "../src/client.js";
import { collectClassifiedLeaves } from "../src/commands/leaf-command.js";
import type { Services } from "../src/commands/types.js";
import { buildProgram, main } from "../src/index.js";

import { taskRecord } from "./records.js";

const WORKSPACE_ID = "workspace-1";
const SHARED_REPORT_FILTER = JSON.stringify({
    dateRangeStart: "2026-06-01T00:00:00Z",
    dateRangeEnd: "2026-06-30T23:59:59Z",
    exportType: "JSON",
    summaryFilter: { groups: ["PROJECT"], sortColumn: "DURATION" },
});

interface PlannedCall {
    path: string;
    chain?: boolean;
    result?: unknown;
    expected?: Record<string, unknown>;
    inspect?: (args: readonly unknown[]) => void;
}

interface MutationCase {
    name: string;
    argv: readonly string[];
    action?: string;
    output?: object;
    calls: readonly PlannedCall[];
    failureAt?: number;
    failedOutput?: object;
}

interface RecordedCall {
    path: string;
    args: readonly unknown[];
}

const cases: readonly MutationCase[] = [
    {
        name: "apply",
        argv: ["apply", `@${path.join(import.meta.dirname, "fixtures/empty-plan.json")}`, "--budget", "0",
            "--journal", path.join(import.meta.dirname, "fixtures/never-opened/journal.sqlite")],
        output: { complete: true, applied: 0, skipped: 0, unchanged: 0, results: [] },
        failureAt: 0,
        calls: [
            { path: "users.getCurrentUser", result: { id: "user-1" } },
            {
                path: "workspaces.get", expected: { workspaceId: WORKSPACE_ID },
                result: { id: WORKSPACE_ID, workspaceSettings: {}, featureSubscriptionType: "PRO" },
            },
            {
                path: "users.list", expected: { workspaceId: WORKSPACE_ID, "include-roles": true },
                result: [{ id: "user-1", roles: [], status: "ACTIVE" }],
            },
            { path: "workspace", chain: true, inspect: ([id]) => { expect(id).toBe(WORKSPACE_ID); } },
            {
                path: "workspace.withContext", chain: true,
                expected: { userId: "user-1", role: "member", settings: {}, plan: "PRO" },
            },
            {
                path: "workspace.withContext.apply",
                expected: { workspaceId: WORKSPACE_ID, userId: "user-1", items: [] },
                inspect: ([, options]) => { expect(options).toMatchObject({ budget: 0, journal: { compareAndSet: expect.any(Function) } }); },
                result: { complete: true, applied: 0, skipped: 0, unchanged: 0, results: [] },
            },
        ],
    },
    {
        name: "operations call",
        argv: ["operations", "call", "tags.create", "--body", '{"name":"focus"}'],
        action: "tags.create",
        calls: [
            {
                path: "tags.create",
                result: { id: "tag-1", name: "focus" },
                expected: { workspaceId: WORKSPACE_ID, body: { name: "focus" } },
            },
        ],
    },
    {
        name: "batch",
        argv: ["batch", `@${path.join(import.meta.dirname, "fixtures/batch.ndjson")}`],
        output: [
            { index: 0, operation: "tags.create", outcome: "ok", data: { id: "tag-1" } },
            { index: 1, operation: "tags.delete", outcome: "ok", data: null },
        ],
        calls: [
            { path: "tags.create", result: { id: "tag-1" }, expected: { workspaceId: WORKSPACE_ID, body: { name: "focus" } } },
            { path: "tags.delete", expected: { workspaceId: WORKSPACE_ID, tagId: "tag-2" } },
        ],
        failureAt: 0,
        failedOutput: [
            { index: 0, operation: "tags.create", outcome: "unknown", error: "sentinel:batch" },
            { index: 1, operation: "tags.delete", outcome: "skipped" },
        ],
    },
    {
        name: "api",
        argv: ["api", "DELETE", "/workspaces/{workspaceId}/tags/tag-1"],
        output: { deleted: true },
        calls: [
            {
                path: "fetch",
                result: () =>
                    new Response(JSON.stringify({ deleted: true }), {
                        status: 200,
                        headers: { "content-type": "application/json" },
                    }),
                inspect: ([target, init]) => {
                    expect(target).toBe(`/workspaces/${WORKSPACE_ID}/tags/tag-1`);
                    expect(init).toMatchObject({ method: "DELETE" });
                },
            },
        ],
    },
    {
        name: "start",
        argv: ["start", "Focus work"],
        action: "timer.start",
        calls: [
            {
                path: "timeEntries.create",
                result: { id: "entry-1", description: "Focus work" },
                expected: {
                    workspaceId: WORKSPACE_ID,
                    body: { description: "Focus work" },
                },
            },
        ],
    },
    {
        name: "stop",
        argv: ["stop"],
        action: "timer.stop",
        calls: [
            { path: "users.getCurrentUser", result: { id: "0000000000000000000000a1" } },
            {
                path: "timeEntries.listForUser",
                result: [{ id: "entry-1", userId: "0000000000000000000000a1" }],
                expected: { workspaceId: WORKSPACE_ID, userId: "0000000000000000000000a1", "in-progress": true, "page-size": 1 },
            },
            {
                path: "timeEntries.updateForUser",
                result: { id: "entry-1", description: "Stopped" },
                expected: { workspaceId: WORKSPACE_ID, userId: "0000000000000000000000a1" },
            },
        ],
        failureAt: 2,
    },
    {
        name: "log",
        argv: ["log", "1h", "Finished work", "--end", "2026-07-12T12:00:00Z"],
        action: "entries.log",
        calls: [
            {
                path: "timeEntries.create",
                result: { id: "entry-2", description: "Finished work" },
                expected: {
                    workspaceId: WORKSPACE_ID,
                    body: {
                        description: "Finished work",
                        start: "2026-07-12T11:00:00.000Z",
                        end: "2026-07-12T12:00:00.000Z",
                    },
                },
            },
        ],
    },
    {
        name: "entries update",
        argv: ["entries", "update", "entry-1", "--description", "After"],
        action: "entries.update",
        calls: [
            {
                path: "timeEntries.get",
                result: { id: "entry-1", description: "Before", billable: true, projectId: null, taskId: null, tagIds: [], customFieldValues: [], type: "REGULAR", timeInterval: { start: "2026-07-12T11:00:00Z", end: "2026-07-12T12:00:00Z" } },
                expected: { workspaceId: WORKSPACE_ID, timeEntryId: "entry-1" },
            },
            {
                path: "timeEntries.update",
                result: { id: "entry-1", description: "After" },
                expected: {
                    workspaceId: WORKSPACE_ID,
                    timeEntryId: "entry-1",
                    body: { description: "After", billable: true, start: "2026-07-12T11:00:00Z", end: "2026-07-12T12:00:00Z" },
                },
            },
        ],
        failureAt: 1,
    },
    {
        name: "entries delete",
        argv: ["entries", "delete", "entry-1"],
        action: "entries.delete",
        calls: [
            {
                path: "timeEntries.delete",
                expected: { workspaceId: WORKSPACE_ID, timeEntryId: "entry-1" },
            },
        ],
    },
    {
        name: "projects create",
        argv: ["projects", "create", "Project A", "--client", "0000000000000000000000c1", "--billable"],
        action: "projects.create",
        calls: [
            {
                path: "projects.create",
                result: { id: "0000000000000000000000b1", name: "Project A", clientId: "0000000000000000000000c1" },
                expected: {
                    workspaceId: WORKSPACE_ID,
                    body: { name: "Project A", clientId: "0000000000000000000000c1", billable: true },
                },
            },
        ],
    },
    {
        name: "projects update",
        argv: ["projects", "update", "0000000000000000000000b1", "--name", "Project B", "--archived"],
        action: "projects.update",
        calls: [
            {
                path: "projects.get",
                result: { id: "0000000000000000000000b1", name: "Project A", billable: true, public: true },
                expected: { workspaceId: WORKSPACE_ID, projectId: "0000000000000000000000b1" },
            },
            {
                path: "workspaces.get",
                result: { id: WORKSPACE_ID, workspaceSettings: {}, featureSubscriptionType: "PRO" },
                expected: { workspaceId: WORKSPACE_ID },
            },
            {
                path: "projects.update",
                result: { id: "0000000000000000000000b1", name: "Project B" },
                expected: {
                    workspaceId: WORKSPACE_ID,
                    projectId: "0000000000000000000000b1",
                    body: { name: "Project B", billable: true, isPublic: true, archived: true },
                },
            },
        ],
    },
    {
        name: "projects delete",
        argv: ["projects", "delete", "0000000000000000000000b1"],
        action: "projects.delete",
        calls: [
            {
                path: "projects.get",
                result: { id: "0000000000000000000000b1", name: "Project A", archived: false, billable: true, public: true },
                expected: { workspaceId: WORKSPACE_ID, projectId: "0000000000000000000000b1" },
            },
            {
                path: "workspaces.get",
                result: { id: WORKSPACE_ID, workspaceSettings: {}, featureSubscriptionType: "PRO" },
                expected: { workspaceId: WORKSPACE_ID },
            },
            {
                path: "projects.update",
                result: { id: "0000000000000000000000b1" },
                expected: {
                    workspaceId: WORKSPACE_ID,
                    projectId: "0000000000000000000000b1",
                    body: { name: "Project A", billable: true, isPublic: true, archived: true },
                },
            },
            {
                path: "projects.delete",
                expected: { workspaceId: WORKSPACE_ID, projectId: "0000000000000000000000b1" },
            },
        ],
        failureAt: 2,
    },
    {
        name: "clients create",
        argv: ["clients", "create", "Client A", "--note", "note"],
        action: "clients.create",
        calls: [
            {
                path: "clients.create",
                result: { id: "0000000000000000000000c1", name: "Client A" },
                expected: { workspaceId: WORKSPACE_ID, body: { name: "Client A", note: "note" } },
            },
        ],
    },
    {
        name: "clients update",
        argv: ["clients", "update", "0000000000000000000000c1", "--note", "new note"],
        action: "clients.update",
        calls: [
            {
                path: "clients.get",
                result: {
                    id: "0000000000000000000000c1",
                    name: "Client A",
                    archived: false,
                    address: "",
                    ccEmails: ["cc@example.com"],
                    currencyCode: "USD",
                    email: "",
                    note: "old note",
                },
                expected: { workspaceId: WORKSPACE_ID, clientId: "0000000000000000000000c1" },
            },
            {
                path: "clients.update",
                result: { id: "0000000000000000000000c1", name: "Client A" },
                expected: {
                    workspaceId: WORKSPACE_ID,
                    clientId: "0000000000000000000000c1",
                    body: {
                        name: "Client A",
                        archived: false,
                        address: "",
                        ccEmails: ["cc@example.com"],
                        email: "",
                        note: "new note",
                    },
                },
            },
        ],
        failureAt: 1,
    },
    {
        name: "clients delete",
        argv: ["clients", "delete", "0000000000000000000000c1"],
        action: "clients.delete",
        calls: [
            {
                path: "clients.get",
                result: {
                    id: "0000000000000000000000c1",
                    name: "Client A",
                    archived: false,
                    address: "",
                    ccEmails: null,
                    currencyCode: "USD",
                    email: "",
                    note: "",
                },
                expected: { workspaceId: WORKSPACE_ID, clientId: "0000000000000000000000c1" },
            },
            {
                path: "clients.update",
                result: { id: "0000000000000000000000c1" },
                expected: {
                    workspaceId: WORKSPACE_ID,
                    clientId: "0000000000000000000000c1",
                    body: { name: "Client A", archived: true, address: "", note: "" },
                },
            },
            {
                path: "clients.delete",
                expected: { workspaceId: WORKSPACE_ID, clientId: "0000000000000000000000c1" },
            },
        ],
        failureAt: 1,
    },
    {
        name: "tasks create",
        argv: ["tasks", "create", "0000000000000000000000b1", "Task A", "--billable"],
        action: "tasks.create",
        calls: [
            {
                path: "tasks.create",
                result: { id: "task-1", name: "Task A" },
                expected: {
                    workspaceId: WORKSPACE_ID,
                    projectId: "0000000000000000000000b1",
                    body: { name: "Task A", billable: true },
                },
            },
        ],
    },
    {
        name: "tasks update",
        argv: ["tasks", "update", "0000000000000000000000b1", "task-1", "--name", "Task B"],
        action: "tasks.update",
        calls: [
            {
                path: "tasks.get",
                result: taskRecord({ id: "task-1", name: "Task A" }),
                expected: {
                    workspaceId: WORKSPACE_ID,
                    projectId: "0000000000000000000000b1",
                    taskId: "task-1",
                },
            },
            {
                path: "tasks.update",
                result: { id: "task-1", name: "Task B" },
                expected: {
                    workspaceId: WORKSPACE_ID,
                    projectId: "0000000000000000000000b1",
                    taskId: "task-1",
                    body: { name: "Task B", status: "ACTIVE", billable: false },
                },
            },
        ],
        failureAt: 1,
    },
    {
        name: "tasks delete",
        argv: ["tasks", "delete", "0000000000000000000000b1", "task-1"],
        action: "tasks.delete",
        calls: [
            {
                path: "tasks.get",
                result: taskRecord({ id: "task-1", name: "Task A" }),
                expected: {
                    workspaceId: WORKSPACE_ID,
                    projectId: "0000000000000000000000b1",
                    taskId: "task-1",
                },
            },
            {
                path: "tasks.update",
                result: { id: "task-1" },
                expected: {
                    workspaceId: WORKSPACE_ID,
                    projectId: "0000000000000000000000b1",
                    taskId: "task-1",
                    body: { name: "Task A", status: "DONE", billable: false },
                },
            },
            {
                path: "tasks.delete",
                expected: {
                    workspaceId: WORKSPACE_ID,
                    projectId: "0000000000000000000000b1",
                    taskId: "task-1",
                },
            },
        ],
        failureAt: 1,
    },
    {
        name: "tags create",
        argv: ["tags", "create", "Tag A"],
        action: "tags.create",
        calls: [
            {
                path: "tags.create",
                result: { id: "tag-1", name: "Tag A" },
                expected: { workspaceId: WORKSPACE_ID, body: { name: "Tag A" } },
            },
        ],
    },
    {
        name: "tags update",
        argv: ["tags", "update", "tag-1", "--name", "Tag B", "--archived"],
        action: "tags.update",
        calls: [
            {
                path: "tags.update",
                result: { id: "tag-1", name: "Tag B" },
                expected: {
                    workspaceId: WORKSPACE_ID,
                    tagId: "tag-1",
                    body: { name: "Tag B", archived: true },
                },
            },
        ],
    },
    {
        name: "tags delete",
        argv: ["tags", "delete", "tag-1"],
        action: "tags.delete",
        calls: [
            {
                path: "tags.delete",
                expected: { workspaceId: WORKSPACE_ID, tagId: "tag-1" },
            },
        ],
    },
    {
        name: "webhooks create",
        argv: [
            "webhooks",
            "create",
            "--name",
            "Webhook A",
            "--url",
            "https://example.test/hook",
            "--event",
            "NEW_PROJECT",
        ],
        action: "webhooks.create",
        calls: [
            {
                path: "webhooks.create",
                result: {
                    id: "webhook-1",
                    name: "Webhook A",
                    url: "https://example.test/hook",
                    webhookEvent: "NEW_PROJECT",
                },
                expected: {
                    workspaceId: WORKSPACE_ID,
                    body: {
                        name: "Webhook A",
                        url: "https://example.test/hook",
                        webhookEvent: "NEW_PROJECT",
                        triggerSourceType: "WORKSPACE_ID",
                        triggerSource: [WORKSPACE_ID],
                    },
                },
            },
        ],
    },
    {
        name: "webhooks delete",
        argv: ["webhooks", "delete", "webhook-1"],
        action: "webhooks.delete",
        calls: [
            {
                path: "webhooks.delete",
                expected: { workspaceId: WORKSPACE_ID, webhookId: "webhook-1" },
            },
        ],
    },
    {
        name: "invoices create",
        argv: [
            "invoices",
            "create",
            "--client",
            "0000000000000000000000c1",
            "--number",
            "INV-1",
            "--currency",
            "USD",
            "--issued",
            "2026-07-01",
            "--due",
            "2026-07-31",
        ],
        action: "invoices.create",
        calls: [
            {
                path: "invoices.create",
                result: { id: "invoice-1", number: "INV-1", status: "DRAFT", currency: "USD" },
                expected: {
                    workspaceId: WORKSPACE_ID,
                    body: {
                        clientId: "0000000000000000000000c1",
                        number: "INV-1",
                        currency: "USD",
                        issuedDate: "2026-07-01T00:00:00Z",
                        dueDate: "2026-07-31T00:00:00Z",
                    },
                },
            },
        ],
    },
    {
        name: "expenses create",
        argv: [
            "expenses",
            "create",
            "--amount",
            "12.5",
            "--category",
            "0000000000000000000000ca",
            "--date",
            "2026-07-12",
            "--user",
            "0000000000000000000000a1",
            "--no-billable",
        ],
        action: "expenses.create",
        calls: [
            {
                path: "expenses.create",
                result: { id: "expense-1" },
                expected: {
                    workspaceId: WORKSPACE_ID,
                    userId: "0000000000000000000000a1",
                    amount: 12.5,
                    categoryId: "0000000000000000000000ca",
                    date: "2026-07-12T00:00:00Z",
                    billable: false,
                },
            },
        ],
    },
    {
        name: "expenses update",
        argv: [
            "expenses",
            "update",
            "expense-1",
            "--amount",
            "20",
            "--category",
            "0000000000000000000000ca",
            "--date",
            "2026-07-12",
            "--user",
            "0000000000000000000000a1",
            "--notes",
            "updated",
        ],
        action: "expenses.update",
        calls: [
            {
                path: "expenses.get",
                result: { id: "expense-1", userId: "0000000000000000000000a1" },
                expected: { workspaceId: WORKSPACE_ID, expenseId: "expense-1" },
            },
            {
                path: "expenses.update",
                result: { id: "expense-1" },
                expected: {
                    workspaceId: WORKSPACE_ID,
                    expenseId: "expense-1",
                    userId: "0000000000000000000000a1",
                    amount: 20,
                    categoryId: "0000000000000000000000ca",
                    notes: "updated",
                    changeFields: ["AMOUNT", "DATE", "CATEGORY", "NOTES"],
                },
            },
        ],
    },
    {
        name: "expenses delete",
        argv: ["expenses", "delete", "expense-1"],
        action: "expenses.delete",
        calls: [
            {
                path: "expenses.delete",
                expected: { workspaceId: WORKSPACE_ID, expenseId: "expense-1" },
            },
        ],
    },
    {
        name: "timeoff submit",
        argv: [
            "timeoff",
            "submit",
            "--policy",
            "0000000000000000000000d1",
            "--start",
            "2026-07-12",
            "--days",
            "1",
        ],
        action: "timeoff.submit",
        calls: [
            {
                path: "timeOff.submit",
                result: { id: "request-1", userId: "0000000000000000000000a1", status: { statusType: "PENDING" } },
                expected: {
                    workspaceId: WORKSPACE_ID,
                    policyId: "0000000000000000000000d1",
                    body: {
                        note: "",
                        timeOffPeriod: {
                            isHalfDay: false,
                            period: { start: "2026-07-12", days: 1 },
                        },
                    },
                },
            },
        ],
    },
    {
        name: "scheduling create",
        argv: [
            "scheduling",
            "create",
            "--user",
            "0000000000000000000000a1",
            "--project",
            "0000000000000000000000b1",
            "--start",
            "2026-07-12T00:00:00Z",
            "--end",
            "2026-07-13T00:00:00Z",
            "--hours-per-day",
            "8",
            "--publish",
        ],
        action: "scheduling.create",
        calls: [
            {
                path: "users.list",
                expected: { workspaceId: WORKSPACE_ID, status: "ACTIVE", "include-roles": false, page: 1, "page-size": 200 },
                result: [{ id: "0000000000000000000000a1" }],
            },
            {
                path: "scheduling.createRecurring",
                result: [{ id: "assignment-1", userId: "0000000000000000000000a1", projectId: "0000000000000000000000b1" }],
                expected: {
                    workspaceId: WORKSPACE_ID,
                    body: {
                        userId: "0000000000000000000000a1",
                        projectId: "0000000000000000000000b1",
                        start: "2026-07-12T00:00:00Z",
                        end: "2026-07-13T00:00:00Z",
                        hoursPerDay: 8,
                    },
                },
            },
            {
                path: "scheduling.publish",
                expected: {
                    workspaceId: WORKSPACE_ID,
                    body: {
                        start: "2026-07-12T00:00:00Z",
                        end: "2026-07-13T00:00:00Z",
                        userFilter: { contains: "CONTAINS", ids: ["0000000000000000000000a1"] },
                    },
                },
            },
        ],
        failureAt: 1,
    },
    {
        name: "shared-reports create",
        argv: [
            "shared-reports",
            "create",
            "--name",
            "Report A",
            "--type",
            "summary",
            "--filter",
            SHARED_REPORT_FILTER,
            "--public",
        ],
        action: "shared-reports.create",
        calls: [
            {
                path: "sharedReports.create",
                result: { id: "report-1", name: "Report A" },
                expected: {
                    workspaceId: WORKSPACE_ID,
                    body: { name: "Report A", type: "SUMMARY", isPublic: true },
                },
            },
        ],
    },
    {
        name: "shared-reports update",
        argv: [
            "shared-reports",
            "update",
            "report-1",
            "--name",
            "Report B",
        ],
        action: "shared-reports.update",
        calls: [
            // 79fe9fd4: the update reads the report first and carries what Clockify resets when it is left out.
            {
                path: "sharedReports.list",
                expected: { workspaceId: WORKSPACE_ID, sharedReportsFilter: "ALL_ADMIN" },
                result: { reports: [{ id: "report-1", name: "Report A", isPublic: true, visibleToUsers: [{ id: "0000000000000000000000a2", name: "U" }], visibleToUserGroups: [] }] },
            },
            {
                path: "sharedReports.update",
                result: { id: "report-1", name: "Report B" },
                expected: {
                    workspaceId: WORKSPACE_ID,
                    sharedReportId: "report-1",
                    body: { name: "Report B", isPublic: true, visibleToUsers: ["0000000000000000000000a2"], visibleToUserGroups: [] },
                },
            },
        ],
    },
    {
        name: "shared-reports delete",
        argv: ["shared-reports", "delete", "report-1"],
        action: "shared-reports.delete",
        calls: [
            {
                path: "sharedReports.delete",
                expected: { workspaceId: WORKSPACE_ID, sharedReportId: "report-1" },
            },
        ],
    },
    {
        name: "users invite",
        argv: ["users", "invite", "new@example.test", "--no-send-email"],
        action: "users.invite",
        calls: [
            {
                path: "workspaces.addUser",
                result: { id: WORKSPACE_ID },
                expected: {
                    workspaceId: WORKSPACE_ID,
                    email: "new@example.test",
                    "send-email": "false",
                },
            },
        ],
    },
    {
        name: "users update-profile",
        argv: [
            "users",
            "update-profile",
            "0000000000000000000000a1",
            "--name",
            "New Name",
            "--week-start",
            "MONDAY",
        ],
        action: "users.update-profile",
        calls: [
            {
                path: "memberProfiles.update",
                result: { id: "0000000000000000000000a1" },
                expected: {
                    workspaceId: WORKSPACE_ID,
                    userId: "0000000000000000000000a1",
                    body: { name: "New Name", weekStart: "MONDAY" },
                },
            },
        ],
    },
    {
        name: "approvals submit-with-type",
        argv: [
            "approvals",
            "submit-with-type",
            "--type",
            "TIMESHEET",
            "--period-start",
            "2026-06-01T00:00:00Z",
            "--period",
            "WEEKLY",
        ],
        action: "approvals.submit-with-type",
        calls: [
            {
                path: "approvals.submitWithType",
                result: {
                    id: "approval-1",
                    type: "TIMESHEET",
                    owner: { userId: "0000000000000000000000a1" },
                    status: { state: "PENDING" },
                },
                expected: {
                    workspaceId: WORKSPACE_ID,
                    approvalRequestId: "TIMESHEET",
                    body: { periodStart: "2026-06-01T00:00:00Z", period: "WEEKLY" },
                },
            },
        ],
    },
    {
        name: "approvals submit-for-user-with-type",
        argv: [
            "approvals",
            "submit-for-user-with-type",
            "--user",
            "0000000000000000000000a1",
            "--type",
            "TIMESHEET_AND_EXPENSE",
            "--period-start",
            "2026-06-01T00:00:00Z",
        ],
        action: "approvals.submit-for-user-with-type",
        calls: [
            {
                path: "approvals.submitForUserWithType",
                result: {
                    id: "approval-2",
                    type: "TIMESHEET_AND_EXPENSE",
                    owner: { userId: "0000000000000000000000a1" },
                    status: { state: "PENDING" },
                },
                expected: {
                    workspaceId: WORKSPACE_ID,
                    userId: "0000000000000000000000a1",
                    type: "TIMESHEET_AND_EXPENSE",
                    body: { periodStart: "2026-06-01T00:00:00Z" },
                },
            },
        ],
    },
    {
        name: "timeoff balance-assignment create",
        argv: [
            "timeoff",
            "balance-assignment",
            "create",
            "--policy",
            "0000000000000000000000d1",
            "--user",
            "0000000000000000000000a1,0000000000000000000000a2",
            "--balance",
            "4",
            "--note",
            "carryover",
        ],
        action: "timeoff.balance-assignment.create",
        calls: [
            {
                path: "balanceAssignment.createBalanceAssignment",
                expected: {
                    workspaceId: WORKSPACE_ID,
                    body: {
                        balance: 4,
                        policyId: "0000000000000000000000d1",
                        userIds: ["0000000000000000000000a1", "0000000000000000000000a2"],
                        note: "carryover",
                    },
                },
            },
        ],
    },
    {
        name: "timeoff balance-assignment update",
        argv: [
            "timeoff",
            "balance-assignment",
            "update",
            "--id",
            "assignment-1",
            "--user",
            "0000000000000000000000a1",
            "--policy",
            "0000000000000000000000d1",
            "--change",
            "-2",
        ],
        action: "timeoff.balance-assignment.update",
        calls: [
            {
                path: "balanceAssignment.updateBalanceAssignment",
                expected: {
                    workspaceId: WORKSPACE_ID,
                    userId: "0000000000000000000000a1",
                    policyId: "0000000000000000000000d1",
                    balanceAssignmentId: "assignment-1",
                    body: { balanceChange: -2 },
                },
            },
        ],
    },
    {
        name: "timeoff balance-assignment delete",
        argv: [
            "timeoff",
            "balance-assignment",
            "delete",
            "--id",
            "assignment-1",
            "--user",
            "0000000000000000000000a1",
            "--policy",
            "0000000000000000000000d1",
            "--note",
            "withdrawn",
        ],
        action: "timeoff.balance-assignment.delete",
        calls: [
            {
                path: "balanceAssignment.deleteBalanceAssignment",
                expected: {
                    workspaceId: WORKSPACE_ID,
                    userId: "0000000000000000000000a1",
                    policyId: "0000000000000000000000d1",
                    balanceAssignmentId: "assignment-1",
                    body: { note: "withdrawn" },
                },
            },
        ],
    },
];

afterEach(() => {
    vi.restoreAllMocks();
});

describe("every mutating CLI leaf", () => {
    it("has one case that runs it", () => {
        const leaves = collectClassifiedLeaves(buildProgram());
        const mutating = leaves.filter(({ risk }) => risk === "write" || risk === "destructive");
        const names = mutating.map(({ path: leafPath }) => leafPath.join(" "));
        expect(cases.map(({ name }) => name).sort()).toEqual(names.sort());
        for (const { name, argv } of cases) expect(argv.slice(0, name.split(" ").length).join(" ")).toBe(name);
    });

    it.each<[name: string, noun: string, id: string, ids: Record<string, string>, list: string]>([
        ["entries delete", "time entry", "entry-1", { entryId: "entry-1" }, "entries list"],
        ["projects delete", "project", "0000000000000000000000b1", { projectId: "0000000000000000000000b1" }, "projects list"],
        ["clients delete", "client", "0000000000000000000000c1", { clientId: "0000000000000000000000c1" }, "clients list"],
        ["tasks delete", "task", "task-1", { projectId: "0000000000000000000000b1", taskId: "task-1" }, "tasks list 0000000000000000000000b1"],
        ["tags delete", "tag", "tag-1", { tagId: "tag-1" }, "tags list"],
        ["webhooks delete", "webhook", "webhook-1", { webhookId: "webhook-1" }, "webhooks list"],
        ["expenses delete", "expense", "expense-1", { expenseId: "expense-1" }, "expenses list"],
        ["shared-reports delete", "shared report", "report-1", { sharedReportId: "report-1" }, "shared-reports list"],
        [
            "timeoff balance-assignment delete",
            "balance assignment",
            "assignment-1",
            { balanceAssignmentId: "assignment-1", userId: "0000000000000000000000a1", policyId: "0000000000000000000000d1" },
            "timeoff balance-assignment list --user 0000000000000000000000a1 --policy 0000000000000000000000d1",
        ],
    ])("%s reports what it deleted", async (name, noun, id, ids, list) => {
        const { argv, action, calls } = cases.find((testCase) => testCase.name === name)!;
        const output = captureOutput();
        await main(cliArgv(argv), servicesFor(strictRecorder(calls).client));
        const type = noun.replace(" ", "_");
        const next = {
            command: `clk115 --workspace ${WORKSPACE_ID} --region global ${list} --json`,
            reason: `Verify the ${noun.split(" ").at(-1)!} no longer appears.`,
        };
        expect(lastJson(output.logged)).toEqual({
            ok: true,
            action,
            entity: type,
            ids,
            id,
            deleted: true,
            message: `deleted ${noun} ${id}`,
            changed: { deleted: [{ type, id }] },
            warnings: [],
            next: [next],
        });
    });

    describe.each(cases)("$name", (testCase) => {
        it("executes the expected SDK calls in order and emits a success result", async () => {
            const recorder = strictRecorder(testCase.calls);
            const output = captureOutput();

            const code = await main(cliArgv(testCase.argv), servicesFor(recorder.client));

            expect(code).toBe(0);
            expect(recorder.calls.map(({ path }) => path)).toEqual(
                testCase.calls.map(({ path }) => path),
            );
            assertPlannedArguments(testCase.calls, recorder.calls);
            const payload = lastJson(output.logged);
            if (testCase.action) {
                expect(payload).toMatchObject({ ok: true, action: testCase.action });
                expect(payload).toHaveProperty("entity");
                expect(payload).toHaveProperty("ids");
                expect(payload).toHaveProperty("changed");
                expect(payload).toHaveProperty("warnings");
                expect(payload).toHaveProperty("next");
            } else {
                expect(payload).toMatchObject(testCase.output ?? {});
            }
            expect(output.errored).toEqual([]);
        });

        it("returns one structured failure with no success receipt or later SDK calls", async () => {
            const failureAt = testCase.failureAt ?? testCase.calls.length - 1;
            const recorder = strictRecorder(testCase.calls, failureAt);
            const output = captureOutput();

            const code = await main(cliArgv(testCase.argv), servicesFor(recorder.client));

            expect(code).toBe(1);
            expect(recorder.calls.map(({ path }) => path)).toEqual(
                testCase.calls.slice(0, failureAt + 1).map(({ path }) => path),
            );
            assertPlannedArguments(
                testCase.calls.slice(0, failureAt + 1),
                recorder.calls,
            );
            if (testCase.failedOutput) {
                expect(lastJson(output.logged)).toMatchObject(testCase.failedOutput);
                return;
            }
            expect(output.logged).toEqual([]);
            expect(lastJson(output.errored)).toMatchObject({
                ok: false,
                error: `sentinel:${testCase.name}`,
            });
            expect(lastJson(output.errored)).toHaveProperty("code");
            expect(lastJson(output.errored)).toHaveProperty("recovery");
            expect(lastJson(output.errored)).toHaveProperty("retryable");
            expect(output.errored.join("\n")).toContain(`sentinel:${testCase.name}`);
        });
    });
});

function cliArgv(argv: readonly string[]): string[] {
    return ["node", "clockify115", "--json", ...argv];
}

function servicesFor(client: ClockifyClient): Services {
    return {
        loadConfig: () => ({ apiKey: "test-key", workspaceId: WORKSPACE_ID }),
        buildClient: () => client,
    };
}

function captureOutput(): { logged: string[]; errored: string[] } {
    const logged: string[] = [];
    const errored: string[] = [];
    vi.spyOn(console, "log").mockImplementation((value?: unknown) => {
        logged.push(String(value ?? ""));
    });
    vi.spyOn(process.stdout, "write").mockImplementation(((line: string, done: () => void) => {
        logged.push(line);
        done();
        return true;
    }) as typeof process.stdout.write);
    vi.spyOn(console, "error").mockImplementation((value?: unknown) => {
        errored.push(String(value ?? ""));
    });
    return { logged, errored };
}

function lastJson(lines: readonly string[]): Record<string, unknown> {
    expect(lines.length).toBeGreaterThan(0);
    return JSON.parse(lines.at(-1) ?? "{}") as Record<string, unknown>;
}

function assertPlannedArguments(
    planned: readonly PlannedCall[],
    recorded: readonly RecordedCall[],
): void {
    planned.forEach((call, index) => {
        const actual = recorded[index];
        expect(actual?.path).toBe(call.path);
        if (call.expected !== undefined) {
            expect(actual?.args[0]).toMatchObject(call.expected);
        }
        call.inspect?.(actual?.args ?? []);
    });
}

function strictRecorder(
    planned: readonly PlannedCall[],
    failureAt?: number,
): { client: ClockifyClient; calls: RecordedCall[] } {
    const calls: RecordedCall[] = [];
    const proxies = new Map<string, unknown>();

    const proxyFor = (prefix: string): unknown => {
        const cached = proxies.get(prefix);
        if (cached !== undefined) return cached;
        const proxy = new Proxy(() => undefined, {
            get: (_target, property) => {
                if (property === "then") return undefined;
                if (typeof property !== "string") {
                    throw new Error(`unexpected SDK property ${String(property)}`);
                }
                const path = prefix ? `${prefix}.${property}` : property;
                const isCall = planned.some((call) => call.path === path);
                const isParent = planned.some((call) => call.path.startsWith(`${path}.`));
                if (isCall) {
                    const invoke = (...args: unknown[]) => {
                        const index = calls.length;
                        const expected = planned[index];
                        if (expected?.path !== path) {
                            throw new Error(
                                `unexpected SDK call ${path}; expected ${expected?.path ?? "none"}`,
                            );
                        }
                        calls.push({ path, args });
                        if (failureAt === index) {
                            throw new Error(`sentinel:${caseNameFromStack(planned)}`);
                        }
                        if (expected.chain) return proxyFor(path);
                        return typeof expected.result === "function"
                            ? (expected.result as () => unknown)()
                            : expected.result;
                    };
                    return planned.some((call) => call.path === path && call.chain) ? invoke : async (...args: unknown[]) => invoke(...args);
                }
                if (isParent) return proxyFor(path);
                throw new Error(`unexpected SDK property ${path}`);
            },
        });
        proxies.set(prefix, proxy);
        return proxy;
    };

    return { client: proxyFor("") as ClockifyClient, calls };
}

function activeCaseName(planned: readonly PlannedCall[]): string {
    return cases.find((testCase) => testCase.calls === planned)?.name ?? "unknown";
}

function caseNameFromStack(planned: readonly PlannedCall[]): string {
    return activeCaseName(planned);
}
