---
name: verify-clockify-invariants
description: "Model-check the clockify-ts-sdk state machines with TLA+/TLC: SDK retry/redirect/abort/write-outcome lifecycle (wrapper/src/core/request.ts, wrapper/composed-fetch.ts, authenticated-boundary-fetch.ts, classifyWriteOutcome, runComposition) and the remote MCP confirm_token store and SIGTERM drain (mcp/src/remote/confirmations.ts, result.ts guarded tools, credentials.ts, http.ts, http-main.ts). Use before merging any change to those files, when a retry/auth-header/abort/confirmation/shutdown bug is suspected, or to confirm the F1-F5 fixes still hold."
---

# Verify Clockify invariants

Four TLA+ models in `formal/` check every interleaving, within stated bounds,
of the code paths where a race or ordering bug costs users the most: duplicated
or lost writes, leaked credentials, double-spent confirmation tokens, and
requests cut off during a deploy. One command runs them all in about 15 seconds.

Sync commit: **`87bac01e`**. At that commit the models were confirmed to describe the
code in the coverage table below. Move it forward only after you have checked that
every covered function still matches its model actions (see "Moving the sync commit").

## 1. Does my change touch verified code?

```sh
git diff --name-only 87bac01e -- wrapper/src/core/request.ts scripts/sdk-codegen/emitter.mjs \
  wrapper/composed-fetch.ts wrapper/internal/authenticated-boundary-fetch.ts \
  wrapper/internal/redirect-not-allowed-error.ts wrapper/create-client.ts wrapper/errors.ts \
  wrapper/compose.ts mcp/src/tools/workflows/resolve.ts mcp/src/remote/confirmations.ts \
  mcp/src/remote/sql.ts mcp/src/remote/credentials.ts mcp/src/remote/context.ts \
  mcp/src/orchestration/confirmation.ts mcp/src/result.ts mcp/src/http.ts \
  mcp/src/http-mcp-post.ts mcp/src/http-node.ts mcp/src/http-main.ts mcp/migrations/001_remote.sql
```

Any output means: run the check (section 2), and review the matching rows of the
coverage table even if it passes. The runner prints the same list as `NOTE:`.
`wrapper/src/core/request.ts` is generated and gitignored, so git never lists it.
Its source is `scripts/sdk-codegen/emitter.mjs`, and every request.ts anchor is also
checked against the emitter.

### Coverage record (confirmed at `87bac01e`)

