import { leftBehindNote, runComposition, type CompositionStep } from "@apet97/clockify115-sdk/compose";
import { entryListBounds, entryStartsIn, resolveRelativeDay, startOfDayIn } from "@apet97/clockify115-sdk/dates";
import { classifyWriteOutcome, clockifyErrorDetail, type WriteOutcomeClassification } from "@apet97/clockify115-sdk/errors";
import { iterAll, iterPages, mapPage } from "@apet97/clockify115-sdk/iter";
import { type ClockifyApi } from "@apet97/clockify115-sdk/requests";
import { looksLikeClockifyId, matchByName } from "@apet97/clockify115-sdk/resolve";
import { clientUpdate, taskUpdate } from "@apet97/clockify115-sdk/updates";

import { accountNow, dayIn, daysIntoWeek, type CalendarContext } from "../../calendar.js";
import { dispatchedWrite, PartialWorkflowError, successResult } from "../../result.js";
import {
    GuidedError,
    isForbidden,
    type RequiredField,
    ROLE_SETTINGS,
    RoleRestrictedError,
    taskLookupRestricted,
    userLookupRestricted,
} from "../../role-access.js";
import { collectPagedList } from "../paging.js";

import type { AnyRecord, Bucket, ChangeSet, EntityRef, NextAction, RecoveryHint } from "./types.js";
import type { WorkflowContext as Context } from "./types.js";

