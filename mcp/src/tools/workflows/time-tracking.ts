import { clockifyErrorDetail, isClockifyRateLimitRefusal } from "@apet97/clockify115-sdk/errors";
import { type ClockifyApi } from "@apet97/clockify115-sdk/requests";
import { isBillableWork, refusedEntryFields } from "@apet97/clockify115-sdk/timer";
import { timeEntryUpdate } from "@apet97/clockify115-sdk/updates";
import { z } from "zod";

import { zNumberLike, zStringList } from "../../arg-shapes.js";
import { dispatchedWrite, type EntityRef, InvalidToolArguments, PartialWorkflowError, provesNotApplied, replacingWrite, successResult, type SuccessEnvelope, timerNotes } from "../../result.js";
import {
    GuidedError,
    isRequiredField,
    missingRequiredFields,
    missingRequiredFieldsError,
    type RequiredField,
} from "../../workspace-diagnostics.js";
import { mayChangeBillable, newEntryBillable } from "../billable.js";
import { droppedFromEntry } from "../kept-flags.js";
import { confirmNoneRuns, confirmRunning, findRunningEntry, stopObservedTimer, stopRunningTimer, type StopOutcome } from "../timer-stop.js";
import { checkBounds, instantMs, refuseLocalTimes, workedInterval } from "../worked-interval.js";

import {
    arrayOfStrings,
    entryIds,
    findEntryForFix,
    idOf,
    mergeChanged,
    ref,
    resolveProjectId,
    resolveTagId,
    resolveTaskAcrossProjects,
    resolveTaskId,
    reviewArgsFromEntry,
    selfId,
    str,
    strictOptionalBoolean,
} from "./resolve.js";
import type { AnyRecord, Warning } from "./types.js";
import type { WorkflowContext as Context } from "./types.js";

type CreateTimeEntryRequest = Exclude<ClockifyApi.CreateTimeEntryRequest, { body: unknown }> & { start: string };
type PreparedEntry = { body: CreateTimeEntryRequest } & Pick<Awaited<ReturnType<typeof newEntryBillable>>, "warningsFor">;

export function timeEntryInputSchema({ finished }: { finished: boolean }) {
    const schema: Record<string, z.ZodType> = {
        start: z.string().optional(),
        description: z.string().optional(),
        project: z.string().optional(),
        project_id: z.string().optional(),
        task: z.string().optional(),
        task_id: z.string().optional(),
        tag: z.string().optional(),
        tag_ids: zStringList(z.array(z.string())).optional(),
        billable: z.boolean().optional(),
    };
    if (finished) {
        schema.end = z.string().optional();
        schema.duration_seconds = zNumberLike(z.number().int().min(1)).optional();
        schema.durationSeconds = zNumberLike(z.number().int().min(1)).optional();
    }
    return schema;
}

async function requiredFieldsMissing(ctx: Context, entry: CreateTimeEntryRequest, fresh = false): Promise<RequiredField[]> {
    const access = await ctx.workspaceAccess?.(fresh ? { fresh: true } : undefined).catch(() => undefined);
    return missingRequiredFields(access, entry);
}

async function refuseMissingRequiredFields(ctx: Context, entry: CreateTimeEntryRequest): Promise<void> {
    if ((await requiredFieldsMissing(ctx, entry)).length === 0) return;
    const missing = await requiredFieldsMissing(ctx, entry, true);
    if (missing.length > 0) throw missingRequiredFieldsError(missing);
}

function requiredFieldsRefusal(err: unknown, entry: Pick<CreateTimeEntryRequest, "projectId" | "taskId">): RequiredField[] {
    return refusedEntryFields(err).filter(
        (field) => !(field === "project" && entry.projectId) && !(field === "task" && entry.taskId),
    );
}

async function createEntry(ctx: Context, body: CreateTimeEntryRequest, beforeResend?: () => Promise<void>) {
    try {
        return await dispatchedWrite(() => ctx.client.timeEntries.create(body), beforeResend);
    } catch (err) {
        const refused = requiredFieldsRefusal(err, body);
        throw refused.length > 0 ? missingRequiredFieldsError(refused) : err;
    }
}