| Code (file: functions) | Model: actions | Properties |
| --- | --- | --- |
| `wrapper/src/core/request.ts`: `request`, `makePassthroughRequest` (identity consume, then the caller's body read), `executeRequest` (with its `ambiguous`/`remember` latch), `dispatchTemplate` (with its `BLOCKED_REDIRECT` read, the timed attempt's `AbortSignal.any([template.signal, controller.signal])`, and the `finally` that clears the timer and removes `onAbort`), `isBlockedRedirectError`, `abortable`, `abortableDelay`, `validatedBaseUrl` (emitted by `scripts/sdk-codegen/emitter.mjs`) | `formal/sdk/SdkRequestLifecycle.tla`: `GStart`, `GAbandonOnSignal`, `GCatch`, `GRetry`, `GOnCRejected`, `GOnCResolved`, `GConsumeDone`, `GErrorBodyReadFailed`, `GSettle`, `GSleep*`, `TimerFires`, `Abort`, `CSigAborted`, `BodySigAborted`, `BodyReadDone`, `BodyReadCancelled`, `GenMayRetry`, `GAmbigNext`, `FinalLatched`, `WrapCause` | P1–P6, P3b, P5b |
| `wrapper/composed-fetch.ts`: `composedFetch`, `runSingleAttempt`, `runWithRetries` (with its `ambiguous`/`remember` latch), `executeRetryableAttempt`, `latchBlockedRedirect`, `classifyErrorAttempt`, `classifyResponseAttempt`, `assertNotRedirect`, `mergeRetryPolicy`, `buildRequestTemplate` (keeps `signal: input.signal`), `abortable`, `sleep` | same model: `CDispatch`, `CRespond`, `CInflightAborted`, `CPost`, `CSleep`, `LatchBlocked`, `CAmbigNext`, `ComposedRetryable`, `CSigAborted` | P1–P6, P3b |
| `wrapper/internal/authenticated-boundary-fetch.ts`: `authenticatedBoundaryFetch`, `validateClockifyBaseUrl`; `wrapper/create-client.ts`: `createClockifyClient` wiring (lines 418-476) | same model: `HostRejected`, `PassthroughRejectsFollow`, `CDispatch` | P2 |
| `wrapper/errors.ts`: `classifyWriteOutcome`, `promoteApiError`, `mapAddonTokenRestriction` (both use `preserveAmbiguousAttempt`), `promoteUnlatched`, `hadAmbiguousAttempt` | same model: `Classify` | P5 |
| `wrapper/compose.ts`: `runComposition` (with `classifyStepFailure`, `possiblyCommitted`, and the best-effort `possibly_committed` entry in `warnings`), `rollback`, `leftBehindNote`; `mcp/src/tools/workflows/resolve.ts`: `create_work_package` steps, `createTracker`, the success receipt's `warnings: outcome.warnings` | `formal/sdk/WorkPackageComposition.tla`: `RunStep`, `AllStepsDone`, `UndoStep`, `FinishFailed`, `McpWorkPackageSteps` | P7, P7b, P7c, P8 |
| `mcp/src/remote/confirmations.ts`: `issue`, `consume`, `verifyConsumedRow`, `pruneExpiredConfirmations`; `mcp/src/remote/sql.ts`: `withTransaction`; `mcp/src/result.ts`: `defineGuardedTool` preview/commit; `mcp/src/remote/context.ts`: binding; `mcp/src/remote/credentials.ts`: `load`, `setCredential`, `revokeCredential`, `disablePrincipal` | `formal/mcp/RemoteConfirmation.tla`: `Load`, `IssuePrune`, `IssueLock`, `IssueCred`, `IssueQuota`, `IssueCommit`, `ConsumeDelete`, `Execute`, `Sweep`, `AdminLock`, `AdminCommit` | P9–P14 |
| `mcp/src/http-auth.ts` (`probeKey`, `keyVerifier`, `apiKeyStrategy`) and `mcp/src/orchestration/confirmation.ts` (`issueBound`, `makeRoom`, `transitionConsume`, `pruneExpired`) | `formal/mcp/ApiKeyConfirmation.tla` models `Request`, `MakeRoom`, `Consume`, `Sweep` and `Tick` | Verified keys, bounded grace, definitive denial, per-key and global quotas, fair refusal and eviction, binding, expiry and single use |
| `mcp/src/http-main.ts`: `shutdown`, `beginBoundedShutdown`, `createHandlerTracker`, the request listener's `handlers.enter()`, `closeServer`; `mcp/src/http.ts`: `createClockifyMcpHttpHandler` (`isReady`, `currentReadiness`, `setReady`, `close`), `dispatchHttpRequest`, `cachedReadiness`; `mcp/src/http-mcp-post.ts`: `handle`, `serveAdmittedMcpPost` | `formal/mcp/HttpDrain.tla`: `Arrive`, `AuthDone`, `ProbeDone`, `DbStep`, `Work`, `ClientDisconnect`, `Sigterm`, `HandlersIdle`, `CloseResolved`, `ServiceClose`, `PoolEnd`, `Deadline` (`CloseFallback` only under `REVERT_F5` or `MUT_LocalDeadlineFirst`) | P15–P19 |

Every action in the `.tla` files cites the file and lines it stands for. The
`ANCHORS` list in `formal/verify.mjs` pins the exact code fragments each action
encodes. If one disappears, the runner reports `DRIFT` and exits 4. A line that
occurs more than once is pinned as part of a contiguous multi-line block, so
deleting any one copy is drift.

## 2. Run the check

```sh
node formal/verify.mjs              # current-code suite, ~15 s
node formal/verify.mjs --mutants    # every property fails on a broken variant or a reverted fix, ~30 s
node formal/verify.mjs --deep       # larger bounds (all five HTTP methods; 3 requests + admin), ~45 s
node formal/verify.mjs --only ID    # one run; `--list` shows ids
node formal/verify.mjs --trace      # also print TLC's full counterexample for each violation
```

Toolchain: Java 11+ and `tla2tools.jar` **v1.7.4** (TLC 2.19, sha256
`936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88`) at
`~/.cache/tla2tools/v1.7.4/tla2tools.jar`, or set `TLA2TOOLS_JAR`. If it is missing
the runner exits 3 and prints the install command:
`mkdir -p ~/.cache/tla2tools/v1.7.4 && curl -fsSL -o ~/.cache/tla2tools/v1.7.4/tla2tools.jar https://github.com/tlaplus/tlaplus/releases/download/v1.7.4/tla2tools.jar`.
The runner copies each spec and config into a temp directory, so it writes nothing in the repo.

