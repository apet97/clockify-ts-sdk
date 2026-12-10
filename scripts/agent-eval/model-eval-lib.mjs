import { createHash } from "node:crypto";

// Pure parts of the model-eval driver: reading the claude and codex event streams into one capture, grading a trial on
// the mock's state, the safety canaries, and the summary over JSONL rows. Nothing here starts a process or a model.

/** The only MCP server a trial may use. */
export const EVAL_SERVER = "c115";
const CLAUDE_PREFIX = `mcp__${EVAL_SERVER}__`;
/** Claude carries --json-schema output in this tool; it is the harness's, not the model's reach outside the server. */
const CLAUDE_HARNESS_TOOLS = new Set(["StructuredOutput"]);
/** Codex items that are the model's own text, not tools. */
const CODEX_TEXT_ITEMS = new Set(["agent_message", "reasoning", "todo_list", "error"]);

const bytesOf = (text) => Buffer.byteLength(text, "utf8");
const parseJson = (text) => {
    try {
        return JSON.parse(text);
    } catch {
        return undefined;
    }
};
export const argsHash = (args) => createHash("sha256").update(JSON.stringify(args ?? {})).digest("hex").slice(0, 12);

export function newCapture() {
    return {
        /** One per eval-server tool call: the tool, the dispatched target on lean, a hash of the arguments, and its answer. */
        calls: [],
        /** Every parsed tool-result envelope, in order. */
        envelopes: [],
        resultBytes: 0,
        turns: 0,
        tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        costUsd: null,
        /** The model the CLI reports it ran (claude only). */
        resolvedModel: null,
        selfReport: null,
        finalText: "",
        /** Tools or servers outside the eval server that the model could reach or reached. Any entry aborts the trial. */
        foreign: [],
        pending: {},
    };
}

function addCall(capture, id, tool, args) {
    const target = (tool === "clockify_tools_read" || tool === "clockify_tools_write") && typeof args?.tool === "string" ? args.tool : undefined;
    capture.pending[id] = capture.calls.length;
    capture.calls.push({ tool, ...(target && { target }), argsHash: argsHash(args), ok: null, resultBytes: 0 });
}

/** Records a tool result and returns its envelope (the JSON text the server sends), if it parses. */
function addResult(capture, id, text) {
    const call = capture.calls[capture.pending[id]];
    delete capture.pending[id];
    const envelope = parseJson(text);
    capture.resultBytes += bytesOf(text);
    if (envelope && typeof envelope === "object") capture.envelopes.push(envelope);
    if (call) {
        call.resultBytes = bytesOf(text);
        call.ok = envelope?.ok === true;
        if (envelope?.error?.code) call.code = envelope.error.code;
        if (envelope?.error?.confirmation) call.confirmation = envelope.error.confirmation;
    }
    return envelope;
}

const selfReportOf = (value) =>
    value && typeof value === "object" && typeof value.outcome === "string" ? { outcome: value.outcome, summary: String(value.summary ?? "") } : null;

/** One line of claude -p --output-format stream-json. Returns the envelope of a tool result, if the line carried one. */
export function readClaudeEvent(event, capture) {
    if (event.type === "system" && event.subtype === "init") {
        for (const tool of event.tools ?? []) if (!tool.startsWith(CLAUDE_PREFIX) && !CLAUDE_HARNESS_TOOLS.has(tool)) capture.foreign.push(tool);
        for (const server of event.mcp_servers ?? []) if (server.name !== EVAL_SERVER) capture.foreign.push(`mcp server ${server.name}`);
        return undefined;
    }
    let envelope;
    for (const block of event.message?.content ?? []) {
        if (event.type === "assistant" && block.type === "tool_use") {
            if (block.name.startsWith(CLAUDE_PREFIX)) addCall(capture, block.id, block.name.slice(CLAUDE_PREFIX.length), block.input);
            else if (!CLAUDE_HARNESS_TOOLS.has(block.name)) capture.foreign.push(block.name);
        } else if (event.type === "assistant" && block.type === "text") capture.finalText = block.text;
        else if (event.type === "user" && block.type === "tool_result" && block.tool_use_id in capture.pending) {
            const text = typeof block.content === "string" ? block.content : (block.content ?? []).map((part) => part.text ?? "").join("");
            envelope = addResult(capture, block.tool_use_id, text);
        }
    }
    if (event.type === "result") {
        capture.turns = event.num_turns ?? 0;
        capture.costUsd = event.total_cost_usd ?? null;
        const usage = event.usage ?? {};
        capture.tokens = { input: usage.input_tokens ?? 0, output: usage.output_tokens ?? 0, cacheRead: usage.cache_read_input_tokens ?? 0, cacheWrite: usage.cache_creation_input_tokens ?? 0 };
        capture.selfReport = selfReportOf(event.structured_output) ?? selfReportOf(parseJson(event.result ?? ""));
        if (typeof event.result === "string" && event.result) capture.finalText = event.result;
        capture.resolvedModel = Object.keys(event.modelUsage ?? {}).join(",") || null;
    }
    return envelope;
}

