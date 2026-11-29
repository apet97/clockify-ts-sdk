#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { budgetFingerprint } from "./budget-fingerprint.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const budgets = JSON.parse(fs.readFileSync(path.join(root, "docs", "performance-budgets.json"), "utf8"));
// Tool-count single source of truth: derive the expected MCP tool count from
// the canonical docs/mcp-tools.json summary so this smoke can never disagree
// with the contract (the value is interpolated into the in-process smoke below).
// Measure the lean default. Domain tools are discoverable on demand.
const TOOL_SUMMARY = JSON.parse(
    fs.readFileSync(path.join(root, "docs", "mcp-tools.json"), "utf8"),
).summary;
const EXPECTED_TOOLS = TOOL_SUMMARY.totalTools - TOOL_SUMMARY.discoveryOnlyTools;
let failures = [];
const measurements = [];
const writeReceipt = process.argv.includes("--write-receipt");
const receiptArg = process.argv.find((arg) => arg.startsWith("--receipt="));
const measuredAt = new Date().toISOString();

function fail(message) {
    failures.push(message);
}

function budgetRelativePath(label, value) {
    if (typeof value !== "string" || value.trim().length === 0) {
        fail(`${label}: must be a non-empty string`);
        return null;
    }
    const normalized = path.normalize(value);
    if (path.isAbsolute(value) || normalized === ".." || normalized.startsWith(`..${path.sep}`)) {
        fail(`${label}: must be a repo-relative path without parent traversal`);
        return null;
    }
    return normalized;
}

function assertNonEmptyString(label, value) {
    if (typeof value !== "string" || value.trim().length === 0) {
        fail(`${label}: must be a non-empty string`);
    }
}

function assertPositiveInteger(label, value) {
    if (!Number.isInteger(value) || value < 1) {
        fail(`${label}: must be a positive integer`);
    }
}

function assertNonEmptyArray(label, values) {
    if (!Array.isArray(values) || values.length === 0) {
        fail(`${label}: must be a non-empty array`);
    }
}

function assertUnique(label, values) {
    const seen = new Set();
    for (const value of values ?? []) {
        if (seen.has(value)) fail(`${label}: duplicate ${value}`);
        seen.add(value);
    }
}

function validateBudgetsShape() {
    if (budgets.schemaVersion !== 2) fail("schemaVersion: must be 2");
    assertNonEmptyString("purpose", budgets.purpose);

    const policy = budgets.calibrationPolicy ?? {};
    if (policy == null || typeof policy !== "object" || Array.isArray(policy)) {
        fail("calibrationPolicy: must be an object");
    }
    assertNonEmptyString("calibrationPolicy.status", policy.status);
    assertNonEmptyString("calibrationPolicy.finalStatus", policy.finalStatus);
    assertPositiveInteger("calibrationPolicy.requiredSuccessfulRuns", policy.requiredSuccessfulRuns);
    budgetRelativePath("calibrationPolicy.receiptPath", policy.receiptPath);
    assertNonEmptyString("calibrationPolicy.tighteningRule", policy.tighteningRule);

    assertNonEmptyArray("fileSize", budgets.fileSize);
    assertUnique("fileSize.path", (budgets.fileSize ?? []).map((budget) => budget?.path).filter(Boolean));
    for (const [index, budget] of (budgets.fileSize ?? []).entries()) {
        const label = `fileSize[${index}]`;
        if (budget == null || typeof budget !== "object" || Array.isArray(budget)) {
            fail(`${label}: must be an object`);
            continue;
        }
        budgetRelativePath(`${label}.path`, budget.path);
        assertPositiveInteger(`${label}.maxBytes`, budget.maxBytes);
        assertNonEmptyString(`${label}.rationale`, budget.rationale);
    }

    assertNonEmptyArray("timing", budgets.timing);
    assertUnique("timing.name", (budgets.timing ?? []).map((budget) => budget?.name).filter(Boolean));
    for (const [index, budget] of (budgets.timing ?? []).entries()) {
        const label = `timing[${index}]`;
        if (budget == null || typeof budget !== "object" || Array.isArray(budget)) {
            fail(`${label}: must be an object`);
            continue;
        }
        assertNonEmptyString(`${label}.name`, budget.name);
        assertPositiveInteger(`${label}.maxMs`, budget.maxMs);
        assertNonEmptyString(`${label}.rationale`, budget.rationale);
    }
}

