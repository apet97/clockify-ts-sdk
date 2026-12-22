# Source review of the pinned covered sources

`node formal/verify.mjs --coverage` lists the exact source functions and TLA+ operators. The runner:

- looks for the source symbol names and the TLA+ definitions (it uses declaration patterns, so review the function bodies too);
- checks the ordered fragments verbatim, each one after the end of the one before it in its group;
- compares each top-level declaration of the covered files with its pin in `formal/reviewed-source.pins`;
- compares the complete generated `wrapper/src/core/request.ts` with the raw template of `requestRuntimeSourceWithTimeoutAndRetry` in `scripts/sdk-codegen/emitter.mjs`, banner and last newline included.

## SDK and CLI correspondence

### `request.ts` and its emitter (`SdkRequestLifecycle`)

- `GStart` is validation and request construction. `repeatClass` sets the class of the call: a read, a harmless-write PUT or DELETE with observed evidence for the token type, or a write. `RepeatOptions` lets TLC take every class that the source can choose. Passthrough and composed writes are always the write class.
- `runAttempts` bounds both layers, builds a new Request and follows the caller signal. One `RepeatBudget` per call (`Limit`, `Spendable`) bounds both loops.
- `GOnCResolved` uses `shouldRetryResponse` before consumption.
- The generated option `retryMutationMethods` can enable only a harmless-write PUT or DELETE, also with an idempotency key.
- `GCatch` excludes calls that cannot repeat, caller cancellation, terminal transport errors and blocked redirects.
- `GBodyReadFailed` permits a read retry after an interrupted 2xx. `LocalBodyError` is the error check of each response. A foreign exception, an SDK 429 included, becomes a body read failure with the outer status. The runtime sets `BODY_READ_FAILED`. A local UTF-8 or JSON decode error keeps the 2xx status.
- `GLimitedUser404` marks an empty 404 as uncertain if the operation has `emptyNotFoundIsAmbiguous`: only `POST /workspaces/{workspaceId}/limited-users`.

### `wrapper/composed-fetch.ts`, `wrapper/create-client.ts`

- A composed policy normally disables the generated retries. A per-request override can restore them.
- `timedAttempt` covers hooks, dispatch and retry inspection of each attempt. `ComposedDeadline` can interrupt a standalone attempt, also during the 429 inspection.
- The request initializer keeps the selected method. The retry path checks the method on the resulting template.
- `CDispatch` counts physical sends. `CPost` repeats only a repeatable call (`CRepeatable`) on a configured status or a transport failure while the shared budget has room, and spends it. The body of a reply is never evidence.
- Only a typed read can use read-ahead while a retry remains.

### Other sources