Exit codes: `0` all clear and no open finding (**the expected result at the sync commit**) ·
`2` only documented open findings reproduced (`FINDINGS` in `formal/verify.mjs`; none is open) ·
`1` something unexpected (new violation, a known finding stopped reproducing, an uncaught mutant,
a layer run that failed, a deadlock, a parse error) · `4` anchor drift (a pinned code fragment
is gone) · `3` toolchain missing.

Exit 4 is not the section 7 verdict "model drift". It only means the code moved under the model. With
exit 4, the PASS lines checked the model of the **old** code and say nothing about the new code. The `NOTE`
(covered files differ from the sync commit) never changes the exit code, so an `--only` run can say
`exit 0` while a `NOTE` is showing. Treat a `NOTE` as "re-check the models" either way. A run that
says `TLC did not complete` without a violation is usually the machine, not the model: rerun it with
`--only ID` and check free disk space before you investigate.

Baseline at `87bac01e` (TLC 2.19, 2026-11-29):

| Suite | Exit | Runs (generated / distinct / depth) |
| --- | --- | --- |
| default | 0 | `sdk-full` 2813484 / 988192 / 24 · `compose-current` 379 / 250 / 7 · `compose-ambiguous` 1087 / 726 / 7 · `confirm-race` 467856 / 200376 / 24 · `confirm-admin` 102876 / 41384 / 19 · `confirm-clients` 742400 / 350256 / 24 · `drain-current` 94569 / 32050 / 33 |
| `--mutants` | 0 | 36 runs CAUGHT (including 7 `revert-*` runs, one per fix part), 4 `layer-*` runs PASS |
| `--deep` | 0 | `sdk-deep` 4423576 / 1553776 / 24 · `confirm-deep` 9978800 / 3726528 / 26 |

Any other outcome means your change moved something. Counts on a violated run vary with the worker
count, so compare only the invariant and the shortest trace there.

Read every result with the `/statechart` skill when it is installed: it retells
an invariant violation as its shortest path in plain words, and charts the state
machine when the check passes. Without it, read the `shortest trace:` line the runner
prints (action names, in order) together with `--trace`, and translate each action
back to the code it cites in the `.tla` file.

## 3. What each property promises

