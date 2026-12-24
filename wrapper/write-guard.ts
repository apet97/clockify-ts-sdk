// The write guard: the write policy that the CLI and the MCP server create their clients with. Before a write is
// sent, it refuses the call when a measured input limit, the workspace plan, the settings or the measured role table
// say that Clockify would refuse it. decideWrite is the decision, a pure function. writeGuard reads the facts at the edge and keeps them.
import { inputLimitProblems } from "./input-limits.js";
import { findOperation, matchOperation, OperationInputError, type Operation, type OperationInput } from "./operations.js";
import {
    checkSettings, judgePlan, planGuard, readRequiredFields, readsRequiredFields, SettingsConflictError,
    type PlanUnavailableError, type RequiredFieldFacts, type TimerWarning, type WorkspacePlanFacts,
} from "./plan-guard.js";
import { checkRole, roleAction, type RoleCheck } from "./role-guard.js";
import type { WritePolicy, WriteRequest } from "./src/core/index.js";
import { brandErrorClass } from "./src/errors/brand.js";
import type { ClockifyApiClient } from "./src/index.js";
import { loadWorkspaceCaller } from "./workspace-access.js";

export type { WritePolicy, WriteRequest };

/** The measured role table refuses this call for the caller's role in the current settings. */
export class RoleDeniedError extends Error {
    readonly code = "role_access_restricted";
    readonly statusCode = 403;
    readonly recovery = "Ask a workspace owner or admin to make this call, or to change your role or the setting behind the refusal.";
    constructor(
        readonly operationId: string,
        readonly role: string,
        /** The refusal Clockify returned for this role in the recording. */
        readonly denial: RoleCheck["denial"],
        readonly source: string | undefined,
        /** The role may make this call about the caller, and the request names another person. */
        readonly ownOnly = false,
        /** The request names the caller, and Clockify refuses the role its own. It is sent for another person. */
        readonly ownRefused = false,
    ) {
        super("The " + role + " role cannot call " + operationId + (ownOnly ? " for another person" : ownRefused ? " for the caller" : "") + " in this workspace's settings" +
            (denial ? " (Clockify answers " + String(denial.status) + (denial.code === undefined ? "" : " code " + String(denial.code)) + ")" : "") + ".");
        this.name = "RoleDeniedError";
    }
}
brandErrorClass(RoleDeniedError, "RoleDeniedError");

type Settings = Readonly<Record<string, unknown>>;

/**
 * What the guard knows about one workspace and its caller. A part that could not be read is undefined, and no
 * write is refused on an undefined part.
 */
export interface WorkspaceWriteFacts {
    /** The plan, the feature flags and the settings of the workspace. */
    readonly plan: WorkspacePlanFacts | undefined;
    /** The caller's one measured role and the settings it is judged under. Undefined for a hidden, unmeasured or combined role. */
    readonly caller: {
        readonly role: string; readonly settings: Settings;
        /** The caller's user ID. Without it, no write is refused for the person that it names. */
        readonly userId?: string;
    } | undefined;
}

/** Everything decideWrite reads besides the call itself. */
export interface WriteFacts extends WorkspaceWriteFacts {
    /** The workspace custom fields. Empty when they were not read. */
    readonly customFields: readonly RequiredFieldFacts[];
    /** The start of the stored entry that an update or a delete changes. Undefined when it was not read. */
    readonly storedStart: unknown;
    /** The time, in epoch ms, at which a timer without a start begins. */
    readonly now: number;
}

export type WriteVerdict =
    /** The write is sent. Each warning names a check that could not be made. `timer` says why Clockify will refuse to stop the timer that this write starts. */
    | { readonly kind: "allow"; readonly warnings: readonly string[]; readonly timer?: readonly TimerWarning[] }
    | { readonly kind: "refuse"; readonly error: PlanUnavailableError | SettingsConflictError | RoleDeniedError };

const record = (value: unknown): Settings =>
    value !== null && typeof value === "object" && !Array.isArray(value) ? value as Settings : {};

const ENTRY_WRITES = new Set(["timeEntries.create", "timeEntries.createForUser", "timeEntries.update", "timeEntries.delete"]);
const EXISTING_ENTRY = new Set(["timeEntries.update", "timeEntries.delete"]);

