import { leftBehindNote, runComposition, type CompositionStep } from "clockify-sdk-ts-115/compose";
import { resolveRelativeDay } from "clockify-sdk-ts-115/dates";
import { classifyWriteOutcome, type WriteOutcomeClassification } from "clockify-sdk-ts-115/errors";
import { iterAll } from "clockify-sdk-ts-115/iter";
import { type ClockifyApi, type ClockifyRequestBody } from "clockify-sdk-ts-115/requests";
import { looksLikeClockifyId, matchByName } from "clockify-sdk-ts-115/resolve";

import { dispatchedWrite, PartialWorkflowError, successResult } from "../../result.js";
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

    // Build the create-or-reuse steps and run them transactionally: if a later
    // required step fails, the entities CREATED so far roll back (archive-first /
    // DONE-first, since active deletes 400) so a partial run never orphans.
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
                        // active client delete 400s — archive (body envelope) then delete
                        const current = await ctx.client.clients.get({
                            workspaceId: ctx.workspaceId,
                            clientId: cid,
                        });
                        if (typeof current.name !== "string" || current.name.length === 0) {
                            throw new Error("client rollback requires the current client name");
                        }
                        const body: ClockifyRequestBody<ClockifyApi.UpdateClientsRequest> = {
                            name: current.name,
                            archived: true,
                            ...(typeof current.address === "string"
                                ? { address: current.address }
                                : {}),
                            ...(typeof current.email === "string" ? { email: current.email } : {}),
                            ...(typeof current.note === "string" ? { note: current.note } : {}),
                        };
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
            if (projectId) return { kind: "done" }; // supplied by id — neither created nor reused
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
                    // active project delete 400s — archive then delete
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
        // required: an explicitly-requested task that can't be created rolls back the
        // created client/project rather than leaving a half-built package behind.
        const taskWrite = createTracker();
        steps.push({
            label: "task",
            classifyFailure: taskWrite.classify,
            required: true,
            run: async () => {
                if (upsert) {
                    const listed = await collectPagedList((page) =>
                        ctx.client.tasks.list({
                            workspaceId: ctx.workspaceId,
                            projectId,
                            name: taskName,
                            page,
                            "page-size": 200,
                        }),
                    );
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
                        // active task delete 400s — mark DONE then delete
                        const current = await ctx.client.tasks.get({
                            workspaceId: ctx.workspaceId,
                            projectId: pid,
                            taskId: tid,
                        });
                        const currentName =
                            typeof current.name === "string" && current.name.length > 0
                                ? current.name
                                : taskName;
                        if (!currentName) {
                            throw new Error("task rollback requires the current task name");
                        }
                        if (
                            current.assigneeIds !== undefined &&
                            !isStringArray(current.assigneeIds)
                        ) {
                            throw new Error(
                                "task rollback requires assigneeIds to contain only strings",
                            );
                        }
                        if (
                            current.userGroupIds !== undefined &&
                            !isStringArray(current.userGroupIds)
                        ) {
                            throw new Error(
                                "task rollback requires userGroupIds to contain only strings",
                            );
                        }
                        if (
                            current.budgetEstimate !== undefined &&
                            (!Number.isFinite(current.budgetEstimate) ||
                                typeof current.budgetEstimate !== "number")
                        ) {
                            throw new Error("task rollback requires budgetEstimate to be finite");
                        }
                        const body: ClockifyRequestBody<ClockifyApi.UpdateTasksRequest> = {
                            name: currentName,
                            status: "DONE",
                            ...(typeof current.assigneeId === "string"
                                ? { assigneeId: current.assigneeId }
                                : {}),
                            ...(isStringArray(current.assigneeIds)
                                ? { assigneeIds: current.assigneeIds }
                                : {}),
                            ...(typeof current.billable === "boolean"
                                ? { billable: current.billable }
                                : {}),
                            ...(typeof current.budgetEstimate === "number"
                                ? { budgetEstimate: current.budgetEstimate }
                                : {}),
                            ...(typeof current.estimate === "string"
                                ? { estimate: current.estimate }
                                : {}),
                            ...(isStringArray(current.userGroupIds)
                                ? { userGroupIds: current.userGroupIds }
                                : {}),
                        };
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
        // best-effort: a tag is decorative — a tag failure warns, it never nukes the package.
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

// Account wall clock can be UTC+14. Include one more second for the exclusive whole-second bound.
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
    // Use the per-server single-flight memo (fetched at most once) when present;
    // fall back to a direct call for hand-built contexts.
    const userId = ctx.currentUserId
        ? await ctx.currentUserId()
        : idOf(await ctx.client.users.getCurrentUser());
    const matchesEntry = (entry: ClockifyApi.TimeEntry): boolean => {
        const description = entry.description.trim();
        if (exact && description !== exact) return false;
        if (contains && !description.includes(contains)) return false;
        return true;
    };
    // Stream the user's entries instead of buffering ALL of them: keep only the
    // matches, throw the moment a SECOND match appears (ambiguous), and bound the
    // scan so a huge history can't drain unbounded into memory. A real entry past
    // row 200 is still findable; iterAll honors the Last-Page header.
    const MAX_FIX_ENTRIES = 10_000;
    const request: Omit<ClockifyApi.ListForUserTimeEntriesRequest, "page" | "page-size"> = {
        workspaceId: ctx.workspaceId,
        userId,
        start: str(args.start_after) || "1970-01-01T00:00:00.000Z",
        end: str(args.start_before) || new Date(Date.now() + LATEST_STARTED_ENTRY_OFFSET_MS).toISOString(),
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
        if (matchesEntry(entry)) {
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

export function summarizeEntries(entries: ClockifyApi.TimeEntry[], args: AnyRecord) {
    const sorted = [...entries].sort(
        (a, b) =>
            Date.parse(a.timeInterval.start ?? "") - Date.parse(b.timeInterval.start ?? ""),
    );
    const issues: Array<{ code: string; entry_id?: string }> = [];
    let totalSeconds = 0;
    for (const entry of sorted) {
        const startMs = Date.parse(entry.timeInterval.start ?? "");
        const endValue = entry.timeInterval.end ?? "";
        const endMs = endValue ? Date.parse(endValue) : Date.now();
        if (!Number.isNaN(startMs) && !Number.isNaN(endMs) && endMs > startMs)
            totalSeconds += Math.round((endMs - startMs) / 1000);
        if (!str(entry.description))
            issues.push({ code: "missing_description", entry_id: idOf(entry) });
        if (!str(entry.projectId)) issues.push({ code: "missing_project", entry_id: idOf(entry) });
        if (!endValue) issues.push({ code: "running_entry", entry_id: idOf(entry) });
    }
    // `>= 0`, not `> 0`: the schema advertises `.int().min(0)`, so 0 is a valid
    // "totals only" request and must not silently fall back to the 15 default.
    const maxRows = typeof args.max_rows === "number" && args.max_rows >= 0 ? args.max_rows : 15;
    // `args` must mirror the target tool's inputSchema — the MCP SDK's z.object
    // strips unknown keys, so an `entry_id` handed to clockify_stop_work (schema
    // `{ end? }`) is silently dropped. Carry the id in `reason` on that branch.
    const returnedIssues = issues.slice(0, maxRows);
    const suggestedActions = returnedIssues.map((issue) => {
        const running = issue.code === "running_entry";
        return {
            tool: running ? "clockify_stop_work" : "clockify_fix_entry",
            ...(!running && issue.entry_id ? { args: { entry_id: issue.entry_id } } : {}),
            reason: issue.entry_id
                ? `Resolve ${issue.code} on entry ${issue.entry_id}.`
                : `Resolve ${issue.code}.`,
        };
    });
    return {
        totals: {
            entries: entries.length,
            seconds: totalSeconds,
            hours: Math.round((totalSeconds / 3600) * 100) / 100,
            runningEntries: issues.filter((issue) => issue.code === "running_entry").length,
        },
        issueCounts: { totalIssues: issues.length, returnedIssues: returnedIssues.length, rowLimit: maxRows },
        issues: returnedIssues,
        suggestedActions,
        entries: args.include_entries ? sorted.slice(0, maxRows) : undefined,
    };
}

export function dateRange(action: string, args: AnyRecord): { start: string; end: string; source: "range" | "date" | "week_start" | "utc_default" } {
    if (args.start !== undefined || args.end !== undefined) {
        if (!str(args.start) || !str(args.end)) {
            throw new Error(`invalid range: ${!str(args.start) ? "start" : "end"} is required with the other boundary`);
        }
        // Validate the explicit range the same way the single-date path
        // does, instead of letting a date-only or malformed value reach
        // the wire as an opaque 400. normalizeDate widens "YYYY-MM-DD" to
        // a full ISO instant.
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
    // Resolve relative words ("yesterday", "last monday") + YYYY-MM-DD server-side;
    // an empty input means today. resolveRelativeDay is the ONLY authority on what
    // a day is, and every value it returns is already a real calendar day. Do not
    // fall back to the raw input when it returns undefined: that reinstates the
    // value it just rejected, and `new Date` does not reject an impossible day —
    // it ROLLS it forward, so "2026-02-30" became a silent review of 2026-03-02.
    // Only input that fails to parse at all raised an error, which left the
    // dangerous half (a wrong but real day, reported under the requested date)
    // passing silently.
    const raw = resolveRelativeDay(new Date(), rawInput ? { date: rawInput } : {});
    if (raw === undefined) {
        // Reject with a clear, field-named message. The "invalid" wording keeps
        // the receipt's stable error code at invalid_request.
        const field = str(args.date) ? "date" : "week_start";
        throw new Error(
            `invalid ${field} ${JSON.stringify(rawInput)}; use YYYY-MM-DD or a relative day like "yesterday" or "last monday"`,
        );
    }
    const source = str(args.date) ? "date" : str(args.week_start) ? "week_start" : "utc_default";
    const day = new Date(`${raw}T00:00:00.000Z`);
    if (action === "clockify_review_week") {
        const start = new Date(day);
        start.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
        const end = new Date(start);
        end.setUTCDate(start.getUTCDate() + 7);
        return { start: start.toISOString(), end: end.toISOString(), source };
    }
    const end = new Date(day);
    end.setUTCDate(day.getUTCDate() + 1);
    return { start: day.toISOString(), end: end.toISOString(), source };
}

/**
 * Resolve a name to an id, or throw. A 24-hex value is trusted as an id (the
 * happy path, no list call). Otherwise the name is matched (case-insensitive via
 * findOneByName); a miss THROWS rather than shipping the unverified name to the
 * wire as an id — the old `?? { id: value }` fallback 404'd at best and could hit
 * a different entity at worst.
 */
function notFound(noun: string, value: string): Error {
    return new Error(
        `no ${noun} named ${JSON.stringify(value)} (not found); pass a 24-character id or an exact name`,
    );
}

/**
 * Shared body for the per-entity name→id resolvers: id-passthrough → list →
 * match-by-name → throw. `keys` defaults to `["name"]`; an ambiguous match throws
 * AmbiguousNameError (→ clarification receipt) and a miss throws notFound. The
 * `list` thunk is only invoked for a name (a 24-hex id short-circuits first).
 */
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
    );
}

export function resolveTaskId(ctx: Context, projectId: string, value: string): Promise<string> {
    if (!projectId)
        throw new Error("project_id or project is required when resolving task by name");
    return resolveByName(value, "task", () =>
        collectPagedList((page) =>
            ctx.client.tasks.list({
                workspaceId: ctx.workspaceId,
                projectId,
                name: value,
                page,
                "page-size": 200,
            }),
        ),
    );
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
                ctx.client.expenseCategories.list({
                    workspaceId: ctx.workspaceId,
                    page,
                    "page-size": 200,
                }),
            {
                pageSize: 200,
                // Preserve the response-aware promise until the pager reads Last-Page;
                // awaiting before unwrapping would discard the authoritative header.
                getItems: expenseCategoryEnvelopeItems,
            },
        ),
    );
}

export function resolvePolicyId(ctx: Context, value: string): Promise<string> {
    return resolveByName(value, "time-off policy", () =>
        collectPagedList((page) =>
            // The generated request types `page` as a string (the winning source declares
            // it so); send strings to match, keeping a typed call without a cast.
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
    );
}

/**
 * Thrown when a name matches more than one entity. Carries the real candidate
 * ids so `runWorkflow` can surface a grounded `clarification` receipt (a "did you
 * mean?" success envelope) instead of a dead-end error. The caller re-invokes with
 * the chosen id rather than guessing a name.
 */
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

/**
 * Judges a work-package step's failure by its create: a throw before the create
 * was sent (a lookup, an ambiguous name, a missing argument) left nothing on
 * Clockify; once it was sent, `classifyWriteOutcome` decides whether the entity
 * may exist anyway (timeout, connection error, 5xx), so the failure note never
 * claims a clean workspace it cannot vouch for.
 */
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
    // Match through the SDK's canonical matchByName so name-matching semantics
    // (case-insensitive exact, multi-key) live in ONE place across the SDK, CLI, and
    // MCP — no parallel matcher to drift. includeArchived:true preserves this path's
    // prior no-archived-filter behavior (the name-filtered lists are active-only anyway).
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

export function reviewArgsFromEntry(entry: unknown, fallback: AnyRecord): AnyRecord | undefined {
    const start = entryStart((entry as AnyRecord) ?? fallback) || str(fallback.start);
    return start ? { date: start.slice(0, 10) } : undefined;
}

function entryStart(entry: AnyRecord): string {
    return str(entry.start) || str((entry.timeInterval as AnyRecord | undefined)?.start);
}

/**
 * Reject an impossible YYYY-MM-DD prefix, then widen a date-only value to
 * midnight UTC.
 *
 * `new Date("2026-02-30T00:00:00.000Z")` rolls over to 2 March rather than
 * failing, so a shape-valid but impossible date used to reach the wire as a
 * different day than the caller wrote. Full timestamps need the same prefix
 * check. The round-trip below is the same check the CLI's
 * `promoteDateBoundary` and the review workflow already apply. Invoice and
 * expense normalization uses it here; time-off reuses the exported prefix
 * validator without changing a DAYS-policy date-only value.
 *
 * "provide" keeps the receipt code `invalid_request`: the date is the caller's
 * to fix, not something to retry.
 */
export function normalizeDate(value: string): string {
    validateDatePrefix(value);
    return /^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T00:00:00.000Z` : value;
}

/** Validate a leading calendar date without changing its wire representation. */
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

function strictOptionalBoolean(value: unknown, field: string): boolean | undefined {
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

function isStringArray(value: unknown): value is string[] {
    return Array.isArray(value) && value.every((item) => typeof item === "string");
}

export function arrayOfStrings(value: unknown): string[] {
    return Array.isArray(value)
        ? value
              .filter((item): item is string => typeof item === "string" && item.trim() !== "")
              .map((item) => item.trim())
        : [];
}
