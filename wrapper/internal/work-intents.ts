import type { CapabilityEntity } from "../capabilities.js";
import type { NamedRecord } from "../ensure.js";
import { paging } from "../generated/behavior-policy.js";
import type { WorkIntents, WorkLogInput, WorkReceipt, WorkStartInput, WorkStopInput, WorkStopReceipt } from "../intents.js";
import { iterAll } from "../iter.js";
import type { ClockifyApi } from "../requests.js";
import type { Workspace } from "../scoped-client.js";
import type { ClockifyApiClient } from "../src/index.js";
import { findRunningEntry } from "../timer.js";
import { resendRefusedWrite } from "../write-outcome.js";

import { unconfirmedCapability } from "./capability-result.js";
import {
    assignedTask, billablePrecaution, checkEntry, checkFields, entryContext, entryFields, entryLock, IntentRefusedError, type WorkspaceContext,
} from "./intent-guard.js";
import { resolveWorkRefs } from "./intent-resolve.js";
import { explicitInstant, workInterval } from "./intent-time.js";
import { onlyKnownFields } from "./known-fields.js";

const create = "timeEntries.create";
const stop = "timeEntries.updateForUser";

const workFields = { project: true, task: true, tags: true, description: true, billable: true } as const;
const logFields = { ...workFields, duration: true, date: true, time: true, timeZone: true, start: true } satisfies Record<keyof WorkLogInput, true>;
const startFields = { ...workFields, start: true, userId: true } satisfies Record<keyof WorkStartInput, true>;
const stopFields = { end: true, userId: true } satisfies Record<keyof WorkStopInput, true>;
const useReference = { projectId: "project: { id }", taskId: "task: { id }", tagIds: "tags: [{ id }]" };
const useStart = "start, with a UTC offset or Z";
const useInLog = {
    ...useReference, startTime: "date with time, or start", end: "duration", endTime: "duration", timezone: "timeZone",
    userId: "timeEntries.createForUser for another user: a log is always for the caller",
};
const useInStart = { ...useReference, startTime: useStart, date: useStart, time: useStart };
const useInStop = { endTime: "end, with a UTC offset or Z", time: "end, with a UTC offset or Z" };

function checkStopTime(returned: WorkStopReceipt["returned"], end: string, warnings: string[]) {
    const saved = returned?.timeInterval?.end;
    if (!saved || !Number.isFinite(Date.parse(saved))) {
        warnings.push("Clockify did not confirm the timer end time. Check the entry before retrying.");
    } else if (Math.floor(Date.parse(saved) / 1000) !== Math.floor(Date.parse(end) / 1000)) {
        warnings.push("Clockify saved a different end time. Compare the returned interval with the requested stop.");
    }
}

function caller(context: WorkspaceContext, userId?: string): string {
    const id = userId ?? context.userId;
    if (!id?.trim() || (context.userId && context.userId !== id)) {
        throw new TypeError("Specify the caller's userId in the workspace context or timer input.");
    }
    return id;
}

async function localZone(ws: Workspace, context: WorkspaceContext, input: WorkLogInput): Promise<string | undefined> {
    if (input.date === undefined) return undefined;
    const zone = input.timeZone ?? context.timeZone;
    if (zone !== undefined) return zone;
    if (context.userId) {
        const users = iterAll(
            (request: Omit<ClockifyApi.ListUsersRequest, "workspaceId">) => ws.users.list(request),
            { "include-roles": false }, { pageSize: paging.entryRead },
        );
        for await (const user of users) {
            if (user.id === context.userId && user.settings?.timeZone) return user.settings.timeZone;
        }
    }
    throw new RangeError("A local date requires a known IANA timeZone. Pass timeZone, or bind the caller with loadWorkspaceCaller.");
}

/**
 * A create saves the entry for the owner of the credential, whoever the context names. So the two are compared before the
 * write: "log an hour for Tom" must not become an hour of the person who runs the program.
 */
