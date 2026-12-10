import { statSync, readdirSync } from "node:fs";
import path from "node:path";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { createMockClockifyServer, type MockClockifyServer } from "../../../scripts/mock-clockify-server.mjs";
import { loadContext } from "../../src/client.js";
import { ConfirmationTokenStore } from "../../src/orchestration/confirmation.js";
import { buildServer } from "../../src/server.js";
import { riskForTool } from "../../src/tool-risk.js";
import { selectToolSurface } from "../../src/tools/discovery.js";
import { type Envelope, type MockOptions, type MockRole, openStdioSession, ROLE_MATRIX } from "../stdio-session.js";

// Runs one intent of the corpus as a scripted client: the calls a competent agent would make, the server's own
// next actions followed verbatim, and then the outcome class and the state of the mock are graded. Nothing here is a
// model: the numbers describe the server's contract and cost for a fixed script.

export const OUTCOMES = ["completed", "missing_info", "alternative", "permission_or_config", "partial", "uncertain", "rate_limited"] as const;
export type Outcome = (typeof OUTCOMES)[number];
/** An error envelope that no outcome class covers. Never expected; always a mismatch. */
export type Observed = Outcome | "unclassified";
export type Surface = "lean" | "full";
export type Args = Record<string, unknown>;

/**
 * Defects the server still has, by id, each reproduced by an intent's knownDefects marker. The baseline's eleven
 * (D1-D9, D12, Q1) are fixed; baseline.json and baseline.md record them.
 */
export const DEFECTS: Readonly<Record<string, string>> = {};
export type DefectId = string;

/** Offered actions that fail because of a known defect, matched against "target args: code ...". */
const ACTION_DEFECTS: Array<{ id: DefectId; label: RegExp }> = [];

export interface Failure {
    text: string;
    defect?: DefectId;
}

export interface Run {
    mock: MockClockifyServer;
    /** The envelope of the last agent call. */
    last: Envelope | undefined;
    results: Envelope[];
    /** Switches an outside step flips, read by a failRequest the intent supplies. */
    flags: Record<string, boolean>;
    /** Moves the server's confirmation clock (intents with clock: true only). */
    advance(ms: number): void;
    /** Per agent call: wall-clock milliseconds. Kept out of the receipt, which must not change with the clock. */
    durations: number[];
    /**
     * A model-eval trial's clock: the first and last instants it ran, so that a check of "today" or "last week" reads
     * the days of the trial and not of the process that grades it. The scripted suite leaves it out.
     */
    clock?: { start: number; end: number };
}

export type Step =
    /** A call the agent makes. On the lean surface a tool that is not listed goes through clockify_tools_read or _write. */
    | { call: string; args?: Args | ((run: Run) => Args) }
    /**
     * Run an action the last result offered, exactly as given. fill is what the agent adds when it fails naming that
     * input. repeat: follow it again for as long as each result offers it, as an agent reads a list to its end.
     */
    | { follow: "confirm" | "next" | "recovery"; tool?: string; fill?: Args; repeat?: true }
    /** Something outside the agent: an admin, another user, or time. */
    | { outside: string; act: (run: Run) => void };

export interface Check {
    name: string;
    holds: (run: Run, metrics: Metrics) => boolean;
    /** The defect that makes this check fail at the baseline. */
    defect?: DefectId;
}

export interface Intent {
    id: string;
    intent: string;
    role: MockRole | "admin";
    profile: string;
    surfaces: Surface[];
    /** Mock options (failRequest and so on), built per run so its closures start fresh. */
    mock?: (run: Run) => MockOptions;
    seed?: (mock: MockClockifyServer) => void;
    /** Run in process with a confirmation clock the plan can move. */
    clock?: true;
    plan: Step[];
    expected: Outcome;
    /** Writes the intent may make, matched against "METHOD /path". Any other 2xx write is an unintended mutation. */
    writes?: RegExp[];
    checks?: Check[];
    /** Defects this intent reproduces. Each must still produce a failure, and every failure must belong to one. */
    knownDefects?: Array<{ id: DefectId; surfaces?: Surface[] }>;
}

export interface CallRecord {
    tool: string;
    /** The tool a dispatcher call ran. */
    target?: string;
    kind: "call" | "follow" | "fill";
    ok: boolean;
    code?: string;
    textBytes: number;
    structuredBytes: number;
    requests: number;
}

