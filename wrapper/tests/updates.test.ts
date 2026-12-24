import { readFileSync } from "node:fs";

import fc from "fast-check";
import { describe, expect, expectTypeOf, it, vi } from "vitest";

import { createClockifyEmulator } from "../../testkit/emulator.mjs";
import { createClockifyClient } from "../create-client.js";
import { classifyWriteOutcome, PartialOperationError } from "../errors.js";
import {
    clientUpdate,
    customFieldUpdate,
    expenseCategoryUpdate,
    expenseChangeFields,
    FreePlanProjectError,
    holidayUpdate,
    invoiceUpdate,
    projectCustomFieldUpdate,
    projectEstimateBody,
    projectMembershipsBody,
    projectUpdate,
    recurringAssignmentUpdate,
    tagUpdate,
    taskUpdate,
    timeEntriesBulkUpdate,
    type TimeEntryBulkItem,
    timeEntryUpdate,
    type TimeOffPolicyPatch,
    timeOffPolicyUpdate,
    UnsafeUpdateError,
    webhookTriggerSource,
    webhookUpdate,
} from "../updates.js";
import { CLOCKIFY_WEBHOOK_EVENT_NAMES } from "../webhook-events.js";
import { runWrite } from "../write-outcome.js";

type Json = Record<string, unknown>;

const text = fc.string({ maxLength: 12 });
const name = fc.string({ minLength: 2, maxLength: 12 }).filter((value) => value.trim() !== "");
const id = fc.stringMatching(/^[0-9a-f]{24}$/);
const ids = fc.array(id, { maxLength: 3 });
const flag = fc.boolean();
const money = fc.integer({ min: 0, max: 1_000_000 });
const day = fc.integer({ min: 1, max: 28 }).map((value) => `2026-01-${String(value).padStart(2, "0")}`);
const instant = day.map((value) => `${value}T09:00:00Z`);
const orNull = <T>(value: fc.Arbitrary<T>) => fc.option(value, { nil: null });

const scope = (ids: unknown, status: string) => ({ contains: "CONTAINS", ids, status });
const scoped = (value: unknown): unknown[] => ((value as Json | undefined)?.ids ?? []) as unknown[];

interface Entity {
    entity: string;
    update: { body: (current: unknown, patch?: never) => object; changed: (current: unknown, patch: never) => string[] };
    record: fc.Arbitrary<Json>;
    patch: fc.Arbitrary<Json>;
    reads?: Record<string, string>;
    replace: (body: Json) => Json;
    required: readonly string[];
    present?: readonly string[];
    optional?: readonly string[];
    needs?: Json;
    /** What a change asks for besides the fields it names. */
    implies?: (current: Json, changes: Json) => Json;
}

const partial = (fields: Record<string, fc.Arbitrary<unknown>>): fc.Arbitrary<Json> =>
    fc.record(fields, { requiredKeys: [] });

const HOLIDAY = {
    name: "Day",
    occursAnnually: true,
    datePeriod: { startDate: "a", endDate: "b" },
    userIds: [],
    userGroupIds: [],
    everyoneIncludingNew: true,
    automaticTimeEntryCreation: false,
    projectId: null,
    taskId: null,
};
const HOLIDAY_PATCH = {
    occursAnnually: true,
    datePeriod: { startDate: "a", endDate: "b" },
    everyoneIncludingNew: true,
    users: { contains: "CONTAINS", ids: [], status: "ALL" },
    userGroups: { contains: "CONTAINS", ids: [], status: "ALL" },
};
const POLICY = {
    name: "A",
    allowHalfDay: true,
    allowNegativeBalance: true,
    archived: false,
    everyoneIncludingNew: true,
    approve: { requiresApproval: false, specificMembers: false, teamManagers: false, userIds: [] },
    userIds: [],
    userGroupIds: [],
    automaticAccrual: null,
    automaticTimeEntryCreation: null,
    color: null,
    icon: null,
    negativeBalance: null,
};
const CLIENT = { name: "A", address: null, archived: false, ccEmails: null, currencyId: "c", email: null, note: null };
const TASK = {
    name: "A", assigneeId: null, assigneeIds: [], userGroupIds: [], billable: true, budgetEstimate: 0, estimate: "PT0S",
    status: "ACTIVE",
};
const PROJECT = { name: "A", billable: true, public: true, archived: false, color: "#aabbcc", note: "", clientId: "" };
const ENTRY = {
    description: "", billable: true, projectId: null, taskId: null, tagIds: null, type: "REGULAR", customFieldValues: [],
    timeInterval: { start: "2026-01-01T09:00:00Z", end: null },
};
const CATEGORY = { name: "Travel", unit: "", priceInCents: 0, hasUnitPrice: false };
const INVOICE = {
    id: "x", clientId: "c", currency: "USD", dueDate: "2026-01-31T00:00:00Z", issuedDate: "2026-01-01T00:00:00Z",
    number: "1", discount: 0, tax: 0, tax2: 0,
};

const ENTITIES: readonly Entity[] = [
    {
        entity: "client",
        update: clientUpdate,
        record: fc.record({
            name,
            address: orNull(text),
            email: orNull(text),
            note: orNull(text),
            ccEmails: orNull(fc.array(text, { maxLength: 3 })),
            archived: flag,
            currencyId: id,
        }),
        patch: partial({ name, address: text, email: text, note: text, ccEmails: fc.array(text), archived: flag }),
        replace: (body) => ({
            address: null, email: null, note: null, ccEmails: null, archived: false, currencyId: "default", ...body,
        }),
        required: ["name", "archived"],
        present: ["address", "email", "note", "ccEmails"],
        optional: ["currencyId"],
    },
    {
        entity: "task",
        update: taskUpdate,
        record: fc.record({
            name,
            assigneeId: fc.constant(null), // No recorded reply names a person here, also for a task with assignees.
            assigneeIds: ids,
            userGroupIds: ids,
            billable: flag,
            budgetEstimate: money,
            estimate: fc.constantFrom("PT0S", "PT1H"),
            status: fc.constantFrom("ACTIVE", "DONE"),
        }),
        patch: partial({ name, assigneeIds: ids, billable: flag, estimate: text, status: fc.constantFrom("ACTIVE", "DONE") }),
        replace: (body) => ({
            assigneeId: null,
            assigneeIds: [],
            userGroupIds: [],
            billable: false,
            budgetEstimate: 0,
            estimate: "PT0S",
            status: "ACTIVE",
            ...body,
        }),
        required: ["name", "billable", "status"],
        present: ["assigneeIds", "userGroupIds", "budgetEstimate", "estimate"],
        optional: ["assigneeId"],
    },
    {
        entity: "tag",
        update: tagUpdate,
        record: fc.record({ name, archived: flag }),
        patch: partial({ name, archived: flag }),
        replace: (body) => ({ archived: false, ...body }),
        required: ["name", "archived"],
    },
    {
        entity: "project",
        update: projectUpdate,
        record: fc.record({ billable: flag, public: flag, archived: flag, clientId: text, color: text, note: text }),
        patch: partial({ billable: flag, isPublic: flag, archived: flag, color: fc.constant("#123456"), note: text }),
        reads: { isPublic: "public" },
        replace: ({ isPublic = false, ...body }) => ({
            billable: false, archived: false, clientId: "", color: "", note: "", ...body, public: isPublic,
        }),
        required: ["billable", "isPublic", "archived"],
        optional: ["clientId", "color", "note"],
    },
    {
        entity: "time entry",
        update: timeEntryUpdate,
        record: fc.record({
            description: text,
            billable: flag,
            projectId: orNull(id),
            taskId: orNull(id),
            tagIds: ids,
            type: fc.constantFrom("REGULAR", "BREAK"),
            timeInterval: fc.record({ start: instant, end: orNull(instant) }),
            customFieldValues: fc.uniqueArray(
                fc.record({ customFieldId: id, sourceType: fc.constantFrom("WORKSPACE", "PROJECT"), value: text }),
                { maxLength: 3, selector: (item) => item.customFieldId },
            ),
        }),
        patch: partial({ description: text, billable: flag, projectId: id, tagIds: ids, start: instant, end: instant }),
        reads: { start: "timeInterval.start", end: "timeInterval.end" },
        replace: ({ start, end = null, customFields = [], ...body }) => ({
            description: "",
            billable: false,
            projectId: null,
            taskId: null,
            tagIds: [],
            type: "REGULAR",
            ...body,
            timeInterval: { start, end },
            customFieldValues: customFields,
        }),
        implies: (current, { projectId }) =>
            projectId !== undefined && projectId !== current.projectId && current.taskId !== null ? { taskId: null } : {},
        required: ["start", "billable"],
        present: ["end", "description", "projectId", "taskId", "tagIds", "customFields", "type"],
    },
    {
        entity: "custom field",
        update: customFieldUpdate,
        record: fc.record({
            name,
            type: fc.constantFrom("TXT", "NUMBER", "DROPDOWN_SINGLE", "DROPDOWN_MULTIPLE", "CHECKBOX", "LINK"),
            allowedValues: fc.array(text, { maxLength: 3 }),
            description: text,
            placeholder: text,
            onlyAdminCanEdit: flag,
            required: flag,
            status: fc.constantFrom("INACTIVE", "VISIBLE", "INVISIBLE"),
            workspaceDefaultValue: fc.oneof(text, flag, money, fc.constant(null), fc.array(text, { maxLength: 2 })),
        }),
        patch: partial({ name, allowedValues: fc.array(text), required: flag, description: text }),
        // Measured omissions (spec/evidence/recordings/clears-owner.json): description, placeholder and
        // workspaceDefaultValue clear to null, onlyAdminCanEdit resets to false and status to INACTIVE.
        replace: (body) => ({
            allowedValues: [],
            description: null,
            placeholder: null,
            onlyAdminCanEdit: false,
            required: false,
            status: "INACTIVE",
            workspaceDefaultValue: null,
            ...body,
        }),
        required: ["name", "type"],
        optional: ["allowedValues", "description", "placeholder", "onlyAdminCanEdit", "required", "status", "workspaceDefaultValue"],
    },
    {
        entity: "expense category",
        update: expenseCategoryUpdate,
        record: fc.record({ name, unit: text, priceInCents: money, hasUnitPrice: flag }),
        patch: partial({ name, unit: text, priceInCents: money, hasUnitPrice: flag }),
        replace: (body) => ({ unit: "", priceInCents: 0, hasUnitPrice: false, ...body }),
        required: ["name"],
        present: ["unit", "priceInCents", "hasUnitPrice"],
    },
    {
        entity: "time-off policy",
        update: timeOffPolicyUpdate,
        record: fc.record({
            name,
            allowHalfDay: flag,
            allowNegativeBalance: flag,
            archived: flag,
            everyoneIncludingNew: flag,
            approve: fc.record({ requiresApproval: flag, specificMembers: flag, teamManagers: flag, userIds: ids }),
            userIds: ids,
            userGroupIds: ids,
            automaticAccrual: orNull(
                fc.record({
                    amount: money,
                    period: fc.constantFrom("MONTH", "YEAR"),
                    timeUnit: fc.constantFrom("DAYS", "HOURS"),
                }),
            ),
            automaticTimeEntryCreation: orNull(
                fc.record({ enabled: flag, defaultEntities: fc.record({ projectId: id, taskId: id }) }),
            ),
            color: fc.constantFrom("#000000", "#ff00ff"),
            icon: fc.constantFrom("UMBRELLA", "PLANE", "CALENDAR"),
            negativeBalance: orNull(
                fc.record({
                    amount: money,
                    amountValidForTimeUnit: flag,
                    period: fc.constantFrom("MONTH", "YEAR"),
                    shouldReset: flag,
                    timeUnit: fc.constantFrom("DAYS", "HOURS"),
                }),
            ),
        }),
        patch: fc.record(
            { name, allowHalfDay: flag, archived: flag, color: fc.constant("#123456"), hasExpiration: flag },
            { requiredKeys: ["hasExpiration"] },
        ),
        replace: ({ users, userGroups, ...body }) => ({
            automaticAccrual: null,
            automaticTimeEntryCreation: null,
            negativeBalance: null,
            // Measured: an update without color or icon reads back null (updateTimeOffPolicy.omit.color, .omit.icon).
            color: null,
            icon: null,
            ...body,
            userIds: scoped(users),
            userGroupIds: scoped(userGroups),
        }),
        required: [
            "name",
            "allowHalfDay",
            "allowNegativeBalance",
            "archived",
            "everyoneIncludingNew",
            "approve",
            "users",
            "userGroups",
        ],
        present: ["automaticAccrual", "automaticTimeEntryCreation", "color", "icon", "negativeBalance"],
        needs: { hasExpiration: true },
    },
    {
        entity: "holiday",
        update: holidayUpdate,
        record: fc
            .record({
                name,
                datePeriod: fc.record({ startDate: day, endDate: day }),
                occursAnnually: flag,
                userIds: ids,
                userGroupIds: ids,
                everyoneIncludingNew: flag,
                automatic: orNull(fc.record({ projectId: id, taskId: id })),
            })
            .map(({ automatic, ...record }) => ({
                ...record,
                automaticTimeEntryCreation: automatic !== null,
                ...(automatic ?? { projectId: null, taskId: null }),
            })),
        patch: partial({ name, occursAnnually: flag, color: fc.constant("#123456"), everyoneIncludingNew: flag }),
        replace: ({ users, userGroups, automaticTimeEntryCreation, ...body }) => {
            const automatic = automaticTimeEntryCreation as { enabled: boolean; defaultEntities: Json } | undefined;
            return {
                everyoneIncludingNew: false,
                ...body,
                userIds: scoped(users),
                userGroupIds: scoped(userGroups),
                automaticTimeEntryCreation: automatic?.enabled ?? false,
                projectId: automatic?.defaultEntities.projectId ?? null,
                taskId: automatic?.defaultEntities.taskId ?? null,
            };
        },
        required: ["name", "datePeriod", "occursAnnually", "everyoneIncludingNew"],
        optional: ["automaticTimeEntryCreation"],
    },
    {
        entity: "invoice",
        update: invoiceUpdate,
        record: fc.record({
            billFrom: orNull(text),
            clientAddress: orNull(text),
            clientId: id,
            companyId: id,
            currency: name,
            dueDate: instant,
            issuedDate: instant,
            note: orNull(text),
            number: name,
            subject: orNull(text),
            taxType: fc.constantFrom("COMPOUND", "SIMPLE", "NONE"),
            visibleZeroFields: fc.uniqueArray(fc.constantFrom("TAX", "TAX_2", "DISCOUNT")),
            discount: money,
            tax: fc.constant(0),
            tax2: money,
        }),
        patch: partial({ note: text, subject: text, number: name, billFrom: text, dueDate: instant, currency: name }),
        replace: ({ discountPercent, taxPercent, tax2Percent, ...body }) => ({
            billFrom: null,
            clientAddress: null,
            note: null,
            subject: null,
            ...body,
            discount: Math.round((discountPercent as number) * 100),
            tax: Math.round((taxPercent as number) * 100),
            tax2: Math.round((tax2Percent as number) * 100),
        }),
        required: ["currency", "dueDate", "issuedDate", "number", "discountPercent", "taxPercent", "tax2Percent"],
        present: ["clientId"],
        optional: ["billFrom", "clientAddress", "companyId", "note", "subject", "taxType", "visibleZeroFields"],
    },
    {
        entity: "webhook",
        update: webhookUpdate,
        record: fc.record({
            name,
            url: fc.webUrl(),
            webhookEvent: fc.constantFrom(...CLOCKIFY_WEBHOOK_EVENT_NAMES),
            triggerSourceType: fc.constantFrom("PROJECT_ID", "WORKSPACE_ID", "USER_ID"),
            triggerSource: ids,
        }),
        patch: partial({ name, url: fc.webUrl(), triggerSource: ids }),
        replace: (body) => body,
        required: ["name", "url", "webhookEvent", "triggerSourceType", "triggerSource"],
    },
];

