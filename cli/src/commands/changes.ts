import type { Capability, CapabilityEntity } from "@apet97/clockify115-sdk/capabilities";
import type { ApplyResult, JournalRecord, PlanJournal, PlanProgress, WorkspacePlan } from "@apet97/clockify115-sdk/plan";
import { InvalidArgumentError, type Command } from "commander";

import { UsageError } from "../failure.js";
import { resolveFlags } from "../flags.js";
import { AlreadyReportedError, fixedColumns, printError, printObject, printRecords, type OutputOptions } from "../output.js";
import { JournalFileError, planJournal } from "../plan-journal.js";
import { failureStatus } from "../write-outcome.js";

import { readTextInput, resolveContext, rootProgram } from "./helpers.js";
import { leafCommand } from "./leaf-command.js";
import { requireOperation } from "./operations.js";
import type { Registrar, Services } from "./types.js";

const CAN_KEYS = ["action", "status", "evidence", "source", "reason", "requiredPlan", "requiredFeatures", "recovery", "match"];
const PLAN_KEYS = ["version", "id", "workspaceId", "userId", "counts", "items"] satisfies (keyof WorkspacePlan)[];
const APPLY_KEYS = ["planId", "complete", "applied", "skipped", "unchanged", "results"];
const RECONCILE = "Keep this plan and journal. Confirm no writer is active, then compare the change with Clockify and resolve the journal record before you try it again. The other changes can go on in a new plan without this change and with the same journal.";
const RESUME = "Then resume with the same reviewed plan, full budget and journal, or make a new plan without this change and keep the journal.";

async function workspace(command: Command, services: Services, output: OutputOptions) {
    const { client, workspaceId } = await resolveContext(command, services, output);
    const { loadWorkspaceCaller } = await import("@apet97/clockify115-sdk/workspace-access");
    const caller = await loadWorkspaceCaller(client, workspaceId);
    return client.workspace(workspaceId).withContext(caller.context);
}

async function readJson(source: string, label: string): Promise<unknown> {
    if (label !== "--entity" && source !== "-" && !source.startsWith("@")) {
        throw new UsageError(`Provide ${label} as @file or - for stdin.`);
    }
    const text = await readTextInput(source, label);
    try {
        return JSON.parse(text ?? "");
    } catch {
        throw new UsageError(`${label} is not valid JSON.`);
    }
}

function budget(value: string): number {
    if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) {
        throw new InvalidArgumentError("must be a nonnegative integer in the safe range.");
    }
    return Number(value);
}

function journalPath(value: string): string {
    if (!value.trim() || value === "-" || /^(?:file:|:memory:$)/i.test(value)) {
        throw new InvalidArgumentError("choose a persistent journal file path.");
    }
    return value;
}

async function checkedInput<T>(source: string, label: string, parse: (input: unknown) => T): Promise<T> {
    const input = await readJson(source, label);
    try {
        return parse(input);
    } catch (error) {
        if (!(error instanceof TypeError || error instanceof RangeError)) throw error;
        throw new UsageError(`${label}: ${error.message}`);
    }
}

async function entity(source: string): Promise<CapabilityEntity> {
    const { parseCapabilityEntity } = await import("@apet97/clockify115-sdk/capabilities");
    return checkedInput(source, "--entity", parseCapabilityEntity);
}

function showDecision(action: string, decision: Capability, output: OutputOptions): void {
    if (output.mode !== "table" || output.fields) {
        printObject({ action, ...decision }, output);
        return;
    }
    const { match, ...summary } = decision;
    printObject({
        action, ...summary, plan: match.plan.normalized ?? match.plan.supplied,
        ...(match.blockedSettings.length && { blockedSettings: match.blockedSettings }),
    }, output);
}

function showPlan(plan: WorkspacePlan, output: OutputOptions): void {
    if (output.mode !== "table" || output.fields) {
        printObject(plan, output);
        return;
    }
    const { items, ...summary } = plan;
    printObject(summary, output);
    printRecords(items.map(({ change, kind, changed, capability, restriction }) => ({
        key: change.key, action: change.action, kind, changed, status: capability.status,
        evidence: capability.evidence, restriction,
    })), output);
}