function confirmsCaller(client: ClockifyApiClient): (userId: string | undefined) => Promise<void> {
    let owner: Promise<string | undefined> | undefined;
    return async (userId) => {
        if (userId === undefined) return;
        owner ??= Promise.resolve(client.users.getCurrentUser()).then(({ id }) => id);
        const id = await owner.catch((error: unknown) => {
            owner = undefined;
            throw error;
        });
        if (id === userId) return;
        throw new IntentRefusedError(create, `This credential belongs to user ${String(id)}, so the entry would not be for user ${userId}. Nothing was saved.`,
            "Use timeEntries.createForUser for another user, or that user's own credential.");
    };
}

const named = ({ id, name }: NamedRecord) => ({ id, name });

async function prepare(
    ws: Workspace, context: WorkspaceContext, input: WorkLogInput | WorkStartInput, interval: { start: string; end?: string },
): Promise<Omit<WorkReceipt, "returned">> {
    const locked = entryLock(context, interval.start);
    const { billable: _hint, entryType: _type, timerStart: _timerStart, ...facts } = context.entity ?? {};
    const entity: CapabilityEntity = {
        ...facts,
        ...(input.billable === true && { billable: true }),
        mode: interval.end ? "manual" : "timer", subject: "self", approved: context.entity?.approved ?? false,
        ...(locked !== undefined && { locked }), project: input.project !== undefined || input.task !== undefined,
        ...entryFields(context, context.entity, { taskId: input.task, tagIds: input.tags, description: input.description }),
    };
    if (locked || entity.approved) {
        const possible = entity.project && (["public", "private"] as const).some((visibility) =>
            [false, true].some((archived) => ws.can(create, {
                ...context, entity: { ...entity, visibility, archived },
            }).status === "supported"));
        if (!possible) checkEntry(ws, context, create, entity);
    }
    const { project, task, tags } = await resolveWorkRefs(ws, input);
    // Clockify saves an entry without the flag as not billable, also on a billable project (addon-user-tokens.json).
    // The flag that this adds is the project's own, which a member may send too (live-settings-billable.json rows 29 to 35).
    const billable = input.billable ?? (project?.billable === true && (task === undefined || task.billable === true) ? true : undefined);
    const body = {
        ...interval,
        ...(project && { projectId: project.id }),
        ...(task && { taskId: task.id }),
        ...(tags.length > 0 && { tagIds: tags.map((tag) => tag.id) }),
        ...(input.description !== undefined && { description: input.description }),
        ...(billable !== undefined && { billable }),
    };
    checkFields(create, context, body);
    if (entity.taskStatus !== undefined && entity.taskStatus !== task?.status) {
        throw new IntentRefusedError(create, "The resolved task does not match the supplied task status.");
    }
    const measured: CapabilityEntity = {
        ...entity,
        ...(task?.status === "ACTIVE" && { taskStatus: task.status }),
        ...(typeof project?.public === "boolean" && { visibility: project.public ? "public" : "private" }),
        ...(typeof project?.archived === "boolean" && { archived: project.archived }),
    };
    const permission = (action: typeof create | typeof stop, entity: CapabilityEntity) => {
        const decision = ws.can(action, { ...context, entity });
        return assignedTask(task) && decision.evidence !== "documented"
            ? unconfirmedCapability(context, "Only tasks without user or group assignments were observed for this entry.")
            : decision;
    };
    const warnings = checkEntry(ws, context, create, measured, permission(create, measured));
    if (!interval.end && measured.requiredCustomField === true) {
        const { mode: _mode, ...timer } = measured;
        const running = { ...timer, running: true };
        const finish = permission(stop, running);
        if (finish.status === "restricted") {
            warnings.push("Clockify refused to stop this kind of timer without the required custom field. Complete it before stopping.");
        } else if (billablePrecaution(ws, context, stop, running, finish)) {
            warnings.push("The SDK will withhold a stop while the required custom field is missing. Permission for a billable timer stop is unknown.");
        }
    }
    const resolved = {
        ...(project && { project: named(project) }),
        ...(task && { task: { ...named(task), projectId: task.projectId } }),
        tags: tags.map(named),
    };
    return { resolved, sent: { action: create, input: body }, warnings };
}

