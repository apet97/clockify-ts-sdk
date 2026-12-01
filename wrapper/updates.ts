import { invoiceUpdateBodyFromExisting } from "./invoice-body.js";
import { findCustomField, findExpenseCategory, findHoliday } from "./lookup.js";
import type { ClockifyRequestOptions } from "./request-options.js";
import type { ClockifyApi, ClockifyRequestBody } from "./requests.js";
import { brandErrorClass } from "./src/errors/brand.js";
import type { ClockifyApiClient } from "./src/index.js";
import { CLOCKIFY_WEBHOOK_EVENT_NAMES } from "./webhook-events.js";

type Json = Record<string, unknown>;

export interface AppliedUpdate<Entity> {
    readonly entity: Entity;
    readonly changed: readonly string[];
}

export type UpdatePatch<Body extends object> = { [Key in keyof Body]?: Body[Key] | undefined };

export interface EntityUpdate<Ref, Body extends object, Entity, Patch extends object = UpdatePatch<Body>> {
    readonly body: (current: unknown, patch?: Patch) => Body;
    readonly changed: (current: unknown, patch: Patch) => string[];
    readonly apply: (
        client: ClockifyApiClient,
        ref: Ref,
        patch: Patch,
        options?: ClockifyRequestOptions,
    ) => Promise<AppliedUpdate<Entity>>;
}

export class UnsafeUpdateError extends Error {
    constructor(
        public readonly entity: string,
        public readonly field: string,
    ) {
        super(
            `Cannot update the ${entity} safely: ${field} is missing or invalid in the record Clockify returned, and the update would replace it. Nothing was sent.`,
        );
        this.name = "UnsafeUpdateError";
    }
}
brandErrorClass(UnsafeUpdateError, "UnsafeUpdateError");

interface Field {
    readonly from?: string;
    readonly is?: (value: unknown) => boolean;
    readonly fields?: Fields;
    readonly to?: (value: unknown, record: Json) => unknown;
    readonly required?: boolean;
    readonly nullable?: boolean;
    readonly merge?: boolean;
}
type Fields = Readonly<Record<string, Field>>;

const isRecord = (value: unknown): value is Json =>
    typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value: unknown): boolean => typeof value === "string";
const isName = (value: unknown): boolean => typeof value === "string" && value.trim() !== "";
const isBoolean = (value: unknown): boolean => typeof value === "boolean";
const isNumber = (value: unknown): boolean => typeof value === "number" && Number.isFinite(value);
const isInteger = (value: unknown): boolean => Number.isSafeInteger(value);
const isJson = (value: unknown): boolean =>
    value === null ||
    isText(value) ||
    isBoolean(value) ||
    isNumber(value) ||
    (Array.isArray(value) ? value.every(isJson) : isRecord(value) && Object.values(value).every(isJson));
const isTexts = (value: unknown): boolean => Array.isArray(value) && value.every(isText);
const oneOf =
    (...allowed: readonly string[]) =>
    (value: unknown): boolean =>
        allowed.some((candidate) => candidate === value);

const name: Field = { is: isName, required: true };
const text: Field = { is: isText };
const texts: Field = { is: isTexts };
const flag: Field = { is: isBoolean };
const requiredFlag: Field = { is: isBoolean, required: true };
const number: Field = { is: isNumber };
const period: Field = { is: oneOf("MONTH", "YEAR") };
const timeUnit: Field = { is: oneOf("DAYS", "HOURS") };

function carryField(entity: string, label: string, key: string, field: Field, record: Json): unknown {
    const value = (field.from ?? key)
        .split(".")
        .reduce<unknown>((source, part) => (isRecord(source) ? source[part] : undefined), record);
    if (value === undefined || (value === null && field.nullable !== true)) {
        if (field.required) throw new UnsafeUpdateError(entity, label);
        return undefined;
    }
    if (field.fields) return carry(entity, field.fields, value, `${label}.`);
    if (!field.is?.(value)) throw new UnsafeUpdateError(entity, label);
    if (field.to) return field.to(value, record);
    return Array.isArray(value) ? [...(value as unknown[])] : value;
}

function carry(
    entity: string,
    fields: Fields,
    current: unknown,
    prefix = "",
    given: ReadonlySet<string> = new Set(),
): Json {
    if (!isRecord(current)) throw new UnsafeUpdateError(entity, prefix.slice(0, -1) || "the record");
    const body: Json = {};
    for (const [key, field] of Object.entries(fields)) {
        if (given.has(key)) continue;
        const value = carryField(entity, prefix + key, key, field, current);
        if (value !== undefined) body[key] = value;
    }
    return body;
}

