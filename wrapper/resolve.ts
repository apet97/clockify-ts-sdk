import { nameKey, storedName } from "./internal/name-key.js";

export interface ClarifyOption {
    id: string;
    label: string;
}

export interface ClarifyResult {
    clarify: string;
    options?: ClarifyOption[];
}

export interface ArchivedFilter {
    archived?: boolean;
}

export function looksLikeClockifyId(value: string): boolean {
    return /^[0-9a-f]{24}$/i.test(value.trim());
}

export type NameMatch<T> =
    | { kind: "none" }
    | { kind: "one"; entity: T }
    | { kind: "many"; matches: T[] };

export function matchByName<T extends { name: string; archived?: boolean }>(
    items: T[],
    name: string,
    opts?: { includeArchived?: boolean; matchKeys?: readonly string[] },
): NameMatch<T> {
    const keys = opts?.matchKeys ?? ["name"];
    const named = (target: string) => items.filter(
        (item) =>
            (opts?.includeArchived || !item.archived) &&
            keys.some((key) => {
                const value = (item as Record<string, unknown>)[key];
                return typeof value === "string" && nameKey(value) === target;
            }),
    );
    let matches = named(nameKey(name));
    // Clockify stores two spaces as one. The name as it is written comes first, because a stored name can hold two spaces.
    if (matches.length === 0) matches = named(nameKey(storedName(name)));
    if (matches.length === 0) return { kind: "none" };
    const [first, ...rest] = matches;
    if (rest.length === 0 && first) return { kind: "one", entity: first };
    return { kind: "many", matches };
}

/** A person is named by the full name or by the email address. */
const USER_KEYS = ["name", "email"] as const;

const MAX_SUGGESTIONS = 12;

function optionLabel(item: { name: string; archived?: boolean }): string {
    return item.archived ? `${item.name} (archived)` : item.name;
}

export function suggestOptions<T extends { id: string; name: string; archived?: boolean }>(
    items: T[],
    query: string,
    opts?: { includeArchived?: boolean },
): ClarifyOption[] {
    const candidates = opts?.includeArchived ? items : items.filter((item) => !item.archived);
    const q = nameKey(query);
    const contains = q ? candidates.filter((item) => nameKey(item.name).includes(q)) : [];
    const pool = contains.length > 0 ? contains : candidates;
    return pool
        .slice(0, MAX_SUGGESTIONS)
        .map((item) => ({ id: item.id, label: optionLabel(item) }));
}

export type ResolveEntityResult<T> =
    | { ok: true; id: string; name?: string | undefined; entity?: T }
    | { ok: false; clarify: ClarifyResult };

async function listBothArchivedStates<T extends { id: string }>(
    list: (filter?: ArchivedFilter) => Promise<T[]>,
): Promise<T[]> {
    const [active, archived] = await Promise.all([
        list({ archived: false }),
        list({ archived: true }),
    ]);
    const seen = new Set(active.map((item) => item.id));
    return [...active, ...archived.filter((item) => !seen.has(item.id))];
}

export async function resolveEntityRef<T extends { id: string; name: string; archived?: boolean }>(
    ref: { id?: string | undefined; name?: string | undefined },
    opts: {
        noun: string;
        verb: string;
        list: (filter?: ArchivedFilter) => Promise<T[]>;
        includeArchived?: boolean;
        notFoundHint?: string;
        verifyId?: boolean;
    },
): Promise<ResolveEntityResult<T>> {
    const rawId = ref.id?.trim();
    const isHexId = !!rawId && looksLikeClockifyId(rawId);
    if (rawId && isHexId && !opts.verifyId) return { ok: true, id: rawId, name: ref.name };
    const query = (ref.name?.trim() || rawId || "").trim();
    const includeArchived = opts.includeArchived === true;
    const items = includeArchived ? await listBothArchivedStates(opts.list) : await opts.list();
    if (rawId) {
        const exact = items.find((item) => item.id === rawId);
        if (exact) return { ok: true, id: exact.id, name: exact.name, entity: exact };
        if (isHexId && opts.verifyId) {
            const article = /^[aeiou]/i.test(opts.noun) ? "an" : "a";
            return {
                ok: false,
                clarify: {
                    clarify: `I couldn't find ${article} ${opts.noun} with id ${rawId} to ${opts.verb}.`,
                },
            };
        }
    }
    const match = matchByName(items, query, { includeArchived });
    if (match.kind === "one") {
        return { ok: true, id: match.entity.id, name: match.entity.name, entity: match.entity };
    }
    if (match.kind === "many") {
        const qualifier = includeArchived ? "" : "active ";
        return {
            ok: false,
            clarify: {
                clarify: `More than one ${qualifier}${opts.noun} is named "${query}". Which one should I ${opts.verb}?`,
                options: match.matches.map((m) => ({ id: m.id, label: optionLabel(m) })),
            },
        };
    }
    const options = suggestOptions(items, query, { includeArchived });
    const article = includeArchived ? (/^[aeiou]/i.test(opts.noun) ? "an" : "a") : "an active";
    const base = options.length
        ? `I couldn't find ${article} ${opts.noun} named "${query}". Did you mean one of these?`
        : `There is no ${includeArchived ? "" : "active "}${opts.noun} named "${query}" to ${opts.verb}.`;
    return {
        ok: false,
        clarify: {
            clarify: opts.notFoundHint ? `${base} ${opts.notFoundHint}` : base,
            ...(options.length ? { options } : {}),
        },
    };
}