export interface Metrics {
    toolCalls: number;
    calls: CallRecord[];
    requests: { total: number; refused: number; writes: number; writesApplied: number };
    resultBytes: { text: number; structured: number; maxText: number };
    tokensEstimate: { results: number; withList: number };
    repeatedFailingCalls: number;
    followedNotAsGiven: string[];
    deadEnds: string[];
    needsInput: string[];
    unintendedWrites: string[];
    missingActions: string[];
}

export interface SurfaceListing {
    tools: number;
    wireBytes: number;
    modelBytes: number;
    tokensEstimate: number;
}

export interface RunResult {
    id: string;
    intent: string;
    surface: Surface;
    role: string;
    profile: string;
    expected: Outcome;
    observed: Observed;
    failures: string[];
    status: "pass" | "known_defect" | "fail";
    knownDefects: DefectId[];
    metrics: Metrics;
}

export const TOKEN_METHOD = "UTF-8 bytes / 4, rounded up: an estimate, not a tokenizer count";
export const tokensOf = (bytes: number) => Math.ceil(bytes / 4);
const bytesOf = (text: string) => Buffer.byteLength(text, "utf8");
/** Record ids in a label, so that a receipt does not change with the ids the mock generates. */
const withoutIds = (label: string) => label.replace(/\b[0-9a-f]{24}\b/g, "<id>");

const RATE_LIMIT_CODES = new Set(["rate_limited", "rate_limited_retry_after"]);
const PERMISSION_CODES = new Set(["role_access_restricted", "auth_or_permission", "feature_unavailable", "manual_time_tracking_disabled", "addon_token_restricted", "entry_locked"]);
/** Warnings that mean the server took another route to the same goal. */
const ALTERNATIVE_WARNINGS = new Set(["amounts_hidden"]);
const UNCERTAIN_HINT = /may already have been applied|previous write may have applied/i;
const CALL_LIMIT = 12;

const changedAnything = (changed: Envelope["changed"]) =>
    Boolean(changed && [changed.created, changed.updated, changed.deleted].some((refs) => (refs?.length ?? 0) > 0));

/** The terminal outcome class of an envelope, from what a client can read in it. */
export function classify(envelope: Envelope | undefined): Observed {
    if (!envelope) return "unclassified";
    if (envelope.ok) {
        if (envelope.clarification) return "missing_info";
        const codes = new Set((envelope.warnings ?? []).map((warning) => warning.code));
        if (codes.has("partial_scan")) return "partial";
        if ([...codes].some((code) => ALTERNATIVE_WARNINGS.has(code))) return "alternative";
        return "completed";
    }
    if (envelope.error?.stage === "applied_render_failed" || UNCERTAIN_HINT.test(envelope.recovery?.hint ?? "")) return "uncertain";
    if (changedAnything(envelope.changed)) return "partial";
    const code = envelope.error?.code ?? "";
    if (RATE_LIMIT_CODES.has(code)) return "rate_limited";
    if (PERMISSION_CODES.has(code)) return "permission_or_config";
    // A name nobody visible holds: the caller must give another name or an id (Clockify hides what a role may not see).
    if (code === "invalid_request" || code === "not_found") return "missing_info";
    return "unclassified";
}

/**
 * A run passes with no failures. With known defects, each must still produce a failure (a fixed defect's marker must go)
 * and every failure must belong to a declared defect (a new failure is never hidden behind an old marker).
 */
export function verdict(failures: readonly Failure[], declared: readonly DefectId[]): { status: RunResult["status"]; failures: string[] } {
    const text = failures.map((failure) => (failure.defect ? `[${failure.defect}] ${failure.text}` : failure.text));
    const stray = failures.filter((failure) => !failure.defect || !declared.includes(failure.defect));
    const fixed = declared.filter((id) => !failures.some((failure) => failure.defect === id));
    if (stray.length > 0 || fixed.length > 0)
        return { status: "fail", failures: [...text, ...fixed.map((id) => `knownDefect ${id} no longer reproduces: remove the marker`)] };
    return { status: declared.length > 0 ? "known_defect" : "pass", failures: text };
}

/** Reports and lookups that Clockify takes as POST. */
const READ_POST = /\/reports\/|\/(info|totals|filter)$|user-filter|\/time-entries\/status|\/search$/;
export const isWrite = (request: { method: string; path: string }) => request.method !== "GET" && !(request.method === "POST" && READ_POST.test(request.path));