export async function logWork(ctx: Context, args: AnyRecord) {
    const { body, warningsFor } = await prepareEntryBody(ctx, args, true);
    await refuseMissingRequiredFields(ctx, body);
    const entry = await createEntry(ctx, body);
    const ids = entryIds(ctx, entry, { ...body });
    const reviewArgs = reviewArgsFromEntry(entry, { ...body }, (await ctx.calendar?.())?.timeZone);
    return successResult(
        "clockify_log_work",
        entry,
        { workspaceId: ctx.workspaceId },
        {
            entity: "entry",
            ids,
            changed: { created: [ref("entry", entry, str(body.description))] },
            warnings: warningsFor(entry),
            next: [
                {
                    tool: "clockify_review_day",
                    ...(reviewArgs ? { args: reviewArgs } : {}),
                    reason: "Review the day after logging work.",
                },
                {
                    tool: "clockify_fix_entry",
                    args: { entry_id: ids.entryId },
                    reason: "Adjust this entry if any details are wrong.",
                },
            ],
        },
    );
}

export async function startWork(ctx: Context, args: AnyRecord) {
    const prepared = await prepareTimer(ctx, args);
    if (Date.parse(prepared.body.start) < Date.now() && str(args.start)) await refuseHoursTwice(ctx, prepared.body.start, args);
    return startPreparedTimer(ctx, prepared, !str(args.start));
}

/** Clockify ends the running timer at the time of the request, also when the new one starts earlier: the hours between are then in both. */
async function refuseHoursTwice(ctx: Context, start: string, args: AnyRecord): Promise<void> {
    const running = await findRunningEntry(ctx, await selfId(ctx));
    if (!running) return;
    const since = running.timeInterval?.start;
    const later = since !== undefined && Date.parse(start) < Date.parse(since);
    throw new GuidedError("conflict",
        `A timer runs since ${since}: ${JSON.stringify(running.description ?? "")} (entry ${running.id}). A start would end it now and not at ${start}, so the time between would count twice. Nothing was started.`,
        later
            ? { hint: "The running timer started after the new start. Ask the user which time is right, and correct or stop that timer first.", retryable: false }
            : { hint: "clockify_switch_work with the same input ends the running timer at the new start.", tool: "clockify_switch_work", args, retryable: false });
}

function prepareTimer(ctx: Context, args: AnyRecord) {
    return prepareEntryBody(ctx, { ...args, start: str(args.start) || new Date().toISOString() }, false);
}

async function startPreparedTimer(ctx: Context, { body, warningsFor }: PreparedEntry, startWasDefaulted: boolean) {
    const entry = await createEntry(ctx, body, () => confirmNoneRuns(ctx));
    const ids = entryIds(ctx, entry, { ...body });
    const missing = timerNotes().flatMap((note) => note.missing).filter(isRequiredField);
    return successResult(
        "clockify_start_work",
        entry,
        {
            workspaceId: ctx.workspaceId,
            ...(startWasDefaulted ? { startWasDefaulted: true, resolvedStart: body.start } : {}),
        },
        {
            entity: "entry",
            ids,
            changed: { created: [ref("entry", entry, str(body.description))] },
            warnings: warningsFor(entry),
            next: [
                ...(missing.length > 0
                    ? [
                          {
                              tool: "clockify_fix_entry",
                              args: { entry_id: ids.entryId },
                              reason: `Set ${missing.join(", ")} so that the timer can be stopped.`,
                          },
                      ]
                    : []),
                {
                    tool: "clockify_stop_work",
                    reason: "Stop this timer when the work session is finished.",
                },
                {
                    tool: "clockify_switch_work",
                    reason: "Switch to another work item without manually stopping first.",
                },
            ],
        },
    );
}


/** Resolve the project, task and tag references an entry body needs, scoping a task name to `scopeFallback` when no project was given. */
async function resolveWorkRefs(
    ctx: Context,
    args: AnyRecord,
    scopeFallback = "",
): Promise<{ projectId: string; taskId: string; tagIds: string[] }> {
    let projectId =
        str(args.project_id) ||
        (str(args.project) ? await resolveProjectId(ctx, str(args.project)) : "");
    let taskId = str(args.task_id);
    if (!taskId && str(args.task)) {
        const scope = projectId || scopeFallback;
        if (scope) taskId = await resolveTaskId(ctx, scope, str(args.task));
        else ({ projectId, taskId } = await resolveTaskAcrossProjects(ctx, str(args.task)));
    }
    const tagIds = [...arrayOfStrings(args.tag_ids)];
    if (str(args.tag)) tagIds.push(await resolveTagId(ctx, str(args.tag)));
    return { projectId, taskId, tagIds };
}