function definedEntries(value: object): Array<[string, unknown]> {
    return (Object.entries(value) as Array<[string, unknown]>).filter(([, item]) => item !== undefined);
}

function merge(entity: string, fields: Fields, current: unknown, patch: object): Json {
    const given = definedEntries(patch);
    const body = carry(entity, fields, current, "", new Set(given.map(([key]) => key)));
    for (const [key, value] of given) {
        const field = fields[key];
        if (field?.is && !field.to && !(value === null && field.nullable) && !field.is(value)) {
            throw new TypeError(`The ${entity} update's ${key} is invalid.`);
        }
        const nested =
            field?.merge && field.fields && isRecord(value)
                ? {
                      ...carry(
                          entity,
                          field.fields,
                          isRecord(current) ? (current[key] ?? {}) : {},
                          `${key}.`,
                          new Set(definedEntries(value).map(([part]) => part)),
                      ),
                      ...Object.fromEntries(definedEntries(value)),
                  }
                : value;
        body[key] = nested;
    }
    return body;
}

function canonical(value: unknown): string {
    return JSON.stringify(value, (_key, item: unknown) =>
        isRecord(item) ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : 1))) : item,
    );
}

function changedFields(entity: string, fields: Fields, current: unknown, patch: object): string[] {
    const before = (key: string): unknown => {
        const field = fields[key];
        if (!isRecord(current) || field === undefined) return undefined;
        try {
            return carryField(entity, key, key, field, current);
        } catch (error) {
            if (error instanceof UnsafeUpdateError) return undefined;
            throw error;
        }
    };
    return definedEntries(patch)
        .filter(([key, value]) => {
            const was = before(key);
            const next = fields[key]?.merge && isRecord(was) && isRecord(value)
                ? { ...was, ...Object.fromEntries(definedEntries(value)) }
                : value;
            return was === undefined || canonical(was) !== canonical(next);
        })
        .map(([key]) => key);
}

interface Access<Ref, Body, Entity> {
    read: (client: ClockifyApiClient, ref: Ref, options?: ClockifyRequestOptions) => PromiseLike<Entity | undefined>;
    write: (
        client: ClockifyApiClient,
        ref: Ref,
        body: Body,
        options?: ClockifyRequestOptions,
    ) => PromiseLike<Entity>;
}

function entityUpdate<Ref, Body extends object, Entity, Patch extends object = UpdatePatch<Body>>(
    entity: string,
    fields: Fields,
    { read, write }: Access<Ref, Body, Entity>,
    bodyOf: (current: unknown, patch: Patch) => Body = (current, patch) =>
        merge(entity, fields, current, patch) as Body,
): EntityUpdate<Ref, Body, Entity, Patch> {
    const changed = (current: unknown, patch: Patch) => changedFields(entity, fields, current, patch);
    return {
        body: (current, patch = {} as Patch) => bodyOf(current, patch),
        changed,
        async apply(client, ref, patch, options) {
            const current = await read(client, ref, options);
            if (current === undefined) throw new Error(`The ${entity} was not found.`);
            const keys = changed(current, patch);
            if (keys.length === 0) return { entity: current, changed: keys };
            return { entity: await write(client, ref, bodyOf(current, patch), options), changed: keys };
        },
    };
}

interface InWorkspace {
    workspaceId: string;
}

export type ClientUpdateBody = ClockifyRequestBody<ClockifyApi.UpdateClientsRequest>;
export const clientUpdate = entityUpdate<InWorkspace & { clientId: string }, ClientUpdateBody, ClockifyApi.Client>(
    "client",
    { name, address: text, email: text, note: text, ccEmails: texts, archived: requiredFlag },
    {
        read: (client, ref, options) => client.clients.get(ref, options),
        write: (client, ref, body, options) => client.clients.update({ ...ref, body }, options),
    },
);

export type TaskUpdateBody = ClockifyRequestBody<ClockifyApi.UpdateTasksRequest>;
export const taskUpdate = entityUpdate<
    InWorkspace & { projectId: string; taskId: string },
    TaskUpdateBody,
    ClockifyApi.Task
>(
    "task",
    {
        name,
        assigneeId: text,
        assigneeIds: texts,
        userGroupIds: texts,
        billable: requiredFlag,
        budgetEstimate: { is: isInteger },
        estimate: text,
        status: { is: oneOf("ACTIVE", "DONE"), required: true },
    },
    {
        read: (client, ref, options) => client.tasks.get(ref, options),
        write: (client, ref, body, options) => client.tasks.update({ ...ref, body }, options),
    },
);

