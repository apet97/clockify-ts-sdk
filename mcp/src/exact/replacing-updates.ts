import { mapBounded } from "@apet97/clockify115-sdk/bulk";
import {
    findAssignment, findCustomField, findExpenseCategory, findHoliday, findProjectCustomField, findSharedReport,
} from "@apet97/clockify115-sdk/lookup";
import type { ClockifyApi } from "@apet97/clockify115-sdk/requests";
import {
    clientUpdate,
    customFieldUpdate,
    expenseCategoryUpdate,
    expenseUpdate,
    holidayUpdate,
    invoiceUpdate,
    projectCustomFieldUpdate,
    projectEstimateBody,
    projectMembershipsBody,
    projectUpdate,
    recurringAssignmentUpdate,
    sharedReportUpdate,
    tagUpdate,
    taskUpdate,
    timeEntriesBulkUpdate,
    timeEntryUpdate,
    timeOffPolicyUpdate,
    webhookUpdate,
    type ProjectMembershipsBody,
    type UpdateBodyOptions,
} from "@apet97/clockify115-sdk/updates";

import type { Context } from "../client.js";
import { isRecord } from "../is-record.js";
import { canonicalJson } from "../orchestration/confirmation.js";
import { workspacePlan } from "../workspace-diagnostics.js";

// The exact tools take path parameters by the names the update builders' refs use.
type Ref = { workspaceId: string } & Record<string, string>;
/** The body, and beside it what the record holds in the fields of that body. */
interface Built {
    body: unknown;
    stored: unknown;
}
type Build = (ctx: Context, ref: Ref, patch: Record<string, unknown>) => Promise<Built>;
interface Builder<Patch> {
    body(current: unknown, patch?: Patch, options?: UpdateBodyOptions): object;
    previous(current: unknown, keys: readonly string[]): unknown;
}

function built<Patch>(builder: Builder<Patch>, current: unknown, patch: Patch, options: UpdateBodyOptions = {}): Built {
    const body = builder.body(current, patch, options);
    return { body, stored: builder.previous(current, Object.keys(body)) };
}

/** The estimates that the project holds. A field that is null has no value, or one that Clockify hides from this caller. */
function storedEstimates(project: unknown): Record<string, unknown> {
    const held = isRecord(project) ? project : {};
    return Object.fromEntries(["timeEstimate", "budgetEstimate"].flatMap((key) => {
        const estimate = held[key];
        return isRecord(estimate) ? [[key, Object.fromEntries(Object.entries(estimate).filter(([, value]) => value !== null))]] : [];
    }));
}

function param(ref: Ref, name: string): string {
    const value = ref[name];
    if (typeof value !== "string" || value === "") throw new Error(`invalid input: path.${name} is required`);
    return value;
}

function entity<Patch>(
    entityName: string,
    builder: Builder<Patch>,
    read: (ctx: Context, ref: Ref) => PromiseLike<unknown>,
    { plan = false } = {},
): Build {
    return async (ctx, ref, patch) => {
        const current = await read(ctx, ref);
        if (current === undefined) throw new Error(`The ${entityName} was not found.`);
        const options = plan ? { plan: await workspacePlan(ctx.workspaceAccess, ctx.workspaceId) } : {};
        return built(builder, current, patch as Patch, options);
    };
}

const readProject = (ctx: Context, ref: Ref) =>
    ctx.client.projects.get({ workspaceId: ref.workspaceId, projectId: param(ref, "projectId") });

