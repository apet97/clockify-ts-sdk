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

function refNames(refs: EntityRef[]): string {
    return refs.map((r) => `${r.type} ${r.name ?? r.id}`).join(", ");
}

/**
 * Undoes the creates after the first `keep`, last one first. A later record can use an earlier one, and Clockify takes
 * a deleted client off its projects. So a record that stays, or may exist, keeps every create before it.
 */
async function rollback(undos: Undoable[], keep: number): Promise<{ rolledBack: EntityRef[]; rollbackWarnings: Warning[] }> {
    const rolledBack: EntityRef[] = [];
    const rollbackWarnings: Warning[] = [];
    for (let i = undos.length - 1; i >= keep; i -= 1) {
        const entry = undos[i]!;
        try {
            await entry.undo();
            rolledBack.push(...entry.refs);
        } catch (err) {
            rollbackWarnings.push({
                code: "rollback_failed",
                message: `Could not roll back ${refNames(entry.refs)}: ${describeError(err)}`,
            });
            keep = i;
        }
    }
    if (keep > 0) {
        rollbackWarnings.push({
            code: "rollback_skipped",
            message: `Kept ${refNames(undos.slice(0, keep).flatMap((entry) => entry.refs))}, because a record that may exist can use it`,
        });
    }
    return { rolledBack, rollbackWarnings };
}

export async function runComposition(steps: CompositionStep[]): Promise<CompositionOutcome> {
    const created: EntityRef[] = [];
    const reused: EntityRef[] = [];
    const warnings: Warning[] = [];
    const undos: Undoable[] = [];
    const unrollbackable: EntityRef[] = [];
    const possiblyCommitted: Warning[] = [];
    let keep = 0;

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
            if (ambiguous) {
                possiblyCommitted.push(ambiguous);
                keep = undos.length;
            }
            if (!step.required) {
                warnings.push({ code: "step_failed", message: `${step.label}: ${message}` });
                if (ambiguous) warnings.push(ambiguous);
                continue;
            }
            const { rolledBack, rollbackWarnings } = await rollback(undos, keep);
            if (unrollbackable.length > 0) {
                rollbackWarnings.push({
                    code: "no_undo",
                    message: `No rollback was registered for ${refNames(unrollbackable)}`,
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
            else {
                unrollbackable.push(...result.created);
                keep = undos.length;
            }
        }
    }

    return { created, reused, warnings, status: { kind: "ok" } };
}
