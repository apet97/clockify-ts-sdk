import { spawn } from "node:child_process";
import { createHash, randomBytes as nodeRandomBytes } from "node:crypto";
import {
    closeSync,
    constants,
    existsSync,
    mkdtempSync,
    openSync,
    readFileSync,
    rmSync,
    unlinkSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { CLEANUP_ENTITY_ORDER } from "./cleanup.mjs";
import { dottedReceiptId, receiptBytes } from "./elevation-receipt-bytes.mjs";

export const LIVE_LOCK_PATH = "/tmp/clockify115-live.lock";
export const LIVE_LOCK_STALE_AFTER_MS = 15 * 60 * 1_000;
export const LIVE_CLEANUP_RANGE_START = "2000-01-01T00:00:00.000Z";
export const LIVE_CLEANUP_RANGE_END = "2100-01-01T00:00:00.000Z";
export const LIVE_REQUEST_TIMEOUT_SECONDS = 30;
export const LIVE_CLEANUP_BUDGET_MS = 3 * 60_000;
export const LIVE_CAMPAIGN_CLEANUP_GRACE_MS = 5 * 60_000;
const PREFIX_RANDOM_BYTES = 4;
const LOCK_NONCE_BYTES = 16;
const RUN_ID_HEX_CHARS = 16;
const SURFACE_OUTPUT_LIMIT_BYTES = 2 * 1024 * 1024;
const SURFACE_COMMAND_TIMEOUT_MS = 15 * 60_000;
const SURFACE_TERMINATION_GRACE_MS = 5_000;

if (
    LIVE_CLEANUP_BUDGET_MS + 2 * LIVE_REQUEST_TIMEOUT_SECONDS * 1_000 >=
    LIVE_CAMPAIGN_CLEANUP_GRACE_MS
) {
    throw new Error("live cleanup timing budget exceeds the launcher grace period");
}

export const GOVERNED_LEGACY_PREFIXES = Object.freeze([
    "clockify115-live-",
    "sdk-test-",
    "mcp-sandbox-",
    "mcp-workflow-",
    "mcp-log-",
    "mcp-fix-",
    "DEMO-",
]);

const LIVE_ENTITLEMENT_MARKERS = Object.freeze([
    "CLOCKIFY_LIVE_ENTITLEMENT:http_402",
    "CLOCKIFY_LIVE_ENTITLEMENT:feature_unavailable",
]);
const CLOCKIFY_ID = /^[0-9a-fA-F]{24}$/;

const SURFACES = Object.freeze([
    {
        name: "wrapper",
        command: "npm",
        args: ["run", "test:sandbox", "-w", "@apet97/clockify115-sdk"],
    },
    {
        name: "cli",
        command: "npm",
        args: ["test", "-w", "@apet97/clockify115-cli", "--", "tests/sandbox.test.ts"],
    },
    {
        name: "mcp",
        command: "npm",
        args: ["test", "-w", "@apet97/clockify115-mcp", "--", "tests/sandbox.test.ts"],
    },
    {
        name: "goclmcp",
        command: "make",
        args: ["live-contract-local"],
        sibling: true,
    },
]);

class LiveProofError extends Error {
    constructor(code) {
        super(code);
        this.name = "LiveProofError";
        this.code = code;
    }
}

function trimmed(value) {
    return typeof value === "string" ? value.trim() : "";
}

function pinnedWorkspaceFingerprint() {
    let manifest;
    try {
        manifest = JSON.parse(
            readFileSync(new URL("../../spec/evidence/live-sandbox-fingerprint.json", import.meta.url), "utf8"),
        );
    } catch {
        throw new LiveProofError("live_fingerprint_invalid");
    }
    if (
        manifest?.schemaVersion !== 1 ||
        manifest?.algorithm !== "sha256" ||
        typeof manifest?.workspaceIdSha256 !== "string" ||
        !/^[0-9a-f]{64}$/.test(manifest.workspaceIdSha256)
    ) {
        throw new LiveProofError("live_fingerprint_invalid");
    }
    return manifest.workspaceIdSha256;
}

export function validateLiveEnvironment(
    env,
    { expectedWorkspaceFingerprint = pinnedWorkspaceFingerprint() } = {},
) {
    const apiKey = trimmed(env?.CLOCKIFY_API_KEY);
    const workspaceId = trimmed(env?.CLOCKIFY_WORKSPACE_ID);
    const workspaceConfirm = trimmed(env?.CLOCKIFY_LIVE_WORKSPACE_CONFIRM);

    if (!apiKey || !workspaceId || !workspaceConfirm) {
        throw new LiveProofError("live_configuration_invalid");
    }
    if (!CLOCKIFY_ID.test(workspaceId)) {
        throw new LiveProofError("live_workspace_invalid");
    }
    if (workspaceConfirm !== workspaceId) {
        throw new LiveProofError("live_workspace_unconfirmed");
    }
    if (trimmed(env?.CLOCKIFY_BASE_URL)) {
        throw new LiveProofError("live_base_url_override_forbidden");
    }
    if (trimmed(env?.CLOCKIFY_REGION) || trimmed(env?.CLOCKIFY_SUBDOMAIN)) {
        throw new LiveProofError("live_routing_override_forbidden");
    }
    if (!/^[0-9a-f]{64}$/.test(expectedWorkspaceFingerprint)) {
        throw new LiveProofError("live_fingerprint_invalid");
    }
    const actualWorkspaceFingerprint = createHash("sha256").update(workspaceId).digest("hex");
    if (actualWorkspaceFingerprint !== expectedWorkspaceFingerprint) {
        throw new LiveProofError("live_workspace_not_sacrificial");
    }

    return { apiKey, workspaceId };
}

/**
 * Multipart is opt-in. The finance lane rejects all files. A separate receipt
 * control accepts only the exact fixed test PNG on a non-billable create.
 */
export async function scopedRequestBody(request, workspaceId, allowExpenseForms = false) {
    if (!request.body) return undefined;
    const type = request.headers.get("content-type") ?? "";
    if (type.startsWith("application/json")) return request.clone().json();
    const reject = () => { throw new LiveProofError("live_route_outside_workspace"); };
    const receipt = allowExpenseForms === "receipt";
    if ((!receipt && allowExpenseForms !== true) || !type.startsWith("multipart/form-data;")) reject();
    const root = "https://api.clockify.me/api/v1/workspaces/" + workspaceId + "/expenses";
    const update = request.method === "PUT" && request.url.startsWith(root + "/") &&
        CLOCKIFY_ID.test(request.url.slice(root.length + 1));
    if (!update && !(request.method === "POST" && request.url === root)) reject();
    const expected = new Set(["amount", "billable", "date", "categoryId", "userId", "notes"]);
    if (receipt && update) reject();
    if (receipt) expected.add("file");
    if (update) expected.add("changeFields");
    const form = await request.clone().formData().catch(reject);
    for (const [key, value] of form) {
        if (!expected.delete(key)) reject();
        if (key === "file") {
            if (typeof value === "string" || value.name !== "zz-sdk-test.png" || value.type !== "image/png" ||
                value.size !== receiptBytes.length || !receiptBytes.equals(new Uint8Array(await value.arrayBuffer()))) reject();
        } else if (typeof value !== "string") reject();
    }
    const data = Object.fromEntries(form);
    if (expected.size || data.billable !== "false" || data.amount !== "1" ||
        !CLOCKIFY_ID.test(data.userId) || !CLOCKIFY_ID.test(data.categoryId) ||
        !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(data.date) ||
        !/^zz-sdk-test-\d{17}-(owner|team-manager|project-manager|member)-(self|other)(-edit)?$/.test(data.notes) ||
        (receipt && !/^zz-sdk-test-\d{17}-owner-self$/.test(data.notes)) ||
        (update && data.changeFields !== "NOTES")) reject();
    return { ...data, ...(receipt && { file: "zz-sdk-test.png" }), billable: false, amount: 1 };
}

/** Check the final wire request, including report routes, before dispatch. No account-wide routes or redirects. */
export function workspaceOnlyFetch(workspaceId, send = fetch, { allowExpenseForms = false } = {}) {
    if (!CLOCKIFY_ID.test(workspaceId)) throw new LiveProofError("live_workspace_invalid");
    const audit = "https://auditlog-api.api.clockify.me";
    const prefixes = new Map([
        [audit, "/v1"],
        ["https://api.clockify.me", "/api/v1"],
        ["https://reports.api.clockify.me", "/v1"],
    ]);
    const reject = () => { throw new LiveProofError("live_route_outside_workspace"); };
    function checkField(key, value) {
        if (/workspace/i.test(key) && value !== workspaceId) reject();
        if (value && typeof value === "object") {
            for (const [childKey, child] of Object.entries(value)) checkField(childKey, child);
        }
    }
    return async (input, init) => {
        const request = new Request(input, { ...init, redirect: "error" });
        const url = new URL(request.url);
        const prefix = prefixes.get(url.origin);
        if (!prefix || url.hash) reject();
        const root = prefix + "/workspaces/" + workspaceId;
        if (url.pathname !== root && !url.pathname.startsWith(root + "/")) reject();
        const tail = url.pathname.slice(root.length);
        if (url.origin === audit && (request.method !== "POST" || tail !== "/audit-log" || url.search)) reject();
        const receiptPath = allowExpenseForms === "receipt" && request.method === "GET" && !url.search &&
            url.origin === "https://api.clockify.me" && /^\/expenses\/[a-f0-9]{24}\/files\/[^/]+$/.test(tail) &&
            dottedReceiptId(tail.split("/").at(-1));
        if ((!receiptPath && !/^(?:\/[A-Za-z0-9_-]+)*$/.test(tail)) || /\/workspaces?(?:\/|$)/i.test(tail)) reject();
        for (const [key, value] of url.searchParams) checkField(key, value);
        if (request.body) checkField("", await scopedRequestBody(request, workspaceId, allowExpenseForms));
        return send(request);
    };
}

/** Derives the run ID of a live run from its prefix. */
export function liveRunId(prefix) {
    return createHash("sha256").update(prefix).digest("hex").slice(0, RUN_ID_HEX_CHARS);
}

export function createLivePrefix({ now = new Date(), randomBytes = nodeRandomBytes } = {}) {
    if (!(now instanceof Date) || !Number.isFinite(now.getTime())) {
        throw new LiveProofError("live_clock_invalid");
    }
    const random = randomBytes(PREFIX_RANDOM_BYTES);
    if (!Buffer.isBuffer(random) || random.length < PREFIX_RANDOM_BYTES) {
        throw new LiveProofError("live_random_invalid");
    }
    const stamp = now.toISOString().replaceAll("-", "").replaceAll(":", "").replace(".", "");
    return `clockify115-live-${stamp}-${random.subarray(0, PREFIX_RANDOM_BYTES).toString("hex")}-`;
}

export function createLiveCancellationController() {
    let signal;
    let cleanupPhase = false;

    const cancellationError = () =>
        Object.assign(new Error("live evidence campaign cancelled"), {
            code: "live_campaign_cancelled",
            signal,
        });

    return Object.freeze({
        request(nextSignal) {
            signal ??= nextSignal;
        },
        beginCleanup() {
            cleanupPhase = true;
        },
        throwIfRequested() {
            if (signal && !cleanupPhase) throw cancellationError();
        },
        isCancellation(error) {
            return error?.code === "live_campaign_cancelled";
        },
        get requested() {
            return signal !== undefined;
        },
        get signal() {
            return signal;
        },
    });
}

export function guardLiveClientForCancellation(target, cancellation) {
    const proxies = new WeakMap();
    const wrap = (value) => {
        if ((typeof value !== "object" && typeof value !== "function") || value === null) {
            return value;
        }
        if (proxies.has(value)) return proxies.get(value);
        const proxy = new Proxy(value, {
            get(owner, property, receiver) {
                const member = Reflect.get(owner, property, receiver);
                if (typeof member === "function") {
                    return (...args) => {
                        cancellation.throwIfRequested();
                        return Reflect.apply(member, owner, args);
                    };
                }
                return wrap(member);
            },
        });
        proxies.set(value, proxy);
        return proxy;
    };
    return wrap(target);
}

export function createBoundedLiveClient(createClient, apiKey) {
    return createClient({
        apiKey,
        timeoutInSeconds: LIVE_REQUEST_TIMEOUT_SECONDS,
        maxRetries: 0,
    });
}

function defaultProcessExists(pid) {
    try {
        process.kill(pid, 0);
        return true;
    } catch (error) {
        return error?.code !== "ESRCH";
    }
}

function parseLock(lockPath) {
    let parsed;
    try {
        parsed = JSON.parse(readFileSync(lockPath, "utf8"));
    } catch {
        throw new LiveProofError("live_lock_invalid");
    }
    if (
        parsed?.schemaVersion !== 1 ||
        !Number.isSafeInteger(parsed.pid) ||
        parsed.pid <= 0 ||
        !Number.isFinite(parsed.createdAtMs) ||
        typeof parsed.nonce !== "string" ||
        parsed.nonce.length < 1
    ) {
        throw new LiveProofError("live_lock_invalid");
    }
    return parsed;
}

function createLockFile(lockPath, record) {
    const descriptor = openSync(
        lockPath,
        constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY,
        0o600,
    );
    try {
        writeFileSync(descriptor, `${JSON.stringify(record)}\n`, "utf8");
    } finally {
        closeSync(descriptor);
    }
}

export function acquireLiveLock({
    lockPath = LIVE_LOCK_PATH,
    pid = process.pid,
    nowMs = Date.now(),
    nonce = nodeRandomBytes(LOCK_NONCE_BYTES).toString("hex"),
    processExists = defaultProcessExists,
    staleAfterMs = LIVE_LOCK_STALE_AFTER_MS,
} = {}) {
    const record = { schemaVersion: 1, pid, createdAtMs: nowMs, nonce };
    const recoveryPath = `${lockPath}.reap`;
    if (existsSync(recoveryPath)) {
        throw new LiveProofError("live_lock_reap_active");
    }
    try {
        createLockFile(lockPath, record);
        return { lockPath, ...record };
    } catch (error) {
        if (error?.code !== "EEXIST") throw error;
    }

    const existing = parseLock(lockPath);
    if (processExists(existing.pid)) {
        throw new LiveProofError("live_lock_active");
    }
    if (nowMs - existing.createdAtMs < staleAfterMs) {
        throw new LiveProofError("live_lock_not_stale");
    }

    const recovery = {
        schemaVersion: 1,
        pid,
        createdAtMs: nowMs,
        nonce: `${nonce}-reap`,
    };
    try {
        createLockFile(recoveryPath, recovery);
    } catch (error) {
        if (error?.code === "EEXIST") throw new LiveProofError("live_lock_reap_active");
        throw error;
    }

    try {
        const current = parseLock(lockPath);
        if (
            current.pid !== existing.pid ||
            current.createdAtMs !== existing.createdAtMs ||
            current.nonce !== existing.nonce
        ) {
            throw new LiveProofError("live_lock_changed");
        }
        if (processExists(current.pid)) throw new LiveProofError("live_lock_active");
        if (nowMs - current.createdAtMs < staleAfterMs) {
            throw new LiveProofError("live_lock_not_stale");
        }
        unlinkSync(lockPath);
        try {
            createLockFile(lockPath, record);
        } catch (error) {
            if (error?.code === "EEXIST") throw new LiveProofError("live_lock_raced");
            throw error;
        }
        return { lockPath, ...record };
    } finally {
        releaseLiveLock({ lockPath: recoveryPath, ...recovery });
    }
}

export function releaseLiveLock(handle) {
    let current;
    try {
        current = parseLock(handle.lockPath);
    } catch (error) {
        if (error?.code === "ENOENT") return false;
        return false;
    }
    if (current.pid !== handle.pid || current.nonce !== handle.nonce) return false;
    try {
        unlinkSync(handle.lockPath);
        return true;
    } catch {
        return false;
    }
}

function secretSafeOutput(output, secrets) {
    let safe = typeof output === "string" ? output : String(output ?? "");
    for (const secret of secrets) {
        if (secret) safe = safe.replaceAll(secret, "[REDACTED]");
    }
    return safe;
}

function outputHash(output, secrets) {
    return createHash("sha256").update(secretSafeOutput(output, secrets)).digest("hex");
}

function normalizeSurfaceResult(name, result, secrets) {
    const output = typeof result?.output === "string" ? result.output : "";
    const entitlementLimited =
        (name === "cli" || name === "mcp") &&
        result?.exitCode === 0 &&
        LIVE_ENTITLEMENT_MARKERS.some((marker) => output.includes(marker));
    const status = entitlementLimited
        ? "entitlement_limited"
        : result?.exitCode === 0
          ? "passed"
          : "failed";

    return {
        status,
        durationMs:
            Number.isFinite(result?.durationMs) && result.durationMs >= 0
                ? Math.round(result.durationMs)
                : 0,
        outputSha256: outputHash(output, secrets),
        ...(status === "failed"
            ? {
                  exitCode: Number.isInteger(result?.exitCode) ? result.exitCode : null,
                  signal: typeof result?.signal === "string" ? result.signal : null,
              }
            : {}),
        ...(entitlementLimited
            ? {
                  limitation: output.includes("CLOCKIFY_LIVE_ENTITLEMENT:http_402")
                      ? "http_402"
                      : "feature_unavailable",
              }
            : {}),
    };
}

function appendOutput(current, chunk) {
    const combined = `${current}${chunk}`;
    if (Buffer.byteLength(combined) <= SURFACE_OUTPUT_LIMIT_BYTES) return combined;
    return combined.slice(-SURFACE_OUTPUT_LIMIT_BYTES);
}

export function terminateProcessTree(
    child,
    signal,
    { platform = process.platform, killProcess = process.kill } = {},
) {
    if (!Number.isSafeInteger(child?.pid) || child.pid <= 0) return false;
    if (platform !== "win32") {
        try {
            killProcess(-child.pid, signal);
            return true;
        } catch {
        }
    }
    try {
        return child.kill(signal);
    } catch {
        return false;
    }
}

export async function runSurfaceCommand({
    command,
    args,
    cwd,
    env,
    timeoutMs = SURFACE_COMMAND_TIMEOUT_MS,
    terminationGraceMs = SURFACE_TERMINATION_GRACE_MS,
    signal,
}) {
    const startedAt = Date.now();
    if (signal?.aborted) {
        return {
            exitCode: null,
            signal: "ABORTED",
            durationMs: 0,
            output: "runner_aborted_before_dispatch",
        };
    }
    return await new Promise((resolve) => {
        let output = "";
        let phase = { kind: "running" };
        const child = spawn(command, args, {
            cwd,
            env,
            stdio: ["ignore", "pipe", "pipe"],
            detached: process.platform !== "win32",
        });
        child.stdout?.setEncoding("utf8");
        child.stderr?.setEncoding("utf8");
        child.stdout?.on("data", (chunk) => {
            output = appendOutput(output, chunk);
        });
        child.stderr?.on("data", (chunk) => {
            output = appendOutput(output, chunk);
        });

        const forceKill = (reason) => {
            terminateProcessTree(child, "SIGKILL");
            phase = {
                kind: "killing",
                reason,
                timer: setTimeout(() => finish(null, null, "runner_force_kill_unconfirmed"), terminationGraceMs),
            };
            phase.timer.unref();
        };
        const beginTermination = (reason) => {
            if (phase.kind !== "running") return;
            terminateProcessTree(child, "SIGTERM");
            phase = { kind: "terminating", reason, timer: setTimeout(() => forceKill(reason), terminationGraceMs) };
            phase.timer.unref();
        };

        const timer = setTimeout(() => beginTermination("TIMEOUT"), timeoutMs);
        timer.unref();
        const abortHandler = () => beginTermination("ABORTED");
        signal?.addEventListener("abort", abortHandler, { once: true });
        if (signal?.aborted) beginTermination("ABORTED");

        const finish = (exitCode, closeSignal, extra = "") => {
            if (phase.kind === "settled") return;
            const reason = phase.kind === "running" ? undefined : phase.reason;
            clearTimeout(phase.timer);
            phase = { kind: "settled" };
            clearTimeout(timer);
            signal?.removeEventListener?.("abort", abortHandler);
            resolve({
                exitCode: reason === undefined ? exitCode : null,
                signal: reason ?? closeSignal,
                durationMs: Date.now() - startedAt,
                output: appendOutput(output, extra),
            });
        };
        child.once("error", (error) => finish(null, null, `runner_error:${error?.code ?? "unknown"}`));
        child.once("close", (code, signal) => finish(code, signal));
    });
}

async function defaultCleanupContext({ rootDir, apiKey }) {
    const moduleUrl = pathToFileURL(path.join(rootDir, "wrapper/dist/esm/create-client.js")).href;
    const { createClockifyClient } = await import(moduleUrl);
    const client = createBoundedLiveClient(createClockifyClient, apiKey);
    const user = await client.users.getCurrentUser();
    const userId = trimmed(user?.id ?? user?._id);
    if (!userId) throw new LiveProofError("live_current_user_unavailable");
    return { client, userId };
}

async function defaultCleanup(options) {
    const { cleanupLivePrefixes } = await import("./cleanup.mjs");
    return await cleanupLivePrefixes(options);
}

function nonNegativeInteger(value) {
    return Number.isSafeInteger(value) && value >= 0;
}

function invalidCleanupReceipt() {
    return {
        status: "failed",
        prefixCount: null,
        actions: [],
        leftovers: null,
        error: "cleanup_receipt_invalid",
    };
}

export function normalizeCleanup(result, expectedPrefixCount) {
    if (
        result == null ||
        typeof result !== "object" ||
        !Array.isArray(result.actions) ||
        result.actions.length !== CLEANUP_ENTITY_ORDER.length ||
        result.prefixCount !== expectedPrefixCount
    ) {
        return invalidCleanupReceipt();
    }

    const actions = [];
    for (const [index, raw] of result.actions.entries()) {
        if (
            raw == null ||
            typeof raw !== "object" ||
            raw.entityType !== CLEANUP_ENTITY_ORDER[index] ||
            !nonNegativeInteger(raw.sanitizedIdCount) ||
            !nonNegativeInteger(raw.deletedCount) ||
            !nonNegativeInteger(raw.failedCount) ||
            typeof raw.complete !== "boolean" ||
            (raw.complete ? !nonNegativeInteger(raw.remainingCount) : raw.remainingCount !== null) ||
            (raw.complete && raw.deletedCount + raw.failedCount !== raw.sanitizedIdCount)
        ) {
            return invalidCleanupReceipt();
        }
        actions.push({
            entityType: raw.entityType,
            sanitizedIdCount: raw.sanitizedIdCount,
            deletedCount: raw.deletedCount,
            failedCount: raw.failedCount,
            remainingCount: raw.remainingCount,
            complete: raw.complete,
        });
    }

    const complete = actions.every((action) => action.complete);
    const computedLeftovers = complete
        ? actions.reduce((sum, action) => sum + action.remainingCount, 0)
        : null;
    if (result.leftovers !== computedLeftovers) return invalidCleanupReceipt();

    const passed =
        result.ok === true &&
        complete &&
        computedLeftovers === 0 &&
        actions.every((action) => action.failedCount === 0);
    return {
        status: passed ? "passed" : "failed",
        prefixCount: expectedPrefixCount,
        actions,
        leftovers: computedLeftovers,
    };
}

export async function runLiveProof({
    env = process.env,
    rootDir = process.cwd(),
    lockPath = LIVE_LOCK_PATH,
    now = new Date(),
    randomBytes = nodeRandomBytes,
    processExists = defaultProcessExists,
    runSurface = runSurfaceCommand,
    cleanup = defaultCleanup,
    createCleanupContext = defaultCleanupContext,
    signal,
    expectedWorkspaceFingerprint,
} = {}) {
    const { apiKey, workspaceId } = validateLiveEnvironment(env, {
        ...(expectedWorkspaceFingerprint !== undefined ? { expectedWorkspaceFingerprint } : {}),
    });
    const prefix = createLivePrefix({ now, randomBytes });
    const runId = liveRunId(prefix);
    const lock = acquireLiveLock({
        lockPath,
        nowMs: now.getTime(),
        processExists,
    });
    const secrets = [apiKey, workspaceId];
    const surfaces = {};
    let cleanupReceipt = {
        status: "failed",
        prefixCount: null,
        actions: [],
        leftovers: null,
        error: "cleanup_not_run",
    };
    let lockReleased = false;
    let isolatedHome;
    let isolationReleased = false;

    try {
        isolatedHome = mkdtempSync(path.join(tmpdir(), "clockify115-live-home-"));
        const surfaceEnv = {
            ...env,
            CLOCKIFY_API_KEY: apiKey,
            CLOCKIFY_ADDON_TOKEN: "",
            CLOCKIFY_WORKSPACE_ID: workspaceId,
            CLOCKIFY_BASE_URL: "",
            CLOCKIFY_REGION: "",
            CLOCKIFY_SUBDOMAIN: "",
            CLOCKIFY_ALLOW_CUSTOM_BASE_URL: "",
            CLOCKIFY_HOME: isolatedHome,
            CLOCKIFY_LIVE_WORKSPACE_CONFIRM: workspaceId,
            CLOCKIFY_LIVE_PREFIX: prefix,
            CLOCKIFY_RUN_LIVE_E2E: "1",
            CLOCKIFY_LIVE_OPTIONAL_DOMAINS: "",
            CLOCKIFY_LIVE_HIGH_RISK_WORKFLOWS: "",
            CLOCKIFY_LIVE_HAPPY_PATH_CAMPAIGNS: "",
        };
        for (const surface of SURFACES) {
            let result;
            if (signal?.aborted) {
                result = {
                    exitCode: null,
                    signal: "ABORTED",
                    durationMs: 0,
                    output: "runner_aborted_before_dispatch",
                };
            } else {
                try {
                    result = await runSurface({
                        ...surface,
                        cwd: surface.sibling ? path.resolve(rootDir, "../GOCLMCP") : rootDir,
                        env: surfaceEnv,
                        signal,
                    });
                } catch (error) {
                    result = {
                        exitCode: null,
                        signal: null,
                        durationMs: 0,
                        output: `runner_exception:${error?.code ?? "unknown"}`,
                    };
                }
            }
            surfaces[surface.name] = normalizeSurfaceResult(surface.name, result, secrets);
        }
    } finally {
        const cleanupDeadlineMs = Date.now() + LIVE_CLEANUP_BUDGET_MS;
        let context;
        try {
            context = await createCleanupContext({ rootDir, apiKey, workspaceId });
            const cleanupResult = await cleanup({
                client: context.client,
                workspaceId,
                userId: context.userId,
                prefixes: [prefix, ...GOVERNED_LEGACY_PREFIXES],
                rangeStart: LIVE_CLEANUP_RANGE_START,
                rangeEnd: LIVE_CLEANUP_RANGE_END,
                deadlineMs: cleanupDeadlineMs,
            });
            cleanupReceipt = normalizeCleanup(cleanupResult, 1 + GOVERNED_LEGACY_PREFIXES.length);
        } catch {
            cleanupReceipt = {
                status: "failed",
                prefixCount: null,
                actions: [],
                leftovers: null,
                error: "cleanup_failed",
            };
        } finally {
            try {
                await context?.dispose?.();
            } catch {
                cleanupReceipt = { ...cleanupReceipt, status: "failed", error: "cleanup_dispose_failed" };
            }
            if (isolatedHome !== undefined) {
                try {
                    rmSync(isolatedHome, { recursive: true, force: true });
                    isolationReleased = true;
                } catch {
                    isolationReleased = false;
                }
            }
            lockReleased = releaseLiveLock(lock);
        }
    }

    const surfacesPassed = SURFACES.every(
        ({ name }) =>
            surfaces[name]?.status === "passed" || surfaces[name]?.status === "entitlement_limited",
    );
    const leftovers = cleanupReceipt.leftovers;
    const ok =
        surfacesPassed &&
        cleanupReceipt.status === "passed" &&
        leftovers === 0 &&
        isolationReleased &&
        lockReleased;

    return {
        schemaVersion: 1,
        runId,
        startedAt: now.toISOString(),
        ok,
        surfaces,
        cleanup: cleanupReceipt,
        leftovers,
        isolation: { released: isolationReleased },
        lock: { released: lockReleased },
    };
}

export function errorCode(error) {
    return typeof error?.code === "string" && error.code.startsWith("live_")
        ? error.code
        : "live_orchestrator_failed";
}
