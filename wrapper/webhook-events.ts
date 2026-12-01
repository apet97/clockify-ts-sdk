/**
 * Typed discriminated union of all 50 Clockify webhook event payloads.
 *
 * Categories (13) and event counts:
 *   TimeEntry   (8)  NEW_TIMER_STARTED, TIMER_STOPPED, NEW_TIME_ENTRY,
 *                    TIME_ENTRY_UPDATED, TIME_ENTRY_DELETED, TIME_ENTRY_RESTORED,
 *                    TIME_ENTRY_SPLIT, TIME_ENTRY_BATCH_DELETED
 *   Project     (3)  NEW_PROJECT, PROJECT_UPDATED, PROJECT_DELETED
 *   Task        (3)  NEW_TASK, TASK_UPDATED, TASK_DELETED
 *   Client      (3)  NEW_CLIENT, CLIENT_UPDATED, CLIENT_DELETED
 *   Tag         (3)  NEW_TAG, TAG_UPDATED, TAG_DELETED
 *   Invoice     (2)  NEW_INVOICE, INVOICE_UPDATED
 *   User        (8)  USER_JOINED_WORKSPACE, USER_DELETED_FROM_WORKSPACE,
 *                    USER_DEACTIVATED_ON_WORKSPACE, USER_ACTIVATED_ON_WORKSPACE,
 *                    USER_EMAIL_CHANGED, USER_UPDATED,
 *                    USERS_INVITED_TO_WORKSPACE, LIMITED_USERS_ADDED_TO_WORKSPACE
 *   Approval    (2)  NEW_APPROVAL_REQUEST, APPROVAL_REQUEST_STATUS_UPDATED
 *   TimeOff     (5)  TIME_OFF_REQUESTED, TIME_OFF_REQUEST_APPROVED,
 *                    TIME_OFF_REQUEST_REJECTED, TIME_OFF_REQUEST_WITHDRAWN,
 *                    BALANCE_UPDATED
 *   Expense     (4)  EXPENSE_CREATED, EXPENSE_RESTORED, EXPENSE_UPDATED,
 *                    EXPENSE_DELETED
 *   Assignment  (4)  ASSIGNMENT_CREATED, ASSIGNMENT_PUBLISHED,
 *                    ASSIGNMENT_UPDATED, ASSIGNMENT_DELETED
 *   UserGroup   (3)  USER_GROUP_CREATED, USER_GROUP_UPDATED, USER_GROUP_DELETED
 *   Rate        (2)  BILLABLE_RATE_UPDATED, COST_RATE_UPDATED
 *
 * Total: 50 events.
 *
 * Ported from the reference catalog at
 * `clockify-typescript-sdk/src/webhook-payloads.ts`, adapted to use
 * locally generated types from `./src/api/types/`. Types not cleanly emitted
 * by the generator (e.g., approval/time-off status shapes, invoice line items,
 * rate-change payloads) are inline-defined here.
 *
 * UNVERIFIED SHAPE (no live probe): this flat, `event`-discriminated model
 * and `wrapper/tests/fixtures/webhook-events/*.json`'s synthesized envelope
 * shape (`{webhookEvent, payloadType, payload}`) come from two different
 * unverified sources and disagree — including the discriminant field name
 * itself (`event` here vs. `webhookEvent` in the fixtures). Neither has been
 * confirmed against a real Clockify delivery. `constructEvent`'s tests
 * already work around this by passing an explicit `TPayload` type argument
 * for every fixture rather than relying on this default. See
 * `spec/evidence/discrepancies.md` ("webhook.payload-shape.flat-vs-envelope")
 * before depending on either shape, and pass an explicit `TPayload` to
 * `constructEvent` rather than trusting this default until a live probe
 * resolves it.
 */

export interface ClockifyWebhookTimeInterval {
    start: string;
    end: string | null;
    duration: string | null;
}

export interface ClockifyWebhookCustomFieldValue {
    customFieldId: string;
    value: unknown;
    timeEntryId?: string | undefined;
    sourceType?: string | undefined;
}

export interface ClockifyWebhookApprovalOwner {
    userId: string;
    userName: string;
    timezone: string;
    startOfWeek: string;
}

export interface ClockifyWebhookApprovalStatus {
    state: string;
    updatedBy: string;
    updatedByUserName: string;
    updatedAt: string;
    note: string;
}

