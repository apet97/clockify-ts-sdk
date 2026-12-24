import type { CapabilityEntity } from "../capabilities.js";
import { readCompleteRecord } from "../iter.js";
import { callOperation, OperationInputError, operationInputProblems, operations, type Operation, type OperationSchema } from "../operations.js";
import type { ClockifyApi, ClockifyRequestBody } from "../requests.js";
import type { ClockifyApiClient } from "../src/index.js";
import {
    clientUpdate, type ClientUpdateBody, projectUpdate, type ProjectUpdateBody,
    tagUpdate, type TagUpdateBody, taskUpdate, type TaskUpdateBody,
    timeEntryUpdate, type TimeEntryUpdateBody, type UpdatePatch,
} from "../updates.js";

import { checkEntity, identifier } from "./capability-entity.js";
import type { UnbrandedNumber, UnbrandedString } from "./domain-brand.js";
import type { IdInput } from "./domain-ids.js";
import type { MinorUnits } from "./domain-money.js";
import { formBesideNull } from "./form-beside-null.js";
import { explicitInstant } from "./intent-time.js";
import { isRecord } from "./is-record.js";
import { snapshotJson } from "./plan-digest.js";

interface PathFields {
    timeEntryId: IdInput<"timeEntry">;
    projectId: IdInput<"project">;
    clientId: IdInput<"client">;
    tagId: IdInput<"tag">;
    taskId: IdInput<"task">;
}

export type PlanEntityId = PathFields[keyof PathFields];

type Rate = Omit<ClockifyApi.RateRequest, "amount"> & { amount: MinorUnits | UnbrandedNumber };

interface BodyFields extends PathFields {
    id: IdInput<"task">;
    userId: IdInput<"user">;
    assigneeId: IdInput<"user">;
    assigneeIds: IdInput<"user">[];
    userGroupIds: UnbrandedString[];
    tagIds: IdInput<"tag">[];
    currencyId: IdInput<"currency">;
    customFieldId: IdInput<"customField">;
    hourlyRate: Rate;
    costRate: Rate;
    memberships: PlanBody<ClockifyApi.MembershipRequest>[];
    tasks: PlanBody<ClockifyApi.TaskRequest>[];
    customFields: PlanBody<NonNullable<TimeEntryUpdateBody["customFields"]>[number]>[];
}

/** The body of a change, with the domain types of its fields. A field that Clockify accepts as null keeps the null. */
type PlanBody<B> = { [K in keyof B]: K extends keyof BodyFields ? BodyFields[K] | Extract<B[K], null> : B[K] };

interface Resources {
    timeEntries: {
        create: ClockifyRequestBody<ClockifyApi.CreateTimeEntryRequest> & { start: string; end: string };
        path: Pick<PathFields, "timeEntryId">; update: TimeEntryUpdateBody;
    };
    projects: { create: ClockifyRequestBody<ClockifyApi.CreateProjectRequest>; path: Pick<PathFields, "projectId">; update: ProjectUpdateBody };
    clients: { create: ClockifyRequestBody<ClockifyApi.ClientCreate>; path: Pick<PathFields, "clientId">; update: ClientUpdateBody };
    tags: { create: ClockifyRequestBody<ClockifyApi.TagCreate>; path: Pick<PathFields, "tagId">; update: TagUpdateBody };
    tasks: { create: ClockifyRequestBody<ClockifyApi.TaskCreateRequest>; path: Pick<PathFields, "projectId" | "taskId">; update: TaskUpdateBody };
}

type ChangeFor<R extends keyof Resources> =
    | ({ action: `${R}.create`; body: PlanBody<Resources[R]["create"]>; patch?: never }
        & (R extends "tasks" ? { path: Pick<PathFields, "projectId"> } : { path?: never }))
    | { action: `${R}.update`; path: Resources[R]["path"]; patch: UpdatePatch<PlanBody<Resources[R]["update"]>>; body?: never }
    | { action: `${R}.delete`; path: Resources[R]["path"]; body?: never; patch?: never };

/** A key identifies the same logical change across attempts: once a journal has it as committed, it is skipped. Time entry creates describe completed work. */
export type WorkspaceChange = { key: string; entity?: CapabilityEntity } & {
    [R in keyof Resources]: ChangeFor<R>;
}[keyof Resources];

/**
 * A change as `plan` takes it, without the `never` fields of WorkspaceChange. With them, an editor takes an action whose
 * body or patch is still missing for a delete and offers no create and no update.
 */