// Keyed by the builder names the operation catalog gives as `replacedBy`. Each reads the record, then builds the
// whole body the way the SDK's builder does, so fields the caller leaves out are carried instead of reset.
const builders: Readonly<Record<string, Build>> = {
    clientUpdate: entity("client", clientUpdate, (ctx, ref) =>
        ctx.client.clients.get({ workspaceId: ref.workspaceId, clientId: param(ref, "clientId") })),
    customFieldUpdate: entity("custom field", customFieldUpdate, (ctx, ref) =>
        findCustomField(ctx.client, { workspaceId: ref.workspaceId, customFieldId: param(ref, "customFieldId") })),
    expenseCategoryUpdate: entity("expense category", expenseCategoryUpdate, (ctx, ref) =>
        findExpenseCategory(ctx.client, { workspaceId: ref.workspaceId, categoryId: param(ref, "categoryId") })),
    expenseUpdate: entity("expense", expenseUpdate, (ctx, ref) =>
        ctx.client.expenses.get({ workspaceId: ref.workspaceId, expenseId: param(ref, "expenseId") })),
    invoiceUpdate: entity("invoice", invoiceUpdate, (ctx, ref) =>
        ctx.client.invoices.get({ workspaceId: ref.workspaceId, invoiceId: param(ref, "invoiceId") })),
    projectCustomFieldUpdate: entity("project custom field", projectCustomFieldUpdate, async (ctx, ref) => {
        const projectId = param(ref, "projectId"), customFieldId = param(ref, "customFieldId");
        return (await findProjectCustomField(ctx.client, { workspaceId: ref.workspaceId, projectId, customFieldId })) ?? { projectId };
    }),
    projectEstimateBody: entity("project", { body: projectEstimateBody, previous: storedEstimates }, readProject),
    projectUpdate: entity("project", projectUpdate, readProject, { plan: true }),
    recurringAssignmentUpdate: async (ctx, ref, patch) => {
        // Clockify has no read by ID: the assignment is found among those in the new start-end window.
        const { start, end } = patch as { start: string; end: string };
        const assignmentId = param(ref, "assignmentId");
        const current = await findAssignment(ctx.client, { workspaceId: ref.workspaceId, assignmentId, start, end });
        if (current === undefined)
            throw new Error(
                `invalid input: assignment ${assignmentId} was not found between ${start} and ${end}. The new dates must overlap its current ones, ` +
                    "because Clockify has no read by ID. Move it in steps, or its hours, note, task and start time would be lost.",
            );
        return built(recurringAssignmentUpdate, current, patch);
    },
    sharedReportUpdate: async (ctx, ref, { filter, type, ...patch }) => {
        const { body, stored } = await entity("shared report", sharedReportUpdate, () =>
            findSharedReport(ctx.client, { workspaceId: ref.workspaceId, sharedReportId: param(ref, "sharedReportId") }))(ctx, ref, patch);
        // Clockify ignores filter and type in an update, so the builder has no such fields: they are sent as the
        // caller gave them.
        return { body: { ...(body as object), ...(filter !== undefined && { filter }), ...(type !== undefined && { type }) }, stored };
    },
    tagUpdate: entity("tag", tagUpdate, (ctx, ref) =>
        ctx.client.tags.get({ workspaceId: ref.workspaceId, tagId: param(ref, "tagId") })),
    taskUpdate: entity("task", taskUpdate, (ctx, ref) =>
        ctx.client.tasks.get({ workspaceId: ref.workspaceId, projectId: param(ref, "projectId"), taskId: param(ref, "taskId") })),
    timeEntryUpdate: entity("time entry", timeEntryUpdate, (ctx, ref) =>
        ctx.client.timeEntries.get({ workspaceId: ref.workspaceId, timeEntryId: param(ref, "timeEntryId") })),
    holidayUpdate: entity("holiday", holidayUpdate, (ctx, ref) =>
        findHoliday(ctx.client, { workspaceId: ref.workspaceId, holidayId: param(ref, "holidayId") })),
    timeOffPolicyUpdate: entity("time-off policy", timeOffPolicyUpdate, (ctx, ref) =>
        ctx.client.timeOffPolicies.get({ workspaceId: ref.workspaceId, policyId: param(ref, "policyId") })),
    webhookUpdate: entity("webhook", webhookUpdate, (ctx, ref) =>
        ctx.client.webhooks.get({ workspaceId: ref.workspaceId, webhookId: param(ref, "webhookId") })),
};