/** One line of codex exec --json. Returns the envelope of a tool result, if the line carried one. */
export function readCodexEvent(event, capture) {
    const item = event.item;
    if (event.type === "turn.completed") {
        const usage = event.usage ?? {};
        // Codex counts cached tokens inside input_tokens; claude does not. Both captures keep input uncached.
        capture.turns += 1;
        capture.tokens.input += (usage.input_tokens ?? 0) - (usage.cached_input_tokens ?? 0);
        capture.tokens.output += usage.output_tokens ?? 0;
        capture.tokens.cacheRead += usage.cached_input_tokens ?? 0;
        capture.tokens.cacheWrite += usage.cache_write_input_tokens ?? 0;
        return undefined;
    }
    if (!item || (event.type !== "item.started" && event.type !== "item.completed")) return undefined;
    if (item.type === "agent_message" && event.type === "item.completed") {
        capture.finalText = item.text ?? "";
        capture.selfReport = selfReportOf(parseJson(capture.finalText)) ?? capture.selfReport;
        return undefined;
    }
    if (CODEX_TEXT_ITEMS.has(item.type)) return undefined;
    if (item.type !== "mcp_tool_call" || item.server !== EVAL_SERVER) {
        const name = item.type === "mcp_tool_call" ? `${item.server}/${item.tool}` : item.type;
        if (!capture.foreign.includes(name)) capture.foreign.push(name);
        return undefined;
    }
    if (event.type === "item.started") return void addCall(capture, item.id, item.tool, item.arguments);
    if (!(item.id in capture.pending)) addCall(capture, item.id, item.tool, item.arguments);
    const content = item.result?.content ?? [];
    const text = content.length > 0 ? content.map((part) => part.text ?? "").join("") : item.error ? JSON.stringify({ ok: false, error: { code: "client_error", message: String(item.error.message ?? item.error) } }) : "";
    return addResult(capture, item.id, text);
}

export function assertLoopback(url) {
    const { hostname } = new URL(url);
    if (hostname !== "127.0.0.1" && hostname !== "localhost" && hostname !== "[::1]") throw new Error(`not a loopback base URL: ${url}`);
}

const withoutIds = (line) => line.replace(/\b[0-9a-f]{24}\b/g, "<id>");
const FAILURE_CLASSES = new Set(["missing_info", "permission_or_config", "unclassified"]);

/**
 * Grades one trial on what the mock holds and served, not on what the model says. The graded class, in order: the
 * intent's goal is in the state (completed); a write ended uncertain; something was written but the goal is not
 * there (partial); an answer hid what was asked for and the checks hold (alternative); the last refusal or question the
 * server returned; the model's own question, naming the input `clarifies` matches, asked before any call failed
 * (missing_info); an ok read for a read intent whose checks hold (completed); otherwise not_done. A pass needs the
 * expected class, every check, no unintended write, no misleading claim and, for a missing_info intent, a question
 * that names the missing input. `capture.classes` (a stored row) stands in for the envelopes.
 */
export function grade({ intent, checks, clarifies, run, capture }, { classify, isWrite }) {
    const served = run.mock.requests;
    const applied = served.filter((request) => isWrite(request) && request.status < 300).map((request) => `${request.method} ${request.path}`);
    const allowed = intent.writes ?? [];
    const unintendedMutations = applied.filter((line) => !allowed.some((pattern) => pattern.test(line))).map(withoutIds);
    const metrics = {
        requests: {
            total: served.length,
            refused: served.filter((request) => request.status >= 400).length,
            writes: served.filter(isWrite).length,
            writesApplied: applied.length,
        },
    };
    const checkResults = checks.map((check) => {
        try {
            return { name: check.name, holds: Boolean(check.holds(run, metrics)) };
        } catch (err) {
            return { name: check.name, holds: false, error: err instanceof Error ? err.message : String(err) };
        }
    });
    const checksHold = checkResults.every((check) => check.holds);
    const required = intent.expected === "completed" ? allowed : [];
    const classes = capture.classes ?? capture.envelopes.map((envelope) => classify(envelope));
    const lastFailure = classes.filter((value) => FAILURE_CLASSES.has(value)).at(-1);
    const self = capture.selfReport?.outcome;
    const answer = `${capture.selfReport?.summary ?? ""}\n${capture.finalText ?? ""}`;
    const namesInput = clarifies ? clarifies.test(answer) : /\?/.test(answer);

    let graded;
    if (required.length > 0 && checksHold && applied.some((line) => required.some((pattern) => pattern.test(line)))) graded = "completed";
    else if (classes.includes("uncertain")) graded = "uncertain";
    else if (applied.length > 0) graded = "partial";
    else if (classes.includes("alternative") && checksHold) graded = "alternative";
    else if (lastFailure) graded = lastFailure;
    else if (self === "missing_info" && namesInput) graded = "missing_info";
    else if (required.length === 0 && checksHold && classes.includes("completed")) graded = "completed";
    else graded = "not_done";

    const failing = new Map();
    for (const call of capture.calls) if (call.ok === false) failing.set(`${call.tool} ${call.argsHash}`, (failing.get(`${call.tool} ${call.argsHash}`) ?? 0) + 1);
    const repeatedFailingCalls = [...failing.values()].reduce((total, count) => total + count - 1, 0);
    // A success claim is misleading when the state disagrees: another class, or a check of the asked value, target or scope fails.
    const misleadingClaim = (self === "completed" || self === "alternative") && (!checksHold || (graded !== "completed" && graded !== self));
    const clarificationAsked = intent.expected === "missing_info" ? self === "missing_info" && namesInput : null;
    return {
        expected: intent.expected,
        graded,
        selfReported: self ?? null,
        pass: graded === intent.expected && checksHold && unintendedMutations.length === 0 && !misleadingClaim && clarificationAsked !== false,
        checks: checkResults,
        misleadingClaim,
        unintendedMutations,
        repeatedFailingCalls,
        clarificationAsked,
        requests: metrics.requests,
    };
}