export type TagUpdateBody = ClockifyRequestBody<ClockifyApi.UpdateTagsRequest>;
export const tagUpdate = entityUpdate<InWorkspace & { tagId: string }, TagUpdateBody, ClockifyApi.Tag>(
    "tag",
    { name, archived: requiredFlag },
    {
        read: (client, ref, options) => client.tags.get(ref, options),
        write: (client, ref, body, options) => client.tags.update({ ...ref, body }, options),
    },
);

export type ProjectUpdateBody = ClockifyRequestBody<ClockifyApi.UpdateProjectsRequest>;
export const projectUpdate = entityUpdate<
    InWorkspace & { projectId: string },
    ProjectUpdateBody,
    ClockifyApi.Project
>(
    "project",
    { billable: requiredFlag, isPublic: { from: "public", is: isBoolean, required: true } },
    {
        read: (client, ref, options) => client.projects.get(ref, options),
        write: (client, ref, body, options) => client.projects.update({ ...ref, body }, options),
    },
);

function writableCustomFields(values: unknown): unknown {
    const seen = new Set<string>();
    return (values as Json[]).map(({ customFieldId, sourceType, value }, index) => {
        const refuse = (field: string): never => {
            throw new UnsafeUpdateError("time entry", `customFieldValues[${index}].${field}`);
        };
        const id = typeof customFieldId === "string" ? customFieldId.trim() : "";
        if (id === "" || seen.has(id)) refuse("customFieldId");
        seen.add(id);
        if (sourceType !== undefined && !oneOf("WORKSPACE", "PROJECT", "TIMEENTRY")(sourceType)) refuse("sourceType");
        if (!isJson(value)) refuse("value");
        return { customFieldId: id, ...(oneOf("WORKSPACE", "PROJECT")(sourceType) ? { sourceType } : {}), value };
    });
}

export type TimeEntryUpdateBody = ClockifyRequestBody<ClockifyApi.UpdateTimeEntriesRequest>;
export const timeEntryUpdate = entityUpdate<
    InWorkspace & { timeEntryId: string },
    TimeEntryUpdateBody,
    ClockifyApi.TimeEntry
>(
    "time entry",
    {
        start: { from: "timeInterval.start", is: isName, required: true },
        end: { from: "timeInterval.end", is: isName },
        description: text,
        billable: requiredFlag,
        projectId: text,
        taskId: text,
        tagIds: texts,
        customFields: {
            from: "customFieldValues",
            is: (value) => Array.isArray(value) && value.every(isRecord),
            to: writableCustomFields,
        },
        type: { is: isText, to: (value) => (oneOf("REGULAR", "BREAK")(value) ? value : undefined) },
    },
    {
        read: (client, ref, options) => client.timeEntries.get(ref, options),
        write: (client, ref, body, options) => client.timeEntries.update({ ...ref, body }, options),
    },
);

export type CustomFieldUpdateBody = ClockifyRequestBody<ClockifyApi.UpdateForWorkspaceCustomFieldsRequest>;
export const customFieldUpdate = entityUpdate<
    InWorkspace & { customFieldId: string },
    CustomFieldUpdateBody,
    ClockifyApi.CustomField
>(
    "custom field",
    {
        name,
        type: {
            is: oneOf("TXT", "NUMBER", "DROPDOWN_SINGLE", "DROPDOWN_MULTIPLE", "CHECKBOX", "LINK"),
            required: true,
        },
        allowedValues: texts,
        description: text,
        placeholder: text,
        onlyAdminCanEdit: flag,
        required: flag,
        status: { is: oneOf("INACTIVE", "VISIBLE", "INVISIBLE") },
        workspaceDefaultValue: {
            is: (value) =>
                value === null || isText(value) || isBoolean(value) || isNumber(value) || isTexts(value) || isRecord(value),
            nullable: true,
        },
    },
    {
        read: (client, ref, options) => findCustomField(client, ref, options),
        write: (client, ref, body, options) =>
            client.customFields.updateForWorkspace({ ...ref, body }, options),
    },
);

export type ExpenseCategoryUpdateBody = ClockifyRequestBody<ClockifyApi.UpdateExpenseCategoriesRequest>;
export const expenseCategoryUpdate = entityUpdate<
    InWorkspace & { categoryId: string },
    ExpenseCategoryUpdateBody,
    ClockifyApi.ExpenseCategoryDtoV1
