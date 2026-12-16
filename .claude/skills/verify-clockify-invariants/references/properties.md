# Property catalogue

## SDK request lifecycle

| Property | Bounded promise |
| --- | --- |
| P1 · `NoUnsafeRedispatch` | A write has permission for one initial dispatch. Only an opted-in PUT or DELETE can be sent again. Every extra send must consume a distinct verified refusal from the immediately preceding physical dispatch. An idempotency key grants no permission. |
| P1b · `RetryBudget` | Dispatches are bounded by (1 + generated budget) × (1 + composed budget). |
| `RefusalInspection` | The SDK recognizes exactly the complete Clockify 429 samples within the inclusive 64 KiB limit. The expected wire evidence is separate from the inspection logic. |
| `GeneratedRespectsPolicy`, `ComposedRespectsPolicy` | For writes the retrying layer must have its own method permission, a verified refusal and remaining attempts. The composed layer must also enable status 429. |
| `AtMostOneApplication` | A logical write applies at most once, including when both loops can retry. |
| `UncertainStopsWrites` | The dispatch count stays at its value when the first uncertain write result occurs. This includes all marker searches and their results. |
| `ReadbackBound` | At most two marker searches start. |
| `ReadbackOrder` | Only an uncertain typed or raw write reaches readback. The second search requires a first absence. A terminal absence requires both searches. A found or unreadable result ends the search. |
| P2 · `AuthStaysOnTrustedOrigin` | Auth headers stay on an allowed Clockify, loopback or explicitly trusted origin, including when the server redirects. |
| P3 · `NoDispatchAfterAbort` | A caller abort or attempt timeout prevents later sends for that attempt, including an abandoned composed loop. |
| P3b · `AbortCancelsPassthroughBody` | A pending passthrough body read still follows caller cancellation after headers and timer cleanup, subject to A8. L1 checks reachability of the signal. |
| P3c · `AbandonedResponseIsReleased` | A response that resolves after its caller has abandoned the attempt goes to the discard handler of the layer that stopped waiting. A transport can also fail to answer. |
| P4 · `ReplayIsComplete` | Each retry has a fresh Request copy. A disturbed body fails before replay. |
| P5 · `WriteOutcomeSound` | A definite failure implies zero applications and no earlier uncertain outcome. This covers raw, promoted and add-on errors. |
| `RefusalEvidence` | Verified 429, complete ordinary 4xx, proven connect failure, a pre-dispatch block and a timeout marked `NOT_SENT` are definite. An earlier uncertainty mark overrides these cases. An unverified 429, returned redirect, server error, I/O failure, unmarked timeout, abort, cut, oversize, decode failure or missing ID remains uncertain. |
| P5b · `ErrorBodyKeepsStatus` | A failed error-body read retains its HTTP class. The cause can be interruption or overflow. |
| P5c · `StrictDecodeKeepsStatus` | Invalid UTF-8 or invalid strict JSON in a successful response rejects with its 2xx context. |
| P5d · `BodyCutKeepsStatus` | A failed 2xx read retains its status and the distinction between a failed read and invalid JSON. |
| P5e · `BodyCutEndsWrite` | Losing a 2xx answer in a hook or while reading the body ends all write sends. |
| `AnsweredTimeoutKeepsStatus` | A timeout after a write was answered 2xx keeps that status. |
| `ForeignErrorKeepsStatus` | A stream exception that claims a 429 cannot replace the outer 2xx status or turn an interrupted read into refusal evidence. |
| `Empty404Uncertain` | An empty 404 on the limited-users POST leaves the write uncertain. |
| `CreateIdChecked` | A missing required ID leaves the write uncertain. A usable custom ID succeeds. |
| `RawErrorInspected` | Failed raw responses retain their status. An incomplete inspection leaves the outcome uncertain. |
| `ComposedAttemptBounded` | A standalone attempt can time out during hooks, transport and response inspection. |
| P6 · `BlockedRedirectIsTerminal` | No later dispatch follows a blocked redirect, even when a timeout wins during an async error hook. |

`TypeOK` checks model types. The [bounds](bounds.md) define the input classes.

