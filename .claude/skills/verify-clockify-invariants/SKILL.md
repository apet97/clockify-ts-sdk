---
name: verify-clockify-invariants
description: "Model-check the clockify-ts-sdk state machines with TLA+/TLC: SDK retry/redirect/abort/write-outcome lifecycle (wrapper/src/core/request.ts, wrapper/composed-fetch.ts, authenticated-boundary-fetch.ts, classifyWriteOutcome, runComposition) and the remote MCP confirm_token store and SIGTERM drain (mcp/src/remote/confirmations.ts, result.ts guarded tools, credentials.ts, http.ts, http-main.ts). Use before merging any change to those files, when a retry/auth-header/abort/confirmation/shutdown bug is suspected, or to re-check findings F1-F5."
---

# Verify Clockify invariants

Four TLA+ models in `formal/` check every interleaving, within stated bounds,
of the code paths where a race or ordering bug costs users the most: duplicated
or lost writes, leaked credentials, double-spent confirmation tokens, and
requests cut off during a deploy. One command runs them all in about 20 seconds.

Sync commit: **`305c0fd7`**. At that commit the models were confirmed to describe the
code in the coverage table below. Move it forward only after you have checked that
every covered function still matches its model actions (see "Moving the sync commit").

## 1. Does my change touch verified code?

```sh
git diff --name-only 305c0fd7 -- wrapper/src/core/request.ts scripts/sdk-codegen/emitter.mjs \
  wrapper/composed-fetch.ts wrapper/internal/authenticated-boundary-fetch.ts \
  wrapper/internal/redirect-not-allowed-error.ts wrapper/create-client.ts wrapper/errors.ts \
  wrapper/compose.ts mcp/src/tools/workflows/resolve.ts mcp/src/remote/confirmations.ts \
  mcp/src/remote/sql.ts mcp/src/remote/credentials.ts mcp/src/remote/context.ts \
  mcp/src/orchestration/confirmation.ts mcp/src/result.ts mcp/src/http.ts \
  mcp/src/http-mcp-post.ts mcp/src/http-node.ts mcp/src/http-main.ts mcp/migrations/001_remote.sql
```

Any output means: run the check (section 2), and review the matching rows of the
coverage table even if it passes. The runner prints the same list as `NOTE:`.

### Coverage record (confirmed at `305c0fd7`)

| Code (file: functions) | Model: actions | Properties |
| --- | --- | --- |
| `wrapper/src/core/request.ts`: `request`, `makePassthroughRequest`, `executeRequest`, `dispatchTemplate`, `abortable`, `abortableDelay`, `validatedBaseUrl` (emitted by `scripts/sdk-codegen/emitter.mjs`) | `formal/sdk/SdkRequestLifecycle.tla`: `GStart`, `GAbandonOnSignal`, `GOnCRejected`, `GOnCResolved`, `GConsumeDone`, `GSleep*`, `TimerFires`, `GenMayRetry`, `WrapCause` | P1–P6 |
| `wrapper/composed-fetch.ts`: `composedFetch`, `runSingleAttempt`, `runWithRetries`, `executeRetryableAttempt`, `classifyErrorAttempt`, `classifyResponseAttempt`, `assertNotRedirect`, `mergeRetryPolicy`, `abortable`, `sleep` | same model: `CDispatch`, `CRespond`, `CInflightAborted`, `CPost`, `CSleep`, `ComposedRetryable` | P1–P6 |
| `wrapper/internal/authenticated-boundary-fetch.ts`: `authenticatedBoundaryFetch`, `validateClockifyBaseUrl`; `wrapper/create-client.ts`: `createClockifyClient` wiring (lines 416-474) | same model: `HostRejected`, `PassthroughRejectsFollow`, `CDispatch` | P2 |
| `wrapper/errors.ts`: `classifyWriteOutcome`, `promoteApiError` | same model: `Classify` | P5 |
| `wrapper/compose.ts`: `runComposition`, `rollback`, `leftBehindNote`; `mcp/src/tools/workflows/resolve.ts`: `create_work_package` steps | `formal/sdk/WorkPackageComposition.tla`: `RunStep`, `UndoStep`, `FinishFailed`, `McpWorkPackageSteps` | P7–P8 |
| `mcp/src/remote/confirmations.ts`: `issue`, `consume`, `verifyConsumedRow`, `pruneExpiredConfirmations`; `mcp/src/remote/sql.ts`: `withTransaction`; `mcp/src/result.ts`: `defineGuardedTool` preview/commit; `mcp/src/remote/context.ts`: binding; `mcp/src/remote/credentials.ts`: `load`, `setCredential`, `revokeCredential`, `disablePrincipal` | `formal/mcp/RemoteConfirmation.tla`: `Load`, `IssuePrune`, `IssueLock`, `IssueCred`, `IssueQuota`, `IssueCommit`, `ConsumeDelete`, `Execute`, `Sweep`, `AdminLock`, `AdminCommit` | P9–P14 |
| `mcp/src/http-main.ts`: `shutdown`, `beginBoundedShutdown`, `closeServer`; `mcp/src/http.ts`: `createClockifyMcpHttpHandler` (`currentReadiness`, `setReady`, `close`), `dispatchHttpRequest`, `cachedReadiness`; `mcp/src/http-mcp-post.ts`: `handle`, `serveAdmittedMcpPost` | `formal/mcp/HttpDrain.tla`: `Arrive`, `AuthDone`, `ProbeDone`, `DbStep`, `Work`, `Sigterm`, `CloseResolved`, `CloseFallback`, `ServiceClose`, `PoolEnd`, `Deadline` | P15–P19 |

