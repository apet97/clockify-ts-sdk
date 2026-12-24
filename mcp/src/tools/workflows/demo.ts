import { policy } from "@apet97/clockify115-sdk/behavior";
import { entryListBounds, entryStartsIn } from "@apet97/clockify115-sdk/dates";
import { clockifyErrorDetail, classifyWriteOutcome } from "@apet97/clockify115-sdk/errors";
import type { ClockifyApi } from "@apet97/clockify115-sdk/requests";
import { clientUpdate, projectUpdate, taskUpdate } from "@apet97/clockify115-sdk/updates";


import { isRecord } from "../../is-record.js";
import { checkedWrite, dispatchedWrite, errorResult, PartialWorkflowError, replacedFields, successResult, unchangedSincePreview } from "../../result.js";
import { workspacePlan } from "../../workspace-diagnostics.js";
import { collectPagedList } from "../paging.js";
import { projectAsRead } from "../projects.js";
import { checkBounds } from "../worked-interval.js";

import {
    arrayOfStrings,
    createWorkPackage,
    entryIds,
    idOf,
    mergeChanged,
    ref,
    selfId,
    str,
} from "./resolve.js";
import { logWork } from "./time-tracking.js";
import type { AnyRecord, EntityRef, Warning } from "./types.js";
import type { WorkflowContext as Context } from "./types.js";

const DEMO_ENTRY_MAX_PAGES = policy.paging.demoPages;
const DAY_MS = 86_400_000;
const DEMO_WINDOW_DAYS = 30;

const demoPage = <T>(list: (page: number) => PromiseLike<readonly T[]>): Promise<T[]> =>
    collectPagedList(list, { pageSize: policy.paging.demoSize, maxPages: DEMO_ENTRY_MAX_PAGES });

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


function demoProjectUpdateRequest(value: AnyRecord, workspaceId: string, plan: string | undefined): ClockifyApi.UpdateProjectsRequest {
    const name = value.name;
    if (typeof name !== "string" || name.length === 0) {
        throw new Error("cannot archive demo project: current name is missing or invalid");
    }
    return {
        workspaceId,
        projectId: idOf(value),
        ...projectUpdate.body(value, { name, archived: true }, { plan }),
    };
}

const DEMO_KINDS = ["client", "project", "task", "tag", "entry"];

/** Names the demo run for clockify_demo_cleanup: a prefix takes in every name that starts with it, a run_id only the names of that run. */
export const demoRun = (args: AnyRecord) => str(args.prefix) ? { prefix: str(args.prefix) } : { run_id: str(args.run_id) || "phase1" };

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
                    args: { ...demoRun(args), ...demoDayBounds(date) },
                    reason: "Clean up deterministic demo objects.",
                },
            ],
        },
    );
}

/** The last UTC day whose demo entry, 09:00 to 09:15, has ended. An entry of today could lie in the future. */
export const lastDemoDay = (): string => new Date(Date.now() - (9 * 60 + 15) * 60_000).toISOString().slice(0, 10);

