import type { NamedRecord } from "../ensure.js";
import { iterPages, mapPage, RepeatedPageError } from "../iter.js";
import { looksLikeClockifyId } from "../resolve.js";
import type { ClockifyApiClient } from "../src/index.js";

import type { UnbrandedString } from "./domain-brand.js";
import type { IdInput } from "./domain-ids.js";
import { forbidden, IntentResolutionError, matches, pages, readEmbeddedTasks, readIntentDetail } from "./intent-resolve.js";
import { isRecord } from "./is-record.js";

type Kind = IntentResolutionError["noun"];
type Scope<K> = K extends "task" ? { projectId?: IdInput<"project"> }
    : K extends "project" ? { clientId?: IdInput<"client"> } : object;

/** Use value for a name or 24-hex ID, name to force a literal lookup. An unscoped task name searches open tasks. */
export type IntentLookup = {
    [K in Kind]: { kind: K; includeArchived?: boolean } & Scope<K> & (
        | { value: IdInput<K>; name?: never }
        | { name: UnbrandedString; value?: never }
    )
}[Kind];

type Row = NamedRecord & Record<string, unknown>;

export interface ResolvedIntentRef {
    readonly id: string;
    /** Present when a list or project was read. Direct IDs are passed through without a read. */
    readonly record?: Readonly<Row>;
    readonly projectId?: string;
}

const HYDRATED_PROJECT_PAGES = 5;

function incomplete(kind: Kind, reason: "scope" | "partial" = "partial"): never {
    throw new IntentResolutionError("incomplete", kind, [], { reason });
}

function scoped(kind: Kind, value: unknown, workspaceId: string, projectId?: string): Record<string, unknown> {
    if (!isRecord(value)) incomplete(kind);
    if (("workspaceId" in value && value.workspaceId !== workspaceId)
        || (projectId !== undefined && "projectId" in value && value.projectId !== projectId)) {
        incomplete(kind, "scope");
    }
    return value;
}

function named(kind: Kind, row: Record<string, unknown>): Row | undefined {
    if ("id" in row && "_id" in row && row.id !== row._id) incomplete(kind);
    const id = row.id ?? row._id;
    const name = row.name ?? (kind === "user" ? row.email : undefined);
    if (typeof id !== "string" || !id.trim() || typeof name !== "string" || !name.trim()) return undefined;
    if ("archived" in row && typeof row.archived !== "boolean") incomplete(kind);
    if (kind === "task" && (("active" in row && typeof row.active !== "boolean")
        || ("status" in row && row.status !== "ACTIVE" && row.status !== "DONE"))) incomplete(kind);
    return { ...row, id, name };
}

function taskRows(project: Record<string, unknown>, workspaceId: string, projectId: string): Row[] | undefined {
    if (("id" in project && project.id !== projectId) || ("_id" in project && project._id !== projectId)) {
        incomplete("task", "scope");
    }
    if (!Array.isArray(project.tasks)) return undefined;
    return project.tasks.map((task: unknown) =>
        named("task", scoped("task", task, workspaceId, projectId)) ?? incomplete("task"),
    );
}

/** The complete embedded task array for one project, or no array if neither read exposed it. */
export function readProjectTasks(
    client: ClockifyApiClient, workspaceId: IdInput<"workspace">, projectId: IdInput<"project">,
): Promise<{ tasks?: readonly Readonly<Row>[]; refused: boolean }> {
    if (!workspaceId.trim() || !projectId.trim()) throw new TypeError("A workspace and project are required.");
    return readEmbeddedTasks(
        () => client.projects.get({ workspaceId, projectId, hydrated: true }),
        async (detail) => {
            const list = iterPages(
                ({ page }: { page: number }) => client.projects.list({
                    workspaceId, hydrated: true, page, "page-size": 200,
                    ...(detail?.name && { name: detail.name, "strict-name-search": true }),
                }),
                {}, pages("task", HYDRATED_PROJECT_PAGES),
            );
            for await (const { items } of list) {
                const parent = items.find((row) => row.id === projectId);
                if (parent) return parent;
            }
            return undefined;
        },
        (row) => taskRows(scoped("task", row, workspaceId), workspaceId, projectId),
    );
}

function categoryItems(data: unknown): readonly unknown[] {
    if (Array.isArray(data)) return data;
    if (isRecord(data) && Array.isArray(data.categories)) return data.categories;
    throw new TypeError("Cannot resolve expense category: category list is invalid.");
}

function request(
    client: ClockifyApiClient, workspaceId: string, input: IntentLookup, name: string, page: number,
): PromiseLike<readonly unknown[]> {
    const base = { workspaceId, page, "page-size": 200 };
    // A literal substring filter can hide canonical equivalents (e.g.
    // a single accented character vs. a letter and combining mark).
    const trimmed = name.trim();
    const filter = /^[ -~]*$/.test(trimmed) ? { name: trimmed } : {};
    switch (input.kind) {
        // The server's name filter excludes email-only matches. Read both possible keys
        // before deciding a string like "sam@example.org" identifies a unique user.
        case "user": return client.users.list({ ...base, ...(!name.includes("@") && filter), "include-roles": false });
        case "client": return client.clients.list({ ...base, ...filter });
        case "tag": return client.tags.list({ ...base, ...filter });
        case "category": return mapPage(client.expenseCategories.list(base), categoryItems);
        case "policy": return client.timeOffPolicies.list({ ...base, page: String(page) });
        case "project": return client.projects.list({ ...base, ...filter, ...(input.clientId && { clients: [input.clientId] }) });
        case "task": return input.projectId === undefined
            ? client.projects.list({ ...base, hydrated: true, archived: false })
            : client.tasks.list({ ...base, ...filter, projectId: input.projectId });
    }
}