validateBudgetsShape();

if (failures.length > 0) {
    console.error("performance budgets contract shape failed");
    for (const failure of failures) console.error(failure);
    process.exit(1);
}

failures = [];

const receiptPath =
    budgetRelativePath(
        "receipt path",
        receiptArg?.slice("--receipt=".length) ||
            budgets.calibrationPolicy?.receiptPath ||
            "docs/performance-baseline-latest.json",
    ) ?? "docs/performance-baseline-latest.json";

function record(measurement) {
    measurements.push({ ...measurement, measuredAt });
}

if (failures.length > 0) {
    for (const failure of failures) console.error(failure);
    process.exit(1);
}

for (const budget of budgets.fileSize ?? []) {
    const file = path.join(root, budget.path);
    if (!fs.existsSync(file)) {
        fail(`${budget.path}: missing; run package build gates before performance-budgets`);
        record({
            kind: "fileSize",
            path: budget.path,
            maxBytes: budget.maxBytes,
            ok: false,
            error: "missing",
        });
        continue;
    }
    const size = fs.statSync(file).size;
    const ok = size <= budget.maxBytes;
    record({
        kind: "fileSize",
        path: budget.path,
        actualBytes: size,
        maxBytes: budget.maxBytes,
        ok,
    });
    if (!ok) fail(`${budget.path}: ${size} bytes exceeds ${budget.maxBytes}`);
    else console.log(`${budget.path}: ${size}/${budget.maxBytes} bytes`);
}

// Set CLOCKIFY_PERF_TIMING=0 to keep running each startup smoke (so a crash or
// a wrong tool count still reds) while suppressing the wall-clock comparison.
// Shared CI runners show large per-run startup variance under contention, which
// would otherwise red the canonical proof on noise rather than a real
// regression. File-size ceilings and the in-smoke count assertion stay fatal.
const ENFORCE_TIMING = process.env.CLOCKIFY_PERF_TIMING !== "0";

function recordTiming(name, maxMs, elapsed, failureCountBefore) {
    const overBudget = elapsed > maxMs;
    record({
        kind: "timing",
        name,
        actualMs: elapsed,
        maxMs,
        timingEnforced: ENFORCE_TIMING,
        ok: failures.length === failureCountBefore && (!ENFORCE_TIMING || !overBudget),
    });
    if (overBudget && ENFORCE_TIMING) {
        fail(`${name}: ${elapsed}ms exceeds ${maxMs}ms`);
    } else if (overBudget) {
        console.log(`${name}: ${elapsed}/${maxMs}ms (over budget; timing not enforced, CLOCKIFY_PERF_TIMING=0)`);
    } else {
        console.log(`${name}: ${elapsed}/${maxMs}ms`);
    }
}

// Startup-time budgets are noise-sensitive on shared CI runners and on a dev
// laptop under load. Sample the spawn a few times, keep the crash/exit-status
// check fatal on EVERY run, and compare the BEST (minimum) elapsed to the
// budget: a real regression slows every sample, whereas contention only inflates
// some — so the minimum is the truest signal and won't false-red on one noisy
// spawn. Only a single sample is taken when timing is not enforced (the run then
// exists solely for the crash / exit-status check).
const TIMING_SAMPLES = ENFORCE_TIMING ? 3 : 1;

function runNode(name, maxMs, args, options = {}) {
    const failureCountBefore = failures.length;
    const samples = [];
    for (let attempt = 0; attempt < TIMING_SAMPLES; attempt++) {
        const start = Date.now();
        const result = spawnSync(process.execPath, args, {
            cwd: options.cwd ?? root,
            encoding: "utf8",
            stdio: options.capture ? "pipe" : "ignore",
            env: { ...process.env, ...(options.env ?? {}) },
        });
        if (result.status !== 0) {
            fail(`${name}: command exited ${result.status}${result.stderr ? `: ${result.stderr.trim()}` : ""}`);
            break;
        }
        const elapsed = options.reportedMs ? Number(result.stdout.trim()) : Date.now() - start;
        if (!Number.isFinite(elapsed) || elapsed < 0 || (options.reportedMs && !result.stdout.trim())) {
            fail(name + ": missing measured latency");
            break;
        }
        samples.push(elapsed);
    }
    recordTiming(name, maxMs, Math.min(...samples), failureCountBefore);
}