## Page walks

| Property | Bounded promise |
| --- | --- |
| `AcceptedPagesConsecutive` | The yielded sequence starts at the selected page and advances by one. |
| `SkippedNeverYielded` | A wrong or malformed supplied page number, or an empty page with more to come, fails before yield. |
| `RepeatedNeverAccepted` | No two identified pages accepted in one walk have the same fingerprint. |
| `FirstSeenAccurate` | A repeat fails before yield and reports the page that supplied the retained fingerprint. |
| `SeenBounded`, `SeenIsComplete` | The history never exceeds its cap. It contains every accepted fingerprint and its first page number. |
| `SafeLimitNeverNotifiesTruncated` | A safety walk never calls `onTruncated`. |
| `RequestsWithinLimit` | The number of requests cannot exceed the selected limit. Every checked page uses the next requested number. |
| `EndIsTruthful` | A complete walk has reached the last page. Only an exhausted caller limit with more pages gives a truncation notice. Exhausting the safety limit gives an incomplete result. An integrity failure cannot become successful. |

## Bounded bulk stream

| Property | Bounded promise |
| --- | --- |
| `Permits`, `Backpressure` | Running items stay within concurrency. Running items plus buffered outcomes also stay within that limit. |
| `NoLateStart`, `InFlightSeesAbort` | A halt prevents further starts. Abort and early consumer exit reach the running items. |
| `EveryStartedYielded`, `ReturnWaits` | Normal exhaustion delivers all started outcomes. An early return waits for started work to settle. |
| `Terminates`, `EveryCallSettles` | Under A18, the stream ends or the consumer leaves, and eventually no calls remain in flight. |

## Request links

These hold whatever a garbage collector takes, at any step, for typed calls, `client.fetch()` of a path or a `Request` and direct `composedFetch` calls, through `createClockifyClient` or a bare `ClockifyApiClient`, with and without a retry policy.

| Property | Bounded promise |
| --- | --- |
| L1 · `AbortReachesTransport` | A caller abort during a request, an SDK body read or the caller's body read reaches the transport. |
| L2 · `RetriedBodySurvives` | A collection during a hook, request or backoff cannot destroy the body a retry replays. |
| L3 · `NeverWaitsOnCaller` | Until the caller holds the body, the call can proceed without the caller doing more. It never waits for a clone a hook kept, and a response dropped unread can be collected. |
| L4 · `UploadIsFreed` | A discarded attempt releases its pending upload before backoff. The loop releases its retained upload branches on return or rejection. |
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
| `ResentOnlyAfter429` | A write can wait for a resend only after a verified Clockify 429. A read can wait after either 429 class. The stop signal and wait budget apply to both. |
| `StopIsFinal` | After an interrupt, a result that could not be written, an unknown outcome, a 429 that was not waited out or, with `--on-error stop`, any outcome but `ok`, no row starts and no waiting row is sent again. |
| `UnknownStopsBatch` | The worker sets the stop signal when it reports an unknown write, including a proxy 429 or a create with no required ID in its reply. This also holds for the last row. |
| `SkippedWasNotSent` | A row reported as `skipped` was never sent. |
| `OutcomeIsTruthful` | `ok` means that the write applied. `rejected` means that it did not. A lost or abandoned write, a proxy 429 or a create missing its required ID must be `unknown`. |
| `EveryRowReportedOnce` | When the command ends, every row of a valid batch has exactly one result. |
| `QuitEnds` | After the second interrupt, every unfinished state allows a worker to advance, even when nobody reads the output. |

## Testkit

| Property | Bounded promise |
| --- | --- |
| `StaleIgnored`, `SettingsPreserveStatus`, `OnlyInstallRevives` | Stale replies cannot change the current installation. Settings preserve status. Only a valid current install can restore a deleted add-on. |
| `DispatchBounded` | Each outstanding delivery has a timeout transition. |
| `TargetBound`, `MatchingReadsOnly`, `ConsumptionBound` | A waiting fault cannot serve reads. A written fault serves only its target. Stale rates require the owner. The last permitted read consumes the fault. |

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
