import { describe, expect, expectTypeOf, it } from "vitest";

import { decodeWebhookPayload, WEBHOOK_PAYLOAD_EVIDENCE } from "../webhook-codecs.js";
import {
    CLOCKIFY_WEBHOOK_EVENT_NAMES,
    type WebhookEventName,
    type WebhookEventOf,
    type WebhookPayloadTag,
} from "../webhook-events.js";
import { createTestDelivery, createWebhookReceiver } from "../webhooks.js";

const named = { id: "id", name: "name" };
const workspaceId = "workspace";
const member = { workspaceId, userId: "user" };
const dateRange = { start: "2026-05-19T00:00:00Z", end: "2026-05-25T23:59:59Z" };
const entry = {
    ...member, id: "entry", description: "", projectId: null, billable: false,
    timeInterval: { ...dateRange, duration: "PT1H" },
};
const project = { ...named, workspaceId, clientId: null, clientName: null, duration: null, estimate: null };
const invoice = {
    id: "invoice", number: "1", status: "DRAFT", issuedDate: dateRange.start, dueDate: dateRange.end,
    subtotal: 1, discount: 0, tax: 0, tax2: 0, discountAmount: 0, taxAmount: 0, tax2Amount: 0, amount: 1,
    currency: "USD", subject: "", note: "", clientId: "client", clientName: "name", clientAddress: "", userId: "user",
    items: [{ order: 1, quantity: 1, description: "", unitPrice: 1, amount: 1, itemType: null, entityIds: ["entry"] }],
};
const user = { ...named, email: "user@example.com" };
const approval = {
    workspaceId, id: "request", ownerId: "user", dateRange,
    status: { state: "APPROVED", updatedBy: "user", updatedAt: dateRange.end, note: "" },
};
const timeOff = {
    ...member, id: "leave", policyId: "policy", timeZone: "UTC", halfDay: false,
    timeOffPeriod: { period: dateRange }, note: null, balanceDiff: -1, createdAt: dateRange.start,
    requesterUserId: "user", excludeDays: [], negativeBalanceUsed: 0, balanceValueAtRequest: 1,
    status: { statusType: "PENDING", changedByUserId: null, changedByUserName: null, changedAt: null, note: null },
};
const expense = {
    ...member, projectId: "project", categoryId: "category", id: "expense", date: dateRange.start, notes: "", quantity: 1, billable: true, fileId: "file", total: 20,
};
const assignment = { ...member, id: "assignment", projectId: "project" };
const group = { ...named, workspaceId, userIds: ["user"], teamManagers: [] };
const rate = {
    workspaceId, rateChangeSource: "project", currency: { id: "currency", code: "USD" }, amount: 1, since: dateRange.start,
    modifiedEntity: {
        userId: "user", targetId: "project", membershipType: "PROJECT", membershipStatus: "ACTIVE",
        costRate: { amount: 1 }, hourlyRate: { amount: 2 },
    },
};

const fullEntry = { ...entry, isLocked: true, hourlyRate: null, costRate: 100, customFieldValues: [] };
const examples = {
    NEW_TIMER_STARTED: { ...fullEntry, timeInterval: { start: dateRange.start, end: null, duration: null } },
    TIMER_STOPPED: entry,
    NEW_TIME_ENTRY: entry,
    TIME_ENTRY_UPDATED: fullEntry,
    TIME_ENTRY_DELETED: fullEntry,
    TIME_ENTRY_RESTORED: fullEntry,
    TIME_ENTRY_SPLIT: { ...fullEntry, taskId: null, tagIds: ["tag"] },
    NEW_PROJECT: project,
    PROJECT_UPDATED: { ...project, hourlyRate: { amount: 500, currency: "USD" } },
    PROJECT_DELETED: { id: "project" },
    NEW_TASK: named,
    TASK_UPDATED: { ...named, assigneeIds: ["user"] },
    TASK_DELETED: named,
    NEW_CLIENT: { ...named, email: null },
    CLIENT_UPDATED: named,
    CLIENT_DELETED: named,
    NEW_TAG: named,
    TAG_UPDATED: named,
    TAG_DELETED: { id: "tag" },
    NEW_INVOICE: invoice,
    INVOICE_UPDATED: invoice,
    USER_JOINED_WORKSPACE: user,
    USER_DELETED_FROM_WORKSPACE: user,
    USER_DEACTIVATED_ON_WORKSPACE: user,
    USER_ACTIVATED_ON_WORKSPACE: user,
    USER_EMAIL_CHANGED: { ...user, oldEmail: "old@example.com" },
    USER_UPDATED: user,
    USERS_INVITED_TO_WORKSPACE: { workspaceId, inviter: user, invitedUserEmails: [user.email] },
    LIMITED_USERS_ADDED_TO_WORKSPACE: { workspaceId, inviter: user, invitedUserNames: ["name"] },
    NEW_APPROVAL_REQUEST: { ...approval, owner: { userId: "user", userName: "name", timezone: "UTC", startOfWeek: "MONDAY" } },
    APPROVAL_REQUEST_STATUS_UPDATED: approval,
    TIME_OFF_REQUESTED: timeOff,
    TIME_OFF_REQUEST_STARTED: timeOff,
    TIME_OFF_REQUEST_UPDATED: timeOff,
    TIME_OFF_REQUEST_APPROVED: timeOff,
    TIME_OFF_REQUEST_REJECTED: timeOff,
    TIME_OFF_REQUEST_WITHDRAWN: timeOff,
    BALANCE_UPDATED: { ...member, value: "2", note: "", updatedBy: "user" },
    EXPENSE_CREATED: expense,
    EXPENSE_RESTORED: expense,
    EXPENSE_UPDATED: expense,
    EXPENSE_DELETED: expense,
    ASSIGNMENT_CREATED: assignment,
    ASSIGNMENT_PUBLISHED: assignment,
    ASSIGNMENT_UPDATED: assignment,
    ASSIGNMENT_DELETED: assignment,
    USER_GROUP_CREATED: group,
    USER_GROUP_UPDATED: group,
    USER_GROUP_DELETED: group,
    BILLABLE_RATE_UPDATED: rate,
    COST_RATE_UPDATED: rate,
} satisfies { [K in WebhookEventName]: Omit<WebhookEventOf<K>, "event"> };

