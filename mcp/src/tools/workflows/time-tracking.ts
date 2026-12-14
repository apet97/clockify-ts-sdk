import { classifyWriteOutcome, clockifyErrorDetail } from "@apet97/clockify115-sdk/errors";
import { type ClockifyApi } from "@apet97/clockify115-sdk/requests";
import { refusedEntryFields } from "@apet97/clockify115-sdk/timer";
import { timeEntryUpdate } from "@apet97/clockify115-sdk/updates";
import { z } from "zod";

import { zNumberLike, zStringList } from "../../arg-shapes.js";
import { dispatchedWrite, type EntityRef, PartialWorkflowError, successResult, type SuccessEnvelope } from "../../result.js";
import {
    GuidedError,
    missingRequiredFields,
    missingRequiredFieldsError,
    requiredFieldsMessage,
    ROLE_SETTINGS,
    type RequiredField,
} from "../../workspace-diagnostics.js";
import { findRunningEntry, stopObservedTimer, stopRunningTimer, type StopOutcome } from "../timer-stop.js";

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
    str,
    strictOptionalBoolean,
} from "./resolve.js";
import type { AnyRecord, Warning } from "./types.js";
import type { WorkflowContext as Context } from "./types.js";

type CreateTimeEntryRequest = Exclude<ClockifyApi.CreateTimeEntryRequest, { body: unknown }> & { start: string };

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

const REQUIRED_FIELD_ARGS: Record<RequiredField, string> = {
    project: "project",
    task: "task",
    tag: "tag",
    description: "description",
};

async function requiredFieldsMissing(ctx: Context, entry: CreateTimeEntryRequest, fresh = false): Promise<RequiredField[]> {
    const access = await ctx.workspaceAccess?.(fresh ? { fresh: true } : undefined).catch(() => undefined);
    return missingRequiredFields(access, entry);
}

/** A finished entry that lacks a required field is refused before the write. The settings are read again first, so a rule that was lifted does not block. */
async function refuseMissingRequiredFields(ctx: Context, entry: CreateTimeEntryRequest): Promise<void> {
    if ((await requiredFieldsMissing(ctx, entry)).length === 0) return;
    const missing = await requiredFieldsMissing(ctx, entry, true);
    if (missing.length > 0) throw missingRequiredFieldsError(missing);
}

/** Clockify's refusal of an entry that lacks a required field, in the words of the setting. */
function requiredFieldsRefusal(err: unknown, entry: { projectId?: string | undefined; taskId?: string | undefined }): RequiredField[] {
    // Clockify gives the same answer for an archived project and a finished task; those were supplied, so they are not missing.
    return refusedEntryFields(err).filter(
        (field) => !(field === "project" && entry.projectId) && !(field === "task" && entry.taskId),
    );
}

function setOnEntryHint(fields: readonly RequiredField[]): string {
    const setting = ROLE_SETTINGS.requiredFields;
    return `Set ${fields.map((field) => REQUIRED_FIELD_ARGS[field]).join(", ")} on the entry with clockify_fix_entry. The rule is "${setting.name}" (${setting.where}); only a workspace owner or admin can change it.`;
}

async function createEntry(ctx: Context, body: CreateTimeEntryRequest) {
    try {
        return await dispatchedWrite(ctx.client.timeEntries.create(body));
    } catch (err) {
        const refused = requiredFieldsRefusal(err, body);
        throw refused.length > 0 ? missingRequiredFieldsError(refused) : err;
    }
}

export async function logWork(ctx: Context, args: AnyRecord) {
    const body = await prepareEntryBody(ctx, args, true);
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
    const body = await prepareTimer(ctx, args);
    return startPreparedTimer(ctx, body, !str(args.start));
}

function prepareTimer(ctx: Context, args: AnyRecord) {
    return prepareEntryBody(ctx, { ...args, start: str(args.start) || new Date().toISOString() }, false);
}

