import { classifyWriteOutcome, type WriteOutcomeClassification } from "./errors.js";

export interface EntityRef {
    type: string;
    id: string;
    name?: string;
    projectId?: string;
}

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
    required: boolean;
    classifyFailure?: (err: unknown) => WriteOutcomeClassification;
    run(): Promise<StepResult>;
}

export type CompositionStatus =
    | { kind: "ok" }
    | {
          kind: "failed";
          label: string;
          message: string;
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

function describeError(err: unknown): string {
    try {
        return err instanceof Error ? err.message : String(err);
    } catch {
        return Object.prototype.toString.call(err);
    }
}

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
        if (result.created?.length) {
            if (result.undo) undos.push({ refs: result.created, undo: result.undo });
            else unrollbackable.push(...result.created);
        }
    }

    return { created, reused, warnings, status: { kind: "ok" } };
}