async function bulkTimeEntries(ctx: Context, ref: Ref, entries: unknown): Promise<Built> {
    if (!Array.isArray(entries) || !entries.every((entry) => isRecord(entry) && typeof entry.id === "string")) {
        throw new Error("invalid input: body must be a list of time entries, each with an id");
    }
    const items = entries as ClockifyApi.BulkEditTimeEntryRequest[];
    const { ok: current } = await mapBounded(
        items,
        async (entry) => ctx.client.timeEntries.get({ workspaceId: ref.workspaceId, timeEntryId: entry.id }),
        { continueOnError: false },
    );
    const linked = ["description", "projectId", "taskId", "tagIds"];
    return { body: timeEntriesBulkUpdate.body(current, items), stored: current.map((entry) => timeEntryUpdate.previous(entry, linked)) };
}

interface LeftOut {
    /** The fields that the body carries from the record, such as `timeEstimate.resetOption`. */
    carried: string[];
    /** The fields that get another value than the record has, or none, such as the task of an entry that moves to another project. */
    changed: string[];
}

/** What a body does to the fields that the caller left out. */
function leftOut(body: unknown, given: unknown, stored: unknown, path = ""): LeftOut {
    const none: LeftOut = { carried: [], changed: [] };
    const at = (value: unknown, key: string | number): unknown => (value as Record<string | number, unknown> | null | undefined)?.[key];
    const join = (parts: LeftOut[]): LeftOut => ({ carried: parts.flatMap((part) => part.carried), changed: parts.flatMap((part) => part.changed) });
    if (Array.isArray(body)) return join(body.map((entry, index) => leftOut(entry, at(given, index), at(stored, index), `${path}[${index}]`)));
    if (!isRecord(body)) return none;
    const keys = new Set([...Object.keys(body), ...(isRecord(stored) ? Object.keys(stored) : [])]);
    return join([...keys].map((key) => {
        const field = path === "" ? key : `${path}.${key}`;
        const [value, held] = [body[key], at(stored, key)];
        if (isRecord(given) && Object.hasOwn(given, key)) return leftOut(value, given[key], held, field);
        // Clockify and the builder order the fields of an estimate differently.
        if (canonicalJson(value) === canonicalJson(held)) return { carried: [field], changed: [] };
        if (isRecord(value) && isRecord(held)) return { carried: [], changed: leftOut(value, {}, held, field).changed };
        // The builder adds what the record does not have, such as the changeFields of an expense.
        return held === undefined ? none : { carried: [], changed: [field] };
    }));
}

export interface ExactBody {
    body: unknown;
    carried?: string[];
    changed?: string[];
    /** The IDs of the members that a given list takes off the project. */
    removed?: string[];
}

/** The given list is the whole member set, as in Clockify. Each member of it keeps the stored rates that the caller left out. */
async function projectMembers(ctx: Context, ref: Ref, given: Record<string, unknown>): Promise<ExactBody> {
    const project = await readProject(ctx, ref);
    const body = projectMembershipsBody(project, given as unknown as ProjectMembershipsBody, { replace: true });
    const listed = new Set(body.memberships.map(({ userId }) => userId));
    const removed = projectMembershipsBody(project, { memberships: [] }).memberships.map(({ userId }) => userId).filter((userId) => !listed.has(userId));
    // Each rate that the caller left out is the stored one.
    return { body, ...leftOut(body, given, body), removed };
}

/**
 * The body an exact write sends. An operation the catalog marks `replacedBy` takes away what its body leaves out: its
 * body is built by that update builder from the current record and the caller's fields (and, for projects, the
 * Free-plan isPublic rule), so nothing the caller leaves out is reset. Any other operation sends the caller's body unchanged.
 */
export async function exactBody(
    ctx: Context,
    replacedBy: string | undefined,
    ref: Ref,
    given: unknown,
): Promise<ExactBody> {
    if (replacedBy === undefined || given === undefined) return { body: given };
    let result: Built;
    if (replacedBy === "timeEntriesBulkUpdate") result = await bulkTimeEntries(ctx, ref, given);
    else {
        if (!isRecord(given)) throw new Error("invalid input: body must be an object");
        if (replacedBy === "projectMembershipsBody") return projectMembers(ctx, ref, given);
        const build = builders[replacedBy];
        if (build === undefined) throw new Error(`invalid input: no update builder ${replacedBy} for this operation`);
        result = await build(ctx, ref, given);
    }
    return { body: result.body, ...leftOut(result.body, given, result.stored) };
}
