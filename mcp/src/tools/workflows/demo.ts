import { entryListBounds, entryStartsIn } from "@apet97/clockify115-sdk/dates";
import { clockifyErrorDetail, classifyWriteOutcome } from "@apet97/clockify115-sdk/errors";
import type { ClockifyApi } from "@apet97/clockify115-sdk/requests";
import { clientUpdate, projectUpdate, taskUpdate } from "@apet97/clockify115-sdk/updates";


import { isRecord } from "../../is-record.js";
import { dispatchedWrite, errorResult, PartialWorkflowError, replacedFields, successResult, unchangedSincePreview } from "../../result.js";
import { collectPagedList } from "../paging.js";

import {
    arrayOfStrings,
    createWorkPackage,
    entryIds,
    idOf,
    mergeChanged,
    ref,
    str,
} from "./resolve.js";
import { logWork } from "./time-tracking.js";
import type { AnyRecord, EntityRef, Warning } from "./types.js";
import type { WorkflowContext as Context } from "./types.js";

const DEMO_ENTRY_MAX_PAGES = 50;
const DAY_MS = 86_400_000;

interface DemoPackageIds extends Record<string, string> {
    workspaceId: string;
    clientId: string;
    projectId: string;
    taskId: string;
    tagId: string;
}

class DemoSeedConflict extends Error {
    readonly statusCode = 409;

    constructor() {
        super(
            "deterministic demo entry conflicts with existing data; run clockify_demo_cleanup before reseeding",
        );
        this.name = "DemoSeedConflict";
    }
}

/** The archive body sends the name the project has, so the name is part of what a preview read. */
const projectAsRead = (record: unknown, given?: Parameters<typeof projectUpdate.body>[1]) => projectUpdate.body(record, { ...given, name: (record as { name?: string } | null)?.name });

function demoProjectUpdateRequest(value: AnyRecord, workspaceId: string): ClockifyApi.UpdateProjectsRequest {
    const name = value.name;
    if (typeof name !== "string" || name.length === 0) {
        throw new Error("cannot archive demo project: current name is missing or invalid");
    }
    return {
        workspaceId,
        projectId: idOf(value),
        ...projectUpdate.body(value, { name, archived: true }),
    };
}

export async function demoSeed(ctx: Context, args: AnyRecord) {
    const prefix = str(args.prefix) || `DEMO-${str(args.run_id) || "phase1"}`;
    if (!/^(DEMO-|sdk-demo-)/.test(prefix)) {
        throw new TypeError("invalid prefix: demo seed requires the reserved DEMO-/sdk-demo- namespace");
    }
    const date = demoDate(args.date);
    const start = `${date}T09:00:00.000Z`;
    const end = `${date}T09:15:00.000Z`;
    const description = `${prefix}-entry`;
    const existing = await findExistingDemoEntry(ctx, { description, start, end });
    const pkgResult = existing
        ? await reuseExistingDemoPackage(ctx, prefix, existing.entry)
        : await createWorkPackage(ctx, {
              client: `${prefix}-client`,
              project: `${prefix}-project`,
              task: `${prefix}-task`,
              tag: `${prefix}-tag`,
              upsert: true,
          });
    const pkg = pkgResult.structuredContent;
    const { workspaceId, clientId, projectId, taskId, tagId } = pkg.ids ?? {};
    if (
        pkg.action !== "clockify_create_work_package" ||
        !workspaceId ||
        !clientId ||
        !projectId ||
        !taskId ||
        !tagId
    ) {
        const detail = pkg.warnings?.map((warning) => warning.message).join(". ") || "Missing package IDs";
        throw new PartialWorkflowError(`Demo package is incomplete: ${detail}`, new Error(detail), pkg.changed);
    }
    const packageIds: DemoPackageIds = { workspaceId, clientId, projectId, taskId, tagId };
    if (existing && !entryMatchesPackage(existing.entry, packageIds, ctx.workspaceId)) {
        throw new DemoSeedConflict();
    }
    const logged = existing
        ? successResult(
              "clockify_log_work",
              existing.entry,
              { workspaceId: ctx.workspaceId },
              {
                  entity: "entry",
                  ids: entryIds(ctx, existing.entry, { userId: existing.userId }),
                  changed: { reused: [ref("entry", existing.entry, description)] },
              },
          ).structuredContent
        : (
              await logWork(ctx, {
                  description,
                  start,
                  end,
                  project_id: packageIds.projectId,
                  task_id: packageIds.taskId,
                  tag_ids: [packageIds.tagId],
              }).catch((err: unknown) => {
                  throw new PartialWorkflowError(`Demo package prepared, entry creation was not confirmed: ${clockifyErrorDetail(err)}`, err, pkg.changed);
              })
          ).structuredContent;
    if (logged.action !== "clockify_log_work") {
        throw new Error("clockify_log_work returned an invalid success receipt");
    }
    return successResult(
        "clockify_demo_seed",
        { package: pkg, entry: logged },
        { workspaceId: ctx.workspaceId },
        {
            entity: "demo",
            ids: packageIds,
            changed: mergeChanged(pkg.changed, logged.changed),
            next: [
                {
                    tool: "clockify_demo_cleanup",
                    args: { prefix, ...demoDayBounds(date) },
                    reason: "Clean up deterministic demo objects.",
                },
            ],
        },
    );
}

