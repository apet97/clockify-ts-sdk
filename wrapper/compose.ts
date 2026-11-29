/**
 * Atomic multi-step composition with transactional rollback. A composed
 * operation is an ordered list of steps; `runComposition` executes them and owns
 * the transactional semantics so callers (e.g. a "create client → project → task
 * → tags" work-package) don't each re-implement them:
 *
 * - A **required** step that throws rolls back every entity created so far (its
 *   `undo`s run in REVERSE order) and reports a clean failure — no orphans.
 * - A **best-effort** step (`required: false`) that throws becomes a warning and
 *   the run continues.
 * - Only entities a step actually CREATED get an `undo`; reused entities are
 *   never rolled back.
 *
 * - A step failure that may have been APPLIED (`classifyWriteOutcome` is not
 *   "definitely-failed") has no undo, so a failed run reports it as a
 *   `possibly_committed` rollback warning, never as a clean workspace. A
 *   best-effort step's ambiguous failure is also added to `warnings` as
 *   `possibly_committed`, so an `ok` run never presents it as cleanly absent.
 *
 * This module is pure orchestration — all I/O lives in the step closures, so it
 * has no transport dependency and is fully fixture-testable. Its only import is
 * the error classifier. `EntityRef` and `Warning` are defined locally
 * (structurally compatible with the receipt types the CLI/MCP layers use).
 */
import { classifyWriteOutcome, type WriteOutcomeClassification } from "./errors.js";

/** A created/reused entity, structurally compatible with the CLI/MCP receipt refs. */
export interface EntityRef {
    type: string;
    id: string;
    name?: string;
    projectId?: string;
}

/** A non-fatal note (`code` optional, mirroring the reference receipt shape). */
export interface Warning {
    code?: string;
    message: string;
}

export interface StepResult {
    kind: "done";
    created?: EntityRef[];
    reused?: EntityRef[];
    warnings?: Warning[];
    /** Compensating action to undo this step's creates if a later required step fails.
     *  Omitting it on a step that returns `created` is allowed, but those creates can
     *  never be rolled back: a later required failure reports them as a `no_undo`
     *  rollback warning rather than pretending the workspace is clean. */
    undo?: () => Promise<void>;
}

export interface CompositionStep {
    label: string;
    /** Required: a throw rolls back + fails. Best-effort (false): a throw warns + continues. */
    required: boolean;
    /** How a throw from `run` is judged. Default `classifyWriteOutcome`: anything but
     *  "definitely-failed" may have left state on Clockify. Override for a step that
     *  knows its failure came before any write was sent (e.g. an ambiguous-name lookup). */
    classifyFailure?: (err: unknown) => WriteOutcomeClassification;
    run(): Promise<StepResult>;
}

export type CompositionStatus =
    | { kind: "ok" }
    | {
          kind: "failed";
          label: string;
          message: string;
          /** The raw thrown value from the failing step, so a caller can rethrow it
           *  with its original class/status instead of losing it to a bare Error
           *  rebuilt from `message`. */
          error?: unknown;
          rolledBack: EntityRef[];
          rollbackWarnings: Warning[];
      };

export interface CompositionOutcome {
    created: EntityRef[];
    reused: EntityRef[];
    warnings: Warning[];
    status: CompositionStatus;
}

/**
 * The truthful cleanup note for a FAILED composition. Reassuring ("Nothing partial
 * was left behind.") ONLY when rollback was clean; when rollback itself failed
 * (rollbackWarnings non-empty) it must say so — otherwise the receipt tells the
 * caller the workspace is clean while orphaned entities remain. Pass
 * `outcome.status.rollbackWarnings`; never assume clean.
 */
export function leftBehindNote(rollbackWarnings: readonly { message: string }[]): string {
    if (rollbackWarnings.length === 0) return "Nothing partial was left behind.";
    return `WARNING: some already-created items could NOT be rolled back and may remain — ${rollbackWarnings
        .map((w) => w.message)
        .join("; ")}. Please check the workspace before retrying.`;
}

interface Undoable {
    refs: EntityRef[];
    undo: () => Promise<void>;
}

/** Render a thrown value without ever throwing: `String()` throws for a
 *  null-prototype object or a value whose `toString` throws, and an escape
 *  from here would skip the rollback of every completed step. */
function describeError(err: unknown): string {
    try {
        return err instanceof Error ? err.message : String(err);
    } catch {
        return Object.prototype.toString.call(err);
    }
}

/** Judge a failed step without ever throwing: a caller-supplied
 *  `classifyFailure` that throws would otherwise escape `runComposition` and
 *  skip the rollback of every completed step. A classifier that cannot answer
 *  is treated as "possibly-committed" — never as a clean failure. */