/** An instant with a zone (Z or an offset) as epoch ms; anything else is undetermined. */
function instant(value: unknown): number | undefined {
    if (typeof value !== "string" || !/(?:Z|[+-]\d{2}:?\d{2})$/i.test(value.trim())) return undefined;
    const ms = Date.parse(value);
    return Number.isNaN(ms) ? undefined : ms;
}

/** Whether the role answer for this call depends on the start of the stored entry: an update or delete under a lock date. */
function readsStoredStart(action: string, settings: Settings): boolean {
    return EXISTING_ENTRY.has(action) && typeof settings.lockTimeEntries === "string" && settings.lockTimeEntries !== "";
}

/** The code of Clockify's refusal of a time entry before the lock date. */
const LOCKED_ENTRY = 1003;

/**
 * The settings that decide this call's role answer. The measured lock-date and force-timer refusals hold only for
 * some inputs: a lock date refuses only entries that start (or, for an update or delete, started) before it, and
 * Force timer only an end time. When the input is outside them, the call is judged as in an unlocked workspace or
 * one without Force timer. `lock` says whether the lock date covers the entry: "undetermined" when a start or the
 * date cannot be read, and "timer" for a new timer that starts before the date, which Clockify starts and does not
 * stop. It is absent for the writes whose entries this cannot tell, such as a bulk update.
 */
function effectiveSettings(
    action: string, input: OperationInput, settings: Settings, { storedStart, now }: Pick<WriteFacts, "storedStart" | "now">,
): { settings: Settings; lock?: "covers" | "undetermined" | "timer" } {
    if (!ENTRY_WRITES.has(action)) return { settings };
    let effective: Settings = settings;
    const body = record(input.body);
    const open = body.end === undefined || body.end === null;
    if (settings.timeTrackingMode === "STOPWATCH_ONLY" && action !== "timeEntries.delete" && open) {
        effective = { ...effective, timeTrackingMode: "DEFAULT" };
    }
    const lock = settings.lockTimeEntries;
    if (typeof lock !== "string" || !lock) return { settings: effective };
    const unlocked = { ...effective, lockTimeEntries: null };
    const lockMs = instant(lock);
    // The starts the lock date is compared with: the new start (a timer without one starts now) and, for an update or delete, the stored one.
    const starts: (number | undefined)[] = [];
    if (action !== "timeEntries.delete" && (action !== "timeEntries.update" || body.start !== undefined)) {
        starts.push(body.start === undefined || body.start === null ? (action === "timeEntries.update" ? undefined : now) : instant(body.start));
    }
    if (EXISTING_ENTRY.has(action)) starts.push(instant(storedStart));
    if (lockMs === undefined || starts.some((start) => start === undefined)) return { settings: effective, lock: "undetermined" };
    if (starts.every((start) => start! >= lockMs)) return { settings: unlocked };
    return { settings: effective, lock: open && !EXISTING_ENTRY.has(action) ? "timer" : "covers" };
}

/** Why a write is sent although the role table holds a refusal for the lock date. */
const LOCK_TEXTS = {
    undetermined: (role: string) => `The lock date refuses ${role} entries that start before it, and this entry's start or the lock date could not be read; the request is sent unchecked for the lock.`,
    timer: (role: string) => `This timer starts before the lock date. Clockify accepts such a start from the ${role} role and then refuses to stop the timer (403 code ${LOCKED_ENTRY}). The lock date does not bind an owner or an administrator.`,
};

/**
 * The verdict for one write on the facts given: the plan and settings checks, then the measured role table. `operation`
 * is what findOperation takes, or the official operationId that checkRole and RoleDeniedError give. A lock-date or Force timer refusal applies only to the inputs it covers (see
 * effectiveSettings). A read, an unknown operation, an undefined fact and an unmeasured role cell allow the write, and
 * so does every other case that the recordings do not show as refused: a wrong refusal here blocks valid work, and a
 * missing one costs a request that Clockify answers with its own refusal.
 */