Every action in the `.tla` files cites the file and lines it stands for. The
`ANCHORS` list in `formal/verify.mjs` pins the exact code fragments each action
encodes; if one disappears the runner reports `DRIFT` and exits 4.

## 2. Run the check

```sh
node formal/verify.mjs              # current-code suite, ~20 s
node formal/verify.mjs --mutants    # every property fails on a broken variant; proposed fixes pass, ~25 s
node formal/verify.mjs --deep       # larger bounds (all five HTTP methods; 3 requests + admin), minutes
node formal/verify.mjs --only ID    # one run; `--list` shows ids
node formal/verify.mjs --trace      # also print TLC's full counterexample for each violation
```

Toolchain: Java 11+ and `tla2tools.jar` **v1.7.4** (TLC 2.19, sha256
`936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88`) at
`~/.cache/tla2tools/v1.7.4/tla2tools.jar`, or set `TLA2TOOLS_JAR`. If it is missing
the runner exits 3 and prints the install command:
`mkdir -p ~/.cache/tla2tools/v1.7.4 && curl -fsSL -o ~/.cache/tla2tools/v1.7.4/tla2tools.jar https://github.com/tlaplus/tlaplus/releases/download/v1.7.4/tla2tools.jar`.
The runner copies each spec and config into a temp directory, so it writes nothing in the repo.

Exit codes: `0` all clear and no open finding · `2` only the known findings
F1–F5 reproduced (**the expected result at the sync commit**) · `1` something
unexpected (new violation, a known finding stopped reproducing, an uncaught mutant,
a deadlock, a parse error) · `4` anchor drift (a pinned code fragment is gone) · `3` toolchain missing.

Exit 4 is not the section 7 verdict "model drift". It only means the code moved under the model. With
exit 4, the PASS lines checked the model of the **old** code and say nothing about the new code. The `NOTE`
(covered files differ from the sync commit) never changes the exit code, so an `--only` run can say
`exit 0` while a `NOTE` is showing. Treat a `NOTE` as "re-check the models" either way. A run that
says `TLC did not complete` without a violation is usually the machine, not the model: rerun it with
`--only ID` and check free disk space before you investigate.