function at(record: Json, path: string): unknown {
    return path.split(".").reduce<unknown>((value, key) => (value as Json | null)?.[key], record);
}

function leaves(record: Json, nested: readonly string[]): string[] {
    return Object.keys(record).flatMap((key) =>
        nested.includes(key) ? Object.keys(record[key] as Json).map((part) => `${key}.${part}`) : [key],
    );
}

const READ_PATHS: Record<string, string> = {
    users: "userIds",
    userGroups: "userGroupIds",
    start: "timeInterval.start",
    end: "timeInterval.end",
    customFields: "customFieldValues",
    isPublic: "public",
    discountPercent: "discount",
    taxPercent: "tax",
    tax2Percent: "tax2",
};

describe.each(ENTITIES)("$entity update", ({ entity, update, record, patch, reads = {}, replace, required, present = [], optional = [], needs = {}, implies = () => ({}) }) => {
    const body = (current: Json, changes: Json) => update.body(current, changes as never) as Json;

    it("keeps every field the patch does not mention, and applies those it does", () => {
        fc.assert(
            fc.property(record, patch, (current, given) => {
                const changes = { ...given, ...implies(current, given) };
                const next = replace(body(current, given));
                const touched = new Set(Object.keys(changes).map((key) => reads[key] ?? key));
                for (const path of leaves(current, ["timeInterval", "datePeriod"])) {
                    if (!touched.has(path)) expect([path, at(next, path)]).toEqual([path, at(current, path)]);
                }
                for (const [key, value] of Object.entries(changes)) {
                    expect([key, at(next, reads[key] ?? key)]).toEqual([key, value]);
                }
            }),
            { seed: 20261201, numRuns: 200 },
        );
    });

    it("reports a field as changed exactly when its value differs", () => {
        fc.assert(
            fc.property(record, patch, (current, given) => {
                const changes = { ...given, ...implies(current, given) };
                const different = Object.entries(changes)
                    .filter(([key, value]) => {
                        const was = at(current, reads[key] ?? key);
                        return was === null || was === undefined || JSON.stringify(was) !== JSON.stringify(value);
                    })
                    .map(([key]) => key);
                expect(update.changed(current, given as never)).toEqual(different);
            }),
            { seed: 20261201, numRuns: 100 },
        );
    });

    it.each(required)("refuses to build a body when %s is missing or has the wrong type", (key) => {
        const path = READ_PATHS[key] ?? reads[key] ?? key;
        const [current] = fc.sample(record, { seed: 7, numRuns: 1 });
        for (const broken of [undefined, null, 42, { unexpected: true }]) {
            const copy = structuredClone(current) as Json;
            const parts = path.split(".");
            const last = parts.pop() as string;
            const parent = parts.reduce<Json>((value, part) => value[part] as Json, copy);
            parent[last] = broken;
            if (key === "approve" && typeof broken === "object" && broken !== null) continue;
            if (key.endsWith("Percent") && broken === 42) continue;
            const refused = expect(() => body(copy, needs), `${key} = ${JSON.stringify(broken)}`);
            refused.toThrow(UnsafeUpdateError);
            refused.toThrow(`Cannot update the ${entity} safely: ${key}`);
        }
    });

    const having = (key: string, value: null | undefined): Json => {
        const [current] = fc.sample(record, { seed: 13, numRuns: 1 });
        const copy = structuredClone(current) as Json;
        const parts = (READ_PATHS[key] ?? key).split(".");
        const last = parts.pop() as string;
        parts.reduce<Json>((parent, part) => parent[part] as Json, copy)[last] = value;
        return copy;
    };

    it.each(present)("refuses a record without %s, which the replace would clear", (key) => {
        expect(() => body(having(key, undefined), needs)).toThrow(new UnsafeUpdateError(entity, key));
    });

    it.each(present)("builds a body from a record whose %s is null", (key) => {
        expect(body(having(key, null), needs)).not.toHaveProperty(key);
    });

    it.each(optional)("carries %s when the record has it, and does without when it has not", (key) => {
        expect(body(having(key, undefined), needs)).not.toHaveProperty(key);
    });

    it("refuses a field it does not know, however it is spelled", () => {
        const [current] = fc.sample(record, { seed: 5, numRuns: 1 }) as [Json];
        for (const key of ["nmae", "__proto__", "constructor", "toString"]) {
            const unknown = JSON.parse(`{${JSON.stringify(key)}:{"name":"x"}}`) as Json;
            const refusal = new TypeError(`The ${entity} update has no field ${key}.`);
            expect(() => body(current, { ...needs, ...unknown, [key]: "x" })).toThrow(refusal);
            expect(() => body(current, Object.assign(unknown, needs))).toThrow(refusal);
            expect(() => update.changed(current, unknown as never)).toThrow(refusal);
        }
    });

    it.each([undefined, null, "text", []])("refuses a record that is %j", (current) => {
        const [changes] = fc.sample(patch, { seed: 3, numRuns: 1 });
        expect(() => body(current as never, changes as Json)).toThrow(UnsafeUpdateError);
    });

    it("ignores undefined patch values", () => {
        const [current] = fc.sample(record, { seed: 11, numRuns: 1 }) as [Json];
        const [sample] = fc.sample(patch, { seed: 11, numRuns: 1 }) as [Json];
        const empty = Object.fromEntries(Object.keys(sample).map((key) => [key, undefined]));
        expect(body(current, { ...empty, ...needs })).toEqual(body(current, needs));
        expect(update.changed(current, empty as never)).toEqual([]);
    });
});