/**
 * Writes go through resendRefusedWrite: Clockify's own rate-limit refusal applied nothing, so it is sent again after a pause.
 * The user can start or stop a timer during the pause, so a start and a stop read the running timer again first.
 */
export function workIntents(ws: Workspace, client: ClockifyApiClient, context: (action: typeof create | typeof stop) => WorkspaceContext): WorkIntents {
    const confirmCaller = confirmsCaller(client);
    const running = (userId: string) => findRunningEntry(client, { workspaceId: ws.workspaceId, userId });
    return {
        async log(input) {
            onlyKnownFields(input, logFields, useInLog);
            const scope = context(create);
            const timeZone = await localZone(ws, scope, input);
            const interval = workInterval({ ...input, ...(timeZone && { timeZone }) });
            const receipt = await prepare(ws, await entryContext(ws, scope), input, interval);
            await confirmCaller(scope.userId);
            if (scope.userId) receipt.resolved.userId = scope.userId;
            if (timeZone) receipt.resolved.timeZone = timeZone;
            return { ...receipt, returned: await resendRefusedWrite(() => ws.timeEntries.create(receipt.sent.input)) };
        },
        async start(input = {}) {
            onlyKnownFields(input, startFields, useInStart);
            const scope = context(create);
            const userId = caller(scope, input.userId);
            const start = input.start === undefined ? new Date().toISOString() : explicitInstant(input.start);
            const receipt = await prepare(ws, await entryContext(ws, scope), input, { start });
            const noneRuns = async () => {
                if (await running(userId)) {
                    throw new IntentRefusedError(create, "A timer is already running.", "Stop the existing timer first.");
                }
            };
            await confirmCaller(userId);
            await noneRuns();
            receipt.resolved.userId = userId;
            return { ...receipt, returned: await resendRefusedWrite(() => ws.timeEntries.create(receipt.sent.input), { beforeResend: noneRuns }) };
        },
        async stop(input = {}): Promise<WorkStopReceipt> {
            onlyKnownFields(input, stopFields, useInStop);
            const scope = context(stop);
            const userId = caller(scope, input.userId);
            const end = input.end === undefined ? new Date().toISOString() : explicitInstant(input.end);
            const current = await running(userId);
            if (!current) return { resolved: { userId }, sent: null, returned: null, warnings: ["No timer was running."] };
            const start = current.timeInterval.start;
            if (!start || !(Date.parse(start) < Date.parse(end))) {
                throw new IntentRefusedError(stop, "The stop time must be after the timer start.");
            }
            const bound = await entryContext(ws, scope);
            checkFields(stop, bound, current);
            const locked = current.isLocked || entryLock(bound, start);
            const { billable: _hint, ...facts } = bound.entity ?? {};
            const warnings = checkEntry(ws, bound, stop, {
                ...facts,
                ...(current.billable === true && { billable: true }),
                ...(bound.entity?.requiredCustomField !== undefined &&
                    current.customFieldValues?.some((field) => field.value != null) && { customFieldSupplied: true }),
                subject: "self", running: true, project: Boolean(current.projectId),
                ...(locked !== undefined && { locked }),
                ...(bound.entity?.approved === undefined && current.approvalRequestId === null && { approved: false }),
                ...entryFields(bound, bound.entity, current),
            });
            const request = { userId, end };
            const returned = await resendRefusedWrite(() => ws.timeEntries.updateForUser(request), {
                beforeResend: async () => {
                    if ((await running(userId))?.id === current.id) return;
                    throw new IntentRefusedError(stop, "The timer was stopped or replaced before the stop was sent again. Nothing was stopped.",
                        "Read the running timer, then stop it if it still runs.");
                },
            });
            checkStopTime(returned, end, warnings);
            return {
                resolved: { userId, timeEntryId: current.id },
                sent: { action: stop, input: request }, returned, warnings,
            };
        },
    };
}
