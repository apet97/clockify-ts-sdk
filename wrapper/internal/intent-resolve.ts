import type { NamedRecord } from "../ensure.js";
import { iterAll, type IterOptions, RepeatedPageError } from "../iter.js";
import type { ClockifyApi } from "../requests.js";
import { matchByName } from "../resolve.js";
import type { Workspace } from "../scoped-client.js";
import { brandErrorClass } from "../src/errors/brand.js";

import type { UnbrandedString } from "./domain-brand.js";
import type { IdInput } from "./domain-ids.js";
import { isRecord } from "./is-record.js";

/** A string is always a name, including a name that looks like an ID. */
export type IntentRef<K extends Noun = Noun> = UnbrandedString | { id: IdInput<K> } | { name: UnbrandedString };

export interface IntentCandidate<K extends Noun = Noun> {
    readonly id: IdInput<K>;
    readonly name: string;
    readonly clientId?: IdInput<"client">;
    readonly projectId?: IdInput<"project">;
}

interface EnsureLists {
    project: ClockifyApi.Project[];
    client: ClockifyApi.Client[];
    tag: ClockifyApi.Tag[];
}
type Noun = keyof EnsureLists | "task";

export class IntentResolutionError extends Error {
    constructor(
        readonly kind: "ambiguous" | "not-found" | "incomplete",
        readonly noun: Noun,
        readonly candidates: readonly IntentCandidate[] = [],
        options?: ErrorOptions,
    ) {
        super(kind === "ambiguous"
            ? `Multiple ${noun}s match. Choose a candidate by ID.`
            : kind === "incomplete"
                ? `The ${noun} search was incomplete. A unique match could not be verified.`
                : `No visible ${noun} matched the reference.`, options);
        this.name = "IntentResolutionError";
    }
}
brandErrorClass(IntentResolutionError, "IntentResolutionError");

type Query = { by: "id" | "name"; value: string };

function query(ref: IntentRef): Query {
    const fields: unknown = typeof ref === "string" ? { name: ref } : ref;
    if (!isRecord(fields) || Object.hasOwn(fields, "name") === Object.hasOwn(fields, "id")) {
        throw new TypeError("Supply either a name or an ID.");
    }
    const by = Object.hasOwn(fields, "id") ? "id" : "name";
    const value = fields[by];
    if (typeof value !== "string" || !value.trim()) throw new TypeError("An entity reference cannot be empty.");
    return { by, value: value.trim() };
}

function candidate(item: IntentCandidate): IntentCandidate {
    return {
        id: item.id, name: item.name,
        ...(item.clientId ? { clientId: item.clientId } : {}),
        ...(item.projectId ? { projectId: item.projectId } : {}),
    };
}

function matches<T extends NamedRecord>(noun: Noun, items: T[], ref: Query): T[] {
    const named = ref.by === "name" ? matchByName(items, ref.value) : undefined;
    const found = named === undefined ? items.filter((item) => item.id === ref.value)
        : named.kind === "one" ? [named.entity] : named.kind === "many" ? named.matches : [];
    if (found.length > 1) throw new IntentResolutionError("ambiguous", noun, found.map(candidate));
    return found;
}

function requireOne<T extends NamedRecord>(noun: Noun, items: T[], ref: Query): T {
    const [found] = matches(noun, items, ref);
    if (!found) throw new IntentResolutionError("not-found", noun);
    return found;
}

function pages(noun: Noun): IterOptions {
    return {
        pageSize: 200, maxPages: 1000,
        onTruncated() { throw new IntentResolutionError("incomplete", noun); },
    };
}

function validRow(item: unknown, workspaceId: string): item is NamedRecord {
    return isRecord(item) && typeof item.id === "string" && item.id.trim().length > 0
        && typeof item.name === "string" && (!("workspaceId" in item) || item.workspaceId === workspaceId);
}

function forbidden(error: unknown): boolean {
    return isRecord(error) && error.statusCode === 403;
}

// Keep the SDK's Last-Page handling. Repeated IDs across changing pages also make a list unreliable.
async function collect<T extends NamedRecord>(ws: Workspace, noun: Noun, source: AsyncIterable<T>): Promise<T[]> {
    const seen = new Map<string, T>();
    try {
        for await (const row of source) {
            if (!validRow(row, ws.workspaceId) || seen.has(row.id)) throw new IntentResolutionError("incomplete", noun);
            seen.set(row.id, row);
        }
    } catch (cause) {
        if (cause instanceof RepeatedPageError || forbidden(cause)) throw new IntentResolutionError("incomplete", noun, [], { cause });
        throw cause;
    }
    return [...seen.values()];
}

const clients = (ws: Workspace) => collect(ws, "client", ws.iterClients({ archived: false }, pages("client")));
const tags = (ws: Workspace) => collect(ws, "tag", ws.iterTags({ archived: false }, pages("tag")));

export async function resolveClientRef(ws: Workspace, ref: IntentRef<"client">): Promise<ClockifyApi.Client> {
    const wanted = query(ref);
    return requireOne("client", (await clients(ws)).filter((item) => !item.archived), wanted);
}

