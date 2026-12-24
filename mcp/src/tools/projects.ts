import { toMinor } from "@apet97/clockify115-sdk/money";
import { defined, type ClockifyApi, type ClockifyRequestBody } from "@apet97/clockify115-sdk/requests";
import { resolveGroupRefs, resolveUserRef } from "@apet97/clockify115-sdk/resolve";
import { projectEstimateBody, projectMembershipsBody, projectUpdate } from "@apet97/clockify115-sdk/updates";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

import { DEFAULT_PAGE_SIZE, rateInput, ratePreview, rateStart, zNumberLike, zPageSize } from "../arg-shapes.js";
import type { Context } from "../client.js";
import { checkedWrite, dispatchedWrite, deleteAfterUpdateError, defineGuardedTool, defineTool, entityId, InvalidToolArguments, replacedFields, replacingWrite, successResult, unchangedSincePreview, writeReceipt } from "../result.js";
import { workspacePlan } from "../workspace-diagnostics.js";

import { membershipOf, withoutMemberRates } from "./member-rates.js";
import { pageWithMeta } from "./paging.js";
import { clarifyResult } from "./resolve-clarify.js";
import { listGroupRefs, userRefHelpers } from "./user-refs.js";
import { resolveClientId, resolveProjectId } from "./workflows/resolve.js";

