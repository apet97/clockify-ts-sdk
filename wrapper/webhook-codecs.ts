import { isRecord } from "./internal/is-record.js";
import type { ClockifyApi } from "./src/index.js";
import {
    CLOCKIFY_WEBHOOK_EVENT_NAMES, type WebhookEventName, type WebhookEventOf, type WebhookExcludedDay, type WebhookPayloadRatedMember,
    type WebhookPayloadRatedProject,
} from "./webhook-events.js";

export type PayloadEvidence = "recorded" | "documented" | "constructed" | "unverified";

// Events with at least one redacted live delivery: tests/fixtures/webhook-events/new-tag.json and
// new-time-entry.json, one file per event under spec/evidence/webhook-deliveries (recorded 2026-12-20), and the
// deliveries of each change of a run under spec/evidence/webhook-log (read from Clockify's delivery log, 2026-12-22).
const recorded: readonly WebhookEventName[] = [
    "APPROVAL_REQUEST_STATUS_UPDATED", "ASSIGNMENT_CREATED", "ASSIGNMENT_DELETED", "ASSIGNMENT_PUBLISHED",
    "ASSIGNMENT_UPDATED", "BALANCE_UPDATED", "BILLABLE_RATE_UPDATED", "CLIENT_DELETED", "CLIENT_UPDATED",
    "COST_RATE_UPDATED", "EXPENSE_CREATED", "EXPENSE_DELETED", "EXPENSE_RESTORED", "EXPENSE_UPDATED", "INVOICE_UPDATED",
    "NEW_APPROVAL_REQUEST", "NEW_CLIENT", "NEW_INVOICE", "NEW_PROJECT", "NEW_TAG", "NEW_TASK", "NEW_TIMER_STARTED",
    "NEW_TIME_ENTRY", "PROJECT_DELETED", "PROJECT_UPDATED", "TAG_DELETED", "TAG_UPDATED", "TASK_DELETED",
    "TASK_UPDATED", "TIMER_STOPPED", "TIME_ENTRY_DELETED", "TIME_ENTRY_RESTORED", "TIME_ENTRY_SPLIT", "TIME_ENTRY_UPDATED", "TIME_OFF_REQUESTED",
    "TIME_OFF_REQUEST_APPROVED", "TIME_OFF_REQUEST_REJECTED", "TIME_OFF_REQUEST_WITHDRAWN",
    "USER_ACTIVATED_ON_WORKSPACE", "USER_DEACTIVATED_ON_WORKSPACE", "USER_GROUP_CREATED", "USER_GROUP_DELETED",
    "USER_GROUP_UPDATED",
];
const fixtures: Partial<Record<WebhookEventName, PayloadEvidence>> = Object.fromEntries(recorded.map((event) => [event, "recorded"]));

/**
 * Evidence for each event's payload shape. Every recorded event decodes its redacted delivery in tests;
 * the remaining events are unverified because no public API call could drive them without inviting,
 * deleting or renaming a real user, or they have no public trigger (time-off start and update).
 */
export const WEBHOOK_PAYLOAD_EVIDENCE = Object.freeze(
    Object.fromEntries(CLOCKIFY_WEBHOOK_EVENT_NAMES.map((event) => [event, fixtures[event] ?? "unverified"])) as Record<WebhookEventName, PayloadEvidence>,
);

type WithoutEvent<T> = T extends unknown ? Omit<T, "event"> : never;
type Payload<Name extends WebhookEventName> = WithoutEvent<WebhookEventOf<Name>>;
type Guard<T> = (value: unknown) => value is T;
type Fields<T> = { [K in keyof T]-?: Guard<T[K]> };

function shape<T extends object>(fields: Fields<T>, requireKnownField = false): Guard<T> {
    return (value): value is T => {
        if (!isRecord(value)) return false;
        let matched = false;
        for (const key in fields) {
            const field = value[key];
            if (!fields[key](field)) return false;
            if (field !== undefined) {
                if (!Object.hasOwn(value, key)) return false;
                matched = true;
            }
        }
        return matched || !requireKnownField;
    };
}

const text = (value: unknown): value is string => typeof value === "string";
const number = (value: unknown): value is number => Number.isFinite(value);
const bool = (value: unknown): value is boolean => typeof value === "boolean";
const optional = <T>(check: Guard<T>): Guard<T | undefined> => (value): value is T | undefined =>
    value === undefined || check(value);
const nullable = <T>(check: Guard<T>): Guard<T | null> => (value): value is T | null =>
    value === null || check(value);