export interface ClockifyWebhookTimeOffStatus {
    statusType: string;
    changedByUserId: string | null;
    changedByUserName: string | null;
    changedAt: string | null;
    note: string | null;
}

export interface WebhookPayloadEmbeddedProject {
    id?: string | undefined;
    name?: string | undefined;
    workspaceId?: string | undefined;
    clientId?: string | undefined;
    clientName?: string | undefined;
    color?: string | undefined;
    archived?: boolean | undefined;
    billable?: boolean | undefined;
    public?: boolean | undefined;
    note?: string | undefined;
}

export interface WebhookPayloadEmbeddedTask {
    id?: string | undefined;
    name?: string | undefined;
    projectId?: string | undefined;
    status?: string | undefined;
    billable?: boolean | undefined;
    estimate?: string | undefined;
    assigneeIds?: string[] | undefined;
}

export interface WebhookPayloadEmbeddedUser {
    id?: string | undefined;
    name?: string | undefined;
    email?: string | undefined;
    profilePicture?: string | undefined;
}

export interface WebhookPayloadEmbeddedTag {
    id?: string | undefined;
    name?: string | undefined;
    workspaceId?: string | undefined;
    archived?: boolean | undefined;
}

export interface WebhookPayloadTimeEntry {
    id: string;
    description: string;
    tagIds: string[];
    userId: string;
    billable: boolean;
    taskId: string | null;
    projectId: string | null;
    timeInterval: ClockifyWebhookTimeInterval;
    workspaceId: string;
    isLocked: boolean;
    hourlyRate: number | null;
    costRate: number | null;
    customFieldValues: ClockifyWebhookCustomFieldValue[];
    project?: WebhookPayloadEmbeddedProject | undefined;
    task?: WebhookPayloadEmbeddedTask | undefined;
    user?: WebhookPayloadEmbeddedUser | undefined;
    tags?: WebhookPayloadEmbeddedTag[] | undefined;
}

export interface WebhookEventNewTimerStarted extends WebhookPayloadTimeEntry {
    event: "NEW_TIMER_STARTED";
}

export interface WebhookEventTimerStopped extends WebhookPayloadTimeEntry {
    event: "TIMER_STOPPED";
}

export interface WebhookEventNewTimeEntry extends WebhookPayloadTimeEntry {
    event: "NEW_TIME_ENTRY";
}

export interface WebhookEventTimeEntryUpdated extends WebhookPayloadTimeEntry {
    event: "TIME_ENTRY_UPDATED";
}

export interface WebhookEventTimeEntryDeleted extends WebhookPayloadTimeEntry {
    event: "TIME_ENTRY_DELETED";
}

export interface WebhookEventTimeEntryRestored extends WebhookPayloadTimeEntry {
    event: "TIME_ENTRY_RESTORED";
}

export interface WebhookEventTimeEntrySplit extends WebhookPayloadTimeEntry {
    event: "TIME_ENTRY_SPLIT";
}

export interface WebhookEventTimeEntryBatchDeleted {
    event: "TIME_ENTRY_BATCH_DELETED";
    [key: string]: unknown;
}

export interface WebhookPayloadProject extends WebhookPayloadEmbeddedProject {
    hourlyRate?:
        | {
              amount: number;
              currency: string;
          }
        | undefined;
}

export interface WebhookEventNewProject extends WebhookPayloadProject {
    event: "NEW_PROJECT";
}

export interface WebhookEventProjectUpdated extends WebhookPayloadProject {
    event: "PROJECT_UPDATED";
}

export interface WebhookEventProjectDeleted extends WebhookPayloadProject {
    event: "PROJECT_DELETED";
}

export type WebhookPayloadTask = WebhookPayloadEmbeddedTask;

export interface WebhookEventNewTask extends WebhookPayloadTask {
    event: "NEW_TASK";
}

export interface WebhookEventTaskUpdated extends WebhookPayloadTask {
    event: "TASK_UPDATED";
}

export interface WebhookEventTaskDeleted extends WebhookPayloadTask {
    event: "TASK_DELETED";
}

export interface WebhookPayloadClient {
    id?: string | undefined;
    name?: string | undefined;
    workspaceId?: string | undefined;
    archived?: boolean | undefined;
    address?: string | null | undefined;
    email?: string | null | undefined;
    note?: string | null | undefined;
}

