import { findCustomField, findExpenseCategory, findHoliday, findSharedReport } from "@apet97/clockify115-sdk/lookup";
import type { ClockifyApi } from "@apet97/clockify115-sdk/requests";
import {
    clientUpdate,
    customFieldUpdate,
    expenseCategoryUpdate,
    expenseUpdate,
    holidayUpdate,
    invoiceUpdate,
    projectUpdate,
    sharedReportUpdate,
    tagUpdate,
    taskUpdate,
    timeEntriesBulkUpdate,
    timeEntryUpdate,
    timeOffPolicyUpdate,
    webhookUpdate,
    type UpdateBodyOptions,
} from "@apet97/clockify115-sdk/updates";

import type { Context } from "../client.js";
import { isRecord } from "../is-record.js";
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

// Keyed by the builder names the operation catalog gives as `replacedBy`. Each reads the record, then builds the
// whole PUT body the way the SDK's builder does, so fields the caller leaves out are carried instead of reset.
const builders: Readonly<Record<string, Build>> = {
    clientUpdate: entity("client", clientUpdate, (ctx, ref) =>
        ctx.client.clients.get({ workspaceId: ref.workspaceId, clientId: param(ref, "clientId") })),
    customFieldUpdate: entity("custom field", customFieldUpdate, (ctx, ref) =>
        findCustomField(ctx.client, { workspaceId: ref.workspaceId, customFieldId: param(ref, "customFieldId") })),
    expenseCategoryUpdate: entity("expense category", expenseCategoryUpdate, (ctx, ref) =>
        findExpenseCategory(ctx.client, { workspaceId: ref.workspaceId, categoryId: param(ref, "categoryId") })),
    expenseUpdate: entity("expense", expenseUpdate, (ctx, ref) =>
        ctx.client.expenses.get({ workspaceId: ref.workspaceId, expenseId: param(ref, "expenseId") })),
    holidayUpdate: entity("holiday", holidayUpdate, (ctx, ref) =>
        findHoliday(ctx.client, { workspaceId: ref.workspaceId, holidayId: param(ref, "holidayId") })),
    invoiceUpdate: entity("invoice", invoiceUpdate, (ctx, ref) =>
        ctx.client.invoices.get({ workspaceId: ref.workspaceId, invoiceId: param(ref, "invoiceId") })),
    projectUpdate: entity("project", projectUpdate, (ctx, ref) =>
        ctx.client.projects.get({ workspaceId: ref.workspaceId, projectId: param(ref, "projectId") }), { plan: true }),
    sharedReportUpdate: async (ctx, ref, { filter, type, ...patch }) => ({
        ...(await entity("shared report", sharedReportUpdate, () =>
            findSharedReport(ctx.client, { workspaceId: ref.workspaceId, sharedReportId: param(ref, "sharedReportId") }))(ctx, ref, patch) as object),
        // The operation's schema requires filter and type. Clockify takes the update without them, so the builder
        // has no such fields: they are sent as the caller gave them.
        ...(filter !== undefined && { filter }),
        ...(type !== undefined && { type }),
    }),
    tagUpdate: entity("tag", tagUpdate, (ctx, ref) =>
        ctx.client.tags.get({ workspaceId: ref.workspaceId, tagId: param(ref, "tagId") })),
    taskUpdate: entity("task", taskUpdate, (ctx, ref) =>
        ctx.client.tasks.get({ workspaceId: ref.workspaceId, projectId: param(ref, "projectId"), taskId: param(ref, "taskId") })),
    timeEntryUpdate: entity("time entry", timeEntryUpdate, (ctx, ref) =>
        ctx.client.timeEntries.get({ workspaceId: ref.workspaceId, timeEntryId: param(ref, "timeEntryId") })),
    timeOffPolicyUpdate: entity("time-off policy", timeOffPolicyUpdate, (ctx, ref) =>
        ctx.client.timeOffPolicies.get({ workspaceId: ref.workspaceId, policyId: param(ref, "policyId") })),
    webhookUpdate: entity("webhook", webhookUpdate, (ctx, ref) =>
        ctx.client.webhooks.get({ workspaceId: ref.workspaceId, webhookId: param(ref, "webhookId") })),
};

async function bulkTimeEntries(ctx: Context, ref: Ref, entries: unknown): Promise<unknown> {
    if (!Array.isArray(entries) || !entries.every((entry) => isRecord(entry) && typeof entry.id === "string")) {
        throw new Error("invalid input: body must be a list of time entries, each with an id");
    }
    const items = entries as ClockifyApi.BulkEditTimeEntryRequest[];
    const current = await Promise.all(
        items
            .filter((entry) => entry.description === undefined)
            .map((entry) => ctx.client.timeEntries.get({ workspaceId: ref.workspaceId, timeEntryId: entry.id })),
    );
    return timeEntriesBulkUpdate.body(current, items);
}

/** The fields the body carries from the current record because the caller left them out. */
function carried(body: unknown, given: unknown): string[] {
    if (Array.isArray(body)) {
        return body.flatMap((entry, index) =>
            carried(entry, Array.isArray(given) ? given[index] : undefined).map((key) => `[${index}].${key}`),
        );
    }
    if (!isRecord(body)) return [];
    return Object.keys(body).filter((key) => !isRecord(given) || !Object.hasOwn(given, key));
}

/**
 * The body an exact write sends. An operation the catalog marks `replacedBy` is a full-replace PUT: its body is built
 * by that update builder from the current record and the caller's fields (and, for projects, the Free-plan isPublic
 * rule), so nothing the caller leaves out is reset. Any other operation sends the caller's body unchanged.
 */
export async function exactBody(
    ctx: Context,
    replacedBy: string | undefined,
    ref: Ref,
    given: unknown,
): Promise<{ body: unknown; carried?: string[] }> {
    if (replacedBy === undefined || given === undefined) return { body: given };
    let body: unknown;
    if (replacedBy === "timeEntriesBulkUpdate") body = await bulkTimeEntries(ctx, ref, given);
    else {
        const build = builders[replacedBy];
        if (build === undefined) throw new Error(`invalid input: no update builder ${replacedBy} for this operation`);
        if (!isRecord(given)) throw new Error("invalid input: body must be an object");
        body = await build(ctx, ref, given);
    }
    return { body, carried: carried(body, given) };
}