describe("update details", () => {
    it("names the entity and the field, and says that nothing was sent", () => {
        const error = new UnsafeUpdateError("tag", "archived");
        expect(error).toMatchObject({ name: "UnsafeUpdateError", entity: "tag", field: "archived" });
        expect(error.message).toBe(
            "Cannot update the tag safely: archived is missing or invalid in the record Clockify returned, and the update would replace it. Nothing was sent.",
        );
    });

    it.each([
        [clientUpdate, { name: " " }, "client update's name"],
        [clientUpdate, { archived: "yes" }, "client update's archived"],
        [taskUpdate, { estimate: null }, "task update's estimate"],
        [clientUpdate, { currencyId: 5 }, "client update's currencyId"],
        // Clockify takes these two as null, and the reply does not show what null did.
        [clientUpdate, { currencyId: null }, "client update's currencyId"],
        [tagUpdate, { archived: null }, "tag update's archived"],
        [projectUpdate, { color: 5 }, "project update's color"],
        [taskUpdate, { status: "ALL" }, "task update's status"],
        [taskUpdate, { assigneeIds: "u" }, "task update's assigneeIds"],
        [timeEntryUpdate, { type: "TIME_OFF" }, "time entry update's type"],
        [webhookUpdate, { name: "x" }, "webhook update's name"],
        [webhookUpdate, { name: "x".repeat(31) }, "webhook update's name"],
        [invoiceUpdate, { taxPercent: "15" }, "invoice update's taxPercent"],
        [invoiceUpdate, { discountPercent: Number.NaN }, "invoice update's discountPercent"],
        [webhookUpdate, { webhookEvent: "UNKNOWN" }, "webhook update's webhookEvent"],
        [holidayUpdate, { ...HOLIDAY_PATCH, users: null }, "holiday update's users"],
        [holidayUpdate, { ...HOLIDAY_PATCH, userGroups: ["g"] }, "holiday update's userGroups"],
        [holidayUpdate, { ...HOLIDAY_PATCH, automaticTimeEntryCreation: true }, "holiday update's automaticTimeEntryCreation"],
        [invoiceUpdate, { visibleZeroFields: ["VAT"] }, "invoice update's visibleZeroFields"],
    ] as const)("rejects a patch value the API would not accept: %#", (update, patch, message) => {
        const current = {
            ...CLIENT, ...TASK, ...PROJECT, ...HOLIDAY, ...ENTRY, ...INVOICE, name: "Old",
            url: "https://example.com", webhookEvent: "NEW_TAG", triggerSourceType: "WORKSPACE_ID", triggerSource: ["w"],
        };
        const body = update.body as (current: unknown, patch: object) => unknown;
        expect(() => body(current, patch)).toThrow(new TypeError(`The ${message} is invalid.`));
    });

    it("accepts null where the API does", () => {
        const field = { name: "Field", type: "TXT", workspaceDefaultValue: "x" };
        expect(customFieldUpdate.body(field, { workspaceDefaultValue: null }).workspaceDefaultValue).toBeNull();
        expect(customFieldUpdate.body({ ...field, workspaceDefaultValue: null })).toHaveProperty("workspaceDefaultValue", null);
    });

    const ASSIGNMENT = { period: { start: "2026-01-05T00:00:00Z", end: "2026-01-06T00:00:00Z" }, hoursPerDay: 4, billable: true, note: null, taskId: null, startTime: null };
    const entries = (taskId: string | null) => ({ ...POLICY, automaticTimeEntryCreation: { enabled: true, defaultEntities: { projectId: "p", taskId } } });
    it.each([
        // A record with a value, the patch, and the record as the recorded reply to this null shows it. For the task of a policy
        // that is the reply to a create (live-time-off-entries.json row 22): no recording updates a policy with null.
        [holidayUpdate, { ...HOLIDAY, automaticTimeEntryCreation: true }, { automaticTimeEntryCreation: null }, HOLIDAY],
        [timeEntryUpdate, { ...ENTRY, timeInterval: { ...ENTRY.timeInterval, end: "2026-01-01T10:00:00Z" } }, { end: null }, ENTRY],
        [projectUpdate, { ...PROJECT, clientId: "c" }, { clientId: null }, PROJECT],
        [projectUpdate, { ...PROJECT, hourlyRate: { amount: 5000, currency: "USD" } }, { hourlyRate: null }, { ...PROJECT, hourlyRate: null }],
        [projectUpdate, { ...PROJECT, costRate: { amount: 5000, currency: "USD" } }, { costRate: null }, { ...PROJECT, costRate: null }],
        [clientUpdate, { ...CLIENT, address: "Street 1" }, { address: null }, CLIENT],
        [timeEntryUpdate, { ...ENTRY, projectId: "p" }, { projectId: null }, ENTRY],
        [recurringAssignmentUpdate, ASSIGNMENT, { hoursPerDay: null }, { ...ASSIGNMENT, hoursPerDay: null }],
        [timeOffPolicyUpdate, { ...entries("t"), hasExpiration: false }, { automaticTimeEntryCreation: { defaultEntities: { taskId: null } } }, entries(null)],
    ] as const)("sends null for no value, and sees in the record that it is done: %#", (update, current, patch, after) => {
        const { body, changed } = update as unknown as { body: (current: object, patch: object) => object; changed: (current: object, patch: object) => string[] };
        expect(body(current, patch)).toMatchObject(patch);
        expect(changed(current, patch)).toEqual(Object.keys(patch));
        // A plan reads the record back this way.
        expect(changed(after, patch)).toEqual([]);
    });

    const changes: Record<string, unknown> = {
        "client.update": clientUpdate, "task.update": taskUpdate, "project.update": projectUpdate, "entry.update": timeEntryUpdate, "field.update": customFieldUpdate,
        "policy.update": timeOffPolicyUpdate, "invoice.update": invoiceUpdate, "assignment.update": recurringAssignmentUpdate,
    };
    // Each row changes one record with one null. The reply shows either no value then, or another one, such as false for the billable of a project.
    it.each([["live-null-fields", 43], ["live-empty-texts", 20]] as const)("sends a null exactly where the reply in %s.json shows no value", (file, count) => {
        type Row = { case: string; status: number; response: Json | Json[] | null };
        const { rows } = JSON.parse(readFileSync(new URL(`../../spec/evidence/recordings/${file}.json`, import.meta.url), "utf8")) as { rows: Row[] };
        let compared = 0;
        for (const [index, { case: name, status, response }] of rows.entries()) {
            const after = [response].flat()[0], [, change = "", key = ""] = /^(\w+\.update)\.(\w+)\.null$/.exec(name) ?? [];
            const update = changes[change] as { body: (current: Json, patch: Json) => Json; changed: (current: Json, patch: Json) => string[] } | undefined;
            if (status >= 300 || !after || !update) continue;
            compared++;
            // Clockify shows a project without a client with an empty text, and no policy shows hasExpiration.
            const value = key === "end" ? (after.timeInterval as Json).end : after[key], patch = { ...(change === "policy.update" && { hasExpiration: false }), [key]: null };
            if (value === null || (key === "clientId" && value === "")) {
                expect(update.body(after, patch), `${file} ${index}`).toHaveProperty(key, null);
                expect(update.changed(after, { [key]: null }), `${file} ${index}`).toEqual([]);
            } else expect(() => update.body(after, patch), `${file} ${index}`).toThrow(TypeError);
        }
        expect(compared).toBe(count);
    });

    it("sends a null that a bulk update of entries gives, and not the stored value", () => {
        const given = {
            id: "e", start: "2026-01-05T08:00:00Z", end: "2026-01-05T09:00:00Z", billable: true, projectId: "p", tagIds: ["g"], description: null, taskId: null,
        };
        expect(timeEntriesBulkUpdate.body([{ ...given, description: "Old", taskId: "t" }], [given])).toEqual([given]);
    });

    it("changes an assignment without hours and keeps it so", () => {
        expect(recurringAssignmentUpdate.body({ ...ASSIGNMENT, hoursPerDay: null }, { note: "x" })).toMatchObject({ hoursPerDay: null, note: "x" });
    });

    it("needs no record when the patch sets every field", () => {
        expect(tagUpdate.body({}, { name: "A", archived: true })).toEqual({ name: "A", archived: true });
    });

    it.each([null, "x", 5, {}, [null], [{ customFieldId: " " }], [{ value: 1 }]])(
        "refuses time-entry custom fields that are %j",
        (customFields) => {
            const patch = { customFields } as object;
            expect(() => timeEntryUpdate.body(ENTRY, patch)).toThrow(
                new TypeError("The time entry update's customFields is invalid."),
            );
        },
    );

    it("takes time-entry custom fields as they are given", () => {
        const customFields = [{ customFieldId: "f", value: "x" }];
        expect(timeEntryUpdate.body(ENTRY, { customFields }).customFields).toEqual(customFields);
    });

    it.each([{}, { id: ["u"] }, { ids: "u" }, { ids: [1] }, null, "u"])("refuses a scope that is %j", (value) => {
        for (const key of ["users", "userGroups"]) {
            const patch = { [key]: value } as object;
            expect(() => holidayUpdate.body(HOLIDAY, patch)).toThrow(`The holiday update's ${key} is invalid.`);
            expect(() => timeOffPolicyUpdate.body(POLICY, { hasExpiration: true, ...patch })).toThrow(
                `The time-off policy update's ${key} is invalid.`,
            );
        }
    });

    it.each([{}, { enabled: "x", defaultEntities: {} }, { enabled: true }, { foo: 1 }, { defaultEntities: null }, true])(
        "refuses a holiday's automatic time entries given as %j",
        (automaticTimeEntryCreation) => {
            const patch = { automaticTimeEntryCreation } as object;
            expect(() => holidayUpdate.body(HOLIDAY, patch)).toThrow(
                new TypeError("The holiday update's automaticTimeEntryCreation is invalid."),
            );
        },
    );

    it.each([{ enabled: false, defaultEntities: {} }, { defaultEntities: { projectId: "p" } }])(
        "takes a holiday's automatic time entries given as %j",
        (automaticTimeEntryCreation) => {
            expect(holidayUpdate.body(HOLIDAY, { automaticTimeEntryCreation }).automaticTimeEntryCreation).toEqual(
                automaticTimeEntryCreation,
            );
        },
    );

    it.each(["projectId", "taskId"])("refuses a holiday with automatic time entries whose %s is not readable", (key) => {
        const on = { ...HOLIDAY, automaticTimeEntryCreation: true };
        for (const value of [undefined, 5]) {
            expect(() => holidayUpdate.body({ ...on, [key]: value }, { name: "New" })).toThrow(
                new UnsafeUpdateError("holiday", key),
            );
        }
        expect(holidayUpdate.body(on, { name: "New" }).automaticTimeEntryCreation).toEqual({
            enabled: true, defaultEntities: {},
        });
    });

    it("does not take an empty value that an update leaves out for a change", () => {
        const project = { ...PROJECT, color: "" };
        expect(projectUpdate.changed(project, { clientId: "", color: "" })).toEqual([]);
        expect(projectUpdate.changed({ ...project, clientId: "c" }, { clientId: "" })).toEqual(["clientId"]);
        expect(projectUpdate.body({ ...project, clientId: "c" }, { clientId: "" })).toMatchObject({ clientId: "" });
        expect(projectUpdate.body(project, { note: "x" })).not.toHaveProperty("clientId");
        expect(clientUpdate.changed({ ...CLIENT, currencyId: "" }, { currencyId: "" })).toEqual([]);
    });

    it("sends a holiday's color only when it is given, because no read returns it", () => {
        expect(holidayUpdate.body({ ...HOLIDAY, color: "#000000" }, { name: "New" })).not.toHaveProperty("color");
        expect(holidayUpdate.body(HOLIDAY, { color: "#123456" }).color).toBe("#123456");
    });

    it("merges half of a holiday's date period", () => {
        const holiday = {
            ...HOLIDAY,
            occursAnnually: false,
            datePeriod: { startDate: "2026-01-01", endDate: "2026-01-02" },
        };
        const patch = { datePeriod: { startDate: undefined, endDate: "2026-01-03" } };
        expect(holidayUpdate.body(holiday, patch).datePeriod).toEqual({ startDate: "2026-01-01", endDate: "2026-01-03" });
        expect(holidayUpdate.changed(holiday, patch)).toEqual(["datePeriod"]);
        expect(holidayUpdate.changed(holiday, { datePeriod: { startDate: undefined, endDate: "2026-01-02" } })).toEqual([]);
        expect(() => holidayUpdate.body({ ...holiday, datePeriod: undefined }, patch)).toThrow("datePeriod.startDate");
        expect(
            holidayUpdate.body({ ...holiday, datePeriod: null }, {
                datePeriod: { startDate: "2026-02-01", endDate: "2026-02-02" },
            }).datePeriod,
        ).toEqual({ startDate: "2026-02-01", endDate: "2026-02-02" });
    });

    it("omits an empty holiday scope and keeps an empty policy scope", () => {
        for (const empty of [[], null]) {
            const body = holidayUpdate.body({ ...HOLIDAY, userIds: empty, userGroupIds: empty });
            expect(body).not.toHaveProperty("users");
            expect(body).not.toHaveProperty("userGroups");
        }
        expect(holidayUpdate.body({ ...HOLIDAY, userIds: ["u"] }).users).toEqual(scope(["u"], "ALL"));
        expect(holidayUpdate.body({ ...HOLIDAY, userGroupIds: ["g"] }).userGroups).toEqual(scope(["g"], "ALL"));
        expect(timeOffPolicyUpdate.body(POLICY, { hasExpiration: true })).toMatchObject({
            users: scope([], "ACTIVE"),
            userGroups: scope([], "ACTIVE"),
        });
    });

    describe("of what is for everyone, for the people or groups that the patch names", () => {
        // A policy for everyone is read with the IDs of everyone, a holiday with the lists it had before.
        const everyone = { userIds: ["u", "v"], userGroupIds: ["g", "h"] };
        const cases = [
            {
                entity: "policy", status: "ACTIVE" as const, record: { ...POLICY, ...everyone },
                body: (current: Json, patch: Json) => timeOffPolicyUpdate.body(current, { hasExpiration: true, ...patch }),
                changed: (current: Json, patch: Json) => timeOffPolicyUpdate.changed(current, { hasExpiration: true, ...patch }),
            },
            {
                entity: "holiday", status: "ALL" as const, record: { ...HOLIDAY, ...everyone },
                body: (current: Json, patch: Json) => holidayUpdate.body(current, patch),
                changed: (current: Json, patch: Json) => holidayUpdate.changed(current, patch),
            },
        ];

        it.each(cases)("limits a $entity to them", ({ status, body, record }) => {
            const users = scope(["u"], status), userGroups = scope(["g"], status);
            for (const flag of [{}, { everyoneIncludingNew: false }]) {
                expect(body(record, { ...flag, users })).toMatchObject({ everyoneIncludingNew: false, users, userGroups: { ids: [] } });
                expect(body(record, { ...flag, userGroups })).toMatchObject({ everyoneIncludingNew: false, users: { ids: [] }, userGroups });
            }
        });

        it.each(cases)("counts it as a change of a $entity when the list names the same people", ({ status, changed, record }) => {
            expect(changed(record, { users: scope(everyone.userIds, status) })).toContain("everyoneIncludingNew");
        });

        it.each(cases)("leaves a $entity for everyone when the patch says so or names no list", ({ status, body, record }) => {
            expect(body(record, { everyoneIncludingNew: true, users: scope(["u"], status) }).everyoneIncludingNew).toBe(true);
            expect(body(record, { name: "New" })).toMatchObject({
                everyoneIncludingNew: true, users: { ids: everyone.userIds }, userGroups: { ids: everyone.userGroupIds },
            });
        });

        it.each(cases)("keeps the other list of a $entity that is for some people", ({ status, body, record }) => {
            expect(body({ ...record, everyoneIncludingNew: false }, { users: scope(["w"], status) })).toMatchObject({
                everyoneIncludingNew: false, users: { ids: ["w"] }, userGroups: { ids: everyone.userGroupIds },
            });
        });
    });

    it.each(["userIds", "userGroupIds", "everyoneIncludingNew"])("refuses a holiday read without %s", (key) => {
        const { [key]: _left, ...incomplete } = HOLIDAY as Json;
        expect(() => holidayUpdate.body(incomplete, { name: "New" })).toThrow(UnsafeUpdateError);
    });

    it("needs to be told a policy's expiration, which no read contains", () => {
        expect(() => timeOffPolicyUpdate.body(POLICY)).toThrow(new UnsafeUpdateError("time-off policy", "hasExpiration"));
        expect(timeOffPolicyUpdate.body(POLICY, { hasExpiration: false }).hasExpiration).toBe(false);
        expect(timeOffPolicyUpdate.changed(POLICY, { hasExpiration: false })).toEqual(["hasExpiration"]);
        expectTypeOf<{ name: string }>().not.toExtend<TimeOffPolicyPatch>();
        expectTypeOf<{ hasExpiration: boolean; approve: { requiresApproval: boolean } }>().toExtend<TimeOffPolicyPatch>();
        expectTypeOf<{ hasExpiration: boolean; approve: { requiresApproval: string } }>().not.toExtend<TimeOffPolicyPatch>();
    });

    const APPROVE = { requiresApproval: true, specificMembers: true, teamManagers: false, userIds: ["u"] };
    const NEGATIVE = { amount: 5, amountValidForTimeUnit: true, period: "YEAR", shouldReset: false, timeUnit: "DAYS" };
    const ACCRUAL = { amount: 2, period: "MONTH", timeUnit: "DAYS" };
    const AUTOMATIC = { enabled: true, defaultEntities: { projectId: "p", taskId: "t" } };

    it.each([
        [null, { enabled: true }],
        [{ enabled: false, defaultEntities: null }, { enabled: true }],
    ])("sends no policy automatic time entries that are on and lack their project: %j with %j", (current, part) => {
        const patch = { hasExpiration: true, automaticTimeEntryCreation: part };
        expect(() => timeOffPolicyUpdate.body({ ...POLICY, automaticTimeEntryCreation: current }, patch)).toThrow(
            new TypeError("The time-off policy update's automaticTimeEntryCreation is invalid."),
        );
    });

    it.each([
        ["approve", APPROVE, { requiresApproval: false }, { ...APPROVE, requiresApproval: false }],
        ["approve", APPROVE, { userIds: undefined, teamManagers: true }, { ...APPROVE, teamManagers: true }],
        ["approve", APPROVE, { userIds: [] }, { ...APPROVE, userIds: [] }],
        ["negativeBalance", NEGATIVE, { amount: 6 }, { ...NEGATIVE, amount: 6 }],
        ["negativeBalance", null, { amount: 6 }, { amount: 6 }],
        ["automaticTimeEntryCreation", null, { enabled: false }, { enabled: false }],
        ["automaticAccrual", ACCRUAL, { amount: 3 }, { ...ACCRUAL, amount: 3 }],
        ["automaticTimeEntryCreation", AUTOMATIC, { enabled: false }, { ...AUTOMATIC, enabled: false }],
        [
            "automaticTimeEntryCreation",
            AUTOMATIC,
            { defaultEntities: { projectId: "q" } },
            { enabled: true, defaultEntities: { projectId: "q", taskId: "t" } },
        ],
        [
            "automaticTimeEntryCreation",
            null,
            { enabled: true, defaultEntities: { projectId: "q" } },
            { enabled: true, defaultEntities: { projectId: "q" } },
        ],
    ])("merges part of a policy's %s: %j with %j", (key, current, part, expected) => {
        const policy = { ...POLICY, [key]: current };
        const patch = { hasExpiration: true, [key]: part };
        expect(timeOffPolicyUpdate.body(policy, patch)).toMatchObject({ [key]: expected });
        expect(Object.keys(timeOffPolicyUpdate.body(policy, patch)[key as "approve"])).toEqual(
            expect.arrayContaining(Object.keys(expected)),
        );
        expect(timeOffPolicyUpdate.changed(policy, patch)).toEqual(["hasExpiration", key]);
        expect(timeOffPolicyUpdate.changed({ ...policy, [key]: expected }, patch)).toEqual(["hasExpiration"]);
    });

    it.each([
        [{ approve: { requiresAproval: true } }, "has no field approve.requiresAproval."],
        [{ approve: { requiresApproval: "yes" } }, "update's approve.requiresApproval is invalid."],
        [{ approve: true }, "update's approve is invalid."],
        [{ approve: null }, "update's approve is invalid."],
        [{ automaticTimeEntryCreation: { defaultEntities: { projectId: 5 } } }, "defaultEntities.projectId is invalid."],
        [{ automaticTimeEntryCreation: { defaultEntities: { project: "p" } } }, "defaultEntities.project."],
        [{ users: ["u"] }, "update's users is invalid."],
        [{ userGroups: "g" }, "update's userGroups is invalid."],
    ])("refuses a nested patch it could not send: %j", (patch, message) => {
        const body = timeOffPolicyUpdate.body as (current: unknown, patch: object) => unknown;
        expect(() => body(POLICY, { hasExpiration: true, ...patch })).toThrow(TypeError);
        expect(() => body(POLICY, { hasExpiration: true, ...patch })).toThrow(message);
    });

    it("refuses a nested merge over a record it cannot read", () => {
        const policy = { ...POLICY, approve: { ...POLICY.approve, requiresApproval: "yes" } };
        expect(() => timeOffPolicyUpdate.body(policy, { hasExpiration: true, approve: { teamManagers: true } })).toThrow(
            new UnsafeUpdateError("time-off policy", "approve.requiresApproval"),
        );
    });

    it.each([
        [{ enabled: false, defaultEntities: null }],
        [{ enabled: null, defaultEntities: null }],
        [null],
    ])("leaves out automatic time entries that are off: %j", (automaticTimeEntryCreation) => {
        const body = timeOffPolicyUpdate.body({ ...POLICY, automaticTimeEntryCreation }, { hasExpiration: true });
        expect(body).not.toHaveProperty("automaticTimeEntryCreation");
    });

    it("keeps the entities of automatic time entries that are off, and refuses to lose those that are on", () => {
        const off = { enabled: false, defaultEntities: { projectId: "p", taskId: "t" } };
        const body = (automaticTimeEntryCreation: object) =>
            timeOffPolicyUpdate.body({ ...POLICY, automaticTimeEntryCreation }, { hasExpiration: true });
        expect(body(off).automaticTimeEntryCreation).toEqual(off);
        expect(body({ enabled: true, defaultEntities: { projectId: null, taskId: null } }).automaticTimeEntryCreation).toEqual({
            enabled: true, defaultEntities: {},
        });
        expect(() => body({ enabled: true, defaultEntities: null })).toThrow(
            new UnsafeUpdateError("time-off policy", "automaticTimeEntryCreation.defaultEntities"),
        );
    });

    it.each([
        [{ automaticTimeEntryCreation: true, projectId: "p", taskId: "t" }, { projectId: "p", taskId: "t" }],
        [{ automaticTimeEntryCreation: true, projectId: "p", taskId: null }, { projectId: "p" }],
        [{ automaticTimeEntryCreation: true, projectId: null, taskId: "t" }, { taskId: "t" }],
        [{ automaticTimeEntryCreation: false, projectId: "p" }, undefined],
        [{ automaticTimeEntryCreation: null, projectId: "p" }, undefined],
    ])("rebuilds a holiday's automatic time entries from its flat fields: %j", (record, defaultEntities) => {
        expect(holidayUpdate.body({ ...HOLIDAY, ...record }).automaticTimeEntryCreation).toEqual(
            defaultEntities && { enabled: true, defaultEntities },
        );
    });

    it("reports a nested problem with its full path", () => {
        const broken = { ...POLICY, automaticTimeEntryCreation: { enabled: true, defaultEntities: { projectId: 1, taskId: null } } };
        expect(() => timeOffPolicyUpdate.body(broken, { hasExpiration: true })).toThrow(
            "automaticTimeEntryCreation.defaultEntities.projectId",
        );
    });

    it.each([
        [[{ customFieldId: " ", value: 1 }], "customFieldValues[0].customFieldId"],
        [[{ customFieldId: 1, value: 1 }], "customFieldValues[0].customFieldId"],
        [[{ customFieldId: "a", value: 1 }, { customFieldId: " a ", value: 2 }], "customFieldValues[1].customFieldId"],
        [[{ customFieldId: "a", sourceType: "OTHER", value: 1 }], "customFieldValues[0].sourceType"],
        [[{ customFieldId: "a" }], "customFieldValues[0].value"],
        [[{ customFieldId: "a", value: Number.NaN }], "customFieldValues[0].value"],
        [[{ customFieldId: "a", value: [undefined] }], "customFieldValues[0].value"],
        [[{ customFieldId: "a", value: { deep: Number.POSITIVE_INFINITY } }], "customFieldValues[0].value"],
        ["text", "customFields"],
        [["text"], "customFields"],
    ])("refuses time-entry custom fields it cannot write back: %j", (customFieldValues, field) => {
        const entry = { ...ENTRY, customFieldValues };
        expect(() => timeEntryUpdate.body(entry)).toThrow(new UnsafeUpdateError("time entry", field));
    });

    it("writes custom fields back without the source a time entry itself owns", () => {
        const entry = {
            ...ENTRY,
            type: "TIME_OFF",
            customFieldValues: [
                { customFieldId: " a ", sourceType: "TIMEENTRY", value: null, name: "ignored" },
                { customFieldId: "b", sourceType: "PROJECT", value: { deep: ["x", 1, true] } },
            ],
        };
        expect(timeEntryUpdate.body(entry)).toEqual({
            start: "2026-01-01T09:00:00Z",
            description: "",
            billable: true,
            customFields: [{ customFieldId: "a", value: null }, { customFieldId: "b", sourceType: "PROJECT", value: { deep: ["x", 1, true] } }],
        });
    });

    it("compares invoice percentages in the unit the update takes", () => {
        const invoice = { ...INVOICE, tax: 1000 };
        expect(invoiceUpdate.changed(invoice, { taxPercent: 10 })).toEqual([]);
        expect(invoiceUpdate.changed(invoice, { taxPercent: 11 })).toEqual(["taxPercent"]);
        expect(invoiceUpdate.body(invoice, { note: "x" })).toMatchObject({ note: "x", taxPercent: 10 });
    });

    it.each([
        ["note", 5],
        ["billFrom", { a: 1 }],
        ["taxType", "VAT"],
        ["visibleZeroFields", ["VAT"]],
        ["visibleZeroFields", "VAT"],
        ["clientId", 5],
        ["dueDate", "soon"],
        ["discountPercent", Number.NaN],
    ])("refuses an invoice whose %s it could not write back", (field, value) => {
        const invoice = { ...INVOICE, [READ_PATHS[field] ?? field]: value };
        expect(() => invoiceUpdate.body(invoice, { subject: "New" })).toThrow(new UnsafeUpdateError("invoice", field));
    });

    // Clockify charges a tax only while visibleZeroFields names it, and adds a tax that starts to show to every line
    // (live-open-tax-lines.json rows 16 to 64).
    it.each([undefined, null, [], "TAX", ["TAX"], ["TAX_2"], ["DISCOUNT"], ["TAX_2", "TAX"]])(
        "keeps the taxes and the shown fields %j of an invoice, whatever its lines have",
        (visibleZeroFields) => {
            const items = ["TAX1", "TAX2", "TAX1TAX2", "NONE", undefined].map((applyTaxes) => ({ applyTaxes }));
            for (const [tax, tax2] of [[1000, 300], [1000, 0], [0, 300], [0, 0]] as const) {
                const body = invoiceUpdate.body({ ...INVOICE, tax, tax2, items, visibleZeroFields }, { note: "x", taxPercent: tax / 100 });
                expect(body).toMatchObject({ note: "x", taxPercent: tax / 100, tax2Percent: tax2 / 100 });
                expect(body.visibleZeroFields).toEqual(visibleZeroFields == null ? undefined : [visibleZeroFields].flat());
            }
        },
    );

    it.each([
        [[], { taxPercent: 15 }, ["TAX"]],
        [["DISCOUNT"], { taxPercent: 15 }, ["DISCOUNT", "TAX"]],
        [["TAX"], { taxPercent: 15 }, ["TAX"]],
        [[], { tax2Percent: 5 }, ["TAX_2"]],
        [[], { taxPercent: 15, tax2Percent: 5 }, ["TAX", "TAX_2"]],
        [[], { taxPercent: 15, visibleZeroFields: [] }, []],
        [["TAX"], { taxPercent: 0 }, ["TAX"]],
        [["TAX", "TAX_2"], { visibleZeroFields: [] }, []],
    ] as const)("charges a new tax percentage: %j patched with %j shows %j", (visibleZeroFields, patch, expected) => {
        const invoice = { ...INVOICE, tax: 1000, tax2: 300, visibleZeroFields, items: [{ applyTaxes: "NONE" }] };
        expect(invoiceUpdate.body(invoice, patch as object).visibleZeroFields).toEqual(expected);
    });

    it.each([
        ["TAX", ["TAX1", "TAX1TAX2"], true],
        ["TAX", ["TAX1", "NONE"], false],
        ["TAX", ["TAX2"], false],
        ["TAX", [undefined], false],
        ["TAX_2", ["TAX2", "TAX1TAX2"], true],
        ["TAX_2", ["TAX1"], false],
    ] as const)("shows a stored tax %s by itself only when each line has it: %j", (field, taxes, safe) => {
        const invoice = { ...INVOICE, tax: 1000, tax2: 300, visibleZeroFields: [], items: taxes.map((applyTaxes) => ({ applyTaxes })) };
        const show = (more: object) => () => invoiceUpdate.body(invoice, { visibleZeroFields: [field], ...more });
        if (safe) expect(show({})().visibleZeroFields).toEqual([field]);
        else expect(show({})).toThrow(new UnsafeUpdateError("invoice", "items.applyTaxes"));
        expect(show({ taxPercent: 10, tax2Percent: 3 })().visibleZeroFields).toEqual([field]);
        expect(invoiceUpdate.body({ ...invoice, tax: 0, tax2: 0 }, { visibleZeroFields: [field] }).visibleZeroFields).toEqual([field]);
    });

    it.each([
        [projectUpdate, { ...PROJECT, hourlyRate: { amount: 100, since: "s", currency: "USD" } },
            { name: "A", hourlyRate: { amount: 100, since: "s" } }],
        [timeOffPolicyUpdate, { ...POLICY, toilSyncMethod: "ADD_NEW_USERS" }, { toilSyncMethod: "ADD_NEW_USERS" }],
    ] as const)("compares fields the API keeps by itself, and does not send them back: %#", (update, record, same) => {
        const needs = update === timeOffPolicyUpdate ? { hasExpiration: true } : {};
        const { body, changed } = update as unknown as {
            body: (current: unknown, patch?: object) => Json;
            changed: (current: unknown, patch: object) => string[];
        };
        expect(changed(record, same)).toEqual([]);
        for (const [key, value] of Object.entries(same)) {
            const other = typeof value === "object" ? { amount: 5 } : key === "name" ? "B" : "REMOVE_USERS";
            expect(changed(record, { [key]: other })).toEqual([key]);
            expect(Object.keys(body(record, needs))).not.toContain(key);
            expect(body(record, { ...needs, [key]: other })).toMatchObject({ [key]: other });
        }
    });

    it("refuses a policy's toilSyncMethod that Clockify does not know", () => {
        const patch = { hasExpiration: true, toilSyncMethod: "AUTO" } as object;
        const body = timeOffPolicyUpdate.body as (current: unknown, patch: object) => unknown;
        expect(() => body(POLICY, patch)).toThrow("update's toilSyncMethod is invalid.");
    });

    it.each(["clientId", "color"])("carries a project's %s unless it is empty", (key) => {
        expect(projectUpdate.body({ ...PROJECT, [key]: "v" })).toHaveProperty(key, "v");
        expect(projectUpdate.body({ ...PROJECT, [key]: "" })).not.toHaveProperty(key);
        expect(projectUpdate.body({ ...PROJECT, [key]: null })).not.toHaveProperty(key);
        expect(projectUpdate.body(PROJECT, { [key]: "" })).toHaveProperty(key, "");
        expect(projectUpdate.changed({ ...PROJECT, [key]: "v" }, { [key]: "v" })).toEqual([]);
        expect(projectUpdate.changed({ ...PROJECT, [key]: "v" }, { [key]: "w" })).toEqual([key]);
    });

    it("carries a project's note, empty or not", () => {
        for (const note of ["", "n"]) expect(projectUpdate.body({ ...PROJECT, note }).note).toBe(note);
    });

    it("keeps an archived project archived", () => {
        expect(projectUpdate.body({ ...PROJECT, archived: true }, { note: "m" }).archived).toBe(true);
    });

    it("carries a client's currency when the record has it", () => {
        expect(clientUpdate.body(CLIENT, { name: "B" }).currencyId).toBe("c");
        expect(clientUpdate.changed(CLIENT, { currencyId: "c" })).toEqual([]);
        expect(clientUpdate.changed(CLIENT, { currencyId: "d" })).toEqual(["currencyId"]);
    });

    it("carries a policy's negative balance without amountValidForTimeUnit, which no read returns", () => {
        const { amountValidForTimeUnit: _unread, ...negativeBalance } = NEGATIVE;
        const body = timeOffPolicyUpdate.body({ ...POLICY, negativeBalance }, { hasExpiration: true });
        expect(body.negativeBalance).toEqual(negativeBalance);
    });

    it.each(["amount", "period", "shouldReset", "timeUnit"])("refuses a policy whose negative balance has no %s", (key) => {
        const negativeBalance = { ...NEGATIVE, [key]: undefined };
        expect(() => timeOffPolicyUpdate.body({ ...POLICY, negativeBalance }, { hasExpiration: true })).toThrow(
            new UnsafeUpdateError("time-off policy", `negativeBalance.${key}`),
        );
    });

    it.each([
        ["approve", undefined, { requiresApproval: false }, "approve.specificMembers"],
        ["approve", null, {}, "approve.requiresApproval"],
        ["automaticTimeEntryCreation", { enabled: true }, { enabled: true }, "automaticTimeEntryCreation.defaultEntities"],
        ["automaticTimeEntryCreation", undefined, { enabled: true }, "automaticTimeEntryCreation.defaultEntities"],
        ["negativeBalance", undefined, { amount: 1 }, "negativeBalance.period"],
        ["automaticAccrual", null, {}, "automaticAccrual.amount"],
    ])("refuses to merge part of a policy's %s into %j", (key, current, part, field) => {
        const body = timeOffPolicyUpdate.body as (current: unknown, patch: object) => unknown;
        expect(() => body({ ...POLICY, [key]: current }, { hasExpiration: true, [key]: part })).toThrow(
            new UnsafeUpdateError("time-off policy", field),
        );
    });

    it("needs the amount of a rate and of an accrual", () => {
        const { amount: _amount, ...rest } = ACCRUAL;
        const policy = { ...POLICY, automaticAccrual: rest };
        expect(() => timeOffPolicyUpdate.body(policy, { hasExpiration: true })).toThrow("automaticAccrual.amount is missing");
        expect(() => projectUpdate.body(PROJECT, { hourlyRate: {} } as object)).toThrow("hourlyRate.amount is missing");
        const none = { ...POLICY, automaticAccrual: { ...ACCRUAL, amount: null } };
        expect(() => timeOffPolicyUpdate.body(none, { hasExpiration: true })).toThrow("automaticAccrual.amount is missing");
        const unpriced = { ...PROJECT, hourlyRate: { amount: null } };
        expect(() => projectUpdate.body(unpriced, { hourlyRate: { since: "s" } } as object)).toThrow("hourlyRate.amount is missing");
    });

    it("sends a rate without the date of the one it replaces", () => {
        const project = { ...PROJECT, hourlyRate: { amount: 100, since: "2020-01-01T00:00:00Z" } };
        expect(projectUpdate.body(project, { hourlyRate: { amount: 200 } }).hourlyRate).toEqual({ amount: 200 });
        const dated = { amount: 100, since: "2026-01-01T00:00:00Z" };
        expect(projectUpdate.body(project, { hourlyRate: dated }).hourlyRate).toEqual(dated);
        expect(projectUpdate.changed(project, { hourlyRate: dated })).toEqual(["hourlyRate"]);
        expect(() => projectUpdate.body(project, { hourlyRate: { amount: 1.5 } })).toThrow("hourlyRate.amount is invalid");
    });

    it("compares values whatever the order of their keys", () => {
        const scoped = { status: "ACTIVE" as const, ids: ["u"], contains: "CONTAINS" as const };
        const policy = { ...POLICY, everyoneIncludingNew: false, userIds: ["u"] };
        expect(timeOffPolicyUpdate.changed(policy, { hasExpiration: true, users: scoped })).toEqual(["hasExpiration"]);
        const field = { name: "F", type: "TXT", workspaceDefaultValue: { b: [{ d: 1, c: 2 }], a: 1 } };
        expect(customFieldUpdate.changed(field, { workspaceDefaultValue: { a: 1, b: [{ c: 2, d: 1 }] } })).toEqual([]);
        expect(customFieldUpdate.changed(field, { workspaceDefaultValue: { a: 1, b: [{ c: 2, d: 2 }] } })).toEqual(["workspaceDefaultValue"]);
    });

    it("copies what it carries", () => {
        const record = { ...CLIENT, ccEmails: ["a@example.com"] };
        const body = clientUpdate.body(record);
        expect(body.ccEmails).toEqual(record.ccEmails);
        expect(body.ccEmails).not.toBe(record.ccEmails);
    });
});