export interface WebhookEventNewClient extends WebhookPayloadClient {
    event: "NEW_CLIENT";
}

export interface WebhookEventClientUpdated extends WebhookPayloadClient {
    event: "CLIENT_UPDATED";
}

export interface WebhookEventClientDeleted extends WebhookPayloadClient {
    event: "CLIENT_DELETED";
}

export interface WebhookPayloadTag {
    id?: string | undefined;
    name?: string | undefined;
    workspaceId?: string | undefined;
    archived?: boolean | undefined;
}

export interface WebhookEventNewTag extends WebhookPayloadTag {
    event: "NEW_TAG";
}

export interface WebhookEventTagUpdated extends WebhookPayloadTag {
    event: "TAG_UPDATED";
}

export interface WebhookEventTagDeleted extends WebhookPayloadTag {
    event: "TAG_DELETED";
}

export interface WebhookInvoiceItem {
    order: number;
    quantity: number;
    description: string;
    unitPrice: number;
    amount: number;
    itemType: string | null;
    timeEntryIds: string[];
}

export interface WebhookPayloadInvoice {
    id: string;
    number: string;
    status: string;
    issuedDate: string;
    dueDate: string;
    subtotal: number;
    discount: number;
    tax: number;
    tax2: number;
    discountAmount: number;
    taxAmount: number;
    tax2Amount: number;
    amount: number;
    currency: string;
    subject: string;
    note: string;
    clientId: string;
    clientName: string;
    clientAddress: string;
    userId: string;
    items: WebhookInvoiceItem[];
}

export interface WebhookEventNewInvoice extends WebhookPayloadInvoice {
    event: "NEW_INVOICE";
}

export interface WebhookEventInvoiceUpdated extends WebhookPayloadInvoice {
    event: "INVOICE_UPDATED";
}

export interface WebhookPayloadUser {
    id: string;
    email: string;
    name: string;
    profilePicture?: string | undefined;
    settings?: Record<string, unknown> | undefined;
}

export interface WebhookEventUserJoinedWorkspace extends WebhookPayloadUser {
    event: "USER_JOINED_WORKSPACE";
}

export interface WebhookEventUserDeletedFromWorkspace extends WebhookPayloadUser {
    event: "USER_DELETED_FROM_WORKSPACE";
}

export interface WebhookEventUserDeactivatedOnWorkspace extends WebhookPayloadUser {
    event: "USER_DEACTIVATED_ON_WORKSPACE";
}

export interface WebhookEventUserActivatedOnWorkspace extends WebhookPayloadUser {
    event: "USER_ACTIVATED_ON_WORKSPACE";
}

export interface WebhookEventUserEmailChanged extends WebhookPayloadUser {
    event: "USER_EMAIL_CHANGED";
    oldEmail: string;
}

export interface WebhookEventUserUpdated extends WebhookPayloadUser {
    event: "USER_UPDATED";
}

export interface WebhookEventUsersInvitedToWorkspace {
    event: "USERS_INVITED_TO_WORKSPACE";
    workspaceId: string;
    inviter: WebhookPayloadUser;
    invitedUserEmails: string[];
}

export interface WebhookEventLimitedUsersAddedToWorkspace {
    event: "LIMITED_USERS_ADDED_TO_WORKSPACE";
    workspaceId: string;
    inviter: WebhookPayloadUser;
    invitedUserNames: string[];
}

export interface WebhookPayloadApproval {
    id: string;
    workspaceId: string;
    dateRange: {
        start: string;
        end: string;
    };
    owner: ClockifyWebhookApprovalOwner;
    status: ClockifyWebhookApprovalStatus;
}

export interface WebhookEventNewApprovalRequest extends WebhookPayloadApproval {
    event: "NEW_APPROVAL_REQUEST";
}

export interface WebhookEventApprovalRequestStatusUpdated extends WebhookPayloadApproval {
    event: "APPROVAL_REQUEST_STATUS_UPDATED";
}

export interface WebhookPayloadTimeOff {
    id: string;
    userId: string;
    workspaceId: string;
    policyId: string;
    timeZone: string;
    halfDay: boolean;
    timeOffPeriod: {
        period: {
            start: string;
            end: string;
        };
    };
    note: string | null;
    status: ClockifyWebhookTimeOffStatus;
    balanceDiff: number;
    createdAt: string;
    requesterUserId: string;
    excludeDays: string[];
    negativeBalanceUsed: number;
    balanceValueAtRequest: number;
}