| Source | Model and decision |
| --- | --- |
| `wrapper/src/core/request.ts`, `wrapper/errors.ts` | `Verified` is Clockify's own 429 message (`isClockifyRateLimitBody`). No decision of the transports uses it, but `isClockifyRateLimitRefusal` does. `Classify` (`classifyWriteOutcome`) calls a write definitely failed only if it never reached Clockify: a known connect failure, a statusless blocked redirect or a timeout marked `NOT_SENT`. Promotion and add-on mapping keep the uncertainty marks of earlier clients. |
| `wrapper/internal/authenticated-boundary-fetch.ts`, `wrapper/internal/redirect-not-allowed-error.ts` | `HostRejected` and `PassthroughRejectsFollow` check the target before dispatch. A statusless redirect denial is not an intercepted or returned 3xx. `LatchBlocked` records an intercepted response before the error hook. The generated catch checks it before a competing timeout. A bare generated client can receive a 3xx directly. |
| `wrapper/bounded-fetch.ts`, `wrapper/rate-limit.ts`, `dispatchTemplate` | `TimerFires` can occur before the headers, in a hook or during body consumption. An answered write keeps its 2xx status. The pacer removes a queued request on abort and marks it unsent before the timeout samples the mark. A copied or frozen Request can supply no proof. `ReadFault` is a cut or an overflow. Ordered anchors check the cancellation on an excessive content length and on streamed byte counts. |
| `wrapper/write-outcome.ts`, `wrapper/operation-receipt.ts` | `runWrite` calls the write again only after Clockify's own refusal (`sendWhileRefused`, at most `rateLimitRetries`), and reports `refused` if each send was refused. `GRawFailure` reads a clone of a failed raw response, under a deadline, before any ID check. `GMissingId` checks a required ID. A custom extractor comes first. `extractId: false` cannot disable the check of a typed entity create. `toOperationReceipt` uses the default extractor when the operation or response requires an ID. `WriteOutcome` maps a valid success to created, a definite failure to refused and every other failure to possibly committed. `toOperationErrorReceipt` uses the same definite-failure test for `replaySafe`. |
| `wrapper/write-outcome.ts`, `wrapper/lag.ts` | `Resolve` selects the optional marker read-back. `WaitForMarker` covers the settle and confirmation waits. `ReadMarker` accepts found, unreadable or absent. Only the first absence permits one more read. A found record that is not valid and a failed search are unreadable. No result permits a write. |
| `runAttempts`, `dispatchTemplate`, `composedFetch` | `RequestLinks` follows the body-keyed WeakMap, the template, the latest clone and the pending upload. Both layers add their Request links to the same body entry. The attempt uses the preflight clone. The composed preflight crosses the asynchronous hook. A generated attempt can instead make its copy synchronously in `nextRequest`. Backoff releases the pending upload and keeps the latest clone. On an early final reply, `RespondFinal` and `ReadDone` release unused pending uploads as each loop exits. The `finally` block cancels each unused, unlocked upload of the pending request, the latest clone and the template. |
| `wrapper/iter.ts` | `IterPages.Read` checks a numbered response. `Skip` rejects a supplied page number that does not match or is malformed, and an empty page that claims more. `Repeat` reports the first page with the kept fingerprint. Both come before `onPage` and yield. `Accept` records only a defined identity. `Complete` comes before the budget check. `Advance` requests the next page. `Truncate` notifies only at a finite caller limit up to the cap. If the caller asks for more, `PageLimit` fails the walk at the cap when a page remains. `Cancel` ends the walk with no more requests or notices. |
| `wrapper/internal/page-fingerprint.ts`, `wrapper/internal/response-page.ts` | `pageWords` stores the ordered digest, the first and last hashes and the row count in four words. It uses nested approval request IDs when they are present. The model keeps all defined keys and their page numbers. `mapPage` keeps the supplied page numbers of arrays and nested envelopes. The iterator checks the reported page, the source envelope, `data.page`, `X-Page` and `X-Page-Number`. A valid `Last-Page` marker overrides the item count. |
| `cli/src/commands/batch.ts`, `cli/src/interrupts.ts`, `cli/src/stdout.ts` | `BatchRun.Take` follows validation. The row counter, the stop check and the start share one synchronous section. The command asks for zero SDK retries. `Answer` lets a read wait out a 429. A write is sent again only after Clockify's own refusal (`own429`, `MaxRefusals`). A write answered with another error, a 429 with another body included, or a POST create with no required ID (`postMissingId`) is unknown and stops both modes. A send that never connected, or that Clockify refused each time, is `rejected`. `Wake` checks stop again. The first interrupt stops new work, the second abandons requests in flight. Each worker reports each row once and waits for the output until failure or abandonment. |

A late response that resolves after abandonment goes to `discardBody`. A pending passthrough read still follows the caller after the timer is cleared. The [exclusions](exclusions.md) limit this guarantee.

## Ambiguous-write correspondence

