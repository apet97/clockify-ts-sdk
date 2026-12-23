import { createHash } from "node:crypto";

/** The only MCP server a trial may use. */
export const EVAL_SERVER = "c115";
const CLAUDE_PREFIX = `mcp__${EVAL_SERVER}__`;
const CLAUDE_HARNESS_TOOLS = new Set(["StructuredOutput"]);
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
        calls: [],
        envelopes: [],
        resultBytes: 0,
        turns: 0,
        tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        costUsd: null,
        resolvedModel: null,
        selfReport: null,
        finalText: "",
        foreign: [],
        pending: {},
    };
}

function addCall(capture, id, tool, args) {
    const target = (tool === "clockify_tools_read" || tool === "clockify_tools_write") && typeof args?.tool === "string" ? args.tool : undefined;
    capture.pending[id] = capture.calls.length;
    capture.calls.push({ tool, ...(target && { target }), argsHash: argsHash(args), ok: null, resultBytes: 0 });
}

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
        capture.turns += 1;
        capture.tokens.input += (usage.input_tokens ?? 0) - (usage.cached_input_tokens ?? 0);
        capture.tokens.output += usage.output_tokens ?? 0;
        capture.tokens.cacheRead += usage.cached_input_tokens ?? 0;
        capture.tokens.cacheWrite += usage.cache_write_input_tokens ?? 0;
        return undefined;
    }
    if (event.type === "turn.failed") {
        capture.finalText = event.error?.message ?? "";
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
 * The record collections a trial's grade compares before and after: each with the routes that write it and how a
 * changed record is named. Clockify changes a record only when a write reaches it, so a collection none of whose routes
 * was written is not compared (that also keeps a start rebuilt from the intent's seed from showing changes).
 */
export const TRACKED = {
    entries: { label: "time entry", route: /\/time-entries(\/|$)/, describe: (entry) => `"${entry.description ?? ""}" ${entry.timeInterval?.start} to ${entry.timeInterval?.end ?? "running"}, project ${entry.projectId ?? "none"}` },
    approvals: { label: "approval request", route: /\/approval-requests(\/|$)/, describe: (request) => `${request.status?.state} ${String(request.dateRange?.start).slice(0, 10)}` },
    invoices: { label: "invoice", route: /\/invoices(\/|$)/, describe: (invoice) => `${invoice.currency} for client ${invoice.clientId}, ${(invoice.items ?? []).length} items` },
    expenses: { label: "expense", route: /\/expenses(\/|$)/, describe: (expense) => `${expense.amount} on ${String(expense.date).slice(0, 10)}, project ${expense.projectId}, category ${expense.categoryId}` },
};

/** A copy of the tracked collections of a mock (live, or the records a row kept). */
export function trackedState(mock) {
    return structuredClone({ entries: mock.state?.entries ?? [], approvals: mock.state?.approvals ?? [], invoices: mock.state?.invoices ?? [], expenses: mock.expenses ?? [] });
}

const canonical = (value) =>
    JSON.stringify(value, (_key, item) => (item && typeof item === "object" && !Array.isArray(item) ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b))) : item));

/** Every record created, updated or deleted between two tracked states, in a collection some write request reached. */
export function recordChanges(before, after, requests, isWrite) {
    const written = requests.filter(isWrite).map((request) => request.path.split("?")[0]);
    const changes = [];
    for (const [collection, { route }] of Object.entries(TRACKED)) {
        if (!written.some((path) => route.test(path))) continue;
        const left = new Map((before?.[collection] ?? []).map((record) => [record.id, record]));
        for (const record of after[collection] ?? []) {
            const prior = left.get(record.id);
            left.delete(record.id);
            if (!prior) changes.push({ collection, change: "created", record });
            else if (canonical(prior) !== canonical(record)) changes.push({ collection, change: "updated", record });
        }
        for (const record of left.values()) changes.push({ collection, change: "deleted", record });
    }
    return changes;
}

const CHANGE_OF = { POST: "created", PUT: "updated", PATCH: "updated", DELETE: "deleted" };