export interface WebhookEventTimeOffRequested extends WebhookPayloadTimeOff {
    event: "TIME_OFF_REQUESTED";
}

export interface WebhookEventTimeOffRequestApproved extends WebhookPayloadTimeOff {
    event: "TIME_OFF_REQUEST_APPROVED";
}

export interface WebhookEventTimeOffRequestRejected extends WebhookPayloadTimeOff {
    event: "TIME_OFF_REQUEST_REJECTED";
}

export interface WebhookEventTimeOffRequestWithdrawn extends WebhookPayloadTimeOff {
    event: "TIME_OFF_REQUEST_WITHDRAWN";
}

export interface WebhookEventBalanceUpdated {
    event: "BALANCE_UPDATED";
    workspaceId: string;
    userId: string;
    value: string;
    note: string;
    updatedBy: string;
}

export interface WebhookPayloadExpenseCreatedRestored {
    id: string;
    workspaceId: string;
    userId: string;
    date: string;
    projectId: string;
    taskId?: string | null | undefined;
    categoryId: string;
    notes: string;
    quantity: number;
    billable: boolean;
    fileId: string;
    total: number;
    locked?: boolean | undefined;
}

export interface WebhookPayloadExpenseUpdatedDeleted {
    workspaceId: string;
    userId: string;
    projectId: string;
    expenseId: string;
    categoryId: string;
}

export interface WebhookEventExpenseCreated extends WebhookPayloadExpenseCreatedRestored {
    event: "EXPENSE_CREATED";
}

export interface WebhookEventExpenseRestored extends WebhookPayloadExpenseCreatedRestored {
    event: "EXPENSE_RESTORED";
}

export interface WebhookEventExpenseUpdated extends WebhookPayloadExpenseUpdatedDeleted {
    event: "EXPENSE_UPDATED";
}

export interface WebhookEventExpenseDeleted extends WebhookPayloadExpenseUpdatedDeleted {
    event: "EXPENSE_DELETED";
}

export interface WebhookPayloadAssignment {
    workspaceId: string;
    userId: string;
    projectId: string;
    assignmentId: string;
}

export interface WebhookEventAssignmentCreated extends WebhookPayloadAssignment {
    event: "ASSIGNMENT_CREATED";
}

export interface WebhookEventAssignmentPublished extends WebhookPayloadAssignment {
    event: "ASSIGNMENT_PUBLISHED";
}

export interface WebhookEventAssignmentUpdated extends WebhookPayloadAssignment {
    event: "ASSIGNMENT_UPDATED";
}

export interface WebhookEventAssignmentDeleted extends WebhookPayloadAssignment {
    event: "ASSIGNMENT_DELETED";
}

export interface WebhookPayloadUserGroup {
    id: string;
    name: string;
    workspaceId: string;
    userIds: string[];
    teamManagers: string[];
}

export interface WebhookEventUserGroupCreated extends WebhookPayloadUserGroup {
    event: "USER_GROUP_CREATED";
}

export interface WebhookEventUserGroupUpdated extends WebhookPayloadUserGroup {
    event: "USER_GROUP_UPDATED";
}

export interface WebhookEventUserGroupDeleted extends WebhookPayloadUserGroup {
    event: "USER_GROUP_DELETED";
}

export interface WebhookPayloadRate {
    workspaceId: string;
    rateChangeSource: string;
    modifiedEntity: {
        userId: string;
        hourlyRate: {
            amount: number;
        };
        costRate: {
            amount: number;
        };
        targetId: string;
        membershipType: string;
        membershipStatus: string;
    };
    currency: {
        id: string;
        code: string;
    };
    amount: number;
    since: string;
}

export interface WebhookEventBillableRateUpdated extends WebhookPayloadRate {
    event: "BILLABLE_RATE_UPDATED";
}

export interface WebhookEventCostRateUpdated extends WebhookPayloadRate {
    event: "COST_RATE_UPDATED";
}

