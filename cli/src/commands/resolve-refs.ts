import { iterPages, type PaginatedRequest } from "@apet97/clockify115-sdk/iter";
import { looksLikeClockifyId, matchByName } from "@apet97/clockify115-sdk/resolve";

import type { ClockifyClient } from "../client.js";
import { LookupError } from "../failure.js";
import { shellWord } from "../receipt.js";

interface NamedRow {
    id?: string;
    name?: string;
    archived?: boolean;
}

const MAX_CANDIDATES = 5;

async function resolveName<TRequest extends PaginatedRequest>(
    fetcher: (request: TRequest) => PromiseLike<readonly NamedRow[]>,
    baseRequest: Omit<TRequest, "page" | "page-size">,
    ref: string,
    noun: string,
    projectId?: string,
    listed = true,
): Promise<string> {
    // A role the list is closed to gets the IDs alone: the lookup would be refused again.
    const lookup = listed ? `clk115 ${noun === "task" ? `tasks list ${shellWord(projectId ?? "")}` : `${noun}s list`} --name ${shellWord(ref)} --json` : undefined;
    const name = JSON.stringify(ref);
    const scope = projectId === undefined ? "in workspace" : `on project ${projectId}`;
    const options = {
        pageSize: 200,
        maxPages: 1000,
        onTruncated: () => {
            throw new LookupError("capped", `${noun} lookup for ${name} reached the page cap; provide the 24-character id instead`);
        },
    };
    // The page that holds the second match is read to its end for more candidates; no later page is requested.
    const ids: string[] = [];
    for await (const page of iterPages(fetcher, baseRequest, options)) {
        for (const row of page.items) {
            if (!row.id || !row.name || ids.includes(row.id) || ids.length === MAX_CANDIDATES) continue;
            if (matchByName([{ name: row.name, archived: row.archived === true }], ref).kind !== "none") ids.push(row.id);
        }
        if (ids.length > 1) break;
    }
    if (ids.length > 1) {
        const location = projectId === undefined ? "" : ` ${scope}`;
        throw new LookupError("ambiguous", `multiple ${noun}s named ${name}${location}; provide the 24-character id instead`, { ids, ...(lookup !== undefined && { lookup }) });
    }
    if (ids[0] === undefined) throw new LookupError("not_found", `${noun} ${name} not found ${scope}`);
    return ids[0];
}

export async function resolveProjectId(client: ClockifyClient, workspaceId: string, ref: string): Promise<string> {
    if (looksLikeClockifyId(ref)) return ref;
    return resolveName(client.projects.list.bind(client.projects), { workspaceId, name: ref }, ref, "project");
}

export async function resolveClientId(client: ClockifyClient, workspaceId: string, ref: string): Promise<string> {
    if (looksLikeClockifyId(ref)) return ref;
    return resolveName(client.clients.list.bind(client.clients), { workspaceId, name: ref }, ref, "client");
}

export async function resolveTaskId(
    client: ClockifyClient,
    workspaceId: string,
    projectId: string,
    ref: string,
): Promise<string> {
    if (looksLikeClockifyId(ref)) return ref;
    try {
        return await resolveName(client.tasks.list.bind(client.tasks), { workspaceId, projectId, name: ref }, ref, "task", projectId);
    } catch (err) {
        if ((err as { statusCode?: unknown } | null)?.statusCode !== 403) throw err;
        // With "Access projects information" off, Clockify closes the task list to the role; the project read still carries the tasks.
        const project: { tasks?: unknown } | undefined = await client.projects.get({ workspaceId, projectId, hydrated: true }).catch(() => undefined);
        const tasks = project?.tasks;
        if (!Array.isArray(tasks)) throw err;
        const embedded = async (request: PaginatedRequest): Promise<readonly NamedRow[]> => ((request.page ?? 1) === 1 ? (tasks as NamedRow[]) : []);
        return resolveName(embedded, {}, ref, "task", projectId, false);
    }
}

export async function resolveTagIds(client: ClockifyClient, workspaceId: string, refs: string[]): Promise<string[]> {
    const ids: string[] = [];
    for (const ref of refs) {
        if (looksLikeClockifyId(ref)) {
            ids.push(ref);
            continue;
        }
        ids.push(await resolveName(client.tags.list.bind(client.tags), { workspaceId, name: ref }, ref, "tag"));
    }
    return ids;
}
