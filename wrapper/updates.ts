import { mapBounded } from "./bulk.js";
import { isClockifyApiError, PartialOperationError } from "./errors.js";
import { money as moneyPolicy } from "./generated/behavior-policy.js";
import { parseDuration } from "./internal/domain-duration.js";
import { entryTagIds, entryTaskId } from "./internal/entry-links.js";
import { keepInvoiceTaxes } from "./internal/invoice-taxes.js";
import { isRecord } from "./internal/is-record.js";
import { soleAssignee } from "./internal/task-assignee.js";
import { findAssignment, findCustomField, findExpenseCategory, findHoliday, findProjectCustomField, findSharedReport } from "./lookup.js";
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

type DeepPatch<Value> = Value extends readonly unknown[]
    ? Value
    : Value extends object
      ? { [Key in keyof Value]?: DeepPatch<Value[Key]> | undefined }
      : Value;
type NestedPatch<Body extends object, Nested extends keyof Body> = Omit<UpdatePatch<Body>, Nested> & {
    [Key in Nested]?: DeepPatch<Body[Key]> | undefined;
};

/** The workspace plan, from the workspace's `featureSubscriptionType` or an installation token's claims. */
export interface UpdateBodyOptions {
    plan?: string | undefined;
}

export interface EntityUpdate<Ref, Body extends object, Entity, Patch extends object = UpdatePatch<Body>> {
    readonly body: (current: unknown, patch?: Patch, options?: UpdateBodyOptions) => Body;
    readonly changed: (current: unknown, patch: Patch) => string[];
    readonly apply: (
        client: ClockifyApiClient,
        ref: Ref,
        patch: Patch,
        options?: ClockifyRequestOptions & UpdateBodyOptions,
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

/**
 * A project update asked for a private project on the Free plan. Free has no private
 * projects and refuses a project PUT without isPublic: true (updateProject.free-plan-public, recorded: 403).
 * Nothing was sent.
 */
export class FreePlanProjectError extends Error {
    readonly claim = "updateProject.free-plan-public";
    constructor() {
        super("Cannot make a project private on the Free plan: a project update there must send isPublic: true (updateProject.free-plan-public). Nothing was sent.");
        this.name = "FreePlanProjectError";
    }
}
brandErrorClass(FreePlanProjectError, "FreePlanProjectError");

interface Field {
    /** Where the current record holds the value: a path, or a function that reads it. */
    readonly from?: string | ((record: Json) => unknown);
    readonly is?: (value: unknown) => boolean;
    readonly fields?: Fields;
    readonly to?: (value: unknown, record: Json) => unknown;
    readonly takes?: (value: unknown) => boolean;
    readonly required?: boolean;
    readonly nullable?: boolean;
    readonly optional?: boolean;
    readonly kept?: boolean;
    readonly unlessEmpty?: boolean;
    /** Whether the record is sure to hold the value of a patch, where the carried value cannot show it. */
    readonly holds?: (given: unknown, record: Json) => boolean;
    /**
     * Whether a patch may send null here. It may where the recorded reply to a null shows the field without a value: a plan can
     * then see in the record that the change is done.
     */
    readonly takesNull?: boolean;
}
type Fields = Readonly<Record<string, Field>>;
type NullRule = { readonly takesNull: boolean };
/** One rule for each field of the body. Where the body can hold null, the rule must say whether a patch may send it. */
type FieldsOf<Body> = { readonly [Key in keyof Body]-?: null extends Body[Key] ? Field & NullRule : Field };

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

const nested = <Body extends object>(fields: FieldsOf<Body>): Fields => fields;
const kept = (field: Field): Field => ({ ...field, kept: true });
const optional = (field: Field): Field => ({ ...field, optional: true });
const orNull = (field: Field): Field & NullRule => ({ ...field, takesNull: true });
const neverNull = (field: Field): Field & NullRule => ({ ...field, takesNull: false });

const name: Field = { is: isName, required: true };
const text: Field = { is: isText };
const texts: Field = { is: isTexts };
const textIfAny: Field = { is: isText, optional: true, unlessEmpty: true };
const flag: Field = { is: isBoolean };
const requiredFlag: Field = { is: isBoolean, required: true };
const number: Field = { is: isNumber };
const rate: Field = {
    fields: nested<ClockifyApi.RateRequest>({ amount: { is: isInteger, required: true }, includeApproved: kept(flag), since: kept(text) }),
};
const period: Field = { is: oneOf("MONTH", "YEAR") };
const timeUnit: Field = { is: oneOf("DAYS", "HOURS") };

function valueAt(record: unknown, path: string | ((record: Json) => unknown)): unknown {
    if (typeof path === "function") return isRecord(record) ? path(record) : undefined;
    return path.split(".").reduce<unknown>((value, part) => (isRecord(value) ? value[part] : undefined), record);
}

function carryField(entity: string, label: string, key: string, field: Field, record: Json): unknown {
    const value = valueAt(record, field.from ?? key);
    if (value === undefined || (value === null && field.nullable !== true)) {
        if (field.required || (value === undefined && !field.optional)) throw new UnsafeUpdateError(entity, label);
        return undefined;
    }
    if (field.fields) {
        const carried = carry(entity, field.fields, value, `${label}.`);
        return field.to ? field.to(carried, record) : carried;
    }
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
        if (field.kept || given.has(key)) continue;
        const value = carryField(entity, prefix + key, key, field, current);
        if (value !== undefined && !(field.unlessEmpty && value === "")) body[key] = value;
    }
    return body;
}

function definedEntries(value: object): Array<[string, unknown]> {
    return (Object.entries(value) as Array<[string, unknown]>).filter(([, item]) => item !== undefined);
}

function fieldOf(entity: string, fields: Fields, key: string, label = key): Field {
    const field = Object.hasOwn(fields, key) ? fields[key] : undefined;
    if (field === undefined) throw new TypeError(`The ${entity} update has no field ${label}.`);
    return field;
}

const blank = (fields: Fields): Json => Object.fromEntries(Object.keys(fields).map((key) => [key, null]));

function patched(entity: string, fields: Fields, key: string, current: unknown, value: unknown, prefix = ""): unknown {
    const label = prefix + key;
    const field = fieldOf(entity, fields, key, label);
    if (value === null && field.takesNull) return null;
    const accepted = (given: unknown, takes?: (value: unknown) => boolean): unknown => {
        if (takes && !takes(given)) throw new TypeError(`The ${entity} update's ${label} is invalid.`);
        return given;
    };
    if (field.fields && isRecord(value)) {
        const part = valueAt(current, field.from ?? key);
        const whole = part === null && !field.required ? blank(field.fields) : (part ?? {});
        return accepted(merge(entity, field.fields, whole, value, `${label}.`), field.takes);
    }
    return accepted(value, field.fields ? isRecord : (field.takes ?? (field.to ? undefined : field.is)));
}

function merge(entity: string, fields: Fields, current: unknown, patch: object, prefix = ""): Json {
    const given = definedEntries(patch);
    const body = carry(entity, fields, current, prefix, new Set(given.map(([key]) => key)));
    for (const [key, value] of given) body[key] = patched(entity, fields, key, current, value, prefix);
    return body;
}

function canonical(value: unknown): string {
    return JSON.stringify(value, (_key, item: unknown) =>
        isRecord(item) ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : 1))) : item,
    );
}