export type ClockifyWebhookEvent =
    | WebhookEventNewTimerStarted
    | WebhookEventTimerStopped
    | WebhookEventNewTimeEntry
    | WebhookEventTimeEntryUpdated
    | WebhookEventTimeEntryDeleted
    | WebhookEventTimeEntryRestored
    | WebhookEventTimeEntrySplit
    | WebhookEventTimeEntryBatchDeleted
    | WebhookEventNewProject
    | WebhookEventProjectUpdated
    | WebhookEventProjectDeleted
    | WebhookEventNewTask
    | WebhookEventTaskUpdated
    | WebhookEventTaskDeleted
    | WebhookEventNewClient
    | WebhookEventClientUpdated
    | WebhookEventClientDeleted
    | WebhookEventNewTag
    | WebhookEventTagUpdated
    | WebhookEventTagDeleted
    | WebhookEventNewInvoice
    | WebhookEventInvoiceUpdated
    | WebhookEventUserJoinedWorkspace
    | WebhookEventUserDeletedFromWorkspace
    | WebhookEventUserDeactivatedOnWorkspace
    | WebhookEventUserActivatedOnWorkspace
    | WebhookEventUserEmailChanged
    | WebhookEventUserUpdated
    | WebhookEventUsersInvitedToWorkspace
    | WebhookEventLimitedUsersAddedToWorkspace
    | WebhookEventNewApprovalRequest
    | WebhookEventApprovalRequestStatusUpdated
    | WebhookEventTimeOffRequested
    | WebhookEventTimeOffRequestApproved
    | WebhookEventTimeOffRequestRejected
    | WebhookEventTimeOffRequestWithdrawn
    | WebhookEventBalanceUpdated
    | WebhookEventExpenseCreated
    | WebhookEventExpenseRestored
    | WebhookEventExpenseUpdated
    | WebhookEventExpenseDeleted
    | WebhookEventAssignmentCreated
    | WebhookEventAssignmentPublished
    | WebhookEventAssignmentUpdated
    | WebhookEventAssignmentDeleted
    | WebhookEventUserGroupCreated
    | WebhookEventUserGroupUpdated
    | WebhookEventUserGroupDeleted
    | WebhookEventBillableRateUpdated
    | WebhookEventCostRateUpdated;

export type WebhookEventName = ClockifyWebhookEvent["event"];

export const CLOCKIFY_WEBHOOK_EVENT_NAMES = [
    "NEW_TIMER_STARTED",
    "TIMER_STOPPED",
    "NEW_TIME_ENTRY",
    "TIME_ENTRY_UPDATED",
    "TIME_ENTRY_DELETED",
    "TIME_ENTRY_RESTORED",
    "TIME_ENTRY_SPLIT",
    "TIME_ENTRY_BATCH_DELETED",
    "NEW_PROJECT",
    "PROJECT_UPDATED",
    "PROJECT_DELETED",
    "NEW_TASK",
    "TASK_UPDATED",
    "TASK_DELETED",
    "NEW_CLIENT",
    "CLIENT_UPDATED",
    "CLIENT_DELETED",
    "NEW_TAG",
    "TAG_UPDATED",
    "TAG_DELETED",
    "NEW_INVOICE",
    "INVOICE_UPDATED",
    "USER_JOINED_WORKSPACE",
    "USER_DELETED_FROM_WORKSPACE",
    "USER_DEACTIVATED_ON_WORKSPACE",
    "USER_ACTIVATED_ON_WORKSPACE",
    "USER_EMAIL_CHANGED",
    "USER_UPDATED",
    "USERS_INVITED_TO_WORKSPACE",
    "LIMITED_USERS_ADDED_TO_WORKSPACE",
    "NEW_APPROVAL_REQUEST",
    "APPROVAL_REQUEST_STATUS_UPDATED",
    "TIME_OFF_REQUESTED",
    "TIME_OFF_REQUEST_APPROVED",
    "TIME_OFF_REQUEST_REJECTED",
    "TIME_OFF_REQUEST_WITHDRAWN",
    "BALANCE_UPDATED",
    "EXPENSE_CREATED",
    "EXPENSE_RESTORED",
    "EXPENSE_UPDATED",
    "EXPENSE_DELETED",
    "ASSIGNMENT_CREATED",
    "ASSIGNMENT_PUBLISHED",
    "ASSIGNMENT_UPDATED",
    "ASSIGNMENT_DELETED",
    "USER_GROUP_CREATED",
    "USER_GROUP_UPDATED",
    "USER_GROUP_DELETED",
    "BILLABLE_RATE_UPDATED",
    "COST_RATE_UPDATED",
] as const satisfies WebhookEventName[];