async function startPreparedTimer(ctx: Context, body: CreateTimeEntryRequest, startWasDefaulted: boolean) {
    const entry = await createEntry(ctx, body);
    const ids = entryIds(ctx, entry, { ...body });
    // Clockify starts a timer without the required fields and refuses to stop it until they are set.
    const missing = await requiredFieldsMissing(ctx, body);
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
            ...(missing.length > 0
                ? {
                      warnings: [
                          {
                              code: "required_field_missing",
                              message: `${requiredFieldsMessage(missing)} The timer is running, but it cannot be stopped until they are set. ${setOnEntryHint(missing)}`,
                          },
                      ],
                  }
                : {}),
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

async function timerUserId(ctx: Context) {
    return ctx.currentUserId ? ctx.currentUserId() : idOf(await ctx.client.users.getCurrentUser());
}

const STOP_FIELDS = ["project", "task", "tag", "description"] as const;

export async function stopWork(ctx: Context, args: AnyRecord) {
    const userId = await timerUserId(ctx);
    const end = str(args.end) || new Date().toISOString();
    let outcome: StopOutcome;
    let repaired: EntityRef | undefined;
    try {
        if (STOP_FIELDS.some((field) => str(args[field]))) {
            // The fields go on the running entry first: Clockify refuses to stop a timer that lacks a required one.
            // The end stays out of that update, so the stop below is the one write that ends the entry.
            const running = await findRunningEntry(ctx, userId);
            if (running) {
                const { updated, body, entryId } = await updateEntry(ctx, running, { ...args, end: undefined });
                // An acknowledged update can come back with an empty body; the ID sent is the one changed.
                repaired = { ...ref("entry", updated, body.description ?? ""), id: entryId };
            }
            outcome = await stopObservedTimer(ctx, userId, end, running);
        } else {
            outcome = await stopRunningTimer(ctx, userId, end);
        }
    } catch (err) {
        const failure = (await refusedStop(ctx, userId, err)) ?? err;
        throw repaired ? keepRepair(failure, repaired) : failure;
    }
    return stopReceipt(ctx, userId, outcome);
}

/**
 * The fields were set on the running entry before the stop failed; the error keeps that change in `changed`. The entry
 * is said to be running only when Clockify refused the stop; a lost answer may have stopped it.
 */
function keepRepair(err: unknown, repaired: EntityRef): PartialWorkflowError {
    const refused = err instanceof GuidedError || classifyWriteOutcome(err) === "definitely-failed";
    const updated = [refused ? { ...repaired, state: "running" } : repaired];
    if (err instanceof PartialWorkflowError) return new PartialWorkflowError(err.message, err.cause, mergeChanged(err.changed, { updated }));
    return new PartialWorkflowError(
        `Entry ${repaired.id}: the fields were set, but the timer was not stopped: ${err instanceof GuidedError ? err.message : clockifyErrorDetail(err)}`,
        err,
        { updated },
    );
}

/** A timer that lacks a required field cannot be stopped; say which field, and how to set it. */
async function refusedStop(ctx: Context, userId: string, err: unknown): Promise<GuidedError | undefined> {
    const cause = err instanceof PartialWorkflowError ? err.cause : err;
    const fields = requiredFieldsRefusal(cause, {});
    if (fields.length === 0) return undefined;
    const running = await findRunningEntry(ctx, userId).catch(() => null);
    const missing = running ? fields.filter((field) => !(field === "project" && running.projectId) && !(field === "task" && running.taskId)) : fields;
    if (missing.length === 0) return undefined;
    return missingRequiredFieldsError(missing, {
        hint: `${setOnEntryHint(missing)} Then stop the timer again.`,
        ...(running ? { tool: "clockify_fix_entry", args: { entry_id: running.id } } : {}),
    });
}

function stopReceipt(ctx: Context, userId: string, outcome: StopOutcome) {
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
            next: [{ tool: "clockify_review_day", reason: "Review the day after stopping work." }],
        },
    );
}

type SwitchStopPhaseState =
    | { readonly kind: "stop_failed"; readonly warning: Warning }
    | { readonly kind: "no_timer_running"; readonly envelope: SuccessEnvelope }
    | { readonly kind: "timer_stopped"; readonly envelope: SuccessEnvelope };