export async function createWorkPackage(ctx: Context, args: AnyRecord) {
    const billable = strictOptionalBoolean(args.billable, "billable");
    const isPublic = strictOptionalBoolean(args.is_public, "is_public");
    const color = validatedProjectColor(args.color);
    const upsert = args.upsert !== false;
    const changed: ChangeSet = {};
    const ids: Record<string, string | undefined> = { workspaceId: ctx.workspaceId };
    const data: AnyRecord = {};

    let clientId = str(args.client_id);
    let projectId = str(args.project_id);
    const projectName = str(args.project);
    if (!projectId && !projectName) throw new Error("project or project_id is required");
    let taskId = str(args.task_id);
    const tagIds = arrayOfStrings(args.tag_ids);
    const tags: unknown[] = [];

    const steps: CompositionStep[] = [];

    if (!clientId && str(args.client)) {
        const clientName = str(args.client);
        const clientWrite = createTracker();
        steps.push({
            label: "client",
            classifyFailure: clientWrite.classify,
            required: false,
            run: async () => {
                if (upsert) {
                    const found = await findOneByName(
                        await collectPagedList((page) =>
                            ctx.client.clients.list({
                                workspaceId: ctx.workspaceId,
                                name: clientName,
                                page,
                                "page-size": 200,
                            }),
                        ),
                        clientName,
                        "client",
                    );
                    if (found) {
                        clientId = idOf(found);
                        data.client = found;
                        pushChanged(changed, "reused", ref("client", found));
                        return { kind: "done", reused: [ref("client", found)] };
                    }
                }
                clientWrite.sending();
                const created = await dispatchedWrite(ctx.client.clients.create({
                    workspaceId: ctx.workspaceId,
                    body: { name: clientName },
                }));
                clientId = idOf(created);
                data.client = created;
                const r = ref("client", created, clientName);
                pushChanged(changed, "created", r);
                const cid = clientId;
                return {
                    kind: "done",
                    created: [r],
                    undo: async () => {
                        const current = await ctx.client.clients.get({
                            workspaceId: ctx.workspaceId,
                            clientId: cid,
                        });
                        const body = clientUpdate.body(current, { archived: true });
                        const request: ClockifyApi.UpdateClientsRequest = {
                            workspaceId: ctx.workspaceId,
                            clientId: cid,
                            body,
                        };
                        await dispatchedWrite(ctx.client.clients.update(request));
                        pushChanged(changed, "updated", { ...r, state: "archived" });
                        await dispatchedWrite(ctx.client.clients.delete({
                            workspaceId: ctx.workspaceId,
                            clientId: cid,
                        }));
                    },
                };
            },
        });
    }

    const projectWrite = createTracker();
    steps.push({
        label: "project",
        classifyFailure: projectWrite.classify,
        required: true,
        run: async () => {
            if (projectId) return { kind: "done" };
            if (upsert) {
                const listed = await collectPagedList((page) =>
                    ctx.client.projects.list({
                        workspaceId: ctx.workspaceId,
                        name: projectName,
                        ...(clientId ? { clients: [clientId] } : {}),
                        page,
                        "page-size": 200,
                    }),
                );
                const found = await findOneByName(listed, projectName, "project");
                if (found) {
                    projectId = idOf(found);
                    data.project = found;
                    pushChanged(changed, "reused", ref("project", found));
                    return { kind: "done", reused: [ref("project", found)] };
                }
            }
            const request: ClockifyApi.CreateProjectRequest = {
                workspaceId: ctx.workspaceId,
                name: projectName,
                ...(clientId ? { clientId } : {}),
                ...(color !== undefined ? { color } : {}),
                ...(billable !== undefined ? { billable } : {}),
                ...(isPublic !== undefined ? { isPublic } : {}),
            };
            projectWrite.sending();
            const created = await dispatchedWrite(ctx.client.projects.create(request));
            projectId = idOf(created);
            data.project = created;
            const r = ref("project", created, projectName);
            pushChanged(changed, "created", r);
            const pid = projectId;
            return {
                kind: "done",
                created: [r],
                undo: async () => {
                    await dispatchedWrite(ctx.client.projects.update({
                        workspaceId: ctx.workspaceId,
                        projectId: pid,
                        name: projectName,
                        ...(billable !== undefined ? { billable } : {}),
                        ...(isPublic !== undefined ? { isPublic } : {}),
                        archived: true,
                    }));
                    pushChanged(changed, "updated", { ...r, state: "archived" });
                    await dispatchedWrite(ctx.client.projects.delete({
                        workspaceId: ctx.workspaceId,
                        projectId: pid,
                    }));
                },
            };
        },
    });

    if (!taskId && str(args.task)) {
        const taskName = str(args.task);
        const taskWrite = createTracker();
        steps.push({
            label: "task",
            classifyFailure: taskWrite.classify,
            required: true,
            run: async () => {
                let lookupClosed: RoleRestrictedError | undefined;
                if (upsert) {
                    let listed: readonly unknown[] = [];
                    try {
                        listed = await tasksNamed(ctx, projectId, taskName);
                    } catch (err) {
                        if (!(err instanceof RoleRestrictedError)) throw err;
                        lookupClosed = err;
                    }
                    const found = await findOneByName(listed, taskName, "task");
                    if (found) {
                        taskId = idOf(found);
                        data.task = found;
                        pushChanged(changed, "reused", ref("task", found));
                        return { kind: "done", reused: [ref("task", found)] };
                    }
                }
                taskWrite.sending();
                const created = await dispatchedWrite(ctx.client.tasks.create({
                    workspaceId: ctx.workspaceId,
                    projectId,
                    name: taskName,
                })).catch((err: unknown) => {
                    // The name is taken, and the lookup could not say by which task.
                    throw lookupClosed && /already exists/i.test(clockifyErrorDetail(err)) ? lookupClosed : err;
                });
                taskId = idOf(created);
                data.task = created;
                const r = ref("task", created, taskName);
                pushChanged(changed, "created", r);
                const tid = taskId;
                const pid = projectId;
                return {
                    kind: "done",
                    created: [r],
                    undo: async () => {
                        const current = await ctx.client.tasks.get({
                            workspaceId: ctx.workspaceId,
                            projectId: pid,
                            taskId: tid,
                        });
                        const body = taskUpdate.body(current, { status: "DONE" });
                        const request: ClockifyApi.UpdateTasksRequest = {
                            workspaceId: ctx.workspaceId,
                            projectId: pid,
                            taskId: tid,
                            body,
                        };
                        await dispatchedWrite(ctx.client.tasks.update(request));
                        pushChanged(changed, "updated", { ...r, state: "DONE" });
                        await dispatchedWrite(ctx.client.tasks.delete({
                            workspaceId: ctx.workspaceId,
                            projectId: pid,
                            taskId: tid,
                        }));
                    },
                };
            },
        });
    }

    const tagNames = [...arrayOfStrings(args.tags), ...(str(args.tag) ? [str(args.tag)] : [])];
    for (const name of tagNames) {
        const tagWrite = createTracker();
        steps.push({
            label: `tag:${name}`,
            classifyFailure: tagWrite.classify,
            required: false,
            run: async () => {
                if (upsert) {
                    const found = await findOneByName(
                        await collectPagedList((page) =>
                            ctx.client.tags.list({
                                workspaceId: ctx.workspaceId,
                                name,
                                page,
                                "page-size": 200,
                            }),
                        ),
                        name,
                        "tag",
                    );
                    if (found) {
                        tagIds.push(idOf(found));
                        tags.push(found);
                        pushChanged(changed, "reused", ref("tag", found));
                        return { kind: "done", reused: [ref("tag", found)] };
                    }
                }
                tagWrite.sending();
                const created = await dispatchedWrite(ctx.client.tags.create({
                    workspaceId: ctx.workspaceId,
                    name,
                }));
                tagIds.push(idOf(created));
                tags.push(created);
                const r = ref("tag", created, name);
                pushChanged(changed, "created", r);
                const tagId = idOf(created);
                return {
                    kind: "done",
                    created: [r],
                    undo: async () => {
                        await dispatchedWrite(ctx.client.tags.delete({ workspaceId: ctx.workspaceId, tagId }));
                    },
                };
            },
        });
    }

    const outcome = await runComposition(steps);
    if (outcome.status.kind === "failed") {
        const head = `create_work_package failed at ${outcome.status.label}: `;
        const tail = `. ${leftBehindNote(outcome.status.rollbackWarnings)}`;
        throw new PartialWorkflowError(
            `${head}${outcome.status.message}${tail}`,
            outcome.status.error,
            { ...changed, deleted: outcome.status.rolledBack },
        );
    }

    if (clientId) ids.clientId = clientId;
    ids.projectId = projectId;
    if (taskId) ids.taskId = taskId;
    if (tagIds.length === 1) ids.tagId = tagIds[0];
    if (tagIds.length > 0) data.tagIds = tagIds;
    if (tags.length > 0) data.tags = tags;

    const next = packageNext(projectId, taskId, tagIds);
    if (outcome.warnings.length > 0) {
        return successResult(
            "clockify_create_work_package",
            data,
            { workspaceId: ctx.workspaceId },
            {
                entity: "work_package",
                ids,
                changed,
                warnings: outcome.warnings,
                next,
            },
        );
    }
    return successResult(
        "clockify_create_work_package",
        data,
        { workspaceId: ctx.workspaceId },
        {
            entity: "work_package",
            ids,
            changed,
            next,
        },
    );
}