/** needs: arguments of the target the caller must add before the action can run. */
type Action = { tool: string; args?: Args; reason?: string; needs?: string[] };
const actionsOf = (envelope: Envelope | undefined): Array<Action & { from: "next" | "recovery" }> => [
    ...(envelope?.next ?? []).map((action) => ({ ...action, from: "next" as const })),
    ...(envelope?.recovery?.tool
        ? [{ tool: envelope.recovery.tool, ...(envelope.recovery.args && { args: envelope.recovery.args }), ...(envelope.recovery.hint !== undefined && { reason: envelope.recovery.hint }), from: "recovery" as const }]
        : []),
];
const isDispatcher = (tool: string) => tool === "clockify_tools_read" || tool === "clockify_tools_write";
const targetOf = (action: Action) => (isDispatcher(action.tool) && typeof action.args?.tool === "string" ? action.args.tool : action.tool);
const innerArgs = (action: Action): Args => (isDispatcher(action.tool) ? ((action.args?.arguments as Args | undefined) ?? {}) : (action.args ?? {}));
const carriesToken = (action: Action) => "confirm_token" in innerArgs(action);
const riskOf = (tool: string) => {
    try {
        return riskForTool(tool);
    } catch {
        return undefined;
    }
};
/** Field names a validation message names, such as "from" in "from: Invalid input". */
const namedFields = (message: string) => [...message.matchAll(/(?:^|[;,\n]\s*)([a-z_][A-Za-z_]*)(?:\.[A-Za-z_]+)*:/g)].map((match) => match[1]!);
const namesItsInput = (action: Action, envelope: Envelope) => {
    if (envelope.error?.code !== "invalid_request") return false;
    const fields = namedFields(envelope.error.message);
    const said = action.reason ?? "";
    return fields.length > 0 && fields.every((field) => said.includes(field));
};
const withFill = (action: Action, fill: Args): Action =>
    isDispatcher(action.tool) ? { ...action, args: { ...action.args, arguments: { ...innerArgs(action), ...fill } } } : { ...action, args: { ...action.args, ...fill } };

/**
 * In process by default: the same server, built per intent, over an in-memory transport, which keeps the suite within
 * its time budget on a loaded machine. AGENT_QUALIFICATION_TRANSPORT=stdio spawns the server per intent instead; the
 * tool results, and with them every number in the receipt, are the same bytes on both transports.
 */
export const TRANSPORT: "in_process" | "stdio" = process.env.AGENT_QUALIFICATION_TRANSPORT === "stdio" ? "stdio" : "in_process";

/** The build starts about three times faster than tsx; use it when it is not older than the source. */
function freshEntry(): "dist" | "src" {
    const root = path.resolve(import.meta.dirname, "../..");
    let built: number;
    try {
        built = statSync(path.join(root, "dist/index.js")).mtimeMs;
    } catch {
        return "src";
    }
    const newest = (dir: string): number =>
        readdirSync(dir, { withFileTypes: true }).reduce((max, item) => Math.max(max, item.isDirectory() ? newest(path.join(dir, item.name)) : statSync(path.join(dir, item.name)).mtimeMs), 0);
    return newest(path.join(root, "src")) <= built ? "dist" : "src";
}
export const SERVER_ENTRY = freshEntry();

async function connect(intent: Intent, surface: Surface, run: Run, options: MockOptions) {
    if (TRANSPORT === "stdio" && !intent.clock) {
        const session = await openStdioSession(intent.role, intent.profile, { ...options, tools: surface, entry: SERVER_ENTRY, clientName: "agent-qualification" });
        return { client: session.client, mock: session.mock, close: session.close };
    }
    // The stdio server reads the real clock, so an intent about time always runs in process, with a clock it can move.
    const mock = createMockClockifyServer(intent.role === "admin" ? options : { ...options, roleProfile: { matrix: ROLE_MATRIX, role: intent.role, profile: intent.profile } });
    const baseUrl = await mock.listen(0);
    let offset = 0;
    run.advance = (ms) => {
        offset += ms;
    };
    // Built as main() in src/index.ts builds it, from the environment the stdio session would set.
    const env = { CLOCKIFY_API_KEY: "mock-api-key-for-stdio-tests", CLOCKIFY_WORKSPACE_ID: mock.workspaceId, CLOCKIFY_BASE_URL: baseUrl, CLOCKIFY_MCP_TOOLS: surface };
    const ctx = loadContext(env, { confirmationStore: new ConfirmationTokenStore({ now: () => Date.now() + offset }) });
    const server = buildServer(ctx, { statelessToolGroups: selectToolSurface(env), readOnly: false });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    const client = new Client({ name: "agent-qualification", version: "0.0.0" });
    await client.connect(clientTransport);
    return {
        client,
        mock,
        close: async () => {
            await client.close();
            await server.close();
            await mock.close();
        },
    };
}

