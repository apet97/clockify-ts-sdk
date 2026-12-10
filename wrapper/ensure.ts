import { classifyWriteOutcome, PartialOperationError } from "./errors.js";
import { nameKey } from "./internal/name-key.js";
import { matchByName } from "./resolve.js";

export interface NamedRecord {
    id: string;
    name: string;
    archived?: boolean;
}

export interface EnsureResult<T> {
    entity: T;
    id: string;
    created: boolean;
}

export interface FindOrCreateOptions<T extends NamedRecord> {
    name: string;
    list: () => Promise<T[]>;
    create: (name: string) => Promise<T>;
    includeArchived?: boolean;
    scopeKey?: string;
}

const ensureFlights = new Map<string, Promise<EnsureResult<NamedRecord>>>();
const FLIGHT_KEY_SEPARATOR = "\u0000";

function flightKeyFor(scopeKey: string, noun: string, name: string, includeArchived: boolean | undefined): string {
    // Stryker disable next-line EqualityOperator: `!== true` yields the same two
    // partitions with swapped labels, and the label is never read back.
    return [scopeKey, noun, nameKey(name), includeArchived === true].join(
        FLIGHT_KEY_SEPARATOR,
    );
}

async function findOrCreate<T extends NamedRecord>(
    noun: string,
    opts: FindOrCreateOptions<T>,
): Promise<EnsureResult<T>> {
    if (opts.scopeKey) {
        const effectiveKey = flightKeyFor(opts.scopeKey, noun, opts.name, opts.includeArchived);
        const current = ensureFlights.get(effectiveKey);
        if (current) return { ...((await current) as EnsureResult<T>), created: false };
        const { scopeKey: _scopeKey, ...unscoped } = opts;
        const flight = findOrCreate(noun, unscoped);
        ensureFlights.set(effectiveKey, flight);
        try {
            return await flight;
        } finally {
            // Stryker disable next-line ConditionalExpression: no caller replaces a
            // live entry, so this cannot differ from `true` today. It stays so a
            // future one that does is not deleted by an older flight settling late.
            if (ensureFlights.get(effectiveKey) === flight) ensureFlights.delete(effectiveKey);
        }
    }
    const existing = await findExisting(noun, opts);
    if (existing) return existing;
    let entity: T;
    try {
        entity = await opts.create(opts.name);
    } catch (err) {
        if (!isConflict(err)) throw err;
        const winner = await findExisting(noun, opts);
        if (winner) return winner;
        throw err;
    }
    return { entity, id: entity.id, created: true };
}

async function findExisting<T extends NamedRecord>(
    noun: string,
    opts: FindOrCreateOptions<T>,
): Promise<EnsureResult<T> | undefined> {
    const match = matchByName(
        await opts.list(),
        opts.name,
        opts.includeArchived !== undefined ? { includeArchived: opts.includeArchived } : {},
    );
    if (match.kind === "one") return { entity: match.entity, id: match.entity.id, created: false };
    if (match.kind === "many") {
        throw new Error(
            `More than one ${noun} is named "${opts.name}"; resolve the duplicate explicitly before ensuring it.`,
        );
    }
    return undefined;
}

function isConflict(err: unknown): boolean {
    const status = (err as { statusCode?: unknown } | null | undefined)?.statusCode;
    return status === 400 || status === 409;
}

export function ensureTag<T extends NamedRecord>(
    opts: FindOrCreateOptions<T>,
): Promise<EnsureResult<T>> {
    return findOrCreate("tag", opts);
}

export function ensureProject<T extends NamedRecord>(
    opts: FindOrCreateOptions<T>,
): Promise<EnsureResult<T>> {
    return findOrCreate("project", opts);
}

export function ensureClient<T extends NamedRecord>(
    opts: FindOrCreateOptions<T>,
): Promise<EnsureResult<T>> {
    return findOrCreate("client", opts);
}

export interface ArchiveThenDeleteResult {
    id: string;
    projectId: string;
    clientId: string;
    archived: boolean;
    deleted: boolean;
}

