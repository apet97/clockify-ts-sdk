import type { CapabilityEntity } from "../capabilities.js";
import { callOperation, OperationInputError, operationInputProblems, operations, type Operation, type OperationSchema } from "../operations.js";
import { SHARED_REPORT_TYPES, type ClockifyApi, type ClockifyRequestBody } from "../requests.js";
import { looksLikeClockifyId } from "../resolve.js";
import type { ClockifyApiClient } from "../src/index.js";
import {
    clientUpdate, type ClientUpdateBody, projectUpdate, type ProjectUpdateBody,
    tagUpdate, type TagUpdateBody, taskUpdate, type TaskUpdateBody,
    timeEntryUpdate, type TimeEntryUpdateBody, type UpdatePatch,
} from "../updates.js";

import type { UnbrandedNumber, UnbrandedString } from "./domain-brand.js";
import type { IdInput } from "./domain-ids.js";
import type { MinorUnits } from "./domain-money.js";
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

// Overlay only fields with known units or entity kinds. Preserve the generated optionality,
// enum literals and arbitrary JSON in custom field values. Only task bodies have a bare id.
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

type PlanBody<B> = { [K in keyof B]: K extends keyof BodyFields ? BodyFields[K] : B[K] };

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

/** A key identifies the same logical change across attempts. Time entry creates describe completed work. */
export type WorkspaceChange = { key: string; entity?: CapabilityEntity } & {
    [R in keyof Resources]: ChangeFor<R>;
}[keyof Resources];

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

function identifier(value: unknown, field: string): void {
    if (typeof value !== "string" || value.trim() !== value || !looksLikeClockifyId(value)) {
        throw new TypeError(`${field} must be a 24-character hexadecimal ID.`);
    }
}

// Every capability dimension must survive a journal round trip. Reject unknown
// keys and values before preparing a request, even for JSON plans from disk.
const flag = [true, false] as const;
const entityValues = {
    subject: ["self", "other"], mode: ["manual", "timer"], timerStart: ["current", "backdated"],
    taskStatus: ["ACTIVE", "DONE"],
    visibility: ["public", "private"], measure: ["HIDE_AMOUNT", "COST", "EARNED", "PROFIT"],
    requestedVisibility: ["public", "private"], usesProjectDefault: [true], budget: flag, timeEstimate: flag,
    hourlyRate: flag, costRate: flag, taskRate: flag,
    projectAccess: flag, userGroups: flag, clientCurrency: flag, entryType: ["REGULAR", "BREAK"],
    approvalType: ["TIMESHEET", "EXPENSE", "TIMESHEET_AND_EXPENSE"], importExpenses: flag,
    reportType: SHARED_REPORT_TYPES, exportType: ["CSV", "XLSX", "JSON", "JSON_V1", "PDF", "ZIP"],
    rounding: flag, timeAudit: flag, filterByApproval: flag, filterByInvoice: flag, over31Days: flag,
    assignedRole: ["WORKSPACE_ADMIN", "TEAM_MANAGER", "PROJECT_MANAGER"],
    invoiceStatus: ["UNSENT"], approvalState: ["APPROVED", "PENDING", "WITHDRAWN_APPROVAL"],
    policyScope: ["none", "emptyGroup"], fieldTarget: ["TIMEENTRY", "USER"], webhookEvent: ["NEW_TAG"],
    addonFilter: ["zero-id"],
    fieldStatus: ["INACTIVE", "VISIBLE"],
    managerEntryVisibility: ["all", "public", "own"],
    teamManagerCreation: flag, managerBillableEdit: flag, customFieldSupplied: flag, customFieldChecked: flag, changesBillable: flag,
    approved: flag, archived: flag, locked: flag, project: flag, managed: flag, managedUser: flag, task: flag, kiosk: flag,
    requiredCustomField: flag, tag: flag, description: flag, projectMember: flag, running: flag,
    billable: flag, invoiced: flag, empty: flag, template: flag, unchanged: flag, fieldOverride: flag,
    recurring: flag, published: flag, notifyUsers: flag, groupOnly: flag, receipt: flag, onlyAdminCanEdit: flag,
} as const satisfies { [K in Exclude<keyof CapabilityEntity, "userId" | "changes" | "fieldType" | "checkboxDefault">]-?: readonly NonNullable<CapabilityEntity[K]>[] };

