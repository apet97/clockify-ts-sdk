import {
    findAssignment, findCustomField, findExpenseCategory, findHoliday, findProjectCustomField, findSharedReport,
} from "@apet97/clockify115-sdk/lookup";
import { mapBounded } from "@apet97/clockify115-sdk/bulk";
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
    type TimeOffPolicyPatch,
    type UpdateBodyOptions,
} from "@apet97/clockify115-sdk/updates";

import type { Context } from "../client.js";
import { isRecord } from "../is-record.js";
import type { Warning } from "../result.js";
import { workspacePlan } from "../workspace-diagnostics.js";

// The exact tools take path parameters by the names the update builders' refs use.
type Ref = { workspaceId: string } & Record<string, string>;
type Build = (ctx: Context, ref: Ref, patch: Record<string, unknown>) => Promise<unknown>;
interface Builder<Patch> {
    body(current: unknown, patch?: Patch, options?: UpdateBodyOptions): unknown;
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
        return builder.body(current, patch as Patch, options);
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
    projectEstimateBody: entity("project", { body: projectEstimateBody }, readProject),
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
        return recurringAssignmentUpdate.body(current, patch);
    },
    sharedReportUpdate: async (ctx, ref, { filter, type, ...patch }) => ({
        ...(await entity("shared report", sharedReportUpdate, () =>
            findSharedReport(ctx.client, { workspaceId: ref.workspaceId, sharedReportId: param(ref, "sharedReportId") }))(ctx, ref, patch) as object),
        // Clockify ignores filter and type in an update, so the builder has no such fields: they are sent as the
        // caller gave them.
        ...(filter !== undefined && { filter }),
        ...(type !== undefined && { type }),
    }),
    tagUpdate: entity("tag", tagUpdate, (ctx, ref) =>
        ctx.client.tags.get({ workspaceId: ref.workspaceId, tagId: param(ref, "tagId") })),
    taskUpdate: entity("task", taskUpdate, (ctx, ref) =>
        ctx.client.tasks.get({ workspaceId: ref.workspaceId, projectId: param(ref, "projectId"), taskId: param(ref, "taskId") })),
    timeEntryUpdate: entity("time entry", timeEntryUpdate, (ctx, ref) =>
        ctx.client.timeEntries.get({ workspaceId: ref.workspaceId, timeEntryId: param(ref, "timeEntryId") })),
    webhookUpdate: entity("webhook", webhookUpdate, (ctx, ref) =>
        ctx.client.webhooks.get({ workspaceId: ref.workspaceId, webhookId: param(ref, "webhookId") })),
};

async function bulkTimeEntries(ctx: Context, ref: Ref, entries: unknown): Promise<unknown> {
    if (!Array.isArray(entries) || !entries.every((entry) => isRecord(entry) && typeof entry.id === "string")) {
        throw new Error("invalid input: body must be a list of time entries, each with an id");
    }
    const items = entries as ClockifyApi.BulkEditTimeEntryRequest[];
    const { ok: current } = await mapBounded(
        items,
        async (entry) => ctx.client.timeEntries.get({ workspaceId: ref.workspaceId, timeEntryId: entry.id }),
        { continueOnError: false },
    );
    return timeEntriesBulkUpdate.body(current, items);
}

/**
 * One warning for each carried field that the answer to a bulk update of time entries holds differently. For a member or a team
 * manager Clockify drops a task that is done, and answers 200 with `taskId: null` (entry-rules-2026-12-22.json, rows 233 and 321).
 */