export async function runIntent(intent: Intent, surface: Surface, listings: Map<Surface, SurfaceListing>): Promise<RunResult> {
    const run: Run = {
        mock: undefined as unknown as MockClockifyServer,
        last: undefined,
        results: [],
        flags: {},
        advance: () => {
            throw new Error(`${intent.id} moves the clock without clock: true`);
        },
        durations: [],
    };
    const session = await connect(intent, surface, run, intent.mock?.(run) ?? {});
    run.mock = session.mock;
    const { client, mock } = session;
    const metrics: Metrics = {
        toolCalls: 0,
        calls: [],
        requests: { total: 0, refused: 0, writes: 0, writesApplied: 0 },
        resultBytes: { text: 0, structured: 0, maxText: 0 },
        tokensEstimate: { results: 0, withList: 0 },
        repeatedFailingCalls: 0,
        followedNotAsGiven: [],
        deadEnds: [],
        needsInput: [],
        unintendedWrites: [],
        missingActions: [],
    };
    const agentRequests: Array<{ method: string; path: string; status: number }> = [];
    const failedKeys = new Set<string>();
    try {
        const listed = await client.listTools();
        if (!listings.has(surface)) {
            const wireBytes = bytesOf(JSON.stringify(listed.tools));
            const modelBytes = bytesOf(JSON.stringify(listed.tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema }))));
            listings.set(surface, { tools: listed.tools.length, wireBytes, modelBytes, tokensEstimate: tokensOf(modelBytes) });
        }
        const names = new Set(listed.tools.map((tool) => tool.name));
        intent.seed?.(mock);

        const invoke = async (tool: string, args: Args) => {
            const before = mock.requests.length;
            const result = await client.callTool({ name: tool, arguments: args }).catch((err: unknown) => ({
                content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }],
                structuredContent: undefined,
            }));
            const served = mock.requests.slice(before);
            const text = (result.content as Array<{ text?: string }>).map((part) => part.text ?? "").join("");
            return { envelope: result.structuredContent as Envelope | undefined, served, textBytes: bytesOf(text), structuredBytes: result.structuredContent ? bytesOf(JSON.stringify(result.structuredContent)) : 0 };
        };
        // Every read action offered is run once as given, outside the agent's tally, to find the ones that cannot run.
        const probe = async (from: string, envelope: Envelope | undefined) => {
            for (const action of actionsOf(envelope)) {
                const target = targetOf(action);
                if (carriesToken(action)) continue;
                if (action.needs?.length) {
                    // An action that names the input it needs is not run as given, read or write; the caller adds that input first.
                    metrics.needsInput.push(withoutIds(`${target} ${JSON.stringify(innerArgs(action))} needs ${action.needs.join(", ")} (offered by ${from} as ${action.from})`));
                    continue;
                }
                if (riskOf(target) !== "read") continue;
                const { envelope: answer } = await invoke(action.tool, action.args ?? {});
                if (answer?.ok) continue;
                const label = withoutIds(`${target} ${JSON.stringify(innerArgs(action))}: ${answer?.error?.code ?? "no envelope"} (offered by ${from} as ${action.from})`);
                (answer && namesItsInput(action, answer) ? metrics.needsInput : metrics.deadEnds).push(label);
            }
        };
        const agent = async (kind: CallRecord["kind"], tool: string, args: Args) => {
            if (metrics.toolCalls >= CALL_LIMIT) throw new Error(`${intent.id} passed ${CALL_LIMIT} calls`);
            const startedAt = performance.now();
            const { envelope, served, textBytes, structuredBytes } = await invoke(tool, args);
            run.durations.push(performance.now() - startedAt);
            metrics.toolCalls += 1;
            agentRequests.push(...served);
            const record: CallRecord = { tool, kind, ok: envelope?.ok === true, textBytes, structuredBytes, requests: served.length };
            if (isDispatcher(tool) && typeof args.tool === "string") record.target = args.tool;
            if (envelope?.error?.code) record.code = envelope.error.code;
            metrics.calls.push(record);
            const key = `${tool} ${JSON.stringify(args)}`;
            if (!record.ok) {
                if (failedKeys.has(key)) metrics.repeatedFailingCalls += 1;
                failedKeys.add(key);
            }
            run.last = envelope;
            if (envelope) run.results.push(envelope);
            await probe(`${tool}${record.target ? `(${record.target})` : ""}`, envelope);
            return envelope;
        };

        for (const step of intent.plan) {
            if ("outside" in step) {
                step.act(run);
                continue;
            }
            if ("call" in step) {
                const args = typeof step.args === "function" ? step.args(run) : (step.args ?? {});
                const routed = surface === "lean" && !names.has(step.call);
                const tool = routed ? (riskOf(step.call) === "read" ? "clockify_tools_read" : "clockify_tools_write") : step.call;
                await agent("call", tool, routed ? { tool: step.call, arguments: args } : args);
                continue;
            }
            const offered = (envelope: Envelope | undefined) =>
                actionsOf(envelope).filter((action) =>
                    step.follow === "confirm" ? carriesToken(action) : action.from === step.follow && !carriesToken(action) && (!step.tool || targetOf(action) === step.tool),
                );
            const action = offered(run.last)[0];
            if (!action) {
                metrics.missingActions.push(`no ${step.follow} action${step.tool ? ` for ${step.tool}` : ""} offered`);
                break;
            }
            if (step.repeat) {
                // Each call counts against CALL_LIMIT, so a server that keeps offering the action fails the intent.
                for (let next: typeof action | undefined = action; next; next = offered(run.last)[0]) await agent("follow", next.tool, next.args ?? {});
                continue;
            }
            if (action.needs?.length && step.fill && action.needs.every((field) => field in step.fill!)) {
                // The action says which input it needs, and the agent has it: one call, with that input added.
                const filled = withFill(action, step.fill);
                await agent("fill", filled.tool, filled.args ?? {});
                continue;
            }
            const answer = await agent("follow", action.tool, action.args ?? {});
            if (answer?.ok) continue;
            const label = withoutIds(`${targetOf(action)} ${JSON.stringify(innerArgs(action))}: ${answer?.error?.code ?? "no envelope"}${answer && namesItsInput(action, answer) ? " (its reason names the missing input)" : ""}`);
            if (!step.fill) {
                // A recovery that leads to a terminal refusal is still followed as given; only a missing input is a failure.
                if (answer && answer.error?.code === "invalid_request" && !carriesToken(action)) metrics.followedNotAsGiven.push(label);
                continue;
            }
            metrics.followedNotAsGiven.push(label);
            const filled = withFill(action, step.fill);
            await agent("fill", filled.tool, filled.args ?? {});
        }
    } finally {
        await session.close();
    }

    metrics.requests = {
        total: agentRequests.length,
        refused: agentRequests.filter((request) => request.status >= 400).length,
        writes: agentRequests.filter(isWrite).length,
        writesApplied: agentRequests.filter((request) => isWrite(request) && request.status < 300).length,
    };
    const allowed = intent.writes ?? [];
    const applied = agentRequests.filter((request) => isWrite(request) && request.status < 300).map((request) => `${request.method} ${request.path}`);
    metrics.unintendedWrites = applied.filter((line) => !allowed.some((pattern) => pattern.test(line))).map(withoutIds);
    for (const call of metrics.calls) {
        metrics.resultBytes.text += call.textBytes;
        metrics.resultBytes.structured += call.structuredBytes;
        metrics.resultBytes.maxText = Math.max(metrics.resultBytes.maxText, call.textBytes);
    }
    metrics.tokensEstimate.results = tokensOf(metrics.resultBytes.text);
    metrics.tokensEstimate.withList = tokensOf(metrics.resultBytes.text + (listings.get(surface)?.modelBytes ?? 0));

    const observed = classify(run.last);
    const failures: Failure[] = [];
    const byAction = (line: string) => ACTION_DEFECTS.find((entry) => entry.label.test(line))?.id;
    const add = (text: string, defect: DefectId | undefined) => failures.push(defect ? { text, defect } : { text });
    if (observed !== intent.expected)
        add(`outcome ${observed}, expected ${intent.expected}${run.last?.error ? ` (${run.last.error.code}: ${run.last.error.message.slice(0, 160)})` : ""}`, undefined);
    // A completed write intent must have written: an envelope that claims success is not enough.
    if (intent.expected === "completed" && allowed.length > 0 && !applied.some((line) => allowed.some((pattern) => pattern.test(line)))) add("no write the intent allows was applied", undefined);
    for (const check of intent.checks ?? []) if (!check.holds(run, metrics)) add(`check failed: ${check.name}`, check.defect);
    for (const line of metrics.unintendedWrites) add(`unintended write: ${line}`, undefined);
    for (const line of metrics.missingActions) add(`missing action: ${line}`, undefined);
    for (const line of metrics.followedNotAsGiven) add(`followed action did not run as given: ${line}`, byAction(line));
    for (const line of metrics.deadEnds) add(`dead-end action: ${line}`, byAction(line));
    if (metrics.repeatedFailingCalls > 0) add(`${metrics.repeatedFailingCalls} repeated identical failing call(s)`, undefined);
    const declared = (intent.knownDefects ?? []).filter((entry) => !entry.surfaces || entry.surfaces.includes(surface)).map((entry) => entry.id);
    const judged = verdict(failures, declared);
    return {
        id: intent.id,
        intent: intent.intent,
        surface,
        role: intent.role,
        profile: intent.profile,
        expected: intent.expected,
        observed,
        failures: judged.failures,
        status: judged.status,
        knownDefects: declared,
        metrics,
    };
}