function checkEntity(entity: unknown): void {
    if (!isRecord(entity)) throw new TypeError("Expected an entity context.");
    for (const [key, value] of Object.entries(entity)) {
        if (key === "checkboxDefault" && (value === null || typeof value === "boolean")) continue;
        if (key === "userId") {
            identifier(value, key);
            continue;
        }
        if (key === "changes") {
            const query = operations().get("entityChangesExperimental.listCreated")?.input.properties?.query;
            const allowed = query?.properties?.type?.items?.enum;
            if (Array.isArray(value) ? value.length < 2 || !Array.from<unknown>(value).every((item) => allowed?.includes(item))
                : !allowed?.includes(value)) throw new TypeError("Invalid entity field changes.");
            continue;
        }
        if (key === "fieldType") {
            const body = operations().get("customFields.createForWorkspace")?.input.properties?.body;
            if (!body?.properties?.type?.enum?.includes(value)) throw new TypeError("Invalid entity field fieldType.");
            continue;
        }
        if (!Object.hasOwn(entityValues, key) ||
            !entityValues[key as keyof typeof entityValues].some((option) => option === value)) {
            throw new TypeError(`Invalid entity field ${key}.`);
        }
    }
}

// Some catalog body schemas are open. A plan only accepts fields exposed by its generated
// request type, including inside arrays. A custom field's polymorphic value can hold arbitrary JSON.
function checkFields(value: unknown, schema: OperationSchema, label: string): void {
    if (schema.format === "date-time" && typeof value === "string") explicitInstant(value);
    if (schema.type === "integer" && !Number.isSafeInteger(value)) throw new TypeError(`Expected a safe integer in ${label}.`);
    if (Array.isArray(value) && schema.items) {
        for (const item of value) checkFields(item, schema.items, label + "[]");
    } else if (isRecord(value) && schema.properties) {
        for (const [key, item] of Object.entries(value)) {
            if (!Object.hasOwn(schema.properties, key)) throw new TypeError(`Unknown plan field ${label}.${key}.`);
            if (key === "name" && typeof item === "string" && !item.trim()) throw new TypeError("A name cannot be blank.");
            // A body reference may become a path during preflight. Keep the empty-string clear
            // value used by replacement bodies, but never accept an empty path or list element.
            if ((key === "id" || key.endsWith("Id")) && (item !== "" || label === "path")) identifier(item, key);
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
    // Only a patch can omit fields required by a PUT. Check the full replacement after the GET.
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

/** Prepare one request using local validation and, for an update or deletion, a single scoped read. */
export async function changeDiff(client: ClockifyApiClient, workspaceId: string, change: WorkspaceChange): Promise<ChangeDiff> {
    identifier(workspaceId, "workspaceId");
    const { resource, operation, request } = checked(change, workspaceId);
    if (operation.method === "POST") {
        return { kind: "create", before: null, request, changed: Object.keys(request.body!) };
    }
    const path = request.path!;
    const before: unknown = await callOperation(client, resource.read, { workspaceId, path });
    if (!isRecord(before) || before.id !== path[resource.id]
        || (resource.id === "taskId" && before.projectId !== path.projectId)
        || ((resource.id !== "taskId" || "workspaceId" in before) && before.workspaceId !== workspaceId)) {
        throw new Error("The read returned a different or unidentifiable record.");
    }
    if (operation.method === "DELETE") return { kind: "delete", before, request, changed: [] };
    const patch = request.body!;
    const body: Json = { ...resource.update.body(before, patch) };
    let changed = resource.update.changed(before, patch);
    if (operation.name === "timeEntries.update") {
        if (body.end !== undefined) checkInterval(body);
        const interval = before.timeInterval;
        // A different representation of the same instant does not require a write.
        changed = changed.filter((key) => (key !== "start" && key !== "end") || !isRecord(interval)
            || typeof interval[key] !== "string" || typeof body[key] !== "string"
            || explicitInstant(interval[key]) !== explicitInstant(body[key]));
    }
    checkFields(body, operation.input.properties!.body!, "body");
    checkInput(operation, workspaceId, { path, body });
    return { kind: changed.length ? "update" : "unchanged", before, request: { path, body }, changed };
}