describe("apply", () => {
    function server(record: Json | undefined) {
        const requests: Array<{ method: string; path: string; body: unknown; probe: string | null }> = [];
        const fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
            const request = new Request(input, init);
            const path = new URL(request.url).pathname;
            const body: unknown = request.method === "GET" ? undefined : await request.json();
            requests.push({ method: request.method, path, body, probe: request.headers.get("x-probe") });
            if (request.method === "PUT") return Response.json({ id: "x", ...(body as Json) });
            return Response.json(path.endsWith("/x") ? record : [record].filter(Boolean));
        };
        return { client: createClockifyClient({ apiKey: "k", fetch }), requests };
    }

    it("reads, then replaces with the merged body", async () => {
        const { client, requests } = server({ id: "x", name: "Old", archived: true });
        const result = await tagUpdate.apply(client, { workspaceId: "w", tagId: "x" }, { name: "New" });
        expect(result).toEqual({ changed: ["name"], entity: { id: "x", name: "New", archived: true } });
        expect(requests.map(({ method }) => method)).toEqual(["GET", "PUT"]);
        expect(requests[1]?.body).toEqual({ name: "New", archived: true });
    });

    it("sends nothing when nothing would change", async () => {
        const record = { id: "x", name: "Old", archived: true };
        const { client, requests } = server(record);
        const result = await tagUpdate.apply(client, { workspaceId: "w", tagId: "x" }, { name: "Old" });
        expect(result).toEqual({ changed: [], entity: record });
        expect(requests.map(({ method }) => method)).toEqual(["GET"]);
    });

    it("sends nothing when the record cannot be written back", async () => {
        const { client, requests } = server({ id: "x", name: "Old" });
        await expect(tagUpdate.apply(client, { workspaceId: "w", tagId: "x" }, { name: "New" })).rejects.toThrow(
            UnsafeUpdateError,
        );
        expect(requests.map(({ method }) => method)).toEqual(["GET"]);
    });

    it.each([
        ["holiday", holidayUpdate, { holidayId: "x" }, HOLIDAY],
        ["custom field", customFieldUpdate, { customFieldId: "x" }, { name: "Field", type: "TXT" }],
        ["expense category", expenseCategoryUpdate, { categoryId: "x" }, CATEGORY],
    ] as const)("finds a %s in its list, because it has no route of its own", async (_label, update, ref, record) => {
        const found = server({ id: "x", ...record });
        const apply = update.apply as unknown as (
            client: unknown, ref: object, patch: object, options?: object,
        ) => Promise<{ changed: string[] }>;
        const options = { headers: { "x-probe": "p" } };
        await expect(apply(found.client, { workspaceId: "w", ...ref }, { name: "New" }, options)).resolves.toMatchObject({
            changed: ["name"],
        });
        expect(found.requests.map(({ probe }) => probe)).toEqual(found.requests.map(() => "p"));
        const missing = server(undefined);
        await expect(apply(missing.client, { workspaceId: "w", ...ref }, { name: "New" })).rejects.toThrow("not found");
        expect(missing.requests.every(({ method }) => method === "GET")).toBe(true);
    });

    it.each([
        ["client", clientUpdate, { clientId: "x" }, CLIENT, { name: "B" }],
        ["task", taskUpdate, { projectId: "p", taskId: "x" }, TASK, { name: "B" }],
        ["project", projectUpdate, { projectId: "x" }, PROJECT, { name: "B" }],
        ["time entry", timeEntryUpdate, { timeEntryId: "x" }, ENTRY, { description: "B" }],
        ["webhook", webhookUpdate, { webhookId: "x" }, { name: "AA", url: "https://example.com", webhookEvent: "NEW_TAG", triggerSourceType: "WORKSPACE_ID", triggerSource: ["w"] }, { name: "BB" }],
        ["invoice", invoiceUpdate, { invoiceId: "x" }, INVOICE, { note: "B" }],
        ["time-off policy", timeOffPolicyUpdate, { policyId: "x" }, POLICY, { name: "B", hasExpiration: false }],
    ] as const)("updates a %s through its own route", async (_label, update, ref, record, patch) => {
        const { client, requests } = server({ id: "x", ...record });
        const apply = update.apply as unknown as (
            client: unknown, ref: object, patch: object, options: object,
        ) => Promise<{ changed: string[] }>;
        const result = await apply(client, { workspaceId: "w", ...ref }, patch, { headers: { "x-probe": "p" } });
        expect(result.changed).toEqual(Object.keys(patch));
        expect(requests.map(({ probe }) => probe)).toEqual(requests.map(() => "p"));
        const put = requests.find(({ method }) => method === "PUT");
        expect(put?.path).toMatch(/\/x$/);
        expect(put?.body).toMatchObject(patch);
    });

    it.each([401, 403, 404, 429])("does not call an invoice update failed when reading it back answers %s", async (status) => {
        const methods: string[] = [];
        const client = createClockifyClient({
            apiKey: "k",
            maxRetries: 0,
            fetch: async (input, init) => {
                methods.push(new Request(input, init).method);
                return methods.length < 3 ? Response.json(methods.length === 1 ? INVOICE : {}) : Response.json({}, { status });
            },
        });
        const failure: unknown = await invoiceUpdate
            .apply(client, { workspaceId: "w", invoiceId: "x" }, { note: "B" })
            .then(() => undefined, (error: unknown) => error);
        expect(methods).toEqual(["GET", "PUT", "GET"]);
        expect(failure).toMatchObject({
            message: "The invoice was updated. Reading it back failed.",
            cause: expect.objectContaining({ statusCode: status }) as unknown,
        });
        expect(classifyWriteOutcome(failure)).toBe("possibly-committed");
        expect((failure as PartialOperationError).operation).toEqual({
            entity: "invoice",
            id: "x",
            applied: ["update"],
            failed: "read-back",
            failedOutcome: "not-applied",
        });
        expect(failure).toBeInstanceOf(PartialOperationError);
    });

    it.each([
        ["invoice", invoiceUpdate, { invoiceId: "x" }, INVOICE, { note: "B" }],
        ["project custom field", projectCustomFieldUpdate, { projectId: "p", customFieldId: "x" },
            [{ id: "x", name: "City", projectDefaultValues: [{ projectId: "p", value: "A" }] }], { defaultValue: "B" }],
        ["recurring assignment", recurringAssignmentUpdate, { assignmentId: "x", start: "2099-03-01T00:00:00Z", end: "2099-03-08T00:00:00Z" },
            [{ id: "x", period: { start: "2099-03-02T00:00:00Z", end: "2099-03-05T00:00:00Z" }, hoursPerDay: 5, billable: false }], { hoursPerDay: 6 }],
    ] as const)("does not call an applied %s update refused when Clockify's rate limit refuses the read after it", async (entity, update, ref, record, patch) => {
        const methods: string[] = [];
        const client = createClockifyClient({
            apiKey: "k",
            maxRetries: 0,
            fetch: async (input, init) => {
                methods.push(new Request(input, init).method);
                if (methods.length < 3) return Response.json(methods.length === 1 ? record : {});
                return Response.json({ message: "Too many requests!", code: 429 }, { status: 429, headers: { "Retry-After": "0" } });
            },
        });
        const apply = update.apply as unknown as (client: unknown, ref: object, patch: object) => Promise<unknown>;
        const outcome = await runWrite(() => apply(client, { workspaceId: "w", ...ref }, patch), { extractId: false });
        expect(outcome).toMatchObject({
            status: "possibly-committed",
            error: { operation: { entity, id: "x", applied: ["update"], failed: "read-back" }, cause: { statusCode: 429 } },
        });
        expect(methods).toEqual(["GET", expect.stringMatching(/^P(UT|ATCH)$/), "GET"]);
    });

    // live-assignment-filters.json row 188: an assignment keeps its ID when it moves to another day.
    it("answers with an assignment that it moved out of the window of its reference", async () => {
        const { fetch, workspaceId, userId } = createClockifyEmulator({ rateLimit: false });
        const client = createClockifyClient({ apiKey: "k", fetch });
        const { id: projectId } = await client.projects.create({ workspaceId, name: "Site" });
        const day = (date: string) => ({ start: `${date}T00:00:00Z`, end: `${date}T00:00:00Z` });
        const [made] = await client.scheduling.createRecurring({ workspaceId, userId, projectId, ...day("2099-06-15"), hoursPerDay: 4 });
        for (const [from, to] of [["2099-06-15", "2099-07-13"], ["2099-07-13", "2099-05-04"]] as const) {
            const { entity } = await recurringAssignmentUpdate.apply(client, { workspaceId, assignmentId: made!.id!, ...day(from) }, day(to));
            expect(entity).toMatchObject({ id: made!.id, period: { start: `${to}T00:00:00Z` }, hoursPerDay: 4 });
        }
    });

    it("answers with the invoice as it reads after the update", async () => {
        const answers = [INVOICE, { id: "put" }, { ...INVOICE, note: "B", amount: 5 }];
        const client = createClockifyClient({ apiKey: "k", fetch: async () => Response.json(answers.shift()) });
        const result = await invoiceUpdate.apply(client, { workspaceId: "w", invoiceId: "x" }, { note: "B" });
        expect(result).toEqual({ changed: ["note"], entity: { ...INVOICE, note: "B", amount: 5 } });
    });

    it("reports an invoice update that Clockify refused as it is", async () => {
        const client = createClockifyClient({
            apiKey: "k",
            fetch: async (input, init) =>
                new Request(input, init).method === "GET" ? Response.json(INVOICE) : Response.json({}, { status: 400 }),
        });
        const update = invoiceUpdate.apply(client, { workspaceId: "w", invoiceId: "x" }, { note: "B" });
        await expect(update).rejects.toMatchObject({ statusCode: 400 });
    });

    it("sends the record only when a field the API keeps by itself differs", async () => {
        const record = { id: "x", ...PROJECT, public: false };
        const { client, requests } = server(record);
        const ref = { workspaceId: "w", projectId: "x" };
        await expect(projectUpdate.apply(client, ref, { name: "A", color: "#aabbcc" })).resolves.toEqual({ changed: [], entity: record });
        expect(requests.map(({ method }) => method)).toEqual(["GET"]);
        await expect(projectUpdate.apply(client, ref, { name: "A", color: "#000000" })).resolves.toMatchObject({ changed: ["color"] });
        expect(requests.at(-1)?.body).toEqual({
            billable: true, isPublic: false, archived: false, note: "", name: "A", color: "#000000",
        });
    });

    it("refuses an unknown field before it writes", async () => {
        const { client, requests } = server({ id: "x", name: "Old", archived: true });
        const patch = JSON.parse('{"__proto__":{"name":"x"}}') as object;
        await expect(tagUpdate.apply(client, { workspaceId: "w", tagId: "x" }, patch)).rejects.toThrow("no field __proto__");
        expect(requests.map(({ method }) => method)).toEqual(["GET"]);
    });
});