export function defaultRecovery(action: string, args: AnyRecord): RecoveryHint {
    if (action.includes("create_work_package")) {
        return {
            hint: "List clients, projects, tasks, or tags, then retry with returned IDs or exact names.",
            tool: "clockify_tools_guide",
        };
    }
    if (
        /(log_work|start_work|stop_work|switch_work|fix_entry|review_day|review_week)/.test(action)
    ) {
        return {
            hint: "Check entry, project, task, tag, and time fields; use returned IDs or exact names.",
            tool: "clockify_review_day",
        };
    }
    if (action.includes("invoice")) {
        return {
            hint: "If invoicing is unavailable, report that and continue. Otherwise list clients or invoices, then retry.",
            tool: "clockify_invoices_list",
        };
    }
    if (action.includes("expense")) {
        return {
            hint: "If expenses are unavailable, report that and continue. Otherwise list expense categories and retry.",
            tool: "clockify_expenses_categories_list",
        };
    }
    if (action.includes("time_off")) {
        return {
            hint: "If time off is unavailable, report that and continue. Otherwise list policies and retry.",
            tool: "clockify_time_off_policies_list",
        };
    }
    if (action === "clockify_schedule_work") {
        return {
            hint: "Verify project and user IDs, then retry. Scheduling can be plan or role gated.",
            tool: "clockify_projects_list",
        };
    }
    if (action.includes("webhook")) {
        return {
            hint: "Verify the HTTPS callback URL and event. If reusing a preview, run dry_run again for a fresh token.",
            tool: "clockify_setup_webhook",
            args: businessArgs(args),
        };
    }
    return {
        hint: "Call clockify_status, then retry with IDs returned by previous calls.",
        tool: "clockify_status",
    };
}

function businessArgs(args: AnyRecord): AnyRecord {
    return Object.fromEntries(
        Object.entries(args).filter(
            ([key, value]) => key !== "dry_run" && key !== "confirm_token" && value !== undefined,
        ),
    );
}

function packageNext(projectId: string, taskId: string, tagIds: string[]): NextAction[] {
    const args = {
        project_id: projectId,
        ...(taskId ? { task_id: taskId } : {}),
        ...(tagIds.length ? { tag_ids: tagIds } : {}),
    };
    return [
        { tool: "clockify_log_work", args, reason: "Log finished work against this package." },
        { tool: "clockify_start_work", args, reason: "Start a timer against this package." },
    ];
}

const LATEST_STARTED_ENTRY_OFFSET_MS = (14 * 60 * 60 + 1) * 1000;

export async function findEntryForFix(
    ctx: Context,
    args: AnyRecord,
): Promise<ClockifyApi.TimeEntry> {
    if (str(args.entry_id)) {
        return ctx.client.timeEntries.get({
            workspaceId: ctx.workspaceId,
            timeEntryId: str(args.entry_id),
        });
    }
    const exact = str(args.exact_description);
    const contains = str(args.description_contains);
    if (!exact && !contains && !str(args.start_after) && !str(args.start_before)) {
        throw new Error("Provide entry_id, exact_description, description_contains, start_after or start_before to select an entry.");
    }
    const userId = ctx.currentUserId
        ? await ctx.currentUserId()
        : idOf(await ctx.client.users.getCurrentUser());
    const matchesEntry = (entry: ClockifyApi.TimeEntry): boolean => {
        const description = entry.description.trim();
        if (exact && description !== exact) return false;
        if (contains && !description.includes(contains)) return false;
        return true;
    };
    const MAX_FIX_ENTRIES = 10_000;
    const window = {
        start: str(args.start_after) || "1970-01-01T00:00:00.000Z",
        end: str(args.start_before) || new Date(Date.now() + LATEST_STARTED_ENTRY_OFFSET_MS).toISOString(),
    };
    for (const [field, value] of [["start_after", window.start], ["start_before", window.end]] as const) {
        if (Number.isNaN(Date.parse(value))) throw new Error(`invalid ${field} ${JSON.stringify(value)}; use an ISO 8601 timestamp`);
    }
    const request: Omit<ClockifyApi.ListForUserTimeEntriesRequest, "page" | "page-size"> = {
        workspaceId: ctx.workspaceId,
        userId,
        ...entryListBounds(window),
    };
    const matches: ClockifyApi.TimeEntry[] = [];
    let scanned = 0;
    for await (const entry of iterAll<
        ClockifyApi.ListForUserTimeEntriesRequest,
        ClockifyApi.TimeEntry
    >(
        (pageRequest) => ctx.client.timeEntries.listForUser(pageRequest),
        request,
        { pageSize: 200 },
    )) {
        if (scanned >= MAX_FIX_ENTRIES) {
            throw new Error(
                `scanned the maximum of ${MAX_FIX_ENTRIES} time entries without a unique match; narrow the window with start_after/start_before, or provide entry_id`,
            );
        }
        scanned++;
        if (entryStartsIn(entry, window) && matchesEntry(entry)) {
            matches.push(entry);
            if (matches.length > 1) {
                throw new Error(
                    `expected exactly one matching entry, found at least ${matches.length}; provide entry_id`,
                );
            }
        }
    }
    if (matches.length !== 1)
        throw new Error(
            `expected exactly one matching entry, found ${matches.length}; provide entry_id`,
        );
    return matches[0]!;
}