function previousValue(entity: string, current: unknown, key: string, field: Field, prefix = ""): unknown {
    try {
        return isRecord(current) ? carryField(entity, prefix + key, key, field, current) : undefined;
    } catch (error) {
        if (error instanceof UnsafeUpdateError) return undefined;
        throw error;
    }
}

/**
 * null asks for no value. The record has none when it shows null, "" where Clockify writes that for no value (a project without a
 * client), or false for a part that an update then leaves out (a holiday without automatic time entries).
 */
const holdsNothing = (field: Field, held: unknown, carried: unknown): boolean =>
    held === null || (held === "" && field.unlessEmpty === true) || (held === false && carried === undefined);

function changedFields(entity: string, fields: Fields, current: unknown, patch: object, prefix = ""): string[] {
    return definedEntries(patch)
        .filter(([key, value]) => {
            const field = fieldOf(entity, fields, key, prefix + key);
            if (field.fields && isRecord(value)) {
                const part = valueAt(current, field.from ?? key);
                return changedFields(entity, field.fields, part, value, `${prefix}${key}.`).length > 0;
            }
            const next = patched(entity, fields, key, current, value, prefix);
            if (field.holds) return !(isRecord(current) && field.holds(next, current));
            const previous = previousValue(entity, current, key, field, prefix);
            if (next === null && holdsNothing(field, valueAt(current, field.from ?? key), previous)) return false;
            return canonical(previous) !== canonical(next);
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
    finish?: (body: Body, current: unknown, patch: Partial<Body>, options: UpdateBodyOptions) => Body;
    /** What the patch asks for besides the fields it names. */
    complete?: (current: unknown, patch: object) => object;
}

function entityUpdate<Ref, Body extends object, Entity, Patch extends object = UpdatePatch<Body>>(
    entity: string,
    fields: FieldsOf<Body>,
    { read, write, finish = (body) => body, complete = (_current, patch) => patch }: Access<Ref, Body, Entity>,
): EntityUpdate<Ref, Body, Entity, Patch> & {
    /** Project only the requested fields to their writable names, without response metadata. */
    previous(current: unknown, keys: readonly string[]): Json;
} {
    const body = (current: unknown, patch: object = {}, options: UpdateBodyOptions = {}) =>
        finish(merge(entity, fields, current, complete(current, patch)) as Body, current, patch, options);
    const changed = (current: unknown, patch: Patch) => changedFields(entity, fields, current, complete(current, patch));
    return {
        body,
        changed,
        previous(current, keys) {
            return Object.fromEntries(keys.flatMap(key => {
                const value = previousValue(entity, current, key, fieldOf(entity, fields, key));
                return value === undefined ? [] : [[key, value]];
            }));
        },
        async apply(client, ref, patch, options) {
            const { plan, ...rest } = options ?? {};
            const request = options && Object.hasOwn(options, "plan") ? rest : options;
            const current = await read(client, ref, request);
            if (current === undefined) throw new Error(`The ${entity} was not found.`);
            const keys = changed(current, patch);
            if (keys.length === 0) return { entity: current, changed: keys };
            return { entity: await write(client, ref, body(current, patch, { plan }), request), changed: keys };
        },
    };
}

/** Reads a record back after its update was applied, so a read that fails is never taken for an update that was refused. */
async function readBack<Entity>(entity: string, id: string, read: () => PromiseLike<Entity>): Promise<Entity> {
    try {
        return await read();
    } catch (cause) {
        throw new PartialOperationError(
            `The ${entity} was updated. Reading it back failed.`,
            { entity, id, applied: ["update"], failed: "read-back", failedOutcome: "not-applied" },
            { cause },
        );
    }
}

interface InWorkspace {
    workspaceId: string;
}

export type ClientUpdateBody = ClockifyRequestBody<ClockifyApi.UpdateClientsRequest>;
export const clientUpdate = entityUpdate<InWorkspace & { clientId: string }, ClientUpdateBody, ClockifyApi.Client>(
    "client",
    {
        name,
        address: orNull(text),
        email: orNull(text),
        note: orNull(text),
        ccEmails: orNull(texts),
        archived: requiredFlag,
        // The reply to null names a currency (reads-effect-e1-admin.json row 8). No recording shows whether the client had it before.
        currencyId: neverNull(textIfAny),
    },
    {
        read: (client, ref, options) => client.clients.get(ref, options),
        write: (client, ref, body, options) => client.clients.update({ ...ref, body }, options),
    },
);

function sameDuration(a: unknown, b: unknown): boolean {
    try {
        return parseDuration(a) === parseDuration(b);
    } catch {
        return a === b;
    }
}

export type TaskUpdateBody = ClockifyRequestBody<ClockifyApi.UpdateTasksRequest>;
export const taskUpdate = entityUpdate<
    InWorkspace & { projectId: string; taskId: string },
    TaskUpdateBody,
    ClockifyApi.Task
>(
    "task",
    {
        name,
        // null asks for nobody, and several people are not one person.
        assigneeId: orNull({
            ...optional(text),
            from: soleAssignee,
            holds: (person, record) => person === soleAssignee(record) &&
                !(person === null && Array.isArray(record.assigneeIds) && record.assigneeIds.length > 0),
        }),
        assigneeIds: texts,
        userGroupIds: texts,
        billable: requiredFlag,
        budgetEstimate: { is: isInteger },
        // PT90M is stored as PT1H30M (probe-project-writes.json row 7).
        estimate: { ...text, holds: (estimate, record) => sameDuration(estimate, record.estimate) },
        status: { is: oneOf("ACTIVE", "DONE"), required: true },
    },
    {
        read: (client, ref, options) => client.tasks.get(ref, options),
        write: (client, ref, body, options) => client.tasks.update({ ...ref, body }, options),
        // Clockify clears a list that an update leaves out (omit-defaults.json row 33, omit-defaults-roles.json rows 55 and 96), so an
        // empty one is not sent. assigneeId alone gives the task to that person (probe-project-writes.json row 17), so the record's
        // own list is not sent beside it.
        finish: ({ assigneeId, assigneeIds, userGroupIds, ...body }, _current, patch) => {
            const single = patch.assigneeId !== undefined || (!patch.assigneeIds && !assigneeIds?.length);
            return {
                ...body,
                ...(single && assigneeId !== undefined && { assigneeId }),
                ...((!single || patch.assigneeIds) && assigneeIds?.length && { assigneeIds }),
                ...(userGroupIds?.length && { userGroupIds }),
            };
        },
    },
);

export type TagUpdateBody = ClockifyRequestBody<ClockifyApi.UpdateTagsRequest>;
export const tagUpdate = entityUpdate<InWorkspace & { tagId: string }, TagUpdateBody, ClockifyApi.Tag>(
    "tag",
    // null means false here and takes a tag out of the archive (live-tag-null.json rows 13 to 16). A patch says false for that.
    { name, archived: neverNull(requiredFlag) },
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
    {
        billable: requiredFlag,
        isPublic: { from: "public", is: isBoolean, required: true },
        archived: requiredFlag,
        name: kept(name),
        clientId: orNull(textIfAny),
        color: textIfAny,
        note: optional(text),
        hourlyRate: orNull(kept(rate)),
        costRate: orNull(kept(rate)),
    },
    {
        read: (client, ref, options) => client.projects.get(ref, options),
        write: (client, ref, body, options) => client.projects.update({ ...ref, body }, options),
        // updateProject.free-plan-public: Free has no private projects, and a project PUT there
        // must send isPublic: true. ENTERPRISE_YEAR_2021-style subscription names are matched by their prefix.
        finish: (body, _current, patch, { plan }) => {
            if (plan?.split("_")[0] !== "FREE") return body;
            if (patch.isPublic === false) throw new FreePlanProjectError();
            return { ...body, isPublic: true };
        },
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

/**
 * An update changes only the custom fields that it names, and the record lists all of them, without sourceType
 * (entry-rules-2026-12-22.json rows 361 to 363).
 */
const holdsCustomFields = (given: unknown, { customFieldValues }: Json): boolean =>
    Array.isArray(customFieldValues) && (given as Json[]).every(({ customFieldId, value }) =>
        customFieldValues.some((held) => isRecord(held) && held.customFieldId === customFieldId && canonical(held.value) === canonical(value)));

const isEntryType = oneOf("REGULAR", "BREAK");

// Most webhook deliveries hold the task and the tags only as records.
const entryTask: Field = { ...text, from: entryTaskId };
const entryTags: Field = { ...texts, from: entryTagIds };

/**
 * A task belongs to one project, and Clockify refuses an entry whose task is not one of its project (400, "Task doesn't belong
 * to Project": write-errors.json, case entry.update.task-missing). So an entry that moves leaves its task behind.
 */
const leavesProject = (record: unknown, projectId: unknown): boolean =>
    isRecord(record) && projectId !== undefined && record.projectId !== undefined && projectId !== record.projectId;

export type TimeEntryUpdateBody = ClockifyRequestBody<ClockifyApi.UpdateTimeEntriesRequest>;
/**
 * The time-entry PUT that keeps what the patch leaves out. For a team manager or a member Clockify drops an archived tag
 * without an error, also one that the entry has already and that this builder carries: the reply is 200 and has no such tag
 * (entry-rules-2026-12-22.json, rows 217 and 305). The owner and an admin keep it (rows 41 and 129).
 *
 * An entry that moves to another project leaves its task behind, unless the patch names one: `changed` then lists `taskId` too.
 */
export const timeEntryUpdate = entityUpdate<
    InWorkspace & { timeEntryId: string },
    TimeEntryUpdateBody,
    ClockifyApi.TimeEntry
>(
    "time entry",
    {
        start: { from: "timeInterval.start", is: isName, required: true },
        // null starts the timer of a stopped entry again (live-null-fields.json row 37).
        end: orNull({ from: "timeInterval.end", is: isName }),
        description: orNull(text),
        billable: requiredFlag,
        projectId: orNull(text),
        taskId: orNull(entryTask),
        tagIds: entryTags,
        customFields: {
            from: "customFieldValues",
            is: (value) => Array.isArray(value) && value.every(isRecord),
            to: writableCustomFields,
            takes: (value) => Array.isArray(value) && value.every((item) => isRecord(item) && isName(item.customFieldId)),
            holds: holdsCustomFields,
        },
        type: { is: isText, to: (value) => (isEntryType(value) ? value : undefined), takes: isEntryType },
    },
    {
        read: (client, ref, options) => client.timeEntries.get(ref, options),
        write: (client, ref, body, options) => client.timeEntries.update({ ...ref, body }, options),
        complete: (current, patch: UpdatePatch<TimeEntryUpdateBody>) =>
            patch.taskId === undefined && leavesProject(current, patch.projectId) ? { ...patch, taskId: null } : patch,
    },
);

export type TimeEntryBulkItem = ClockifyApi.BulkEditTimeEntryRequest;
export type TimeEntryBulkRef = Omit<ClockifyApi.StartTimerTimeEntriesRequest, "body">;

// Recorded: the bulk PUT clears the tags and the task of an entry that is sent without them, and keeps its custom fields
// (spec/evidence/recordings/live-bulk-update-left-out.json, rows 16 to 26). It clears the description too, and keeps
// `billable` (omissions-gap2-<role>.json, rows 6 to 8 and 14 to 16) and `type`. Where each entry needs a project, it
// refuses an entry without one (rows 10 to 12). No recording shows the other case, so the project is sent as well.
const bulkCarried: Fields = { description: text, projectId: text, taskId: entryTask, tagIds: entryTags };

/**
 * The bulk time-entry PUT (`timeEntries.startTimer`, PUT /workspaces/{workspaceId}/user/{userId}/time-entries) that
 * keeps the description, project, task and tags of an entry that is sent without them. `body` takes them from the
 * entry's record in `current` (entries as Clockify reads them, matched by id). A missing record or field throws
 * UnsafeUpdateError. A null one stays out, because there is nothing to lose. `apply` first reads each entry that leaves
 * one of them out (`timeEntries.get`, four at a time), then sends. An entry that moves to another project leaves its task behind.
 *
 * Clockify refuses an archived tag in this PUT (404), also one that the entry has already. Take the tag out of the
 * archive first, or give the `tagIds` of that entry without it: the entry then loses it. No recording shows if the other
 * entries of a refused request are changed, so read them again. For a member or a team manager Clockify also refuses a
 * private project (400), and it drops a task that is done, although the request names it, without an error: the reply
 * has `taskId: null` (entry-rules-2026-12-22.json, rows 233 and 321).
 */
export const timeEntriesBulkUpdate = {
    body(current: readonly unknown[], entries: readonly TimeEntryBulkItem[]): TimeEntryBulkItem[] {
        return entries.map((entry) => {
            const record: Json = current.find((item): item is Json => isRecord(item) && item.id === entry.id) ?? {};
            const given = new Set(definedEntries(entry).map(([key]) => key));
            if (leavesProject(record, entry.projectId)) given.add("taskId");
            return { ...entry, ...carry("time entry", bulkCarried, record, "", given) };
        });
    },
    async apply(
        client: ClockifyApiClient,
        ref: TimeEntryBulkRef,
        entries: readonly TimeEntryBulkItem[],
        options?: ClockifyRequestOptions,
    ): Promise<ClockifyApi.TimeEntriesTimeEntry[]> {
        const { ok: current } = await mapBounded(
            entries.filter((entry) => Object.keys(bulkCarried).some((key) => entry[key as keyof TimeEntryBulkItem] === undefined)),
            async (entry) => client.timeEntries.get({ workspaceId: ref.workspaceId, timeEntryId: entry.id }, options),
            { continueOnError: false },
        );
        return client.timeEntries.startTimer({ ...ref, body: timeEntriesBulkUpdate.body(current, entries) }, options);
    },
};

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
        allowedValues: optional(texts),
        description: orNull(optional(text)),
        placeholder: orNull(optional(text)),
        onlyAdminCanEdit: optional(flag),
        required: optional(flag),
        status: { is: oneOf("INACTIVE", "VISIBLE", "INVISIBLE"), optional: true },
        workspaceDefaultValue: {
            is: (value) =>
                value === null || isText(value) || isBoolean(value) || isNumber(value) || isTexts(value) || isRecord(value),
            nullable: true,
            optional: true,
            takesNull: true,
        },
    },
    {
        read: (client, ref, options) => findCustomField(client, ref, options),
        write: (client, ref, body, options) =>
            client.customFields.updateForWorkspace({ ...ref, body }, options),
    },
);

export type ProjectCustomFieldUpdateBody = ClockifyRequestBody<ClockifyApi.UpdateForProjectCustomFieldsRequest>;
/**
 * A custom field's default value and status on a project (a PATCH). Measured (spec/evidence/recordings/clears-owner.json,
 * updateProjectCustomField.omit.defaultValue): leaving out defaultValue clears the project's default, so it is carried
 * from the field's `projectDefaultValues` entry for the project; leaving out status keeps it. With no entry for the
 * project there is no default to carry.
 */
export const projectCustomFieldUpdate = entityUpdate<
    InWorkspace & { projectId: string; customFieldId: string },
    ProjectCustomFieldUpdateBody,
    ClockifyApi.CustomFieldDefaultValue
>(
    "project custom field",
    {
        defaultValue: orNull({ from: "value", is: isJson, optional: true }),
        status: kept({ is: oneOf("INACTIVE", "VISIBLE", "INVISIBLE") }),
    },
    {
        read: async (client, ref, options) => (await findProjectCustomField(client, ref, options)) ?? { projectId: ref.projectId },
        write: async (client, ref, body, options) => {
            await client.customFields.updateForProject({ ...ref, body }, options);
            return readBack("project custom field", ref.customFieldId, async () =>
                (await findProjectCustomField(client, ref, options)) ?? { projectId: ref.projectId });
        },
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
const isScope = (value: unknown): boolean => isRecord(value) && isTexts(value.ids);
const holidayScope = (from: string): Field => ({
    from,
    is: (ids) => ids === null || isTexts(ids),
    to: (ids) => (ids === null || (ids as string[]).length === 0 ? undefined : scope("ALL")(ids)),
    takes: isScope,
    required: true,
    nullable: true,
});

/**
 * A list in the patch limits what is for everyone to the people and groups that it names. Beside `everyoneIncludingNew: true`, Clockify
 * takes the list and the record stays for everyone. The other list then names nobody, because the one that was read can hold everyone.
 */
const limitedTo = (status: "ALL" | "ACTIVE") => (current: unknown, patch: object): object => {
    const given = Object.fromEntries(definedEntries(patch));
    const limits = ("users" in given || "userGroups" in given) && given.everyoneIncludingNew !== true;
    if (!limits || !isRecord(current) || current.everyoneIncludingNew !== true) return patch;
    const nobody = scope(status)([]);
    return { users: nobody, userGroups: nobody, ...given, everyoneIncludingNew: false };
};

export type TimeOffPolicyUpdateBody = ClockifyRequestBody<ClockifyApi.UpdateTimeOffPoliciesRequest>;
export type TimeOffPolicyPatch = NestedPatch<TimeOffPolicyUpdateBody, NestedPolicyField> & { hasExpiration: boolean };
type NestedPolicyField = "approve" | "automaticAccrual" | "automaticTimeEntryCreation" | "negativeBalance";

const automaticEntries: Field = {
    fields: nested<ClockifyApi.AutomaticTimeEntryCreationRequest>({
        enabled: flag,
        defaultEntities: {
            fields: nested<ClockifyApi.PoliciesDefaultEntitiesRequest>({ projectId: orNull(text), taskId: orNull(text) }),
        },
    }),
    to: (carried) => {
        const { enabled, defaultEntities } = carried as Json;
        if (defaultEntities !== undefined) return carried;
        if (enabled !== true) return undefined;
        throw new UnsafeUpdateError("time-off policy", "automaticTimeEntryCreation.defaultEntities");
    },
    takes: (value) => isRecord(value) && (value.enabled !== true || isRecord(value.defaultEntities)),
};

export const timeOffPolicyUpdate = entityUpdate<
    InWorkspace & { policyId: string },
    TimeOffPolicyUpdateBody,
    ClockifyApi.Policy,
    TimeOffPolicyPatch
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
            fields: nested<ClockifyApi.PolicyApprovalDto>({
                requiresApproval: flag,
                specificMembers: flag,
                teamManagers: flag,
                userIds: texts,
            }),
            required: true,
        },
        users: { from: "userIds", is: isTexts, to: activeScope, takes: isScope, required: true },
        userGroups: { from: "userGroupIds", is: isTexts, to: activeScope, takes: isScope, required: true },
        automaticAccrual: orNull({
            fields: nested<ClockifyApi.AutomaticAccrualRequest>({
                amount: { is: isNumber, required: true },
                period,
                timeUnit,
            }),
        }),
        automaticTimeEntryCreation: orNull(automaticEntries),
        color: orNull(text),
        icon: orNull({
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
        }),
        negativeBalance: orNull({
            fields: nested<ClockifyApi.NegativeBalanceRequest>({
                amount: number,
                amountValidForTimeUnit: optional(flag),
                period,
                shouldReset: flag,
                timeUnit,
            }),
        }),
        toilSyncMethod: kept({ is: oneOf("ADD_NEW_USERS", "IGNORE_NEW_USERS", "REMOVE_USERS") }),
    },
    {
        read: (client, ref, options) => client.timeOffPolicies.get(ref, options),
        write: (client, ref, body, options) => client.timeOffPolicies.update({ ...ref, body }, options),
        complete: limitedTo("ACTIVE"),
    },
);

const HOLIDAY_ENTITIES = nested<ClockifyApi.PoliciesDefaultEntitiesRequest>({ projectId: orNull(text), taskId: orNull(text) });

export type HolidayUpdateBody = ClockifyRequestBody<ClockifyApi.UpdateHolidaysRequest>;
export type HolidayPatch = NestedPatch<HolidayUpdateBody, "datePeriod">;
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
            fields: nested<ClockifyApi.DatePeriodRequest>({
                startDate: { is: isName, required: true },
                endDate: { is: isName, required: true },
            }),
            required: true,
        },
        occursAnnually: requiredFlag,
        color: kept(text),
        users: holidayScope("userIds"),
        userGroups: holidayScope("userGroupIds"),
        everyoneIncludingNew: requiredFlag,
        automaticTimeEntryCreation: {
            is: isBoolean,
            to: (enabled, holiday) =>
                enabled === true ? { enabled, defaultEntities: carry("holiday", HOLIDAY_ENTITIES, holiday) } : undefined,
            takes: (value) =>
                isRecord(value) &&
                (value.enabled === undefined || isBoolean(value.enabled)) &&
                isRecord(value.defaultEntities),
            optional: true,
            takesNull: true,
        },
    },
    {
        read: (client, ref, options) => findHoliday(client, ref, options),
        write: (client, ref, body, options) => client.holidays.update({ ...ref, body }, options),
        complete: limitedTo("ALL"),
    },
);