async function showResult(planId: string, result: ApplyResult, output: OutputOptions): Promise<void> {
    const { getStableErrorCode } = await import("@apet97/clockify115-sdk/errors");
    const { results, ...counts } = result;
    const rows = results.map(({ error, ...row }) => ({
        ...row, ...(error !== undefined && { error: { code: getStableErrorCode(error) ?? "error", status: failureStatus(error) } }),
    }));
    const summary = { planId, ...counts };
    if (output.mode !== "table" || output.fields) {
        printObject({ ...summary, results: rows }, output);
        return;
    }
    printObject(summary, output);
    printRecords(rows.map(({ position, key, action, status, entityId }) => ({ position, key, action, status, entityId })), output);
}

async function stopped(output: OutputOptions, result: ApplyResult): Promise<never> {
    const { getStableErrorCode, recoveryForCode } = await import("@apet97/clockify115-sdk/errors");
    const last = result.results.at(-1);
    const uncertain = last?.status !== "failed";
    const prior = result.applied + result.skipped > 0;
    const stage = prior ? "partially_applied" : uncertain ? "dispatched_unknown" : "dispatched_rejected";
    const cause = getStableErrorCode(last?.error);
    const change = `Change ${JSON.stringify(last?.key)}`;
    printError(uncertain ? `${change} may already have applied.`
        : `${change} was not applied${cause ? ` (${cause})` : ""}.`, output, failureStatus(last?.error), {
        code: uncertain ? "reconcile" : "failed", retryable: false,
        recovery: uncertain ? [last?.reason, RECONCILE].filter(Boolean).join(" ") : `${cause ? recoveryForCode(cause) : last.reason ?? "Review the failure."} ${RESUME}`,
    }, undefined, { stage, replaySafe: !prior && !uncertain });
    throw new AlreadyReportedError();
}

/** The rows of a plan whose key the journal has for other content, as after a correction in the source file. */
async function changedRows(plan: WorkspacePlan, journal: PlanJournal): Promise<{ message: string; recovery: string } | undefined> {
    const rows: { key: string; record: JournalRecord }[] = [];
    for (const { change, journalKey, fingerprint } of plan.items) {
        const record = await journal.read(journalKey);
        if (record && record.fingerprint !== fingerprint) rows.push({ key: JSON.stringify(change.key), record });
    }
    if (rows.length === 0) return undefined;
    const list = (...states: JournalRecord["state"][]) => rows.filter(({ record }) => states.includes(record.state))
        .map(({ key, record: { entityId } }) => entityId === undefined ? key : `${key} (${entityId})`).join(", ");
    const applied = list("committed"), failed = list("failed"), open = list("pending", "reconcile");
    return {
        message: `The journal has other content under the key of ${rows.map(({ key }) => key).join(", ")}.`,
        recovery: [
            applied && `Already applied: ${applied}. Keep the journal, leave this out of the plan and correct the record with an update under a new key. A create under a new key makes a second record.`,
            failed && `Not applied: ${failed}. Use a new key.`,
            open && `Not known to be applied: ${open}. Compare it with Clockify and resolve its journal record before you go on.`,
        ].filter(Boolean).join(" "),
    };
}

async function apply(
    ws: Awaited<ReturnType<typeof workspace>>, plan: WorkspacePlan,
    options: { journal: string; budget: number }, output: OutputOptions,
): Promise<void> {
    const { MutationPlanError, PlanJournalError } = await import("@apet97/clockify115-sdk/plan");
    const journal = planJournal(options.journal);
    const progress: PlanProgress[] = [];
    let result: ApplyResult;
    try {
        result = await ws.apply(plan, {
            budget: options.budget, journal, onProgress(row) { progress.push(row); },
        });
    } catch (error) {
        const applied = progress.filter((row) => row.status === "applied").length;
        const skipped = progress.filter((row) => row.status === "skipped").length;
        const prior = applied + skipped > 0;
        if (progress.length) await showResult(plan.id, {
            complete: false, applied, skipped, unchanged: progress.length - applied - skipped, results: progress,
        }, output);
        const storage = error instanceof PlanJournalError;
        const invalid = error instanceof MutationPlanError;
        const pending = journal.hasPending();
        if (!storage && !invalid && !progress.length && !pending) throw error;
        const file = storage && error.cause instanceof JournalFileError ? error.cause : undefined;
        const code = storage || invalid ? error.code : pending ? "reconcile" : "partial";
        const changed = storage && error.code === "fingerprint-mismatch" ? await changedRows(plan, journal) : undefined;
        const reason = changed?.message ?? file?.message ?? (storage || invalid ? error.message : "The plan stopped before completion.");
        const key = pending ? plan.items[progress.length]?.change.key : invalid ? error.key : undefined;
        const message = key === undefined ? reason : `Change ${JSON.stringify(key)}. ${reason}`;
        const recovery = pending ? RECONCILE
            : changed ? changed.recovery
            : storage ? "Check the original journal and plan before continuing. Never switch journals to retry a write."
            : code === "budget" ? `Review all ${plan.counts.mutations} mutations, including completed changes, before choosing a budget.`
            : code === "scope" ? "Use the workspace and caller who reviewed this plan."
            : "Review a fresh plan for the outstanding changes. Keep the existing journal.";
        printError(message, output, failureStatus(error), { code, recovery, retryable: false }, undefined, {
            stage: prior ? "partially_applied" : pending ? "dispatched_unknown" : "before_dispatch",
            replaySafe: !prior && !storage && !pending,
        });
        throw new AlreadyReportedError();
    } finally {
        journal.close();
    }
    await showResult(plan.id, result, output);
    if (!result.complete) await stopped(output, result);
}

