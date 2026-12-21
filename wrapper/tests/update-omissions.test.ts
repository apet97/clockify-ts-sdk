import { describe, expect, it } from "vitest";

import { behavior } from "../behavior.js";
import type { OperationName } from "../operations.js";
import {
    expenseCategoryUpdate,
    expenseUpdate,
    holidayUpdate,
    invoiceUpdate,
    projectCustomFieldUpdate,
    recurringAssignmentUpdate,
    sharedReportUpdate,
    timeOffPolicyUpdate,
    webhookUpdate,
} from "../updates.js";

type Json = Record<string, unknown>;

// Records as Clockify reads them back, every field away from its default. The update omission recordings
// (spec/evidence/recordings/omissions-*) show which omitted fields Clockify resets or clears; a builder
// must send each of them, or the update loses the value.
// `measured` names the fields those recordings show reset or cleared, so the test holds before the
// behavior data is regenerated from them.
const cases: ReadonlyArray<{
    operation: OperationName;
    update: { body: (record: unknown, patch?: never) => object };
    record: Json;
    patch?: Json;
    measured?: readonly string[];
}> = [
    {
        operation: "holidays.update",
        update: holidayUpdate,
        record: {
            id: "h1", name: "Day", datePeriod: { startDate: "2099-03-08", endDate: "2099-03-09" }, occursAnnually: true,
            everyoneIncludingNew: true, userIds: ["u1"], userGroupIds: ["g1"], automaticTimeEntryCreation: true, projectId: "p1", taskId: "t1",
        },
        measured: ["occursAnnually", "everyoneIncludingNew", "users", "userGroups", "automaticTimeEntryCreation"],
    },
    {
        operation: "timeOffPolicies.update",
        update: timeOffPolicyUpdate,
        record: {
            id: "p1", name: "Leave", allowHalfDay: true, allowNegativeBalance: true, archived: false, everyoneIncludingNew: true,
            approve: { requiresApproval: true, specificMembers: true, teamManagers: true, userIds: ["u1"] }, userIds: ["u1"], userGroupIds: ["g1"],
            color: "#8BC34A", icon: "PLANE", automaticAccrual: { amount: 3, period: "MONTH", timeUnit: "HOURS" },
            negativeBalance: { amount: 2, period: "MONTH", shouldReset: true, timeUnit: "HOURS" },
            automaticTimeEntryCreation: { enabled: true, defaultEntities: { projectId: "p1", taskId: "t1" } },
        },
        patch: { hasExpiration: true },
        measured: ["allowHalfDay", "allowNegativeBalance", "everyoneIncludingNew", "approve.userIds", "approve.requiresApproval", "color", "icon", "automaticAccrual", "negativeBalance", "negativeBalance.shouldReset", "users", "userGroups"],
    },
    {
        operation: "webhooks.update",
        update: webhookUpdate,
        record: { id: "w1", name: "Hook", url: "https://example.com/hook", webhookEvent: "NEW_TASK", triggerSourceType: "PROJECT_ID", triggerSource: ["p1"] },
        measured: ["name"],
    },
    {
        operation: "invoices.update",
        update: invoiceUpdate,
        record: {
            id: "i1", number: "1", currency: "EUR", clientId: "c1", issuedDate: "2099-01-01T00:00:00Z", dueDate: "2099-02-01T00:00:00Z",
            note: "Note", subject: "Subject", discount: 500, tax: 1000, tax2: 300, taxType: "COMPOUND", visibleZeroFields: ["TAX"], items: [],
        },
        measured: ["note", "subject", "discountPercent", "taxPercent", "tax2Percent", "visibleZeroFields"],
    },
    {
        operation: "expenseCategories.update",
        update: expenseCategoryUpdate,
        record: { id: "e1", name: "Travel", unit: "km", priceInCents: 250, hasUnitPrice: true, archived: false },
        measured: ["priceInCents", "hasUnitPrice"],
    },
    {
        operation: "expenses.update",
        update: expenseUpdate,
        record: {
            id: "x1", total: 1450, billable: true, categoryId: "c1", date: "2099-01-05T00:00:00Z", notes: "Notes",
            projectId: "p1", taskId: "t1", userId: "u1",
        },
        measured: ["billable", "notes", "taskId"],
    },
    {
        operation: "scheduling.updateRecurring",
        update: recurringAssignmentUpdate,
        record: {
            id: "a1", period: { start: "2099-03-02T00:00:00Z", end: "2099-03-05T00:00:00Z" }, hoursPerDay: 5, billable: false,
            note: "Note", taskId: "t1", startTime: "11:00",
        },
        measured: ["hoursPerDay", "billable", "note", "taskId", "startTime"],
    },
    {
        operation: "sharedReports.update",
        update: sharedReportUpdate,
        record: {
            id: "r1", name: "Report", isPublic: true, fixedDate: true,
            visibleToUsers: [{ id: "u1", name: "User" }], visibleToUserGroups: [{ id: "g1", name: "Group" }],
        },
        measured: ["isPublic", "fixedDate", "visibleToUsers", "visibleToUserGroups"],
    },
];