const STOP_FIELDS = ["project", "task", "tag", "description"] as const;

export async function stopWork(ctx: Context, args: AnyRecord) {
    await refuseLocalTimes(ctx, args);
    checkBounds({ end: str(args.end) });
    const userId = await selfId(ctx);
    const end = str(args.end) || new Date().toISOString();
    let outcome: StopOutcome;
    let repaired: EntityRef | undefined;
    let warnings: Warning[] = [];
    try {
        if (STOP_FIELDS.some((field) => str(args[field]))) {
            let running = await findRunningEntry(ctx, userId);
            if (running) {
                const { updated, body, entryId, warnings: kept } = await updateEntry(ctx, running, { ...args, end: undefined });
                warnings = kept;
                repaired = { ...ref("entry", updated, body.description ?? ""), id: entryId };
                await confirmRunning(ctx, userId, running.id);
                running = { ...running, ...updated };
            }
            outcome = await stopObservedTimer(ctx, userId, end, running);
        } else {
            outcome = await stopRunningTimer(ctx, userId, end);
        }
    } catch (err) {
        throw repaired ? keepRepair(err, repaired) : err;
    }
    return stopReceipt(ctx, userId, outcome, warnings);
}

/** The timer that was read no longer runs ({@link confirmRunning}). */
function timerChanged(err: unknown): boolean {
    return err instanceof GuidedError && err.code === "conflict";
}

function keepRepair(err: unknown, repaired: EntityRef): PartialWorkflowError {
    const refused = !timerChanged(err) && (err instanceof GuidedError || provesNotApplied(err));
    const updated = [refused ? { ...repaired, state: "running" } : repaired];
    if (err instanceof PartialWorkflowError) return new PartialWorkflowError(err.message, err.cause, mergeChanged(err.changed, { updated }));
    return new PartialWorkflowError(
        `Entry ${repaired.id}: the fields were set, but the timer was not stopped: ${err instanceof GuidedError ? err.message : clockifyErrorDetail(err)}`,
        err,
        { updated },
    );
}

function stopReceipt(ctx: Context, userId: string, outcome: StopOutcome, warnings: Warning[] = []) {
    if (!outcome.running) {
        return successResult(
            "clockify_stop_work",
            { stopped: false, reason: "no timer running" },
            { workspaceId: ctx.workspaceId, userId },
            { entity: "entry", ids: { workspaceId: ctx.workspaceId, userId } },
        );
    }
    const entry = outcome.entry;
    const ids = entryIds(ctx, entry, { userId });
    return successResult(
        "clockify_stop_work",
        entry,
        { workspaceId: ctx.workspaceId, userId },
        {
            entity: "entry",
            ids,
            changed: { updated: [ref("entry", entry)] },
            warnings,
            next: [{ tool: "clockify_review_day", reason: "Review the day after stopping work." }],
        },
    );
}

type SwitchStopPhaseState =
    | { readonly kind: "stop_failed"; readonly warning: Warning }
    | { readonly kind: "no_timer_running"; readonly envelope: SuccessEnvelope }
    | { readonly kind: "timer_stopped"; readonly envelope: SuccessEnvelope };