describe("webhookTriggerSource", () => {
    const base = { workspaceId: "w", webhookEvent: "NEW_TAG", triggerSourceType: "WORKSPACE_ID" } as const;

    it.each([
        [{ ...base }, ["w"]],
        [{ ...base, triggerSource: ["w"] }, ["w"]],
        [{ ...base, triggerSourceType: "PROJECT_ID", triggerSource: ["p", "q"] }, ["p", "q"]],
        [{ ...base, webhookEvent: "USER_UPDATED", triggerSourceType: "USER_ID", triggerSource: ["u"] }, ["u"]],
    ] as const)("accepts %j", (input, expected) => {
        expect(webhookTriggerSource(input)).toEqual(expected);
    });

    it.each([
        [{ ...base, triggerSource: ["other"] }, "foreign workspace"],
        [{ ...base, triggerSourceType: "PROJECT_ID" }, "is required"],
        [{ ...base, triggerSourceType: "PROJECT_ID", triggerSource: [" "] }, "nonempty"],
        [{ ...base, triggerSourceType: "PROJECT_ID", triggerSource: ["w"] }, "pinned workspace"],
        [{ ...base, webhookEvent: "USER_EMAIL_CHANGED" }, "requires triggerSourceType USER_ID"],
        [{ ...base, webhookEvent: "USER_UPDATED", triggerSourceType: "USER_ID" }, "nonempty triggerSource"],
    ] as const)("rejects %j", (input, message) => {
        expect(() => webhookTriggerSource(input)).toThrow(message);
    });
});