export function droppedFromEntries(sent: unknown, carriedFields: readonly string[], answer: unknown): Warning[] {
    if (!Array.isArray(sent) || !Array.isArray(answer)) return [];
    const plain = (value: unknown) => JSON.stringify(Array.isArray(value) ? [...(value as unknown[])].sort() : value);
    return carriedFields.flatMap((path) => {
        const [, index, field = ""] = /^\[(\d+)\]\.(\w+)$/.exec(path) ?? [];
        const entry: unknown = sent[Number(index)];
        if (!isRecord(entry)) return [];
        const stored: unknown = answer.find((item) => isRecord(item) && item.id === entry.id);
        if (!isRecord(stored) || stored[field] === undefined || plain(stored[field]) === plain(entry[field])) return [];
        return [{ code: "value_not_kept", message: `Clockify did not keep the ${field} of the time entry ${String(entry.id)}, which was carried from the current record. Read the entry again.` }];
    });
}

/** The fields the body carries from the current record because the caller left them out, such as `timeEstimate.resetOption`. */
function carried(body: unknown, given: unknown, path = ""): string[] {
    if (Array.isArray(body))
        return body.flatMap((entry, index) => carried(entry, Array.isArray(given) ? given[index] : undefined, `${path}[${index}]`));
    if (!isRecord(body)) return [];
    return Object.entries(body).flatMap(([key, value]) => {
        const field = path === "" ? key : `${path}.${key}`;
        return isRecord(given) && Object.hasOwn(given, key) ? carried(value, given[key], field) : [field];
    });
}

export interface ExactBody {
    body: unknown;
    carried?: string[];
    /** The IDs of the members that a given list takes off the project. */
    removed?: string[];
}

/** The given list is the whole member set, as in Clockify. Each member of it keeps the stored rates that the caller left out. */
async function projectMembers(ctx: Context, ref: Ref, given: Record<string, unknown>): Promise<ExactBody> {
    const project = await readProject(ctx, ref);
    const body = projectMembershipsBody(project, given as unknown as ProjectMembershipsBody, { replace: true });
    const listed = new Set(body.memberships.map(({ userId }) => userId));
    const removed = projectMembershipsBody(project, { memberships: [] }).memberships.map(({ userId }) => userId).filter((userId) => !listed.has(userId));
    return { body, carried: carried(body, given), removed };
}

/** A list limits what is for everyone. The flag and the other list that go with it are then not from the record. */
function assignedTo(current: { everyoneIncludingNew?: boolean }, body: { everyoneIncludingNew?: boolean }, given: Record<string, unknown>): ExactBody {
    const limited = current.everyoneIncludingNew === true && body.everyoneIncludingNew === false && ("users" in given || "userGroups" in given);
    return { body, carried: carried(body, given).filter((field) => !limited || !["everyoneIncludingNew", "users", "userGroups"].includes(field)) };
}

async function holiday(ctx: Context, ref: Ref, given: Record<string, unknown>): Promise<ExactBody> {
    const current = await findHoliday(ctx.client, { workspaceId: ref.workspaceId, holidayId: param(ref, "holidayId") });
    if (current === undefined) throw new Error("The holiday was not found.");
    return assignedTo(current, holidayUpdate.body(current, given), given);
}

async function timeOffPolicy(ctx: Context, ref: Ref, given: Record<string, unknown>): Promise<ExactBody> {
    const current = await ctx.client.timeOffPolicies.get({ workspaceId: ref.workspaceId, policyId: param(ref, "policyId") });
    return assignedTo(current, timeOffPolicyUpdate.body(current, given as TimeOffPolicyPatch), given);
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
    let body: unknown;
    if (replacedBy === "timeEntriesBulkUpdate") body = await bulkTimeEntries(ctx, ref, given);
    else {
        if (!isRecord(given)) throw new Error("invalid input: body must be an object");
        if (replacedBy === "projectMembershipsBody") return projectMembers(ctx, ref, given);
        if (replacedBy === "holidayUpdate") return holiday(ctx, ref, given);
        if (replacedBy === "timeOffPolicyUpdate") return timeOffPolicy(ctx, ref, given);
        const build = builders[replacedBy];
        if (build === undefined) throw new Error(`invalid input: no update builder ${replacedBy} for this operation`);
        body = await build(ctx, ref, given);
    }
    return { body, carried: carried(body, given) };
}
