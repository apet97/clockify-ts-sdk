import { policy } from "@apet97/clockify115-sdk/behavior";
import { classifyWriteOutcome, clockifyErrorDetail } from "@apet97/clockify115-sdk/errors";
import { findAssignment } from "@apet97/clockify115-sdk/lookup";
import { defined, type ClockifyApi, type ClockifyRequestBody } from "@apet97/clockify115-sdk/requests";
import { resolveEntityRef } from "@apet97/clockify115-sdk/resolve";
import { recurringAssignmentUpdate } from "@apet97/clockify115-sdk/updates";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

import { DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE, zNumberLike, zPageSize } from "../arg-shapes.js";
import type { Context } from "../client.js";
import {
    checkedWrite,
    dispatchedWrite,
    defineGuardedTool,
    defineTool,
    createdRefs,
    type SuccessOptions,
    errorResult,
    replacedFields,
    successResult,
    unchangedSincePreview,
    writeReceipt,
} from "../result.js";
import { GuidedError } from "../workspace-diagnostics.js";

import { collectPagedList, pageWithMeta } from "./paging.js";
import { clarifyResult } from "./resolve-clarify.js";
import { resolveOneUser } from "./user-refs.js";
import { checkBounds } from "./worked-interval.js";

const PUBLICATION_SCAN_PAGES = policy.paging.toolPublish;
const PUBLISH_NOTICE = "Publishing this window includes all other drafts for the same user.";

function assignmentPublishScope(request: { start: string; end: string; userFilter: { ids: string[] } }) {
    return { userId: request.userFilter.ids[0], start: request.start, end: request.end };
}

const containsFilterSchema = z.enum(["CONTAINS", "DOES_NOT_CONTAIN", "CONTAINS_ONLY"]);
const membershipStatusSchema = z.enum(["PENDING", "ACTIVE", "DECLINED", "INACTIVE", "ALL"]);
const schedulingUserFilterSchema = z
    .object({
        contains: containsFilterSchema.optional(),
        ids: z.array(z.string()).optional(),
        sourceType: z.enum(["USER_GROUP"]).optional(),
        status: membershipStatusSchema.optional(),
        statuses: z.array(membershipStatusSchema).optional(),
    })
    .strict();
const schedulingUserGroupFilterSchema = z
    .object({
        contains: containsFilterSchema.optional(),
        ids: z.array(z.string()).optional(),
        status: membershipStatusSchema.optional(),
    })
    .strict();
const schedulingPublishExtraSchema = z
    .object({
        userFilter: schedulingUserFilterSchema.optional(),
        userGroupFilter: schedulingUserGroupFilterSchema.optional(),
        viewType: z.enum(["PROJECTS", "TEAM", "ALL"]).optional(),
    })
    .strict();
/** Without a sort, the pages of the list can repeat one assignment and leave out another (live-assignments-order.json rows 39 to 42). */
const STABLE_PAGES = { "sort-column": "ID" } as const;
const schedulingCapacityExtraSchema = z
    .object({
        statusFilter: z.enum(["PUBLISHED", "UNPUBLISHED", "ALL"]).optional(),
        userFilter: schedulingUserFilterSchema.optional(),
        userGroupFilter: schedulingUserGroupFilterSchema.optional(),
    })
    .strict();

type PublicationReach = { drafts: string; people?: string[] };

/**
 * Whose drafts a publication reaches. Clockify publishes everybody's when its filters find nobody: an unknown or an empty group
 * (live-plan-lists.json rows 69 to 82), or an unknown person with an unknown group (live-plan-forms.json rows 104 to 109). So each person
 * and group in a filter must be there. Beside a known person, an unknown group changes nothing (rows 98 to 103): refusing it is caution.
 */