describe("expenseChangeFields", () => {
    it("names the fields that are present, in the API's vocabulary", () => {
        expect(expenseChangeFields({})).toEqual([]);
        expect(expenseChangeFields({ amount: 0, notes: undefined, billable: false })).toEqual(["AMOUNT", "BILLABLE"]);
        expect(
            expenseChangeFields({
                amount: 1, date: "d", projectId: "p", taskId: "t", categoryId: "c", notes: "n", billable: true, file: "f", userId: "u",
            }),
        ).toEqual(["AMOUNT", "DATE", "PROJECT", "TASK", "CATEGORY", "NOTES", "BILLABLE", "FILE", "USER"]);
    });
});

describe("project estimate body", () => {
    const project = {
        timeEstimate: { estimate: "PT10H", type: "MANUAL", active: true, resetOption: "MONTHLY", includeNonBillable: false },
        budgetEstimate: { estimate: 100000, type: "MANUAL", active: false, resetOption: null, includeExpenses: true },
    };

    it("carries the stored resetOption and include flags the PATCH would clear or reset", () => {
        expect(projectEstimateBody(project, { timeEstimate: { estimate: "PT20H" } })).toEqual({
            timeEstimate: { estimate: "PT20H", type: "MANUAL", active: true, resetOption: "MONTHLY", includeNonBillable: false },
            budgetEstimate: { estimate: 100000, type: "MANUAL", active: false, includeExpenses: true },
        });
    });

    it("keeps the other estimate, which leaving it out would turn off", () => {
        const body = projectEstimateBody(project, { budgetEstimate: { includeExpenses: false } });
        expect(body.timeEstimate).toEqual(project.timeEstimate);
        expect(body.budgetEstimate).toEqual({ estimate: 100000, type: "MANUAL", active: false, includeExpenses: false });
    });

    it("turns the other estimate off when the patch turns one on", () => {
        const body = projectEstimateBody(project, { budgetEstimate: { active: true } });
        expect(body.budgetEstimate).toMatchObject({ active: true, includeExpenses: true });
        expect(body.timeEstimate).toMatchObject({ active: false, resetOption: "MONTHLY" });
    });

    // Clockify stores 0 for an active MANUAL budget without its amount, and keeps a time estimate (live-open-estimate-without-amount.json).
    it("refuses to keep on a budget whose amount the caller cannot see", () => {
        const hidden = { ...project, timeEstimate: { ...project.timeEstimate, active: false }, budgetEstimate: { ...project.budgetEstimate, estimate: null, active: true } };
        const refusal = new UnsafeUpdateError("project", "budgetEstimate.estimate");
        for (const patch of [{}, { budgetEstimate: { includeExpenses: false } }, { timeEstimate: { includeNonBillable: true } },
            { budgetEstimate: { ...hidden.budgetEstimate, includeExpenses: false } }]) {
            expect(() => projectEstimateBody(hidden, patch as object)).toThrow(refusal);
        }
        const off = { ...hidden, budgetEstimate: { ...hidden.budgetEstimate, active: false } };
        expect(() => projectEstimateBody(off, { budgetEstimate: { active: true } })).toThrow(refusal);

        const { budgetEstimate } = projectEstimateBody(off, { timeEstimate: { includeNonBillable: true } });
        expect(budgetEstimate).toEqual({ type: "MANUAL", active: false, includeExpenses: true });
        expect(projectEstimateBody(hidden, { budgetEstimate: { estimate: 500 } }).budgetEstimate).toMatchObject({ estimate: 500, active: true });
        expect(projectEstimateBody(hidden, { timeEstimate: { active: true } }).budgetEstimate).toMatchObject({ active: false });
        const hours = { ...project, timeEstimate: { ...project.timeEstimate, estimate: null } };
        expect(projectEstimateBody(hours, { timeEstimate: { includeNonBillable: true } }).timeEstimate).toMatchObject({ active: true, includeNonBillable: true });
    });

    it("sends an estimateReset that the patch gives", () => {
        const estimateReset = { interval: "MONTHLY", dayOfMonth: 1, hour: 0 } as const;
        expect(projectEstimateBody(project, { estimateReset })).toEqual({
            estimateReset,
            timeEstimate: project.timeEstimate,
            budgetEstimate: { estimate: 100000, type: "MANUAL", active: false, includeExpenses: true },
        });
    });

    // live-estimate-types.json: Clockify keeps an amount only from a body with active: true and type: "MANUAL". It answers 200 to every
    // other form and drops the amount.
    describe("a new amount", () => {
        const fresh = { timeEstimate: { estimate: "PT0S", type: "AUTO", active: false, resetOption: null, includeNonBillable: true }, budgetEstimate: null };

        it("is sent as MANUAL, which no estimate of a new project is", () => {
            expect(projectEstimateBody(fresh, { timeEstimate: { estimate: "PT40H", active: true } }))
                .toEqual({ timeEstimate: { estimate: "PT40H", type: "MANUAL", active: true, includeNonBillable: true } });
            expect(projectEstimateBody(fresh, { budgetEstimate: { estimate: 100000, active: true } }).budgetEstimate)
                .toEqual({ estimate: 100000, type: "MANUAL", active: true });
        });

        it.each([
            ["an estimate that is off", fresh, { timeEstimate: { estimate: "PT40H" } }, /timeEstimate\.estimate "PT40H".*active: true.*MANUAL/],
            ["a budget that the project does not have", fresh, { budgetEstimate: { estimate: 100000 } }, /budgetEstimate\.estimate 100000/],
            ["an estimate that the patch turns off", project, { timeEstimate: { estimate: "PT20H", active: false } }, /timeEstimate/],
            ["an estimate that counts the tasks", project, { timeEstimate: { estimate: "PT20H", type: "AUTO" } }, /timeEstimate/],
            ["an estimate that the patch makes count the tasks", project, { timeEstimate: { estimate: "PT10H", type: "AUTO" } }, /timeEstimate/],
        ] as const)("is refused for %s, because Clockify would drop it", (_case, current, patch, message) => {
            expect(() => projectEstimateBody(current, patch)).toThrow(message);
        });

        it("fixes an estimate that counts the tasks, also when both amounts are equal", () => {
            const counted = { timeEstimate: { ...project.timeEstimate, type: "AUTO" } };
            expect(projectEstimateBody(counted, { timeEstimate: { estimate: "PT10H" } })).toEqual({ timeEstimate: project.timeEstimate });
        });

        it("is not what a patch gives that repeats the stored amount", () => {
            expect(projectEstimateBody(project, { timeEstimate: { estimate: "PT10H", active: false } }).timeEstimate)
                .toMatchObject({ estimate: "PT10H", type: "MANUAL", active: false });
            const counted = { timeEstimate: { ...project.timeEstimate, type: "AUTO" } };
            expect(projectEstimateBody(counted, { timeEstimate: { ...counted.timeEstimate, type: "AUTO", resetOption: "WEEKLY" } }).timeEstimate)
                .toEqual({ ...counted.timeEstimate, resetOption: "WEEKLY" });
        });
    });
});