export async function switchWork(ctx: Context, args: AnyRecord) {
    const prepared = await prepareTimer(ctx, args), { body } = prepared;
    const userId = await selfId(ctx);
    const running = str(args.start) ? await findRunningEntry(ctx, userId) : undefined;
    const startMs = Date.parse(body.start);
    if (running?.timeInterval?.start && startMs < Date.parse(running.timeInterval.start)) {
        throw new Error("Invalid start: the switch cannot precede the running timer's start.");
    }
    const now = new Date();
    const stopAt = startMs > now.getTime() ? now.toISOString() : body.start;
    let stopPhase: SwitchStopPhaseState;
    try {
        const outcome = running === undefined
            ? await stopRunningTimer(ctx, userId, stopAt)
            : await stopObservedTimer(ctx, userId, stopAt, running);
        const envelope = stopReceipt(ctx, userId, outcome).structuredContent;
        stopPhase = { kind: outcome.running ? "timer_stopped" : "no_timer_running", envelope };
    } catch (err) {
        // Another timer runs, or Clockify refused the stop for a field of the entry: a start would end that timer without it.
        // Clockify's rate limit refused the stop each time: nothing is applied, so the whole call can be repeated later.
        if (err instanceof PartialWorkflowError || err instanceof GuidedError || isClockifyRateLimitRefusal(err)) throw err;
        stopPhase = {
            kind: "stop_failed",
            warning: {
                code: "stop_failed",
                message: "The stop was not confirmed. Check the previous timer in the time-entry list.",
            },
        };
    }
    let started: SuccessEnvelope;
    try {
        started = (await startPreparedTimer(ctx, prepared, !str(args.start))).structuredContent;
    } catch (err) {
        const stopNote =
            stopPhase.kind === "stop_failed"
                ? "could not stop the previous timer"
                : stopPhase.kind === "no_timer_running"
                  ? "no timer was running"
                  : `the previous timer was stopped (entry ${stopPhase.envelope.ids?.entryId})`;
        throw new PartialWorkflowError(
            `switch_work: ${stopNote}, but starting the new timer failed: ${clockifyErrorDetail(err)}`,
            err,
            stopPhase.kind === "timer_stopped" ? { updated: stopPhase.envelope.changed?.updated?.map(
                (entry) => ({ ...entry, state: "stopped" }),
            ) ?? [] } : undefined,
        );
    }
    const stopped = stopPhase.kind === "stop_failed" ? null : stopPhase.envelope;
    const warnings: Warning[] = [...(stopPhase.kind === "stop_failed" ? [stopPhase.warning] : []), ...(started.warnings ?? [])];
    return successResult(
        "clockify_switch_work",
        { status: "ok", stopped, started },
        { workspaceId: ctx.workspaceId },
        {
            entity: "entry",
            ids: started.ids ?? { workspaceId: ctx.workspaceId },
            changed: mergeChanged(
                stopped?.changed,
                started.changed,
            ),
            warnings,
            next: [
                {
                    tool: "clockify_stop_work",
                    reason: "Stop the newly started timer when finished.",
                },
            ],
        },
    );
}

export async function fixEntry(ctx: Context, args: AnyRecord) {
    await refuseLocalTimes(ctx, args);
    checkBounds({ start: str(args.start), end: str(args.end) });
    for (const bound of ["start_after", "start_before"]) if (str(args[bound])) instantMs(bound, str(args[bound]));
    const { updated, body, entryId, warnings } = await updateEntry(ctx, await findEntryForFix(ctx, args), args);
    const fallback = { workspaceId: ctx.workspaceId, timeEntryId: entryId, ...body };
    const ids = entryIds(ctx, updated, fallback);
    const reviewArgs = reviewArgsFromEntry(updated, fallback, (await ctx.calendar?.())?.timeZone);
    return successResult(
        "clockify_fix_entry",
        updated,
        { workspaceId: ctx.workspaceId },
        {
            entity: "entry",
            ids,
            changed: { updated: [ref("entry", updated, body.description ?? "")] },
            warnings,
            next: [
                {
                    tool: "clockify_review_day",
                    ...(reviewArgs ? { args: reviewArgs } : {}),
                    reason: "Review the affected day.",
                },
            ],
        },
    );
}