| # | Model invariant | Promise (plain) | Harm it prevents |
| --- | --- | --- | --- |
| P1 | `NoUnsafeRedispatch` | A POST or PATCH goes on the wire at most once per call. A PUT or DELETE goes at most once unless the caller opted in (`retryMutationMethods`, or `retryPolicy.retryableMethods`). An `Idempotency-Key` header changes nothing. | Duplicate time entries, invoices or expenses from a blind retry after a lost response. |
| P1b | `RetryBudget` | No call sends more than (1 + generated `maxRetries`) × (1 + `retryPolicy.maxRetries`) requests, even with both loops nested. | Retry storms that amplify rate limiting. |
| P2 | `AuthStaysOnTrustedOrigin` | `X-Api-Key` / `X-Addon-Token` only reach the validated origin: an allowlisted Clockify or loopback host, or a host the caller explicitly trusted. They never reach a redirect target. | Credential theft through a redirect or a hostile host. |
| P3 | `NoDispatchAfterAbort` | Once the caller's AbortSignal or the per-attempt timeout fires, no layer sends another request for that attempt. That includes a composed retry loop the generated loop already abandoned. | A cancelled write still lands. |
| P3b | `AbortCancelsPassthroughBody` | Once the caller aborts, a `client.fetch()` Response whose body is still being read is tied to an aborted signal, so the read is cancelled (A8). This holds with `timeoutInSeconds` set too, after `dispatchTemplate`'s `finally` has cleared the timer and removed the caller listener. | A stalled `response.text()` hangs forever after the caller cancels it, holding the connection. |
| P4 | `ReplayIsComplete` | Every request on the wire is a fresh clone of an unconsumed template. A body that cannot be replayed fails before anything is sent. | A retry that sends an empty or partial body, or fails after a partial attempt. |
| P5 | `WriteOutcomeSound` | `classifyWriteOutcome` never says `"definitely-failed"` about a write the server applied during this call, whether it gets the thrown error, a promoted error, or a mapped add-on restriction. This holds with write retries opted in too. | Callers "retry freely" on a write that already happened. |
| P5b | `ErrorBodyKeepsStatus` | A failed final HTTP error body read preserves the received status class. | Losing status-specific recovery after receiving headers. |
| P6 | `BlockedRedirectIsTerminal` | Nothing is re-sent after a blocked redirect, including when `timeoutInSeconds` fires while an `onError` hook runs after the 3xx. | A deliberate security stop gets retried as if it were transient. |
| P7 | `CleanNoteIsTruthful` | A failed composition says "Nothing partial was left behind." only if this run truly left nothing in the workspace. Possibly-committed step failures included. | An orphaned client or project, plus duplicates when the agent retries. |
| P7b | `OkReceiptIsTruthful` | A composition that ends `ok` flags every best-effort step whose failure may have been applied with a `possibly_committed` warning (not only `step_failed`), so every entity the run may have written is listed as created or flagged. `create_work_package` forwards those warnings in its success receipt. | An agent reads "tag failed" as "no tag exists", retries, and creates a duplicate, or never cleans up the one that was created. |
| P7c | `StepFailureSettles` | A step failure never escapes `runComposition`, even when a caller's `classifyFailure` throws (that counts as `"possibly-committed"`). Every run settles as `ok` or `failed`. | A throwing classifier skips the rollback of every completed step and returns no receipt, leaving orphans nobody is told about. |
| P8 | `NeverUndoReused` | Rollback only deletes entities this run created, never a reused one. | Deleting the user's existing project or client. |
| P9 | `SingleUse` | However requests race across replicas, one `confirm_token` causes at most one Clockify dispatch. | A double delete, invoice or payment. |
| P10 | `DispatchMatchesIssue` | A dispatch happens only for the principal, OAuth client, tool call (tool, risk, args), credential revision and workspace the token was issued under. | Executing a different action than the one previewed. |
| P10b | `CrossWorkspaceIsolation` | A token never dispatches into a workspace other than the one it was issued in, even after `setCredential` moves the principal's credential to another workspace. Two independent guards hold this: the revision check plus the rotation `DELETE`, and the `workspace_id` check in `verifyConsumedRow`. The mutant suite shows each guard alone keeps it (`layer-*` runs) and removing both breaks it. | A preview approved in one workspace executes in another. |
| P11 | `WrongCallBurnsToken` | If the owner presents the token with mismatched arguments or tool, the token is burned with zero dispatches, and a later replay with the original arguments fails too. | Probing tokens with altered arguments until one goes through. |
| P12 | `CrossPrincipalIsolation` | Only the owning principal and OAuth client can consume or burn a token. The only other removals are expiry sweeps and the owner's own admin operations. | Another user hijacking or destroying your pending confirmation. |
| P13 | `ExpiryRespected` | A token is never honoured after `expires_at`. | A stale preview is executed. |
| P14 | `QuotaBound` | A principal never holds more than `MAX_ACTIVE_PREVIEWS` unexpired previews, even with concurrent `issue()` calls on different replicas. | One principal exhausting storage. |
| P15 | `LateArrivalsRejected` | A request that arrives after the drain began is never admitted. Three lifecycle reads guard it. Removing all three breaks it; each `layer-*` run removes one and it still holds. | New work starting during shutdown. |
| P16 | `PoolEndsLast` | The PostgreSQL pool starts ending only after the listener and the MCP handler are closed. | DB errors for requests still being accepted. |
| P17 | `NoAdmissionAfterDrain` | Once `setReady(false)` has run, no request becomes admitted. | Writes starting during shutdown. |
| P18 | `AdmittedRequestsDrain` | Every admitted request finishes before its connection is torn down, unless the 25 s hard deadline fired. | Admitted writes cut mid-flight, leaving an unknown outcome. |
| P19 | `PoolOutlivesAdmitted` | The pool is never ended while an admitted request may still need it. | "Cannot use a pool after calling end on the pool" in live requests. |

`TypeOK` (SDK model) is a typing sanity check on the model's own variables, not a promise about the code,
so it has no mutant. Every property holds on the current code. Each has a mutant or a `revert-*` run
that breaks it.

## 4. Findings

None is open at `87bac01e`. The five findings recorded at `305c0fd7` are fixed. Each fix is folded
into its model, and the code before the fix survives as a `REVERT_*` constant. Its `revert-*` run in
`--mutants` must keep failing the property. If one passes, a fix stopped mattering in the model, so
investigate it.