| Source | Model and decision (`AmbiguousWrite`) |
| --- | --- |
| `repeatClass`, `runAttempts`, `runWithRetries` | `DecideRead` repeats a read within `Limit` (`CanRepeat`, `Spend`). The limit of the SDK client is the larger of the two loop budgets, because both spend one `RepeatBudget`. |
| `classifyWriteOutcome`, `runWrite`, `resolveUncertainWrite`, `lag.confirmedAbsent` | `DecideWrite`: `ok` is created, `notSent` is refused, and `own429` is sent again up to `RefusalRetries`, then refused. Anything else is read back (`Settle`, `Search`, `ConfirmWait`, second `Search`) if the caller gave a search, and is flagged if not. |
| `plan-engine.ts` `dispatch`, `settleOutcome`; `plan-readback.ts` `readBackChange` | Plan apply sends with `maxRetries: retry.plan` (0) and no mutation retry, and resends Clockify's own refusal within the write deadline (`resendRefusedWrite`). An uncertain reservation goes to `reconcile` and is read back. `applied` commits, `unknown` stops, `not-applied` sends once more. A second uncertainty stops (`Absent`, `NoBlindResend`). |
| `cli/src/commands/batch.ts` `attempt` | `ReadRepeats("batch")` is the 429 only. A write is sent again only after Clockify's own refusal. Each other answer except `ok` or `notSent` is flagged (`unknown`). |
| `addon-sdk/src/client/index.ts` (in `addon-ts-sdk`, not anchored) | Reads repeat up to `maxAttempts` (3). A write is sent again only after Clockify's own refusal (`resendRefusedWrite`). |

## Testkit correspondence

| Source | Model and decision |
| --- | --- |
| `testkit/addon.mjs` | `AddonLifecycle.Dispatch` captures the installation before the await. A new install after deletion or expiry gets a new identity. `Finish` applies only successful replies for the current installation. `NextStatus` keeps the status on `SETTINGS_UPDATED`. A status change can select `ACTIVE` or `INACTIVE` until deletion. Deletion revokes the installation. Only a valid install can leave `DELETED`. Automatic subscriptions need `ACTIVE`. |
| `testkit/addon.mjs` | `receiver` uses `dispatchTimeoutMs` for the signal of the loopback fetch and for the race of the in-process handler. `Timeout` removes a pending call and does not change the installation. A handler response after the signal aborted goes to `releaseDelivery`. |
| `testkit/emulator-faults.mjs` | `FaultControls.Init` is a pending read-lag control with the target `next`. `Stored` binds the first eligible write to a record ID. Stale rates need a previous record. `Matches` checks the written ID and needs the owner for stale rates. `Take` decrements the remaining count. A control removed at zero is consumed. |

## How to read a trace