function sent(body: Json, field: string): boolean {
    const parts = field.split(".");
    const parent = parts.slice(0, -1).reduce<unknown>((at, part) => (at as Json | undefined)?.[part], body) as Json | undefined;
    return parent !== undefined && parent !== null && typeof parent === "object" && parent[parts.at(-1)!] !== undefined;
}

describe("update builders and fields Clockify resets on omit", () => {
    for (const { operation, update, record, patch, measured = [] } of cases) {
        const fields = [...new Set([...measured, ...behavior(operation).clears
            .filter((claim) => claim.label === "observed")
            .map((claim) => claim.value as { field: string; onOmit: string })
            .filter((value) => value.onOmit === "reset" || value.onOmit === "cleared")
            .map((value) => value.field)])];

        it(`${operation} has measured fields that reset or clear`, () => {
            expect(fields.length).toBeGreaterThan(0);
        });

        it.each(fields)(`${operation} carries %s from the record`, (field) => {
            const body = update.body(record, patch as never) as Json;
            expect(sent(body, field)).toBe(true);
        });
    }
});

describe("builders for expenses, recurring assignments and shared reports", () => {
    it("an expense update sends the amount in major units and names every field it sends", () => {
        const body = expenseUpdate.body(
            { id: "x1", total: 1450, billable: false, categoryId: "c1", date: "2099-01-05T00:00:00Z", userId: "u1", projectId: null, taskId: null },
            { notes: "New" },
        ) as unknown as Json;
        expect(body).toEqual({
            amount: 14.5, billable: false, categoryId: "c1", date: "2099-01-05T00:00:00Z", notes: "New", userId: "u1",
            changeFields: ["AMOUNT", "DATE", "CATEGORY", "NOTES", "BILLABLE", "USER"],
        });
    });

    it("a recurring assignment update carries the period and keeps includeNonWorkingDays unless patched", () => {
        const record = { id: "a1", period: { start: "s", end: "e" }, hoursPerDay: 5, billable: true };
        expect(recurringAssignmentUpdate.body(record, { includeNonWorkingDays: true })).toEqual({
            start: "s", end: "e", hoursPerDay: 5, billable: true, includeNonWorkingDays: true,
        });
    });

    it("a shared report update sends user and group IDs", () => {
        const body = sharedReportUpdate.body(
            { id: "r1", name: "Report", isPublic: false, fixedDate: false, visibleToUsers: [{ id: "u1", name: "U" }], visibleToUserGroups: [] },
            { visibleToUserGroups: ["g2"] },
        );
        expect(body).toEqual({ name: "Report", isPublic: false, fixedDate: false, visibleToUsers: ["u1"], visibleToUserGroups: ["g2"] });
    });

    it("a project custom-field update carries the project's default value when only the status changes", () => {
        // Measured (updateProjectCustomField.omit.defaultValue): omitting defaultValue clears it.
        expect(behavior("customFields.updateForProject").clears.some((claim) =>
            claim.label === "observed" && (claim.value as { onOmit?: string } | undefined)?.onOmit === "cleared")).toBe(true);
        const record = { projectId: "p1", value: "Manila", status: "VISIBLE" };
        expect(projectCustomFieldUpdate.body(record, { status: "INVISIBLE" })).toEqual({ defaultValue: "Manila", status: "INVISIBLE" });
        expect(projectCustomFieldUpdate.body({ projectId: "p1", value: null }, { status: "VISIBLE" })).toEqual({ status: "VISIBLE" });
        expect(projectCustomFieldUpdate.changed(record, { status: "VISIBLE" })).toEqual([]);
    });

    it("a project custom-field update reads the field's entry for the project and writes a PATCH", async () => {
        const writes: unknown[] = [];
        const field = { id: "f1", name: "City", projectDefaultValues: [{ projectId: "p0", value: "Oslo" }, { projectId: "p1", value: "Manila", status: "VISIBLE" }] };
        const client = {
            customFields: {
                listForWorkspace: async () => [field],
                updateForProject: async (request: unknown) => { writes.push(request); return { id: "f1" }; },
            },
        };
        const ref = { workspaceId: "w1", projectId: "p1", customFieldId: "f1" };
        const result = await projectCustomFieldUpdate.apply(client as never, ref, { status: "INVISIBLE" });
        expect(result.changed).toEqual(["status"]);
        expect(writes).toEqual([{ ...ref, body: { defaultValue: "Manila", status: "INVISIBLE" } }]);
    });
});