export const WEBHOOK_TRIGGER_SOURCE_TYPES = [
    "PROJECT_ID",
    "USER_ID",
    "TAG_ID",
    "TASK_ID",
    "WORKSPACE_ID",
    "ASSIGNMENT_ID",
    "EXPENSE_ID",
] as const satisfies readonly ClockifyApi.WebhookEventTriggerSourceType[];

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
        triggerSourceType: { is: oneOf(...WEBHOOK_TRIGGER_SOURCE_TYPES), required: true },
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

const percent = (from: string): Field => ({
    from,
    is: isNumber,
    to: (value) => (value as number) / moneyPolicy.invoicePercent,
    takes: isNumber,
    required: true,
});
const date: Field = { is: (value) => isName(value) && Number.isFinite(Date.parse(value as string)), required: true };
const isZeroField = oneOf("TAX", "TAX_2", "DISCOUNT");
const isZeroFields = (value: unknown): boolean => isZeroField(value) || (Array.isArray(value) && value.every(isZeroField));

export type InvoiceUpdateBody = ClockifyRequestBody<ClockifyApi.UpdateInvoicesRequest>;

function keepTaxes(body: InvoiceUpdateBody, current: unknown, patch: Partial<InvoiceUpdateBody>): InvoiceUpdateBody {
    return keepInvoiceTaxes(body, current, patch, (field) => new UnsafeUpdateError("invoice", field));
}