- **Retry.** `repeat` fixes the class of the call at `GStart`. `spent` counts the repeats that both loops took from the one budget (`GRetry` and `CPost` increment it). `WriteSentAtMostOnce` sees a second send of the write class. `NoUnsafeRedispatch` sees a second send of a harmless write without opt-in. `applied` records what happened on the server, and `dispatchesAtUncertainty` records the count when an outcome first became uncertain. So TLC can tell apart an unauthorized retry, a duplicate application and a resend after uncertainty.
- **Marker.** An uncertain typed or raw write with a search callback enters `settle`. `pauseSince` measures the wait of a time entry written in the current run from `writtenAt`. A first absence enters `confirmWait` before one last lookup. The [bounds](bounds.md#sdk-and-cli-bounds) give the waits (`runWrite` row). `ReadbackBound` counts started lookups, failed ones included.

## Other covered behaviour

- **Composition.** The tracker of each step tells failed lookups from creates that were sent. Creates and undos wrap SDK promises for recovery. A successful archive (`DONE`) followed by a failed delete is a failed undo, and the entity can still exist. The failure wrapper carries the original cause, the partial changes and the rollback note. The success receipt forwards the best-effort warnings.
- **Bulk stream.** `mapBoundedStream` runs one generator loop with at most one pending input read. The loop reads only while the running items plus the unread outcomes are fewer than `concurrency`. A read that resolves after an abort, a `stopOnError` rejection, an input error or the consumer's `return()` does not start its item. While the loop listens, an abort aborts the signal of each item in flight. After the consumer leaves, the `finally` block aborts them. The loop ends only when no item runs, so each started item is yielded, but a halted loop does not wait for a pending read. `return()` waits for each started `fn`. The `pulling` of the code is 0, 1 (the input `next()` is pending) or 2 (`next()` answered and the item waits to start). The model's `pulling` is `pulling !== 0`. The `finally` block then awaits the input `return()`, unless `next()` is pending. That `return()` and its errors are outside the model. Termination assumes that each `fn` settles and the input answers each read: an `fn` that ignores its signal delays the end.
- **Admission.** The upstream key probe does not depend on workspace permissions. The verifier shares a pending promise per fingerprint. A bounded positive cache and a bounded negative cache keep definitive verdicts. When the verifier is saturated or a response is inconclusive, it uses the bounded grace. The verifier model checks lookup, start and completion separately. The preview model uses the resulting abstract verdict. Workspace selection and the concurrency gate of the caller can still refuse a request.
- **Preview storage, API-key mode.** One replica shares one store across requests. The eviction owner is the key fingerprint across workspaces, but consumption needs the fingerprint and workspace binding. Pruning, quota checks, eviction and insertion run synchronously. Eligibility is decided before eviction. Then the heaviest holder and its oldest token are selected again for each victim. The stored key includes the binding, so the lookup of another binding finds no row: its refusal equals that of an unknown token. `pruneExpired` remembers the key of each token that it deletes unused at expiry, at most `maxEntries` of them, oldest first out. The next consume of that key by the owner answers expired once and forgets it. Consume and eviction delete through `deleteStored`, which remembers nothing, so a consumed, burned or evicted token still reads as unknown. The remembered key holds the binding, so another key or workspace learns nothing about the expiry.
- **Preview storage, PostgreSQL mode.** The store has no such memory: a confirmation after the sweep reads as unavailable and gets the read-back. The mode keeps its principal lock, credential checks and owner-keyed atomic consume. It names expiry or a scope mismatch only after that consume removed the owner's row.
- **Read-only deployments.** `invokeTool` authorizes before the handler runs, so a read-only replica neither issues nor consumes a token, also when it shares PostgreSQL with replicas that write. Registration and the exact catalog also leave such tools out, but the model relies on the authorization alone. The API-key store belongs to one replica, so no token of another replica reaches it.
- **Write errors.** The recovery model takes the SDK verdicts into the flag of the invocation and its error-envelope override; [the property](properties.md#mcp-write-recovery) states the rule. A handled best-effort failure can set the flag before a later error. An acknowledged write that cannot be rendered has its own stage and the same read-back. `explainForbidden` puts the permission explanation in front of the recovery of a flagged invocation. Only `defineTool` passes the arguments of a rate-limited call, and only a read uses them. A guarded tool refused for `dry_run:false` next to a `confirm_token` offers the confirm call itself: nothing was dispatched, and the token keeps its single use. The rate-limit budget of each call is under the SDK: it ends a read with a stand-in 429 and refuses a write before the send, so the classification stays true.
- **Drain.** Both authentication strategies complete before the last readiness read. Authentication and a deferred request body can delay a request before that point. The SQL path still waits for tracked handlers and sockets before it closes the service and the pool. API-key legacy JSON can finish its HTTP handler on peer disconnect. The [assumptions](bounds.md) limit the lifetime claim.

## Review a generated exact-operation write

1. Make sure that registration uses `defineGuardedTool`.
2. Make sure that commit passes the consumed preview unchanged to execution.
3. Make sure that preview and commit select the same store across their two request contexts: the same database (PostgreSQL), or the memory store of the issuing replica (API keys).
4. Make sure that the binding keeps the tool name, risk, canonical business arguments and workspace. PostgreSQL also binds the principal, OAuth client and credential identity and revision. The API-key store binds the fingerprint and workspace.
5. Make sure that each mutation of the execution uses `dispatchedWrite`.
6. [Run the checks](../SKILL.md#run-the-checks) after integration.

Under these conditions, `RemoteConfirmation` P9–P14 (P10b included) apply to the guarded execution. `ApiKeyConfirmation` covers binding, scope, burn, expiry, single use and the quotas of the memory store. One authorized execution can contain several SDK calls. TLC assumes this registration and the handoff of the stored preview, so inspect new callers.