export const registerChangesCommands: Registrar = (program, services) => {
    leafCommand(program, "can", "read")
        .description("Check one SDK action for the current workspace and caller, with evidence.")
        .argument("<action>", "SDK operation, for example projects.create.")
        .option("--entity <json|@file|->", "Known facts about the request or target.")
        .addHelpText("after", "\nExamples:\n" +
            "  $ clk115 can projects.create --entity '{\"visibility\":\"private\"}' --json\n" +
            "  $ clk115 can auditLogReport.search\n" +
            "\nUse --json for the full match, including sources and any missing settings. Unknown is not a grant.\n")
        .action(async function (this: Command, reference: string, opts: { entity?: string }) {
            const output = fixedColumns(CAN_KEYS, resolveFlags(rootProgram(this)));
            const { name } = await requireOperation(reference);
            const context = opts.entity === undefined ? {} : { entity: await entity(opts.entity) };
            const ws = await workspace(this, services, output);
            showDecision(name, ws.can(name, context), output);
        });

    leafCommand(program, "plan", "read")
        .description("Preview workspace changes and emit a complete SDK plan as JSON by default.")
        .argument("<changes>", "JSON array of SDK workspace changes as @file or - for stdin.")
        .addHelpText("after", "\nExamples:\n" +
            "  $ clk115 plan @changes.json > plan.json\n" +
            "  $ clk115 plan @changes.json --output table\n" +
            "\nReview and store the complete JSON privately. Tables and field selections are for display only.\n")
        .action(async function (this: Command, source: string) {
            const root = rootProgram(this);
            const output = fixedColumns(PLAN_KEYS, resolveFlags(root));
            if (output.mode === "table" && root.getOptionValue("output") === undefined) output.mode = "json";
            const { parseWorkspaceChanges } = await import("@apet97/clockify115-sdk/plan");
            const changes = await checkedInput(source, "changes", parseWorkspaceChanges);
            const ws = await workspace(this, services, output);
            showPlan(await ws.plan(changes), output);
        });

    leafCommand(program, "apply", "destructive")
        .description("Apply a reviewed SDK plan in order, resuming from a private journal.")
        .argument("<plan>", "Unmodified plan JSON as @file or - for stdin.")
        .requiredOption("--budget <N>", "Maximum mutations in the entire plan, including completed ones.", budget)
        .requiredOption("--journal <path>", "Private SQLite file. Use the same path on every attempt.", journalPath)
        .addHelpText("after", "\nExamples:\n" +
            "  $ clk115 apply @plan.json --budget 3 --journal changes.sqlite --json\n" +
            "\nTrust and review the plan before applying. A failed or uncertain write stops the plan with exit 1.\n" +
            "On reconcile, check Clockify and resolve the journal record before trying again.\n")
        .action(async function (this: Command, source: string, opts: { budget: number; journal: string }) {
            const output = fixedColumns(APPLY_KEYS, resolveFlags(rootProgram(this)));
            const input = await readJson(source, "plan");
            if (!input || typeof input !== "object" || Array.isArray(input)) throw new UsageError("Expected a reviewed SDK plan object.");
            const ws = await workspace(this, services, output);
            await apply(ws, input as WorkspacePlan, opts, output);
        });
};