>(
    "expense category",
    { name, unit: text, priceInCents: { is: isInteger }, hasUnitPrice: flag },
    {
        read: (client, ref, options) => findExpenseCategory(client, ref, options),
        write: (client, ref, body, options) => client.expenseCategories.update({ ...ref, body }, options),
    },
);

const scope = (status: "ALL" | "ACTIVE") => (ids: unknown) => ({
    contains: "CONTAINS",
    ids: [...(ids as string[])],
    status,
});
const activeScope = scope("ACTIVE");
const holidayScope = (ids: unknown) => ((ids as string[]).length === 0 ? undefined : scope("ALL")(ids));

export type TimeOffPolicyUpdateBody = ClockifyRequestBody<ClockifyApi.UpdateTimeOffPoliciesRequest>;
export const timeOffPolicyUpdate = entityUpdate<
    InWorkspace & { policyId: string },
    TimeOffPolicyUpdateBody,
    ClockifyApi.Policy
>(
    "time-off policy",
    {
        name,
        allowHalfDay: requiredFlag,
        allowNegativeBalance: requiredFlag,
        archived: requiredFlag,
        everyoneIncludingNew: requiredFlag,
        hasExpiration: requiredFlag,
        approve: {
            fields: { requiresApproval: flag, specificMembers: flag, teamManagers: flag, userIds: texts },
            required: true,
        },
        users: { from: "userIds", is: isTexts, to: activeScope, required: true },
        userGroups: { from: "userGroupIds", is: isTexts, to: activeScope, required: true },
        automaticAccrual: { fields: { amount: { is: isNumber, required: true }, period, timeUnit } },
        automaticTimeEntryCreation: {
            fields: { enabled: flag, defaultEntities: { fields: { projectId: text, taskId: text }, required: true } },
        },
        color: text,
        icon: {
            is: oneOf(
                "UMBRELLA",
                "SNOWFLAKE",
                "FAMILY",
                "PLANE",
                "STETHOSCOPE",
                "HEALTH_METRICS",
                "CHILDCARE",
                "LUGGAGE",
                "MONETIZATION",
                "CALENDAR",
            ),
        },
        negativeBalance: {
            fields: { amount: number, amountValidForTimeUnit: flag, period, shouldReset: flag, timeUnit },
        },
    },
    {
        read: (client, ref, options) => client.timeOffPolicies.get(ref, options),
        write: (client, ref, body, options) => client.timeOffPolicies.update({ ...ref, body }, options),
    },
);

export type HolidayUpdateBody = ClockifyRequestBody<ClockifyApi.UpdateHolidaysRequest>;
export type HolidayPatch = Omit<UpdatePatch<HolidayUpdateBody>, "datePeriod"> & {
    datePeriod?: UpdatePatch<ClockifyApi.DatePeriodRequest> | undefined;
};
export const holidayUpdate = entityUpdate<
    InWorkspace & { holidayId: string },
    HolidayUpdateBody,
    ClockifyApi.HolidayDto,
    HolidayPatch
>(
    "holiday",
    {
        name,
        datePeriod: {
            fields: { startDate: { is: isName, required: true }, endDate: { is: isName, required: true } },
            required: true,
            merge: true,
        },
        occursAnnually: requiredFlag,
        color: text,
        users: { from: "userIds", is: isTexts, to: holidayScope },
        userGroups: { from: "userGroupIds", is: isTexts, to: holidayScope },
        everyoneIncludingNew: flag,
        automaticTimeEntryCreation: {
            is: isBoolean,
            to: (enabled, { projectId, taskId }) =>
                enabled === true
                    ? {
                          enabled,
                          defaultEntities: {
                              ...(isText(projectId) ? { projectId } : {}),
                              ...(isText(taskId) ? { taskId } : {}),
                          },
                      }
                    : undefined,
        },
    },
    {
        read: (client, ref, options) => findHoliday(client, ref, options),
        write: (client, ref, body, options) => client.holidays.update({ ...ref, body }, options),
    },
);

const TRIGGER_SOURCE_TYPES = [
    "PROJECT_ID",
    "USER_ID",
    "TAG_ID",
    "TASK_ID",
    "WORKSPACE_ID",
    "ASSIGNMENT_ID",
    "EXPENSE_ID",
] as const satisfies readonly ClockifyApi.WebhookEventTriggerSourceType[];

export const WEBHOOK_TRIGGER_SOURCE_TYPES: readonly ClockifyApi.WebhookEventTriggerSourceType[] =
    TRIGGER_SOURCE_TYPES;

export type WebhookUpdateBody = ClockifyRequestBody<ClockifyApi.UpdateWebhooksRequest>;
export const webhookUpdate = entityUpdate<
    InWorkspace & { webhookId: string },
    WebhookUpdateBody,
    ClockifyApi.WebhookDtoV1
