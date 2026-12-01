import fc from "fast-check";
import { describe, expect, expectTypeOf, it } from "vitest";

import { createClockifyClient } from "../create-client.js";
import { classifyWriteOutcome } from "../errors.js";
import {
    clientUpdate,
    customFieldUpdate,
    expenseCategoryUpdate,
    expenseChangeFields,
    holidayUpdate,
    invoiceUpdate,
    projectUpdate,
    tagUpdate,
    taskUpdate,
    timeEntryUpdate,
    timeOffPolicyUpdate,
    UnsafeUpdateError,
    webhookTriggerSource,
    webhookUpdate,
    type TimeOffPolicyPatch,
} from "../updates.js";
import { CLOCKIFY_WEBHOOK_EVENT_NAMES } from "../webhook-events.js";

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
    needs?: Json;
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
    approve: {},
    userIds: [],
    userGroupIds: [],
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
        }),
        patch: partial({ name, address: text, email: text, note: text, ccEmails: fc.array(text), archived: flag }),
        replace: (body) => ({ address: null, email: null, note: null, ccEmails: null, archived: false, ...body }),
        required: ["name", "archived"],
    },
    {
        entity: "task",
        update: taskUpdate,
        record: fc.record({
            name,
            assigneeId: orNull(id),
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
        record: fc.record({ billable: flag, public: flag }),
        patch: partial({ billable: flag, isPublic: flag }),
        reads: { isPublic: "public" },
        replace: ({ billable = false, isPublic = false }) => ({ billable, public: isPublic }),
        required: ["billable", "isPublic"],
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
        required: ["start", "billable"],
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
        replace: (body) => ({
            allowedValues: [],
            description: "",
            placeholder: "",
            onlyAdminCanEdit: false,
            required: false,
            status: "VISIBLE",
            workspaceDefaultValue: null,
            ...body,
        }),
        required: ["name", "type"],
    },
    {
        entity: "expense category",
        update: expenseCategoryUpdate,
        record: fc.record({ name, unit: text, priceInCents: money, hasUnitPrice: flag }),
        patch: partial({ name, unit: text, priceInCents: money, hasUnitPrice: flag }),
        replace: (body) => ({ unit: "", priceInCents: 0, hasUnitPrice: false, ...body }),
        required: ["name"],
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
            color: "#03A9F4",
            icon: "CALENDAR",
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
                color: fc.constantFrom("#000000", "#ff00ff"),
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
                color: "#03A9F4",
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
            visibleZeroFields: fc.oneof(
                fc.constantFrom("TAX", "TAX_2", "DISCOUNT"),
                fc.uniqueArray(fc.constantFrom("TAX", "TAX_2", "DISCOUNT")),
            ),
            discount: money,
            tax: money,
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
    isPublic: "public",
    discountPercent: "discount",
    taxPercent: "tax",
    tax2Percent: "tax2",
};

describe.each(ENTITIES)("$entity update", ({ entity, update, record, patch, reads = {}, replace, required, needs = {} }) => {
    const body = (current: Json, changes: Json) => update.body(current, changes as never) as Json;

    it("keeps every field the patch does not mention, and applies those it does", () => {
        fc.assert(
            fc.property(record, patch, (current, changes) => {
                const next = replace(body(current, changes));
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
            fc.property(record, patch, (current, changes) => {
                const different = Object.entries(changes)
                    .filter(([key, value]) => {
                        const was = at(current, reads[key] ?? key);
                        return was === null || was === undefined || JSON.stringify(was) !== JSON.stringify(value);
                    })
                    .map(([key]) => key);
                expect(update.changed(current, changes as never)).toEqual(different);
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
        [clientUpdate, { note: null }, "client update's note"],
        [taskUpdate, { status: "ALL" }, "task update's status"],
        [taskUpdate, { assigneeIds: "u" }, "task update's assigneeIds"],
        [webhookUpdate, { name: "x" }, "webhook update's name"],
        [webhookUpdate, { webhookEvent: "UNKNOWN" }, "webhook update's webhookEvent"],
        [holidayUpdate, { ...HOLIDAY_PATCH, users: null }, "holiday update's users"],
        [holidayUpdate, { ...HOLIDAY_PATCH, userGroups: ["g"] }, "holiday update's userGroups"],
        [holidayUpdate, { ...HOLIDAY_PATCH, automaticTimeEntryCreation: true }, "holiday update's automaticTimeEntryCreation"],
    ] as const)("rejects a patch value the API would not accept: %#", (update, patch, message) => {
        const current = {
            name: "Old", archived: false, billable: true, status: "ACTIVE",
            url: "https://example.com", webhookEvent: "NEW_TAG", triggerSourceType: "WORKSPACE_ID", triggerSource: ["w"],
        };
        const body = update.body as (current: unknown, patch: object) => unknown;
        expect(() => body(current, patch)).toThrow(new TypeError(`The ${message} is invalid.`));
    });

    it("accepts null where the API does", () => {
        const field = { name: "Field", type: "TXT", workspaceDefaultValue: "x" };
        expect(customFieldUpdate.body(field, { workspaceDefaultValue: null }).workspaceDefaultValue).toBeNull();
    });

    it("needs no record when the patch sets every field", () => {
        expect(tagUpdate.body({}, { name: "A", archived: true })).toEqual({ name: "A", archived: true });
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
        ["approve", APPROVE, { requiresApproval: false }, { ...APPROVE, requiresApproval: false }],
        ["approve", APPROVE, { userIds: undefined, teamManagers: true }, { ...APPROVE, teamManagers: true }],
        ["approve", APPROVE, { userIds: [] }, { ...APPROVE, userIds: [] }],
        ["negativeBalance", NEGATIVE, { amount: 6 }, { ...NEGATIVE, amount: 6 }],
        ["negativeBalance", null, { amount: 6 }, { amount: 6 }],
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
            undefined,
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
        const policy = { ...POLICY, approve: { requiresApproval: "yes", userIds: ["u"] } };
        expect(() => timeOffPolicyUpdate.body(policy, { hasExpiration: true, approve: { teamManagers: true } })).toThrow(
            new UnsafeUpdateError("time-off policy", "approve.requiresApproval"),
        );
    });

    it.each([
        [{ enabled: false }],
        [{ enabled: false, defaultEntities: null }],
        [{ defaultEntities: null }],
        [null],
        [undefined],
    ])("leaves out automatic time entries that are off: %j", (automaticTimeEntryCreation) => {
        const body = timeOffPolicyUpdate.body({ ...POLICY, automaticTimeEntryCreation }, { hasExpiration: true });
        expect(body).not.toHaveProperty("automaticTimeEntryCreation");
    });

    it("keeps the entities of automatic time entries that are off, and refuses to lose those that are on", () => {
        const off = { enabled: false, defaultEntities: { projectId: "p" } };
        const body = (automaticTimeEntryCreation: object) =>
            timeOffPolicyUpdate.body({ ...POLICY, automaticTimeEntryCreation }, { hasExpiration: true });
        expect(body(off).automaticTimeEntryCreation).toEqual(off);
        expect(() => body({ enabled: true })).toThrow(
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
        const broken = { ...POLICY, automaticTimeEntryCreation: { enabled: true, defaultEntities: { projectId: 1 } } };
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
        const entry = { timeInterval: { start: "2026-01-01T09:00:00Z" }, billable: true, customFieldValues };
        expect(() => timeEntryUpdate.body(entry)).toThrow(new UnsafeUpdateError("time entry", field));
    });

    it("writes custom fields back without the source a time entry itself owns", () => {
        const entry = {
            timeInterval: { start: "2026-01-01T09:00:00Z" },
            billable: true,
            type: "TIMEOFF",
            customFieldValues: [
                { customFieldId: " a ", sourceType: "TIMEENTRY", value: null, name: "ignored" },
                { customFieldId: "b", sourceType: "PROJECT", value: { deep: ["x", 1, true] } },
            ],
        };
        expect(timeEntryUpdate.body(entry)).toEqual({
            start: "2026-01-01T09:00:00Z",
            billable: true,
            customFields: [{ customFieldId: "a", value: null }, { customFieldId: "b", sourceType: "PROJECT", value: { deep: ["x", 1, true] } }],
        });
    });

    it("compares invoice percentages in the unit the update takes", () => {
        const invoice = {
            currency: "USD",
            dueDate: "2026-01-31T00:00:00Z",
            issuedDate: "2026-01-01T00:00:00Z",
            number: "1",
            discount: 0,
            tax: 1000,
            tax2: 0,
        };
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
        const invoice = {
            currency: "USD", dueDate: "2026-01-31T00:00:00Z", issuedDate: "2026-01-01T00:00:00Z", number: "1",
            discount: 0, tax: 0, tax2: 0, [READ_PATHS[field] ?? field]: value,
        };
        expect(() => invoiceUpdate.body(invoice, { subject: "New" })).toThrow(new UnsafeUpdateError("invoice", field));
    });

    it.each([
        [projectUpdate, { billable: true, public: true, name: "A", color: "#aabbcc", note: "n", clientId: "c", archived: false, hourlyRate: { amount: 100, since: "s", currency: "USD" } },
            { name: "A", color: "#aabbcc", note: "n", clientId: "c", archived: false, hourlyRate: { amount: 100, since: "s" } }],
        [clientUpdate, { name: "A", archived: false, currencyId: "c" }, { currencyId: "c" }],
        [timeOffPolicyUpdate, { ...POLICY, toilSyncMethod: "AUTO" }, { toilSyncMethod: "AUTO" }],
    ] as const)("compares fields the API keeps by itself, and does not send them back: %#", (update, record, same) => {
        const needs = update === timeOffPolicyUpdate ? { hasExpiration: true } : {};
        const { body, changed } = update as unknown as {
            body: (current: unknown, patch?: object) => Json;
            changed: (current: unknown, patch: object) => string[];
        };
        expect(changed(record, same)).toEqual([]);
        for (const [key, value] of Object.entries(same)) {
            const other = typeof value === "boolean" ? !value : typeof value === "object" ? { amount: 5 } : `${value}x`;
            expect(changed(record, { [key]: other })).toEqual([key]);
            expect(Object.keys(body(record, needs))).not.toContain(key);
            expect(body(record, { ...needs, [key]: other })).toMatchObject({ [key]: other });
        }
    });

    it("sends a rate without the date of the one it replaces", () => {
        const project = { billable: true, public: true, hourlyRate: { amount: 100, since: "2020-01-01T00:00:00Z" } };
        expect(projectUpdate.body(project, { hourlyRate: { amount: 200 } }).hourlyRate).toEqual({ amount: 200 });
        const dated = { amount: 100, since: "2026-01-01T00:00:00Z" };
        expect(projectUpdate.body(project, { hourlyRate: dated }).hourlyRate).toEqual(dated);
        expect(projectUpdate.changed(project, { hourlyRate: dated })).toEqual(["hourlyRate"]);
        expect(() => projectUpdate.body(project, { hourlyRate: { amount: 1.5 } })).toThrow("hourlyRate.amount is invalid");
    });

    it("compares values whatever the order of their keys", () => {
        const scoped = { status: "ACTIVE" as const, ids: ["u"], contains: "CONTAINS" as const };
        const policy = { ...POLICY, userIds: ["u"] };
        expect(timeOffPolicyUpdate.changed(policy, { hasExpiration: true, users: scoped })).toEqual(["hasExpiration"]);
        const field = { name: "F", type: "TXT", workspaceDefaultValue: { b: [{ d: 1, c: 2 }], a: 1 } };
        expect(customFieldUpdate.changed(field, { workspaceDefaultValue: { a: 1, b: [{ c: 2, d: 1 }] } })).toEqual([]);
        expect(customFieldUpdate.changed(field, { workspaceDefaultValue: { a: 1, b: [{ c: 2, d: 2 }] } })).toEqual(["workspaceDefaultValue"]);
    });

    it("copies what it carries", () => {
        const record = { name: "A", archived: false, ccEmails: ["a@example.com"] };
        const body = clientUpdate.body(record);
        expect(body.ccEmails).toEqual(record.ccEmails);
        expect(body.ccEmails).not.toBe(record.ccEmails);
    });
});

describe("apply", () => {
    function server(record: Json | undefined) {
        const requests: Array<{ method: string; path: string; body: unknown }> = [];
        const fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
            const request = new Request(input, init);
            const path = new URL(request.url).pathname;
            const body: unknown = request.method === "GET" ? undefined : await request.json();
            requests.push({ method: request.method, path, body });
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
        ["expense category", expenseCategoryUpdate, { categoryId: "x" }, { name: "Travel" }],
    ] as const)("finds a %s in its list, because it has no route of its own", async (_label, update, ref, record) => {
        const found = server({ id: "x", ...record });
        const apply = update.apply as unknown as (client: unknown, ref: object, patch: object) => Promise<{ changed: string[] }>;
        await expect(apply(found.client, { workspaceId: "w", ...ref }, { name: "New" })).resolves.toMatchObject({
            changed: ["name"],
        });
        const missing = server(undefined);
        await expect(apply(missing.client, { workspaceId: "w", ...ref }, { name: "New" })).rejects.toThrow("not found");
        expect(missing.requests.every(({ method }) => method === "GET")).toBe(true);
    });

    it.each([
        ["client", clientUpdate, { clientId: "x" }, { name: "A", archived: false }, { name: "B" }],
        ["task", taskUpdate, { projectId: "p", taskId: "x" }, { name: "A", billable: true, status: "ACTIVE" }, { name: "B" }],
        ["project", projectUpdate, { projectId: "x" }, { billable: true, public: true }, { name: "B" }],
        ["time entry", timeEntryUpdate, { timeEntryId: "x" }, { billable: true, timeInterval: { start: "s" } }, { description: "B" }],
        ["webhook", webhookUpdate, { webhookId: "x" }, { name: "AA", url: "https://example.com", webhookEvent: "NEW_TAG", triggerSourceType: "WORKSPACE_ID", triggerSource: ["w"] }, { name: "BB" }],
        ["invoice", invoiceUpdate, { invoiceId: "x" }, { currency: "USD", dueDate: "2026-01-31T00:00:00Z", issuedDate: "2026-01-01T00:00:00Z", number: "1", discount: 0, tax: 0, tax2: 0 }, { note: "B" }],
        ["time-off policy", timeOffPolicyUpdate, { policyId: "x" }, POLICY, { name: "B", hasExpiration: false }],
    ] as const)("updates a %s through its own route", async (_label, update, ref, record, patch) => {
        const { client, requests } = server({ id: "x", ...record });
        const apply = update.apply as unknown as (client: unknown, ref: object, patch: object) => Promise<{ changed: string[] }>;
        const result = await apply(client, { workspaceId: "w", ...ref }, patch);
        expect(result.changed).toEqual(Object.keys(patch));
        const put = requests.find(({ method }) => method === "PUT");
        expect(put?.path).toMatch(/\/x$/);
        expect(put?.body).toMatchObject(patch);
    });

    const INVOICE = {
        id: "x", currency: "USD", dueDate: "2026-01-31T00:00:00Z", issuedDate: "2026-01-01T00:00:00Z", number: "1",
        discount: 0, tax: 0, tax2: 0,
    };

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
        expect(classifyWriteOutcome(failure)).toBe("unknown");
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
        const record = { id: "x", billable: true, public: false, name: "A", color: "#aabbcc" };
        const { client, requests } = server(record);
        const ref = { workspaceId: "w", projectId: "x" };
        await expect(projectUpdate.apply(client, ref, { name: "A", color: "#aabbcc" })).resolves.toEqual({ changed: [], entity: record });
        expect(requests.map(({ method }) => method)).toEqual(["GET"]);
        await expect(projectUpdate.apply(client, ref, { name: "A", color: "#000000" })).resolves.toMatchObject({ changed: ["color"] });
        expect(requests.at(-1)?.body).toEqual({ billable: true, isPublic: false, name: "A", color: "#000000" });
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
