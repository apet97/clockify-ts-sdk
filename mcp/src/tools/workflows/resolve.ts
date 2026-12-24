import { policy } from "@apet97/clockify115-sdk/behavior";
import { leftBehindNote, runComposition, type CompositionStep } from "@apet97/clockify115-sdk/compose";
import { entryListBounds, entryStartsIn, localPeriod, startOfDayIn } from "@apet97/clockify115-sdk/dates";
import type { WriteOutcomeClassification } from "@apet97/clockify115-sdk/errors";
import { IntentResolutionError, readProjectTasks, resolveIntentRef, similarRecords, type IntentLookup, type ResolvedIntentRef } from "@apet97/clockify115-sdk/intents";
import { iterAll, RepeatedPageError } from "@apet97/clockify115-sdk/iter";
import { type ClockifyApi } from "@apet97/clockify115-sdk/requests";
import { looksLikeClockifyId, matchByName } from "@apet97/clockify115-sdk/resolve";
import { clientUpdate, projectUpdate, taskUpdate } from "@apet97/clockify115-sdk/updates";

import { accountNow, dayIn, type CalendarContext } from "../../calendar.js";
import { AmbiguousNameError, dispatchedWrite, InvalidToolArguments, PartialWorkflowError, provesNotApplied, replacingWrite, successResult } from "../../result.js";
import {
    GuidedError,
    isForbidden,
    type RequiredField,
    ROLE_SETTINGS,
    taskLookupRestricted,
    userLookupRestricted,
    workspacePlan,
} from "../../workspace-diagnostics.js";
import { withoutMemberRates } from "../member-rates.js";
import { userRefHelpers } from "../user-refs.js";

import { pastDay } from "./given-day.js";
import type { AnyRecord, Bucket, ChangeSet, EntityRef, NextAction, RecoveryHint, Warning } from "./types.js";
import type { WorkflowContext as Context } from "./types.js";