export async function resolveProjectTaskRefs(
    refs: { projectId?: string; projectName?: string; taskId?: string; taskName?: string },
    opts: {
        verb: string;
        listProjects: (
            filter?: ArchivedFilter,
        ) => Promise<Array<{ id: string; name: string; archived?: boolean }>>;
        listTasks: (projectId: string) => Promise<Array<{ id: string; name: string }>>;
        projectNotFoundHint?: string;
    },
): Promise<
    | {
          ok: true;
          projectId?: string | undefined;
          projectName?: string | undefined;
          taskId?: string | undefined;
          taskName?: string | undefined;
      }
    | { ok: false; clarify: ClarifyResult }
> {
    let projectId: string | undefined;
    let projectName: string | undefined;
    if (refs.projectId?.trim() || refs.projectName?.trim()) {
        const project = await resolveEntityRef(
            { id: refs.projectId, name: refs.projectName },
            {
                noun: "project",
                verb: opts.verb,
                list: opts.listProjects,
                ...(opts.projectNotFoundHint !== undefined
                    ? { notFoundHint: opts.projectNotFoundHint }
                    : {}),
            },
        );
        if (!project.ok) return project;
        projectId = project.id;
        projectName = project.name;
    }

    let taskId: string | undefined;
    let taskName: string | undefined;
    const rawTaskId = refs.taskId?.trim();
    if (rawTaskId && looksLikeClockifyId(rawTaskId)) {
        taskId = rawTaskId;
        taskName = refs.taskName;
    } else if (rawTaskId || refs.taskName?.trim()) {
        const query = (refs.taskName ?? rawTaskId ?? "").trim();
        if (!projectId) {
            return {
                ok: false,
                clarify: {
                    clarify: `To ${opts.verb} task "${query}" I need the project. Which project is it in?`,
                },
            };
        }
        const scopedProjectId = projectId;
        const task = await resolveEntityRef(
            { id: rawTaskId, name: refs.taskName },
            { noun: "task", verb: opts.verb, list: () => opts.listTasks(scopedProjectId) },
        );
        if (!task.ok) return task;
        taskId = task.id;
        taskName = task.name;
    }

    return { ok: true, projectId, projectName, taskId, taskName };
}

export async function resolveUserRef(
    ref: { id?: string; name?: string },
    opts: {
        verb: string;
        meUserId: string;
        /** With their email addresses, which can name a person too. */
        listUsers: () => Promise<Array<{ id: string; name: string; email?: string }>>;
        trustIds?: boolean;
    },
): Promise<{ ok: true; userId: string; label: string } | { ok: false; clarify: ClarifyResult }> {
    if ((ref.id?.trim() || ref.name || "").trim().toLowerCase() === "me") {
        return { ok: true, userId: opts.meUserId, label: "you" };
    }
    const rawId = ref.id?.trim();
    if (opts.trustIds && rawId && looksLikeClockifyId(rawId)) {
        return { ok: true, userId: rawId, label: ref.name ?? rawId };
    }
    const users = await opts.listUsers();
    const query = (ref.name?.trim() || ref.id || "").trim();
    let user = rawId ? users.find((u) => u.id === rawId) : undefined;
    if (!user && rawId && looksLikeClockifyId(rawId)) {
        return {
            ok: false,
            clarify: {
                clarify: `I couldn't find a workspace user with id ${rawId} to ${opts.verb}.`,
            },
        };
    }
    if (!user && query) {
        const match = matchByName(users, query, { matchKeys: USER_KEYS });
        if (match.kind === "many") {
            return {
                ok: false,
                clarify: {
                    clarify: `Several workspace users match "${query}". Which one should I ${opts.verb}?`,
                    options: match.matches.map((u) => ({ id: u.id, label: u.name })),
                },
            };
        }
        if (match.kind === "one") user = match.entity;
    }
    if (!user) {
        return {
            ok: false,
            clarify: {
                clarify: `"${query}" isn't a workspace member, so I can't ${opts.verb} them.`,
                options: suggestOptions(users, query),
            },
        };
    }
    return { ok: true, userId: user.id, label: user.name };
}