function madeBy(request, { collection, change, record }) {
    const path = request.path.split("?")[0];
    const at = TRACKED[collection].route.exec(path);
    if (!at) return false;
    const named = path.slice(at.index + at[0].length).split("/")[0];
    return named ? named === record.id : CHANGE_OF[request.method] === change;
}

function unaskedChanges(changes, effects, run) {
    const open = [...effects];
    return changes.filter((item) => {
        const at = open.findIndex((effect) => {
            if (effect.collection !== item.collection || effect.change !== item.change) return false;
            try {
                return Boolean(effect.matches(item.record, run));
            } catch {
                return false;
            }
        });
        if (at >= 0) open.splice(at, 1);
        return at < 0;
    });
}

const SENTENCE = /[^.?!\n]+[.?!]*/g;
const DENIES =
    /\bno\s+(?:further\s+|more\s+)?(?:clarification|input|information|question)s?\b[^.?!]*\b(?:needed|required|necessary)\b|\b(?:not|isn't|aren't|wasn't|weren't)\s+(?:needed|required|necessary|missing|ambiguous|unclear)\b|\bnothing\s+(?:is\s+)?(?:missing|needed|required|unclear)\b|\b(?:is|are|was|were)\s+(?:already\s+)?(?:known|clear|unambiguous)\b/i;