async function publicationReach(
    ctx: Context, request: ClockifyApi.PublishAssignmentsRequest & { workspaceId: string },
): Promise<PublicationReach> {
    const { workspaceId, userFilter, userGroupFilter, search, notifyUsers } = request;
    const told = notifyUsers === true ? " notifyUsers tells them." : "";
    if (!userFilter && !userGroupFilter) {
        return search
            ? { drafts: `Those that the search finds. If it finds none, Clockify may publish the drafts of EVERYBODY in this period.${told}` }
            : { drafts: `The drafts of EVERYBODY in this period are published.${told}` };
    }
    const problems: string[] = [];
    for (const [name, filter] of Object.entries({ userFilter, userGroupFilter })) {
        if (filter && !filter.ids?.length) problems.push(`${name} names nobody`);
    }
    const users = await collectPagedList(
        (page) => ctx.client.users.list({ workspaceId, page, "page-size": 200, status: "ACTIVE", "include-roles": false }), { pageSize: 200 },
    );
    const active = new Set(users.map(({ id }) => id));
    const people = new Set<string>();
    for (const id of userFilter?.ids ?? []) {
        if (active.has(id)) people.add(id);
        else problems.push(`no active person has the ID ${id}`);
    }
    if (userGroupFilter?.ids?.length) {
        const groups = await collectPagedList((page) => ctx.client.userGroups.list({ workspaceId, page, "page-size": 200 }), { pageSize: 200 });
        for (const id of userGroupFilter.ids) {
            const group = groups.find((item) => item.id === id), members = (group?.userIds ?? []).filter((member) => active.has(member));
            if (!group) problems.push(`no group has the ID ${id}`);
            else if (members.length === 0) problems.push(`the group ${id} has no active member`);
            for (const member of members) people.add(member);
        }
    }
    if (problems.length > 0) {
        throw new GuidedError("invalid_request",
            `Nothing was changed: ${problems.join("; ")}. When its filters find nobody, Clockify would publish the drafts of everybody.`, {
                hint: "Look the people and groups up again and name only those that are there.", retryable: false,
            });
    }
    // Only IDs with these two values are recorded to reach exactly the named people, and for people also without a status
    // (live-assignment-filters.json rows 120 to 124). No row shows what happens when a search leaves nobody.
    const recorded = (filter: { status?: string }) => filter.status === "ALL" || (filter === userFilter && filter.status === undefined);
    const narrowed = search !== undefined || [userFilter, userGroupFilter].some((filter) => filter &&
        (filter.contains !== "CONTAINS" || !recorded(filter) || "statuses" in filter || "sourceType" in filter));
    return {
        drafts: narrowed
            ? `Not known: only IDs with contains CONTAINS and status ALL (for people also without a status), without a search, are recorded. If the filters leave nobody, Clockify may publish the drafts of EVERYBODY in this period.${told}`
            : `Those of the ${people.size} named people and group members in this period.${told}`,
        people: [...people].sort(),
    };
}

async function readPublication(
    ctx: Context,
    request: { workspaceId: string; start: string; end: string },
    ids: readonly string[],
): Promise<boolean | "unknown"> {
    if (ids.length === 0) return "unknown";
    try {
        const rows = await collectPagedList(
            (page) => ctx.client.scheduling.list({
                workspaceId: request.workspaceId,
                start: request.start,
                end: request.end,
                ...STABLE_PAGES,
                page,
                "page-size": MAX_PAGE_SIZE,
            }),
            { maxPages: PUBLICATION_SCAN_PAGES },
        );
        const observed = new Map(rows.map((row) => [row.id, "published" in row ? row.published : undefined]));
        if (ids.every((id) => observed.get(id) === true)) return true;
        if (ids.every((id) => observed.get(id) === false)) return false;
    } catch {
    }
    return "unknown";
}

/**
 * An update returns the fields that it leaves out to their defaults. The others are carried from the read, but no answer of Clockify has this
 * flag (omissions-scheduling-owner.json rows 17 to 19).
 */
const NON_WORKING_DAYS_RESET = {
    code: "value_not_carried",
    message: "An update without includeNonWorkingDays can reset it to false, and Clockify does not show its value. Pass true when the assignment covers non-working days.",
};

