import type { CapabilityEntity } from "../capabilities.js";
import type { NamedRecord } from "../ensure.js";
import type { WorkIntents, WorkLogInput, WorkReceipt, WorkStartInput, WorkStopReceipt } from "../intents.js";
import { iterAll } from "../iter.js";
import type { ClockifyApi } from "../requests.js";
import type { Workspace } from "../scoped-client.js";
import type { ClockifyApiClient } from "../src/index.js";
import { findRunningEntry } from "../timer.js";

import { checkEntry, checkFields, entryContext, entryLock, IntentRefusedError, type WorkspaceContext } from "./intent-guard.js";
import { resolveWorkRefs } from "./intent-resolve.js";
import { explicitInstant, workInterval } from "./intent-time.js";

const create = "timeEntries.create";
const stop = "timeEntries.updateForUser";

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
            { "include-roles": false }, { pageSize: 200 },
        );
        for await (const user of users) {
            if (user.id === context.userId && user.settings?.timeZone) return user.settings.timeZone;
        }
    }
    throw new RangeError("A local date requires a known IANA timeZone.");
}

const named = ({ id, name }: NamedRecord) => ({ id, name });

async function prepare(
    ws: Workspace, context: WorkspaceContext, input: WorkLogInput | WorkStartInput, interval: { start: string; end?: string },
): Promise<Omit<WorkReceipt, "returned">> {
    const locked = entryLock(context, interval.start);
    const entity: CapabilityEntity = {
        mode: interval.end ? "manual" : "timer", subject: "self", approved: context.entity?.approved ?? false,
        ...(locked !== undefined && { locked }), project: input.project !== undefined || input.task !== undefined,
        ...(context.entity?.requiredCustomField !== undefined && {
            requiredCustomField: context.entity.requiredCustomField, task: input.task !== undefined,
            ...(context.entity.kiosk !== undefined && { kiosk: context.entity.kiosk }),
        }),
    };
    if (locked || entity.approved) {
        // Avoid even a name lookup unless the full project state could unlock an observed exception.
        const possible = entity.project && (["public", "private"] as const).some((visibility) =>
            [false, true].some((archived) => ws.can(create, {
                ...context, entity: { ...entity, visibility, archived },
            }).status === "supported"));
        if (!possible) checkEntry(ws, context, create, entity);
    }
    const { project, task, tags } = await resolveWorkRefs(ws, input);
    const body = {
        ...interval,
        ...(project && { projectId: project.id }),
        ...(task && { taskId: task.id }),
        ...(tags.length > 0 && { tagIds: tags.map((tag) => tag.id) }),
        ...(input.description !== undefined && { description: input.description }),
        ...(input.billable !== undefined && { billable: input.billable }),
    };
    checkFields(create, context, body);
    const warnings = checkEntry(ws, context, create, {
        ...entity,
        ...(typeof project?.public === "boolean" && { visibility: project.public ? "public" : "private" }),
        ...(typeof project?.archived === "boolean" && { archived: project.archived }),
    });
    const resolved = {
        ...(project && { project: named(project) }),
        ...(task && { task: { ...named(task), projectId: task.projectId } }),
        tags: tags.map(named),
    };
    return { resolved, sent: { action: create, input: body }, warnings };
}

export function workIntents(ws: Workspace, client: ClockifyApiClient, context: () => WorkspaceContext): WorkIntents {
    const running = (userId: string) => findRunningEntry(client, { workspaceId: ws.workspaceId, userId });
    return {
        async log(input) {
            const timeZone = await localZone(ws, context(), input);
            const interval = workInterval({ ...input, ...(timeZone && { timeZone }) });
            const receipt = await prepare(ws, await entryContext(ws, context()), input, interval);
            if (timeZone) receipt.resolved.timeZone = timeZone;
            return { ...receipt, returned: await ws.timeEntries.create(receipt.sent.input) };
        },
        async start(input = {}) {
            const userId = caller(context(), input.userId);
            const start = input.start === undefined ? new Date().toISOString() : explicitInstant(input.start);
            const receipt = await prepare(ws, await entryContext(ws, context()), input, { start });
            if (await running(userId)) {
                throw new IntentRefusedError(create, "A timer is already running.", "Stop the existing timer first.");
            }
            receipt.resolved.userId = userId;
            return { ...receipt, returned: await ws.timeEntries.create(receipt.sent.input) };
        },
        async stop(input = {}): Promise<WorkStopReceipt> {
            const userId = caller(context(), input.userId);
            const end = input.end === undefined ? new Date().toISOString() : explicitInstant(input.end);
            const current = await running(userId);
            if (!current) return { resolved: { userId }, sent: null, returned: null, warnings: ["No timer was running."] };
            const start = current.timeInterval.start;
            if (!start || !(Date.parse(start) < Date.parse(end))) {
                throw new IntentRefusedError(stop, "The stop time must be after the timer start.");
            }
            const bound = await entryContext(ws, context());
            checkFields(stop, bound, current);
            const locked = current.isLocked || entryLock(bound, start);
            const warnings = checkEntry(ws, bound, stop, {
                subject: "self", mode: "timer", ...(locked !== undefined && { locked }),
                ...(bound.entity?.approved !== undefined && { approved: bound.entity.approved }),
            });
            const request = { userId, end };
            const returned = await ws.timeEntries.updateForUser(request);
            return {
                resolved: { userId, timeEntryId: current.id },
                sent: { action: stop, input: request }, returned, warnings,
            };
        },
    };
}