function classifyStepFailure(step: CompositionStep, err: unknown): WriteOutcomeClassification {
    try {
        return (step.classifyFailure ?? classifyWriteOutcome)(err);
    } catch {
        return "possibly-committed";
    }
}

async function rollback(undos: Undoable[]): Promise<{ rolledBack: EntityRef[]; rollbackWarnings: Warning[] }> {
    const rolledBack: EntityRef[] = [];
    const rollbackWarnings: Warning[] = [];
    for (let i = undos.length - 1; i >= 0; i -= 1) {
        const entry = undos[i]!;
        try {
            await entry.undo();
            rolledBack.push(...entry.refs);
        } catch (err) {
            const what = entry.refs.map((r) => `${r.type} ${r.name ?? r.id}`).join(", ");
            rollbackWarnings.push({
                code: "rollback_failed",
                message: `Could not roll back ${what}: ${describeError(err)}`,
            });
        }
    }
    return { rolledBack, rollbackWarnings };
}

/**
 * Run `steps` in order with transactional rollback. A failed required step rolls
 * back prior creates (in reverse) and returns `status.kind === "failed"`; a failed
 * best-effort step is collected as a warning and the run continues.
 *
 * @example
 * ```ts
 * const outcome = await runComposition([
 *   { label: "client", required: false, run: async () => {
 *       const c = await api.createClient(name);
 *       // Clockify refuses to delete an active client or project (400), so undo
 *       // archives first — see archiveThenDeleteClient / archiveThenDeleteProject.
 *       const undo = () => archiveThenDeleteClient({ workspaceId, id: c.id, adapter: clientAdapter });
 *       return { kind: "done", created: [{ type: "client", id: c.id, name }], undo };
 *   } },
 *   { label: "project", required: true, run: async () => {
 *       const p = await api.createProject(name);
 *       const undo = () => archiveThenDeleteProject({ workspaceId, id: p.id, adapter: projectAdapter });
 *       return { kind: "done", created: [{ type: "project", id: p.id, name }], undo };
 *   } },
 * ]);
 * if (outcome.status.kind === "failed") {
 *   console.error(outcome.status.message, leftBehindNote(outcome.status.rollbackWarnings));
 * }
 * ```
 */
export async function runComposition(steps: CompositionStep[]): Promise<CompositionOutcome> {
    const created: EntityRef[] = [];
    const reused: EntityRef[] = [];
    const warnings: Warning[] = [];
    const undos: Undoable[] = [];
    const unrollbackable: EntityRef[] = [];
    // Failed steps whose write may still have been applied: never rolled back.
    const possiblyCommitted: Warning[] = [];

    for (const step of steps) {
        let result: StepResult;
        try {
            result = await step.run();
        } catch (err) {
            const message = describeError(err);
            const ambiguous: Warning | undefined =
                classifyStepFailure(step, err) === "definitely-failed"
                    ? undefined
                    : {
                          code: "possibly_committed",
                          message: `${step.label} failed with an ambiguous outcome (${message}); it may have changed Clockify and was not rolled back, so verify it`,
                      };
            if (ambiguous) possiblyCommitted.push(ambiguous);
            if (!step.required) {
                warnings.push({ code: "step_failed", message: `${step.label}: ${message}` });
                // The run may still succeed, so the ok receipt must carry the
                // ambiguity too: a possibly-created entity is never cleanly absent.
                if (ambiguous) warnings.push(ambiguous);
                continue;
            }
            const { rolledBack, rollbackWarnings } = await rollback(undos);
            if (unrollbackable.length > 0) {
                rollbackWarnings.push({
                    code: "no_undo",
                    message: `No rollback was registered for ${unrollbackable.map((r) => `${r.type} ${r.name ?? r.id}`).join(", ")}`,
                });
            }
            rollbackWarnings.push(...possiblyCommitted);
            return { created, reused, warnings, status: { kind: "failed", label: step.label, message, error: err, rolledBack, rollbackWarnings } };
        }

        if (result.created?.length) created.push(...result.created);
        if (result.reused?.length) reused.push(...result.reused);
        if (result.warnings?.length) warnings.push(...result.warnings);
        // Only steps that actually CREATED something get an undo — never roll back a reuse.
        // A create with no compensator can never be rolled back, so remember it and say so
        // on failure; otherwise leftBehindNote would report a clean workspace that isn't.
        if (result.created?.length) {
            if (result.undo) undos.push({ refs: result.created, undo: result.undo });
            else unrollbackable.push(...result.created);
        }
    }

    return { created, reused, warnings, status: { kind: "ok" } };
}