export type PlanInput<C = WorkspaceChange> = C extends unknown ? { [K in keyof C as C[K] extends undefined ? never : K]: C[K] } : never;

type Json = Record<string, unknown>;

export interface ChangeDiff {
    kind: "create" | "update" | "delete" | "unchanged";
    before: Json | null;
    request: { path?: Record<string, string> & Partial<PathFields>; body?: Json & Partial<BodyFields> };
    changed: string[];
}

const resources = {
    timeEntries: { read: "timeEntries.get", id: "timeEntryId", update: timeEntryUpdate },
    projects: { read: "projects.get", id: "projectId", update: projectUpdate },
    clients: { read: "clients.get", id: "clientId", update: clientUpdate },
    tags: { read: "tags.get", id: "tagId", update: tagUpdate },
    tasks: { read: "tasks.get", id: "taskId", update: taskUpdate },
} as const;

function checkFields(value: unknown, field: OperationSchema, label: string): void {
    const schema = formBesideNull(field);
    if (schema.format === "date-time" && typeof value === "string") explicitInstant(value);
    if (schema.type === "integer" && !Number.isSafeInteger(value)) throw new TypeError(`Expected a safe integer in ${label}.`);
    if (Array.isArray(value) && schema.items) {
        for (const item of value) checkFields(item, schema.items, label + "[]");
    } else if (isRecord(value) && schema.properties) {
        for (const [key, item] of Object.entries(value)) {
            if (!Object.hasOwn(schema.properties, key)) throw new TypeError(`Unknown plan field ${label}.${key}.`);
            if (key === "name" && typeof item === "string" && !item.trim()) throw new TypeError("A name cannot be blank.");
            // checkInput says which of these fields can be null.
            if ((key === "id" || key.endsWith("Id")) && ((item !== "" && item !== null) || label === "path")) identifier(item, key);
            if (key.endsWith("Ids") && Array.isArray(item)) for (const id of item) identifier(id, key);
            checkFields(item, schema.properties[key]!, label + "." + key);
        }
    }
}

function checkInterval(body: Json): void {
    if (typeof body.start !== "string" || typeof body.end !== "string" || explicitInstant(body.start) >= explicitInstant(body.end)) {
        throw new RangeError("A completed time entry needs a start instant and a later end instant.");
    }
}

function checkInput(operation: Operation, workspaceId: string, request: ChangeDiff["request"]): void {
    const problems = operationInputProblems(operation, { ...request, workspaceId });
    if (problems.length) throw new OperationInputError(operation.name, problems);
}

function checked(inputChange: WorkspaceChange, workspaceId: string) {
    const change = snapshotJson(inputChange);
    const value: unknown = change;
    if (!isRecord(value) || typeof value.key !== "string" || !value.key || value.key !== value.key.trim() || value.key.includes("\0")) {
        throw new TypeError("A change needs a nonempty, trimmed key.");
    }
    const action = value.action;
    if (typeof action !== "string") throw new TypeError("A change needs an action.");
    const [resource, kind, ...rest] = action.split(".");
    if (!resource || !Object.hasOwn(resources, resource) || rest.length || !kind || !["create", "update", "delete"].includes(kind)) {
        throw new TypeError("Unsupported plan action.");
    }
    const operation = operations().get(action);
    if (!operation) throw new TypeError("Missing plan operation.");
    const fields = operation.input.properties;
    const content = kind === "update" ? "patch" : "body";
    const allowed = ["key", "action", "entity", ...(fields?.path ? ["path"] : []), ...(fields?.body ? [content] : [])];
    for (const key of Object.keys(value)) if (!allowed.includes(key)) throw new TypeError(`Unexpected change field ${key}.`);
    if (value.entity !== undefined) checkEntity(value.entity);
    const request: ChangeDiff["request"] = {};
    if (fields?.path) {
        if (!isRecord(value.path)) throw new TypeError("A change path is required.");
        checkFields(value.path, fields.path, "path");
        request.path = { ...change.path };
    }
    if (fields?.body) {
        const payload = value[content];
        if (!isRecord(payload)) throw new TypeError(`A change ${content} is required.`);
        checkFields(payload, fields.body, content);
        if (action === "timeEntries.create" || (action === "timeEntries.update" && "start" in payload && "end" in payload)) {
            checkInterval(payload);
        }
        request.body = payload;
    }
    const input = kind === "update" && fields?.body
        ? { ...operation.input, properties: { ...fields, body: { ...fields.body, required: [] } } }
        : operation.input;
    checkInput({ ...operation, input }, workspaceId, request);
    return { resource: resources[resource as keyof Resources], operation, request };
}

