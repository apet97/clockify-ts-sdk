import { clockifyErrorDetail } from "clockify-sdk-ts-115/errors";
import { type ClockifyApi, type ClockifyRequestBody } from "clockify-sdk-ts-115/requests";
import { z } from "zod";

import { zNumberLike, zStringList } from "../../arg-shapes.js";
import { dispatchedWrite, PartialWorkflowError, successResult, type SuccessEnvelope } from "../../result.js";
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
    resolveTaskId,
    reviewArgsFromEntry,
    str,
} from "./resolve.js";
import type { AnyRecord, Warning } from "./types.js";
import type { WorkflowContext as Context } from "./types.js";

// The flattened (non-envelope) arm of the generated request union.
type CreateTimeEntryRequest = Exclude<ClockifyApi.CreateTimeEntryRequest, { body: unknown }> & { start: string };
type UpdateTimeEntryBody = ClockifyRequestBody<ClockifyApi.UpdateTimeEntriesRequest>;
type WritableCustomField = NonNullable<UpdateTimeEntryBody["customFields"]>[number];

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

export async function logWork(ctx: Context, args: AnyRecord) {
    const body = await prepareEntryBody(ctx, args, true);
    const entry = await dispatchedWrite(ctx.client.timeEntries.create(body));
    const ids = entryIds(ctx, entry, { ...body });
    const reviewArgs = reviewArgsFromEntry(entry, { ...body });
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
    const entry = await dispatchedWrite(ctx.client.timeEntries.create(body));
    const ids = entryIds(ctx, entry, { ...body });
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
            next: [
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

export async function stopWork(ctx: Context, args: AnyRecord) {
    const userId = await timerUserId(ctx);
    const outcome = await stopRunningTimer(ctx, userId, str(args.end) || new Date().toISOString());
    return stopReceipt(ctx, userId, outcome);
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
    const warnings: Warning[] = stopPhase.kind === "stop_failed" ? [stopPhase.warning] : [];
    return successResult(
        "clockify_switch_work",
        { status: "ok", stopped, started },
        { workspaceId: ctx.workspaceId },
        {
            entity: "entry",
            ids: started.ids ?? { workspaceId: ctx.workspaceId },
            // Both halves mutated: keep the stop's `updated` ref alongside the
            // start's `created` one so an agent can chain on the entry it stopped.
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
    const requestedBillable = optionalBoolean(args.billable, "billable");
    const entry = await findEntryForFix(ctx, args);
    const entryId = idOf(entry);
    const projectId =
        str(args.project_id) ||
        (str(args.project) ? await resolveProjectId(ctx, str(args.project)) : "");
    // Scope task resolution to the resolved project, falling back to the
    // entry's existing project, so a task name resolves correctly and the
    // PUT-replace update doesn't leave a stale task pointer.
    const taskScopeProjectId = projectId || str(entry.projectId);
    const taskId =
        str(args.task_id) ||
        (str(args.task) ? await resolveTaskId(ctx, taskScopeProjectId, str(args.task)) : "");
    // `tag_ids: []` asks to keep no tags, which is NOT the same as omitting the
    // argument (carry the entry's existing tags) — and an empty array looks
    // falsy either way, so record which one the caller made.
    const tagsSupplied = Array.isArray(args.tag_ids) || str(args.tag) !== "";
    const tagIds = [...arrayOfStrings(args.tag_ids)];
    if (str(args.tag)) tagIds.push(await resolveTagId(ctx, str(args.tag)));
    const start = str(args.start) || str(entry.timeInterval.start);
    const nextDescription = args.new_description ?? args.description;
    // timeEntries.update is a PUT-replace: every omitted field is wiped on the
    // live wire. Preserve each existing field from the already-fetched entry,
    // overriding only when args supply a value (mirrors how `start` is handled).
    const description = str(nextDescription ?? entry.description);
    const nextEnd = str(args.end) || str(entry.timeInterval.end);
    const nextProjectId = projectId || str(entry.projectId);
    const nextTaskId = taskId || str(entry.taskId);
    const nextTagIds = tagsSupplied ? tagIds : arrayOfStrings(entry.tagIds);
    const customFields = writableCustomFields(entry.customFieldValues);
    if (!start) throw new Error("entry start is required to update this time entry");
    const body: UpdateTimeEntryBody = {
        start,
        description,
        billable: requestedBillable ?? entry.billable === true,
        ...(nextEnd ? { end: nextEnd } : {}),
        ...(nextProjectId ? { projectId: nextProjectId } : {}),
        ...(nextTaskId ? { taskId: nextTaskId } : {}),
        ...(tagsSupplied || nextTagIds.length ? { tagIds: nextTagIds } : {}),
        ...(customFields !== undefined ? { customFields } : {}),
        ...(entry.type === "REGULAR" || entry.type === "BREAK" ? { type: entry.type } : {}),
    };
    const request: ClockifyApi.UpdateTimeEntriesRequest = {
        workspaceId: ctx.workspaceId,
        timeEntryId: entryId,
        body,
    };
    const updated = await dispatchedWrite(ctx.client.timeEntries.update(request));
    const fallback = { workspaceId: ctx.workspaceId, timeEntryId: entryId, ...body };
    const ids = entryIds(ctx, updated, fallback);
    const reviewArgs = reviewArgsFromEntry(updated, fallback);
    return successResult(
        "clockify_fix_entry",
        updated,
        { workspaceId: ctx.workspaceId },
        {
            entity: "entry",
            ids,
            changed: { updated: [ref("entry", updated, description)] },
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

async function prepareEntryBody(
    ctx: Context,
    args: AnyRecord,
    requireEnd: boolean,
): Promise<CreateTimeEntryRequest> {
    const billable = optionalBoolean(args.billable, "billable");
    let start = str(args.start);
    const end = str(args.end) || (requireEnd ? "" : undefined);
    const durationSeconds =
        typeof args.duration_seconds === "number" ? args.duration_seconds : args.durationSeconds;
    if (!start && typeof durationSeconds === "number") {
        const endMs = Date.parse(end || new Date().toISOString());
        if (Number.isNaN(endMs)) throw new Error("invalid end: not a valid ISO 8601 timestamp");
        start = new Date(endMs - durationSeconds * 1000).toISOString();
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
    // Validate any explicit end (the duration branch above only checks it
    // when start is derived); an unparseable end with a supplied start
    // otherwise reaches the wire as an opaque 400.
    if (typeof end === "string" && end && Number.isNaN(Date.parse(end))) {
        throw new Error(`invalid end ${JSON.stringify(end)}: not a valid ISO 8601 timestamp`);
    }
    const projectId =
        str(args.project_id) ||
        (str(args.project) ? await resolveProjectId(ctx, str(args.project)) : "");
    const taskId =
        str(args.task_id) ||
        (str(args.task) ? await resolveTaskId(ctx, projectId, str(args.task)) : "");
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

function optionalBoolean(value: unknown, field: string): boolean | undefined {
    if (value === undefined) return undefined;
    if (typeof value !== "boolean") throw new TypeError(`${field} must be a boolean`);
    return value;
}

function writableCustomFields(
    values: ClockifyApi.TimeEntry["customFieldValues"],
): WritableCustomField[] | undefined {
    const seenIds = new Set<string>();
    return values?.map((value, index) => {
        if (value === null || typeof value !== "object" || Array.isArray(value)) {
            throw new TypeError(`invalid customFieldValues[${index}]; an object is required`);
        }
        if (typeof value.customFieldId !== "string" || value.customFieldId.trim() === "") {
            throw new TypeError(
                `invalid customFieldValues[${index}].customFieldId; a non-empty string is required`,
            );
        }
        const customFieldId = value.customFieldId.trim();
        if (seenIds.has(customFieldId)) {
            throw new TypeError(
                `invalid duplicate customFieldId ${JSON.stringify(customFieldId)} in customFieldValues`,
            );
        }
        seenIds.add(customFieldId);
        const sourceType = value.sourceType;
        if (
            sourceType !== undefined &&
            sourceType !== "WORKSPACE" &&
            sourceType !== "PROJECT" &&
            sourceType !== "TIMEENTRY"
        ) {
            throw new TypeError(
                `invalid customFieldValues[${index}].sourceType ${JSON.stringify(sourceType)}`,
            );
        }
        return {
            customFieldId,
            ...(sourceType === "WORKSPACE" || sourceType === "PROJECT"
                ? { sourceType }
                : {}),
            value: writableCustomFieldValue(value.value, `customFieldValues[${index}].value`),
        };
    });
}

function writableCustomFieldValue(
    value: unknown,
    path: string,
    ancestors: ReadonlySet<object> = new Set(),
): unknown {
    if (value === null || typeof value === "string" || typeof value === "boolean") return value;
    if (typeof value === "number") {
        if (Number.isFinite(value)) return value;
        throw new TypeError(`invalid ${path}; numbers must be finite`);
    }
    if (typeof value !== "object") {
        throw new TypeError(`invalid ${path}; a JSON-compatible value is required`);
    }
    if (ancestors.has(value)) {
        throw new TypeError(`invalid ${path}; cyclic values are not supported`);
    }
    const prototype = Object.getPrototypeOf(value);
    if (!Array.isArray(value) && prototype !== Object.prototype && prototype !== null) {
        throw new TypeError(`invalid ${path}; a JSON-compatible value is required`);
    }
    const nestedAncestors = new Set(ancestors).add(value);
    if (Array.isArray(value)) {
        return value.map((item, index) =>
            writableCustomFieldValue(item, `${path}[${index}]`, nestedAncestors),
        );
    }
    return Object.fromEntries(
        Object.entries(value).map(([key, item]) => [
            key,
            writableCustomFieldValue(item, `${path}.${key}`, nestedAncestors),
        ]),
    );
}
