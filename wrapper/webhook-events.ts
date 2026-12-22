import type { ClockifyApi } from "./src/index.js";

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
    /** Recorded name of the owner's time zone. */
    timeZone?: string | undefined;
    /** @deprecated Recorded deliveries send `timeZone`. */
    timezone?: string | undefined;
    startOfWeek: string;
}

export interface ClockifyWebhookApprovalStatus {
    state: string;
    updatedBy: string;
    updatedByUserName?: string | undefined;
    updatedAt: string;
    updatedAtTimeZone?: string | null | undefined;
    note: string | null;
    currentApprovalLevel?: number | undefined;
}

export interface ClockifyWebhookTimeOffStatus {
    statusType: string;
    changedByUserId: string | null;
    changedByUserName: string | null;
    changedAt: string | null;
    note: string | null;
}

/**
 * A day that an assignment or a time-off request leaves out. No recorded delivery has one. The form is inferred from
 * the API's answers about assignments. No answer about a time-off request has `excludeDays`: there it is taken over.
 */
export interface WebhookExcludedDay {
    date: string;
    /** `WEEKEND` in each recorded answer of the API. */
    type: string;
}

export interface WebhookPayloadEmbeddedProject {
    id?: string | undefined;
    name?: string | undefined;
    workspaceId?: string | undefined;
    clientId?: string | null | undefined;
    clientName?: string | null | undefined;
    estimate?: ClockifyApi.EstimateDtoV1 | null | undefined;
    duration?: string | null | undefined;
    memberships?: Record<string, unknown>[] | undefined;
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

/** A time entry of a delivery. Only TIME_ENTRY_SPLIT also has a taskId and tagIds: read the IDs from `task` and `tags`. */
export interface WebhookPayloadTimeEntry {
    id: string;
    /** Null for an entry created through the API without a description. */
    description: string | null;
    userId: string;
    billable: boolean;
    projectId: string | null;
    timeInterval: ClockifyWebhookTimeInterval;
    workspaceId: string;
    isLocked: boolean;
    hourlyRate: number | null;
    costRate: number | null;
    customFieldValues: ClockifyWebhookCustomFieldValue[];
    project?: WebhookPayloadEmbeddedProject | null | undefined;
    task?: WebhookPayloadEmbeddedTask | null | undefined;
    user?: WebhookPayloadEmbeddedUser | undefined;
    tags?: WebhookPayloadEmbeddedTag[] | undefined;
}

export interface WebhookEventNewTimerStarted extends WebhookPayloadTimeEntry {
    event: "NEW_TIMER_STARTED";
}

type EntryDetails = "isLocked" | "hourlyRate" | "costRate" | "customFieldValues";
type SparseEntry = Omit<WebhookPayloadTimeEntry, EntryDetails> & Partial<Pick<WebhookPayloadTimeEntry, EntryDetails>>;

export interface WebhookEventTimerStopped extends SparseEntry {
    event: "TIMER_STOPPED";
}

export interface WebhookEventNewTimeEntry extends SparseEntry {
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

/** The entry that was split. Recorded with taskId and tagIds beside `task` and `tags`, null when the entry has none. */
export interface WebhookPayloadSplitTimeEntry extends WebhookPayloadTimeEntry {
    taskId: string | null;
    tagIds: string[] | null;
}

export interface WebhookEventTimeEntrySplit extends WebhookPayloadSplitTimeEntry {
    event: "TIME_ENTRY_SPLIT";
}

export interface WebhookPayloadProject extends WebhookPayloadEmbeddedProject {
    hourlyRate?:
        | {
              amount: number;
              currency?: string | undefined;
          }
        | null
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
    /** The IDs of what the item bills. Recorded empty for an item that was typed in. */
    entityIds?: string[] | undefined;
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
    subject: string | null;
    note: string | null;
    clientId: string | null;
    clientName?: string | null | undefined;
    clientAddress?: string | null | undefined;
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

export type WebhookPayloadApproval = {
    id: string;
    workspaceId: string;
    dateRange: {
        start: string;
        end: string;
    };
    status: ClockifyWebhookApprovalStatus;
} & (
    | { owner: ClockifyWebhookApprovalOwner; ownerId?: string }
    | { owner?: never; ownerId: string }
);

export type WebhookEventNewApprovalRequest = WebhookPayloadApproval & { event: "NEW_APPROVAL_REQUEST" };

export type WebhookEventApprovalRequestStatusUpdated = WebhookPayloadApproval & {
    event: "APPROVAL_REQUEST_STATUS_UPDATED";
};

export interface WebhookPayloadTimeOff {
    id: string;
    userId: string;
    workspaceId: string;
    policyId: string;
    timeZone: string;
    /** @deprecated Recorded deliveries send `timeOffPeriod.halfDay`. */
    halfDay?: boolean | undefined;
    timeOffPeriod: {
        period: {
            start: string;
            end: string;
        };
        halfDay?: boolean | undefined;
        halfDayPeriod?: string | undefined;
        /**
         * The start and end of a half day, `null` for a whole day. No recorded delivery is about a half day: the
         * form is inferred from the API, which answers each half-day request with `{ start, end }`.
         */
        halfDayHours?: { start: string; end: string } | number | null | undefined;
    };
    note: string | null;
    status: ClockifyWebhookTimeOffStatus;
    balanceDiff: number;
    createdAt: string;
    requesterUserId: string;
    excludeDays: (string | WebhookExcludedDay)[];
    negativeBalanceUsed: number;
    balanceValueAtRequest: number;
}

export interface WebhookEventTimeOffRequested extends WebhookPayloadTimeOff {
    event: "TIME_OFF_REQUESTED";
}

export interface WebhookEventTimeOffRequestStarted extends WebhookPayloadTimeOff {
    event: "TIME_OFF_REQUEST_STARTED";
}

export interface WebhookEventTimeOffRequestUpdated extends WebhookPayloadTimeOff {
    event: "TIME_OFF_REQUEST_UPDATED";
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
    projectId: string | null;
    taskId?: string | null | undefined;
    categoryId: string;
    notes: string | null;
    quantity: number;
    billable: boolean;
    fileId: string;
    fileUrl?: string | undefined;
    total: number;
    locked?: boolean | undefined;
}

/** Recorded updates and deletions carry the whole expense, like creations. */
export interface WebhookPayloadExpenseUpdatedDeleted extends WebhookPayloadExpenseCreatedRestored {
    /** @deprecated Recorded deliveries send the expense's `id`. */
    expenseId?: string | undefined;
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

/** Recorded assignment deliveries carry the whole assignment. */
export interface WebhookPayloadAssignment {
    id: string;
    workspaceId: string;
    userId: string;
    projectId: string;
    taskId?: string | null | undefined;
    period?: { start: string; end: string } | undefined;
    hoursPerDay?: number | null | undefined;
    startTime?: string | null | undefined;
    note?: string | null | undefined;
    excludeDays?: (string | WebhookExcludedDay)[] | undefined;
    includeNonWorkingDays?: boolean | undefined;
    published?: boolean | undefined;
    billable?: boolean | undefined;
    publishedBy?: string | null | undefined;
    /** @deprecated Recorded deliveries send the assignment's `id`. */
    assignmentId?: string | undefined;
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

interface WebhookPayloadRates {
    hourlyRate: {
        amount: number;
    } | null;
    costRate: {
        amount: number;
    } | null;
}

/** The membership whose rate changed. */
export interface WebhookPayloadRatedMember extends WebhookPayloadRates {
    userId: string;
    targetId: string;
    membershipType: string;
    membershipStatus: string;
}

/** The project whose own rate changed. */
export interface WebhookPayloadRatedProject extends WebhookPayloadEmbeddedProject, WebhookPayloadRates {
    id: string;
    name: string;
}

export interface WebhookPayloadRate {
    workspaceId: string;
    /** Recorded: "PROJECT_MEMBER" with the membership, and "PROJECT" with the project. */
    rateChangeSource: string;
    /** Only the membership has a `userId`. */
    modifiedEntity: WebhookPayloadRatedMember | WebhookPayloadRatedProject;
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
    | WebhookEventTimeOffRequestStarted
    | WebhookEventTimeOffRequestUpdated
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

export type WebhookEventName = ClockifyApi.WebhookEventType;

export type WebhookEventOf<Name extends WebhookEventName> = Extract<
    ClockifyWebhookEvent,
    { event: Name }
>;

export const CLOCKIFY_WEBHOOK_EVENT_NAMES = [
    "NEW_TIMER_STARTED",
    "TIMER_STOPPED",
    "NEW_TIME_ENTRY",
    "TIME_ENTRY_UPDATED",
    "TIME_ENTRY_DELETED",
    "TIME_ENTRY_RESTORED",
    "TIME_ENTRY_SPLIT",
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
    "TIME_OFF_REQUEST_STARTED",
    "TIME_OFF_REQUEST_UPDATED",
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
] as const satisfies readonly WebhookEventName[];