export const invoiceUpdate = entityUpdate<
    InWorkspace & { invoiceId: string },
    InvoiceUpdateBody,
    ClockifyApi.InvoiceDtoFull
>(
    "invoice",
    {
        billFrom: orNull(optional(text)),
        clientAddress: orNull(optional(text)),
        clientId: text,
        companyId: orNull(optional(text)),
        currency: name,
        dueDate: date,
        issuedDate: date,
        note: orNull(optional(text)),
        number: name,
        subject: orNull(optional(text)),
        taxType: { is: oneOf("COMPOUND", "SIMPLE", "NONE"), optional: true },
        visibleZeroFields: {
            is: isZeroFields,
            to: (value) => [value].flat(),
            takes: isZeroFields,
            optional: true,
        },
        discountPercent: percent("discount"),
        taxPercent: percent("tax"),
        tax2Percent: percent("tax2"),
    },
    {
        read: (client, ref, options) => client.invoices.get(ref, options),
        async write(client, ref, body, options) {
            await client.invoices.update({ ...ref, body }, options);
            return readBack("invoice", ref.invoiceId, () => client.invoices.get(ref, options));
        },
        finish: keepTaxes,
    },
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

/** Clockify answers with an expense's amount as `total` in minor units: 14.5 sent read back as 1450 (omissions-expense-owner.json). */
const EXPENSE_TOTAL_PER_AMOUNT = 100;
const optionalId: Field = { is: isName, optional: true };

/**
 * An expense update. Clockify changes only the fields that `changeFields` names and ignores the values of the others
 * (money-expenses.json rows 43 to 61), so it names what the patch changes. The body still carries every field: Clockify refuses
 * one without amount, date, userId or categoryId.
 *
 * In a category with a unit price `amount` is the number of units, which the record holds as `quantity`. Without one the quantity
 * is 1 (rows 7, 9 and 19). A record with the quantity 1 does not show which of the two it is, so the update counts an amount as
 * unchanged only where both agree. A new category reads the amount of the request in its own unit (row 57): 7 became 7 units. So
 * a patch with another categoryId needs the amount.
 */
export const expenseUpdate = entityUpdate<InWorkspace & { expenseId: string }, ExpenseUpdateBody, ClockifyApi.ExpenseDtoV1>(
    "expense",
    {
        amount: {
            from: "total", is: isNumber, required: true,
            to: (total, { quantity }) => isNumber(quantity) && quantity !== 1 ? quantity : (total as number) / EXPENSE_TOTAL_PER_AMOUNT,
            holds: (amount, { quantity, total }) => amount === quantity && (amount !== 1 || total === EXPENSE_TOTAL_PER_AMOUNT),
        },
        billable: requiredFlag,
        categoryId: { is: isName, required: true },
        date: { is: isName, required: true },
        notes: optional(text),
        projectId: optionalId,
        taskId: optionalId,
        userId: { is: isName, required: true },
        file: kept(text),
        changeFields: kept(texts),
    },
    {
        read: (client, ref, options) => client.expenses.get(ref, options),
        write: (client, ref, body, options) => client.expenses.update({ ...ref, body }, options),
        finish: ({ changeFields: _, ...body }, current, patch) => {
            const sameCategory = patch.categoryId === (current as ClockifyApi.ExpenseDtoV1).categoryId;
            if (patch.categoryId !== undefined && !sameCategory && patch.amount === undefined) {
                throw new TypeError("The expense update needs amount with a new categoryId. In a category with a unit price, amount is " +
                    "the number of units and Clockify computes the total. Nothing was sent.");
            }
            const changeFields = expenseChangeFields({ ...patch, ...(sameCategory && { categoryId: undefined }) });
            return { ...body, ...(changeFields.length && { changeFields }) };
        },
    },
);

export type RecurringAssignmentUpdateBody = ClockifyRequestBody<ClockifyApi.UpdateRecurringSchedulingRequest>;
/**
 * A recurring assignment update (a PATCH). Measured (spec/evidence/recordings/omissions-scheduling-*.json): leaving out
 * hoursPerDay resets it to 0 and billable to true, and leaving out note, taskId or startTime clears them, so each is
 * carried; start and end are required. includeNonWorkingDays is not in the read, so it is sent only when the patch
 * names it. Clockify has no read by ID: the ref's `start` and `end` give the window the assignment is found in.
 */
export const recurringAssignmentUpdate = entityUpdate<
    InWorkspace & { assignmentId: string; start: string; end: string },
    RecurringAssignmentUpdateBody,
    ClockifyApi.AssignmentListItem
>(
    "recurring assignment",
    {
        start: { from: "period.start", is: isName, required: true },
        end: { from: "period.end", is: isName, required: true },
        // Clockify stores an assignment without hours when a request sends null (live-plan-lists.json row 144).
        hoursPerDay: { is: (hours) => hours === null || isNumber(hours), required: true, nullable: true, takesNull: true },
        billable: requiredFlag,
        note: orNull(optional(text)),
        taskId: orNull(optionalId),
        startTime: orNull(optional(text)),
        includeNonWorkingDays: kept(flag),
        seriesUpdateOption: kept(text),
    },
    {
        read: (client, ref, options) => findAssignment(client, ref, options),
        // The PATCH answers with the series' assignments; read this one back so apply returns it. It can have left the window of the ref.
        write: async (client, ref, body, options) => {
            await client.scheduling.updateRecurring({ workspaceId: ref.workspaceId, assignmentId: ref.assignmentId, body }, options);
            return readBack("recurring assignment", ref.assignmentId, async () => {
                const updated = await findAssignment(client, {
                    ...ref,
                    start: Date.parse(body.start) < Date.parse(ref.start) ? body.start : ref.start,
                    end: Date.parse(body.end) > Date.parse(ref.end) ? body.end : ref.end,
                }, options);
                if (updated === undefined) throw new Error("The recurring assignment was not found after the update.");
                return updated;
            });
        },
    },
);

/**
 * The body a shared report update sends. Measured (spec/evidence/recordings/omissions-sharedreport-*.json): Clockify
 * takes it without filter and type, which an update cannot change (`sharedReportConflicts`). Leaving out isPublic or
 * fixedDate resets them to false and leaving out visibleToUsers or visibleToUserGroups clears them, so each is
 * carried. The read lists users and groups as {id, name}; the update sends their IDs.
 */
export interface SharedReportUpdateBody {
    name: string;
    isPublic: boolean;
    fixedDate: boolean;
    visibleToUsers: string[];
    visibleToUserGroups: string[];
}
const ids: Field = {
    is: (value) => Array.isArray(value) && value.every((item) => isRecord(item) && isName(item.id)),
    to: (value) => (value as Json[]).map((item) => item.id),
    takes: isTexts,
    optional: true,
};
export const sharedReportUpdate = entityUpdate<
    InWorkspace & { sharedReportId: string },
    SharedReportUpdateBody,
    // The row of the list when nothing changes, else the answer to the update.
    ClockifyApi.SharedReport | ClockifyApi.SharedReportListItem
>(
    "shared report",
    {
        name,
        isPublic: requiredFlag,
        fixedDate: { is: isBoolean, optional: true },
        visibleToUsers: ids,
        visibleToUserGroups: ids,
    },
    {
        read: (client, ref, options) => findSharedReport(client, ref, options),
        write: (client, ref, body, options) => client.sharedReports.update({ ...ref, body }, options),
    },
);

/** Clockify keeps a time without a zone as UTC, and leaves out the milliseconds of a whole second. */
const instant = (value: unknown): number =>
    typeof value === "string" ? Date.parse(/T[\d:.]+$/.test(value) ? `${value}Z` : value) : Number.NaN;

const inOrder = (ids: readonly unknown[]): unknown[] => [...ids].sort();

function isKeptAs(key: string, kept: unknown, asked: unknown): boolean {
    if (key === "dateRangeStart" || key === "dateRangeEnd") return instant(kept) === instant(asked);
    if (key === "exportType" && asked === "JSON") return kept === "JSON" || kept === "JSON_V1";
    if (key === "ids" && Array.isArray(kept) && Array.isArray(asked)) return canonical(inOrder(kept)) === canonical(inOrder(asked));
    // An expense report keeps no page, also not the one that it was made with (report-surface-attendance-expenses-shared.json row 170).
    if ((key === "page" || key === "pageSize") && (kept ?? null) === null) return true;
    return canonical(kept ?? null) === canonical(asked ?? null);
}

function otherParts(path: string, key: string, kept: unknown, asked: unknown): string[] {
    if (asked === undefined) return [];
    if (isRecord(kept) && isRecord(asked)) {
        return Object.entries(asked).flatMap(([part, value]) => otherParts(`${path}.${part}`, part, kept[part], value));
    }
    return isKeptAs(key, kept, asked) ? [] : [path];
}

/**
 * The parts of a type and a filter that a shared report does not have, such as `["filter.dateRangeStart"]`. Clockify
 * keeps both for the life of a report: `sharedReports.update` answers 200 to another value and shows the old one
 * (spec/evidence/recordings/live-link-parts.json rows 17 to 77). So ask before an update, and make a new shared report
 * for another filter. A part that `asked` leaves out is not compared, and with another type the filter is not.
 *
 * `report` is a row of `sharedReports.list`, as `findSharedReport` returns it, or the answer to a create. Only an opened report shows its filter.
 * Clockify opens a private report only for its author and the people it is shared with. For anyone else the result is
 * `["filter"]`, whatever the filter says.
 */
export async function sharedReportConflicts(
    client: Pick<ClockifyApiClient, "sharedReports">,
    report: Pick<ClockifyApi.SharedReport, "id" | "type">,
    asked: { type?: string | undefined; filter?: object | undefined },
    options?: ClockifyRequestOptions,
): Promise<string[]> {
    if (asked.type !== undefined && asked.type !== report.type) return ["type"];
    if (asked.filter === undefined) return [];
    const { id: sharedReportId } = report;
    try {
        const opened = await (await client.sharedReports.view({ sharedReportId, exportType: "JSON" }, options)).json<unknown>();
        const filters = isRecord(opened) ? opened.filters : undefined;
        return otherParts("filter", "filter", isRecord(filters) ? filters.filter : undefined, asked.filter);
    } catch (error) {
        if (isClockifyApiError(error) && error.statusCode === 403) return ["filter"];
        throw error;
    }
}

export type ProjectEstimateBody = ClockifyRequestBody<ClockifyApi.UpdateEstimateProjectsRequest>;
type EstimateKey = "timeEstimate" | "budgetEstimate";
const ESTIMATE_FIELDS: Readonly<Record<EstimateKey, readonly string[]>> = {
    timeEstimate: ["estimate", "type", "active", "resetOption", "includeNonBillable"],
    budgetEstimate: ["estimate", "type", "active", "resetOption", "includeExpenses"],
};

function withKeptAmount(key: EstimateKey, stored: Json, given: Json): Json {
    const merged: Json = { ...stored, ...given };
    if (given.estimate === undefined) return merged;
    if (given.type === undefined && merged.active === true) merged.type = "MANUAL";
    const kept = merged.active === true && merged.type === "MANUAL";
    const repeated = given.estimate === stored.estimate && (merged.type === stored.type || merged.type === "MANUAL");
    if (!kept && !repeated) {
        throw new TypeError(
            `${key}.estimate ${JSON.stringify(given.estimate)} would be lost: Clockify keeps a new amount only with active: true and type: "MANUAL". Nothing was sent.`,
        );
    }
    return merged;
}

/**
 * The body for `projects.updateEstimate` that changes only what `patch` names. Measured
 * (spec/evidence/recordings/clears-owner.json): leaving an estimate out of the PATCH turns it off, leaving out
 * its resetOption clears it, and leaving out budgetEstimate.includeExpenses resets it to false. So each estimate
 * the project holds is carried whole, the patch is merged over it, and when the patch turns one estimate on the
 * other is sent off, because Clockify allows only one active estimate.
 *
 * Clockify keeps a new amount only in an active estimate of type MANUAL. It answers 200 to every other form and drops
 * the amount (live-estimate-types.json, live-project-details.json rows 19 to 28). A new project has the type AUTO, which
 * counts the tasks. So an amount makes an active estimate MANUAL unless the patch names the type, and a new amount that
 * Clockify would drop is a TypeError. Only the patch turns an estimate on.
 *
 * Clockify hides the amount of a budget from some callers, as null (live-project-amounts.json rows 22 to 46). An active
 * MANUAL budget without its amount becomes 0 (live-open-estimate-without-amount.json rows 13 and 17), so such a body is an
 * UnsafeUpdateError. A time estimate keeps its amount (rows 21 and 25), and so does a budget that is off.
 */
export function projectEstimateBody(current: unknown, patch: ProjectEstimateBody): ProjectEstimateBody {
    // No recording shows what a body without estimateReset does, so only a given one is sent.
    const body: Json = patch.estimateReset === undefined ? {} : { estimateReset: patch.estimateReset };
    const patched = new Set<EstimateKey>();
    for (const key of ["timeEstimate", "budgetEstimate"] as const) {
        const stored = isRecord(current) && isRecord(current[key]) ? current[key] : undefined;
        const carried = Object.fromEntries(
            ESTIMATE_FIELDS[key].flatMap((field) => {
                const value = stored?.[field];
                return value === undefined || value === null ? [] : [[field, value]];
            }),
        );
        const given: unknown = patch[key];
        if (isRecord(given)) {
            patched.add(key);
            body[key] = withKeptAmount(key, carried, Object.fromEntries(definedEntries(given)));
        } else if (Object.keys(carried).length > 0) body[key] = carried;
    }
    const active = (key: EstimateKey): boolean => isRecord(body[key]) && body[key].active === true;
    for (const [on, off] of [["timeEstimate", "budgetEstimate"], ["budgetEstimate", "timeEstimate"]] as const) {
        if (patched.has(on) && !patched.has(off) && active(on) && active(off)) body[off] = { ...(body[off] as Json), active: false };
    }
    const held = isRecord(current) ? current.budgetEstimate : undefined, budget = body.budgetEstimate;
    if (isRecord(held) && held.estimate == null && isRecord(budget) && budget.active === true && budget.type === "MANUAL" && budget.estimate == null) {
        throw new UnsafeUpdateError("project", "budgetEstimate.estimate");
    }
    return body;
}

export type ProjectMembershipsBody = ClockifyRequestBody<ClockifyApi.UpdateMembershipsProjectsRequest>;

/**
 * The body for `projects.updateMemberships` that keeps what the caller does not name. Measured
 * (spec/evidence/recordings/clears-owner.json, clears-memberships-set.json): the PATCH replaces the member set, so a
 * member left out of the list loses the project, and a membership sent without hourlyRate or costRate has that project
 * rate cleared. Each listed member's stored rates are carried, and every current member the list leaves out is kept
 * with its rates. A rate of null takes the stored one away (live-rates-after-updates.json row 74). Pass `{ replace: true }`
 * to send the list as the whole member set (stored rates are still carried).
 * Not measured: memberships a project holds through a user group (membershipType other than PROJECT). They are not
 * carried, because the body's memberships list names users and groups go in userGroups.
 */
export function projectMembershipsBody(
    current: unknown,
    body: ProjectMembershipsBody,
    options: { readonly replace?: boolean } = {},
): ProjectMembershipsBody {
    const held = isRecord(current) && Array.isArray(current.memberships) ? current.memberships.filter(isRecord) : [];
    const rateOf = (membership: Json | undefined, key: "hourlyRate" | "costRate"): ClockifyApi.RateRequest | undefined => {
        const rate = membership?.[key];
        return isRecord(rate) && isInteger(rate.amount) ? { amount: rate.amount as number } : undefined;
    };
    const carried = (userId: string, given: Partial<ClockifyApi.UserIdWithRatesRequest> = {}): ClockifyApi.UserIdWithRatesRequest => {
        const stored = held.find((membership) => membership.userId === userId);
        const hourlyRate = given.hourlyRate === undefined ? rateOf(stored, "hourlyRate") : given.hourlyRate;
        const costRate = given.costRate === undefined ? rateOf(stored, "costRate") : given.costRate;
        return { ...given, userId, ...(hourlyRate && { hourlyRate }), ...(costRate && { costRate }) };
    };
    const listed = new Set(body.memberships.map((membership) => membership.userId));
    const kept = options.replace
        ? []
        : held.flatMap((membership) =>
              typeof membership.userId === "string" && !listed.has(membership.userId) &&
              (membership.membershipType === undefined || membership.membershipType === "PROJECT")
                  ? [carried(membership.userId)]
                  : [],
          );
    return { ...body, memberships: [...body.memberships.map((membership) => carried(membership.userId, membership)), ...kept] };
}