function demoDate(value: unknown): string {
    const date = str(value) || new Date().toISOString().slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        throw new TypeError("date must use YYYY-MM-DD");
    }
    const instant = new Date(`${date}T00:00:00.000Z`);
    if (Number.isNaN(instant.getTime()) || instant.toISOString().slice(0, 10) !== date) {
        throw new TypeError("date must be a real calendar day");
    }
    return date;
}

export function demoDayBounds(value: unknown) {
    const start = `${demoDate(value)}T00:00:00.000Z`;
    return { start, end: new Date(Date.parse(start) + DAY_MS).toISOString() };
}

async function findExistingDemoEntry(
    ctx: Context,
    expected: { description: string; start: string; end: string },
): Promise<{ entry: ClockifyApi.TimeEntry; userId: string } | undefined> {
    const userId = ctx.currentUserId
        ? await ctx.currentUserId()
        : idOf(await ctx.client.users.getCurrentUser());
    const bounds = demoDayBounds(expected.start.slice(0, 10));
    const entries = await collectPagedList(
        (page) =>
            ctx.client.timeEntries.listForUser({
                workspaceId: ctx.workspaceId,
                userId,
                ...entryListBounds(bounds),
                description: expected.description,
                page,
                "page-size": 200,
            }),
        { pageSize: 200, maxPages: DEMO_ENTRY_MAX_PAGES },
    );
    // The widened list also holds the next and the previous day; a demo entry there is neither reused nor a conflict.
    const owned = entries.filter((entry) => str(entry.description) === expected.description && startsIn(entry, bounds));
    if (owned.length === 0) return undefined;
    const exact = owned.filter((entry) => {
        const wire = isRecord(entry) ? entry : undefined;
        const entryEnd = str(entry.timeInterval?.end) || str(wire?.end);
        return (
            str(entry.userId) === userId &&
            sameInstant(entryStartOf(entry), expected.start) &&
            sameInstant(entryEnd, expected.end)
        );
    });
    const entry = exact[0];
    if (owned.length !== 1 || exact.length !== 1 || !entry) {
        throw new DemoSeedConflict();
    }
    return { entry, userId };
}

/** An entry's start: `timeInterval.start`, or a flat `start`. */
function entryStartOf(entry: unknown): string {
    const wire = isRecord(entry) ? entry : undefined;
    const interval = isRecord(wire?.timeInterval) ? wire.timeInterval : undefined;
    return str(interval?.start) || str(wire?.start);
}

/** Whether an entry from a list read with `entryListBounds(window)` starts in `window`, as instants. */
function startsIn(entry: unknown, window: { start: string; end: string }): boolean {
    return entryStartsIn({ timeInterval: { start: entryStartOf(entry) } }, window);
}

function sameInstant(actual: string, expected: string): boolean {
    const actualTime = Date.parse(actual);
    const expectedTime = Date.parse(expected);
    return Number.isFinite(actualTime) && Number.isFinite(expectedTime) && actualTime === expectedTime;
}

function entryMatchesPackage(
    entry: ClockifyApi.TimeEntry,
    ids: DemoPackageIds,
    workspaceId: string,
): boolean {
    const expectedTagIds = [ids.tagId];
    const actualTagIds = arrayOfStrings(entry.tagIds).sort();
    return (
        str(entry.workspaceId) === workspaceId &&
        str(entry.projectId) === ids.projectId &&
        str(entry.taskId) === ids.taskId &&
        expectedTagIds.length === actualTagIds.length &&
        expectedTagIds.every((tagId, index) => tagId === actualTagIds[index])
    );
}