/** The warning for what the call asked of a project that exists: this tool creates or reuses a project and does not change one. */
function keptByProject(
    project: AnyRecord,
    asked: { billable: boolean | undefined; isPublic: boolean | undefined; color: string | undefined; clientId?: string; client?: string },
): Warning[] {
    const client = str(project.clientName);
    const sameClient = asked.clientId ? asked.clientId === project.clientId
        : !asked.client || (client !== "" && matchByName([{ name: client }], asked.client).kind === "one");
    const differs = [
        ...(asked.billable !== undefined && asked.billable !== project.billable ? [`billable: ${String(project.billable)}`] : []),
        ...(asked.isPublic !== undefined && asked.isPublic !== project.public ? [`is_public: ${String(project.public)}`] : []),
        ...(asked.color !== undefined && asked.color.toLowerCase() !== str(project.color).toLowerCase() ? [`color: ${str(project.color)}`] : []),
        ...(sameClient ? [] : [`client: ${client || str(project.clientId) || "none"}`]),
    ];
    return differs.length === 0 ? [] : [{
        code: "project_not_changed",
        message: `The project exists and keeps ${differs.join(", ")}. This tool does not change a project: use clockify_projects_update.`,
    }];
}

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

    const asked = { billable, isPublic, color };
    const kept: Warning[] = [];
    if (projectId && (clientId || str(args.client) || Object.values(asked).some((value) => value !== undefined))) {
        const project: AnyRecord = { ...await ctx.client.projects.get({ workspaceId: ctx.workspaceId, projectId }) };
        [data.project] = withoutMemberRates([project]).data;
        kept.push(...keptByProject(project, { ...asked, clientId, client: str(args.client) }));
        clientId = str(project.clientId);
    }

    const steps: CompositionStep[] = [];

    if (!projectId && !clientId && str(args.client)) {
        const clientName = str(args.client);
        const found = upsert ? await findReusable(ctx, { kind: "client", name: clientName }) : undefined;
        const clientWrite = createTracker();
        steps.push({
            label: "client",
            classifyFailure: clientWrite.classify,
            required: true,
            run: async () => {
                if (found) {
                    clientId = idOf(found);
                    data.client = found;
                    pushChanged(changed, "reused", ref("client", found));
                    return { kind: "done", reused: [ref("client", found)] };
                }
                clientWrite.sending();
                const created = await dispatchedWrite(() => ctx.client.clients.create({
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
                        const target = { workspaceId: ctx.workspaceId, clientId: cid };
                        await replacingWrite(
                            async () => clientUpdate.body(await ctx.client.clients.get(target), { archived: true }),
                            (body) => ctx.client.clients.update({ ...target, body }),
                        );
                        pushChanged(changed, "updated", { ...r, state: "archived" });
                        await dispatchedWrite(() => ctx.client.clients.delete(target));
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
                const found = await findReusable(ctx, { kind: "project", name: projectName, ...(clientId && { clientId }) });
                if (found) {
                    projectId = idOf(found);
                    [data.project] = withoutMemberRates([found]).data;
                    kept.push(...keptByProject(found, asked));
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
            const created = await dispatchedWrite(() => ctx.client.projects.create(request));
            projectId = idOf(created);
            data.project = created;
            const r = ref("project", created, projectName);
            pushChanged(changed, "created", r);
            const pid = projectId;
            return {
                kind: "done",
                created: [r],
                undo: async () => {
                    const target = { workspaceId: ctx.workspaceId, projectId: pid };
                    // A project PUT replaces the record, and on Free it must send isPublic: true
                    // (updateProject.free-plan-public), so the builder carries the read and fills the plan rule.
                    await replacingWrite(
                        async () => projectUpdate.body(await ctx.client.projects.get(target), { name: projectName, archived: true },
                            { plan: await workspacePlan(ctx.workspaceAccess, ctx.workspaceId) }),
                        (body) => ctx.client.projects.update({ ...target, body }),
                    );
                    pushChanged(changed, "updated", { ...r, state: "archived" });
                    await dispatchedWrite(() => ctx.client.projects.delete(target));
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
                if (upsert) {
                    const found = await findReusable(ctx, { kind: "task", name: taskName, projectId });
                    if (found) {
                        taskId = idOf(found);
                        data.task = found;
                        pushChanged(changed, "reused", ref("task", found));
                        return { kind: "done", reused: [ref("task", found)] };
                    }
                }
                taskWrite.sending();
                const created = await dispatchedWrite(() => ctx.client.tasks.create({
                    workspaceId: ctx.workspaceId,
                    projectId,
                    name: taskName,
                }));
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
                        const target = { workspaceId: ctx.workspaceId, projectId: pid, taskId: tid };
                        await replacingWrite(
                            async () => taskUpdate.body(await ctx.client.tasks.get(target), { status: "DONE" }),
                            (body) => ctx.client.tasks.update({ ...target, body }),
                        );
                        pushChanged(changed, "updated", { ...r, state: "DONE" });
                        await dispatchedWrite(() => ctx.client.tasks.delete(target));
                    },
                };
            },
        });
    }

    const tagNames = [...arrayOfStrings(args.tags), ...(str(args.tag) ? [str(args.tag)] : [])];
    for (const name of tagNames) {
        const existing = upsert ? await findReusable(ctx, { kind: "tag", name }) : undefined;
        const tagWrite = createTracker();
        steps.push({
            label: `tag:${name}`,
            classifyFailure: tagWrite.classify,
            required: false,
            run: async () => {
                const found = existing ?? (upsert && tags.find((tag) => matchByName([{ name: str((tag as AnyRecord).name) }], name).kind === "one"));
                if (found) {
                    tagIds.push(idOf(found));
                    tags.push(found);
                    pushChanged(changed, "reused", ref("tag", found));
                    return { kind: "done", reused: [ref("tag", found)] };
                }
                tagWrite.sending();
                const created = await dispatchedWrite(() => ctx.client.tags.create({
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
                        await dispatchedWrite(() => ctx.client.tags.delete({ workspaceId: ctx.workspaceId, tagId }));
                    },
                };
            },
        });
    }

    const outcome = await runComposition(steps);
    if (outcome.status.kind === "failed") {
        const error = outcome.status.error;
        if (error instanceof AmbiguousNameError && error.noun === "task"
            && !outcome.created.length && !outcome.status.rollbackWarnings.length && !outcome.warnings.length) throw error;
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

    return successResult(
        "clockify_create_work_package",
        data,
        { workspaceId: ctx.workspaceId },
        {
            entity: "work_package",
            ids,
            changed,
            warnings: [...kept, ...outcome.warnings],
            next: packageNext(projectId, taskId, tagIds),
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

const LATEST_STARTED_ENTRY_OFFSET_MS = policy.dates.fixOffset;
const MAX_FIX_ENTRIES = policy.paging.fixEntries;
const DEFAULT_ISSUE_ROWS = 15;
const LISTED_CANDIDATES = 5;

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
    const userId = await selfId(ctx);
    const matchesEntry = (entry: ClockifyApi.TimeEntry): boolean => {
        const description = entry.description?.trim() ?? "";
        if (exact && description !== exact) return false;
        if (contains && !description.includes(contains)) return false;
        return true;
    };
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
    let scanned = 0, cut = false;
    for await (const entry of iterAll<
        ClockifyApi.ListForUserTimeEntriesRequest,
        ClockifyApi.TimeEntry
    >(
        (pageRequest) => ctx.client.timeEntries.listForUser(pageRequest),
        request,
        {
            pageSize: policy.paging.fixSize,
            onPartialPage() { throw new Error("The time entry list is incomplete, so a match may not be unique; retry, or provide entry_id"); },
        },
    )) {
        if (scanned >= MAX_FIX_ENTRIES) {
            throw new Error(
                `scanned the maximum of ${MAX_FIX_ENTRIES} time entries without a unique match; narrow the window with start_after/start_before, or provide entry_id`,
            );
        }
        scanned++;
        if (entryStartsIn(entry, window) && matchesEntry(entry)) matches.push(entry);
        // The page that shows the second match is read to its end, and no other one is read for more matches.
        cut = matches.length === LISTED_CANDIDATES || (matches.length > 1 && scanned % policy.paging.fixSize === 0);
        if (cut) break;
    }
    if (matches.length > 1) {
        throw new AmbiguousNameError("entry", exact || contains,
            matches.map((entry) => ({ type: "entry", id: idOf(entry), name: `${entry.timeInterval.start} ${str(entry.description)}`.trim() })),
            `More than one entry matches. Which one?${cut ? " There can be more than these: narrow the search with start_after and start_before." : ""}`, "entry_id");
    }
    if (matches.length !== 1)
        throw new Error(
            `expected exactly one matching entry, found ${matches.length}; provide entry_id`,
        );
    return matches[0]!;
}

const startMs = (entry: ClockifyApi.TimeEntry) => Date.parse(entry.timeInterval.start);

function resumeStart(entry: ClockifyApi.TimeEntry, before: ClockifyApi.TimeEntry | undefined, issue?: string): string | undefined {
    const ms = startMs(entry);
    if (Number.isNaN(ms)) return undefined;
    const instant = new Date(ms).toISOString().replace(/\.000Z$/, "Z");
    if (issue) return `${instant}#${idOf(entry)}#${issue}`;
    return before && startMs(before) === ms ? `${instant}#${idOf(entry)}` : instant;
}

const ISSUE_CODES = ["missing_description", "missing_project", "missing_task", "missing_tag", "running_entry"] as const;

/**
 * A review start as a window start and, for one that names an entry ("<instant>#<entry id>"), a test for the entries
 * of that instant that come before the entry in review order, which the review leaves out. Review order is by start,
 * then by id, so the entries of one instant keep one order from page to page. A start that also names an issue
 * ("<instant>#<entry id>#<issue code>") leaves out the entry's issues before that one too; an issue code the review
 * does not know leaves out none of them.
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

const ISSUE_DESCRIPTION_CHARS = 80;

interface IssueEntry { entry_id: string; start: string; local_start?: string; description?: string }

/** What tells a person which entry an issue is about. Clockify's local time has no offset, so it does not replace the start. */
function issueEntry(entry: ClockifyApi.TimeEntry): IssueEntry {
    const text = Array.from(str(entry.description).replace(/\s+/g, " "));
    const { start, zonedStart } = entry.timeInterval;
    return {
        entry_id: idOf(entry),
        start,
        ...(zonedStart && { local_start: zonedStart }),
        ...(text.length > 0 && { description: text.length > ISSUE_DESCRIPTION_CHARS ? `${text.slice(0, ISSUE_DESCRIPTION_CHARS - 1).join("")}…` : text.join("") }),
    };
}

export function summarizeEntries(
    entries: ClockifyApi.TimeEntry[],
    args: AnyRecord,
    required: readonly RequiredField[] = [],
    skipsIssue: (entryId: string, code: string) => boolean = () => false,
) {
    const sorted = [...entries].sort((a, b) => startMs(a) - startMs(b) || (idOf(a) < idOf(b) ? -1 : idOf(a) > idOf(b) ? 1 : 0));
    const issues: Array<{ code: string } & IssueEntry> = [];
    let totalSeconds = 0;
    const included = { breakSecondsIncluded: 0, runningSecondsIncluded: 0 };
    for (const entry of sorted) {
        const startMs = Date.parse(entry.timeInterval.start);
        const endValue = entry.timeInterval.end ?? "";
        const endMs = endValue ? Date.parse(endValue) : Date.now();
        if (!Number.isNaN(startMs) && !Number.isNaN(endMs) && endMs > startMs) {
            const seconds = Math.round((endMs - startMs) / 1000);
            totalSeconds += seconds;
            if (entry.type === "BREAK") included.breakSecondsIncluded += seconds;
            if (!endValue) included.runningSecondsIncluded += seconds;
        }
        const lacks: Record<(typeof ISSUE_CODES)[number], boolean> = {
            missing_description: !str(entry.description),
            missing_project: !str(entry.projectId),
            missing_task: required.includes("task") && !str(entry.taskId),
            missing_tag: required.includes("tag") && !entry.tagIds?.length,
            running_entry: !endValue,
        };
        const shown = issueEntry(entry);
        for (const code of ISSUE_CODES) if (lacks[code] && !skipsIssue(shown.entry_id, code)) issues.push({ code, ...shown });
    }
    const maxRows = typeof args.max_rows === "number" && args.max_rows >= 0 ? args.max_rows : DEFAULT_ISSUE_ROWS;
    const returnedIssues = issues.slice(0, maxRows);
    const suggestedActions = returnedIssues.map((issue) => {
        const running = issue.code === "running_entry";
        const entry = running ? sorted.find((item) => idOf(item) === issue.entry_id) : undefined;
        const needs = running ? required.filter((field) => entry && !hasField(entry, field)) : [FIX_INPUT[issue.code]!];
        return {
            tool: running ? "clockify_stop_work" : "clockify_fix_entry",
            ...(!running && { args: { entry_id: issue.entry_id } }),
            ...(needs.length > 0 && { needs }),
            reason: `Resolve ${issue.code} on entry ${issue.entry_id}.`,
        };
    });
    // The entries of the returned issues come first, then the others up to max_rows.
    const withIssue = new Set(returnedIssues.map((issue) => issue.entry_id));
    const shownEntries = new Set([...sorted.filter((entry) => withIssue.has(idOf(entry))), ...sorted.filter((entry) => !withIssue.has(idOf(entry)))].slice(0, maxRows));
    const resumeAt = returnedIssues.length;
    const resume = resumeAt > 0 ? issues[resumeAt] : undefined;
    const resumeIndex = resume ? sorted.findIndex((item) => idOf(item) === resume.entry_id) : -1;
    const resumeIssue = resume && issues[resumeAt - 1]!.entry_id === resume.entry_id ? resume.code : undefined;
    return {
        totals: {
            entries: entries.length,
            seconds: totalSeconds,
            hours: Math.round((totalSeconds / 3600) * 100) / 100,
            // Clockify's reports count breaks as time too (live-break-reports.json), so the total keeps them and says so.
            ...Object.fromEntries(Object.entries(included).filter(([, seconds]) => seconds > 0)),
            runningEntries: issues.filter((issue) => issue.code === "running_entry").length,
        },
        issueCounts: { totalIssues: issues.length, returnedIssues: returnedIssues.length, rowLimit: maxRows },
        remaining: {
            start: resumeIndex >= 0 ? resumeStart(sorted[resumeIndex]!, sorted[resumeIndex - 1], resumeIssue) : undefined,
            issues: issues.length - resumeAt,
        },
        issues: returnedIssues,
        suggestedActions,
        entries: args.include_entries ? sorted.filter((entry) => shownEntries.has(entry)) : undefined,
    };
}

const isDay = (value: unknown) => /^\d{4}-\d{2}-\d{2}$/.test(str(value));

/** A plain end date is the last day of the range, so the range ends at the next midnight. */
const afterDay = (end: string, given: unknown) => isDay(given) ? new Date(Date.parse(end) + 86_400_000).toISOString() : end;

/**
 * The days a review covers, as UTC midnights of the account's calendar days; reviewWindow turns them into instants.
 * Which day is "today" and which day a week starts on come from the calendar (the account's time zone and week start).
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
        const end = afterDay(normalizeDate(str(args.end)), args.end);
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
    const raw = pastDay((calendar ? accountNow(calendar) : new Date()).toISOString().slice(0, 10), rawInput);
    if (raw === undefined) {
        const field = str(args.date) ? "date" : "week_start";
        throw new Error(
            `invalid ${field} ${JSON.stringify(rawInput)}; use YYYY-MM-DD or a relative day like "yesterday" or "last monday"`,
        );
    }
    const source = str(args.date) ? "date" : str(args.week_start) ? "week_start" : calendar && calendar.timeZone !== "UTC" ? "account_today" : "utc_default";
    const day = new Date(`${raw}T00:00:00.000Z`);
    if (action === "clockify_review_week") {
        const { start, end } = localPeriod(raw, { timeZone: "UTC", period: "week", ...(calendar && { weekStart: calendar.weekStart }) });
        return { start, end, source };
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
        range.source === "range" && !isDay(given) ? value : startOfDayIn(value.slice(0, 10), timeZone);
    return { start: instant(range.start, args.start), end: instant(range.end, args.end) };
}

const labels = {
    project: "project", client: "client", tag: "tag", task: "task", user: "user",
    category: "expense category", policy: "time-off policy",
} as const;

function lookup(ctx: Context, input: IntentLookup): Promise<ResolvedIntentRef>;
function lookup(ctx: Context, input: IntentLookup, allowMissing: true): Promise<ResolvedIntentRef | undefined>;
async function lookup(
    ctx: Context, input: IntentLookup, allowMissing = false,
): Promise<ResolvedIntentRef | undefined> {
    try {
        return await resolveIntentRef(ctx.client, ctx.workspaceId, input);
    } catch (error) {
        if (!(error instanceof IntentResolutionError)) throw error;
        if (error.cause instanceof RepeatedPageError) throw error.cause;
        const value = input.name ?? input.value;
        const label = labels[input.kind];
        if (error.kind === "ambiguous") {
            throw new AmbiguousNameError(label, value, error.candidates.map((item) => ref(label, item)));
        }
        if (error.kind === "not-found") {
            if (error.candidates.length) {
                const ids = error.candidates.slice(0, LISTED_CANDIDATES).map(({ id }) => id).join(", ");
                throw new GuidedError("not_found", `the ${label} named ${JSON.stringify(value)} is archived (${ids}), and a name finds active records only`, {
                    hint: "Pass the ID to read it. New work needs an active record or another name.", retryable: false,
                });
            }
            if (allowMissing) return undefined;
            const missing = `no ${label} named ${JSON.stringify(value)} (not found)`;
            const similar = await similarRecords(ctx.client, ctx.workspaceId, input);
            if (similar.length > 0) {
                const names = similar.map((item) => `${JSON.stringify(item.name)} (${item.id})`).join(", ");
                throw new AmbiguousNameError(label, value, similar.map((item) => ref(label, item)), `${missing}. Did you mean ${names}?`);
            }
            const message = `${missing}; pass a 24-character id or an exact name`;
            if (input.kind === "project") {
                throw new GuidedError("not_found", message, {
                    hint: "No project you can see has that name. A private project is visible only to its members: ask its manager or an admin to add you under Projects > the project > Access. clockify_tools_search finds the tool that lists your projects.",
                    retryable: false,
                });
            }
            if (input.kind === "task") {
                const setting = ROLE_SETTINGS.createTasks;
                throw new GuidedError("not_found", message, {
                    hint: `No task on the project has that name. To add it, call clockify_tasks_create; the role needs "${setting.name}" (${setting.where}).`,
                    tool: "clockify_tasks_create",
                    args: { projectId: input.projectId, name: value },
                    retryable: false,
                });
            }
            if (input.kind === "user") {
                throw new GuidedError("not_found", message, { hint: "clockify_users_list lists the people of the workspace with their IDs.", tool: "clockify_users_list", retryable: false });
            }
            throw new Error(message);
        }
        if (error.reason === "access") {
            if (error.fallbackError instanceof Error) throw error.fallbackError;
            if (input.kind === "user") throw userLookupRestricted(value, error.cause);
            if (input.kind === "task" && input.projectId) {
                const tried = ["the project's task list (refused)", projectRead(error.refused)];
                const own = await tasksOfOwnEntries(ctx, input.projectId, tried);
                const match = matchByName(own, value);
                if (match.kind !== "none") {
                    const rows = match.kind === "one" ? [match.entity] : match.matches;
                    throw new AmbiguousNameError("task", value, rows.map((item) => ref("task", item)),
                        "Your time entries mention this task name, but the project's task list could not be verified. Which task_id should I use?");
                }
                throw taskLookupRestricted(value, tried, error.cause);
            }
        }
        throw new GuidedError("invalid_request", error.message, {
            hint: `Pass the 24-character ID for the ${label} in this workspace.`, retryable: false,
        }, { cause: error });
    }
}

async function findReusable(ctx: Context, input: IntentLookup & { name: string }): Promise<AnyRecord | undefined> {
    return (await lookup(ctx, input, true))?.record;
}

async function resolveId(ctx: Context, input: IntentLookup): Promise<string> {
    return (await lookup(ctx, input)).id;
}

export function resolveClientId(ctx: Context, value: string): Promise<string> {
    return resolveId(ctx, { kind: "client", value });
}

export function resolveProjectId(ctx: Context, value: string): Promise<string> {
    return resolveId(ctx, { kind: "project", value });
}

export function resolveTaskId(ctx: Context, projectId: string, value: string): Promise<string> {
    if (!projectId) throw new Error("project_id or project is required when resolving task by name");
    return resolveId(ctx, { kind: "task", projectId, value });
}

export function resolveTagId(ctx: Context, value: string): Promise<string> {
    return resolveId(ctx, { kind: "tag", value });
}

export function resolveExpenseCategoryId(ctx: Context, value: string): Promise<string> {
    return resolveId(ctx, { kind: "category", value });
}

export function resolvePolicyId(ctx: Context, value: string): Promise<string> {
    return resolveId(ctx, { kind: "policy", value });
}

/** The ID of the policy that a request names. The list that finds a name also has the unit, so a period in the other unit is refused before anybody confirms it. */
export async function resolvePolicyFor(ctx: Context, value: string, { start, end }: { start: string; end?: string | undefined }): Promise<string> {
    const { id, record } = await lookup(ctx, { kind: "policy", value });
    const hasTime = /^\d{4}-\d{2}-\d{2}T/.test(start);
    if (record?.timeUnit === "DAYS" && (end || hasTime)) {
        throw new InvalidToolArguments(`The policy ${JSON.stringify(value)} counts days: give start as a day (YYYY-MM-DD) and days, without end.`);
    }
    if (record?.timeUnit === "HOURS" && !hasTime) {
        throw new InvalidToolArguments(`The policy ${JSON.stringify(value)} counts hours: give start and end as times with a zone, such as 2027-01-04T09:00:00Z, without days.`);
    }
    return id;
}

export function resolveUserId(ctx: Context, value: string): Promise<string> {
    return resolveId(ctx, { kind: "user", value });
}

/** The IDs of several people. With two names or more, one read of the whole list finds them; a request for each could meet the rate limit. */
export async function resolveUserIds(ctx: Context, refs: readonly string[]): Promise<string[]> {
    const people = refs.filter((ref) => !looksLikeClockifyId(ref)).length < 2 ? []
        : await userRefHelpers(ctx).listUsers().catch((err: unknown) => {
            if (isForbidden(err)) return []; // resolveUserId finds the caller without the list
            throw err;
        });
    const ids: string[] = [];
    for (const ref of refs) {
        const match = looksLikeClockifyId(ref) ? undefined : matchByName(people, ref, { matchKeys: ["name", "email"] });
        ids.push(match?.kind === "one" ? match.entity.id : await resolveUserId(ctx, ref));
    }
    return ids;
}

export async function resolveTaskAcrossProjects(ctx: Context, taskName: string): Promise<{ projectId: string; taskId: string }> {
    try {
        const task = await resolveIntentRef(ctx.client, ctx.workspaceId, { kind: "task", name: taskName });
        if (!task.projectId) throw new IntentResolutionError("incomplete", "task");
        return { projectId: task.projectId, taskId: task.id };
    } catch (error) {
        if (!(error instanceof IntentResolutionError)) throw error;
        const name = JSON.stringify(taskName);
        if (error.kind === "incomplete") {
            const reason = error.reason === "cap" ? `stopped after ${error.scanned} projects` : "was incomplete";
            throw new GuidedError("invalid_request", `the search for task ${name} ${reason}, so it cannot tell which project holds it`, {
                hint: "Pass project or project_id with the task.", retryable: false,
            });
        }
        if (error.kind === "not-found") {
            throw new GuidedError("not_found", `no open task named ${name} on a project you can see`, {
                hint: "Pass project or project_id with the task. A private project is visible only to its members.",
                retryable: false,
            });
        }
        const projects = error.candidates.slice(0, LISTED_CANDIDATES).map((item) => JSON.stringify(item.projectName)).join(", ");
        throw new GuidedError("invalid_request", `multiple open tasks named ${name} on these projects: ${projects}`, {
            hint: "Pass project or project_id to say which one, or use task_id.", retryable: false,
        });
    }
}

function projectRead(refused: boolean): string {
    return `the project read with its tasks (${refused ? "refused" : "no tasks in the answer"})`;
}

export async function tasksOfProject(ctx: Context, projectId: string, tried: string[] = []): Promise<readonly unknown[] | undefined> {
    const { tasks, refused } = await readProjectTasks(ctx.client, ctx.workspaceId, projectId);
    if (!tasks) tried.push(projectRead(refused));
    return tasks;
}

async function tasksOfOwnEntries(ctx: Context, projectId: string, tried: string[]): Promise<Array<{ id: string; name: string }>> {
    const tasks = new Map<string, { id: string; name: string }>();
    try {
        const userId = await selfId(ctx);
        if (!userId) return [];
        const entries = await ctx.client.timeEntries.listForUser({
            workspaceId: ctx.workspaceId, userId, project: projectId, hydrated: true, "page-size": 200,
        });
        for (const row of entries) {
            const task = row.task;
            const id = idOf(task);
            const name = str(task?.name);
            if (!task || !id || !name || row.projectId !== projectId || row.taskId !== id) continue;
            if (("workspaceId" in row && row.workspaceId !== ctx.workspaceId) || ("userId" in row && row.userId !== userId)
                || ("workspaceId" in task && task.workspaceId !== ctx.workspaceId)
                || ("projectId" in task && task.projectId !== projectId)) continue;
            tasks.set(id, { id, name });
        }
        tried.push("your own time entries on the project (none on that task)");
    } catch (err) {
        if (!isForbidden(err)) throw err;
        tried.push("your own time entries on the project (refused)");
    }
    return [...tasks.values()];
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
        classify: (err) => (sent && !provesNotApplied(err) ? "possibly-committed" : "definitely-failed"),
    };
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

export async function selfId(ctx: Context): Promise<string> {
    return ctx.currentUserId ? await ctx.currentUserId() : idOf(await ctx.client.users.getCurrentUser());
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