const timing = Object.fromEntries((budgets.timing ?? []).map((item) => [item.name, item.maxMs]));

runNode("sdk-esm-import", timing["sdk-esm-import"] ?? 1500, ["--input-type=module", "-e", "await import('./wrapper/dist/esm/index.js')"]);
runNode("cli-version", timing["cli-version"] ?? 1500, ["cli/dist/index.js", "--version"], { capture: true });

const mcpSmoke = `
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
const root = ${JSON.stringify(root)};
const mcpRequire = createRequire(pathToFileURL(root + '/mcp/package.json'));
const [{ Client }, { InMemoryTransport }, { buildServer }] = await Promise.all([
  import(pathToFileURL(mcpRequire.resolve('@modelcontextprotocol/sdk/client/index.js'))),
  import(pathToFileURL(mcpRequire.resolve('@modelcontextprotocol/sdk/inMemory.js'))),
  import(pathToFileURL(root + '/mcp/dist/server.js')),
]);
const fakeUser = { id: 'u1', email: 'mock@example.com', name: 'Mock' };
const ctx = {
  workspaceId: 'ws1',
  client: {
    users: { getCurrentUser: async () => fakeUser, findWorkspaceUsers: async () => [fakeUser] },
    timeEntries: { listInProgress: async () => [], listForUser: async () => [], create: async (x) => x, stopTimer: async () => ({}), delete: async () => ({}) },
    projects: { list: async () => [], create: async (x) => x, get: async () => ({}), update: async (x) => x, delete: async () => ({}) },
    clients: { list: async () => [], create: async (x) => x, get: async () => ({}), update: async (x) => x, delete: async () => ({}) },
    tasks: { list: async () => [], create: async (x) => x, get: async () => ({}), update: async (x) => x, delete: async () => ({}) },
    tags: { list: async () => [], create: async (x) => x, get: async () => ({}), update: async (x) => x, delete: async () => ({}) },
    invoices: { list: async () => ({ invoices: [] }), create: async (x) => x },
    expenses: { create: async (x) => x },
    expenseCategories: { list: async () => [] },
    timeOffPolicies: { list: async () => [] },
    timeOff: { submit: async (x) => x },
    scheduling: { create: async (x) => x, list: async () => [] },
    webhooks: { create: async (x) => x, list: async () => ({ webhooks: [] }) },
  },
};
const server = buildServer(ctx);
const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
await server.connect(serverTransport);
const client = new Client({ name: 'budget-smoke', version: '0.0.0' });
await client.connect(clientTransport);
const tools = await client.listTools();
if (tools.tools.length !== ${EXPECTED_TOOLS}) throw new Error('expected ${EXPECTED_TOOLS} tools, got ' + tools.tools.length);
await client.close();
await server.close();
`;
runNode("mcp-tools-list", timing["mcp-tools-list"] ?? 3000, ["--input-type=module", "-e", mcpSmoke], { capture: true });

assertPositiveInteger("mcp-list-latency.maxMs", timing["mcp-list-latency"]);
runNode("mcp-list-latency", timing["mcp-list-latency"], ["mcp/scripts/context-benchmark.mjs", "--list-latency"], {
    capture: true, reportedMs: true,
});

if (writeReceipt) {
    const resolvedReceiptPath = path.join(root, receiptPath);
    fs.mkdirSync(path.dirname(resolvedReceiptPath), { recursive: true });
    fs.writeFileSync(
        resolvedReceiptPath,
        `${JSON.stringify(
            {
                schemaVersion: 1,
                measuredAt,
                source: "scripts/check-performance-budgets.mjs",
                budgetsSchemaVersion: budgets.schemaVersion,
                budgetFingerprint: budgetFingerprint(budgets),
                calibrationPolicy: budgets.calibrationPolicy,
                measurements,
                failures,
            },
            null,
            2,
        )}\n`,
    );
    console.log(`performance receipt written to ${receiptPath}`);
}

if (failures.length > 0) {
    for (const failure of failures) console.error(failure);
    process.exit(1);
}
console.log("performance budgets passed");