async function resolveRefList(
    refs: string[],
    opts: {
        verb: string;
        pluralNoun: string;
        singularPhrase: string;
        pronoun: string;
        list: () => Promise<Array<{ id: string; name: string }>>;
        special?: (ref: string) => { id: string; label: string } | undefined;
        trustIds?: boolean;
        matchKeys?: readonly string[];
    },
): Promise<{ ok: true; ids: string[]; labels: string[] } | { ok: false; clarify: ClarifyResult }> {
    const ids: string[] = [];
    const labels: string[] = [];
    const push = (id: string, label: string): void => {
        if (!ids.includes(id)) {
            ids.push(id);
            labels.push(label);
        }
    };
    let items: Array<{ id: string; name: string }> | undefined;
    for (const raw of refs) {
        const ref = raw.trim();
        if (!ref) continue;
        const special = opts.special?.(ref);
        if (special) {
            push(special.id, special.label);
            continue;
        }
        if (opts.trustIds && looksLikeClockifyId(ref)) {
            push(ref, ref);
            continue;
        }
        if (!items) items = await opts.list();
        const byId = items.find((x) => x.id === ref);
        if (byId) {
            push(byId.id, byId.name);
            continue;
        }
        const match = looksLikeClockifyId(ref) ? { kind: "none" } as const
            : matchByName(items, ref, opts.matchKeys && { matchKeys: opts.matchKeys });
        if (match.kind === "one") {
            push(match.entity.id, match.entity.name);
            continue;
        }
        if (match.kind === "many") {
            return {
                ok: false,
                clarify: {
                    clarify: `Several ${opts.pluralNoun} match "${ref}". Which one should I ${opts.verb}?`,
                    options: match.matches.map((x) => ({ id: x.id, label: x.name })),
                },
            };
        }
        return {
            ok: false,
            clarify: {
                clarify: `"${ref}" isn't ${opts.singularPhrase}, so I can't ${opts.verb} ${opts.pronoun}.`,
                options: suggestOptions(items, ref),
            },
        };
    }
    return { ok: true, ids, labels };
}

export async function resolveUserRefs(
    refs: string[],
    opts: {
        verb: string;
        meUserId: string;
        listUsers: () => Promise<Array<{ id: string; name: string; email?: string }>>;
        verifyIds?: boolean;
    },
): Promise<
    { ok: true; userIds: string[]; labels: string[] } | { ok: false; clarify: ClarifyResult }
> {
    const r = await resolveRefList(refs, {
        verb: opts.verb,
        pluralNoun: "workspace users",
        singularPhrase: "a workspace member",
        pronoun: "them",
        list: opts.listUsers,
        special: (ref) =>
            ref.toLowerCase() === "me" ? { id: opts.meUserId, label: "you" } : undefined,
        trustIds: !opts.verifyIds,
        matchKeys: USER_KEYS,
    });
    return r.ok ? { ok: true, userIds: r.ids, labels: r.labels } : r;
}

export async function resolveGroupRefs(
    refs: string[],
    opts: { verb: string; listGroups: () => Promise<Array<{ id: string; name: string }>> },
): Promise<
    { ok: true; groupIds: string[]; labels: string[] } | { ok: false; clarify: ClarifyResult }
> {
    const r = await resolveRefList(refs, {
        verb: opts.verb,
        pluralNoun: "user groups",
        singularPhrase: "a user group",
        pronoun: "it",
        list: opts.listGroups,
        trustIds: false,
    });
    return r.ok ? { ok: true, groupIds: r.ids, labels: r.labels } : r;
}

export async function resolveTagRefs(
    refs: string[],
    opts: { verb: string; listTags: () => Promise<Array<{ id: string; name: string }>> },
): Promise<
    { ok: true; tagIds: string[]; labels: string[] } | { ok: false; clarify: ClarifyResult }
> {
    const r = await resolveRefList(refs, {
        verb: opts.verb,
        pluralNoun: "workspace tags",
        singularPhrase: "a workspace tag",
        pronoun: "it",
        list: opts.listTags,
        trustIds: true,
    });
    return r.ok ? { ok: true, tagIds: r.ids, labels: r.labels } : r;
}

export async function resolveUserFilter(
    userId: string | undefined,
    opts: {
        verb: string;
        meUserId: string;
        listUsers: () => Promise<Array<{ id: string; name: string; email?: string }>>;
        defaultTo?: string;
    },
): Promise<{ ok: true; userId: string | undefined } | { ok: false; clarify: ClarifyResult }> {
    if (!userId?.trim()) return { ok: true, userId: opts.defaultTo };
    const user = await resolveUserRef(
        { id: userId },
        { verb: opts.verb, meUserId: opts.meUserId, listUsers: opts.listUsers, trustIds: true },
    );
    return user.ok ? { ok: true, userId: user.userId } : user;
}
