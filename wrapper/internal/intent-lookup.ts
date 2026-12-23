import type { NamedRecord } from "../ensure.js";
import { paging } from "../generated/behavior-policy.js";
import { iterPages, mapPage, RepeatedPageError } from "../iter.js";
import { looksLikeClockifyId } from "../resolve.js";
import type { ClockifyApiClient } from "../src/index.js";

import type { UnbrandedString } from "./domain-brand.js";
import type { IdInput } from "./domain-ids.js";
import { forbidden, IntentResolutionError, matches, pages, readEmbeddedTasks, readIntentDetail } from "./intent-resolve.js";
import { isRecord } from "./is-record.js";
import { onlyKnownFields } from "./known-fields.js";
import { nameKey } from "./name-key.js";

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

type FieldOf<T> = T extends unknown ? keyof T : never;
const lookupFields = {
    kind: true, name: true, value: true, projectId: true, clientId: true, includeArchived: true,
} satisfies Record<FieldOf<IntentLookup>, true>;

type Row = NamedRecord & Record<string, unknown>;

export interface ResolvedIntentRef {
    readonly id: string;
    /** Present when a list or project was read. Direct IDs are passed through without a read. */
    readonly record?: Readonly<Row>;
    readonly projectId?: string;
}

const HYDRATED_PROJECT_PAGES = paging.hydrate;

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
                    workspaceId, hydrated: true, page, "page-size": paging.lookupSize,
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
    client: ClockifyApiClient, workspaceId: string, input: IntentLookup, name: string, page: number, byName = true,
): PromiseLike<readonly unknown[]> {
    const base = { workspaceId, page, "page-size": paging.lookupSize };
    const trimmed = name.trim();
    // Clockify compares the filter with the stored name, in which two spaces are one. The match by name knows both forms.
    const filter = byName && /^(?!.* {2})[ -~]*$/.test(trimmed) ? { name: trimmed } : {};
    switch (input.kind) {
        case "user": return client.users.list({ ...base, ...(!name.includes("@") && filter), "include-roles": false });
        case "client": return client.clients.list({ ...base, ...filter });
        case "tag": return client.tags.list({ ...base, ...filter });
        case "category": return mapPage(client.expenseCategories.list(base), categoryItems);
        case "policy": return client.timeOffPolicies.list(base);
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
    onlyKnownFields(input, lookupFields, { id: "value", project: "projectId", client: "clientId" });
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
            {}, pages(kind, across ? HYDRATED_PROJECT_PAGES : undefined, () => scanned),
        );
        for await (const { items } of results) {
            if (!Array.isArray(items)) incomplete(kind);
            scanned += items.length;
            const current = new Map<string, Row>();
            for (const item of items) {
                const raw = scoped(kind, item, workspaceId, projectId);
                const row = named(across ? "project" : kind, raw);
                if (!row) {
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

function editDistance(left: string, right: string): number {
    let previous = Array.from({ length: right.length + 1 }, (_, index) => index);
    for (let i = 0; i < left.length; i += 1) {
        const current = [i + 1];
        for (let j = 0; j < right.length; j += 1) {
            current.push(Math.min(current[j]! + 1, previous[j + 1]! + 1, previous[j]! + (left[i] === right[j] ? 0 : 1)));
        }
        previous = current;
    }
    return previous[right.length]!;
}

/** 0 when one text holds the other, otherwise the letters to change, or undefined when the two are not alike. */
function unlikeness(wanted: string, name: string): number | undefined {
    if (wanted === "" || name === "") return undefined;
    if (name.includes(wanted) || wanted.includes(name)) return 0;
    const near = (left: string, right: string) => {
        const allowed = Math.floor(Math.min(left.length, right.length) / 3);
        const distance = Math.abs(left.length - right.length) > allowed ? Infinity : editDistance(left, right);
        return distance <= allowed ? distance : undefined;
    };
    const whole = near(wanted, name);
    if (whole !== undefined) return whole;
    const words = name.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
    let sum = 0;
    for (const part of wanted.split(/[^\p{L}\p{N}]+/u).filter(Boolean)) {
        const best = Math.min(...words.map((word) => word.startsWith(part) ? 0 : near(part, word) ?? Infinity));
        if (best === Infinity) return undefined;
        sum += best;
    }
    return sum;
}

/**
 * Up to five active records whose name is like the one that {@link resolveIntentRef} did not find, the closest first:
 * a part of the name, or a typing mistake. For a person who has to choose, never to pick one. Empty when the list
 * cannot be read, and for a task without its project.
 */
export async function similarRecords(
    client: ClockifyApiClient, workspaceId: IdInput<"workspace">, input: IntentLookup,
): Promise<{ id: string; name: string }[]> {
    const { kind } = input;
    const name = input.name ?? input.value;
    const wanted = nameKey(name);
    if (wanted === "" || (kind === "task" && input.projectId === undefined)) return [];
    const like = async (byName: boolean) => (await request(client, workspaceId, input, name, 1, byName))
        .flatMap((item) => (isRecord(item) ? named(kind, item) : undefined) ?? [])
        .filter((row) => row.archived !== true && row.status !== "DONE")
        .flatMap(({ id, name: full }) => {
            const distance = unlikeness(wanted, nameKey(full));
            return distance === undefined ? [] : [{ id, name: full, distance }];
        })
        .sort((left, right) => left.distance - right.distance || left.name.length - right.name.length)
        .slice(0, 5)
        .map(({ id, name: full }) => ({ id, name: full }));
    try {
        const part = await like(true);
        return part.length > 0 ? part : await like(false);
    } catch {
        return [];
    }
}