const list = <T>(check: Guard<T>): Guard<T[]> => (value): value is T[] => {
    if (!Array.isArray(value)) return false;
    for (const item of value) if (!check(item)) return false;
    return true;
};

const strings = list(text);
const maybeText = optional(text);
const maybeBool = optional(bool);
const nullableText = nullable(text);
const optionalNullableText = optional(nullableText);
const named = { id: maybeText, name: maybeText };
const tag = { ...named, workspaceId: maybeText, archived: maybeBool };
const project = {
    ...tag, clientId: optionalNullableText, clientName: optionalNullableText, duration: optionalNullableText,
    estimate: optional(nullable(shape<ClockifyApi.EstimateDtoV1>({
        estimate: maybeText, type: optional((value): value is "AUTO" | "MANUAL" => value === "AUTO" || value === "MANUAL"),
    }))),
    memberships: optional(list(isRecord)), color: maybeText, billable: maybeBool, public: maybeBool, note: maybeText,
};
const task = {
    ...named, projectId: maybeText, status: maybeText, billable: maybeBool, estimate: maybeText, assigneeIds: optional(strings),
};
const dateRange = shape({ start: text, end: text });
// Every recorded delivery has an empty list. The API answers an assignment over a weekend with { date, type } for each day
// (admin-domain-scheduling.json, create.weekend). No answer about a time-off request has excludeDays: taken over there.
const excludedDay = shape({ date: text, type: text });
const excludedDays = list((value: unknown): value is string | WebhookExcludedDay => text(value) || excludedDay(value));
const customFieldValues = list(shape({
    customFieldId: text, value: (value): value is unknown => value !== undefined, timeEntryId: maybeText, sourceType: maybeText,
}));
const entryFields = {
    id: text, description: nullableText, userId: text, billable: bool,
    projectId: nullableText, workspaceId: text, timeInterval: shape({ start: text, end: nullableText, duration: nullableText }),
    project: optional(nullable(shape(project))), task: optional(nullable(shape(task))), tags: optional(list(shape(tag))),
    user: optional(shape({ ...named, email: maybeText, profilePicture: maybeText })),
};
const fullEntry = { ...entryFields, isLocked: bool, hourlyRate: nullable(number), costRate: nullable(number), customFieldValues };
const timeEntry = shape<Payload<"TIME_ENTRY_UPDATED">>(fullEntry);
const sparseEntry = shape<Payload<"NEW_TIME_ENTRY">>({
    ...entryFields, isLocked: maybeBool, hourlyRate: optional(nullable(number)), costRate: optional(nullable(number)),
    customFieldValues: optional(customFieldValues),
});
const projectPayload = shape<Payload<"NEW_PROJECT">>({
    ...project, hourlyRate: optional(nullable(shape({ amount: number, currency: maybeText }))),
}, true);
const tagPayload = shape<Payload<"NEW_TAG">>(tag, true);
const taskPayload = shape<Payload<"NEW_TASK">>(task, true);
const client = shape<Payload<"NEW_CLIENT">>({
    ...tag, address: optionalNullableText, email: optionalNullableText, note: optionalNullableText,
}, true);
const invoice = shape<Payload<"NEW_INVOICE">>({
    id: text, number: text, status: text, issuedDate: text, dueDate: text, subtotal: number, discount: number,
    tax: number, tax2: number, discountAmount: number, taxAmount: number, tax2Amount: number, amount: number,
    currency: text, subject: nullableText, note: nullableText, clientId: nullableText, clientName: optionalNullableText,
    clientAddress: optionalNullableText, userId: text,
    items: list(shape({
        order: number, quantity: number, description: text, unitPrice: number, amount: number,
        itemType: nullableText, entityIds: optional(strings),
    })),
});
const userFields = { id: text, email: text, name: text, profilePicture: maybeText, settings: optional(isRecord) };
const user = shape<Payload<"USER_UPDATED">>(userFields);
const approvalFields = shape({
    id: text, workspaceId: text, dateRange, ownerId: maybeText,
    owner: optional(shape({ userId: text, userName: text, timeZone: maybeText, timezone: maybeText, startOfWeek: text })),
    status: shape({
        state: text, updatedBy: text, updatedByUserName: maybeText, updatedAt: text,
        updatedAtTimeZone: optionalNullableText, note: nullableText, currentApprovalLevel: optional(number),
    }),
});
function approval(value: unknown): value is Payload<"NEW_APPROVAL_REQUEST"> {
    if (!approvalFields(value)) return false;
    const { owner, ownerId } = value;
    return owner ? ownerId === undefined || ownerId === owner.userId : ownerId !== undefined;
}
const member = { workspaceId: text, userId: text };
// No recorded delivery is about a half day. The API answers each half-day request with { start, end }
// (spec/evidence/recordings), so the event is inferred to carry the same.
const halfDayHours = (value: unknown): value is { start: string; end: string } | number => number(value) || dateRange(value);
// The payload types mark these fields as deprecated. A delivery that carries one still passes.
const oldHalfDay = { halfDay: maybeBool };
const oldExpenseId = { expenseId: maybeText };
const oldAssignmentId = { assignmentId: maybeText };
const timeOff = shape<Payload<"TIME_OFF_REQUESTED">>({
    ...member, id: text, policyId: text, timeZone: text, ...oldHalfDay,
    timeOffPeriod: shape({
        period: dateRange, halfDay: maybeBool, halfDayPeriod: maybeText, halfDayHours: optional(nullable(halfDayHours)),
    }),
    note: nullableText, balanceDiff: number, createdAt: text, requesterUserId: text, excludeDays: excludedDays,
    negativeBalanceUsed: number, balanceValueAtRequest: number,
    status: shape({
        statusType: text, changedByUserId: nullableText, changedByUserName: nullableText, changedAt: nullableText, note: nullableText,
    }),
});
const expenseFields = { ...member, projectId: nullableText, categoryId: text };
const expenseBody = {
    ...expenseFields, id: text, date: text, taskId: optionalNullableText, notes: nullableText, quantity: number,
    billable: bool, fileId: text, fileUrl: maybeText, total: number, locked: maybeBool,
};
const expense = shape<Payload<"EXPENSE_CREATED">>(expenseBody);
const expenseChange = shape<Payload<"EXPENSE_UPDATED">>({ ...expenseBody, ...oldExpenseId });
const assignment = shape<Payload<"ASSIGNMENT_CREATED">>({
    ...member, id: text, projectId: text, taskId: optionalNullableText, period: optional(dateRange),
    hoursPerDay: optional(nullable(number)), startTime: optionalNullableText, note: optionalNullableText,
    excludeDays: optional(excludedDays), includeNonWorkingDays: maybeBool, published: maybeBool, billable: maybeBool,
    publishedBy: optionalNullableText, ...oldAssignmentId,
});
const group = shape({ id: text, name: text, workspaceId: text, userIds: strings, teamManagers: strings });
const amount = shape({ amount: number });
const rates = { hourlyRate: nullable(amount), costRate: nullable(amount) };
const ratedMember = shape<WebhookPayloadRatedMember>({
    ...rates, userId: text, targetId: text, membershipType: text, membershipStatus: text,
});
const ratedProject = shape<WebhookPayloadRatedProject>({ ...project, ...rates, id: text, name: text });
const rate = shape<Payload<"COST_RATE_UPDATED">>({
    workspaceId: text, rateChangeSource: text, currency: shape({ id: text, code: text }), amount: number, since: text,
    modifiedEntity: (value): value is WebhookPayloadRatedMember | WebhookPayloadRatedProject => ratedMember(value) || ratedProject(value),
});