Baseline at `305c0fd7`: `node formal/verify.mjs` exits 2. The PASS runs are `sdk-full`,
`sdk-default-writes`, `compose-current`, `compose-ambiguous`, `confirm-race`,
`confirm-admin`, `confirm-clients` and `drain-current`. The FINDING runs are `sdk-F1`, `sdk-F2`,
`compose-F3`, `drain-F4`, `drain-F5-cut` and `drain-F5-pool`. `--mutants` exits 0. Any other outcome
means your change moved something.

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
| P4 | `ReplayIsComplete` | Every request on the wire is a fresh clone of an unconsumed template. A body that cannot be replayed fails before anything is sent. | A retry that sends an empty or partial body, or fails after a partial attempt. |
| P5 | `WriteOutcomeSound` | `classifyWriteOutcome` never says `"definitely-failed"` about a write the server applied during this call. | Callers "retry freely" on a write that already happened. **Holds by default; violated with write retries opted in (F2).** |
| P6 | `BlockedRedirectIsTerminal` | Nothing is re-sent after a blocked redirect. | A deliberate security stop gets retried as if it were transient. **Violated (F1).** |
| P7 | `CleanNoteIsTruthful` | A failed composition says "Nothing partial was left behind." only if this run truly left nothing in the workspace. | An orphaned client or project, plus duplicates when the agent retries. **Holds for definite (4xx) failures; violated for possibly-committed ones (F3).** |
| P8 | `NeverUndoReused` | Rollback only deletes entities this run created, never a reused one. | Deleting the user's existing project or client. |
| P9 | `SingleUse` | However requests race across replicas, one `confirm_token` causes at most one Clockify dispatch. | A double delete, invoice or payment. |
| P10 | `DispatchMatchesIssue` | A dispatch happens only for the principal, OAuth client, tool call (tool, risk, args), credential revision and workspace the token was issued under. | Executing a different action than the one previewed. |
| P10b | `CrossWorkspaceIsolation` | A token never dispatches into a workspace other than the one it was issued in, even after `setCredential` moves the principal's credential to another workspace. Two independent guards hold this: the revision check plus the rotation `DELETE`, and the `workspace_id` check in `verifyConsumedRow`. The mutant suite shows each guard alone keeps it (`layer-*` runs) and removing both breaks it. | A preview approved in one workspace executes in another. |
| P11 | `WrongCallBurnsToken` | If the owner presents the token with mismatched arguments or tool, the token is burned with zero dispatches, and a later replay with the original arguments fails too. | Probing tokens with altered arguments until one goes through. |
| P12 | `CrossPrincipalIsolation` | Only the owning principal and OAuth client can consume or burn a token. The only other removals are expiry sweeps and the owner's own admin operations. | Another user hijacking or destroying your pending confirmation. |
| P13 | `ExpiryRespected` | A token is never honoured after `expires_at`. | A stale preview is executed. |
| P14 | `QuotaBound` | A principal never holds more than `MAX_ACTIVE_PREVIEWS` unexpired previews, even with concurrent `issue()` calls on different replicas. | One principal exhausting storage. |
| P15 | `LateArrivalsRejected` | A request that arrives after the drain began is never admitted. | New work starting during shutdown. |
| P16 | `PoolEndsLast` | The PostgreSQL pool starts ending only after the listener and the MCP handler are closed. | DB errors for requests still being accepted. |
| P17 | `NoAdmissionAfterDrain` | Once `setReady(false)` has run, no request becomes admitted. | Writes starting during shutdown. **Violated (F4).** |
| P18 | `AdmittedRequestsDrain` | Every admitted request finishes before its connection is torn down, unless the 25 s hard deadline fired. | Admitted writes cut mid-flight, leaving an unknown outcome. **Violated (F5).** |
| P19 | `PoolOutlivesAdmitted` | The pool is never ended while an admitted request may still need it. | "Cannot use a pool after calling end on the pool" in live requests. **Violated (F5).** |

`TypeOK` (SDK model) is a typing sanity check on the model's own variables, not a promise about the code,
so it has no mutant. P6, P17, P18 and P19 fail on the current code. Their known-finding runs are the
failing variant, and the `fix-*` runs show the proposed fix makes them hold.

## 4. Open findings at `305c0fd7` (product code NOT changed)

Each one is a known-finding run (`sdk-F1` … `drain-F5-pool`). F1–F4 were also reproduced
against the real code with scratch scripts. F5 is confirmed by the model plus a code reading,
and was not reproduced at runtime (that needs PostgreSQL and a real listener).