export async function switchWork(ctx: Context, args: AnyRecord) {
    const body = await prepareTimer(ctx, args);
    const userId = await timerUserId(ctx);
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
        // A timer that cannot be stopped stays the running one; starting another would hide it.
        const refused = await refusedStop(ctx, userId, err);
        if (refused) throw refused;
        if (err instanceof PartialWorkflowError) throw err;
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
        started = (await startPreparedTimer(ctx, body, !str(args.start))).structuredContent;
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
    const { updated, body, entryId, taskRemoved } = await updateEntry(ctx, await findEntryForFix(ctx, args), args);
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
            ...(taskRemoved
                ? {
                      warnings: [
                          {
                              code: "task_removed",
                              message:
                                  "The entry's task belonged to its old project, so it was removed. Pass task to set one in the new project.",
                          },
                      ],
                  }
                : {}),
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
    const entryId = idOf(entry);
    let projectId =
        str(args.project_id) ||
        (str(args.project) ? await resolveProjectId(ctx, str(args.project)) : "");
    const taskScopeProjectId = projectId || str(entry.projectId);
    let taskId = str(args.task_id);
    if (!taskId && str(args.task)) {
        if (taskScopeProjectId) taskId = await resolveTaskId(ctx, taskScopeProjectId, str(args.task));
        else ({ projectId, taskId } = await resolveTaskAcrossProjects(ctx, str(args.task)));
    }
    const tagsSupplied = Array.isArray(args.tag_ids) || str(args.tag) !== "";
    const tagIds = [...arrayOfStrings(args.tag_ids)];
    if (str(args.tag)) tagIds.push(await resolveTagId(ctx, str(args.tag)));
    const nextDescription = args.new_description ?? args.description;
    const body = timeEntryUpdate.body(entry, {
        start: str(args.start) || undefined,
        end: str(args.end) || undefined,
        description: nextDescription == null ? undefined : str(nextDescription),
        billable: requestedBillable,
        projectId: projectId || undefined,
        taskId: taskId || undefined,
        tagIds: tagsSupplied ? tagIds : undefined,
    });
    // The PUT replaces the entry: a project or task left out of it is removed. A task belongs to one project, so a
    // new project without a task removes the old one, which Clockify would refuse.
    const taskRemoved = !clearTask && !taskId && Boolean(projectId) && projectId !== str(entry.projectId) && Boolean(body.taskId);
    if (clearProject) delete body.projectId;
    if (clearTask || taskRemoved) delete body.taskId;
    const request: ClockifyApi.UpdateTimeEntriesRequest = {
        workspaceId: ctx.workspaceId,
        timeEntryId: entryId,
        body,
    };
    const updated = await dispatchedWrite(ctx.client.timeEntries.update(request)).catch((err: unknown) => {
        const refused = requiredFieldsRefusal(err, body);
        throw refused.length > 0 ? missingRequiredFieldsError(refused) : err;
    });
    return { updated, body, entryId, taskRemoved };
}

async function prepareEntryBody(
    ctx: Context,
    args: AnyRecord,
    requireEnd: boolean,
): Promise<CreateTimeEntryRequest> {
    const billable = strictOptionalBoolean(args.billable, "billable");
    let start = str(args.start);
    let end = str(args.end) || (requireEnd ? "" : undefined);
    const durationSeconds =
        typeof args.duration_seconds === "number" ? args.duration_seconds : args.durationSeconds;
    if (!start && typeof durationSeconds === "number") {
        const endMs = Date.parse(end || new Date().toISOString());
        if (Number.isNaN(endMs)) throw new Error("invalid end: not a valid ISO 8601 timestamp");
        start = new Date(endMs - durationSeconds * 1000).toISOString();
        // A duration alone means work that has just ended.
        if (requireEnd && !end) end = new Date(endMs).toISOString();
    }
    if (!start)
        throw new Error(
            "start is required for clockify_log_work; use duration_seconds with end or clockify_start_work for a running timer",
        );
    if (Number.isNaN(Date.parse(start))) throw new Error("invalid start: not a valid ISO 8601 timestamp");
    if (requireEnd && !end)
        throw new Error(
            "end is required for clockify_log_work; use clockify_start_work for a running timer",
        );
    if (typeof end === "string" && end && Number.isNaN(Date.parse(end))) {
        throw new Error(`invalid end ${JSON.stringify(end)}: not a valid ISO 8601 timestamp`);
    }
    let projectId =
        str(args.project_id) ||
        (str(args.project) ? await resolveProjectId(ctx, str(args.project)) : "");
    let taskId = str(args.task_id);
    if (!taskId && str(args.task)) {
        if (projectId) taskId = await resolveTaskId(ctx, projectId, str(args.task));
        else ({ projectId, taskId } = await resolveTaskAcrossProjects(ctx, str(args.task)));
    }
    const tagIds = [...arrayOfStrings(args.tag_ids)];
    if (str(args.tag)) tagIds.push(await resolveTagId(ctx, str(args.tag)));
    const request: CreateTimeEntryRequest = {
        workspaceId: ctx.workspaceId,
        start,
        ...(end ? { end } : {}),
        description: str(args.description),
        ...(projectId ? { projectId } : {}),
        ...(taskId ? { taskId } : {}),
        ...(tagIds.length ? { tagIds } : {}),
        ...(billable !== undefined ? { billable } : {}),
    };
    return request;
}