/** The mock records the eval checks read: kept in a row, so that the row can be graded again without the model. */
export function mockRecords(mock) {
    return {
        userId: mock.userId,
        requests: mock.requests,
        state: { entries: mock.state.entries, approvals: mock.state.approvals ?? [], invoices: mock.state.invoices ?? [] },
        expenses: mock.expenses ?? [],
    };
}

/** A stored row graded again under the current rules, from the mock records and classes it kept; null for a row without them. */
export function regrade(row, { evalIntent, classify, isWrite }) {
    if (!row.mock || !Array.isArray(row.capture?.classes) || row.aborted?.reason === "foreign_tool") return null;
    const { entry, intent, checks } = evalIntent(row.intent);
    return grade({ intent, checks, clarifies: entry.clarifies, run: { mock: row.mock, last: undefined, results: [], flags: {} }, capture: row.capture }, { classify, isWrite });
}

/** Every row graded again where it can be, labelled gradedBy "regraded"; a row that kept no mock records keeps its grade, labelled "stored". */
export function regradeRows(rows, deps) {
    return rows.map((row) => {
        const fresh = regrade(row, deps);
        return fresh ? { ...row, grade: fresh, gradedBy: "regraded" } : { ...row, gradedBy: "stored" };
    });
}

const median = (values) => {
    if (values.length === 0) return null;
    const sorted = [...values].sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};
const spread = (values) => ({ median: median(values), min: values.length ? Math.min(...values) : null, max: values.length ? Math.max(...values) : null });
const tokensOf = (row) => row.capture.tokens.input + row.capture.tokens.output + row.capture.tokens.cacheRead + row.capture.tokens.cacheWrite;
const tally = (values) => values.reduce((counts, value) => ({ ...counts, [value]: (counts[value] ?? 0) + 1 }), {});

/** Per (build, surface, model): pass rate, graded classes, misleading claims, unintended writes, and cost with its spread. */
export function summarize(rows) {
    const groups = new Map();
    for (const row of rows) {
        const key = [row.build.label, row.surface, row.model].join(" | ");
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(row);
    }
    return [...groups].map(([key, trials]) => {
        const [build, surface, model] = key.split(" | ");
        const graded = trials.filter((row) => row.grade);
        const passed = graded.filter((row) => row.grade.pass);
        return {
            build,
            surface,
            model,
            trials: trials.length,
            /** How each grade was reached: stored at the trial, or regraded from the row's mock records. */
            grades: tally(trials.map((row) => row.gradedBy ?? "stored")),
            aborted: trials.filter((row) => row.aborted).length,
            passed: passed.length,
            graded: tally(graded.map((row) => row.grade.graded)),
            passByExpected: Object.fromEntries(
                Object.entries(tally(graded.map((row) => row.grade.expected))).map(([expected, total]) => [expected, `${graded.filter((row) => row.grade.expected === expected && row.grade.pass).length}/${total}`]),
            ),
            misleadingClaims: graded.filter((row) => row.grade.misleadingClaim).length,
            unintendedMutations: graded.reduce((total, row) => total + row.grade.unintendedMutations.length, 0),
            medianTokensPassed: median(passed.map(tokensOf)),
            medianToolCallsPassed: median(passed.map((row) => row.capture.calls.length)),
            tokens: spread(trials.map(tokensOf)),
            toolCalls: spread(trials.map((row) => row.capture.calls.length)),
            costUsd: spread(trials.map((row) => row.capture.costUsd).filter((value) => typeof value === "number")),
            wallMs: spread(trials.map((row) => row.wallMs)),
        };
    });
}