const startMs = (entry: ClockifyApi.TimeEntry) => Date.parse(entry.timeInterval.start ?? "");

/**
 * Where a review that reads on from `entry` starts: the entry's start, which the window holds (entryStartsIn). When the
 * entry before it starts at the same instant, the start also names the entry, as "<instant>#<entry id>", and the
 * review skips the entries of that instant that come before it. When the page before ended inside the entry's issues,
 * the start also names the first issue left out, as "<instant>#<entry id>#<issue code>", and the review skips the
 * entry's issues before it (see {@link reviewCursor}).
 */
function resumeStart(entry: ClockifyApi.TimeEntry, before: ClockifyApi.TimeEntry | undefined, issue?: string): string | undefined {
    const ms = startMs(entry);
    if (Number.isNaN(ms)) return undefined;
    const instant = new Date(ms).toISOString().replace(/\.000Z$/, "Z");
    if (issue) return `${instant}#${idOf(entry)}#${issue}`;
    return before && startMs(before) === ms ? `${instant}#${idOf(entry)}` : instant;
}

/** The issues a review finds on an entry, in the order it lists them. */
const ISSUE_CODES = ["missing_description", "missing_project", "missing_task", "missing_tag", "running_entry"] as const;

/**
 * A review start as a window start and, for one that names an entry ("<instant>#<entry id>"), a test for the entries
 * of that instant that come before the entry in review order, which the review leaves out. A start that also names an
 * issue ("<instant>#<entry id>#<issue code>") leaves out the entry's issues before that one too.
 */