export interface ArchiveThenDeleteTarget {
    workspaceId: string;
    id: string;
}

export interface ArchiveThenDeleteArchiveInput<
    TCurrent extends object,
> extends ArchiveThenDeleteTarget {
    current: TCurrent & { name: string };
}

export interface ArchiveThenDeleteAdapter<TCurrent extends object> {
    getCurrent: (target: ArchiveThenDeleteTarget) => Promise<TCurrent>;
    archive: (input: ArchiveThenDeleteArchiveInput<TCurrent>) => Promise<void>;
    delete: (target: ArchiveThenDeleteTarget) => Promise<void>;
}

interface ArchiveThenDeleteOptions<TCurrent extends object> {
    noun: "project" | "client";
    workspaceId: string;
    id: string;
    adapter: ArchiveThenDeleteAdapter<TCurrent>;
    alreadyArchived?: boolean;
}

type ArchiveAction = "already-archived" | "archived-by-call";

async function archiveIfActive<TCurrent extends object>(
    opts: ArchiveThenDeleteOptions<TCurrent>, target: ArchiveThenDeleteTarget,
): Promise<ArchiveAction> {
    if (opts.alreadyArchived) return "already-archived";
    const current = await opts.adapter.getCurrent(target);
    if ("archived" in current && current.archived === true) return "already-archived";

    const name = "name" in current && typeof current.name === "string" ? current.name : "";
    if (!name) {
        throw new Error(
            `Cannot archive ${opts.noun} before delete: the ${opts.noun} has no name to carry through the replace-PUT.`,
        );
    }
    await opts.adapter.archive({ ...target, current: { ...current, name } });
    return "archived-by-call";
}

async function archiveThenDelete<TCurrent extends object>(
    opts: ArchiveThenDeleteOptions<TCurrent>,
): Promise<ArchiveThenDeleteResult> {
    const target: ArchiveThenDeleteTarget = {
        workspaceId: opts.workspaceId,
        id: opts.id,
    };
    const archiveAction = await archiveIfActive(opts, target);
    try {
        await opts.adapter.delete(target);
    } catch (err) {
        if (archiveAction !== "archived-by-call") throw err;
        throw PartialOperationError.wrap(err, `The ${opts.noun} ${opts.id} was archived, but the delete failed: ${err instanceof Error ? err.message : String(err)}`, {
            entity: opts.noun,
            id: opts.id,
            applied: ["archive"],
            failed: "delete",
            failedOutcome: classifyWriteOutcome(err) === "definitely-failed" ? "not-applied" : "unknown",
        });
    }
    return {
        id: opts.id,
        projectId: opts.id,
        clientId: opts.id,
        archived: archiveAction === "archived-by-call",
        deleted: true,
    };
}

export interface ArchiveThenDeleteEntityOptions<TCurrent extends object> {
    workspaceId: string;
    id: string;
    adapter: ArchiveThenDeleteAdapter<TCurrent>;
    alreadyArchived?: boolean;
}

export function archiveThenDeleteProject<TCurrent extends object>(
    opts: ArchiveThenDeleteEntityOptions<TCurrent>,
): Promise<ArchiveThenDeleteResult> {
    return archiveThenDelete({
        noun: "project",
        workspaceId: opts.workspaceId,
        id: opts.id,
        adapter: opts.adapter,
        ...(opts.alreadyArchived !== undefined ? { alreadyArchived: opts.alreadyArchived } : {}),
    });
}

export function archiveThenDeleteClient<TCurrent extends object>(
    opts: ArchiveThenDeleteEntityOptions<TCurrent>,
): Promise<ArchiveThenDeleteResult> {
    return archiveThenDelete({
        noun: "client",
        workspaceId: opts.workspaceId,
        id: opts.id,
        adapter: opts.adapter,
        ...(opts.alreadyArchived !== undefined ? { alreadyArchived: opts.alreadyArchived } : {}),
    });
}