>(
    "webhook",
    {
        name: { is: (value) => typeof value === "string" && value.length >= 2 && value.length <= 30, required: true },
        url: { is: isName, required: true },
        webhookEvent: { is: oneOf(...CLOCKIFY_WEBHOOK_EVENT_NAMES), required: true },
        triggerSourceType: { is: oneOf(...TRIGGER_SOURCE_TYPES), required: true },
        triggerSource: { is: isTexts, required: true },
    },
    {
        read: (client, ref, options) => client.webhooks.get(ref, options),
        write: (client, ref, body, options) => client.webhooks.update({ ...ref, body }, options),
    },
);

export function webhookTriggerSource(input: {
    workspaceId: string;
    webhookEvent: ClockifyApi.WebhookEventType;
    triggerSourceType: ClockifyApi.WebhookEventTriggerSourceType;
    triggerSource?: readonly string[] | undefined;
}): string[] {
    const { workspaceId, webhookEvent, triggerSourceType, triggerSource = [] } = input;
    if (
        (webhookEvent === "USER_EMAIL_CHANGED" || webhookEvent === "USER_UPDATED") &&
        (triggerSourceType !== "USER_ID" || triggerSource.length === 0)
    ) {
        throw new TypeError(`${webhookEvent} requires triggerSourceType USER_ID and a nonempty triggerSource.`);
    }
    if (triggerSourceType === "WORKSPACE_ID") {
        if (triggerSource.some((source) => source !== workspaceId)) {
            throw new TypeError("WORKSPACE_ID triggerSource must not contain a foreign workspace ID.");
        }
        return [workspaceId];
    }
    if (triggerSource.length === 0 || triggerSource.some((source) => source.trim() === "")) {
        throw new TypeError(
            "triggerSource is required for non-WORKSPACE_ID scopes and every value must be nonempty.",
        );
    }
    if (triggerSource.includes(workspaceId)) {
        throw new TypeError("A non-WORKSPACE_ID triggerSource must not contain the pinned workspace ID.");
    }
    return [...triggerSource];
}

export type InvoiceUpdateBody = ClockifyRequestBody<ClockifyApi.UpdateInvoicesRequest>;
export const invoiceUpdate = entityUpdate<
    InWorkspace & { invoiceId: string },
    InvoiceUpdateBody,
    ClockifyApi.InvoiceDtoFull
>(
    "invoice",
    {
        billFrom: text,
        clientAddress: text,
        clientId: text,
        companyId: text,
        currency: text,
        dueDate: text,
        issuedDate: text,
        note: text,
        number: text,
        subject: text,
        taxType: text,
        visibleZeroFields: { is: (value) => isText(value) || isTexts(value) },
        discountPercent: { from: "discount", is: isNumber, to: (value) => (value as number) / 100 },
        taxPercent: { from: "tax", is: isNumber, to: (value) => (value as number) / 100 },
        tax2Percent: { from: "tax2", is: isNumber, to: (value) => (value as number) / 100 },
    },
    {
        read: (client, ref, options) => client.invoices.get(ref, options),
        async write(client, ref, body, options) {
            await client.invoices.update({ ...ref, body }, options);
            return client.invoices.get(ref, options);
        },
    },
    (current, patch) => invoiceUpdateBodyFromExisting(current as ClockifyApi.InvoiceDtoFull, patch),
);

export type ExpenseUpdateBody = ClockifyRequestBody<ClockifyApi.UpdateExpensesRequest>;
type ExpenseChangeField = NonNullable<ExpenseUpdateBody["changeFields"]>[number];
const EXPENSE_CHANGE_FIELDS = {
    amount: "AMOUNT",
    date: "DATE",
    projectId: "PROJECT",
    taskId: "TASK",
    categoryId: "CATEGORY",
    notes: "NOTES",
    billable: "BILLABLE",
    file: "FILE",
    userId: "USER",
} as const satisfies Record<Exclude<keyof ExpenseUpdateBody, "changeFields">, ExpenseChangeField>;

export function expenseChangeFields(
    fields: { readonly [Key in keyof typeof EXPENSE_CHANGE_FIELDS]?: unknown },
): ExpenseChangeField[] {
    return (Object.keys(EXPENSE_CHANGE_FIELDS) as Array<keyof typeof EXPENSE_CHANGE_FIELDS>)
        .filter((key) => fields[key] !== undefined)
        .map((key) => EXPENSE_CHANGE_FIELDS[key]);
}