/** Validate an entire batch locally before reading its first record. This ID is never dispatched. */
export function validateChange(change: WorkspaceChange): void {
    checked(change, "0".repeat(24));
}

/** Parse JSON changes before selecting a route or reading a workspace. Each entry uses the SDK plan validator. */
export function parseWorkspaceChanges(value: unknown): readonly WorkspaceChange[] {
    if (!Array.isArray(value)) throw new TypeError("Expected a list of workspace changes.");
    const changes: readonly WorkspaceChange[] = snapshotJson(value, true);
    for (const change of changes) validateChange(change);
    return changes;
}

/** Return the old writable values in the same field names as a proposed patch.
 * Omit unrelated fields, server metadata and values the SDK cannot project safely. */
export function previousPlanValues(item: ChangeDiff & { change: WorkspaceChange }): Json {
    if (!item.before || item.kind !== "update") return {};
    const resource = item.change.action.split(".")[0] as keyof Resources;
    const previous = resources[resource].update.previous(item.before, item.changed);
    const { customFields } = item.request.body ?? {};
    if (!Array.isArray(previous.customFields) || !customFields) return previous;
    // The update keeps the custom fields that it does not name.
    const named = new Set<unknown>(customFields.map(({ customFieldId }) => customFieldId));
    return { ...previous, customFields: previous.customFields.filter((field) => isRecord(field) && named.has(field.customFieldId)) };
}

/**
 * The part of a diff that decides whether a reviewed plan is still current. A record's fields that
 * its update cannot write (duration and other server aggregates, timestamps, hydrated names) are
 * computed by Clockify and change as a side effect of other writes, including earlier steps of the
 * same plan, so only the writable projection of the prior record is compared. A real edit of a
 * writable field still changes this view, and the request built from it.
 */
export function freshnessView(item: ChangeDiff & { change: WorkspaceChange }): ChangeDiff {
    const { kind, request, before, changed } = item;
    if (!before) return { kind, request, before, changed };
    const resource = resources[item.change.action.split(".")[0] as keyof Resources];
    let writable: Json;
    try {
        writable = { id: before.id, ...resource.update.body(before) };
    } catch {
        // A record the update helper cannot project is compared whole.
        writable = before;
    }
    return { kind, request, before: writable, changed };
}

/**
 * Prepare one request using local validation and, for an update or deletion, a single scoped read. `plan` is the
 * workspace plan: a Free-plan project update sends isPublic: true (updateProject.free-plan-public, owner-stated).
 */
export async function changeDiff(
    client: ClockifyApiClient, workspaceId: string, change: WorkspaceChange, { plan }: { plan?: string | undefined } = {},
): Promise<ChangeDiff> {
    identifier(workspaceId, "workspaceId");
    const { resource, operation, request } = checked(change, workspaceId);
    if (operation.method === "POST") {
        return { kind: "create", before: null, request, changed: Object.keys(request.body!) };
    }
    const path = request.path!;
    const before = await readCompleteRecord<unknown>(callOperation(client, resource.read, { workspaceId, path }));
    if (!isRecord(before) || before.id !== path[resource.id]
        || (resource.id === "taskId" && before.projectId !== path.projectId)
        || ((resource.id !== "taskId" || "workspaceId" in before) && before.workspaceId !== workspaceId)) {
        throw new Error("The read returned a different or unidentifiable record.");
    }
    if (operation.method === "DELETE") return { kind: "delete", before, request, changed: [] };
    const patch = request.body!;
    const body: Json = { ...resource.update.body(before, patch, { plan }) };
    let changed = resource.update.changed(before, patch);
    if (operation.name === "timeEntries.update") {
        if (body.end !== undefined) checkInterval(body);
        const interval = before.timeInterval;
        changed = changed.filter((key) => (key !== "start" && key !== "end") || !isRecord(interval)
            || typeof interval[key] !== "string" || typeof body[key] !== "string"
            || explicitInstant(interval[key]) !== explicitInstant(body[key]));
    }
    checkFields(body, operation.input.properties!.body!, "body");
    checkInput(operation, workspaceId, { path, body });
    return { kind: changed.length ? "update" : "unchanged", before, request: { path, body }, changed };
}