async function updateEntry(ctx: Context, entry: ClockifyApi.TimeEntry, args: AnyRecord) {
    const requestedBillable = strictOptionalBoolean(args.billable, "billable");
    const clearProject = strictOptionalBoolean(args.clear_project, "clear_project") === true;
    const clearTask = clearProject || strictOptionalBoolean(args.clear_task, "clear_task") === true;
    const taskGiven = str(args.task) !== "" || str(args.task_id) !== "";
    if (clearProject && (str(args.project) !== "" || str(args.project_id) !== "" || taskGiven)) {
        throw new Error("clear_project cannot be combined with project, project_id, task or task_id");
    }
    if (clearTask && taskGiven) throw new Error("clear_task cannot be combined with task or task_id");
    const target = { workspaceId: ctx.workspaceId, timeEntryId: idOf(entry) };
    // One named tag joins the others. Only tag_ids gives the whole list: "add the tag meeting" must not take off the rest.
    const tagsReplaced = Array.isArray(args.tag_ids);
    let allowed: Promise<boolean> | undefined;
    const mayChange = () => allowed ??= mayChangeBillable(ctx);
    const nextDescription = args.new_description ?? args.description;
    const build = async (current: ClockifyApi.TimeEntry) => {
        const { projectId, taskId, tagIds } = await resolveWorkRefs(ctx, args, str(current.projectId));
        const patch = {
            start: str(args.start) || undefined,
            end: str(args.end) || undefined,
            description: nextDescription == null ? undefined : str(nextDescription),
            // Time that gets its first project is like new time on it: see isBillableWork. For a caller who may not change the
            // flag it stays, and the answer says so.
            billable: requestedBillable ?? (projectId && !current.projectId &&
                await isBillableWork(ctx.client, { workspaceId: ctx.workspaceId, projectId, taskId }) && await mayChange() ? true : undefined),
            projectId: projectId || undefined,
            taskId: taskId || undefined,
            tagIds: tagsReplaced ? tagIds : tagIds.length > 0 ? [...new Set([...(current.tagIds ?? []), ...tagIds])] : undefined,
        };
        const body = timeEntryUpdate.body(current, patch);
        const taskRemoved = !clearTask && !taskId && timeEntryUpdate.changed(current, patch).includes("taskId");
        if (clearProject) delete body.projectId;
        if (clearTask) delete body.taskId;
        return { body, taskRemoved, moved: body.projectId !== undefined && body.projectId !== str(current.projectId) };
    };
    let latest = await build(entry);
    const updated = await replacingWrite(
        async () => latest = await build(await ctx.client.timeEntries.get(target)),
        ({ body }) => ctx.client.timeEntries.update({ ...target, body }),
        latest,
    ).catch((err: unknown) => {
        const refused = requiredFieldsRefusal(err, latest.body);
        throw refused.length > 0 ? missingRequiredFieldsError(refused) : err;
    });
    const { body, taskRemoved, moved } = latest;
    const warnings: Warning[] = taskRemoved ? [{
        code: "task_removed",
        message: "The entry's task belonged to its old project, so it was removed. Pass task to set one in the new project.",
    }] : [];
    warnings.push(...droppedFromEntry(body, ["taskId", "tagIds"], updated));
    if (moved && body.projectId && requestedBillable === undefined) {
        const billable = await isBillableWork(ctx.client, { workspaceId: ctx.workspaceId, projectId: body.projectId, taskId: body.taskId ?? undefined });
        if (billable === undefined) {
            warnings.push({
                code: "billable_unknown",
                message: `The new project or its task could not be read, so it is not known whether the time is billable. The entry stays ${updated.billable === true ? "" : "not "}billable.`,
            });
        } else if (billable !== (updated.billable === true)) {
            const kept = billable
                ? "The new project is billable, but the entry stays not billable, so no invoice has it."
                : "The new project is not billable, but the entry stays billable.";
            const change = await mayChange()
                ? `Pass billable: ${billable} to change that.`
                : "Only administrators may change that in this workspace. Ask a workspace owner or admin.";
            warnings.push({ code: "billable_kept", message: `${kept} ${change}` });
        }
    }
    return { updated, body, warnings, entryId: target.timeEntryId };
}

async function prepareEntryBody(
    ctx: Context,
    args: AnyRecord,
    requireEnd: boolean,
): Promise<PreparedEntry> {
    await refuseLocalTimes(ctx, args);
    const asked = strictOptionalBoolean(args.billable, "billable");
    let start = str(args.start);
    let end = str(args.end);
    const { durationSeconds } = args;
    const lengthName = args.duration_seconds === undefined ? "durationSeconds" : "duration_seconds";
    const seconds = args[lengthName];
    if (requireEnd && typeof seconds === "number") {
        if (typeof durationSeconds === "number" && durationSeconds !== seconds) {
            throw new InvalidToolArguments(`duration_seconds ${seconds} and durationSeconds ${durationSeconds} do not agree. Give one of them.`);
        }
        ({ start, end } = workedInterval({ start, end }, seconds, lengthName));
    }
    if (!start)
        throw new Error(
            "start is required for clockify_log_work; use duration_seconds with end or clockify_start_work for a running timer",
        );
    checkBounds({ start, end });
    if (requireEnd && !end)
        throw new Error(
            "end or duration_seconds is required for clockify_log_work; use clockify_start_work for a running timer",
        );
    const { projectId, taskId, tagIds } = await resolveWorkRefs(ctx, args);
    const { fields, warningsFor } = await newEntryBillable(ctx, asked, { projectId, taskId });
    const request: CreateTimeEntryRequest = {
        workspaceId: ctx.workspaceId,
        start,
        ...(end ? { end } : {}),
        description: str(args.description),
        ...(projectId ? { projectId } : {}),
        ...(taskId ? { taskId } : {}),
        ...(tagIds.length ? { tagIds } : {}),
        ...fields,
    };
    return { body: request, warningsFor };
}
