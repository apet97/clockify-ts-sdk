import { entryListBounds, entryStartsIn } from "../dates.js";
import { paging } from "../generated/behavior-policy.js";
import { iterAll } from "../iter.js";
import type { ReportFilters } from "../report-query.js";
import type { ClockifyApi } from "../requests.js";
import { looksLikeClockifyId } from "../resolve.js";
import type { Workspace } from "../scoped-client.js";

/** A comparison with a report needs every row. */
const pages = {
    pageSize: paging.entryRead,
    onPartialPage({ page }: { page: number }) { throw new Error(`Page ${page} is incomplete; the report cannot be compared.`); },
};

async function* roster(ws: Workspace): AsyncGenerator<string, void, void> {
    const users = iterAll(
        (request: Omit<ClockifyApi.ListUsersRequest, "workspaceId">) => ws.users.list(request),
        { "include-roles": false, status: "ALL" }, pages,
    );
    const seen = new Set<string>();
    for await (const { id } of users) {
        if (seen.has(id)) continue;
        seen.add(id);
        yield id;
    }
}

async function clientProjects(ws: Workspace, clients: Set<string>, projects?: Set<string>) {
    const matches = new Set<string>();
    for (const archived of [false, true]) {
        const rows = ws.iterProjects({ archived, clients: [...clients], "contains-client": true, "client-status": "ALL" }, pages);
        for await (const project of rows) {
            if (project.workspaceId !== ws.workspaceId) throw new TypeError("Project outside the report workspace.");
            if (project.clientId && clients.has(project.clientId) && (!projects || projects.has(project.id))) matches.add(project.id);
        }
    }
    return matches;
}

/**
 * Independent local comparison over visible entries. Groups intersect, values within each group
 * are alternatives. Case-insensitive substring and exact empty text are local conventions. The
 * Reports API may handle text, visibility or historical project associations differently.
 */
export async function* matchingReportEntries(
    ws: Workspace, window: { start: string; end: string }, filters: ReportFilters,
): AsyncGenerator<ClockifyApi.TimeEntry, void, void> {
    const range = { ...window };
    const bounds = entryListBounds(range);
    const users = filters.users ? new Set(filters.users) : roster(ws);
    const tasks = filters.tasks && new Set(filters.tasks);
    const tags = filters.tags && new Set(filters.tags);
    const { billable, withoutDescription } = filters;
    const description = filters.description?.toLowerCase();
    let projects = filters.projects && new Set(filters.projects);
    if (filters.clients) projects = await clientProjects(ws, new Set(filters.clients), projects);
    if (projects?.size === 0) return;

    for await (const userId of users) {
        if (typeof userId !== "string" || !looksLikeClockifyId(userId) || userId.trim() !== userId) {
            throw new TypeError("Invalid report user ID.");
        }
        const entries = iterAll(
            (request: Omit<ClockifyApi.ListForUserTimeEntriesRequest, "workspaceId">) => ws.timeEntries.listForUser(request),
            { userId, ...bounds }, pages,
        );
        for await (const entry of entries) {
            if (entry.workspaceId !== ws.workspaceId || entry.userId !== userId) {
                throw new TypeError("Time entry outside the report workspace or user.");
            }
            if (!entryStartsIn(entry, range)) continue;
            if (projects && (!entry.projectId || !projects.has(entry.projectId))) continue;
            if (tasks && (!entry.taskId || !tasks.has(entry.taskId))) continue;
            if (tags && !entry.tagIds?.some((id) => tags.has(id))) continue;
            if (billable !== undefined && entry.billable !== billable) continue;
            if (withoutDescription && entry.description !== "") continue;
            if (description && (typeof entry.description !== "string" || !entry.description.toLowerCase().includes(description))) continue;
            yield entry;
        }
    }
}