describe("webhook payload codecs", () => {
    it("reports evidence for each event without transferring it to other events in the same family", () => {
        expect(Object.keys(WEBHOOK_PAYLOAD_EVIDENCE)).toEqual(CLOCKIFY_WEBHOOK_EVENT_NAMES);
        expect(Object.isFrozen(WEBHOOK_PAYLOAD_EVIDENCE)).toBe(true);
        expect(Object.values(WEBHOOK_PAYLOAD_EVIDENCE).filter((e) => e === "unverified")).toHaveLength(8);
        expect(WEBHOOK_PAYLOAD_EVIDENCE.NEW_TAG).toBe("recorded");
        expect(WEBHOOK_PAYLOAD_EVIDENCE.TAG_UPDATED).toBe("recorded");
        expect(WEBHOOK_PAYLOAD_EVIDENCE.TIME_ENTRY_SPLIT).toBe("recorded");
        expect(WEBHOOK_PAYLOAD_EVIDENCE.USER_JOINED_WORKSPACE).toBe("unverified");
    });

    it.each(CLOCKIFY_WEBHOOK_EVENT_NAMES)("%s validates the matching structure", (event) => {
        const payload = examples[event];
        expect(decodeWebhookPayload(event, payload)).toEqual({
            ok: true, event, payload, evidence: WEBHOOK_PAYLOAD_EVIDENCE[event],
        });
        const wrongTypes = Object.fromEntries(Object.keys(payload).map((key) => [key, 1234]));
        for (const invalid of [null, [], 0, "text", {}, { unrelated: true }, wrongTypes]) {
            expect(decodeWebhookPayload(event, invalid)).toMatchObject({
                ok: false, reason: "invalid-payload", message: expect.any(String),
            });
        }
    });

    it("preserves sparse and extra fields and narrows both literal and dynamic events", () => {
        const payload = Object.freeze({ name: "tag", extra: 42 });
        const tag = decodeWebhookPayload("NEW_TAG", payload);
        expect(tag.ok && tag.payload).toBe(payload);
        if (tag.ok) expectTypeOf(tag.payload).toEqualTypeOf<WebhookPayloadTag>();
        const decode = (event: WebhookEventName) => decodeWebhookPayload(event, entry);
        const result = decode("NEW_TIME_ENTRY");
        if (result.ok && result.event === "NEW_TIME_ENTRY") {
            expectTypeOf(result.payload).toEqualTypeOf<Omit<WebhookEventOf<"NEW_TIME_ENTRY">, "event">>();
            expect(result.payload).not.toHaveProperty("isLocked");
        }
    });

    it.each(["NEW_APPROVAL_REQUEST", "APPROVAL_REQUEST_STATUS_UPDATED"] as const)("%s requires one consistent owner", event => {
        const { ownerId, ...fields } = approval;
        const owner = examples.NEW_APPROVAL_REQUEST.owner;
        expect(decodeWebhookPayload(event, fields).ok).toBe(false);
        expect(decodeWebhookPayload(event, { ...fields, owner }).ok).toBe(true);
        expect(decodeWebhookPayload(event, { ...fields, ownerId }).ok).toBe(true);
        expect(decodeWebhookPayload(event, { ...fields, owner, ownerId }).ok).toBe(true);
        expect(decodeWebhookPayload(event, { ...fields, owner, ownerId: "other" }).ok).toBe(false);
    });

    it.each(["NEW_TIMER_STARTED", "TIME_ENTRY_UPDATED", "TIME_ENTRY_DELETED", "TIME_ENTRY_RESTORED", "TIME_ENTRY_SPLIT"] as const)(
        "%s requires each field omitted by the sparse examples", event => {
            for (const key of ["isLocked", "hourlyRate", "costRate", "customFieldValues"]) {
                expect(decodeWebhookPayload(event, { ...examples[event], [key]: undefined }).ok).toBe(false);
            }
        },
    );

    it.each(["NEW_TIME_ENTRY", "NEW_TIMER_STARTED", "TIME_ENTRY_UPDATED", "TIME_ENTRY_DELETED", "TIME_ENTRY_RESTORED", "TIME_ENTRY_SPLIT"] as const)(
        "%s accepts an entry without a description, project, tags or task as Clockify sends it", event => {
            const bare = {
                ...fullEntry, description: null, projectId: null, project: null, task: null, tags: [],
                ...(event === "TIME_ENTRY_SPLIT" && { taskId: null, tagIds: null }),
            };
            expect(decodeWebhookPayload(event, bare).ok).toBe(true);
        },
    );

    it("checks taskId and tagIds only on TIME_ENTRY_SPLIT, the one entry event that has them", () => {
        for (const wrong of [{ tagIds: 42 }, { tagIds: [42] }, { taskId: 42 }, { tagIds: undefined }, { taskId: undefined }]) {
            expect(decodeWebhookPayload("TIME_ENTRY_SPLIT", { ...examples.TIME_ENTRY_SPLIT, ...wrong }).ok).toBe(false);
        }
        expect(decodeWebhookPayload("TIME_ENTRY_UPDATED", { ...fullEntry, tagIds: 42 }).ok).toBe(true);
    });

    const timeOffEvents = CLOCKIFY_WEBHOOK_EVENT_NAMES.filter((event) => event.startsWith("TIME_OFF_REQUEST"));
    const half = { start: "2026-05-19T09:00:00Z", end: "2026-05-19T13:00:00Z" };
    const halfDay = <T>(halfDayHours: T) => ({
        ...timeOff, timeOffPeriod: { period: dateRange, halfDay: true, halfDayPeriod: "FIRST_HALF", halfDayHours },
    });

    it.each(timeOffEvents)("%s accepts a half day with its start and end", (event) => {
        for (const hours of [half, null, 4, undefined]) expect(decodeWebhookPayload(event, halfDay(hours)).ok).toBe(true);
        for (const hours of ["4", [], {}, { start: half.start }, { start: 9, end: 13 }]) {
            expect(decodeWebhookPayload(event, halfDay(hours)).ok).toBe(false);
        }
    });

    it("hands the hours of a half day to a typed handler", async () => {
        const { headers, body } = createTestDelivery({
            event: "TIME_OFF_REQUEST_APPROVED", payload: halfDay(half), token: "whsec_test",
        });
        const seen: unknown[] = [];
        const receiver = createWebhookReceiver({
            expectedToken: "whsec_test",
            handlers: {
                TIME_OFF_REQUEST_APPROVED: (event, delivery) => {
                    expect(decodeWebhookPayload("TIME_OFF_REQUEST_APPROVED", delivery.payload).ok).toBe(true);
                    const hours = event.timeOffPeriod.halfDayHours;
                    if (typeof hours === "object" && hours !== null) seen.push([hours.start, hours.end]);
                },
            },
        });
        expect((await receiver.receive({ headers, payload: body })).status).toBe(200);
        expect(seen).toEqual([[half.start, half.end]]);
    });

    const weekend = [{ date: "2026-05-23T00:00:00Z", type: "WEEKEND" }];

    // No recorded delivery has these values. The API answers the same record with them, in the row named here of a file
    // under spec/evidence/recordings. No answer about a time-off request has excludeDays: its form is that of an assignment.
    it.each<[WebhookEventName, object, object, string]>([
        ["ASSIGNMENT_CREATED", { excludeDays: weekend }, { excludeDays: [{ type: "WEEKEND" }] }, "admin-domain-scheduling.json create.weekend"],
        ["TIME_OFF_REQUESTED", { excludeDays: weekend }, { excludeDays: [1] }, "taken over from assignments"],
        ["ASSIGNMENT_UPDATED", { hoursPerDay: null }, { hoursPerDay: "8" }, "admin-domain-scheduling.json update.least"],
        ["EXPENSE_CREATED", { projectId: null }, { projectId: undefined }, "live-empty-report-filters.json expense.without-project"],
        ["EXPENSE_UPDATED", { notes: null }, { notes: 1 }, "probe-project-records.json project-expense"],
        ["INVOICE_UPDATED", { note: null }, { note: undefined }, "live-empty-texts.json invoice.updated.note.null"],
        ["INVOICE_UPDATED", { subject: null }, { subject: undefined }, "live-empty-texts.json invoice.updated.subject.null"],
        ["INVOICE_UPDATED", { clientId: null }, { clientId: undefined }, "directory-clients.json delete.billed.invoice"],
        ["INVOICE_UPDATED", { clientName: null }, { clientName: 1 }, "directory-clients.json delete.billed.invoice"],
        ["NEW_INVOICE", { clientAddress: null }, { clientAddress: 1 }, "directory-clients.json delete.billed.invoice"],
        ["PROJECT_UPDATED", { hourlyRate: null }, { hourlyRate: 100 }, "probe-project-lists.json project-hourly-rate-null"],
    ])("%s accepts %j and refuses %j (%s)", (event, answered, wrong) => {
        expect(decodeWebhookPayload(event, { ...examples[event], ...answered }).ok).toBe(true);
        expect(decodeWebhookPayload(event, { ...examples[event], ...wrong }).ok).toBe(false);
    });

    it("requires payload fields to come from the delivery itself", () => {
        const inherited: unknown = Object.create(named);
        expect(decodeWebhookPayload("NEW_TAG", inherited)).toMatchObject({ ok: false, reason: "invalid-payload" });
        const sparse = new Array<object>(1);
        expect(decodeWebhookPayload("NEW_TIME_ENTRY", { ...entry, tags: sparse }).ok).toBe(false);
    });

    it("refuses an unknown or conflicting event before interpreting its payload", () => {
        for (const field of ["event", "eventType"]) {
            expect(decodeWebhookPayload("NEW_TAG", { ...named, [field]: "NEW_CLIENT" })).toMatchObject({
                ok: false, reason: "event-mismatch",
            });
        }
        // @ts-expect-error: JavaScript can pass a name outside the event union
        expect(decodeWebhookPayload("toString", named)).toMatchObject({ ok: false, reason: "event-mismatch" });
        expect(decodeWebhookPayload("NEW_TAG", { ...named, event: "NEW_TAG" }).ok).toBe(true);
    });

    it("rejects values that coerce to an event name", () => {
        for (const event of [["NEW_TAG"], { toString: () => "NEW_TAG" }, null]) {
            // @ts-expect-error JavaScript callers can pass values outside the event union.
            expect(decodeWebhookPayload(event, named)).toMatchObject({ ok: false, reason: "event-mismatch" });
        }
    });

    it("does not accept an inherited workspace ID for an event without a workspace field", () => {
        const task: unknown = Object.assign(Object.create({ workspaceId }), named);
        expect(decodeWebhookPayload("NEW_TASK", task, { workspaceId })).toMatchObject({
            ok: false, reason: "workspace-mismatch",
        });
        expect(decodeWebhookPayload("NEW_TASK", { ...named, workspaceId }, { workspaceId }).ok).toBe(true);
    });

    it("requires a matching top-level workspace when requested", () => {
        expect(decodeWebhookPayload("NEW_PROJECT", project, { workspaceId }).ok).toBe(true);
        for (const payload of [named, { ...named, workspaceId: "other" }]) {
            expect(decodeWebhookPayload("NEW_TAG", payload, { workspaceId })).toMatchObject({
                ok: false, reason: "workspace-mismatch",
            });
        }
    });

    it.each([
        ["NEW_TIME_ENTRY", { ...entry, timeInterval: { start: dateRange.start } }],
        ["NEW_TIME_ENTRY", { ...entry, project: { billable: 1 } }],
        ["NEW_TIME_ENTRY", { ...entry, customFieldValues: [{ customFieldId: "field" }] }],
        ["NEW_TIME_ENTRY", { ...entry, tags: [{ name: false }] }],
        ["NEW_PROJECT", { ...project, estimate: { type: "unknown" } }],
        ["NEW_PROJECT", { ...project, hourlyRate: { amount: Infinity, currency: "USD" } }],
        ["NEW_APPROVAL_REQUEST", { ...approval, owner: { userId: "user" } }],
        ["APPROVAL_REQUEST_STATUS_UPDATED", { ...approval, status: { ...approval.status, updatedByUserName: 42 } }],
        ["TIME_OFF_REQUEST_STARTED", { ...timeOff, timeOffPeriod: { period: [] } }],
        ["NEW_INVOICE", { ...invoice, items: [{ ...invoice.items[0], entityIds: [1] }] }],
        ["USER_EMAIL_CHANGED", user],
        ["COST_RATE_UPDATED", { ...rate, modifiedEntity: { ...rate.modifiedEntity, costRate: { amount: "1" } } }],
    ] as const)("rejects a malformed nested or event-specific field on %s", (event, payload) => {
        expect(decodeWebhookPayload(event, payload)).toMatchObject({ ok: false, reason: "invalid-payload" });
    });
});