describe("project memberships body", () => {
    const project = {
        memberships: [
            { userId: "a", hourlyRate: { amount: 7700, currency: "USD" }, costRate: { amount: 3300, currency: "USD" } },
            { userId: "b", hourlyRate: null, costRate: null },
        ],
    };

    it("carries the stored rates a membership without them would clear", () => {
        expect(projectMembershipsBody(project, { memberships: [{ userId: "a" }, { userId: "b" }] })).toEqual({
            memberships: [{ userId: "a", hourlyRate: { amount: 7700 }, costRate: { amount: 3300 } }, { userId: "b" }],
        });
    });

    it("sends a given rate as given and keeps the members the list leaves out", () => {
        expect(projectMembershipsBody(project, { memberships: [{ userId: "a", hourlyRate: { amount: 1 } }, { userId: "c" }] })).toEqual({
            memberships: [{ userId: "a", hourlyRate: { amount: 1 }, costRate: { amount: 3300 } }, { userId: "c" }, { userId: "b" }],
        });
    });

    it("takes a rate away with null, and carries the stored rate only for one that is not given", () => {
        // live-rates-after-updates.json row 74: a member with an hourly rate of 2700 has none after null.
        expect(projectMembershipsBody(project, { memberships: [{ userId: "a", hourlyRate: null }, { userId: "b", costRate: null }] })).toEqual({
            memberships: [{ userId: "a", hourlyRate: null, costRate: { amount: 3300 } }, { userId: "b", costRate: null }],
        });
    });

    it("keeps an unlisted member with its stored rates, and drops it only when asked to replace the set", () => {
        expect(projectMembershipsBody(project, { memberships: [{ userId: "b" }] }).memberships).toEqual([
            { userId: "b" },
            { userId: "a", hourlyRate: { amount: 7700 }, costRate: { amount: 3300 } },
        ]);
        expect(projectMembershipsBody(project, { memberships: [{ userId: "b" }] }, { replace: true }).memberships).toEqual([{ userId: "b" }]);
    });

    it("does not carry a membership held through a group (unmeasured: groups go in userGroups, not the users list)", () => {
        const viaGroup = { memberships: [{ userId: "g", membershipType: "USERGROUP" }] };
        expect(projectMembershipsBody(viaGroup, { memberships: [{ userId: "a" }] }).memberships).toEqual([{ userId: "a" }]);
    });
});