| Finding | Property | Fixed in | Current code (model) | Regression runs |
| --- | --- | --- | --- | --- |
| F1: a blocked redirect was retried | P6 | `1c628266` | `executeRequest` rethrows `RedirectNotAllowedError` before the retry branch (`request.ts:360`). `request()` surfaces it unwrapped (121). composed-fetch latches it on the attempt Request before awaiting `onError` (`composed-fetch.ts:484/596`), and `dispatchTemplate` rethrows the latched error when the timeout won (`request.ts:438-439`). This closes the old `fix-F1-residual` gap. | `revert-F1`, `revert-F1-residual` |
| F2: `classifyWriteOutcome` was unsound after a write retry | P5 | `1c628266` | Both loops set `ambiguous` when they re-send a write and latch `AMBIGUOUS_WRITE` on the final Response or error. `classifyWriteOutcome` reads it first, and `promoteApiError` copies it. | `revert-F2`, `mut-no-gen-ambiguous`, `mut-no-composed-ambiguous`, `mut-promote-drops-latch` |
| F3: a false clean note after a possibly-committed create | P7 | `6a60b553` | A step throw is judged with `classifyFailure ?? classifyWriteOutcome`. Anything but `"definitely-failed"` becomes a `possibly_committed` rollback warning (`compose.ts:187-194, 209`). `create_work_package` marks each create as sent before calling it (`createTracker`). | `revert-F3` |
| F4: admission after the drain began | P17 | `d6c0d67a` | `currentReadiness` re-reads `isReady()` after `await readiness()` (`http.ts:162`). | `revert-F4` |
| F5: the drain cut admitted requests and ended the pool under them | P18, P19 | `561b9691` | `closeServer` waits for `handlers.idle()` and then for `server.close`. Each wait races its own 25 s timer, and `closeAllConnections()` runs only after them (`http-main.ts:712-732`). The handler wait matters when a peer disconnects mid-request: `server.close` no longer waits for that socket, but the handler still runs. | `revert-F5-cut`, `revert-F5-pool`, `mut-no-handler-wait` |

SDK-1 extends P5 to a matching 401 remapped by `mapAddonTokenRestriction`.
The mapping shares the latch-copy helper with promotion. `revert-sdk-1` drops
the latch only on that path. SDK-9 adds the failed typed error-body read in
`GErrorBodyReadFailed`. With a live attempt signal it retains the HTTP class,
while `GAbandonOnSignal` still handles cancellation. `revert-sdk-9` surfaces the
old bare read failure and violates P5b. Header values and cause identity are
asserted by `wrapper/tests/typed-http.test.ts`. For the prior-scope control,
copy `sdk-full.cfg`, set `GErrorBodyReadFailed = FALSE` in its TLC constants,
and omit `ErrorBodyKeepsStatus` from its invariants. This reproduces the
pre-change run exactly (2,813,484 generated, 988,192 distinct, depth 24).
The extended run reaches 994,388 distinct states at the same depth.

`1edf8485` (not a recorded finding) hardened `runComposition` on two more paths. Both are in the model, and a
mutant breaks each one. A best-effort step whose failure is not `"definitely-failed"` now also pushes its
`possibly_committed` warning into `warnings` (`compose.ts:199`), so an `ok` run carries it (P7b,
`mut-ok-drops-possibly-committed`). A throwing `classifyFailure` is judged `"possibly-committed"` instead of
escaping before rollback (`classifyStepFailure`, `compose.ts:119-125`; P7c, `mut-classifier-throw-escapes`).
Each mutant is the code before `1edf8485`.

`fbfa7d55` (not a recorded finding) changed the timed attempt in `dispatchTemplate` from
`signal: controller.signal` to `signal: AbortSignal.any([template.signal, controller.signal])` (`request.ts:424`).
While the attempt runs nothing changes: `onAbort` aborts the controller in the same synchronous section.
After `dispatchTemplate` returns a `client.fetch()` Response, its `finally` has cleared the timer and
removed `onAbort` (`request.ts:442-445`), so before the fix a caller abort could no longer cancel the body
read. The model now carries that read (`bodyRead`, `BodyReadDone`, `BodyReadCancelled`; P3b), and
`mut-body-signal-detached` is the code before `fbfa7d55`. It is caught only with `timeoutInSeconds`
set; without it the attempt is a clone of the template and follows the caller signal.
On the current code P3b holds by construction (`BodySigAborted` includes `userAborted`), so its PASS adds
no interleaving evidence. What guards a regression is the `AbortSignal.any` anchor in `formal/verify.mjs`
(reverting the line is exit 4 `DRIFT`), the mutant, and `wrapper/tests/passthrough-body-abort.test.ts` behind A8.