function acrossProjects(row: Record<string, unknown>, workspaceId: string): Row[] {
    const parent = named("project", row) ?? incomplete("task");
    if (parent.archived) return [];
    const tasks = taskRows(parent, workspaceId, parent.id) ?? incomplete("task");
    return tasks.filter((item) => item.status !== "DONE" && item.active !== false && !item.archived)
        .map((item) => ({ ...item, projectId: parent.id, projectName: parent.name }));
}

/**
 * Resolve against a single workspace. Name lookup checks every page until ambiguity is certain.
 * A page limit, conflicting scope or unavailable project task collection cannot prove uniqueness.
 */
export async function resolveIntentRef(
    client: ClockifyApiClient, workspaceId: IdInput<"workspace">, input: IntentLookup,
): Promise<ResolvedIntentRef> {
    const { kind } = input;
    const projectId = input.kind === "task" ? input.projectId : undefined;
    const clientId = input.kind === "project" ? input.clientId : undefined;
    const name = input.name ?? input.value;
    if ((kind !== "project" && "clientId" in input) || (kind !== "task" && "projectId" in input)) {
        throw new TypeError("The reference and its scope do not match.");
    }
    if (!workspaceId.trim() || projectId?.trim() === "" || clientId?.trim() === "") {
        throw new TypeError("A reference scope cannot be empty.");
    }
    if (typeof name !== "string" || Object.hasOwn(input, "value") === Object.hasOwn(input, "name")) {
        throw new TypeError("Supply either a name or a value.");
    }
    if (input.name !== undefined && !name.trim()) throw new TypeError("An entity name cannot be empty.");
    if (input.value !== undefined && looksLikeClockifyId(name)) {
        if (clientId !== undefined) throw new TypeError("A project ID cannot verify a client name search.");
        return { id: name.trim(), ...(projectId && { projectId }) };
    }

    const across = kind === "task" && projectId === undefined;
    const wanted = { by: "name", value: name } as const;
    const includeArchived = input.includeArchived === true;
    const seen = new Set<string>();
    let scanned = 0;
    let found: Row | undefined;
    const archived = new Map<string, { id: string; name: string }>();
    function select(rows: Row[], source?: "project") {
        // A literal upsert must distinguish an absent name from one that
        // exists only in the archive. An active match still takes priority.
        if (!includeArchived && input.name !== undefined) {
            for (const row of rows) {
                if (row.archived && matches(kind, [row], wanted, { includeArchived: true }).length) {
                    archived.set(row.id, { id: row.id, name: row.name });
                }
            }
        }
        return matches(kind, rows, wanted, { includeArchived, ...(source && { source }) })[0];
    }
    try {
        const results = iterPages(
            ({ page }: { page: number }) => request(client, workspaceId, input, name, page),
            {}, pages(kind, across ? HYDRATED_PROJECT_PAGES : 1000, () => scanned),
        );
        for await (const { items } of results) {
            if (!Array.isArray(items)) incomplete(kind);
            scanned += items.length;
            const current = new Map<string, Row>();
            for (const item of items) {
                const raw = scoped(kind, item, workspaceId, projectId);
                const row = named(across ? "project" : kind, raw);
                if (!row) {
                    // Legacy command references ignore rows missing a usable ID or name.
                    // A literal name search (including upsert) must never infer absence from them.
                    if (across || input.name !== undefined) incomplete(kind);
                    continue;
                }
                if (seen.has(row.id)) incomplete(kind);
                const prior = current.get(row.id);
                if (prior && (across || prior.name !== row.name || prior.archived !== row.archived
                    || prior.clientId !== row.clientId || prior.email !== row.email)) incomplete(kind);
                current.set(row.id, row);
            }
            const rows: Row[] = found ? [found] : [];
            for (const row of current.values()) {
                seen.add(row.id);
                if (across) rows.push(...acrossProjects(row, workspaceId));
                else if (clientId === undefined || row.clientId === clientId) rows.push(row);
                else if (row.clientId === undefined && matches(kind, [row], wanted, { includeArchived }).length) incomplete(kind, "scope");
            }
            found = select(rows);
        }
    } catch (cause) {
        if (cause instanceof RepeatedPageError) throw new IntentResolutionError("incomplete", kind, [], { cause, reason: "partial" });
        if (!forbidden(cause)) throw cause;
        // Never discard a partly readable result in favor of one record from another route.
        if (scanned > 0) throw new IntentResolutionError("incomplete", kind, [], { cause, reason: "partial", scanned });
        if (kind === "task" && projectId !== undefined) {
            const { tasks, refused } = await readProjectTasks(client, workspaceId, projectId).catch((error: unknown) => {
                if (error instanceof IntentResolutionError) throw error;
                throw new IntentResolutionError("incomplete", kind, [], { cause, source: "project", reason: "access", fallbackError: error });
            });
            if (!tasks) throw new IntentResolutionError("incomplete", kind, [], { cause, reason: "access", refused });
            found = select([...tasks], "project");
        } else if (kind === "user") {
            const self = named("user", scoped("user", await readIntentDetail("user", client.users.getCurrentUser()), workspaceId));
            [found] = matches(kind, self ? [self] : [], wanted);
            if (!found) throw new IntentResolutionError("incomplete", kind, [], { cause, reason: "access" });
        } else throw cause;
    }
    if (!found) throw new IntentResolutionError("not-found", kind, [...archived.values()]);
    const parent = across && typeof found.projectId === "string" ? found.projectId : projectId;
    return { id: found.id, record: found, ...(parent && { projectId: parent }) };
}