export function decideWrite(operation: string, input: OperationInput, facts: WriteFacts): WriteVerdict {
    const found = findOperation(operation) ?? findOperation(roleAction(operation));
    if (!found || found.effect === "read") return { kind: "allow", warnings: [] };
    const warnings: string[] = [], timer: TimerWarning[] = [];
    if (facts.plan) {
        const { refusal, unrecorded } = judgePlan(found.name, facts.plan, input);
        if (refusal) return { kind: "refuse", error: refusal };
        if (unrecorded) warnings.push(`The ${String(unrecorded.plan)} plan does not have ${[...unrecorded.features].sort().join(" and ")}, and no recording shows whether Clockify refuses a time entry with them; the request is sent unchecked for the plan.`);
        try {
            const later = checkSettings(found.name, facts.plan.settings, input, facts.customFields);
            if (later) timer.push(later);
        } catch (error) {
            if (error instanceof SettingsConflictError) return { kind: "refuse", error };
            throw error;
        }
    }
    if (!facts.caller) return { kind: "allow", warnings, ...(timer.length > 0 && { timer }) };
    const { role } = facts.caller;
    const { settings, lock } = effectiveSettings(found.name, input, facts.caller.settings, facts);
    const answer = checkRole(found.name, role, settings);
    // Under a lock date the role table says "varies", with the refusal of a locked entry for the roles that get one.
    const locked = lock !== undefined && answer.denial?.code === LOCKED_ENTRY;
    const person = record(input.path).userId ?? record(input.body).userId, caller = facts.caller.userId;
    const named = caller !== undefined && typeof person === "string", foreign = named && answer.ownOnly === true && person !== caller;
    const own = named && answer.ownRefused === true && person === caller;
    const ok = locked ? lock !== "covers" && checkRole(found.name, role, { ...settings, lockTimeEntries: null }).ok : answer.ok && !foreign && !own;
    if (!ok) return { kind: "refuse", error: new RoleDeniedError(answer.operationId, role, answer.denial, answer.denial?.source ?? answer.source, foreign, own) };
    if (locked && lock === "timer") timer.push({ reason: "lock-date", missing: [], text: LOCK_TEXTS.timer(role) });
    else if (locked) warnings.push(LOCK_TEXTS.undetermined(role));
    else if (answer.warning) warnings.push(answer.warning);
    return { kind: "allow", warnings, ...(timer.length > 0 && { timer }) };
}

interface IdentifiedWrite {
    readonly operation: Operation;
    readonly workspaceId: string | undefined;
    readonly input: OperationInput;
}

/** The body of a raw write as the operation's input: JSON text parsed, a form as its fields. Undefined when it cannot be read. */
function rawBody(body: unknown): { readonly value: unknown } | undefined {
    if (body === undefined || body === null) return { value: undefined };
    if (typeof FormData !== "undefined" && body instanceof FormData) return { value: Object.fromEntries(body) };
    if (typeof body !== "string") return undefined;
    try {
        return { value: JSON.parse(body) as unknown };
    } catch {
        return undefined;
    }
}

/** The operation, workspace and input of a write. Undefined for a raw write that names no single operation or whose body cannot be read. */
function identify(write: WriteRequest): IdentifiedWrite | undefined {
    if (write.kind === "operation") {
        const operation = findOperation(write.operationId);
        const { workspaceId, ...path } = write.pathParams;
        return operation && { operation, workspaceId: typeof workspaceId === "string" ? workspaceId : undefined, input: { path, query: write.queryParams, body: write.body } };
    }
    const body = rawBody(write.body);
    const matched = body && matchOperation(write.method, write.path);
    if (!matched) return undefined;
    const { workspaceId, ...path } = matched.path;
    return { operation: matched.operation, workspaceId, input: { path, query: write.queryParams, body: body.value } };
}

/** Kept facts that are older than this are read again before the next write is judged. */
const FACTS_MAX_AGE_MS = 60_000;
/** Writes that change a fact the guard keeps: a custom field or a role. After one, the next write reads the facts again. */
const CHANGES_KEPT_FACTS = /^(?:customFields\.|users\.(?:giveRole|removeRole)$)/;

interface WorkspaceRead {
    /** On the clock that nobody can set back (performance.now), so an old role never outlives its minute. */
    readonly at: number;
    readonly workspace: Promise<WorkspaceWriteFacts>;
    fields: Promise<readonly RequiredFieldFacts[]> | undefined;
}