const PROJECT_NAME_SCHEMA = z.string().min(2).max(250);
const PROJECT_COLOR_SCHEMA = z.string().regex(/^#[0-9A-Fa-f]{6}$/);
const PROJECT_NOTE_SCHEMA = z.string().max(16_384);
const PROJECT_MEMBERSHIP_RATE_SCHEMA = z
    .object({
        amount: zNumberLike(z.number().int()).describe("Integer minor-unit rate amount."),
        since: z.string().min(1).optional().describe("Effective-from date or timestamp."),
    })
    .strict();
const PROJECT_MEMBERSHIP_SCHEMA = z
    .object({
        userId: z.string().min(1).describe("Workspace user ID, exact name, or `me`."),
        hourlyRate: PROJECT_MEMBERSHIP_RATE_SCHEMA.optional(),
        costRate: PROJECT_MEMBERSHIP_RATE_SCHEMA.optional(),
    })
    .strict();
const PROJECT_MEMBERSHIP_GROUPS_SCHEMA = z
    .object({
        contains: z.enum(["CONTAINS", "DOES_NOT_CONTAIN"]).optional(),
        ids: z.array(z.string().min(1)).optional().describe("User-group IDs or exact names."),
        status: z.enum(["ALL", "ACTIVE", "INACTIVE"]).optional(),
    })
    .strict();

export const projectAsRead: (record: unknown, given?: Parameters<typeof projectUpdate.body>[1]) => ReturnType<typeof projectUpdate.body> = (record, given) =>
    projectUpdate.body(record, { ...given, name: (record as { name?: string } | null)?.name });

function membersOf(project: unknown): unknown[] {
    const memberships = (project as { memberships?: unknown } | null)?.memberships;
    if (!Array.isArray(memberships)) return [];
    const key = (member: unknown) => {
        const userId = (member as { userId?: unknown } | null)?.userId;
        return typeof userId === "string" ? userId : "";
    };
    return [...(memberships as unknown[])].sort((a, b) => key(a).localeCompare(key(b)));
}

function estimatesOf(project: unknown, body: { budgetEstimate?: unknown; timeEstimate?: unknown }): Record<string, unknown> {
    const held = (project ?? {}) as { budgetEstimate?: unknown; timeEstimate?: unknown };
    return {
        ...(body.budgetEstimate !== undefined && { budgetEstimate: held.budgetEstimate ?? null }),
        ...(body.timeEstimate !== undefined && { timeEstimate: held.timeEstimate ?? null }),
    };
}

export function registerProjectsTools(server: McpServer, ctx: Context): void {
    const { listUsers, meUserId } = userRefHelpers(ctx);
    const listGroups = () => listGroupRefs(ctx);
    defineTool(
        server,
        "clockify_projects_list",
        {
            title: "List projects",
            description: "List projects.",
            inputSchema: {
                page: zNumberLike(z.number().int().min(1).default(1)).optional(),
                pageSize: zPageSize,
                name: z.string().optional(),
                archived: z.boolean().optional(),
                clientId: z.string().optional().describe("ID or name."),
            },
            idempotent: true,
        },
        async (args) => {
            const page = args.page ?? 1;
            const pageSize = args.pageSize ?? DEFAULT_PAGE_SIZE;
            const req: ClockifyApi.ListProjectsRequest = {
                workspaceId: ctx.workspaceId,
                page,
                "page-size": pageSize,
            };
            if (args.name) req.name = args.name;
            if (args.archived !== undefined) req.archived = args.archived;
            if (args.clientId) req.clients = [await resolveClientId(ctx, args.clientId)];
            const { items: projects, meta } = await pageWithMeta(ctx.client.projects.list(req), {
                workspaceId: ctx.workspaceId,
                page,
                pageSize,
            });
            const { data, note } = withoutMemberRates(projects);
            return successResult("clockify_projects_list", data, { ...meta, ...note });
        },
        "Lower pageSize or narrow filters; verify the workspace ID.",
    );

    defineTool(
        server,
        "clockify_projects_create",
        {
            title: "Create a project",
            description: "Create a project.",
            inputSchema: {
                name: PROJECT_NAME_SCHEMA,
                clientId: z.string().min(1).optional().describe("ID or name."),
                color: PROJECT_COLOR_SCHEMA.optional(),
                billable: z.boolean().optional(),
                isPublic: z.boolean().optional(),
                note: PROJECT_NOTE_SCHEMA.optional(),
            },
        },
        async (args) => {
            if (args.clientId) args.clientId = await resolveClientId(ctx, args.clientId);
            const req: ClockifyApi.CreateProjectRequest = {
                workspaceId: ctx.workspaceId,
                body: defined(args),
            };
            const project = await dispatchedWrite(() => ctx.client.projects.create(req));
            const projectId = entityId(project);
            return successResult(
                "clockify_projects_create",
                project,
                undefined,
                writeReceipt(
                    "created",
                    "project",
                    { id: projectId, name: args.name },
                    {
                        next: [
                            {
                                tool: "clockify_tasks_create",
                                ...(projectId ? { args: { projectId } } : {}),
                                reason: "Add a task under the new project.",
                            },
                        ],
                    },
                ),
            );
        },
        "Reuse an existing client ID or check for an existing project with this name.",
    );

    defineTool(
        server,
        "clockify_projects_get",
        {
            title: "Get a project",
            description: "Fetch one project by ID.",
            inputSchema: { projectId: z.string().min(1) },
            idempotent: true,
        },
        async (args) => {
            const project = await ctx.client.projects.get({
                workspaceId: ctx.workspaceId,
                projectId: args.projectId,
            });
            const { data: [data], note } = withoutMemberRates([project]);
            return successResult("clockify_projects_get", data, { workspaceId: ctx.workspaceId, projectId: args.projectId, ...note });
        },
    );

    defineTool(
        server,
        "clockify_projects_memberships_list",
        {
            title: "List project memberships",
            description:
                "List the people (memberships) and the user groups that have access to one project. Read it before you change project access.",
            inputSchema: { projectId: z.string().min(1) },
            idempotent: true,
        },
        async (args) => {
            const request = {
                workspaceId: ctx.workspaceId,
                projectId: args.projectId,
            } satisfies ClockifyApi.GetProjectsRequest;
            const project = await ctx.client.projects.get(request);
            const listed = project.memberships ?? [];
            // Clockify lists a group among the people, with the ID of the group as userId (live-project-writes.json rows 79 and 80).
            const groups = listed.length > 0 ? await listGroups().catch(() => undefined) : [];
            const userGroups = (groups ?? []).filter(({ id }) => listed.some(({ userId }) => userId === id));
            const memberships = listed.filter(({ userId }) => !userGroups.some(({ id }) => id === userId));
            return successResult(
                "clockify_projects_memberships_list",
                {
                    projectId: args.projectId,
                    memberships,
                    userGroups,
                },
                {
                    workspaceId: ctx.workspaceId,
                    projectId: args.projectId,
                    count: memberships.length,
                },
                groups ? {} : { warnings: [{ code: "user_groups_unknown", message: "The user groups could not be read. A userId in memberships can be the ID of a user group." }] },
            );
        },
    );

    defineGuardedTool(
        server,
        ctx,
        "clockify_projects_memberships_update",
        {
            title: "Update project memberships",
            description:
                "Replace project memberships with verified users and groups. Omitted users and groups lose access, so send the present members too. The preview names who is removed. Use integer minor units for rates.",
            inputSchema: {
                projectId: z.string().min(1),
                memberships: z.array(PROJECT_MEMBERSHIP_SCHEMA).min(1),
                userGroups: PROJECT_MEMBERSHIP_GROUPS_SCHEMA.optional(),
            },
        },
        {
            preview: async (args) => {
                let listedUsers: Awaited<ReturnType<typeof listUsers>> | undefined;
                const listUsersOnce = async (): ReturnType<typeof listUsers> =>
                    (listedUsers ??= await listUsers());
                let listedGroups: ReturnType<typeof listGroups> | undefined;
                const listGroupsOnce = () => (listedGroups ??= listGroups());
                const currentUserId = await meUserId(args.memberships.map((membership) => membership.userId));
                const seenUserIds = new Set<string>();
                const started = async (rate: { amount: number; since?: string | undefined } | undefined) =>
                    rate && { amount: rate.amount, ...(rate.since ? { since: await rateStart(ctx, rate.since) } : {}) };
                const resolvedMemberships: ClockifyApi.UserIdWithRatesRequest[] = [];
                for (const [index, membership] of args.memberships.entries()) {
                    const user = await resolveUserRef(
                        { id: membership.userId },
                        {
                            verb: "update project memberships for",
                            meUserId: currentUserId,
                            listUsers: listUsersOnce,
                            trustIds: false,
                        },
                    );
                    if (!user.ok) {
                        const group = (await listGroupsOnce().catch(() => [])).find(({ id }) => id === membership.userId.trim());
                        if (group) {
                            throw new InvalidToolArguments(`memberships.${index}.userId ${group.id} is the user group ${group.name}. Give it in userGroups.ids instead.`);
                        }
                        return clarifyResult(
                            "clockify_projects_memberships_update",
                            `memberships.${index}.userId`,
                            "user",
                            user.clarify,
                        );
                    }
                    if (seenUserIds.has(user.userId)) {
                        throw new TypeError(
                            `invalid memberships: duplicate resolved userId ${user.userId}`,
                        );
                    }
                    seenUserIds.add(user.userId);
                    resolvedMemberships.push(defined({
                        ...membership,
                        userId: user.userId,
                        hourlyRate: await started(membership.hourlyRate),
                        costRate: await started(membership.costRate),
                    }));
                }

                let resolvedUserGroups: ClockifyApi.ProjectsUserGroupIdsSchema | undefined;
                if (args.userGroups !== undefined) {
                    let groupIds = args.userGroups.ids;
                    if (groupIds !== undefined) {
                        const groups = await resolveGroupRefs(groupIds, {
                            verb: "update project memberships for",
                            listGroups: listGroupsOnce,
                        });
                        if (!groups.ok) {
                            return clarifyResult(
                                "clockify_projects_memberships_update",
                                "userGroups.ids",
                                "group",
                                groups.clarify,
                            );
                        }
                        groupIds = groups.groupIds;
                    }
                    resolvedUserGroups = defined({ ...args.userGroups, ids: groupIds });
                }

                const current = await ctx.client.projects.get({ workspaceId: ctx.workspaceId, projectId: args.projectId });
                // The tool replaces the member set as documented; a membership sent without a rate would have
                // that project rate cleared, so each stored rate is carried.
                const request = {
                    workspaceId: ctx.workspaceId,
                    projectId: args.projectId,
                    memberships: projectMembershipsBody(current, { memberships: resolvedMemberships }, { replace: true }).memberships,
                    ...(resolvedUserGroups !== undefined
                        ? { userGroups: resolvedUserGroups }
                        : {}),
                } satisfies ClockifyApi.UpdateMembershipsProjectsRequest;
                const keptGroups = resolvedUserGroups?.contains === "DOES_NOT_CONTAIN" ? [] : resolvedUserGroups?.ids ?? [];
                const listed = new Set([...request.memberships.map((membership) => membership.userId), ...keptGroups]);
                const left = projectMembershipsBody(current, { memberships: [] }).memberships.map(({ userId }) => userId).filter((userId) => !listed.has(userId));
                const people = left.length > 0 ? await listUsersOnce().catch(() => []) : [];
                const strangers = left.some((userId) => !people.some((person) => person.id === userId));
                const groups = strangers ? await listGroupsOnce().catch(() => []) : [];
                const removed = left.map((userId) => {
                    const group = groups.find(({ id }) => id === userId);
                    return group ? { groupId: userId, name: group.name } : { userId, name: people.find((person) => person.id === userId)?.name };
                });
                const names = removed.map((one) => "groupId" in one ? `the user group ${one.name}` : one.name ?? one.userId);
                return {
                    action: "update_memberships", entity: "project", request, baseline: membersOf(current),
                    ...(removed.length > 0 && {
                        removed,
                        warning: `The list replaces the members of the project. ${names.join(", ")} will lose it.`,
                    }),
                };
            },
            execute: async (preview) => {
                const project = await checkedWrite(
                    () => unchangedSincePreview("project", preview.request.projectId, preview.baseline, async () =>
                        membersOf(await ctx.client.projects.get({ workspaceId: preview.request.workspaceId, projectId: preview.request.projectId }))),
                    () => ctx.client.projects.updateMemberships(preview.request),
                );
                return successResult(
                    "clockify_projects_memberships_update",
                    project,
                    {
                        workspaceId: preview.request.workspaceId,
                        projectId: preview.request.projectId,
                        membershipCount: preview.request.memberships.length,
                        groupIdCount: preview.request.userGroups?.ids?.length ?? 0,
                    },
                    writeReceipt("updated", "project", preview.request.projectId, {
                        next: [
                            {
                                tool: "clockify_projects_memberships_list",
                                args: { projectId: preview.request.projectId },
                                reason: "Read back the project membership projection after the update.",
                            },
                        ],
                    }),
                );
            },
        },
    );

    defineTool(
        server,
        "clockify_projects_update",
        {
            title: "Update a project",
            description:
                "Update a project.", // each word counts twice in the budget of the search (its other words: discovery.ts)
            inputSchema: {
                projectId: z.string().min(1),
                name: PROJECT_NAME_SCHEMA.optional(),
                clientId: z.string().min(1).optional(), // also a name; the budget of the search has no room for the words
                color: PROJECT_COLOR_SCHEMA.optional(),
                billable: z.boolean().optional(),
                isPublic: z.boolean().optional(),
                archived: z.boolean().optional(),
                note: PROJECT_NOTE_SCHEMA.optional(),
                hourlyRate: zNumberLike(z.number().refine((rate) => rate >= 0, "not negative")).optional()
                    .describe("Major units. Reprices entries from today (UTC) on, also invoiced"),
            },
            idempotent: true,
        },
        async (args) => {
            if (args.clientId) args.clientId = await resolveClientId(ctx, args.clientId);
            const { projectId, hourlyRate, ...fields } = args;
            const patch = { ...fields, ...(hourlyRate !== undefined && { hourlyRate: { amount: toMinor(hourlyRate, "major") } }) };
            if (Object.values(patch).every((value) => value === undefined)) {
                throw new Error("at least one project update field is required");
            }
            const target = { workspaceId: ctx.workspaceId, projectId };
            let wasPrivate = false;
            const updated = await replacingWrite(
                async () => {
                    const current = await ctx.client.projects.get(target);
                    wasPrivate = current.public === false;
                    return projectUpdate.body(current, patch, { plan: await workspacePlan(ctx.workspaceAccess, ctx.workspaceId) });
                },
                (body) => ctx.client.projects.update({ ...target, body }),
            );
            const warnings = [];
            if (wasPrivate && updated.public === true && patch.isPublic === undefined) {
                warnings.push({ code: "project_made_public", message: "The project was private and is public now, because the Free plan has no private projects." });
            }
            // live-rates-on-entries.json rows 44 to 49: a project rate without `since` counts from the last midnight in UTC.
            if (hourlyRate !== undefined) {
                warnings.push({ code: "entries_repriced", message: "Existing entries that use the project rate and start today (UTC) or later have the new rate now, also invoiced ones. Earlier entries keep their rate." });
            }
            const { data: [data], note } = withoutMemberRates([updated]);
            return successResult(
                "clockify_projects_update",
                data,
                { workspaceId: ctx.workspaceId, projectId, ...note },
                writeReceipt("updated", "project", projectId, warnings.length > 0 ? { warnings } : {}),
            );
        },
    );

    defineGuardedTool(
        server,
        ctx,
        "clockify_projects_delete",
        {
            title: "Delete a project",
            description:
                "Permanently delete one project by ID.",
            inputSchema: { projectId: z.string().min(1) },
        },
        {
            preview: async (args) => {
                const deleteRequest = {
                    workspaceId: ctx.workspaceId,
                    projectId: args.projectId,
                };
                const current = await ctx.client.projects.get(deleteRequest);
                if (typeof current.name !== "string" || current.name.length === 0) {
                    throw new TypeError(
                        "Cannot archive project before delete: the project has no name to carry through the replace-PUT.",
                    );
                }
                const archiveRequest: ClockifyApi.UpdateProjectsRequest = {
                    ...deleteRequest,
                    ...projectUpdate.body(current, { name: current.name, archived: true },
                        { plan: await workspacePlan(ctx.workspaceAccess, ctx.workspaceId) }),
                };
                return {
                    action: "delete",
                    entity: "project",
                    id: args.projectId,
                    archiveRequest,
                    deleteRequest,
                    baseline: replacedFields(projectAsRead, current, { archived: true }),
                };
            },
            execute: async (preview) => {
                await checkedWrite(
                    () => unchangedSincePreview("project", preview.id, preview.baseline, async () =>
                        replacedFields(projectAsRead, await ctx.client.projects.get(preview.deleteRequest), { archived: true })),
                    () => ctx.client.projects.update(preview.archiveRequest),
                );
                try {
                    await dispatchedWrite(() => ctx.client.projects.delete(preview.deleteRequest));
                } catch (err) {
                    return deleteAfterUpdateError("clockify_projects_delete", err, {
                        type: "project", id: preview.id, state: "archived",
                    }, { tool: "clockify_projects_get", args: { projectId: preview.id } });
                }
                return successResult(
                    "clockify_projects_delete",
                    { deleted: true, projectId: preview.id },
                    { workspaceId: preview.deleteRequest.workspaceId, projectId: preview.id },
                    writeReceipt("deleted", "project", preview.id, {
                        next: [
                            {
                                tool: "clockify_projects_list",
                                reason: "Verify the project no longer appears.",
                            },
                        ],
                    }),
                );
            },
        },
    );

    defineGuardedTool(
        server,
        ctx,
        "clockify_projects_set_member_rate",
        {
            title: "Set a project member's rate",
            description:
                "Set an existing project member's hourly or cost rate in MAJOR units (75 = $75.00), stored as integer minor units.",
            inputSchema: {
                projectId: z.string().min(1),
                userId: z.string().min(1),
                ...rateInput,
                // live-rates-on-entries.json rows 48 to 90. The same is not measured for a task or a member of the workspace.
                since: rateInput.since.describe("Date or timestamp, not in the future. Existing entries from then on change too, also invoiced ones. Default: today (UTC)."),
            },
            idempotent: true,
        },
        {
            preview: (args) =>
                ratePreview(ctx, args, { workspaceId: ctx.workspaceId, projectId: args.projectId, userId: args.userId }),
            execute: async (preview) => {
                const updated =
                    preview.rateKind === "COST"
                        ? await dispatchedWrite(() => ctx.client.projects.updateUserCostRate(
                              preview.request satisfies ClockifyApi.UpdateUserCostRateProjectsRequest,
                          ))
                        : await dispatchedWrite(() => ctx.client.projects.updateUserHourlyRate(
                              preview.request satisfies ClockifyApi.UpdateUserHourlyRateProjectsRequest,
                          ));
                return successResult(
                    "clockify_projects_set_member_rate",
                    membershipOf(updated, preview.request.userId),
                    {
                        workspaceId: preview.request.workspaceId,
                        projectId: preview.request.projectId,
                        userId: preview.request.userId,
                        rateKind: preview.rateKind,
                        amountMajor: preview.amountMajor,
                        amountMinor: preview.amountMinor,
                    },
                    writeReceipt("updated", "project", preview.request.projectId),
                );
            },
        },
    );

    defineTool(
        server,
        "clockify_projects_templates_list",
        {
            title: "List project templates",
            description:
                "List project templates using the projects endpoint with is-template. Use a template project's ID to create a new project.",
            inputSchema: {
                name: z.string().optional().describe("Filter templates by name substring."),
                page: zNumberLike(z.number().int().min(1).default(1)).optional(),
                pageSize: zPageSize,
            },
            idempotent: true,
        },
        async (args) => {
            const { page = 1, pageSize = DEFAULT_PAGE_SIZE } = args;
            const req: ClockifyApi.ListProjectsRequest = { workspaceId: ctx.workspaceId, "is-template": true, page, "page-size": pageSize };
            if (args.name) req.name = args.name;
            const { items: templates, meta } = await pageWithMeta(ctx.client.projects.list(req), { workspaceId: ctx.workspaceId, page, pageSize });
            const { data, note } = withoutMemberRates(templates);
            return successResult("clockify_projects_templates_list", data, { ...meta, ...note });
        },
    );

    defineGuardedTool(
        server,
        ctx,
        "clockify_projects_templates_mark",
        {
            title: "Mark a project as a template",
            description:
                "Set or clear an existing project's template flag without copying its entries or members.",
            inputSchema: {
                projectId: z.string().min(1).describe("Project id (24-hex) or exact project name."),
                isTemplate: z.boolean().describe("true marks it a template; false clears the flag."),
            },
        },
        {
            preview: async (args) => {
                const projectId = await resolveProjectId(ctx, args.projectId);
                return {
                    action: "update",
                    entity: "project_template_flag",
                    id: projectId,
                    isTemplate: args.isTemplate,
                    request: {
                        workspaceId: ctx.workspaceId,
                        projectId,
                        body: { isTemplate: args.isTemplate },
                    } satisfies ClockifyApi.UpdateTemplateProjectsRequest,
                };
            },
            execute: async (preview) => {
                const updated = await dispatchedWrite(() => ctx.client.projects.updateTemplate(preview.request));
                const { data: [data], note } = withoutMemberRates([updated]);
                return successResult(
                    "clockify_projects_templates_mark",
                    data,
                    { workspaceId: preview.request.workspaceId, projectId: preview.id, ...note },
                    writeReceipt("updated", "project_template_flag", preview.id, {
                        next: [
                            {
                                tool: "clockify_projects_templates_list",
                                reason: "Confirm the template list now reflects the change.",
                            },
                        ],
                    }),
                );
            },
        },
    );

    defineGuardedTool(
        server,
        ctx,
        "clockify_projects_estimates_update",
        {
            title: "Update project budget and time estimates",
            description:
                "Set and turn on a project's budget (minor units) or time estimate (ISO-8601, e.g. PT40H). The other one is turned off.",
            inputSchema: {
                projectId: z.string().min(1).describe("Project id (24-hex) or exact project name."),
                budgetEstimate: zNumberLike(z.number().int().min(0))
                    .optional()
                    .describe("Budget estimate in minor units (cents)."),
                timeEstimate: z
                    .string()
                    .min(1)
                    .optional()
                    .describe("Time estimate as an ISO-8601 duration, for example PT40H."),
                active: z.boolean().optional().describe("Default true. To turn off, repeat the stored amount."),
            },
        },
        {
            preview: async (args) => {
                const { active = true, budgetEstimate, timeEstimate } = args;
                const key = timeEstimate === undefined ? "budgetEstimate" : "timeEstimate";
                const estimate = args[key];
                if (estimate === undefined || (budgetEstimate !== undefined && timeEstimate !== undefined)) {
                    throw new InvalidToolArguments("Give budgetEstimate or timeEstimate, one in a call: Clockify keeps one estimate on and drops a new amount of the other.");
                }
                const projectId = await resolveProjectId(ctx, args.projectId);
                const current = await ctx.client.projects.get({ workspaceId: ctx.workspaceId, projectId });
                const stored = current[key]?.estimate;
                if (!active && estimate !== stored) {
                    throw new InvalidToolArguments(`Clockify drops a new amount with active: false. To turn ${key} off, repeat the stored amount (${stored ?? "the project has none"}); to set a new one, leave out active.`);
                }
                // A PATCH turns off an estimate it leaves out and clears settings it leaves out: carry the stored ones.
                const body: ClockifyRequestBody<ClockifyApi.UpdateEstimateProjectsRequest> = projectEstimateBody(current, { [key]: { estimate, active } });
                return {
                    action: "update",
                    entity: "project_estimate",
                    id: projectId,
                    request: { workspaceId: ctx.workspaceId, projectId, body },
                    baseline: estimatesOf(current, body),
                };
            },
            execute: async (preview) => {
                const updated = await checkedWrite(
                    () => unchangedSincePreview("project", preview.id, preview.baseline, async () =>
                        estimatesOf(await ctx.client.projects.get({ workspaceId: preview.request.workspaceId, projectId: preview.id }), preview.request.body)),
                    () => ctx.client.projects.updateEstimate(preview.request),
                );
                const { data: [data], note } = withoutMemberRates([updated]);
                return successResult(
                    "clockify_projects_estimates_update",
                    data,
                    { workspaceId: preview.request.workspaceId, projectId: preview.id, ...note },
                    writeReceipt("updated", "project_estimate", preview.id, {
                        next: [
                            {
                                tool: "clockify_projects_get",
                                args: { projectId: preview.id },
                                reason: "Read back the stored estimates.",
                            },
                        ],
                    }),
                );
            },
        },
    );
}