- **F1: a blocked redirect is retried** (`wrapper/src/core/request.ts:312-318`, `executeRequest` catch; emitted by `scripts/sdk-codegen/emitter.mjs`).
  1. A default client (`maxRetries` 2, no `retryPolicy`) sends a GET.
  2. The response is a 302. `assertNotRedirect` (`composed-fetch.ts:384`) throws `RedirectNotAllowedError`.
  3. The generated catch checks only for a timeout or an AbortError, so the call sleeps and sends the GET again, twice.

  Runtime: 3 dispatches, about 3 s of backoff, then a status-less `ClockifyApiError`. The auth header goes only to the same trusted origin, so nothing leaks. But the security stop is retried, and an opted-in PUT/DELETE answered with a 3xx is re-sent. Fix: rethrow `RedirectNotAllowedError` before the retry branch (`fix-F1` passes). `fix-F1-residual` shows the fix alone still re-sends when `timeoutInSeconds` fires while an async `onError` hook runs after the 3xx.
- **F2: `classifyWriteOutcome` is unsound after a write retry** (`wrapper/errors.ts:411-420`).
  1. A DELETE is sent with `retryMutationMethods: true`, or with `retryPolicy.retryableMethods` including DELETE.
  2. Attempt 0 is applied, but the response is lost (502, connection reset or timeout).
  3. The loop retries. Attempt 1 gets a 404, and `classifyWriteOutcome(err)` returns `"definitely-failed"`.

  Runtime reproduced through both retry layers. Fix: record on the thrown error that an earlier attempt had an ambiguous outcome, and classify that as `"possibly-committed"` (`fix-F2` passes).
- **F3: a false clean note after a possibly-committed create** (`wrapper/compose.ts:141-158`, `mcp/src/tools/workflows/resolve.ts:322-339`).
  1. In `create_work_package`, the best-effort client create times out after Clockify created the client. It becomes a `step_failed` warning.
  2. The required project step then gets a 400. Rollback has nothing registered, so the error ends "Nothing partial was left behind." while the client exists.

  The same happens when a required step's own create times out after applying. Runtime reproduced with the real `runComposition`. Fix: when a step throws and `classifyWriteOutcome(err) !== "definitely-failed"`, add a rollback warning for that step (`fix-F3` passes).
- **F4: admission after the drain began** (`mcp/src/http.ts:153-155` `currentReadiness`, called at `http-mcp-post.ts:252`).
  1. A request reads `lifecycleState === "ready"`, then awaits the readiness probe (a DB query whenever the 1 s cache is stale).
  2. SIGTERM runs `setReady(false)`.
  3. The probe resolves `true`. The request is admitted and runs its tool.

  Runtime reproduced: context resolution was reached after `setReady(false)`. Fix: re-read `lifecycleState` after the await (`fix-F4` passes).
- **F5: drain cuts admitted requests at 10 s and ends the pool under them** (`mcp/src/http-main.ts:169-179`, `closeServer` 661-676).
  1. An admitted request runs a slow Clockify call. The remote timeout defaults to 180 s (`mcp/src/remote/context.ts:14`).
  2. SIGTERM arrives. `closeServer`'s 10 s fallback runs `closeAllConnections()`, and toNodeHandler aborts the request signal, so an in-flight write ends up with an unknown outcome and its token is already burned.
  3. `service.close()` and `pool.end()` then run while the handler is still live, so any later DB statement fails.

  All of this happens before the 25 s `SHUTDOWN_DEADLINE_MS`. Fix: count admitted handlers, wait for them up to the deadline, and end the pool after the count reaches 0 (`fix-F5-*` pass).

