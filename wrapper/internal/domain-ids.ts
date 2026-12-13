import { looksLikeClockifyId } from "../resolve.js";

import type { Identifier, UnbrandedString } from "./domain-brand.js";

const kinds = [
    "workspace", "project", "user", "client", "tag", "task", "timeEntry", "customField",
    "addon", "assignment", "balanceAssignment", "category", "expense", "file", "holiday",
    "invoice", "policy", "request", "webhook", "currency",
] as const;

/** Entity names follow the corresponding path parameters, including requestId for time off. */
export type EntityKind = (typeof kinds)[number];
export type EntityId<K extends EntityKind> = Identifier<K>;
/** Accept an ordinary string or an ID already checked for the appropriate entity. */
export type IdInput<K extends EntityKind> = UnbrandedString | EntityId<K>;

/**
 * Accept exactly 24 hexadecimal characters and preserve their case. This is a local format check.
 * It does not look up the entity or verify its kind, workspace or existence.
 */
export function parseId<K extends EntityKind>(kind: K, value: unknown): EntityId<K> {
    if (!kinds.includes(kind)) throw new TypeError("Unknown Clockify entity kind.");
    // The existing name resolver trims user input. Require the original length before using it.
    if (typeof value !== "string" || value.length !== 24 || !looksLikeClockifyId(value)) {
        throw new TypeError(`Expected a 24-character hexadecimal ${kind} ID.`);
    }
    return value as EntityId<K>;
}

export type WorkspaceId = EntityId<"workspace">;
export type ProjectId = EntityId<"project">;
export type UserId = EntityId<"user">;
export type ClientId = EntityId<"client">;
export type TagId = EntityId<"tag">;
export type TaskId = EntityId<"task">;
export type TimeEntryId = EntityId<"timeEntry">;
export type CustomFieldId = EntityId<"customField">;
export type AddonId = EntityId<"addon">;
export type AssignmentId = EntityId<"assignment">;
export type BalanceAssignmentId = EntityId<"balanceAssignment">;
export type CategoryId = EntityId<"category">;
export type ExpenseId = EntityId<"expense">;
export type FileId = EntityId<"file">;
export type HolidayId = EntityId<"holiday">;
export type InvoiceId = EntityId<"invoice">;
export type PolicyId = EntityId<"policy">;
/** A time-off request. */
export type RequestId = EntityId<"request">;
export type WebhookId = EntityId<"webhook">;
export type CurrencyId = EntityId<"currency">;

export function workspaceId(value: UnbrandedString): WorkspaceId { return parseId("workspace", value); }
export function projectId(value: UnbrandedString): ProjectId { return parseId("project", value); }
export function userId(value: UnbrandedString): UserId { return parseId("user", value); }
export function clientId(value: UnbrandedString): ClientId { return parseId("client", value); }
export function tagId(value: UnbrandedString): TagId { return parseId("tag", value); }
export function taskId(value: UnbrandedString): TaskId { return parseId("task", value); }
export function timeEntryId(value: UnbrandedString): TimeEntryId { return parseId("timeEntry", value); }
export function customFieldId(value: UnbrandedString): CustomFieldId { return parseId("customField", value); }
export function addonId(value: UnbrandedString): AddonId { return parseId("addon", value); }
export function assignmentId(value: UnbrandedString): AssignmentId { return parseId("assignment", value); }
export function balanceAssignmentId(value: UnbrandedString): BalanceAssignmentId { return parseId("balanceAssignment", value); }
export function categoryId(value: UnbrandedString): CategoryId { return parseId("category", value); }
export function expenseId(value: UnbrandedString): ExpenseId { return parseId("expense", value); }
export function fileId(value: UnbrandedString): FileId { return parseId("file", value); }
export function holidayId(value: UnbrandedString): HolidayId { return parseId("holiday", value); }
export function invoiceId(value: UnbrandedString): InvoiceId { return parseId("invoice", value); }
export function policyId(value: UnbrandedString): PolicyId { return parseId("policy", value); }
/** Validate a time-off request identifier. */
export function requestId(value: UnbrandedString): RequestId { return parseId("request", value); }
export function webhookId(value: UnbrandedString): WebhookId { return parseId("webhook", value); }
export function currencyId(value: UnbrandedString): CurrencyId { return parseId("currency", value); }