function demoDate(value: unknown): string {
    const date = str(value) || lastDemoDay();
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
    const userId = await selfId(ctx);
    const bounds = demoDayBounds(expected.start.slice(0, 10));
    const entries = await demoPage((page) =>
        ctx.client.timeEntries.listForUser({
            workspaceId: ctx.workspaceId,
            userId,
            ...entryListBounds(bounds),
            description: expected.description,
            page,
            "page-size": 200,
        }),
    );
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

function entryStartOf(entry: unknown): string {
    const wire = isRecord(entry) ? entry : undefined;
    const interval = isRecord(wire?.timeInterval) ? wire.timeInterval : undefined;
    return str(interval?.start) || str(wire?.start);
}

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
        demoPage((page) => ctx.client.projects.list({ workspaceId: ctx.workspaceId, name: `${prefix}-project`, page, "page-size": 200 })),
        demoPage((page) => ctx.client.tasks.list({ workspaceId: ctx.workspaceId, projectId, name: `${prefix}-task`, page, "page-size": 200 })),
        demoPage((page) => ctx.client.tags.list({ workspaceId: ctx.workspaceId, name: `${prefix}-tag`, page, "page-size": 200 })),
    ]);
    const project = exactDemoEntity(projects, `${prefix}-project`, projectId);
    const clientId = str(project.clientId);
    if (!clientId) throw new DemoSeedConflict();
    const clients = await demoPage((page) =>
        ctx.client.clients.list({ workspaceId: ctx.workspaceId, name: `${prefix}-client`, page, "page-size": 200 }),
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
    const ofRun = str(args.prefix) ? undefined : new Set(DEMO_KINDS.map((kind) => `${prefix}-${kind}`));
    const matches = (name: unknown) => ofRun ? ofRun.has(str(name)) : str(name).startsWith(prefix);
    const userId = await selfId(ctx);

    checkBounds({ start: str(args.start), end: str(args.end) });
    const today = new Date().toISOString().slice(0, 10);
    const end = str(args.end) || (str(args.start)
        ? new Date(Date.parse(str(args.start)) + DEMO_WINDOW_DAYS * DAY_MS).toISOString()
        : demoDayBounds(today).end);
    const start = str(args.start) || new Date(Date.parse(end) - DEMO_WINDOW_DAYS * DAY_MS).toISOString();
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
        .filter((item) => matches(item.description) && startsIn(item, window));

    const named = async (list: (page: number) => PromiseLike<readonly unknown[]>) =>
        (await collectPagedList(list)).filter(isRecord).filter((item) => matches(item.name));

    const projects = await named((page) =>
        ctx.client.projects.list({ workspaceId: ctx.workspaceId, name: prefix, page, "page-size": 200 }),
    );
    const tasksByProject = new Map<string, AnyRecord[]>();
    for (const project of projects) {
        const projectId = idOf(project);
        const tasks = await named((page) =>
            ctx.client.tasks.list({ workspaceId: ctx.workspaceId, projectId, name: prefix, page, "page-size": 200 }),
        );
        tasksByProject.set(projectId, tasks);
    }
    const matchedTasks = [...tasksByProject.values()].flat();

    const tags = await named((page) =>
        ctx.client.tags.list({ workspaceId: ctx.workspaceId, name: prefix, page, "page-size": 200 }),
    );
    const clients = await named((page) =>
        ctx.client.clients.list({ workspaceId: ctx.workspaceId, name: prefix, page, "page-size": 200 }),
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
    const plan = await workspacePlan(ctx.workspaceAccess, ctx.workspaceId);
    const projectPlans = projects.map((project) => ({
        value: project,
        baseline: replacedFields(projectAsRead, project, { archived: true }),
        updateRequest: demoProjectUpdateRequest(project, ctx.workspaceId, plan),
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

    const counts = {
        entries: matchedEntries.length,
        projects: projects.length,
        tasks: matchedTasks.length,
        tags: tags.length,
        clients: clients.length,
    };
    const deletes = (kind: string, records: AnyRecord[]) => records.map((record) => ({ delete: `${kind} ${JSON.stringify(record.name)}` }));
    return {
        prefix,
        ...counts,
        about: {
            ...counts,
            will_delete: [ // The stored preview is sorted by name, so the counts come first.
                ...deletes("client", clients), ...deletes("project", projects), ...deletes("task", matchedTasks), ...deletes("tag", tags),
                ...matchedEntries.map((entry) => ({ delete: `entry ${JSON.stringify(entry.description)}, start ${entryStartOf(entry)}` })),
            ],
        },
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
    const { tasks, projects, clients } = preview.execution;
    const taskUnchanged = (plan: typeof tasks[number]) => unchangedSincePreview("task", idOf(plan.value), plan.baseline, async () =>
        replacedFields(taskUpdate.body, await ctx.client.tasks.get(plan.deleteRequest), { status: "DONE" }));
    const projectUnchanged = (plan: typeof projects[number]) => unchangedSincePreview("project", idOf(plan.value), plan.baseline, async () =>
        replacedFields(projectAsRead, await ctx.client.projects.get(plan.deleteRequest), { archived: true }));
    const clientUnchanged = (plan: typeof clients[number]) => unchangedSincePreview("client", idOf(plan.value), plan.baseline, async () =>
        replacedFields(clientUpdate.body, await ctx.client.clients.get(plan.deleteRequest), { archived: true }));

    // A record that changed after the preview stops the cleanup before its first write; each update checks its record again.
    for (const plan of tasks) await taskUnchanged(plan);
    for (const plan of projects) await projectUnchanged(plan);
    for (const plan of clients) await clientUnchanged(plan);

    for (const plan of preview.execution.entries) {
        await cleanupEntity("entry", plan.value, deleted, updated, warnings, () =>
            dispatchedWrite(() => ctx.client.timeEntries.delete(plan.request)),
        );
    }

    for (const plan of tasks) {
        await cleanupEntity("task", plan.value, deleted, updated, warnings, async () => {
            await checkedWrite(() => taskUnchanged(plan), () => ctx.client.tasks.update(plan.updateRequest));
            updated.push({ ...ref("task", plan.value), state: "DONE" });
            await dispatchedWrite(() => ctx.client.tasks.delete(plan.deleteRequest));
        });
    }

    for (const plan of preview.execution.tags) {
        await cleanupEntity("tag", plan.value, deleted, updated, warnings, () =>
            dispatchedWrite(() => ctx.client.tags.delete(plan.request)),
        );
    }

    for (const plan of projects) {
        await cleanupEntity("project", plan.value, deleted, updated, warnings, async () => {
            await checkedWrite(() => projectUnchanged(plan), () => ctx.client.projects.update(plan.updateRequest));
            updated.push({ ...ref("project", plan.value), state: "archived" });
            await dispatchedWrite(() => ctx.client.projects.delete(plan.deleteRequest));
        });
    }

    for (const plan of clients) {
        await cleanupEntity("client", plan.value, deleted, updated, warnings, async () => {
            await checkedWrite(() => clientUnchanged(plan), () => ctx.client.clients.update(plan.updateRequest));
            updated.push({ ...ref("client", plan.value), state: "archived" });
            await dispatchedWrite(() => ctx.client.clients.delete(plan.deleteRequest));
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