/** A read that fails leaves its fact undefined. The client has repeated the read already, so it is kept as any other. */
async function readWorkspace(client: ClockifyApiClient, workspaceId: string): Promise<WorkspaceWriteFacts> {
    const plan = await planGuard(client, workspaceId).facts().catch(() => undefined);
    const caller = await loadWorkspaceCaller(client, workspaceId).catch(() => undefined);
    if (caller?.context.role === undefined) return { plan, caller: undefined };
    const { role, settings = {}, userId } = caller.context;
    return { plan, caller: { role, settings, userId } };
}

export interface WriteGuardOptions {
    /**
     * Called with a text for a write that is sent: once for each distinct check that could not be made, such as an
     * unmeasured role cell, and for every timer that Clockify starts and then refuses to stop (`timer`).
     */
    readonly onWarning?: (warning: string, timer?: TimerWarning) => void;
}

/**
 * The write policy for `createClockifyClient({ writePolicy })`. It throws PlanUnavailableError or SettingsConflictError
 * for a write that the plan or the settings refuse, RoleDeniedError for one that the measured role table refuses, and
 * OperationInputError for a body outside a measured limit (`inputLimitRefusal`), before any fact is read.
 * `reader` gives the client that reads the facts; it is called at the first write, so it can give the guarded client
 * itself.
 *
 * The facts (plan, settings, the caller's role, custom fields) are read once for each workspace and kept for 60
 * seconds, or until this client changes a custom field or a role. A refusal is made only on facts that were read for
 * this call: when kept facts refuse, they are read again and the write is judged again. A fact that cannot be read
 * does not refuse a write.
 */
export function writeGuard(reader: () => ClockifyApiClient, options: WriteGuardOptions = {}): WritePolicy {
    const kept = new Map<string, WorkspaceRead>();
    const warned = new Set<string>();

    const read = (workspaceId: string): WorkspaceRead => {
        const entry: WorkspaceRead = { at: performance.now(), workspace: readWorkspace(reader(), workspaceId), fields: undefined };
        kept.set(workspaceId, entry);
        return entry;
    };

    const judge = async (entry: WorkspaceRead, workspaceId: string, { operation, input }: IdentifiedWrite): Promise<WriteVerdict> => {
        const client = reader();
        const workspace = await entry.workspace;
        // Read only for an entry create on a plan that can have custom fields; a failed read skips only their check.
        const customFields = workspace.plan && readsRequiredFields(operation.name, workspace.plan)
            ? await (entry.fields ??= readRequiredFields(client, workspaceId).catch(() => []))
            : [];
        const timeEntryId = record(input.path).timeEntryId;
        const storedStart = workspace.caller && readsStoredStart(operation.name, workspace.caller.settings) && typeof timeEntryId === "string"
            ? await client.timeEntries.get({ workspaceId, timeEntryId }).then((stored: unknown) => record(record(stored).timeInterval).start, () => undefined)
            : undefined;
        return decideWrite(operation.name, input, { ...workspace, customFields, storedStart, now: Date.now() });
    };

    return async (write) => {
        const call = identify(write);
        if (!call || call.operation.effect === "read") return;
        const problems = inputLimitProblems(call.operation.name, call.input.body);
        if (problems.length > 0) throw new OperationInputError(call.operation.name, problems);
        if (!call.workspaceId) return;
        const { workspaceId } = call;
        const last = kept.get(workspaceId);
        const earlier = last && performance.now() - last.at < FACTS_MAX_AGE_MS ? last : undefined;
        let verdict = await judge(earlier ?? read(workspaceId), workspaceId, call);
        if (verdict.kind === "refuse" && earlier) verdict = await judge(read(workspaceId), workspaceId, call);
        if (verdict.kind === "refuse") throw verdict.error;
        if (CHANGES_KEPT_FACTS.test(call.operation.name)) kept.delete(workspaceId);
        for (const timer of verdict.timer ?? []) options.onWarning?.(timer.text, timer);
        for (const warning of verdict.warnings) {
            if (warned.has(warning)) continue;
            warned.add(warning);
            options.onWarning?.(warning);
        }
    };
}