/** Give the SDK ensure helpers a fresh list on every lookup, including the read after a create conflict. */
export function listForEnsure<N extends keyof EnsureLists>(
    ws: Workspace, noun: N, name: string, clientId?: string,
): Promise<EnsureLists[N]>;
export async function listForEnsure(
    ws: Workspace, noun: keyof EnsureLists, name: string, clientId?: string,
): Promise<EnsureLists[keyof EnsureLists]> {
    const wanted = query(name);
    if (noun === "client") return matches(noun, await clients(ws), wanted);
    if (noun === "tag") return matches(noun, await tags(ws), wanted);
    const projects = await collect(ws, noun, ws.iterProjects({ archived: false }, pages(noun)));
    return matches(noun, projects.filter((item) => clientId === undefined || item.clientId === clientId), wanted);
}

function embedded(project: ClockifyApi.Project): ClockifyApi.Task[] | undefined {
    // Hydrated projects carry untyped records. A partial task needs the typed task list instead.
    const tasks: unknown[] | undefined = project.tasks;
    if (!Array.isArray(tasks) || !tasks.every((task): task is ClockifyApi.Task =>
        isRecord(task) && typeof task.id === "string" && typeof task.name === "string"
        && typeof task.billable === "boolean" && typeof task.projectId === "string"
        && (task.status === "ACTIVE" || task.status === "DONE"))) return undefined;
    return tasks;
}

async function hydratedTasks(
    ws: Workspace, project: ClockifyApi.Project, refusal: IntentResolutionError,
): Promise<ClockifyApi.Task[]> {
    // Role matrix profile b: the task list can be closed while a project read carries its tasks.
    const detail = await ws.projects.get({ projectId: project.id, hydrated: true }).catch((cause: unknown) => {
        if (!forbidden(cause)) throw cause;
        return undefined;
    });
    if (detail) {
        if (!validRow(detail, ws.workspaceId) || detail.id !== project.id) throw refusal;
        const items = embedded(detail);
        if (items) return items;
    }
    // Follow the MCP's second lookup via projects.list_hydrated. A user's own time
    // entries cannot prove that another task with this name does not exist.
    const all = await collect(ws, "task", ws.iterProjects({ hydrated: true }, pages("task")));
    const parent = all.find((row) => row.id === project.id);
    const tasks = parent && embedded(parent);
    if (!tasks) throw refusal;
    return tasks;
}

async function tasksOf(ws: Workspace, project: ClockifyApi.Project, hydrated: boolean): Promise<ClockifyApi.Task[]> {
    let items = hydrated ? embedded(project) : undefined;
    if (!items) {
        try {
            const list = iterAll(
                (request: Omit<ClockifyApi.ListTasksRequest, "workspaceId">) => ws.tasks.list(request),
                { projectId: project.id, "is-active": true }, pages("task"),
            );
            items = await collect(ws, "task", list);
        } catch (error) {
            if (!(error instanceof IntentResolutionError) || !forbidden(error.cause)) throw error;
            items = await hydratedTasks(ws, project, error);
        }
    }
    if (items.some((task) => task.projectId !== project.id || !validRow(task, ws.workspaceId))) {
        throw new IntentResolutionError("incomplete", "task");
    }
    return items.filter((task) => task.status !== "DONE" && task.active !== false);
}

export async function resolveWorkRefs(ws: Workspace, input: {
    project?: IntentRef<"project">; task?: IntentRef<"task">; tags?: readonly IntentRef<"tag">[];
}): Promise<{ project?: ClockifyApi.Project; task?: ClockifyApi.Task; tags: ClockifyApi.Tag[] }> {
    const projectRef = input.project === undefined ? undefined : query(input.project);
    const taskRef = input.task === undefined ? undefined : query(input.task);
    const tagRefs = input.tags?.map(query) ?? [];
    let project: ClockifyApi.Project | undefined;
    let task: ClockifyApi.Task | undefined;
    if (projectRef || taskRef) {
        // Explicit IDs may name an archived project. Its state is needed by the permission check.
        const projects = await collect(ws, "project", ws.iterProjects({
            ...(projectRef?.by === "id" ? {} : { archived: false }),
            ...(!projectRef && taskRef ? { hydrated: true } : {}),
        }, pages("project")));
        if (projectRef) project = requireOne("project", projects, projectRef);
        if (taskRef) {
            const candidates: ClockifyApi.Task[] = [];
            for (const parent of project ? [project] : projects.filter((item) => !item.archived)) {
                for (const item of await tasksOf(ws, parent, !projectRef)) candidates.push(item);
            }
            task = requireOne("task", candidates, taskRef);
            const parentId = task.projectId;
            project = projects.find((item) => item.id === parentId);
            if (!project) throw new IntentResolutionError("incomplete", "task");
        }
    }
    const selected = new Map<string, ClockifyApi.Tag>();
    if (tagRefs.length) {
        const available = (await tags(ws)).filter((item) => !item.archived);
        for (const ref of tagRefs) {
            const tag = requireOne("tag", available, ref);
            selected.set(tag.id, tag);
        }
    }
    return { ...(project && { project }), ...(task && { task }), tags: [...selected.values()] };
}