const codecs: { [Name in WebhookEventName]: Guard<Payload<Name>> } = {
    NEW_TIMER_STARTED: timeEntry,
    TIMER_STOPPED: sparseEntry,
    NEW_TIME_ENTRY: sparseEntry,
    TIME_ENTRY_UPDATED: timeEntry,
    TIME_ENTRY_DELETED: timeEntry,
    TIME_ENTRY_RESTORED: timeEntry,
    TIME_ENTRY_SPLIT: shape({ ...fullEntry, taskId: nullableText, tagIds: nullable(strings) }),
    NEW_PROJECT: projectPayload,
    PROJECT_UPDATED: projectPayload,
    PROJECT_DELETED: projectPayload,
    NEW_TASK: taskPayload,
    TASK_UPDATED: taskPayload,
    TASK_DELETED: taskPayload,
    NEW_CLIENT: client,
    CLIENT_UPDATED: client,
    CLIENT_DELETED: client,
    NEW_TAG: tagPayload,
    TAG_UPDATED: tagPayload,
    TAG_DELETED: tagPayload,
    NEW_INVOICE: invoice,
    INVOICE_UPDATED: invoice,
    USER_JOINED_WORKSPACE: user,
    USER_DELETED_FROM_WORKSPACE: user,
    USER_DEACTIVATED_ON_WORKSPACE: user,
    USER_ACTIVATED_ON_WORKSPACE: user,
    USER_EMAIL_CHANGED: shape({ ...userFields, oldEmail: text }),
    USER_UPDATED: user,
    USERS_INVITED_TO_WORKSPACE: shape({ workspaceId: text, inviter: user, invitedUserEmails: strings }),
    LIMITED_USERS_ADDED_TO_WORKSPACE: shape({ workspaceId: text, inviter: user, invitedUserNames: strings }),
    NEW_APPROVAL_REQUEST: approval,
    APPROVAL_REQUEST_STATUS_UPDATED: approval,
    TIME_OFF_REQUESTED: timeOff,
    TIME_OFF_REQUEST_STARTED: timeOff,
    TIME_OFF_REQUEST_UPDATED: timeOff,
    TIME_OFF_REQUEST_APPROVED: timeOff,
    TIME_OFF_REQUEST_REJECTED: timeOff,
    TIME_OFF_REQUEST_WITHDRAWN: timeOff,
    BALANCE_UPDATED: shape({ ...member, value: text, note: text, updatedBy: text }),
    EXPENSE_CREATED: expense,
    EXPENSE_RESTORED: expense,
    EXPENSE_UPDATED: expenseChange,
    EXPENSE_DELETED: expenseChange,
    ASSIGNMENT_CREATED: assignment,
    ASSIGNMENT_PUBLISHED: assignment,
    ASSIGNMENT_UPDATED: assignment,
    ASSIGNMENT_DELETED: assignment,
    USER_GROUP_CREATED: group,
    USER_GROUP_UPDATED: group,
    USER_GROUP_DELETED: group,
    BILLABLE_RATE_UPDATED: rate,
    COST_RATE_UPDATED: rate,
};

