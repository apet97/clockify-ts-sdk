import { IntentResolutionError, resolveIntentRef, similarRecords, type IntentLookup } from "@apet97/clockify115-sdk/intents";
import { isBillableWork } from "@apet97/clockify115-sdk/timer";

import type { ClockifyClient } from "../client.js";
import { LookupError } from "../failure.js";
import { shellWord } from "../receipt.js";

const MAX_CANDIDATES = 5;

async function resolveName(
    client: ClockifyClient,
    workspaceId: string,
    ref: string,
    noun: "client" | "project" | "task" | "tag",
    projectId?: string,
): Promise<string> {
    const input: IntentLookup = noun === "task" ? { kind: noun, value: ref, ...(projectId !== undefined && { projectId }) } : { kind: noun, value: ref };
    try {
        return (await resolveIntentRef(client, workspaceId, input)).id;
    } catch (error) {
        if (!(error instanceof IntentResolutionError)) throw error;
        const name = JSON.stringify(ref);
        const scope = projectId === undefined ? "in workspace" : `on project ${projectId}`;
        if (error.kind === "not-found" && error.candidates.length > 0) {
            const archived = error.candidates.slice(0, MAX_CANDIDATES);
            throw new LookupError("not_found", `${noun} ${name} ${scope} is archived, and a name finds active records only; provide its 24-character id`,
                { ids: archived.map((row) => row.id), names: archived.map((row) => row.name) });
        }
        if (error.kind === "not-found") {
            const similar = await similarRecords(client, workspaceId, input);
            throw new LookupError("not_found", `${noun} ${name} not found ${scope}`,
                similar.length > 0 ? { ids: similar.map(({ id }) => id), names: similar.map((row) => row.name) } : undefined);
        }
        if (error.kind === "incomplete") {
            if (error.reason === "access" && error.cause instanceof Error) throw error.cause;
            if (error.reason === "cap") {
                throw new LookupError("capped", `${noun} lookup for ${name} reached the page cap; provide the 24-character id instead`);
            }
            throw new LookupError("incomplete", `could not verify a unique ${noun} named ${name} ${scope}; provide the 24-character id instead`);
        }

        const location = projectId === undefined ? "" : ` ${scope}`;
        const ids = error.candidates.slice(0, MAX_CANDIDATES).map((row) => row.id);
        const lookup = error.source === "project" ? undefined
            : `clk115 ${noun}s list ${projectId === undefined ? "" : `${shellWord(projectId)} `}--name ${shellWord(ref)} --json`;
        throw new LookupError("ambiguous", `multiple ${noun}s named ${name}${location}; provide the 24-character id instead`, { ids, ...(lookup && { lookup }) });
    }
}

export function resolveProjectId(client: ClockifyClient, workspaceId: string, ref: string): Promise<string> {
    return resolveName(client, workspaceId, ref, "project");
}

export function resolveClientId(client: ClockifyClient, workspaceId: string, ref: string): Promise<string> {
    return resolveName(client, workspaceId, ref, "client");
}

export function resolveTaskId(client: ClockifyClient, workspaceId: string, projectId: string, ref: string): Promise<string> {
    return resolveName(client, workspaceId, ref, "task", projectId);
}

export async function resolveTagIds(client: ClockifyClient, workspaceId: string, refs: string[]): Promise<string[]> {
    const ids: string[] = [];
    for (const ref of refs) ids.push(await resolveName(client, workspaceId, ref, "tag"));
    return ids;
}

/** The project, task, tag and billable fields of a new time entry, with names resolved to IDs. */
export async function entryRefs(
    client: ClockifyClient,
    workspaceId: string,
    opts: { project?: string; task?: string; tag?: string[]; billable?: boolean },
): Promise<{ projectId?: string; taskId?: string; tagIds?: string[]; billable?: boolean }> {
    const projectId = opts.project ? await resolveProjectId(client, workspaceId, opts.project) : undefined;
    const taskId = opts.task && projectId ? await resolveTaskId(client, workspaceId, projectId, opts.task) : undefined;
    const tagIds = opts.tag?.length ? await resolveTagIds(client, workspaceId, opts.tag) : [];
    const billable = opts.billable ?? (projectId !== undefined && await isBillableWork(client, { workspaceId, projectId, taskId }) === true);
    return {
        ...(projectId ? { projectId } : {}),
        ...(taskId ? { taskId } : {}),
        ...(tagIds.length > 0 ? { tagIds } : {}),
        ...(billable || opts.billable !== undefined ? { billable } : {}),
    };
}
