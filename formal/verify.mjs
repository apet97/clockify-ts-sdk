#!/usr/bin/env node
// Formal verification runner for clockify-ts-sdk (TLA+ / TLC).
//
//   node formal/verify.mjs              current-code suite (default, < 30 s)
//   node formal/verify.mjs --mutants    prove every property can fail + check proposed fixes
//   node formal/verify.mjs --deep       larger bounds (minutes)
//   node formal/verify.mjs --all        default + mutants + deep
//   node formal/verify.mjs --only ID    one run by id (any suite)
//   node formal/verify.mjs --list       list run ids
//   node formal/verify.mjs --trace      print the full TLC counterexample of every violation
//
// Exit codes (highest-priority condition wins):
//   1  unexpected result: a property that should hold is violated (new bug or
//      model error), a known finding stopped reproducing, a mutant was not
//      caught, a proposed fix did not pass, a parse error, a deadlock, or a crash
//   4  drift: a code anchor the models are built on is gone from the source
//   2  only the documented open findings (F1-F5) reproduced -- the expected
//      state at the sync commit
//   3  toolchain missing or wrong version (checked first; nothing runs)
//   0  everything passed and no finding is open
//
// Toolchain: Java 11+ and tla2tools.jar v1.7.4 (TLC 2.19, 08 August 2024),
// sha256 936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88.
// Default jar path: ~/.cache/tla2tools/v1.7.4/tla2tools.jar; override with
// TLA2TOOLS_JAR=/path/to/tla2tools.jar (a different sha256 is then a warning,
// not an error).  Install:
//   mkdir -p ~/.cache/tla2tools/v1.7.4 && curl -fsSL -o ~/.cache/tla2tools/v1.7.4/tla2tools.jar \
//     https://github.com/tlaplus/tlaplus/releases/download/v1.7.4/tla2tools.jar
import { spawn, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { cpus, homedir, tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const FORMAL = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(FORMAL, "..");
const SYNC_COMMIT = "305c0fd7";
const JAR_VERSION = "v1.7.4";
const JAR_SHA256 = "936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88";
const DEFAULT_JAR = path.join(homedir(), ".cache", "tla2tools", JAR_VERSION, "tla2tools.jar");

const SDK = "sdk/SdkRequestLifecycle.tla";
const COMPOSE = "sdk/WorkPackageComposition.tla";
const CONFIRM = "mcp/RemoteConfirmation.tla";
const DRAIN = "mcp/HttpDrain.tla";

// ---------------------------------------------------------------------------
// Open findings: the current code violates these properties.  A finding run
// must keep reproducing until the code is fixed; then flip it to "pass".
const FINDINGS = {
    F1: "generated executeRequest retries a blocked redirect (RedirectNotAllowedError) on GET/opted-in PUT/DELETE",
    F2: "classifyWriteOutcome says definitely-failed after an earlier attempt of an opted-in PUT/DELETE retry was applied",
    F3: "runComposition/leftBehindNote says 'Nothing partial was left behind.' after a possibly-committed create",
    F4: "currentReadiness reads lifecycleState before awaiting the readiness probe: a request is admitted after setReady(false)",
    F5: "closeServer's 10s fallback cuts admitted requests and pool.end() runs under them, before the 25s hard deadline",
};

// Default suite: the code at the sync commit.
const DEFAULT_RUNS = [
    { id: "sdk-full", spec: SDK, cfg: "sdk/sdk-full.cfg", expect: "pass" },
    { id: "sdk-default-writes", spec: SDK, cfg: "sdk/sdk-default-writes.cfg", expect: "pass" },
    { id: "sdk-F1", spec: SDK, cfg: "sdk/sdk-finding-F1.cfg", expect: { finding: "F1", invariant: "BlockedRedirectIsTerminal" } },
    { id: "sdk-F2", spec: SDK, cfg: "sdk/sdk-finding-F2.cfg", expect: { finding: "F2", invariant: "WriteOutcomeSound" } },
    { id: "compose-current", spec: COMPOSE, cfg: "sdk/compose-current.cfg", expect: "pass" },
    { id: "compose-ambiguous", spec: COMPOSE, cfg: "sdk/compose-ambiguous.cfg", expect: "pass" },
    { id: "compose-F3", spec: COMPOSE, cfg: "sdk/compose-finding-F3.cfg", expect: { finding: "F3", invariant: "CleanNoteIsTruthful" } },
    { id: "confirm-race", spec: CONFIRM, cfg: "mcp/confirm-race.cfg", expect: "pass" },
    { id: "confirm-admin", spec: CONFIRM, cfg: "mcp/confirm-admin.cfg", expect: "pass" },
    { id: "confirm-clients", spec: CONFIRM, cfg: "mcp/confirm-clients.cfg", expect: "pass" },
    { id: "drain-current", spec: DRAIN, cfg: "mcp/drain-current.cfg", expect: "pass" },
    { id: "drain-F4", spec: DRAIN, cfg: "mcp/drain-finding-F4.cfg", expect: { finding: "F4", invariant: "NoAdmissionAfterDrain" } },
    { id: "drain-F5-cut", spec: DRAIN, cfg: "mcp/drain-finding-F5-cut.cfg", expect: { finding: "F5", invariant: "AdmittedRequestsDrain" } },
    { id: "drain-F5-pool", spec: DRAIN, cfg: "mcp/drain-finding-F5-pool.cfg", expect: { finding: "F5", invariant: "PoolOutlivesAdmitted" } },
];

// Mutant suite: each guard removed in the model must break exactly the named
// property; each proposed fix must make its finding's property hold.
// `set` overrides CONSTANTS of `base`; `only` replaces its INVARIANTS.
const MUTANT_RUNS = [
    // ---- SDK ----
    m("mut-idem-post", SDK, "sdk/sdk-full.cfg", { MUT_IdemKeyRetriesPost: "TRUE" }, "NoUnsafeRedispatch",
        "request.ts:280 methodRetryable also accepts POST carrying Idempotency-Key"),
    m("mut-composed-budget", SDK, "sdk/sdk-full.cfg", { MUT_ComposedIgnoresBudget: "TRUE" }, "RetryBudget",
        "composed-fetch.ts:505/518 compare attempt against the default maxRetries instead of the configured retryPolicy.maxRetries"),
    m("mut-composed-post", SDK, "sdk/sdk-full.cfg", { MUT_ComposedAllowsPost: "TRUE" }, "NoUnsafeRedispatch",
        "composed-fetch.ts:418-425 mergeRetryPolicy stops rejecting POST"),
    m("mut-platform-abort", SDK, "sdk/sdk-full.cfg", { MUT_PlatformIgnoresAbort: "TRUE" }, "NoDispatchAfterAbort",
        "assumption A1 broken: the platform fetch sends a request whose signal is already aborted (runSingleAttempt has no check of its own)"),
    m("mut-follow", SDK, "sdk/sdk-full.cfg", { MUT_FollowRedirects: "TRUE" }, "AuthStaysOnTrustedOrigin",
        "request.ts:83 redirect 'follow' + authenticated-boundary-fetch.ts:164 check removed"),
    m("mut-no-host-check", SDK, "sdk/sdk-full.cfg", { MUT_NoHostCheck: "TRUE" }, "AuthStaysOnTrustedOrigin",
        "validatedBaseUrl (request.ts:520) and validateClockifyBaseUrl (authenticated-boundary-fetch.ts:162) removed"),
    m("mut-no-clone", SDK, "sdk/sdk-full.cfg", { MUT_DispatchTemplateNoClone: "TRUE" }, "ReplayIsComplete",
        "composed-fetch.ts:551 dispatches `template` instead of `template.clone()`"),
    m("mut-statusless-definite", SDK, "sdk/sdk-default-writes.cfg", { MUT_StatuslessIsDefinite: "TRUE" }, "WriteOutcomeSound",
        "errors.ts:416 `if (status == null) return \"definitely-failed\"`"),
    fix("fix-F1", SDK, "sdk/sdk-finding-F1.cfg", { FIX_GenStopsOnBlockedRedirect: "TRUE", TimeoutChoices: "{FALSE}" },
        "executeRequest catch rethrows RedirectNotAllowedError before the retry branch (no timeoutInSeconds)"),
    residual("fix-F1-residual", SDK, "sdk/sdk-finding-F1.cfg", { FIX_GenStopsOnBlockedRedirect: "TRUE" }, "BlockedRedirectIsTerminal",
        "that fix alone still re-sends when timeoutInSeconds fires while an async onError hook runs after the 3xx"),
    fix("fix-F2", SDK, "sdk/sdk-finding-F2.cfg", { FIX_ClassifyRemembersRetries: "TRUE" },
        "classifyWriteOutcome never returns definitely-failed for a call that dispatched more than once"),
    // ---- composition ----
    m("mut-skip-rollback", COMPOSE, "sdk/compose-current.cfg", { MUT_SkipRollback: "TRUE" }, "CleanNoteIsTruthful",
        "compose.ts:151 rollback(undos) never runs the undos"),
    m("mut-drop-no-undo", COMPOSE, "sdk/compose-current.cfg", { MUT_DropNoUndoWarning: "TRUE" }, "CleanNoteIsTruthful",
        "compose.ts:152-157 no_undo warning removed"),
    m("mut-undo-reused", COMPOSE, "sdk/compose-current.cfg", { MUT_UndoReused: "TRUE" }, "NeverUndoReused",
        "compose.ts:167 registers an undo for a reused entity"),
    fix("fix-F3", COMPOSE, "sdk/compose-finding-F3.cfg", { FIX_ReportAmbiguousFailures: "TRUE" },
        "every possibly-committed step failure becomes a rollback warning"),
    // ---- confirmation ----
    m("mut-split-consume", CONFIRM, "mcp/confirm-race.cfg", { MUT_SplitSelectDelete: "TRUE" }, "SingleUse",
        "confirmations.ts:192 DELETE ... RETURNING split into SELECT then DELETE"),
    m("mut-no-burn", CONFIRM, "mcp/confirm-race.cfg", { MUT_DeleteOnlyOnMatch: "TRUE" }, "WrongCallBurnsToken",
        "consume deletes only when the call matches (mismatch leaves the token usable)"),
    m("mut-no-owner-predicate", CONFIRM, "mcp/confirm-race.cfg", { MUT_NoOwnerPredicate: "TRUE" }, "CrossPrincipalIsolation",
        "confirmations.ts:193-196 DELETE drops `AND principal_id = $2 AND oauth_client_id = $3`"),
    m("mut-no-oauth-client-predicate", CONFIRM, "mcp/confirm-clients.cfg", { MUT_NoOwnerPredicate: "TRUE" }, "CrossPrincipalIsolation",
        "same, seen between two OAuth clients of one principal"),
    m("mut-no-principal-lock", CONFIRM, "mcp/confirm-race.cfg", { MUT_NoPrincipalLock: "TRUE" }, "QuotaBound",
        "confirmations.ts:95-98 issue() without SELECT ... FOR UPDATE"),
    m("mut-no-expiry-check", CONFIRM, "mcp/confirm-race.cfg", { MUT_NoExpiryCheck: "TRUE" }, "ExpiryRespected",
        "confirmations.ts:238 `row.unexpired !== true` check removed"),
    m("mut-no-revision-check", CONFIRM, "mcp/confirm-admin.cfg", { MUT_NoRevisionCheck: "TRUE" }, "DispatchMatchesIssue",
        "confirmations.ts:239-240 revision check AND credentials.ts:212-215 rotation DELETE removed"),
    m("mut-no-workspace-guards", CONFIRM, "mcp/confirm-admin.cfg", { MUT_NoRevisionCheck: "TRUE", MUT_NoWorkspaceCheck: "TRUE" }, "CrossWorkspaceIsolation",
        "confirmations.ts:241 workspace check AND the revision guard (239-240 + credentials.ts:212-215 rotation DELETE) removed"),
    layer("layer-workspace-check-alone", CONFIRM, "mcp/confirm-admin.cfg", { MUT_NoRevisionCheck: "TRUE" }, "CrossWorkspaceIsolation",
        "revision guard removed: confirmations.ts:241 workspace check alone keeps P10b"),
    layer("layer-revision-guard-alone", CONFIRM, "mcp/confirm-admin.cfg", { MUT_NoWorkspaceCheck: "TRUE" }, "CrossWorkspaceIsolation",
        "workspace check removed: revision check + rotation DELETE alone keep P10b"),
    // ---- drain ----
    m("mut-no-entry-gate", DRAIN, "mcp/drain-current.cfg", { MUT_NoEntryGate: "TRUE" }, "LateArrivalsRejected",
        "http.ts:302 `handlerState !== \"ready\"` and http.ts:154 lifecycle check removed"),
    m("mut-pool-end-first", DRAIN, "mcp/drain-current.cfg", { MUT_PoolEndFirst: "TRUE" }, "PoolEndsLast",
        "http-main.ts:179 pool.end() moved before closeServer"),
    fix("fix-F4", DRAIN, "mcp/drain-finding-F4.cfg", { FIX_RecheckLifecycleAfterProbe: "TRUE" },
        "currentReadiness re-reads lifecycleState after `await readiness()`"),
    fix("fix-F5-cut", DRAIN, "mcp/drain-finding-F5-cut.cfg", { FIX_DrainAwaitsAdmitted: "TRUE" },
        "drain waits for admitted handlers, bounded only by the 25s deadline"),
    fix("fix-F5-pool", DRAIN, "mcp/drain-finding-F5-pool.cfg", { FIX_DrainAwaitsAdmitted: "TRUE" },
        "same fix, pool side"),
];

const DEEP_RUNS = [
    { id: "sdk-deep", spec: SDK, cfg: "sdk/sdk-deep.cfg", expect: "pass" },
    { id: "confirm-deep", spec: CONFIRM, cfg: "mcp/confirm-deep.cfg", expect: "pass" },
];

function m(id, spec, base, set, invariant, breaks) {
    return { id, spec, base, set, only: [invariant], breaks, expect: { mutant: true, invariant } };
}
function residual(id, spec, base, set, invariant, breaks) {
    return { id, spec, base, set, only: [invariant], breaks, expect: { mutant: true, residual: true, invariant } };
}
// A defence-in-depth layer: with one guard removed, the property must still hold.
function layer(id, spec, base, set, invariant, breaks) {
    return { id, spec, base, set, only: [invariant], breaks, layer: true, expect: "pass" };
}
function fix(id, spec, base, set, breaks) {
    return { id, spec, base, set, breaks, expect: "pass" };
}

// ---------------------------------------------------------------------------
// Code anchors: facts the models encode.  Each entry is a list of fragments
// that must appear in this order (whitespace-insensitive) in the file.  When
// one disappears, the covered code changed: re-derive the named model action
// before trusting a pass.
const ANCHORS = [
    a("wrapper/src/core/request.ts", "G: read-only + opt-in retry sets (GenMayRetry)", [
        'const RETRYABLE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);',
        'const RETRYABLE_MUTATION_METHODS = new Set(["PUT", "DELETE"]);',
        "const methodRetryable = RETRYABLE_METHODS.has(method) || (options.retryMutationMethods && RETRYABLE_MUTATION_METHODS.has(method));",
        "const mayRetry = options.maxRetries > 0 && methodRetryable;",
    ]),
    a("wrapper/src/core/request.ts", "request() always sends redirect manual (Init redirectMode)", [
        'const init: RequestInit = { method: operation.method, headers, redirect: "manual", signal: requestOptions?.abortSignal ?? null };',
    ]),
    a("wrapper/src/core/request.ts", "G catch: retry branch with no RedirectNotAllowedError stop (GOnCRejected, F1)", [
        "} catch (cause) {",
        "if (cause instanceof ClockifyApiTimeoutError && template.signal.aborted) throw cause;",
        "if (isAbortError(cause)) throw cause;",
        "assertNotAborted(template.signal);",
        "if (!mayRetry || attempt >= options.maxRetries) throw cause;",
        "await abortableDelay(retryDelayMs(undefined, attempt), template.signal);",
    ]),
    a("wrapper/src/core/request.ts", "G: every attempt dispatches a fresh clone (GStart)", [
        "assertNotAborted(template.signal);",
        "const attempt = template.clone();",
        "const response = await abortable(template.signal, () => fetchFn(attempt));",
    ]),
    a("wrapper/src/core/request.ts", "passthrough rejects redirect follow (PassthroughRejectsFollow)", [
        'const effectiveRedirect = init.redirect ?? (input instanceof Request ? input.redirect : "manual");',
        'if (effectiveRedirect === "follow") {',
    ]),
    a("wrapper/src/core/request.ts", "request() rethrow mapping (WrapCause)", [
        "if (cause instanceof FinalResponseError) throw cause.cause;",
        "if (cause instanceof ClockifyApiTimeoutError) throw cause;",
        "if (cause instanceof ClockifyApiError) throw cause;",
        "if (requestOptions?.abortSignal?.aborted) throw abortReason(requestOptions.abortSignal);",
        'throw new ClockifyApiError({ message: cause instanceof Error ? cause.message : "Request failed", cause });',
    ]),
    a("wrapper/composed-fetch.ts", "C: default retryable methods + POST/PATCH rejected (ComposedRetryable)", [
        'retryableMethods: ["GET", "HEAD", "OPTIONS"],',
        '(method) => method === "POST" || method === "PATCH",',
    ]),
    a("wrapper/composed-fetch.ts", "C: redirect default manual", [
        'init?.redirect ?? (input instanceof Request ? input.redirect : "manual");',
    ]),
    a("wrapper/composed-fetch.ts", "C single path: no abort check before baseFetch (assumption A1)", [
        "await safeHook(hooks?.beforeRequest, ctx);",
        "try {",
        "const response = await baseFetch(input, init);",
        "assertNotRedirect(response, redirect);",
    ]),
    a("wrapper/composed-fetch.ts", "C retry path: abort pre-check + clone per attempt (CDispatch)", [
        "assertSignalNotAborted(template.signal);",
        "const response = await abortable(template.signal, () => baseFetch(template.clone()));",
    ]),
    a("wrapper/composed-fetch.ts", "C: classifyErrorAttempt order (CPost)", [
        "if (error instanceof RedirectNotAllowedError) {",
        "if (signal.aborted) {",
        "if (isAbortError(error)) {",
        "if (attempt >= policy.maxRetries || !policy.retryableMethods.includes(method)) {",
    ]),
    a("wrapper/composed-fetch.ts", "C: retry budget is the configured retryPolicy.maxRetries (CBudget)", [
        "maxRetries: user.maxRetries ?? DEFAULT_RETRY_POLICY.maxRetries,",
        "attempt >= policy.maxRetries ||",
        "!policy.retryableStatusCodes.includes(response.status) ||",
    ]),
    a("wrapper/internal/authenticated-boundary-fetch.ts", "boundary: host check + follow rejection per dispatch", [
        "validateClockifyBaseUrl(destination, allowNonClockifyHttpsHost);",
        'if (redirect === "follow") {',
        "throw RedirectNotAllowedError.followNotAllowed();",
        "return await dispatch(input, init);",
    ]),
    a("wrapper/create-client.ts", "pipeline wiring + retry layer handoff", [
        "fetch: authenticatedBoundaryFetch(rawFetch, allowAlternateHost),",
        "const effectiveMaxRetries = retryPolicy !== undefined ? 0 : maxRetries;",
    ]),
    a("wrapper/errors.ts", "classifyWriteOutcome (Classify)", [
        'if (err instanceof ClockifyApiTimeoutError) return "possibly-committed";',
        "const promoted = promoteApiError(err);",
        'if (!(promoted instanceof ClockifyApiError)) return "unknown";',
        'if (status == null) return "possibly-committed";',
        'if (status >= 500) return "possibly-committed";',
        'if (status >= 400) return "definitely-failed";',
    ]),
    a("wrapper/compose.ts", "runComposition / rollback / leftBehindNote", [
        'if (rollbackWarnings.length === 0) return "Nothing partial was left behind.";',
        "for (let i = undos.length - 1; i >= 0; i -= 1) {",
        "if (!step.required) {",
        "const { rolledBack, rollbackWarnings } = await rollback(undos);",
        "if (unrollbackable.length > 0) {",
        "if (result.undo) undos.push({ refs: result.created, undo: result.undo });",
        "else unrollbackable.push(...result.created);",
    ]),
    a("mcp/src/tools/workflows/resolve.ts", "create_work_package step order (McpWorkPackageSteps)", [
        'label: "client",', "required: false,",
        'label: "project",', "required: true,",
        'label: "task",', "required: true,",
        "label: `tag:${name}`,", "required: false,",
        "const outcome = await runComposition(steps);",
        "leftBehindNote(outcome.status.rollbackWarnings)",
    ]),
    a("mcp/src/remote/confirmations.ts", "consume: one autocommit DELETE ... RETURNING keyed by owner (ConsumeDelete)", [
        "const consumed = await this.pool.query<ConfirmationRow>(",
        "`DELETE FROM mcp_confirmations",
        "WHERE token_hash = $1",
        "AND principal_id = $2",
        "AND oauth_client_id = $3",
        "(expires_at > now()) AS unexpired`,",
        "const outcome = this.verifyConsumedRow(consumed.rows[0], scope);",
    ]),
    a("mcp/src/remote/confirmations.ts", "verifyConsumedRow checks after the delete (Verified)", [
        "row.unexpired !== true ||",
        "row.credential_id !== this.binding.credentialId ||",
        "revision !== this.binding.credentialRevision ||",
        "row.workspace_id !== scope.workspaceId ||",
        "row.tool_name !== scope.toolName ||",
        "row.risk !== scope.risk ||",
        "row.business_args_hash !== hashCanonical(scope.businessArgs)",
    ]),
    a("mcp/src/remote/confirmations.ts", "issue: prune, principal FOR UPDATE, credential, quota, insert (Issue*)", [
        "await pruneExpiredConfirmations(this.pool, REQUEST_CLEANUP_BATCH);",
        "return await withTransaction(this.pool, async (connection) => {",
        '"SELECT id FROM mcp_principals WHERE id = $1 AND disabled_at IS NULL FOR UPDATE",',
        "FROM mcp_credentials",
        "FROM mcp_confirmations WHERE principal_id = $1 AND expires_at > now()`,",
        "count >= MAX_ACTIVE_PREVIEWS ||",
        "await insertConfirmation(connection, {",
    ]),
    a("mcp/src/remote/confirmations.ts", "sweep: one DELETE of expired rows (SweepEffect)", [
        "WHERE expires_at <= now()",
        "FOR UPDATE SKIP LOCKED",
    ]),
    a("mcp/src/remote/sql.ts", "withTransaction: bare BEGIN = READ COMMITTED", [
        'await connection.query("BEGIN");',
        'await connection.query("COMMIT");',
    ]),
    a("mcp/src/result.ts", "commit path: consume then execute the stored preview (Execute)", [
        "const storedPreview = (await confirmationStore(ctx).consume(",
        "return await handlers.execute(storedPreview, extra);",
    ]),
    a("mcp/src/remote/credentials.ts", "admin paths delete confirmations under the principal lock (AdminCommit)", [
        '"DELETE FROM mcp_confirmations WHERE principal_id = $1",',
        '"DELETE FROM mcp_confirmations WHERE credential_id = $1",',
        '"DELETE FROM mcp_confirmations WHERE credential_id = $1",',
    ]),
    a("mcp/src/remote/context.ts", "binding workspace = context workspace", [
        "workspaceId: credential.workspaceId,",
        "workspaceId: credential.workspaceId,",
        "confirmationStore,",
    ]),
    a("mcp/src/http.ts", "admission gates (Arrive, AuthDone, ProbeDone; F4)", [
        'return lifecycleState === "ready" && (await readiness());',
        "const handlerState = context.state();",
        'if (handlerState !== "ready") {',
    ]),
    a("mcp/src/http-mcp-post.ts", "admission point: readiness after authentication", [
        "const authResult = await authenticate(request);",
        "if (!(await readiness())) {",
    ]),
    a("mcp/src/http-main.ts", "drain order + bounds (Sigterm, CloseFallback, ServiceClose, PoolEnd, Deadline; F5)", [
        "const SHUTDOWN_DEADLINE_MS = 25_000;",
        "const drainPromise = Promise.resolve().then(async () => {",
        "service?.setReady(false);",
        "if (server) await closeServer(server);",
        "await service?.close();",
        "await pool?.end();",
        "server.closeIdleConnections();",
        "const timeout = setTimeout(finish, 10_000);",
        "server.close(finish);",
        "server.closeAllConnections();",
    ]),
];
function a(file, model, fragments) {
    return { file, model, fragments };
}

// Files whose change since SYNC_COMMIT means the models need another look.
const COVERED_FILES = [...new Set([
    ...ANCHORS.map((x) => x.file),
    "scripts/sdk-codegen/emitter.mjs",
    "wrapper/internal/redirect-not-allowed-error.ts",
    "mcp/src/orchestration/confirmation.ts",
    "mcp/src/http-node.ts",
    "mcp/migrations/001_remote.sql",
])].sort();

// ---------------------------------------------------------------------------
const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
if (flag("--help") || flag("-h")) {
    console.log(readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n").slice(1, 26).join("\n"));
    process.exit(0);
}
const onlyIndex = args.indexOf("--only");
const only = onlyIndex === -1 ? undefined : args[onlyIndex + 1];
const ALL_RUNS = [...DEFAULT_RUNS, ...MUTANT_RUNS, ...DEEP_RUNS];
if (flag("--list")) {
    for (const r of ALL_RUNS) console.log(`${r.id.padEnd(30)} ${r.cfg ?? `${r.base} + ${JSON.stringify(r.set)}`}`);
    process.exit(0);
}
let runs;
if (only !== undefined) {
    runs = ALL_RUNS.filter((r) => r.id === only);
    if (runs.length === 0) die(1, `unknown run id ${JSON.stringify(only)} (see --list)`);
} else {
    runs = [];
    if (!flag("--mutants") && !flag("--deep") || flag("--all")) runs.push(...DEFAULT_RUNS);
    if (flag("--mutants") || flag("--all")) runs.push(...MUTANT_RUNS);
    if (flag("--deep") || flag("--all")) runs.push(...DEEP_RUNS);
}
const showTrace = flag("--trace");

function die(code, message) {
    console.error(`formal/verify.mjs: ${message}`);
    process.exit(code);
}

// ---- toolchain -------------------------------------------------------------
function checkToolchain() {
    try {
        const out = execFileSync("java", ["-version"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
        void out;
    } catch (error) {
        die(3, `java not found on PATH (need Java 11+): ${error.message}`);
    }
    const jar = process.env.TLA2TOOLS_JAR || DEFAULT_JAR;
    if (!existsSync(jar)) {
        die(3, `tla2tools.jar not found at ${jar}\n  install ${JAR_VERSION}:\n` +
            `  mkdir -p ~/.cache/tla2tools/${JAR_VERSION} && curl -fsSL -o ~/.cache/tla2tools/${JAR_VERSION}/tla2tools.jar ` +
            `https://github.com/tlaplus/tlaplus/releases/download/${JAR_VERSION}/tla2tools.jar\n  or set TLA2TOOLS_JAR`);
    }
    const sha = createHash("sha256").update(readFileSync(jar)).digest("hex");
    if (sha !== JAR_SHA256) {
        if (process.env.TLA2TOOLS_JAR) {
            console.warn(`WARNING: ${jar} sha256 ${sha} is not the pinned ${JAR_VERSION} (${JAR_SHA256}); results may differ`);
        } else {
            die(3, `${jar} sha256 ${sha} is not the pinned tla2tools ${JAR_VERSION} (${JAR_SHA256})`);
        }
    }
    return jar;
}

// ---- anchors ---------------------------------------------------------------
const norm = (text) => text.replace(/\s+/g, " ");
function checkAnchors() {
    const drift = [];
    for (const anchor of ANCHORS) {
        const file = path.join(ROOT, anchor.file);
        if (!existsSync(file)) {
            drift.push({ ...anchor, missing: "(file is gone)" });
            continue;
        }
        const text = norm(readFileSync(file, "utf8"));
        let from = 0;
        for (const fragment of anchor.fragments) {
            const at = text.indexOf(norm(fragment), from);
            if (at === -1) {
                drift.push({ ...anchor, missing: fragment });
                break;
            }
            from = at + norm(fragment).length;
        }
    }
    return drift;
}

function changedSinceSync() {
    try {
        const committed = execFileSync("git", ["-C", ROOT, "diff", "--name-only", SYNC_COMMIT, "--", ...COVERED_FILES], { encoding: "utf8" });
        return committed.split("\n").filter(Boolean);
    } catch {
        return ["(git diff failed: is the sync commit present?)"];
    }
}

// ---- TLC ---------------------------------------------------------------------
// TLC 2.19 only reads a -config that sits next to the spec, so every run gets
// a scratch directory holding a copy of the spec and its (possibly generated)
// config; nothing is ever written inside the repository.
function cfgFor(run, scratch) {
    const specName = path.basename(run.spec, ".tla");
    const file = path.join(scratch, `${specName}.cfg`);
    if (run.cfg) {
        writeFileSync(file, readFileSync(path.join(FORMAL, run.cfg)));
        return file;
    }
    let text = readFileSync(path.join(FORMAL, run.base), "utf8");
    for (const [name, value] of Object.entries(run.set ?? {})) {
        const re = new RegExp(`^(\\s*${name}\\s*=\\s*).*$`, "m");
        if (!re.test(text)) die(1, `${run.id}: constant ${name} not found in ${run.base}`);
        text = text.replace(re, `$1${value}`);
    }
    if (run.only) {
        text = text.replace(/^INVARIANTS[\s\S]*$/m, `INVARIANTS\n${run.only.map((i) => `    ${i}`).join("\n")}\n`);
    }
    writeFileSync(file, `\\* generated by formal/verify.mjs from ${run.base}\n${text}`);
    return file;
}

function runTlc(jar, run, workers) {
    const scratch = mkdtempSync(path.join(tmpdir(), `tlc-${run.id}-`));
    const cfg = cfgFor(run, scratch);
    const spec = path.join(scratch, path.basename(run.spec));
    writeFileSync(spec, readFileSync(path.join(FORMAL, run.spec)));
    const started = Date.now();
    return new Promise((resolve) => {
        const child = spawn("java", [
            // Per-run java.io.tmpdir: SANY extracts the standard modules (TLC.tla, ...)
            // into the tmpdir, and concurrent JVMs sharing one would read each other's
            // half-written copy ("Lexical error ... Encountered: <EOF>").
            `-Djava.io.tmpdir=${scratch}`,
            "-XX:+UseParallelGC", "-cp", jar, "tlc2.TLC",
            "-workers", String(workers), "-metadir", path.join(scratch, "states"),
            "-cleanup", "-config", cfg, spec,
        ], { cwd: path.dirname(spec), stdio: ["ignore", "pipe", "pipe"] });
        let out = "";
        child.stdout.on("data", (d) => { out += d; });
        child.stderr.on("data", (d) => { out += d; });
        child.on("close", (code) => {
            rmSync(scratch, { recursive: true, force: true });
            resolve({ run, out, code, seconds: (Date.now() - started) / 1000 });
        });
    });
}

function parse(out) {
    const num = (re) => { const x = out.match(re); return x ? x[1] : undefined; };
    const violated = out.match(/Error: Invariant (\w+) is violated/);
    const final = out.match(/^([\d,]+) states generated, ([\d,]+) distinct states found, \d+ states left on queue\./m);
    return {
        pass: out.includes("Model checking completed. No error has been found."),
        violated: violated?.[1],
        deadlock: out.includes("Error: Deadlock reached."),
        generated: final?.[1],
        distinct: final?.[2],
        depth: num(/depth of the complete state graph search is (\d+)/),
        actions: [...out.matchAll(/^State \d+: <(\w+)/gm)].map((x) => x[1]),
    };
}

function judge(result) {
    const p = parse(result.out);
    const { expect } = result.run;
    if (expect === "pass") return { ...p, verdict: p.pass ? "PASS" : "UNEXPECTED" };
    if (expect.finding) {
        if (p.violated === expect.invariant) return { ...p, verdict: "FINDING" };
        if (p.pass) return { ...p, verdict: "UNEXPECTED", note: `finding ${expect.finding} no longer reproduces -- if the code was fixed, re-derive the model and change this run to expect "pass"` };
        return { ...p, verdict: "UNEXPECTED" };
    }
    if (expect.mutant) {
        if (p.violated === expect.invariant) return { ...p, verdict: "CAUGHT" };
        return { ...p, verdict: "UNEXPECTED", note: `mutant not caught by ${expect.invariant}` };
    }
    return { ...p, verdict: "UNEXPECTED" };
}

function traceExcerpt(out) {
    const start = out.indexOf("Error: The behavior up to this point is:");
    if (start === -1) return out.split("\n").filter((l) => /Error|error|line \d+/.test(l)).slice(0, 15).join("\n");
    const tail = out.slice(start).split("\n");
    const end = tail.findIndex((l) => /states generated|Finished in/.test(l));
    return tail.slice(0, end === -1 ? 200 : end).join("\n");
}

// ---- main ------------------------------------------------------------------------
const jar = checkToolchain();
const drift = checkAnchors();
const changed = changedSinceSync();
const dirty = (() => {
    try {
        return execFileSync("git", ["-C", ROOT, "status", "--porcelain", "--", ...COVERED_FILES], { encoding: "utf8" })
            .split("\n").filter(Boolean);
    } catch { return []; }
})();

console.log(`TLC: ${jar} (${JAR_VERSION})   sync commit: ${SYNC_COMMIT}   runs: ${runs.length}`);
const t0 = Date.now();
// Core budget scheduler: the big state spaces get more TLC workers.
const CORES = Math.max(2, cpus().length);
const HEAVY = new Set(["sdk-full", "sdk-deep", "confirm-deep", "confirm-race", "confirm-clients"]);
const want = (run) => Math.min(CORES, HEAVY.has(run.id) ? Math.max(2, Math.floor(CORES / 2)) : 2);
const results = [];
const queue = [...runs].sort((x, y) => want(y) - want(x));
let free = CORES;
await new Promise((done) => {
    let active = 0;
    const pump = () => {
        while (queue.length > 0 && (active === 0 || want(queue[0]) <= free)) {
            const run = queue.shift();
            const workers = want(run);
            free -= workers;
            active += 1;
            void runTlc(jar, run, workers).then((result) => {
                results.push({ ...result, ...judge(result) });
                free += workers;
                active -= 1;
                if (queue.length === 0 && active === 0) done();
                else pump();
            });
        }
    };
    if (queue.length === 0) done();
    else pump();
});
results.sort((x, y) => runs.indexOf(x.run) - runs.indexOf(y.run));

const order = { PASS: 0, CAUGHT: 0, FINDING: 1, UNEXPECTED: 2 };
for (const r of results) {
    const what = r.verdict === "FINDING" ? `${r.run.expect.finding} ${r.violated} violated (known finding)`
        : r.verdict === "CAUGHT" ? `${r.violated} violated, as required${r.run.expect.residual ? " (residual)" : ""}`
        : r.verdict === "PASS" ? "all invariants hold"
        : r.violated ? `${r.violated} VIOLATED` : r.deadlock ? "DEADLOCK" : "TLC did not complete (rerun once; if it repeats, read the excerpt: it may be a parse error)";
    console.log(`${r.verdict.padEnd(10)} ${r.run.id.padEnd(30)} ${what.padEnd(48)} ` +
        `generated=${r.generated ?? "?"} distinct=${r.distinct ?? "?"} depth=${r.depth ?? "?"} ${r.seconds.toFixed(1)}s`);
    if (r.verdict !== "PASS" && r.actions.length > 0) {
        console.log(`           shortest trace: ${r.actions.join(" -> ")}`);
    }
    if (r.run.breaks && r.verdict !== "UNEXPECTED") console.log(`           ${r.run.layer ? "layer" : r.run.expect === "pass" ? "fix" : "break"}: ${r.run.breaks}`);
    if (r.note) console.log(`           ${r.note}`);
    if (r.verdict === "UNEXPECTED" || (showTrace && r.violated)) {
        console.log(traceExcerpt(r.out).split("\n").map((l) => `           | ${l}`).join("\n"));
    }
}
console.log(`total ${((Date.now() - t0) / 1000).toFixed(1)}s`);

if (drift.length > 0) {
    console.log("\nDRIFT: these code facts the models are built on are gone. The PASS lines above checked the model of the OLD code and are not evidence about the new code. Re-derive the named model part, then rerun:");
    for (const d of drift) console.log(`  ${d.file}: ${d.model}\n      missing: ${d.missing}`);
}
if (changed.length > 0 || dirty.length > 0) {
    console.log(`\nNOTE: covered files differ from the sync commit ${SYNC_COMMIT} -- review the models against them, then move the sync commit (this NOTE does not change the exit code):`);
    for (const f of [...new Set([...changed, ...dirty.map((l) => l.slice(3))])]) console.log(`  ${f}`);
}
const findings = [...new Set(results.filter((r) => r.verdict === "FINDING").map((r) => r.run.expect.finding))];
if (findings.length > 0) {
    console.log("\nOpen findings reproduced:");
    for (const f of findings) console.log(`  ${f}: ${FINDINGS[f]}`);
}
const worst = Math.max(0, ...results.map((r) => order[r.verdict]));
const exitCode = worst === 2 ? 1 : drift.length > 0 ? 4 : worst === 1 ? 2 : 0;
console.log(`\nexit ${exitCode} (${{ 0: "all clear", 1: "UNEXPECTED result -- see above", 2: "only known findings", 4: "anchor drift -- a pinned code fragment is gone; results above describe the old code" }[exitCode]})`);
process.exit(exitCode);
