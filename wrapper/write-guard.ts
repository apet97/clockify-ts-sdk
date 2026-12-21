// The one pre-send check the CLI and MCP write paths share: the plan guard, then the measured role table.
// A refusal throws the guard's typed error; a read the check needs and cannot make lets the write through.
import { findOperation, type OperationInput } from "./operations.js";
import { planGuard, PlanUnavailableError, SettingsConflictError } from "./plan-guard.js";
import { checkRole, type RoleCheck } from "./role-guard.js";
import { brandErrorClass } from "./src/errors/brand.js";
import type { ClockifyApiClient } from "./src/index.js";
import { loadWorkspaceCaller } from "./workspace-access.js";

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
    ) {
        super("The " + role + " role cannot call " + operationId + " in this workspace's settings" +
            (denial ? " (Clockify answers " + String(denial.status) + (denial.code === undefined ? "" : " code " + String(denial.code)) + ")" : "") + ".");
        this.name = "RoleDeniedError";
    }
}
brandErrorClass(RoleDeniedError, "RoleDeniedError");

export interface WriteGuardResult {
    /** Unknown role cells: the write is sent unchecked for the role. */
    readonly warnings: readonly string[];
}

type Settings = Readonly<Record<string, unknown>>;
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

/** The starts a lock date is compared with: the new start (a timer without one starts now) and, for an update or delete, the stored one. */
async function entryStarts(client: ClockifyApiClient, workspaceId: string, action: string, input: OperationInput): Promise<(number | undefined)[]> {
    const body = record(input.body);
    const starts: (number | undefined)[] = [];
    if (action !== "timeEntries.delete" && (action !== "timeEntries.update" || body.start !== undefined)) {
        starts.push(body.start === undefined || body.start === null ? (action === "timeEntries.update" ? undefined : Date.now()) : instant(body.start));
    }
    if (EXISTING_ENTRY.has(action)) {
        const timeEntryId = record(input.path).timeEntryId;
        const stored = typeof timeEntryId === "string" && timeEntryId
            ? await client.timeEntries.get({ workspaceId, timeEntryId }).then((entry: unknown) => record(record(entry).timeInterval).start, () => undefined)
            : undefined;
        starts.push(instant(stored));
    }
    return starts;
}

/**
 * The settings that decide this call's role answer. The measured lock-date and force-timer refusals hold only for
 * some inputs: a lock date refuses only entries that start (or, for an update or delete, started) before it, and
 * Force timer only an end time. When the input is outside them, the call is judged as in an unlocked workspace or
 * one without Force timer. `undetermined` is set when a lock date applies but a start or the date cannot be read.
 */
async function effectiveSettings(
    client: ClockifyApiClient, workspaceId: string, action: string, input: OperationInput, settings: Settings,
): Promise<{ settings: Settings; undetermined?: Settings }> {
    if (!ENTRY_WRITES.has(action)) return { settings };
    let effective: Settings = settings;
    const body = record(input.body);
    if (settings.timeTrackingMode === "STOPWATCH_ONLY" && action !== "timeEntries.delete" && (body.end === undefined || body.end === null)) {
        effective = { ...effective, timeTrackingMode: "DEFAULT" };
    }
    const lock = settings.lockTimeEntries;
    if (typeof lock !== "string" || !lock) return { settings: effective };
    const unlocked = { ...effective, lockTimeEntries: null };
    const lockMs = instant(lock);
    const starts = await entryStarts(client, workspaceId, action, input);
    if (lockMs === undefined || starts.some((start) => start === undefined)) return { settings: effective, undetermined: unlocked };
    return { settings: starts.every((start) => start! >= lockMs) ? unlocked : effective };
}

/**
 * The client refuses a path ID that is empty, "." or ".." before sending anything (pathSegment in
 * src/core/request.ts), so such a write needs no check and costs no read.
 */
function refusedLocally(template: string, workspaceId: string, input: OperationInput): boolean {
    const path = record(input.path);
    return [...template.matchAll(/\{(\w+)\}/g)].some(([, name = ""]) => {
        const value = name === "workspaceId" ? workspaceId : path[name];
        return typeof value === "string" && ["", ".", ".."].includes(value);
    });
}

/**
 * Check one write (SDK action name, operationId or exact MCP tool name) before it is sent: throws
 * PlanUnavailableError or SettingsConflictError for a call the plan or settings refuse or would strand, and
 * RoleDeniedError for one the measured role table refuses. A lock-date or Force timer refusal applies only to the
 * inputs it covers (see effectiveSettings). Reads, unknown operations and reads that fail pass.
 */
export async function guardWrite(
    client: ClockifyApiClient, workspaceId: string, operation: string, input: OperationInput = {},
): Promise<WriteGuardResult> {
    const found = findOperation(operation);
    if (!found || found.effect === "read" || !workspaceId || refusedLocally(found.path, workspaceId, input)) return { warnings: [] };
    try {
        await planGuard(client, workspaceId).check(found.name, input);
    } catch (error) {
        if (error instanceof PlanUnavailableError || error instanceof SettingsConflictError) throw error;
    }
    const caller = await loadWorkspaceCaller(client, workspaceId).catch(() => undefined);
    const role = caller?.context.role;
    if (!caller || !role) return { warnings: [] };
    const { settings, undetermined } = await effectiveSettings(client, workspaceId, found.name, input, caller.context.settings ?? {});
    const answer = checkRole(found.name, role, settings);
    if (!answer.ok && undetermined && checkRole(found.name, role, undetermined).ok) {
        return { warnings: [`The lock date refuses ${role} entries that start before it, and this entry's start or the lock date could not be read; the request is sent unchecked for the lock.`] };
    }
    if (!answer.ok) throw new RoleDeniedError(answer.operationId, role, answer.denial, answer.source);
    return { warnings: answer.warning ? [answer.warning] : [] };
}
