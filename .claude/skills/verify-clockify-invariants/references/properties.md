# Property catalogue

## SDK request lifecycle

| Property | Bounded promise |
| --- | --- |
| P1 · `NoUnsafeRedispatch` | POST and PATCH dispatch at most once. PUT and DELETE require a mutation retry opt-in to dispatch again. An Idempotency-Key adds no permission to retry. |
| P1b · `RetryBudget` | Nested loops send at most (1 + generated retry budget) × (1 + composed retry budget) requests. |
| P2 · `AuthStaysOnTrustedOrigin` | Auth headers stay on an allowed Clockify, loopback or explicitly trusted origin, including when the server redirects. |
| P3 · `NoDispatchAfterAbort` | A caller abort or attempt timeout prevents further sends for that attempt, including an abandoned composed loop. |
| P3b · `AbortCancelsPassthroughBody` | A pending passthrough body read still follows caller cancellation after headers and timer cleanup, subject to A8. It decides which signal the body follows; L1 decides whether that signal can still reach it. |
| P3c · `AbandonedResponseIsReleased` | A Response that arrives after its attempt was abandoned, by a caller abort or a timeout, has its body cancelled in whichever loop stopped waiting. A transport that never answers is permitted. |
| P4 · `ReplayIsComplete` | A replayable body has a fresh template for each dispatch. A disturbed body fails before a partial replay. |
| P5 · `WriteOutcomeSound` | A write applied on any attempt cannot classify as definitely failed on the raw, promoted or mapped add-on error. This prevents a misleading invitation to repeat it. It covers a 2xx whose body was cut off, a connection that was never made and a timeout whose attempt the transport held unsent (a request pacer's queue); the last two are definitely failed only when no earlier attempt of the write was ambiguous. |
| P5b · `ErrorBodyKeepsStatus` | Failure to read the final HTTP error body retains its 4xx/5xx class while the attempt signal is live. |
| P5c · `StrictDecodeKeepsStatus` | With strict decoding, a 2xx body that is malformed or mislabelled rejects with its HTTP context. It is never returned as text. |
| P5d · `BodyCutKeepsStatus` | In either decoding mode, a 2xx whose body read fails rejects as a connection error that keeps its status. It never surfaces as the bare read failure or as a decode error. |
| P5e · `BodyCutEndsWrite` | A write whose 2xx arrived and whose body was then cut off is never dispatched again, mutation retry opt-in or not: the answer says it applied. |
| P6 · `BlockedRedirectIsTerminal` | No later dispatch follows a blocked redirect, even when timeout wins during an async error hook. |

`TypeOK` checks model types and has no product mutant.

## Request links

These hold whatever a garbage collector takes, at any step, for typed calls, `client.fetch()` of a path or a `Request` and direct `composedFetch` calls, through `createClockifyClient` or a bare `ClockifyApiClient`, with and without a retry policy.

| Property | Bounded promise |
| --- | --- |
| L1 · `AbortReachesTransport` | A caller abort during a request, an SDK body read or the caller's body read reaches the transport. |
| L2 · `RetriedBodySurvives` | A collection between attempts never destroys the body a retry replays. |
| L3 · `NeverWaitsOnCaller` | Until the caller holds the body, the call can proceed without the caller doing more. It never waits for a clone a hook kept, and a response dropped unread can be collected. |
| L4 · `UploadIsFreed` | While the caller holds the response, no buffered copy of the upload is reachable. |
| L5 · `NothingOutlivesTheBody` | Once the body is gone, nothing kept for it is reachable. |

## Work-package composition

| Property | Bounded promise |
| --- | --- |
| P7 · `CleanNoteIsTruthful` | “Nothing partial was left behind” on failure implies no entity created by the run remains, including a possibly applied create. |
| P7b · `OkReceiptIsTruthful` | Success lists created entities or flags possibly applied best-effort steps with a possibly_committed warning. A generic step_failed alone can invite a duplicate. |
| P7c · `StepFailureSettles` | A terminal run has status ok or failed. A throwing classifier counts as possibly committed and cannot escape before rollback. |
| P8 · `NeverUndoReused` | An undo can delete only what this run created. |

## CLI batch

| Property | Bounded promise |
| --- | --- |
| `InvalidBatchSendsNothing` | One bad row means that no row is sent. |
| `AppliedAtMostOnce` | The write of a row applies at most once. |
| `ResentOnlyAfter429` | The command sends a row again only after a 429, and no more often than the waits allow. |
| `StopIsFinal` | After an interrupt, a result that could not be written, an unknown outcome, a 429 that was not waited out or, with `--on-error stop`, any outcome but `ok`, no row starts and no waiting row is sent again. |
| `SkippedWasNotSent` | A row reported as `skipped` was never sent. |
| `OutcomeIsTruthful` | `ok` means that the write applied. `rejected` means that it did not, and that no answer to it was lost or given up. |
| `EveryRowReportedOnce` | When the command ends, every row of a valid batch has exactly one result. |
| `QuitEnds` | After the second interrupt some worker can always go on until the batch has ended, whether or not anyone reads the output. |

## PostgreSQL confirmation

| Property | Bounded promise |
| --- | --- |
| P9 · `SingleUse` | Concurrent consumers across replicas can enter the guarded execution at most once per token. |
| P10 · `DispatchMatchesIssue` | The executing principal, OAuth client, credential revision, workspace and tool/risk/argument scope match issuance. |
| P10b · `CrossWorkspaceIsolation` | Rotation into another workspace cannot redirect a preview. Either the explicit workspace check or the revision guard with rotation deletion suffices independently. |
| P11 · `WrongCallBurnsToken` | An owner’s mismatched call burns the token. Replaying the original arguments cannot execute it. |
| P12 · `CrossPrincipalIsolation` | Only the owning principal/client can consume or burn a row through a tool call. Expiry cleanup and owner administration can remove it separately. |
| P13 · `ExpiryRespected` | The row is unexpired at the consuming DELETE. Execution may happen later. |
| P14 · `QuotaBound` | Concurrent issuance across replicas respects the principal’s active-entry quota. |
| `ReadOnlyNeverDispatches` | A replica deployed read-only never executes a guarded write, not even with a token that another replica issued. |
| `ReadOnlyKeepsTokens` | A read-only replica neither issues a token nor consumes one. |
| `ConfirmationRecovery` | A refused consume discloses `expired` or `scope_mismatch` only for the row this owner removed. Every other refusal is `unavailable`. |

## HTTP drain

| Property | Bounded promise |
| --- | --- |
| P15 · `LateArrivalsRejected` | Requests arriving after drain starts never enter admitted work. |
| P16 · `PoolEndsLast` | Pool shutdown requires a closed handler lifecycle and a stopped listener. |
| P17 · `NoAdmissionAfterDrain` | Even a request already awaiting readiness cannot become admitted after readiness is revoked. |
| P18 · `AdmittedRequestsDrain` | The service never force-closes an open admitted connection before its process deadline. A peer can disconnect independently. |
| P19 · `PoolOutlivesAdmitted` | Pool shutdown never overlaps admitted work that may use it, under A7. |

## API-key admission and previews

| Invariant | What a violation would allow |
| --- | --- |
| `VerifiedOwners` | Admission without a successful verification for this fingerprint. |
| `StaleAdmissionBound` | An inconclusive verdict or saturated verifier admits beyond the last positive TTL plus grace. |
| `NegativeDenied` | Admission on a definitive rejection. |
| `PositiveCacheHit`, `NegativeCacheHit` | Another upstream probe while the corresponding cached verdict is fresh. |
| `ProbeSlotBound`, `SingleFlight` | Too many probes at once, or duplicate in-flight probes for one fingerprint. |
| `GraceAtCompletion` | An inconclusive asynchronous reply uses grace that expired while awaiting it. |
| `VerdictCacheBound` | Either verdict map grows beyond its separate capacity. |
| `CapacityBound`, `KeyQuota` | Live stored entries or bytes exceed the global or per-key limit. A second workspace shares its key’s quota. |
| `FairRefusal`, `OnlyLighterMayDisplace` | An eligible lighter caller is refused, or a caller tied for the largest count displaces a peer. |
| `HeaviestEviction` | A victim comes from a holder below the largest count, below the greatest bytes at that count, or out of insertion order within the selected holder. |
| `BindingIsolation`, `ScopeRespected` | Another key/workspace burns the token, or mismatched tool, risk or business arguments authorize dispatch. |
| `ConfirmationRecovery` | A foreign, consumed, evicted, unknown or forgotten token is distinguishable from the others, or its refusal does not direct a read-back. An owner's expired token, whether still stored or pruned unused and remembered, or an owner's mismatched token reports the wrong reason. A token that executed is offered a fresh preview, which invites the same write again. |
| `ExpiredMemoryBound` | The memory of tokens pruned unused at expiry grows beyond the store's entry limit. |
| `ExpiryRespected`, `SingleUse`, `WrongCallBurnsToken` | An expired token dispatches, a token executes twice, or an owner mismatch leaves the token live. |

## MCP write recovery

`DispatchedWriteRecovery` checks the read-back recovery override on an error envelope. Any dispatched write classified as unknown or possibly committed sets a sticky flag for that invocation. Lookups, previews without a write and definite failures leave it alone. An unrelated invocation can fail concurrently without inheriting the flag. A write Clockify acknowledged whose response could not be read or decoded reports the stage `applied_render_failed`, and no retry delay is offered for a write that may have applied. The override keeps an action the tool named only when that action is a read, and the 403 explanation added after `errorResult` keeps the read-back of a flagged invocation, so neither offers a write that may already have applied. A rate-limited read offers the same call again, with its arguments, unless its recovery names another tool; an invocation that is not a read never repeats itself, so a rate limit never offers again a write that may have applied.