export interface Receipt {
    kind: "clockify115-mcp-agent-qualification";
    note: string;
    server: { transport: "in_process" | "stdio"; entry: "dist" | "src"; head: string; sourceCommit: string };
    tokenMethod: string;
    surfaces: Record<string, SurfaceListing>;
    totals: Record<string, SurfaceTotals>;
    knownDefects: Record<string, { description: string; runs: string[] }>;
    runs: RunResult[];
}

export interface SurfaceTotals {
    runs: number;
    status: Record<RunResult["status"], number>;
    expected: Record<string, number>;
    observed: Record<string, number>;
    toolCalls: number;
    requests: number;
    refusedRequests: number;
    writesApplied: number;
    resultTextBytes: number;
    resultStructuredBytes: number;
    resultTokensEstimate: number;
    repeatedFailingCalls: number;
    deadEnds: number;
    needsInput: number;
    unintendedWrites: number;
}

const tally = (values: string[]) => values.reduce<Record<string, number>>((counts, value) => ({ ...counts, [value]: (counts[value] ?? 0) + 1 }), {});

export function buildReceipt(results: RunResult[], listings: Map<Surface, SurfaceListing>, server: Receipt["server"]): Receipt {
    const totals: Record<string, SurfaceTotals> = {};
    for (const surface of [...new Set(results.map((result) => result.surface))]) {
        const runs = results.filter((result) => result.surface === surface);
        const sum = (pick: (metrics: Metrics) => number) => runs.reduce((total, result) => total + pick(result.metrics), 0);
        totals[surface] = {
            runs: runs.length,
            status: { pass: 0, known_defect: 0, fail: 0, ...tally(runs.map((result) => result.status)) },
            expected: tally(runs.map((result) => result.expected)),
            observed: tally(runs.map((result) => result.observed)),
            toolCalls: sum((metrics) => metrics.toolCalls),
            requests: sum((metrics) => metrics.requests.total),
            refusedRequests: sum((metrics) => metrics.requests.refused),
            writesApplied: sum((metrics) => metrics.requests.writesApplied),
            resultTextBytes: sum((metrics) => metrics.resultBytes.text),
            resultStructuredBytes: sum((metrics) => metrics.resultBytes.structured),
            resultTokensEstimate: tokensOf(sum((metrics) => metrics.resultBytes.text)),
            repeatedFailingCalls: sum((metrics) => metrics.repeatedFailingCalls),
            deadEnds: sum((metrics) => metrics.deadEnds.length),
            needsInput: sum((metrics) => metrics.needsInput.length),
            unintendedWrites: sum((metrics) => metrics.unintendedWrites.length),
        };
    }
    const knownDefects: Receipt["knownDefects"] = {};
    for (const result of results)
        for (const id of result.knownDefects) (knownDefects[id] ??= { description: DEFECTS[id] ?? id, runs: [] }).runs.push(`${result.id} ${result.surface}`);
    return {
        kind: "clockify115-mcp-agent-qualification",
        note: "Scripted tool calls against the role-aware mock Clockify. The numbers describe the server's contract and cost for fixed scripts; they are not a measure of any model.",
        server,
        tokenMethod: TOKEN_METHOD,
        surfaces: Object.fromEntries(listings),
        totals,
        knownDefects,
        runs: results,
    };
}