When a fix lands: re-derive the touched model actions so they describe the new code
(usually folding the `FIX_*` constant's behaviour into the action), update the
anchor in `formal/verify.mjs`, and change that run's `expect` to `"pass"`.
Never change a property to make a finding go away.

## 5. Bounds and assumptions

- **SDK model:** one logical call. Generated `maxRetries` ∈ {0,1} and `retryPolicy.maxRetries` ∈ {0,1}, with both loops nested (up to 4 dispatches). Methods GET/DELETE/POST: PUT takes exactly DELETE's branches and PATCH exactly POST's, and `--deep` runs all five. Covers `request()` and the passthrough path, three host classes, redirect modes manual/error/follow, a disturbed body, timeout on or off, and abort at every await.
- **Composition model:** the four-step `create_work_package` shape, every step outcome, and every undo succeeding or failing. Generic steps without an undo are included.
- **Confirmation model:** `confirm-race` has 3 concurrent requests in any role (leaked tokens included), 2 principals, 1 OAuth client, 2 scopes, quota 1, a TTL of 1 tick and the clock running 0..2. `confirm-clients` has 1 principal with 2 OAuth clients. `confirm-admin` has 2 requests plus one rotate, revoke or disable, and a rotation may move the credential to either of 2 workspaces. `--deep` runs 3 requests plus admin. Principals and scopes use symmetry reduction.
- **Drain model:** 3 requests, one SIGTERM, the 10 s fallback, and the 25 s deadline.
- **Assumptions:**
  - A1: the platform fetch rejects an already-aborted signal without sending. `runSingleAttempt` has no check of its own; the `mut-platform-abort` run shows the dependence.
  - A2: a 4xx means that attempt did not apply, and an unapplied write never answers 2xx.
  - A3: a keep-alive connection may carry a new request while `server.close()` waits (over-approximated).
  - A4: PostgreSQL runs at READ COMMITTED (bare `BEGIN`). A DELETE that waits on another DELETE's row lock then sees the row gone.
  - A5: JS code between two awaits is atomic, and the SIGTERM microtask runs before any I/O callback.
  - A6: a Clockify call may outlast the 10 s and 25 s timers, and the 25 s deadline can fire only after the 10 s fallback.

## 6. What is NOT covered

- The local stdio `ConfirmationTokenStore`. It is a synchronous `Map` in one process, so it is atomic by construction.
- AES-GCM sealing, the `integrity_failed` path, token entropy and hashing.
- Concrete URL, host and header parsing. Hosts are three abstract classes here; `wrapper/tests/authenticated-host-equality.test.ts` guards allowlist equality.
- Retry delays, jitter and Retry-After math. Hook side effects beyond being an await. Metrics.
- Pagination, bulk, webhooks, OAuth/JWT verification, scope authorization, and the concurrency caps (`activeRequests`, `activeMcpRequests`).
- Clockify server behaviour beyond A2. Liveness: only safety is checked.
- A symbol named `ambiguousWrite` does not exist at `305c0fd7`. Write-outcome soundness is `classifyWriteOutcome` (P5) and the composition note (P7).
- A pass covers the models within these bounds, not the whole system.

## 7. Real bug or model drift?

When a run is `UNEXPECTED`:

1. Get the trace with `node formal/verify.mjs --only <id> --trace`, and read it with `/statechart` if available.
2. Map each action name to the code lines its comment cites, then tell the story in the code's own words ("executeRequest catch saw…").
3. Check the model, not just the code. Is each step truly one synchronous section, or one SQL statement, in the code? Does the trace rely on a choice the code cannot make, or that breaks an assumption A1–A6? The SDK model once let a single attempt be both applied and answered 4xx, which breaks A2: that is model drift, and the fix belongs in the model.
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
5. A real bug stays a finding. Add a finding run, report it with the counterexample in code terms, and leave product code alone unless asked. Never weaken a property or a bound to get a pass.

When the runner exits 4 (`DRIFT`) or prints `NOTE`, the code changed under the model:

1. Read the diff of the covered functions.
2. Update the model actions so they describe the new code, and the matching `ANCHORS` fragments.
   Keep one action per await or per SQL statement (section 7 step 3). If the new code replaces a
   step that existing mutants or fixes are built on, keep the old step behind a `FIX_*` constant
   (default `FALSE` = the new code). Set it `TRUE` in those mutant and fix runs. Check that `TRUE`
   reproduces the old baseline state counts exactly: that is your control that the re-derivation
   changed only what the code changed.
3. Rerun the default and `--mutants` suites, then follow the `UNEXPECTED` steps above for any new violation.

**Reviewing a change versus recording an old bug.** Section 4's known-finding runs are for bugs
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
3. Replace `305c0fd7` with the new commit in this file and in `SYNC_COMMIT` in `formal/verify.mjs`, in the same commit.
4. Record any finding that was opened or closed in section 4.

For bringing a stale verification back in line, use `/maintain-formal-verification-skill`.