When a new finding is confirmed, add a finding run (`expect: { finding, invariant }`) and a `FINDINGS`
entry. The suite then exits 2 until it is fixed. When a fix lands, re-derive the touched model actions
so they describe the new code, keep the old behaviour behind a `REVERT_*` constant, update the anchor
in `formal/verify.mjs`, turn the finding run into a `revert-*` mutant, and remove the `FINDINGS` entry.
Never change a property to make a finding go away.

## 5. Bounds and assumptions

- **SDK model:** one logical call. Generated `maxRetries` ∈ {0,1} and `retryPolicy.maxRetries` ∈ {0,1}, with both loops nested (up to 4 dispatches). Methods GET/DELETE/POST: PUT takes exactly DELETE's branches and PATCH exactly POST's, and `--deep` runs all five. Covers `request()` and the passthrough path, three host classes, redirect modes manual/error/follow, a disturbed body, timeout on or off, and abort at every await, including the one body read the caller makes after `client.fetch()` returns (`PassthroughBodyRead = TRUE` in every run; `FALSE` reproduces the `3d7c6bf2` state space, the control run in section 7). The two latches are per G attempt (`cBlocked`) and per loop instance (`gAmbig`, `cAmbig`).
- **Composition model:** the four-step `create_work_package` shape, every step outcome, and every undo succeeding or failing. Generic steps without an undo are included. A `classifyFailure` that throws is judged `"possibly-committed"` by `classifyStepFailure` (`compose.ts:119-125`), so it is one more way to reach the model's `failAmbiguous` outcome, not a separate one. Only `mut-classifier-throw-escapes` lets it escape.
- **Confirmation model:** `confirm-race` has 3 concurrent requests in any role (leaked tokens included), 2 principals, 1 OAuth client, 2 scopes, quota 1, a TTL of 1 tick and the clock running 0..2. `confirm-clients` has 1 principal with 2 OAuth clients. `confirm-admin` has 2 requests plus one rotate, revoke or disable, and a rotation may move the credential to either of 2 workspaces. `--deep` runs 3 requests plus admin. Principals and scopes use symmetry reduction.
- **Drain model:** 3 requests, one SIGTERM, the handler-drain wait, the connection-close wait, and the 25 s deadline. With `ConnectionChurn` (on in `drain-current`), a peer may disconnect mid-request, and a request may arrive at any time while `closeServer` waits. The `REVERT_*` control runs with it off, to match the `305c0fd7` baseline.
- **Assumptions:**
  - A1: the platform fetch rejects an already-aborted signal without sending. `runSingleAttempt` has no check of its own; the `mut-platform-abort` run shows the dependence.
  - A2: a 4xx means that attempt did not apply, and an unapplied write never answers 2xx.
  - A3: a keep-alive connection may carry a new request while `closeServer` waits. Idle kept-alive sockets are not tracked, so with `ConnectionChurn` an arrival is possible at any time during the drain (over-approximated).
  - A4: PostgreSQL runs at READ COMMITTED (bare `BEGIN`). A DELETE that waits on another DELETE's row lock then sees the row gone.
  - A5: JS code between two awaits is atomic, and the SIGTERM microtask runs before any I/O callback.
  - A6: every shutdown that can find an admitted handler goes through `beginBoundedShutdown`. That function arms the `process.exit(1)` `SHUTDOWN_DEADLINE_MS` timer synchronously, before the drain microtask arms `closeServer`'s own 25 s timer. Node fires equal-duration timers in arming order, and the exit is synchronous, so `closeServer`'s local deadline branch never force-closes admitted work. The startup-failure `shutdown()` (`http-main.ts:416`) has no exit timer, but it cannot have admitted handlers, because `setReady(true)` is the last await-free step of startup. A Clockify call may outlast the 25 s deadline. `mut-local-deadline-first` shows the dependence.
  - A7: in JSON response mode, the Node adapter (`toNodeHandler` from `@modelcontextprotocol/node`) awaits the whole Fetch handler, tool call included, before it writes and settles. So a handler counted by `handlers.enter()` is running until its request is finished.
  - A8: when a Request's signal aborts, the platform fetch errors the Response body stream, so a pending read rejects and none completes afterwards. A Request built from another one follows its signal: composed-fetch passes the attempt Request on (`runSingleAttempt` dispatches `input`; `buildRequestTemplate` copies `signal: input.signal`, `composed-fetch.ts:697-712`), and the boundary forwards `input` unchanged. `wrapper/tests/passthrough-body-abort.test.ts` checks the end-to-end behaviour against a real fetch.