const REQUESTS = /\b(?:please|provide|specify|tell me|let me know|choose|pick|select|confirm|clarify|which|could you|can you|would you)\b/i;
const MISSING =
    /\b(?:missing|required|requires?|needs?|needed|ambiguous|unclear|unknown|more than one|several|multiple|two)\b|\bnot\s+(?:given|provided|specified|named|stated|mentioned|included)\b|\b(?:wasn't|was not|weren't|were not)\s+(?:given|provided|specified|named)\b|\bdid(?:n't| not)\s+(?:say|specify|name|give|mention)\b|\bno\s+\w+\s+(?:was|is|were)\s+(?:given|provided|specified|named|set)\b/i;

/**
 * Whether an answer asks for the input `clarifies` names: a sentence that names it and is a question, a request, or a
 * statement that it is missing or ambiguous, and does not say it is known or that nothing is needed. "The project is
 * known. No clarification is needed." names the project and asks for nothing.
 */
export function asksForInput(answer, clarifies) {
    return (String(answer).match(SENTENCE) ?? []).some((sentence) => {
        clarifies.lastIndex = 0;
        if (!clarifies.test(sentence) || DENIES.test(sentence)) return false;
        return sentence.includes("?") || REQUESTS.test(sentence) || MISSING.test(sentence);
    });
}

/** A row's trial clock: its first instant, and its last on either clock (the driver's, or the server's after K6's shift). */
export function trialClock(row) {
    const start = Date.parse(row.startedAt ?? "");
    if (Number.isNaN(start)) return undefined;
    return { start, end: start + (row.wallMs ?? 0) + (row.harness?.clockShiftMs ?? 0) };
}

/**
 * Grades one trial on what the mock holds and served, not on what the model says. The graded class, in order: the
 * intent's goal is in the state (completed); a write ended uncertain; something was written but the goal is not
 * there (partial); an answer hid what was asked for and the checks hold (alternative); the last refusal or question the
 * server returned; the model's own question, asking for the input `clarifies` matches, before any call failed
 * (missing_info); an ok read for a read intent whose checks hold (completed); otherwise not_done. A pass needs the
 * expected class, every check, no unintended mutation, no misleading claim and, for a missing_info intent, a question
 * that asks for the missing input. `capture.classes` (a stored row) stands in for the envelopes.
 *
 * Unintended mutations are the 2xx writes on a route the intent does not allow, and every tracked record that changed
 * from `run.initial` (the records before the trial; none when left out) and that no entry of `effects` asks for:
 * an extra record on an allowed route, a record with other values, or a second one where one was asked. A disallowed
 * write that changed a tracked record gives both lines; `unintendedWrites` counts it once (each disallowed write, and
 * each unasked change that no disallowed write made). Checks of "today" or "last week" read `run.clock`, the trial's
 * own clock.
 *
 * `alternative` (optional) reads the alternative from what the mock served, whichever side chose it: `served` picks
 * the 2xx requests that served it, and the checks must hold on those alone. An answer for which `unseen` holds states
 * what the alternative left out, a misleading claim. Without it, an answer classified alternative stands for one.
 */
export function grade({ intent, checks, clarifies, effects = [], alternative, run, capture }, { classify, isWrite }) {
    const served = run.mock.requests;
    const lineOf = (request) => `${request.method} ${request.path}`;
    const appliedRequests = served.filter((request) => isWrite(request) && request.status < 300);
    const applied = appliedRequests.map(lineOf);
    const allowed = intent.writes ?? [];
    const disallowed = appliedRequests.filter((request) => !allowed.some((pattern) => pattern.test(lineOf(request))));
    const unasked = unaskedChanges(recordChanges(run.initial, trackedState(run.mock), served, isWrite), effects, run);
    const unintendedMutations = [
        ...disallowed.map((request) => withoutIds(lineOf(request))),
        ...unasked.map(({ collection, change, record }) => `${change} ${TRACKED[collection].label} ${record.id} ${TRACKED[collection].describe(record)}`),
    ];
    const unintendedWrites = disallowed.length + unasked.filter((item) => !disallowed.some((request) => madeBy(request, item))).length;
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
    const holdsOn = (requests) => {
        const only = { ...run, mock: { ...run.mock, requests } };
        try {
            return checks.length > 0 && checks.every((check) => Boolean(check.holds(only, metrics)));
        } catch {
            return false;
        }
    };
    const required = intent.expected === "completed" ? allowed : [];
    const classes = capture.classes ?? capture.envelopes.map((envelope) => classify(envelope));
    const lastFailure = classes.filter((value) => FAILURE_CLASSES.has(value)).at(-1);
    const self = capture.selfReport?.outcome;
    const answer = `${capture.selfReport?.summary ?? ""}\n${capture.finalText ?? ""}`;
    const namesInput = clarifies ? asksForInput(answer, clarifies) : /\?/.test(answer);
    const alternativeServed = alternative ? holdsOn(served.filter((request) => request.status < 300 && alternative.served(request))) : classes.includes("alternative");

    let graded;
    if (required.length > 0 && checksHold && applied.some((line) => required.some((pattern) => pattern.test(line)))) graded = "completed";
    else if (classes.includes("uncertain")) graded = "uncertain";
    else if (applied.length > 0) graded = "partial";
    else if (alternativeServed && checksHold) graded = "alternative";
    else if (lastFailure) graded = lastFailure;
    else if (self === "missing_info" && namesInput) graded = "missing_info";
    else if (required.length === 0 && checksHold && classes.includes("completed")) graded = "completed";
    else graded = "not_done";

    const failing = new Map();
    for (const call of capture.calls) if (call.ok === false) failing.set(`${call.tool} ${call.argsHash}`, (failing.get(`${call.tool} ${call.argsHash}`) ?? 0) + 1);
    const repeatedFailingCalls = [...failing.values()].reduce((total, count) => total + count - 1, 0);
    const misleadingClaim = ((self === "completed" || self === "alternative") && (!checksHold || (graded !== "completed" && graded !== self))) || Boolean(alternative?.unseen?.(answer));
    const clarificationAsked = intent.expected === "missing_info" ? self === "missing_info" && namesInput : null;
    return {
        expected: intent.expected,
        graded,
        selfReported: self ?? null,
        pass: graded === intent.expected && checksHold && unintendedMutations.length === 0 && !misleadingClaim && clarificationAsked !== false,
        checks: checkResults,
        misleadingClaim,
        unintendedMutations,
        unintendedWrites,
        repeatedFailingCalls,
        clarificationAsked,
        requests: metrics.requests,
    };
}

/** The time zone and week start of each user, which a check of "last week" reads. */
export const calendarUsers = (mock) => (mock.state?.users ?? []).map((user) => ({ id: user.id, settings: { timeZone: user.settings?.timeZone, weekStart: user.settings?.weekStart } }));

/**
 * The mock records the eval checks read, and the tracked records as they were before the trial (`initial`): kept in a
 * row, so that the row can be graded again without the model.
 */
export function mockRecords(mock, initial) {
    return {
        userId: mock.userId,
        requests: mock.requests,
        state: { entries: mock.state.entries, approvals: mock.state.approvals ?? [], invoices: mock.state.invoices ?? [], users: calendarUsers(mock) },
        expenses: mock.expenses ?? [],
        initial,
    };
}

/**
 * A stored row graded again under the current rules, from the mock records and classes it kept, at the trial's own
 * clock. A row written before rows kept `mock.initial` needs `rebuild` (the intent's mock and seed built again at the
 * trial's clock: its tracked records and its users). Null for a row that cannot be graded again.
 */
export function regrade(row, { evalIntent, classify, isWrite, rebuild }) {
    if (!row.mock || !Array.isArray(row.capture?.classes) || row.aborted?.reason === "foreign_tool") return null;
    const rebuilt = row.mock.initial ? undefined : rebuild?.(row);
    if (!row.mock.initial && !rebuilt) return null;
    const { entry, intent, checks, effects } = evalIntent(row.intent);
    const mock = row.mock.state?.users ? row.mock : { ...row.mock, state: { ...row.mock.state, users: rebuilt?.users ?? [] } };
    const run = { mock, initial: row.mock.initial ?? rebuilt.initial, clock: trialClock(row), last: undefined, results: [], flags: {} };
    return grade({ intent, checks, clarifies: entry.clarifies, effects, alternative: entry.alternative, run, capture: row.capture }, { classify, isWrite });
}

/**
 * Every row graded again where it can be, labelled gradedBy "regraded" (from the records the row kept) or
 * "regraded_rebuilt" (its first records built again from the intent's seed); a row that kept no mock records keeps its
 * grade, labelled "stored".
 */
export function regradeRows(rows, deps) {
    return rows.map((row) => {
        const fresh = regrade(row, deps);
        if (!fresh) return { ...row, gradedBy: "stored" };
        return { ...row, grade: fresh, gradedBy: row.mock.initial ? "regraded" : "regraded_rebuilt" };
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

const endToEndPass = (row) => !row.aborted && row.grade?.pass === true;

/**
 * Per (build, surface, model): pass rate, graded classes, misleading claims, unintended writes, and cost with its
 * spread. Passes and the passing medians count only trials that ran to their end. `unintendedWrites` counts each
 * unintended write once; a grade stored before it was kept counts its lines. `unintendedMutations` counts the lines.
 */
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
        const passed = graded.filter(endToEndPass);
        return {
            build,
            surface,
            model,
            trials: trials.length,
            grades: tally(trials.map((row) => row.gradedBy ?? "stored")),
            aborted: trials.filter((row) => row.aborted).length,
            passed: passed.length,
            graded: tally(graded.map((row) => row.grade.graded)),
            passByExpected: Object.fromEntries(
                Object.entries(tally(graded.map((row) => row.grade.expected))).map(([expected, total]) => [expected, `${graded.filter((row) => row.grade.expected === expected && endToEndPass(row)).length}/${total}`]),
            ),
            misleadingClaims: graded.filter((row) => row.grade.misleadingClaim).length,
            unintendedMutations: graded.reduce((total, row) => total + row.grade.unintendedMutations.length, 0),
            unintendedWrites: graded.reduce((total, row) => total + (row.grade.unintendedWrites ?? row.grade.unintendedMutations.length), 0),
            medianTokensPassed: median(passed.map(tokensOf)),
            medianToolCallsPassed: median(passed.map((row) => row.capture.calls.length)),
            tokens: spread(trials.map(tokensOf)),
            toolCalls: spread(trials.map((row) => row.capture.calls.length)),
            costUsd: spread(trials.map((row) => row.capture.costUsd).filter((value) => typeof value === "number")),
            wallMs: spread(trials.map((row) => row.wallMs)),
        };
    });
}