describe("fields a replace-style PUT resets when omitted (spec/evidence/recordings/omit-defaults.json)", () => {
    // Measured on the developer workspace: each field below changed when an update left it out.
    const cases: [string, Entity["update"], Json, string[]][] = [
        ["project", projectUpdate, { name: "p", billable: true, public: false, archived: false }, ["billable"]],
        ["tag", tagUpdate, { name: "t", archived: true }, ["archived"]],
        ["client", clientUpdate, { name: "c", email: "e", address: "a", note: "n", ccEmails: [], archived: true }, ["email", "address", "note", "archived"]],
        ["task", taskUpdate, { name: "t", assigneeId: null, assigneeIds: ["a"], userGroupIds: [], budgetEstimate: 0, estimate: "PT0S", billable: true, status: "ACTIVE" }, ["assigneeIds"]],
        ["time entry", timeEntryUpdate, {
            description: "d", billable: true, projectId: "p", taskId: "k", tagIds: ["g"], type: "REGULAR", customFieldValues: [],
            timeInterval: { start: "2026-01-01T09:00:00Z", end: "2026-01-01T10:00:00Z" },
        }, ["description", "taskId", "tagIds", "end"]],
    ];
    it.each(cases)("%s update bodies carry every field that resets", (_entity, update, current, fields) => {
        const body = update.body(current) as Json;
        for (const field of fields) expect(body[field], field).toBeDefined();
    });
});

describe("Free-plan project updates (owner-stated, updateProject.free-plan-public)", () => {
    const project = { name: "p", billable: false, public: false, archived: false };
    it("sends isPublic: true on FREE when the caller did not set it, also when the project reads as private", () => {
        expect(projectUpdate.body(project, { archived: true }, { plan: "FREE" })).toMatchObject({ archived: true, isPublic: true });
        expect(projectUpdate.body(project, { isPublic: true }, { plan: "FREE_2024" })).toMatchObject({ isPublic: true });
    });
    it("refuses an explicit private project on FREE and sends nothing", async () => {
        expect(() => projectUpdate.body(project, { isPublic: false }, { plan: "FREE" })).toThrow(FreePlanProjectError);
        const update = vi.fn();
        const client = { projects: { get: async () => ({ ...project, public: true }), update } } as unknown as Parameters<typeof projectUpdate.apply>[0];
        await expect(projectUpdate.apply(client, { workspaceId: "w", projectId: "p" }, { isPublic: false }, { plan: "FREE" }))
            .rejects.toMatchObject({ name: "FreePlanProjectError", claim: "updateProject.free-plan-public" });
        expect(update).not.toHaveBeenCalled();
    });
    it("leaves isPublic as read on other plans", () => {
        expect(projectUpdate.body(project, { archived: true }, { plan: "ENTERPRISE_YEAR_2021" })).toMatchObject({ isPublic: false });
        expect(projectUpdate.body(project, { archived: true })).toMatchObject({ isPublic: false });
    });
    it("apply sends the plan-adjusted body and keeps the plan out of the request options", async () => {
        const sent: { body: Json; options: unknown }[] = [];
        const client = {
            projects: {
                get: async () => project,
                update: async ({ body }: { body: Json }, options: unknown) => { sent.push({ body, options }); return { ...project, public: true }; },
            },
        } as unknown as Parameters<typeof projectUpdate.apply>[0];
        await projectUpdate.apply(client, { workspaceId: "w", projectId: "p" }, { archived: true }, { plan: "FREE" });
        expect(sent[0]?.body).toMatchObject({ isPublic: true, archived: true });
        expect(sent[0]?.options).toEqual({});
    });
});

// Recorded: the bulk PUT clears the description (spec/evidence/recordings/omissions-gap2-<role>.json rows 6 to 8), the
// tags and the task (live-bulk-update-left-out.json rows 16 to 22) of an entry that is sent without them.
describe("bulk time-entry PUT keeps what the caller leaves out", () => {
    const entry = (id: string, extra: Json = {}) => ({ id, start: "2021-07-01T08:00:00Z", end: "2021-07-01T09:00:00Z", billable: true, ...extra });
    const stored = { description: "Stored", projectId: "p1", taskId: "t1", tagIds: ["g1", "g2"] };
    const none = { description: null, projectId: null, taskId: null, tagIds: null };

    it("reads each entry that leaves a field out, then sends its stored description, project, task and tags", async () => {
        const requests: Array<{ method: string; path: string; body: unknown }> = [];
        const fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
            const request = new Request(input, init);
            const path = new URL(request.url).pathname;
            const body: unknown = request.method === "GET" ? undefined : await request.json();
            requests.push({ method: request.method, path, body });
            if (request.method === "PUT") return Response.json(body);
            return Response.json({ ...stored, id: path.split("/").at(-1) });
        };
        const client = createClockifyClient({ apiKey: "k", fetch });
        const whole = entry("e3", { ...stored, tagIds: [] });
        await timeEntriesBulkUpdate.apply(client, { workspaceId: "w", userId: "u" }, [entry("e1"), entry("e2", { description: "Given" }), whole]);
        expect(requests.map(({ method, path }) => `${method} ${path.slice(path.indexOf("/workspaces"))}`)).toEqual([
            "GET /workspaces/w/time-entries/e1", "GET /workspaces/w/time-entries/e2", "PUT /workspaces/w/user/u/time-entries",
        ]);
        expect(requests.at(-1)?.body).toEqual([entry("e1", stored), entry("e2", { ...stored, description: "Given" }), whole]);
    });

    it("reads at most four entries at a time", async () => {
        let open = 0, most = 0;
        const get = async ({ timeEntryId }: { timeEntryId: string }): Promise<unknown> => {
            most = Math.max(most, ++open);
            await new Promise((resolve) => setTimeout(resolve, 1));
            open--;
            return { ...stored, id: timeEntryId };
        };
        const client = { timeEntries: { get, startTimer: async ({ body }: { body: unknown }) => body } } as unknown as ReturnType<typeof createClockifyClient>;
        const ids = Array.from({ length: 12 }, (_, index) => `e${index}`);
        const sent = await timeEntriesBulkUpdate.apply(client, { workspaceId: "w", userId: "u" }, ids.map((id) => entry(id)));
        expect(sent).toEqual(ids.map((id) => entry(id, stored)));
        expect(most).toBe(4);
    });

    it("an entry in the twin keeps its tags and its task, and the plain PUT clears them", async () => {
        const twin = createClockifyEmulator({ rateLimit: false });
        const { workspaceId, userId } = twin;
        const [task] = twin.state.tasks;
        const links = { projectId: String(task!.projectId), taskId: String(task!.id), tagIds: [String(twin.state.tags[0]!.id)] };
        const times = { start: "2026-03-02T09:00:00Z", end: "2026-03-02T10:00:00Z" };
        const client = createClockifyClient({ apiKey: "offline", fetch: twin.fetch, retryPolicy: false });
        const { id = "" } = await client.timeEntries.create({ workspaceId, ...times, ...links, description: "Before" });
        const change = [{ ...times, id, projectId: links.projectId, description: "After" }];

        await timeEntriesBulkUpdate.apply(client, { workspaceId, userId }, change);
        expect(await client.timeEntries.get({ workspaceId, timeEntryId: id })).toMatchObject({ ...links, description: "After" });
        await client.timeEntries.startTimer({ workspaceId, userId, body: change });
        expect(await client.timeEntries.get({ workspaceId, timeEntryId: id })).toMatchObject({ taskId: null, tagIds: [] });
    });

    it("sends what the caller gives, also an empty value, and no task of the old project", () => {
        const given = { tagIds: [], description: "", type: "REGULAR", customFields: [{ customFieldId: "f1", value: "x" }] } satisfies Partial<TimeEntryBulkItem>;
        const [cleared, moved] = timeEntriesBulkUpdate.body(
            [{ ...stored, id: "e1" }, { ...stored, id: "e2" }],
            [entry("e1", { ...given, projectId: "p1" }), entry("e2", { projectId: "p2" })],
        );
        expect(cleared).toEqual(entry("e1", { ...given, projectId: "p1", taskId: "t1" }));
        expect(moved).toEqual(entry("e2", { description: "Stored", tagIds: ["g1", "g2"], projectId: "p2" }));
    });

    it("reads the task and the tags also from the records of a hydrated entry", () => {
        const hydrated = { id: "e1", description: "Stored", projectId: "p1", task: { id: "t1" }, tags: [{ id: "g1" }, { id: "g2" }] };
        expect(timeEntriesBulkUpdate.body([hydrated], [entry("e1")])).toEqual([entry("e1", stored)]);
    });

    it.each(["description", "projectId", "taskId", "tagIds"])("refuses an entry whose record holds no %s, and leaves a null one out", (field) => {
        const partial = { ...stored, id: "e1", [field]: undefined };
        expect(() => timeEntriesBulkUpdate.body([partial], [entry("e1")])).toThrow(new UnsafeUpdateError("time entry", field));
        expect(timeEntriesBulkUpdate.body([{ ...none, id: "e1" }], [entry("e1")])).toEqual([entry("e1")]);
    });

    it("refuses an entry without a record, unless the caller gives every field", () => {
        expect(() => timeEntriesBulkUpdate.body([], [entry("e1")])).toThrow(UnsafeUpdateError);
        expect(() => timeEntriesBulkUpdate.body([], [entry("e1", { ...stored, taskId: undefined })])).toThrow(UnsafeUpdateError);
        expect(timeEntriesBulkUpdate.body([], [entry("e1", stored)])).toEqual([entry("e1", stored)]);
    });
});

// A task belongs to one project. Clockify answers 400, "Task doesn't belong to Project", to an entry whose task is not one of
// its project (spec/evidence/recordings/write-errors.json, case entry.update.task-missing).
describe("a time entry that moves to another project", () => {
    const entry = { ...ENTRY, projectId: "p1", taskId: "t1" };

    it("leaves the task of its old project behind, and names it as a change", () => {
        expect(timeEntryUpdate.body(entry, { projectId: "p2" })).toMatchObject({ projectId: "p2", taskId: null });
        expect(timeEntryUpdate.changed(entry, { projectId: "p2" })).toEqual(["projectId", "taskId"]);
        expect(timeEntryUpdate.body(entry, { projectId: null })).toMatchObject({ projectId: null, taskId: null });
    });

    it("keeps its task when the project stays, and takes the task that the caller gives", () => {
        expect(timeEntryUpdate.body(entry, { projectId: "p1" })).toMatchObject({ projectId: "p1", taskId: "t1" });
        expect(timeEntryUpdate.body(entry, { projectId: "p2", taskId: "t2" })).toMatchObject({ projectId: "p2", taskId: "t2" });
        expect(timeEntryUpdate.changed({ ...entry, taskId: null }, { projectId: "p2" })).toEqual(["projectId"]);
    });

    it("moves in the twin, which refuses the old task as Clockify does", async () => {
        const twin = createClockifyEmulator({ rateLimit: false });
        const { workspaceId } = twin;
        const [task] = twin.state.tasks;
        const client = createClockifyClient({ apiKey: "offline", fetch: twin.fetch, retryPolicy: false });
        const project = await client.projects.create({ workspaceId, name: "Moved here" });
        const { id = "" } = await client.timeEntries.create({
            workspaceId, start: "2026-03-02T09:00:00Z", end: "2026-03-02T10:00:00Z",
            projectId: String(task!.projectId), taskId: String(task!.id),
        });

        const moved = await timeEntryUpdate.apply(client, { workspaceId, timeEntryId: id }, { projectId: project.id });

        expect(moved.changed).toEqual(["projectId", "taskId"]);
        expect(await client.timeEntries.get({ workspaceId, timeEntryId: id })).toMatchObject({ projectId: project.id, taskId: null });
    });
});
