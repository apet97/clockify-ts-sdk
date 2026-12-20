import { describe, expect, it } from "vitest";

import { behavior } from "../behavior.js";
import type { OperationName } from "../operations-data.js";
import { expenseCategoryUpdate, holidayUpdate, invoiceUpdate, timeOffPolicyUpdate, webhookUpdate } from "../updates.js";

type Json = Record<string, unknown>;

// Records as Clockify reads them back, every field away from its default. The update omission recordings
// (spec/evidence/recordings/omissions-*) show which omitted fields Clockify resets or clears; a builder
// must send each of them, or the update loses the value.
const cases: ReadonlyArray<{ operation: OperationName; update: { body: (record: unknown, patch?: never) => object }; record: Json; patch?: Json }> = [
    {
        operation: "holidays.update",
        update: holidayUpdate,
        record: {
            id: "h1", name: "Day", datePeriod: { startDate: "2099-03-08", endDate: "2099-03-09" }, occursAnnually: true,
            everyoneIncludingNew: true, userIds: ["u1"], userGroupIds: ["g1"], automaticTimeEntryCreation: true, projectId: "p1", taskId: "t1",
        },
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
    },
    {
        operation: "webhooks.update",
        update: webhookUpdate,
        record: { id: "w1", name: "Hook", url: "https://example.com/hook", webhookEvent: "NEW_TASK", triggerSourceType: "PROJECT_ID", triggerSource: ["p1"] },
    },
    {
        operation: "invoices.update",
        update: invoiceUpdate,
        record: {
            id: "i1", number: "1", currency: "EUR", clientId: "c1", issuedDate: "2099-01-01T00:00:00Z", dueDate: "2099-02-01T00:00:00Z",
            note: "Note", subject: "Subject", discount: 500, tax: 1000, tax2: 300, taxType: "COMPOUND", visibleZeroFields: ["TAX"], items: [],
        },
    },
    {
        operation: "expenseCategories.update",
        update: expenseCategoryUpdate,
        record: { id: "e1", name: "Travel", unit: "km", priceInCents: 250, hasUnitPrice: true, archived: false },
    },
];

function sent(body: Json, field: string): boolean {
    const parts = field.split(".");
    const parent = parts.slice(0, -1).reduce<unknown>((at, part) => (at as Json | undefined)?.[part], body) as Json | undefined;
    return parent !== undefined && parent !== null && typeof parent === "object" && parent[parts.at(-1)!] !== undefined;
}

describe("update builders and fields Clockify resets on omit", () => {
    for (const { operation, update, record, patch } of cases) {
        const fields = [...new Set(behavior(operation).clears
            .filter((claim) => claim.label === "observed")
            .map((claim) => claim.value as { field: string; onOmit: string })
            .filter((value) => value.onOmit === "reset" || value.onOmit === "cleared")
            .map((value) => value.field))];

        it(`${operation} has measured fields that reset or clear`, () => {
            expect(fields.length).toBeGreaterThan(0);
        });

        it.each(fields)(`${operation} carries %s from the record`, (field) => {
            const body = update.body(record, patch as never) as Json;
            expect(sent(body, field)).toBe(true);
        });
    }
});