export type WebhookDecodeResult<Name extends WebhookEventName = WebhookEventName> =
    | { [K in Name]: { ok: true; event: K; payload: Payload<K>; evidence: PayloadEvidence } }[Name]
    | { ok: false; reason: "invalid-payload" | "event-mismatch" | "workspace-mismatch"; message: string };

type DecodeOptions = { workspaceId?: string | undefined };

// NEW_INVOICE, INVOICE_UPDATED, USER_ACTIVATED_ON_WORKSPACE and USER_DEACTIVATED_ON_WORKSPACE were recorded
// without a top-level workspaceId. The other four user events share that user payload and are inferred, not
// recorded. The caller has already tied the delivery to its workspace (signed token or webhook secret), so a
// missing field is accepted for these events.
const WITHOUT_WORKSPACE_ID: ReadonlySet<WebhookEventName> = new Set<WebhookEventName>([
    "NEW_INVOICE", "INVOICE_UPDATED", "USER_JOINED_WORKSPACE", "USER_DELETED_FROM_WORKSPACE",
    "USER_DEACTIVATED_ON_WORKSPACE", "USER_ACTIVATED_ON_WORKSPACE", "USER_EMAIL_CHANGED", "USER_UPDATED",
]);

/**
 * Validate a parsed delivery without changing its fields. With workspaceId, a payload's workspaceId must
 * match; it may be missing only for the invoice and user events (four recorded without one, four inferred).
 */
export function decodeWebhookPayload<Name extends WebhookEventName>(
    event: Name,
    payload: unknown,
    options?: DecodeOptions,
): WebhookDecodeResult<Name>;
export function decodeWebhookPayload(event: WebhookEventName, payload: unknown, options: DecodeOptions = {}) {
    if (!text(event) || !Object.hasOwn(codecs, event) || (isRecord(payload) &&
        ((payload.event !== undefined && payload.event !== event) ||
        (payload.eventType !== undefined && payload.eventType !== event)))) {
        return { ok: false, reason: "event-mismatch", message: "Unknown or conflicting webhook event." };
    }
    if (options.workspaceId !== undefined && isRecord(payload) &&
        (Object.hasOwn(payload, "workspaceId") ? payload.workspaceId !== options.workspaceId : !WITHOUT_WORKSPACE_ID.has(event))) {
        return { ok: false, reason: "workspace-mismatch", message: "Missing or conflicting webhook workspace." };
    }
    if (!codecs[event](payload)) {
        return { ok: false, reason: "invalid-payload", message: "Invalid payload for " + event + "." };
    }
    return { ok: true, event, payload, evidence: WEBHOOK_PAYLOAD_EVIDENCE[event] };
}
