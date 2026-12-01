import type { ClockifyApi } from "./index.js";

export type { ClockifyApi };
export { AUDIT_LOG_ACTIONS } from "./src/api/types/AuditLogAction.js";
export type { AuditLogAction } from "./src/api/types/AuditLogAction.js";

export type ClockifyRequestBody<T extends object> = T extends { body: infer Body } ? Body : never;

export const DAYS_OF_WEEK = [
    "MONDAY",
    "TUESDAY",
    "WEDNESDAY",
    "THURSDAY",
    "FRIDAY",
    "SATURDAY",
    "SUNDAY",
] as const satisfies readonly ClockifyApi.DayOfWeek[];

export type SharedReportType = ClockifyRequestBody<ClockifyApi.SharedReportCreate>["type"];

export const SHARED_REPORT_TYPES = [
    "SUMMARY",
    "DETAILED",
    "WEEKLY",
    "EXPENSE_DETAILED",
    "INVOICE_TIME",
    "KIOSK_PIN_LIST",
    "ATTENDANCE_DETAILED",
    "ATTENDANCE_SUMMARY",
    "ASSIGNMENT_LIST",
    "ASSIGNMENT_SCHEDULE",
    "APPROVAL_DETAILED",
    "APPROVAL_SUMMARY",
    "BALANCE_LIST",
    "INVOICE_AMOUNT_LIST",
    "INVOICE_DETAILED",
    "TIMEOFF_DETAILED",
    "TIMEOFF_HOLIDAY",
    "TIMEOFF_BALANCE",
    "EXPENSE_SUMMARY",
] as const satisfies readonly SharedReportType[];

type TypedApproval = ClockifyApi.SubmitWithTypeApprovalsRequest;

export function typedApprovalRequest({
    type,
    ...request
}: {
    workspaceId: string;
    type: TypedApproval["approvalRequestId"];
    timeViewMode?: ClockifyApi.TimeViewMode;
    body: ClockifyRequestBody<TypedApproval>;
}): Extract<TypedApproval, { body: unknown }> {
    return { ...request, approvalRequestId: type };
}

type Optional<T> = { [Key in keyof T]-?: undefined extends T[Key] ? Key : never }[keyof T];

export type Defined<T> = T extends readonly (infer Item)[]
    ? Defined<Item>[]
    : T extends Blob | Date | ArrayBufferView | ((...args: never[]) => unknown)
      ? T
      : T extends object
        ? { [Key in keyof T as Exclude<Key, Optional<T>>]: Defined<T[Key]> } & {
              [Key in keyof T as Extract<Key, Optional<T>>]?: Defined<Exclude<T[Key], undefined>>;
          }
        : T;

/** Copies a plain value without its `undefined` members, so it satisfies request types under `exactOptionalPropertyTypes`. */
export function defined<T>(value: T): Defined<T> {
    const copy = (item: unknown): unknown => {
        if (Array.isArray(item)) return item.map(copy);
        if (Object.prototype.toString.call(item) !== "[object Object]") return item;
        const members = Object.entries(item as object).filter(([, member]) => member !== undefined);
        return Object.fromEntries(members.map(([key, member]) => [key, copy(member)]));
    };
    return copy(value) as Defined<T>;
}
