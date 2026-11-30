/**
 * Shared project/task/tag name→id resolution for the write commands.
 * `start` and `log` both accept names OR ids: a 24-hex id passes straight
 * through, while a name does one case-insensitive list lookup. Keeping this
 * in one place means the two sibling commands can never drift apart.
 */
import { iterAll, type PaginatedRequest } from "clockify-sdk-ts-115/iter";
import { looksLikeClockifyId, matchByName } from "clockify-sdk-ts-115/resolve";

import type { ClockifyClient } from "../client.js";
import { LookupError } from "../failure.js";

interface NamedRow {
    id?: string;
    name?: string;
    archived?: boolean;
}

async function resolveName<TRequest extends PaginatedRequest>(
    fetcher: (request: TRequest) => PromiseLike<readonly NamedRow[]>,
    baseRequest: Omit<TRequest, "page" | "page-size">,
    ref: string,
    noun: string,
    projectId?: string,
): Promise<string> {
    const name = JSON.stringify(ref);
    const scope = projectId === undefined ? "in workspace" : `on project ${projectId}`;
    const options = {
        pageSize: 200,
        maxPages: 1000,
        onTruncated: () => {
            throw new LookupError("capped", `${noun} lookup for ${name} reached the page cap; provide the 24-character id instead`);
        },
    };
    let id: string | undefined;
    for await (const row of iterAll(fetcher, baseRequest, options)) {
        if (!row.id || !row.name) continue;
        const candidate = { name: row.name, archived: row.archived === true };
        if (matchByName([candidate], ref).kind === "none") continue;
        if (id !== undefined && row.id !== id) {
            const location = projectId === undefined ? "" : ` ${scope}`;
            throw new LookupError("ambiguous", `multiple ${noun}s named ${name}${location}; provide the 24-character id instead`);
        }
        id = row.id;
    }
    if (id === undefined) throw new LookupError("not_found", `${noun} ${name} not found ${scope}`);
    return id;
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
    return resolveName(client.tasks.list.bind(client.tasks), { workspaceId, projectId, name: ref }, ref, "task", projectId);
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