export function reviewCursor(start: unknown): {
    start: unknown;
    skips: (entry: ClockifyApi.TimeEntry) => boolean;
    skipsIssue: (entryId: string, code: string) => boolean;
} {
    const named = typeof start === "string" ? /^([^#]+)#([^#]+)(?:#([a-z_]+))?$/.exec(start) : null;
    if (!named) return { start, skips: () => false, skipsIssue: () => false };
    const [, instant, entryId, issue] = named as unknown as [string, string, string, string | undefined];
    const at = Date.parse(instant);
    // An issue code the review does not know leaves out none of the entry's issues.
    const first = Math.max(0, ISSUE_CODES.indexOf(issue as (typeof ISSUE_CODES)[number]));
    return {
        start: instant,
        skips: (entry) => startMs(entry) === at && idOf(entry) < entryId,
        skipsIssue: (id, code) => id === entryId && ISSUE_CODES.indexOf(code as (typeof ISSUE_CODES)[number]) < first,
    };
}

const FIX_INPUT: Record<string, string> = { missing_description: "new_description", missing_project: "project", missing_task: "task", missing_tag: "tag" };

function hasField(entry: ClockifyApi.TimeEntry, field: RequiredField): boolean {
    if (field === "project") return Boolean(str(entry.projectId));
    if (field === "task") return Boolean(str(entry.taskId));
    if (field === "tag") return Boolean(entry.tagIds?.length);
    return Boolean(str(entry.description));
}

export function summarizeEntries(
    entries: ClockifyApi.TimeEntry[],
    args: AnyRecord,
    required: readonly RequiredField[] = [],
    skipsIssue: (entryId: string, code: string) => boolean = () => false,
) {
    // Review order: by start, then by id, so the entries of one instant keep one order from page to page.
    const sorted = [...entries].sort((a, b) => startMs(a) - startMs(b) || (idOf(a) < idOf(b) ? -1 : idOf(a) > idOf(b) ? 1 : 0));
    const issues: Array<{ code: string; entry_id?: string }> = [];
    let totalSeconds = 0;
    for (const entry of sorted) {
        const startMs = Date.parse(entry.timeInterval.start ?? "");
        const endValue = entry.timeInterval.end ?? "";
        const endMs = endValue ? Date.parse(endValue) : Date.now();
        if (!Number.isNaN(startMs) && !Number.isNaN(endMs) && endMs > startMs)
            totalSeconds += Math.round((endMs - startMs) / 1000);
        const lacks: Record<(typeof ISSUE_CODES)[number], boolean> = {
            missing_description: !str(entry.description),
            missing_project: !str(entry.projectId),
            missing_task: required.includes("task") && !str(entry.taskId),
            missing_tag: required.includes("tag") && !entry.tagIds?.length,
            running_entry: !endValue,
        };
        for (const code of ISSUE_CODES) if (lacks[code] && !skipsIssue(idOf(entry), code)) issues.push({ code, entry_id: idOf(entry) });
    }
    const maxRows = typeof args.max_rows === "number" && args.max_rows >= 0 ? args.max_rows : 15;
    const returnedIssues = issues.slice(0, maxRows);
    const suggestedActions = returnedIssues.map((issue) => {
        const running = issue.code === "running_entry";
        const entry = running ? sorted.find((item) => idOf(item) === issue.entry_id) : undefined;
        // What the caller must add: the field the issue names, or, to stop a timer, the required fields it lacks.
        const needs = running ? required.filter((field) => entry && !hasField(entry, field)) : [FIX_INPUT[issue.code]!];
        return {
            tool: running ? "clockify_stop_work" : "clockify_fix_entry",
            ...(!running && issue.entry_id ? { args: { entry_id: issue.entry_id } } : {}),
            ...(needs.length > 0 && { needs }),
            reason: issue.entry_id
                ? `Resolve ${issue.code} on entry ${issue.entry_id}.`
                : `Resolve ${issue.code}.`,
        };
    });
    // The issues left out start at the first one; a review from its entry reads them next, from that issue when the
    // page ended inside the entry's issues.
    const resumeAt = returnedIssues.length;
    const resume = resumeAt > 0 ? issues[resumeAt] : undefined;
    const resumeIndex = resume ? sorted.findIndex((item) => idOf(item) === resume.entry_id) : -1;
    const resumeIssue = resume && issues[resumeAt - 1]!.entry_id === resume.entry_id ? resume.code : undefined;
    return {
        totals: {
            entries: entries.length,
            seconds: totalSeconds,
            hours: Math.round((totalSeconds / 3600) * 100) / 100,
            runningEntries: issues.filter((issue) => issue.code === "running_entry").length,
        },
        issueCounts: { totalIssues: issues.length, returnedIssues: returnedIssues.length, rowLimit: maxRows },
        remaining: {
            start: resumeIndex >= 0 ? resumeStart(sorted[resumeIndex]!, sorted[resumeIndex - 1], resumeIssue) : undefined,
            issues: issues.length - resumeAt,
        },
        issues: returnedIssues,
        suggestedActions,
        entries: args.include_entries ? sorted.slice(0, maxRows) : undefined,
    };
}

/**
 * The days a review covers, as UTC midnights of the account's calendar days; reviewWindow turns them into instants.
 * Which day is "today" and which day a week starts on come from the calendar (the account's time zone and the
 * workspace's week start).
 */
export function dateRange(
    action: string,
    args: AnyRecord,
    calendar?: CalendarContext,
): { start: string; end: string; source: "range" | "date" | "week_start" | "utc_default" | "account_today" } {
    if (args.start !== undefined || args.end !== undefined) {
        if (!str(args.start) || !str(args.end)) {
            throw new Error(`invalid range: ${!str(args.start) ? "start" : "end"} is required with the other boundary`);
        }
        const start = normalizeDate(str(args.start));
        const end = normalizeDate(str(args.end));
        for (const [field, value] of [
            ["start", start],
            ["end", end],
        ] as const) {
            if (Number.isNaN(Date.parse(value))) {
                throw new Error(
                    `invalid ${field} ${JSON.stringify(value)}; use YYYY-MM-DD or an ISO 8601 timestamp`,
                );
            }
        }
        return { start, end, source: "range" };
    }
    const rawInput = str(args.date) || str(args.week_start);
    const raw = resolveRelativeDay(calendar ? accountNow(calendar) : new Date(), rawInput ? { date: rawInput } : {});
    if (raw === undefined) {
        const field = str(args.date) ? "date" : "week_start";
        throw new Error(
            `invalid ${field} ${JSON.stringify(rawInput)}; use YYYY-MM-DD or a relative day like "yesterday" or "last monday"`,
        );
    }
    const source = str(args.date) ? "date" : str(args.week_start) ? "week_start" : calendar && calendar.timeZone !== "UTC" ? "account_today" : "utc_default";
    const day = new Date(`${raw}T00:00:00.000Z`);
    if (action === "clockify_review_week") {
        const start = new Date(day);
        start.setUTCDate(day.getUTCDate() - daysIntoWeek(day.getUTCDay(), calendar?.weekStart ?? "MONDAY"));
        const end = new Date(start);
        end.setUTCDate(start.getUTCDate() + 7);
        return { start: start.toISOString(), end: end.toISOString(), source };
    }
    const end = new Date(day);
    end.setUTCDate(day.getUTCDate() + 1);
    return { start: day.toISOString(), end: end.toISOString(), source };
}

/**
 * The instants a review covers: its days start at midnight in the account's time zone; a start or end the caller gave
 * as a timestamp is that instant.
 */
export function reviewWindow(
    range: ReturnType<typeof dateRange>,
    args: AnyRecord,
    timeZone: string,
): { start: string; end: string } {
    const instant = (value: string, given: unknown) =>
        range.source === "range" && !/^\d{4}-\d{2}-\d{2}$/.test(str(given)) ? value : startOfDayIn(value.slice(0, 10), timeZone);
    return { start: instant(range.start, args.start), end: instant(range.end, args.end) };
}

class NameNotFound extends Error {}

function notFound(noun: string, value: string): Error {
    return new NameNotFound(
        `no ${noun} named ${JSON.stringify(value)} (not found); pass a 24-character id or an exact name`,
    );
}

async function resolveByName(
    value: string,
    label: string,
    list: () => Promise<readonly unknown[]>,
    keys?: string[],
): Promise<string> {
    if (looksLikeClockifyId(value)) return value;
    const found = await findOneByName(await list(), value, label, keys);
    if (!found) throw notFound(label, value);
    return idOf(found);
}

export function resolveClientId(ctx: Context, value: string): Promise<string> {
    return resolveByName(value, "client", () =>
        collectPagedList((page) =>
            ctx.client.clients.list({
                workspaceId: ctx.workspaceId,
                name: value,
                page,
                "page-size": 200,
            }),
        ),
    );
}

export function resolveProjectId(ctx: Context, value: string): Promise<string> {
    return resolveByName(value, "project", () =>
        collectPagedList((page) =>
            ctx.client.projects.list({
                workspaceId: ctx.workspaceId,
                name: value,
                page,
                "page-size": 200,
            }),
        ),
    ).catch((err: unknown) => {
        if (!(err instanceof NameNotFound)) throw err;
        throw new GuidedError("not_found", err.message, {
            hint: "No project you can see has that name. A private project is visible only to its members: ask its manager or an admin to add you under Projects > the project > Access. clockify_tools_search finds the tool that lists your projects.",
            retryable: false,
        });
    });
}

export function resolveTaskId(ctx: Context, projectId: string, value: string): Promise<string> {
    if (!projectId)
        throw new Error("project_id or project is required when resolving task by name");
    return resolveByName(value, "task", () => tasksNamed(ctx, projectId, value)).catch((err: unknown) => {
        if (!(err instanceof NameNotFound)) throw err;
        const setting = ROLE_SETTINGS.createTasks;
        throw new GuidedError("not_found", err.message, {
            hint: `No task on the project has that name. To add it, call clockify_tasks_create; the role needs "${setting.name}" (${setting.where}).`,
            tool: "clockify_tasks_create",
            args: { projectId, name: value },
            retryable: false,
        });
    });
}

/** The one visible project with an open task of this name; the web app's picker finds a task across projects the same way. */
export async function resolveTaskAcrossProjects(ctx: Context, taskName: string): Promise<{ projectId: string; taskId: string }> {
    const wanted = taskName.trim().toLowerCase();
    const holders: Array<{ projectId: string; projectName: string; taskId: string }> = [];
    let capped = false;
    let scanned = 0;
    const pages = iterPages(
        (request: Parameters<typeof ctx.client.projects.list>[0]) => ctx.client.projects.list(request),
        { workspaceId: ctx.workspaceId, hydrated: true, archived: false },
        { pageSize: 200, maxPages: HYDRATED_PROJECT_PAGES, onTruncated: () => (capped = true) },
    );
    for await (const { items } of pages) {
        scanned += items.length;
        for (const project of items) {
            const tasks = (project as { tasks?: unknown }).tasks;
            for (const task of Array.isArray(tasks) ? (tasks as AnyRecord[]) : []) {
                if (str(task.name).trim().toLowerCase() !== wanted || task.status === "DONE") continue;
                holders.push({ projectId: idOf(project), projectName: str(project.name), taskId: idOf(task) });
            }
        }
    }
    const [only] = holders;
    const name = JSON.stringify(taskName);
    if (capped && holders.length < 2) {
        // Projects past the page limit were not read, so one match may not be the only one, and none may not be none.
        throw new GuidedError(
            "invalid_request",
            `the search for task ${name} stopped after ${scanned} projects, so it cannot tell which project holds it`,
            { hint: "Pass project or project_id with the task.", retryable: false },
        );
    }
    if (only && holders.length === 1) return only;
    if (!only) {
        throw new GuidedError("not_found", `no open task named ${name} on a project you can see`, {
            hint: "Pass project or project_id with the task. A private project is visible only to its members.",
            retryable: false,
        });
    }
    const projects = holders.slice(0, 5).map((holder) => JSON.stringify(holder.projectName)).join(", ");
    throw new GuidedError("invalid_request", `task ${name} is on ${capped ? "at least " : ""}${holders.length} projects: ${projects}`, {
        hint: "Pass project or project_id to say which one.",
        retryable: false,
    });
}

/** The project's tasks with that name, by the task list or, when the role may not read it, by another route. */
async function tasksNamed(ctx: Context, projectId: string, name: string): Promise<readonly unknown[]> {
    try {
        return await collectPagedList((page) =>
            ctx.client.tasks.list({
                workspaceId: ctx.workspaceId,
                projectId,
                name,
                page,
                "page-size": 200,
            }),
        );
    } catch (err) {
        if (!isForbidden(err)) throw err;
        const tried = ["the project's task list (refused)"];
        const embedded = await tasksOfProject(ctx, projectId, tried);
        if (embedded) return embedded;
        const own = await tasksOfOwnEntries(ctx, projectId, tried);
        if (matchByName(own, name, { includeArchived: true }).kind !== "none") return own;
        throw taskLookupRestricted(name, tried, err);
    }
}

const HYDRATED_PROJECT_PAGES = 5;

/** A project read with hydrated=true carries its tasks even when the task list is closed to the role. */
/** The tasks Clockify embeds in a project read; this route stays open when the task list is closed to a role. */
export async function tasksOfProject(ctx: Context, projectId: string, tried: string[] = []): Promise<readonly unknown[] | undefined> {
    const embeddedTasks = (project: unknown): unknown[] | undefined => {
        const tasks = (project as AnyRecord | undefined)?.tasks;
        return Array.isArray(tasks) ? (tasks as unknown[]) : undefined;
    };
    let refused = 0;
    let projectName = "";
    try {
        const project = await ctx.client.projects.get({ workspaceId: ctx.workspaceId, projectId, hydrated: true });
        const tasks = embeddedTasks(project);
        if (tasks) return tasks;
        projectName = str(project.name);
    } catch (err) {
        if (!isForbidden(err)) throw err;
        refused += 1;
    }
    try {
        for (let page = 1; page <= HYDRATED_PROJECT_PAGES; page += 1) {
            const projects = await ctx.client.projects.list({
                workspaceId: ctx.workspaceId,
                ...(projectName ? { name: projectName, "strict-name-search": true } : {}),
                hydrated: true,
                page,
                "page-size": 200,
            });
            const tasks = embeddedTasks(projects.find((project) => idOf(project) === projectId));
            if (tasks) return tasks;
            if (projects.length < 200) break;
        }
    } catch (err) {
        if (!isForbidden(err)) throw err;
        refused += 1;
    }
    tried.push(`the project read with its tasks (${refused === 2 ? "refused" : "no tasks in the answer"})`);
    return undefined;
}

/** The tasks the user has already tracked time on. They show that a task exists, never that it does not. */
async function tasksOfOwnEntries(ctx: Context, projectId: string, tried: string[]): Promise<Array<{ id: string; name: string }>> {
    const tasks = new Map<string, { id: string; name: string }>();
    try {
        const userId = ctx.currentUserId ? await ctx.currentUserId() : idOf(await ctx.client.users.getCurrentUser());
        const entries: readonly unknown[] = await ctx.client.timeEntries.listForUser({
            workspaceId: ctx.workspaceId,
            userId,
            project: projectId,
            hydrated: true,
            "page-size": 200,
        });
        for (const entry of entries) {
            const task = (entry as AnyRecord).task;
            if (idOf(task) && str((task as AnyRecord).name)) tasks.set(idOf(task), { id: idOf(task), name: str((task as AnyRecord).name) });
        }
        tried.push("your own time entries on the project (none on that task)");
    } catch (err) {
        if (!isForbidden(err)) throw err;
        tried.push("your own time entries on the project (refused)");
    }
    return [...tasks.values()];
}

export function resolveTagId(ctx: Context, value: string): Promise<string> {
    return resolveByName(value, "tag", () =>
        collectPagedList((page) =>
            ctx.client.tags.list({
                workspaceId: ctx.workspaceId,
                name: value,
                page,
                "page-size": 200,
            }),
        ),
    );
}

function expenseCategoryEnvelopeItems(data: unknown): readonly unknown[] {
    if (Array.isArray(data)) return data;
    if (
        data == null ||
        typeof data !== "object" ||
        !Array.isArray((data as { categories?: unknown }).categories)
    ) {
        throw new TypeError("Cannot resolve expense category: category list is invalid.");
    }
    return (data as { categories: unknown[] }).categories;
}

export function resolveExpenseCategoryId(ctx: Context, value: string): Promise<string> {
    return resolveByName(value, "expense category", () =>
        collectPagedList(
            (page) =>
                mapPage(
                    ctx.client.expenseCategories.list({
                        workspaceId: ctx.workspaceId,
                        page,
                        "page-size": 200,
                    }),
                    expenseCategoryEnvelopeItems,
                ),
            { pageSize: 200 },
        ),
    );
}

export function resolvePolicyId(ctx: Context, value: string): Promise<string> {
    return resolveByName(value, "time-off policy", () =>
        collectPagedList((page) =>
            ctx.client.timeOffPolicies.list({
                workspaceId: ctx.workspaceId,
                page: String(page),
                "page-size": 200,
            }),
        ),
    );
}

export function resolveUserId(ctx: Context, value: string): Promise<string> {
    return resolveByName(
        value,
        "user",
        () =>
            collectPagedList((page) =>
                ctx.client.users.list({
                    workspaceId: ctx.workspaceId,
                    name: value,
                    "include-roles": false,
                    page,
                    "page-size": 200,
                }),
            ),
        ["name", "email"],
    ).catch(async (err: unknown) => {
        if (!isForbidden(err)) throw err;
        // The user list is closed to the role. The caller still knows who they are.
        const self: { name?: string; email?: string } = await ctx.client.users.getCurrentUser();
        if (matchByName([{ name: str(self.name), email: str(self.email) }], value, { matchKeys: ["name", "email"] }).kind === "one") {
            return idOf(self);
        }
        throw userLookupRestricted(value, err);
    });
}

export class AmbiguousNameError extends Error {
    readonly field: string;
    readonly value: string;
    readonly candidates: EntityRef[];

    constructor(label: string, value: string, candidates: EntityRef[]) {
        super(`multiple ${label}s match ${JSON.stringify(value)}; provide an id`);
        this.name = "AmbiguousNameError";
        this.field = label;
        this.value = value;
        this.candidates = candidates;
        Object.setPrototypeOf(this, AmbiguousNameError.prototype);
    }
}

function createTracker(): {
    sending: () => void;
    classify: (err: unknown) => WriteOutcomeClassification;
} {
    let sent = false;
    return {
        sending: () => {
            sent = true;
        },
        classify: (err) => (sent ? classifyWriteOutcome(err) : "definitely-failed"),
    };
}

async function findOneByName(
    items: unknown,
    name: string,
    label: string,
    keys = ["name"],
): Promise<AnyRecord | null> {
    const rows = (Array.isArray(items) ? items : []) as Array<{ name: string; archived?: boolean }>;
    const match = matchByName(rows, name, { includeArchived: true, matchKeys: keys });
    if (match.kind === "many") {
        throw new AmbiguousNameError(
            label,
            name,
            match.matches.map((m) => ref(label, m)),
        );
    }
    return match.kind === "one" ? match.entity : null;
}

export function entryIds(
    ctx: Context,
    entry: unknown,
    fallback: AnyRecord,
): Record<string, string | undefined> {
    const row = entry as AnyRecord;
    return {
        workspaceId: ctx.workspaceId,
        userId: str(row.userId) || str(fallback.userId),
        entryId: idOf(entry),
        projectId: str(row.projectId) || str(fallback.projectId),
        taskId: str(row.taskId) || str(fallback.taskId),
    };
}

/** The day to review after an entry was written: the day it starts on in the account's time zone. */
export function reviewArgsFromEntry(entry: unknown, fallback: AnyRecord, timeZone?: string): AnyRecord | undefined {
    const start = entryStart((entry as AnyRecord) ?? fallback) || str(fallback.start);
    if (!start) return undefined;
    return { date: timeZone && !Number.isNaN(Date.parse(start)) ? dayIn(start, timeZone) : start.slice(0, 10) };
}

function entryStart(entry: AnyRecord): string {
    return str(entry.start) || str((entry.timeInterval as AnyRecord | undefined)?.start);
}

export function normalizeDate(value: string): string {
    validateDatePrefix(value);
    return /^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T00:00:00.000Z` : value;
}

export function validateDatePrefix(value: string): string {
    const date = /^(\d{4}-\d{2}-\d{2})/.exec(value)?.[1];
    if (!date) return value;
    const probe = new Date(`${date}T00:00:00.000Z`);
    if (Number.isNaN(probe.getTime()) || probe.toISOString().slice(0, 10) !== date) {
        throw new TypeError(
            `Date ${JSON.stringify(date)} is not a real calendar date; provide a valid YYYY-MM-DD prefix.`,
        );
    }
    return value;
}

export function ref(type: string, value: unknown, fallbackName?: string): EntityRef {
    const row = (value ?? {}) as AnyRecord;
    const name = str(row.name) || str(row.description) || fallbackName;
    return { type, id: idOf(value), ...(name ? { name } : {}) };
}

function pushChanged(changed: ChangeSet, bucket: Bucket, value: EntityRef): void {
    if (!value.id) return;
    changed[bucket] ??= [];
    changed[bucket].push(value);
}

export function mergeChanged(...sets: Array<ChangeSet | undefined>): ChangeSet {
    const out: ChangeSet = {};
    for (const set of sets) {
        if (!set) continue;
        for (const bucket of ["created", "updated", "deleted", "reused"] as const) {
            if (set[bucket]?.length) out[bucket] = [...(out[bucket] ?? []), ...set[bucket]];
        }
    }
    return out;
}

export function idOf(value: unknown): string {
    if (typeof value === "string") return value;
    if (!value || typeof value !== "object") return "";
    return str((value as AnyRecord).id) || str((value as AnyRecord)._id);
}

export function str(value: unknown): string {
    return typeof value === "string" ? value.trim() : "";
}

export function strictOptionalBoolean(value: unknown, field: string): boolean | undefined {
    if (value === undefined) return undefined;
    if (typeof value !== "boolean") throw new TypeError(`${field} must be a boolean`);
    return value;
}

function validatedProjectColor(value: unknown): string | undefined {
    if (value === undefined) return undefined;
    if (typeof value !== "string" || !/^#[0-9a-fA-F]{6}$/.test(value)) {
        throw new TypeError("invalid color: provide a six-digit RGB hex value such as #4caf50");
    }
    return value;
}

export function arrayOfStrings(value: unknown): string[] {
    return Array.isArray(value)
        ? value
              .filter((item): item is string => typeof item === "string" && item.trim() !== "")
              .map((item) => item.trim())
        : [];
}