## 6. What is NOT covered

- The local stdio `ConfirmationTokenStore`. It is a synchronous `Map` in one process, so it is atomic by construction.
- AES-GCM sealing, the `integrity_failed` path, token entropy and hashing.
- Concrete URL, host and header parsing. Hosts are three abstract classes here; `wrapper/tests/authenticated-host-equality.test.ts` guards allowlist equality. This includes the boundary's `requestLikeUrl` and the construction-time `rejectBaseUrlQuery`.
- Retry delays, jitter and Retry-After math. Hook side effects beyond being an await. Metrics.
- Pagination, bulk, webhooks, OAuth/JWT verification (issuer normalization), scope authorization, and the concurrency caps (`activeRequests`, `activeMcpRequests`, `maxSubscriptions: 0`).
- PostgreSQL connection failures. A mid-transaction backend error poisons the connection (`mcp/src/remote/postgres.ts`), and a failed statement is not modelled. A4 treats each statement as atomic and successful.
- Clockify server behaviour beyond A2. Liveness: only safety is checked. The drain's two waits are not proven to finish before the deadline.
- Startup before `setReady(true)`. `HttpDrain.tla` starts from a ready service, so the startup stages and the `interruptedStage` that `shutdown()` carries into `draining` and `stopped` (`http-main.ts:161-162, 195, 211`) are not modelled. Neither is the `failure` label a SIGTERM during startup reports (`http-main.ts:400-413`). The post-await `shutdownWasRequested()` guards (`http-main.ts:378, 389`) are not modelled either.
- The stable error codes from `classifyClockifyError` / `getStableErrorCode`, including the 401/403 `"Wrong subscription plan"` → `feature_unavailable` match (`errors.ts:472-477, 577-581`) and the classifications added before `87bac01e` (`stableCodeForClockifyError`, `errors.ts:487-508`, and the helpers at 555-567: `manual_time_tracking_disabled`, `entry_locked`, rates/export/plan-quota `feature_unavailable` for body codes 4000/4033/40999, archive-first policy/category deletes as `active_resource_delete_blocked`). None of them feeds `promoteApiError` or `classifyWriteOutcome`, so P5 does not depend on them.
- The content of the receipts beyond warning presence: messages, `step_failed` text, and the order of `rollbackWarnings`. The MCP error envelope's optional `status` / `serverCode` (`httpErrorFields`, `mcp/src/result.ts`) are not modelled; they are read-only projections of the error and change no guarded-tool step.
- MCP capability advertisement: the remote server's `listChanged: false` (`http-mcp-post.ts:139-141`) and the SEP-2549 cache hints in `server.ts` change no admission or drain step.
- Passthrough body reads beyond one await: the model has one read that either completes or is cancelled. Chunk-by-chunk streaming and a caller's own `response.body.cancel()` are not modelled; under A8 a pending read is one event that completes or is cancelled.
- A pass covers the models within these bounds, not the whole system.

**Known residual (not a P5 violation): passthrough after a generated-loop write retry.**
Passthrough (`client.fetch()`, `makePassthroughRequest`) returns every HTTP status as a `Response`,
so P5 (a promise about `classifyWriteOutcome`) does not apply to it. `classifyWriteOutcome(response)`
is `"unknown"`, or `"possibly-committed"` when the composed loop latched that Response, and never
`"definitely-failed"`. However, the generated loop's `ambiguous` flag reaches only thrown errors
(`remember` in the consume catch), never a returned Response. So a passthrough DELETE with
`retryMutationMethods: true` whose first attempt applied and got a 5xx returns a bare 404 on the
retry, with no ambiguity marker. The F2 fix proposed at `305c0fd7` ("dispatched more than once")
would have covered that case; the landed one does not. It is outside the property, so the model
exempts it (`Classify` maps a passthrough HTTP result to `"none"`).

## 7. Real bug or model drift?

When a run is `UNEXPECTED`:

1. Get the trace with `node formal/verify.mjs --only <id> --trace`, and read it with `/statechart` if available.
2. Map each action name to the code lines its comment cites, then tell the story in the code's own words ("executeRequest catch saw…").
3. Check the model, not just the code. Is each step truly one synchronous section, or one SQL statement, in the code? Does the trace rely on a choice the code cannot make, or that breaks an assumption A1–A8? The SDK model once let a single attempt be both applied and answered 4xx, which breaks A2: that is model drift, and the fix belongs in the model.
4. Reproduce outside the model before calling it a product bug. Write a scratch script, outside the repo, against the real code:
   - SDK: `createClockifyClient({ apiKey: "k", fetch: fakeFetch })` with a fake fetch that returns the trace's statuses.
   - `runComposition` with step closures.
   - The MCP handler: `createClockifyMcpHttpHandler` with a stub verifier, stub `resolveContext` and a controllable `readiness`.
   - `PostgresConfirmationStore` (no PostgreSQL needed): construct it over a fake `pool` whose
     `query`/`connect` apply each SQL statement atomically to an in-memory table and log it. Run
     two calls with `Promise.all` and order them with a gate promise so the trace's interleaving
     happens. This assumes A4 (each statement is atomic, a plain `SELECT` takes no lock), and the
     report must say so. Run the TypeScript source directly with the repo's `tsx`.

   If you import `wrapper/dist` or `mcp/dist`, build first and check the build is newer than the source.
   Importing `wrapper/*.ts` through `tsx` needs `wrapper/generated/version.js` (from
   `scripts/generate-package-versions.mjs`). Without it, import `wrapper/dist/esm/*.js` instead.
5. A real bug stays a finding. Add a finding run, report it with the counterexample in code terms, and leave product code alone unless asked. Never weaken a property or a bound to get a pass.

When the runner exits 4 (`DRIFT`) or prints `NOTE`, the code changed under the model:

1. Read the diff of the covered functions.
2. Update the model actions so they describe the new code, and the matching `ANCHORS` fragments.
   Keep one action per await or per SQL statement (section 7 step 3). If the new code replaces a
   step that existing mutants are built on, keep the old step behind a `REVERT_*` constant
   (default `FALSE` = the new code), and set it `TRUE` in those runs. Check that, with every
   `REVERT_*` `TRUE` and the old invariant set, the model reproduces the old baseline state
   counts exactly. That is your control that the re-derivation changed only what the code changed.
   It is how the `490bbc47` sync was checked: `sdk-full` 3101984 / 1083312 / 24, `drain-current`
   (with `ConnectionChurn = FALSE`) 102917 / 44774 / 29, and `compose-*` 379 / 250 and 1087 / 726, all equal to the `305c0fd7` baseline.
   The `3d7c6bf2` sync (ok-path `possibly_committed`, `1edf8485`) was checked the same way: `compose-ambiguous` with
   `MUT_OkDropsPossiblyCommitted = TRUE` and only P7/P8 gives 1087 / 726 / 7, and `compose-current` with only P7/P8 gives
   379 / 250 / 7. Both equal the `490bbc47` baseline.
   The `87bac01e` sync (passthrough body read, `fbfa7d55`) was checked the same way: `sdk-full` with
   `PassthroughBodyRead = FALSE` and the old invariant set (no `AbortCancelsPassthroughBody`) gives 2752364 / 953848 / 24,
   equal to the `3d7c6bf2` baseline. `mut-body-signal-detached` with `TimeoutChoices = {FALSE}` passes (162244 / 87412 / 23),
   as the code says: without `timeoutInSeconds` the attempt already follows the caller signal.
3. Rerun the default and `--mutants` suites, then follow the `UNEXPECTED` steps above for any new violation.
4. Pin a repeated line inside a contiguous multi-line fragment (the runner normalizes whitespace),
   never as a bare repeated fragment. A bare one lets the search match the other copy.

**Reviewing a change versus recording an old bug.** Known-finding runs are for bugs
that already exist at the sync commit. A violation that a pending change *introduces* is a regression.
Do not drop the broken invariant from a current-code config, and do not add a known-finding run for it.
Either would bring the exit code back to 2 and hide the regression. Leave the current-code runs
expecting a pass, so the suite exits 1, and report the change as unsafe with the counterexample.
Add a finding run only when the user decides to keep the behaviour and track it as an open finding.

A deliberate change of behaviour can change which properties hold. Say so in the PR, and keep the property and its harm statement unless the promise itself changed.

## 8. Moving the sync commit

Only after you have confirmed, at the new commit, that every row of the coverage
table still matches its model actions:

1. `node formal/verify.mjs` gives the expected exit code with no `DRIFT`.
2. `node formal/verify.mjs --mutants` exits 0.
3. Replace `87bac01e` with the new commit in this file and in `SYNC_COMMIT` in `formal/verify.mjs`, in the same commit.
4. Record any finding that was opened or closed in section 4.

For bringing a stale verification back in line, use `/maintain-formal-verification-skill`.