async function reuseExistingDemoPackage(
    ctx: Context,
    prefix: string,
    entry: ClockifyApi.TimeEntry,
) {
    const projectId = str(entry.projectId);
    const taskId = str(entry.taskId);
    const tagIds = arrayOfStrings(entry.tagIds);
    if (!projectId || !taskId || tagIds.length !== 1) throw new DemoSeedConflict();

    const [projects, tasks, tags] = await Promise.all([
        collectPagedList(
            (page) =>
                ctx.client.projects.list({
                    workspaceId: ctx.workspaceId,
                    name: `${prefix}-project`,
                    page,
                    "page-size": 200,
                }),
            { pageSize: 200, maxPages: DEMO_ENTRY_MAX_PAGES },
        ),
        collectPagedList(
            (page) =>
                ctx.client.tasks.list({
                    workspaceId: ctx.workspaceId,
                    projectId,
                    name: `${prefix}-task`,
                    page,
                    "page-size": 200,
                }),
            { pageSize: 200, maxPages: DEMO_ENTRY_MAX_PAGES },
        ),
        collectPagedList(
            (page) =>
                ctx.client.tags.list({
                    workspaceId: ctx.workspaceId,
                    name: `${prefix}-tag`,
                    page,
                    "page-size": 200,
                }),
            { pageSize: 200, maxPages: DEMO_ENTRY_MAX_PAGES },
        ),
    ]);
    const project = exactDemoEntity(projects, `${prefix}-project`, projectId);
    const clientId = str(project.clientId);
    if (!clientId) throw new DemoSeedConflict();
    const clients = await collectPagedList(
        (page) =>
            ctx.client.clients.list({
                workspaceId: ctx.workspaceId,
                name: `${prefix}-client`,
                page,
                "page-size": 200,
            }),
        { pageSize: 200, maxPages: DEMO_ENTRY_MAX_PAGES },
    );
    const client = exactDemoEntity(clients, `${prefix}-client`, clientId);
    const task = exactDemoEntity(tasks, `${prefix}-task`, taskId);
    const tag = exactDemoEntity(tags, `${prefix}-tag`, tagIds[0]);
    return successResult(
        "clockify_create_work_package",
        { client, project, task, tagIds, tags: [tag] },
        { workspaceId: ctx.workspaceId },
        {
            entity: "work_package",
            ids: {
                workspaceId: ctx.workspaceId,
                clientId,
                projectId,
                taskId,
                tagId: tagIds[0],
            },
            changed: {
                reused: [
                    ref("client", client),
                    ref("project", project),
                    ref("task", task),
                    ref("tag", tag),
                ],
            },
            next: [
                {
                    tool: "clockify_log_work",
                    args: { project_id: projectId, task_id: taskId, tag_ids: tagIds },
                    reason: "Log finished work against this package.",
                },
                {
                    tool: "clockify_start_work",
                    args: { project_id: projectId, task_id: taskId, tag_ids: tagIds },
                    reason: "Start a timer against this package.",
                },
            ],
        },
    );
}

function exactDemoEntity<T extends { id: string; name: string }>(
    rows: readonly T[],
    name: string,
    expectedId: string | undefined,
): T {
    const matches = rows.filter((row) => row.name === name);
    const match = matches[0];
    if (matches.length !== 1 || !match || match.id !== expectedId) {
        throw new DemoSeedConflict();
    }
    return match;
}