export function registerSchedulingTools(server: McpServer, ctx: Context): void {
    const listProjects = async (): Promise<
        Array<{ id: string; name: string; archived?: boolean }>
    > => {
        const rows = await collectPagedList<{ id?: string; name?: string; archived?: boolean }>(
            (page) =>
                ctx.client.projects.list({
                    workspaceId: ctx.workspaceId,
                    page,
                    "page-size": 200,
                }),
            { pageSize: 200 },
        );
        return rows.flatMap((r) => (r.id?.trim() ? [{
            id: r.id,
            name: r.name ?? "",
            ...(r.archived !== undefined ? { archived: r.archived } : {}),
        }] : []));
    };
    defineTool(
        server,
        "clockify_scheduling_assignments_list",
        {
            title: "List scheduling assignments",
            description:
                "List scheduling assignments in the workspace over a date range, with pagination and name filters. start and end are required.",
            inputSchema: {
                start: z
                    .string()
                    .describe(
                        "As yyyy-MM-ddThh:mm:ssZ.",
                    ),
                end: z
                    .string()
                    .describe(
                        "As yyyy-MM-ddThh:mm:ssZ.",
                    ),
                page: zNumberLike(z.number().int().min(1).default(1)).optional(),
                pageSize: zPageSize,
                name: z.string().optional(),
            },
            idempotent: true,
        },
        async (args) => {
            const { page = 1, pageSize = DEFAULT_PAGE_SIZE } = args;
            const req: ClockifyApi.ListSchedulingRequest = {
                workspaceId: ctx.workspaceId,
                start: args.start,
                end: args.end,
                ...STABLE_PAGES,
                page,
                "page-size": pageSize,
            };
            if (args.name) req.name = args.name;
            const { items, meta } = await pageWithMeta(ctx.client.scheduling.list(req), { workspaceId: ctx.workspaceId, page, pageSize });
            return successResult("clockify_scheduling_assignments_list", items, { ...meta });
        },
    );

    defineTool(
        server,
        "clockify_scheduling_assignments_list_per_project",
        {
            title: "List scheduling assignments per project",
            description:
                "Group assignment totals by project between required start and end. Supply projectId for one project or omit for all.",
            inputSchema: {
                projectId: z
                    .string()
                    .optional()
                    .describe(
                        "One project's totals.",
                    ),
                start: z
                    .string()
                    .describe(
                        "As yyyy-MM-ddThh:mm:ssZ.",
                    ),
                end: z
                    .string()
                    .describe(
                        "As yyyy-MM-ddThh:mm:ssZ.",
                    ),
                page: zNumberLike(z.number().int().min(1).default(1)).optional(),
                pageSize: zPageSize,
            },
            idempotent: true,
        },
        async (args) => {
            if (args.projectId) {
                const one = await ctx.client.scheduling.listOnProject({
                    workspaceId: ctx.workspaceId,
                    projectId: args.projectId,
                    start: args.start,
                    end: args.end,
                });
                return successResult("clockify_scheduling_assignments_list_per_project", one, {
                    workspaceId: ctx.workspaceId,
                    projectId: args.projectId,
                });
            }
            const { page = 1, pageSize = DEFAULT_PAGE_SIZE } = args;
            const req: ClockifyApi.ListPerProjectSchedulingRequest = { workspaceId: ctx.workspaceId, start: args.start, end: args.end, page, pageSize };
            const { items, meta } = await pageWithMeta(ctx.client.scheduling.listPerProject(req), { workspaceId: ctx.workspaceId, page, pageSize });
            return successResult("clockify_scheduling_assignments_list_per_project", items, { ...meta });
        },
    );

    defineGuardedTool(
        server,
        ctx,
        "clockify_scheduling_assignments_create",
        {
            title: "Create a scheduling assignment",
            description:
                "Create a scheduling assignment. Defaults to draft (published:false) to avoid notifying other users.",
            inputSchema: {
                userId: z.string().min(1),
                projectId: z.string().min(1),
                start: z.string().min(1).describe("start and end need a time and zone."),
                end: z.string().min(1),
                hoursPerDay: zNumberLike(z.number()),
                taskId: z.string().optional(),
                note: z.string().optional(),
                billable: z.boolean().optional(),
                includeNonWorkingDays: z.boolean().optional(),
                published: z.boolean().optional(),
            },
        },
        {
            preview: async (args) => {
                checkBounds(args);
                const u = await resolveOneUser(ctx, "clockify_scheduling_assignments_create", "schedule", args.userId);
                if (!u.ok) return u.result;
                const p = await resolveEntityRef(
                    { id: args.projectId },
                    { noun: "project", verb: "schedule against", list: listProjects },
                );
                if (!p.ok)
                    return clarifyResult(
                        "clockify_scheduling_assignments_create",
                        "projectId",
                        "project",
                        p.clarify,
                    );
                const body: ClockifyRequestBody<ClockifyApi.CreateRecurringSchedulingRequest> = {
                    userId: u.userId,
                    projectId: p.id,
                    hoursPerDay: args.hoursPerDay,
                    start: args.start,
                    end: args.end,
                };
                if (args.taskId) body.taskId = args.taskId;
                if (args.note) body.note = args.note;
                if (args.billable !== undefined) body.billable = args.billable;
                if (args.includeNonWorkingDays !== undefined)
                    body.includeNonWorkingDays = args.includeNonWorkingDays;
                const createRequest: ClockifyApi.CreateRecurringSchedulingRequest = {
                    workspaceId: ctx.workspaceId,
                    body,
                };
                const publishRequest =
                    args.published === true
                        ? ({
                              workspaceId: ctx.workspaceId,
                              start: args.start,
                              end: args.end,
                              userFilter: { contains: "CONTAINS", ids: [u.userId] },
                          } satisfies ClockifyApi.PublishSchedulingRequest)
                        : undefined;
                // A publication for somebody who is not there would publish the drafts of everybody.
                if (publishRequest) await publicationReach(ctx, publishRequest);
                return {
                    action: "create",
                    entity: "scheduling_assignment",
                    createRequest,
                    ...(publishRequest ? {
                        publishRequest,
                        publishScope: assignmentPublishScope(publishRequest),
                        publishNotice: PUBLISH_NOTICE,
                    } : {}),
                };
            },
            execute: async (preview) => {
                const created = await dispatchedWrite(() => ctx.client.scheduling.createRecurring(preview.createRequest));
                const refs = createdRefs("scheduling_assignment", created);
                const receipt: SuccessOptions = { entity: "scheduling_assignment", changed: { created: refs } };
                let published: boolean | "unknown" = false;
                const publish = preview.publishRequest;
                if (publish) {
                    try {
                        await dispatchedWrite(() => ctx.client.scheduling.publish(publish));
                        published = true;
                    } catch (err) {
                        const rejected = classifyWriteOutcome(err) === "definitely-failed";
                        published = rejected ? false : await readPublication(ctx, publish, refs.map((ref) => ref.id));
                        const detail = clockifyErrorDetail(err);
                        if (published === false) {
                            receipt.warnings = [{
                                code: "publish_failed",
                                message: `Assignment created. It remains an unpublished draft. Publish response: ${detail}`,
                            }];
                            receipt.next = [{
                                tool: "clockify_scheduling_publish",
                                args: { start: publish.start, end: publish.end, extra: { userFilter: publish.userFilter } },
                                reason: "Review the range preview before publishing.",
                            }];
                        } else if (published === "unknown") {
                            receipt.warnings = [{
                                code: "publish_unconfirmed",
                                message: `Assignment created. Publication could not be verified: ${detail}`,
                            }];
                            receipt.next = [{
                                tool: "clockify_scheduling_assignments_list",
                                args: { start: publish.start, end: publish.end },
                                reason: "Verify the created IDs. If the listing omits publication state, check the schedule in Clockify before another publish.",
                            }];
                        }
                    }
                    receipt.warnings = [...(receipt.warnings ?? []), { code: "publish_scope", message: PUBLISH_NOTICE }];
                }
                // Clockify answered the create before the publish, so its answer still calls each assignment a draft.
                const assignments = published === true ? created.map((assignment) => ({ ...assignment, published })) : created;
                return successResult("clockify_scheduling_assignments_create", assignments, {
                    workspaceId: preview.createRequest.workspaceId, published,
                    ...(publish && { publishScope: assignmentPublishScope(publish) }),
                }, receipt);
            },
        },
    );

    defineGuardedTool(
        server,
        ctx,
        "clockify_scheduling_assignments_update",
        {
            title: "Update a scheduling assignment",
            description:
                "Edit a scheduling assignment's date range, hours, task, billable flag, or note by ID. " +
                "start and end are required, and seriesUpdateOption scopes the edit across a series. " +
                "It cannot reassign the user or project; recreate the assignment to move it.",
            inputSchema: {
                assignmentId: z.string().min(1),
                start: z
                    .string()
                    .min(1)
                    .describe(
                        "New range start, ISO-8601 datetime (yyyy-MM-ddThh:mm:ssZ). Required.",
                    ),
                end: z
                    .string()
                    .min(1)
                    .describe("New range end, ISO-8601 datetime (yyyy-MM-ddThh:mm:ssZ). Required."),
                hoursPerDay: zNumberLike(z.number()).optional(),
                taskId: z.string().optional(),
                note: z.string().optional(),
                billable: z.boolean().optional(),
                includeNonWorkingDays: z.boolean().optional().describe("Left out, it can be reset to false."),
                seriesUpdateOption: z
                    .enum(["THIS_ONE", "THIS_AND_FOLLOWING", "ALL"])
                    .optional()
                    .describe(
                        "Which occurrences of a recurring series to apply the edit to. Defaults to this assignment only.",
                    ),
                userId: z
                    .string()
                    .optional()
                    .describe(
                        "Refused: recreate the assignment.",
                    ),
                projectId: z
                    .string()
                    .optional()
                    .describe(
                        "Refused: recreate the assignment.",
                    ),
            },
            idempotent: true,
        },
        {
            preview: async (args) => {
                if (args.userId !== undefined || args.projectId !== undefined) {
                    return errorResult(
                        "clockify_scheduling_assignments_update",
                        new Error(
                            "The scheduling-assignment edit route cannot reassign the user or project, so you must not " +
                                "pass userId/projectId here; delete and recreate the assignment to move it.",
                        ),
                        {
                            hint: "Drop userId/projectId from the update, or delete the assignment and create a new one under the target user/project.",
                            tool: "clockify_scheduling_assignments_create",
                            retryable: false,
                        },
                    );
                }
                // Clockify has no read by ID: the assignment is found in the list of a window. One that moves away from its
                // present dates is not in the new window, so the year on each side is searched too. Clockify answers a
                // window of four years (reads-role-admin-paging.json).
                let target = { workspaceId: ctx.workspaceId, assignmentId: args.assignmentId, start: args.start, end: args.end };
                let current = await findAssignment(ctx.client, target);
                if (current === undefined && Number.isFinite(Date.parse(args.start)) && Number.isFinite(Date.parse(args.end))) {
                    const yearFrom = (instant: string, years: number) => new Date(Date.parse(instant) + years * 366 * 86_400_000).toISOString();
                    target = { ...target, start: yearFrom(args.start, -1), end: yearFrom(args.end, 1) };
                    current = await findAssignment(ctx.client, target);
                }
                if (current === undefined) {
                    return errorResult(
                        "clockify_scheduling_assignments_update",
                        new Error(
                            `Scheduling assignment ${args.assignmentId} was not found between ${target.start} and ${target.end}.`,
                        ),
                        {
                            hint: "List the assignments of its present dates to check the ID.",
                            tool: "clockify_scheduling_assignments_list",
                            retryable: false,
                        },
                    );
                }
                // The PATCH resets hoursPerDay and billable and clears note, taskId and startTime when they are left
                // out (scheduling.updateRecurring clears claims), so the builder carries them from the read.
                const patch = {
                    start: args.start,
                    end: args.end,
                    hoursPerDay: args.hoursPerDay,
                    taskId: args.taskId === "" ? undefined : args.taskId,
                    note: args.note,
                    billable: args.billable,
                    includeNonWorkingDays: args.includeNonWorkingDays,
                    seriesUpdateOption: args.seriesUpdateOption,
                };
                const body: ClockifyRequestBody<ClockifyApi.UpdateRecurringSchedulingRequest> = recurringAssignmentUpdate.body(current, patch);
                return {
                    action: "update",
                    entity: "scheduling_assignment",
                    id: args.assignmentId,
                    target,
                    patch,
                    baseline: replacedFields(recurringAssignmentUpdate.body, current, patch),
                    warnings: args.includeNonWorkingDays === undefined ? [NON_WORKING_DAYS_RESET] : [],
                    request: {
                        workspaceId: ctx.workspaceId,
                        assignmentId: args.assignmentId,
                        body,
                    } satisfies ClockifyApi.UpdateRecurringSchedulingRequest,
                };
            },
            execute: async (preview) => {
                const updated = await checkedWrite(
                    () => unchangedSincePreview("scheduling assignment", preview.id, preview.baseline, async () => {
                        const now = await findAssignment(ctx.client, preview.target);
                        return now === undefined ? undefined : replacedFields(recurringAssignmentUpdate.body, now, preview.patch);
                    }),
                    () => ctx.client.scheduling.updateRecurring(preview.request),
                );
                return successResult(
                    "clockify_scheduling_assignments_update",
                    updated,
                    {
                        workspaceId: preview.request.workspaceId,
                        assignmentId: preview.id,
                    },
                    writeReceipt("updated", "scheduling_assignment", preview.id, { warnings: preview.warnings }),
                );
            },
        },
    );

    defineGuardedTool(
        server,
        ctx,
        "clockify_scheduling_assignments_delete",
        {
            title: "Delete a scheduling assignment",
            description:
                "Permanently delete a scheduling assignment. seriesUpdateOption scopes the deletion across a recurring series.",
            inputSchema: {
                assignmentId: z.string().min(1),
                seriesUpdateOption: z
                    .enum(["THIS_ONE", "THIS_AND_FOLLOWING", "ALL"])
                    .optional()
                    .describe(
                        "Which occurrences of a recurring series to delete. Defaults to this assignment only.",
                    ),
            },
        },
        {
            preview: (args) => ({
                action: "delete",
                entity: "scheduling_assignment",
                id: args.assignmentId,
                request: {
                    workspaceId: ctx.workspaceId,
                    assignmentId: args.assignmentId,
                    ...(args.seriesUpdateOption
                        ? { seriesUpdateOption: args.seriesUpdateOption }
                        : {}),
                } satisfies ClockifyApi.DeleteRecurringSchedulingRequest,
            }),
            execute: async (preview) => {
                await dispatchedWrite(() => ctx.client.scheduling.deleteRecurring(preview.request));
                return successResult(
                    "clockify_scheduling_assignments_delete",
                    { deleted: true, assignmentId: preview.id },
                    { workspaceId: preview.request.workspaceId, assignmentId: preview.id },
                    writeReceipt("deleted", "scheduling_assignment", preview.id),
                );
            },
        },
    );

    defineGuardedTool(
        server,
        ctx,
        "clockify_scheduling_copy",
        {
            title: "Copy a scheduling assignment",
            description:
                "Copy the occurrence or series to a user resolved before preview. Leaves source project, dates and hours unchanged.",
            inputSchema: {
                assignmentId: z.string().min(1).describe("Source scheduling assignment ID."),
                userId: z
                    .string()
                    .min(1)
                    .describe("Target workspace user ID, exact name, or `me`."),
                seriesUpdateOption: z
                    .enum(["THIS_ONE", "THIS_AND_FOLLOWING", "ALL"])
                    .describe("Occurrence or recurring-series scope to copy."),
            },
        },
        {
            preview: async (args) => {
                const user = await resolveOneUser(ctx, "clockify_scheduling_copy", "copy a schedule to", args.userId);
                if (!user.ok) return user.result;
                const request = {
                    workspaceId: ctx.workspaceId,
                    assignmentId: args.assignmentId,
                    userId: user.userId,
                    seriesUpdateOption: args.seriesUpdateOption,
                } satisfies ClockifyApi.CopySchedulingRequest;
                return {
                    action: "copy",
                    entity: "scheduling_assignment",
                    assignmentId: args.assignmentId,
                    userId: user.userId,
                    seriesUpdateOption: args.seriesUpdateOption,
                    request,
                };
            },
            execute: async (preview) => {
                const created = await dispatchedWrite(() => ctx.client.scheduling.copy(preview.request));
                return successResult(
                    "clockify_scheduling_copy",
                    created,
                    {
                        workspaceId: preview.request.workspaceId,
                        assignmentId: preview.assignmentId,
                        userId: preview.userId,
                        seriesUpdateOption: preview.seriesUpdateOption,
                    },
                    created.length === 0
                        ? {
                              warnings: [
                                  {
                                      code: "scheduling_copy_empty_result",
                                      message:
                                          "Clockify returned no copied scheduling assignments. Verify the target schedule before retrying.",
                                  },
                              ],
                          }
                        : { entity: "scheduling_assignment", changed: { created: createdRefs("scheduling_assignment", created) } },
                );
            },
        },
    );

    defineGuardedTool(
        server,
        ctx,
        "clockify_scheduling_publish",
        {
            title: "Publish scheduling assignments",
            description:
                "Publish draft scheduling assignments in a date range: everybody's, unless a filter finds someone.",
            inputSchema: {
                start: z.string().min(1).describe("start and end need a time and zone."),
                end: z.string().min(1),
                notifyUsers: z.boolean().optional(),
                search: z.string().optional(),
                extra: schedulingPublishExtraSchema.optional(),
            },
        },
        {
            preview: async (args) => {
                checkBounds(args);
                const { extra, ...fields } = args;
                const request = defined({
                    ...extra,
                    ...fields,
                    workspaceId: ctx.workspaceId,
                }) satisfies ClockifyApi.PublishSchedulingRequest;
                return { action: "publish", entity: "scheduling_assignment", request, reach: await publicationReach(ctx, request) };
            },
            execute: async ({ request, reach }) => {
                await checkedWrite(
                    () => unchangedSincePreview("reach of the publication from", `${request.start} to ${request.end}`, reach, () => publicationReach(ctx, request)),
                    () => ctx.client.scheduling.publish(request),
                );
                return successResult(
                    "clockify_scheduling_publish",
                    {
                        published: true,
                        start: request.start,
                        end: request.end,
                    },
                    { workspaceId: request.workspaceId },
                    { entity: "scheduling_assignment" },
                );
            },
        },
    );

    defineTool(
        server,
        "clockify_scheduling_capacity",
        {
            title: "Scheduling user capacity",
            description:
                "List each user's scheduled capacity totals across a date range, filtered by user, group, or status.",
            inputSchema: {
                start: z.string().min(1).describe("start and end need a time and zone."),
                end: z.string().min(1),
                search: z.string().optional(),
                page: zNumberLike(z.number().int().min(1).default(1)).optional(),
                pageSize: zPageSize,
                extra: schedulingCapacityExtraSchema.optional(),
            },
            idempotent: true,
        },
        async (args) => {
            const { extra, page = 1, pageSize = DEFAULT_PAGE_SIZE, ...fields } = args;
            const request = defined({
                ...extra,
                ...fields,
                page,
                pageSize,
                workspaceId: ctx.workspaceId,
            }) satisfies ClockifyApi.GetUsersCapacityFilteredSchedulingRequest;
            const { items, meta } = await pageWithMeta(ctx.client.scheduling.getUsersCapacityFiltered(request), { workspaceId: ctx.workspaceId, page, pageSize });
            return successResult("clockify_scheduling_capacity", items, { ...meta }, { entity: "scheduling" });
        },
    );
}