export async function demoCleanup(ctx: Context, args: AnyRecord) {
    const prefix = str(args.prefix) || `DEMO-${str(args.run_id) || "phase1"}`;
    if (!/^(DEMO-|sdk-demo-)/.test(prefix)) {
        return errorResult(
            "clockify_demo_cleanup",
            new Error(
                "invalid prefix: demo cleanup only deletes objects under the reserved DEMO-/sdk-demo- prefix",
            ),
            {
                hint: "Use a DEMO- or sdk-demo- prefix, or delete production objects via the confirm-guarded clockify_*_delete tools.",
            },
        );
    }
    const userId = ctx.currentUserId
        ? await ctx.currentUserId()
        : idOf(await ctx.client.users.getCurrentUser());

    const today = new Date().toISOString().slice(0, 10);
    const end = str(args.end) || (str(args.start)
        ? new Date(Date.parse(str(args.start)) + 30 * DAY_MS).toISOString()
        : demoDayBounds(today).end);
    const start = str(args.start) || new Date(Date.parse(end) - 30 * DAY_MS).toISOString();
    if (Number.isNaN(Date.parse(start)) || Number.isNaN(Date.parse(end))) {
        throw new TypeError("invalid start or end: demo cleanup takes ISO 8601 instants");
    }
    // The entries that start in the window, as a seed on one of its days finds them, however Clockify reads the bounds.
    const window = { start, end };
    const matchedEntries: AnyRecord[] = (
        await collectPagedList((page) =>
            ctx.client.timeEntries.listForUser({
                workspaceId: ctx.workspaceId,
                userId,
                ...entryListBounds(window),
                description: prefix,
                page,
                "page-size": 200,
            }),
        )
    )
        .map((entry) => ({ ...entry }))
        .filter((item) => str(item.description).startsWith(prefix) && startsIn(item, window));

    const projects = prefixMatches(
        await collectPagedList((page) =>
            ctx.client.projects.list({
                workspaceId: ctx.workspaceId,
                name: prefix,
                page,
                "page-size": 200,
            }),
        ),
        prefix,
    );
    const tasksByProject = new Map<string, AnyRecord[]>();
    for (const project of projects) {
        const projectId = idOf(project);
        const tasks = prefixMatches(
            await collectPagedList((page) =>
                ctx.client.tasks.list({
                    workspaceId: ctx.workspaceId,
                    projectId,
                    name: prefix,
                    page,
                    "page-size": 200,
                }),
            ),
            prefix,
        );
        tasksByProject.set(projectId, tasks);
    }
    const matchedTasks = [...tasksByProject.values()].flat();

    const tags = prefixMatches(
        await collectPagedList((page) =>
            ctx.client.tags.list({
                workspaceId: ctx.workspaceId,
                name: prefix,
                page,
                "page-size": 200,
            }),
        ),
        prefix,
    );
    const clients = prefixMatches(
        await collectPagedList((page) =>
            ctx.client.clients.list({
                workspaceId: ctx.workspaceId,
                name: prefix,
                page,
                "page-size": 200,
            }),
        ),
        prefix,
    );

    const entryPlans = matchedEntries.map((entry) => ({
        value: entry,
        request: { workspaceId: ctx.workspaceId, timeEntryId: idOf(entry) },
    }));
    const taskPlans: Array<{
        value: AnyRecord;
        baseline: unknown;
        updateRequest: ClockifyApi.UpdateTasksRequest;
        deleteRequest: { workspaceId: string; projectId: string; taskId: string };
    }> = [];
    for (const project of projects) {
        for (const task of tasksByProject.get(idOf(project)) ?? []) {
            const projectId = idOf(project);
            const taskId = idOf(task);
            const current = await ctx.client.tasks.get({
                workspaceId: ctx.workspaceId,
                projectId,
                taskId,
            });
            taskPlans.push({
                value: task,
                baseline: replacedFields(taskUpdate.body, current, { status: "DONE" }),
                updateRequest: {
                    workspaceId: ctx.workspaceId,
                    projectId,
                    taskId,
                    body: taskUpdate.body(current, { status: "DONE" }),
                },
                deleteRequest: { workspaceId: ctx.workspaceId, projectId, taskId },
            });
        }
    }
    const tagPlans = tags.map((tag) => ({
        value: tag,
        request: { workspaceId: ctx.workspaceId, tagId: idOf(tag) },
    }));
    const projectPlans = projects.map((project) => ({
        value: project,
        baseline: replacedFields(projectAsRead, project, { archived: true }),
        updateRequest: demoProjectUpdateRequest(project, ctx.workspaceId),
        deleteRequest: { workspaceId: ctx.workspaceId, projectId: idOf(project) },
    }));
    const clientPlans: Array<{
        value: AnyRecord;
        baseline: unknown;
        updateRequest: ClockifyApi.UpdateClientsRequest;
        deleteRequest: { workspaceId: string; clientId: string };
    }> = [];
    for (const client of clients) {
        const clientId = idOf(client);
        const current = await ctx.client.clients.get({
            workspaceId: ctx.workspaceId,
            clientId,
        });
        clientPlans.push({
            value: client,
            baseline: replacedFields(clientUpdate.body, current, { archived: true }),
            updateRequest: {
                workspaceId: ctx.workspaceId,
                clientId,
                body: clientUpdate.body(current, { archived: true }),
            },
            deleteRequest: { workspaceId: ctx.workspaceId, clientId },
        });
    }

    return {
        prefix,
        entries: matchedEntries.length,
        projects: projects.length,
        tasks: matchedTasks.length,
        tags: tags.length,
        clients: clients.length,
        execution: {
            entries: entryPlans,
            tasks: taskPlans,
            tags: tagPlans,
            projects: projectPlans,
            clients: clientPlans,
        },
    };
}

export async function executeDemoCleanup(
    ctx: Context,
    preview: Exclude<Awaited<ReturnType<typeof demoCleanup>>, ReturnType<typeof errorResult>>,
) {
    const updated: EntityRef[] = [];
    const deleted: EntityRef[] = [];
    const warnings: Warning[] = [];

    // The stored replacements would write back what the preview read; check every one before the first write.
    for (const plan of preview.execution.tasks) {
        await unchangedSincePreview("task", idOf(plan.value), plan.baseline, async () =>
            replacedFields(taskUpdate.body, await ctx.client.tasks.get(plan.deleteRequest), { status: "DONE" }),
        );
    }
    for (const plan of preview.execution.projects) {
        await unchangedSincePreview("project", idOf(plan.value), plan.baseline, async () =>
            replacedFields(projectAsRead, await ctx.client.projects.get(plan.deleteRequest), { archived: true }),
        );
    }
    for (const plan of preview.execution.clients) {
        await unchangedSincePreview("client", idOf(plan.value), plan.baseline, async () =>
            replacedFields(clientUpdate.body, await ctx.client.clients.get(plan.deleteRequest), { archived: true }),
        );
    }

    for (const plan of preview.execution.entries) {
        await cleanupEntity("entry", plan.value, deleted, updated, warnings, () =>
            dispatchedWrite(ctx.client.timeEntries.delete(plan.request)),
        );
    }

    for (const plan of preview.execution.tasks) {
        await cleanupEntity("task", plan.value, deleted, updated, warnings, async () => {
            await dispatchedWrite(ctx.client.tasks.update(plan.updateRequest));
            updated.push({ ...ref("task", plan.value), state: "DONE" });
            await dispatchedWrite(ctx.client.tasks.delete(plan.deleteRequest));
        });
    }

    for (const plan of preview.execution.tags) {
        await cleanupEntity("tag", plan.value, deleted, updated, warnings, () =>
            dispatchedWrite(ctx.client.tags.delete(plan.request)),
        );
    }

    for (const plan of preview.execution.projects) {
        await cleanupEntity("project", plan.value, deleted, updated, warnings, async () => {
            await dispatchedWrite(ctx.client.projects.update(plan.updateRequest));
            updated.push({ ...ref("project", plan.value), state: "archived" });
            await dispatchedWrite(ctx.client.projects.delete(plan.deleteRequest));
        });
    }

    for (const plan of preview.execution.clients) {
        await cleanupEntity("client", plan.value, deleted, updated, warnings, async () => {
            await dispatchedWrite(ctx.client.clients.update(plan.updateRequest));
            updated.push({ ...ref("client", plan.value), state: "archived" });
            await dispatchedWrite(ctx.client.clients.delete(plan.deleteRequest));
        });
    }
    return successResult(
        "clockify_demo_cleanup",
        { prefix: preview.prefix, deleted: deleted.length },
        { workspaceId: ctx.workspaceId },
        {
            entity: "demo",
            ids: { workspaceId: ctx.workspaceId },
            changed: { updated, deleted },
            warnings,
        },
    );
}

async function cleanupEntity(
    type: string,
    value: AnyRecord,
    deleted: EntityRef[],
    updated: EntityRef[],
    warnings: Warning[],
    fn: () => Promise<unknown>,
): Promise<void> {
    const entity = ref(type, value);
    try {
        await fn();
        deleted.push(entity);
    } catch (err) {
        const lastState = updated.find((item) => item.type === type && item.id === entity.id)?.state;
        const known = lastState ? `Last confirmed state: ${lastState}. ` : "";
        const uncertain = classifyWriteOutcome(err) === "definitely-failed" ? "" : "Write outcome unconfirmed. ";
        warnings.push({
            code: "cleanup_failed",
            message: `${type} ${entity.id || "(unknown)"}: ${clockifyErrorDetail(err)}. ${known}${uncertain}Read back this ${type} to verify its state before retrying.`,
        });
    }
}

function prefixMatches(items: unknown, prefix: string): AnyRecord[] {
    return Array.isArray(items)
        ? items.filter(isRecord).filter((item) => str(item.name).startsWith(prefix))
        : [];
}
