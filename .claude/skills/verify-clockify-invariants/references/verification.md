# Verification results

Source revision `8e1bc5c96356a5a13ef36be8cbb6712ea40faa97`, recorded on 2026-12-19. TLC v1.7.4 ran 209 distinct configurations. The runner reported zero `DRIFT`, `FINDING` or `UNEXPECTED` results. This revision brings the models to AM-4; see the [findings](findings.md). The deep suite ran next to `make contract-gates`, so its times are longer than on an idle machine.

| Suite | Runs | Generated states | Distinct states | Time | Exit |
| --- | ---: | ---: | ---: | ---: | ---: |
| Default | 19 | 105,581,436 | 15,713,341 | 571.2s | 0 |
| Mutants and controls | 188 | 94,399,145 | 53,964,370 | 1063.7s | 0 |
| Deep | 2 | 66,314,186 | 25,993,730 | 2007.4s | 0 |

| Mutation suite | Runs | Generated states | Distinct states |
| --- | ---: | ---: | ---: |
| Caught mutants | 183 | 93,771,772 | 53,756,729 |
| Passing controls | 5 | 627,373 | 207,641 |

The default suite includes one planted bug, `planted-resend-after-429`, which must be caught. The counts sum the results for each run. The excerpts include the sync test output, TLC revision, verdicts, durations and exit messages.

## Sync tests

Exit code 0.

```text
CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' node --test formal/sync.test.mjs
✔ anchors match distinct ordered source fragments verbatim (0.516875ms)
✔ coverage must name current source symbols and model definitions (1.49675ms)
✔ the skill must identify exactly the runner's sync revision (0.252625ms)
✔ an edit outside the anchors still invalidates the reviewed source (997.309917ms)
✔ generated request code between anchors must match the tracked emitter (3.177417ms)
ℹ tests 5
ℹ suites 0
ℹ pass 5
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 1093.406167
```

## Default

Exit code 0.

```text
CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' node formal/verify.mjs
TLC: ~/.cache/tla2tools/v1.7.4/tla2tools.jar (v1.7.4)   sync commit: 8e1bc5c96356a5a13ef36be8cbb6712ea40faa97   runs: 19
PASS       key-verification               all invariants hold                              generated=27011 distinct=4720 depth=15 2.7s
PASS       write-recovery                 all invariants hold                              generated=661 distinct=36 depth=5 1.8s
PASS       api-key-confirm                all invariants hold                              generated=67090317 distinct=609171 depth=20 417.8s
PASS       sdk-full                       all invariants hold                              generated=34480710 distinct=13784696 depth=22 571.1s
PASS       request-links                  all invariants hold                              generated=198136 distinct=47676 depth=17 5.0s
PASS       compose-current                all invariants hold                              generated=379 distinct=250 depth=7 2.8s
PASS       compose-ambiguous              all invariants hold                              generated=1087 distinct=726 depth=7 2.1s
PASS       confirm-race                   all invariants hold                              generated=467856 distinct=200376 depth=24 12.5s
PASS       confirm-read-only              all invariants hold                              generated=117264 distinct=49984 depth=18 8.7s
PASS       confirm-admin                  all invariants hold                              generated=102876 distinct=41384 depth=19 7.5s
PASS       confirm-clients                all invariants hold                              generated=742400 distinct=350256 depth=24 14.7s
PASS       drain-current                  all invariants hold                              generated=94569 distinct=32050 depth=33 3.4s
PASS       batch-run                      all invariants hold                              generated=2227002 distinct=579184 depth=21 44.6s
PASS       bounded-stream                 all invariants hold                              generated=5684 distinct=2697 depth=25 2.6s
PASS       addon-lifecycle                all invariants hold                              generated=12490 distinct=1743 depth=9 4.9s
PASS       fault-controls                 all invariants hold                              generated=116 distinct=24 depth=4 3.2s
PASS       iter-pages                     all invariants hold                              generated=10920 distinct=7220 depth=10 3.7s
PASS       ambiguous-write                all invariants hold                              generated=1363 distinct=714 depth=14 4.9s
CAUGHT     planted-resend-after-429       NoDuplicateApplication violated, as required     generated=595 distinct=434 depth=6 3.6s
           shortest trace: Initial -> Attempt -> Respond -> DecideWrite -> Attempt -> Respond
           break: AM-4 reverted: a write answered 429 is sent again
total 571.2s
exit 0 (all clear)
```

## Mutants and controls

Exit code 0.

```text
CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' node formal/verify.mjs --mutants
TLC: ~/.cache/tla2tools/v1.7.4/tla2tools.jar (v1.7.4)   sync commit: 8e1bc5c96356a5a13ef36be8cbb6712ea40faa97   runs: 188
CAUGHT     mut-addon-stale                StaleIgnored violated, as required               generated=1249 distinct=397 depth=5 1.5s
           shortest trace: Initial -> Dispatch -> Expire -> Dispatch -> Finish
           break: apply a previous installation's reply
CAUGHT     mut-addon-settings             SettingsPreserveStatus violated, as required     generated=561 distinct=203 depth=5 1.6s
           shortest trace: Initial -> Dispatch -> Dispatch -> Finish -> Finish
           break: reactivate the add-on after a settings update
CAUGHT     mut-addon-no-timeout           DispatchBounded violated, as required            generated=2 distinct=2 depth=2 1.5s
           shortest trace: Initial -> Dispatch
           break: wait indefinitely for an in-process handler
CAUGHT     mut-fault-owner                MatchingReadsOnly violated, as required          generated=54 distinct=18 depth=3 1.6s
           shortest trace: Initial -> Stored -> Take
           break: serve stale rates to a member
CAUGHT     mut-fault-target               MatchingReadsOnly violated, as required          generated=39 distinct=15 depth=3 1.8s
           shortest trace: Initial -> Stored -> Take
           break: consume read lag on a different record
CAUGHT     mut-fault-retained             ConsumptionBound violated, as required           generated=39 distinct=14 depth=3 2.0s
           shortest trace: Initial -> Stored -> Take
           break: retain a control after its final occurrence
CAUGHT     mut-iter-yield-skipped         SkippedNeverYielded violated, as required        generated=180 distinct=166 depth=3 2.0s
           shortest trace: Initial -> Read -> Accept
           break: yield a page that failed its number or empty-page check
CAUGHT     mut-iter-miss-nonadjacent      RepeatedNeverAccepted violated, as required      generated=4762 distinct=3832 depth=9 2.2s
           shortest trace: Initial -> Read -> Accept -> Advance -> Read -> Accept -> Advance -> Read -> Accept
           break: compare only with the preceding page
CAUGHT     mut-iter-notify-safety         SafeLimitNeverNotifiesTruncated violated, as required generated=6640 distinct=5452 depth=10 2.4s
           shortest trace: Initial -> Read -> Accept -> Advance -> Read -> Accept -> Advance -> Read -> Accept -> PageLimit
           break: call onTruncated on a safety failure
CAUGHT     mut-iter-unbounded-seen        SeenBounded violated, as required                generated=14368 distinct=10972 depth=12 2.7s
           shortest trace: Initial -> Read -> Accept -> Advance -> Read -> Accept -> Advance -> Read -> Accept -> Advance -> Read -> Accept
           break: ignore the safety cap for a larger caller limit
CAUGHT     mut-iter-truncate-at-cap       EndIsTruthful violated, as required              generated=6683 distinct=5444 depth=10 3.0s
           shortest trace: Initial -> Read -> Accept -> Advance -> Read -> Accept -> Advance -> Read -> Accept -> Truncate
           break: report truncation instead of a page-limit failure at the safety cap
CAUGHT     mut-iter-wrong-first           FirstSeenAccurate violated, as required          generated=4826 distinct=3832 depth=9 2.8s
           shortest trace: Initial -> Read -> Accept -> Advance -> Read -> Accept -> Advance -> Read -> Repeat
           break: report the previous page for a non-adjacent repeat
CAUGHT     mut-iter-extra-request         RequestsWithinLimit violated, as required        generated=756 distinct=531 depth=5 2.0s
           shortest trace: Initial -> Read -> Accept -> Advance -> Read
           break: read one page past the selected limit
CAUGHT     mut-batch-missing-create-id    OutcomeIsTruthful violated, as required          generated=388 distinct=272 depth=3 1.9s
           shortest trace: Initial -> Take -> Answer
           break: report success for a POST create without its required ID
CAUGHT     mut-batch-resend-429           WriteSentOnce violated, as required              generated=1552 distinct=901 depth=4 2.4s
           shortest trace: Initial -> Take -> Answer -> Wake
           break: AM-4 reverted: a write answered 429 waits and is sent again
CAUGHT     mut-batch-reply-rejected       OutcomeIsTruthful violated, as required          generated=341 distinct=249 depth=3 2.7s
           shortest trace: Initial -> Take -> Answer
           break: AM-4 reverted: a write answered 429 or another 4xx is reported as rejected
CAUGHT     mut-batch-delay-stop           UnknownStopsBatch violated, as required          generated=709 distinct=451 depth=3 4.3s
           shortest trace: Initial -> Take -> Answer
           break: leave the stop signal clear when reporting an unknown write
CAUGHT     mut-batch-resend-unknown       ReadsResentOnlyAfter429 violated, as required    generated=376 distinct=270 depth=3 3.8s
           shortest trace: Initial -> Take -> Answer
           break: send a row again after an unknown outcome
CAUGHT     mut-batch-apply-twice          AppliedAtMostOnce violated, as required          generated=6060 distinct=2874 depth=5 4.2s
           shortest trace: Initial -> Take -> Answer -> Wake -> Answer
           break: the same, seen as a duplicate write
CAUGHT     mut-batch-resend-refused       ReadsResentOnlyAfter429 violated, as required    generated=254 distinct=194 depth=3 3.6s
           shortest trace: Initial -> Take -> Answer
           break: send a row again after any 4xx
CAUGHT     mut-batch-unbounded-waits      ReadsResentOnlyAfter429 violated, as required    generated=3936 distinct=1870 depth=5 2.9s
           shortest trace: Initial -> Take -> Answer -> Wake -> Answer
           break: wait for a rate limit without a limit
CAUGHT     mut-batch-unknown-goes-on      StopIsFinal violated, as required                generated=2886 distinct=1451 depth=4 3.0s
           shortest trace: Initial -> Take -> Answer -> Take
           break: --on-error continue passes over an unknown outcome
CAUGHT     mut-batch-limit-goes-on        StopIsFinal violated, as required                generated=2377 distinct=1199 depth=4 3.2s
           shortest trace: Initial -> Take -> Answer -> Take
           break: --on-error continue passes over a rate limit that outlasted the waits
CAUGHT     mut-batch-ignore-stop          StopIsFinal violated, as required                generated=288 distinct=216 depth=3 2.6s
           shortest trace: Initial -> Interrupt -> Take
           break: take a row without reading the stop signal
CAUGHT     mut-batch-wake-ignores-stop    StopIsFinal violated, as required                generated=3966 distinct=1886 depth=5 2.5s
           shortest trace: Initial -> Take -> Answer -> Interrupt -> Wake
           break: send a waiting row after the batch stopped
CAUGHT     mut-batch-skip-sends           SkippedWasNotSent violated, as required          generated=288 distinct=216 depth=3 2.3s
           shortest trace: Initial -> Interrupt -> Take
           break: call the operation before the stop check
CAUGHT     mut-batch-hide-refused         EveryRowReportedOnce violated, as required       generated=349028 distinct=101875 depth=10 10.1s
           shortest trace: Initial -> Take -> Answer -> Write -> Take -> Write -> Take -> Write -> Finish -> Finish
           break: emit nothing for a rejected row
CAUGHT     mut-batch-drop-in-flight       EveryRowReportedOnce violated, as required       generated=69972 distinct=29686 depth=8 4.6s
           shortest trace: Initial -> Take -> Take -> Interrupt -> Take -> Write -> Finish -> Finish
           break: exit on an interrupt without waiting for the requests in flight
CAUGHT     mut-batch-send-unchecked       InvalidBatchSendsNothing violated, as required   generated=34 distinct=34 depth=2 2.7s
           shortest trace: Initial -> Take
           break: send rows before every row is checked
CAUGHT     mut-batch-split-take           AppliedAtMostOnce violated, as required          generated=20341 distinct=8162 depth=7 3.5s
           shortest trace: Initial -> Take -> Take -> Advance -> Advance -> Answer -> Answer
           break: an await between reading a row and advancing past it
CAUGHT     mut-batch-rejected-may-apply   OutcomeIsTruthful violated, as required          generated=365 distinct=265 depth=3 3.5s
           shortest trace: Initial -> Take -> Answer
           break: report a lost answer to a write as rejected
CAUGHT     mut-batch-output-goes-on       StopIsFinal violated, as required                generated=13252 distinct=5164 depth=6 4.6s
           shortest trace: Initial -> Take -> Answer -> LoseOutput -> Write -> Take
           break: go on sending rows when the results cannot be written
CAUGHT     mut-batch-quit-rejected        OutcomeIsTruthful violated, as required          generated=5973 distinct=2639 depth=5 4.5s
           shortest trace: Initial -> Take -> Interrupt -> Interrupt -> GiveUp
           break: report a write that the second interrupt gave up as rejected
CAUGHT     mut-batch-quit-skipped         SkippedWasNotSent violated, as required          generated=6053 distinct=2662 depth=5 3.0s
           shortest trace: Initial -> Take -> Interrupt -> Interrupt -> GiveUp
           break: report a write that the second interrupt gave up as skipped
CAUGHT     mut-batch-wait-for-reader      QuitEnds violated, as required                   generated=13816 distinct=5350 depth=6 3.3s
           shortest trace: Initial -> Interrupt -> Take -> Take -> LoseOutput -> Interrupt
           break: wait for an output that nobody reads after the second interrupt
CAUGHT     mut-batch-quit-silent          EveryRowReportedOnce violated, as required       generated=944781 distinct=270195 depth=12 11.3s
           shortest trace: Initial -> Take -> Interrupt -> Take -> Write -> Take -> Write -> Finish -> Interrupt -> GiveUp -> Write -> Finish
           break: end on the second interrupt without the rows in flight
CAUGHT     mut-stream-skip-permit         Permits violated, as required                    generated=181 distinct=115 depth=7 1.8s
           shortest trace: Initial -> Pull -> PullItem -> Pull -> PullItem -> Pull -> PullItem
           break: bulk.ts pulls the next item without the concurrency check
CAUGHT     mut-stream-running-only        Backpressure violated, as required               generated=273 distinct=174 depth=8 2.5s
           shortest trace: Initial -> Pull -> PullItem -> Pull -> PullItem -> Settle -> Pull -> PullItem
           break: the concurrency check counts the running items but not the outcomes the consumer has not read
CAUGHT     mut-stream-start-after-abort   NoLateStart violated, as required                generated=32 distinct=27 depth=4 2.1s
           shortest trace: Initial -> Pull -> Abort -> PullItem
           break: an item pulled before the abort starts when it arrives after it
CAUGHT     mut-stream-start-after-close   NoLateStart violated, as required                generated=361 distinct=224 depth=8 1.5s
           shortest trace: Initial -> Pull -> PullItem -> Pull -> Settle -> Yield -> ConsumerLeave -> PullItem
           break: an item that a slow input delivers after the consumer left starts
CAUGHT     mut-stream-lose-in-flight      EveryStartedYielded violated, as required        generated=77 distinct=44 depth=6 1.5s
           shortest trace: Initial -> Pull -> PullItem -> Abort -> End
           break: a stop, an abort or an input error ends the stream before the items in flight settle
CAUGHT     mut-stream-return-no-wait      ReturnWaits violated, as required                generated=471 distinct=275 depth=9 1.3s
           shortest trace: Initial -> Pull -> PullItem -> Pull -> Settle -> Yield -> PullItem -> ConsumerLeave -> ReturnDone
           break: the consumer's return() resolves before the items in flight settle
CAUGHT     mut-read-only-executes         ReadOnlyNeverDispatches violated, as required    generated=77793 distinct=39848 depth=10 7.1s
           shortest trace: Initial -> Load -> IssuePrune -> IssueLock -> IssueCred -> IssueQuota -> IssueCommit -> Load -> ConsumeDelete -> Execute
           break: tool-authorization.ts readOnly check removed on one replica of a mixed deployment
CAUGHT     mut-read-only-burns            ReadOnlyKeepsTokens violated, as required        generated=18425 distinct=10848 depth=7 3.7s
           shortest trace: Initial -> Load -> IssuePrune -> IssueLock -> IssueCred -> IssueQuota -> IssueCommit
           break: result.ts authorizes after the confirmation was consumed
CAUGHT     mut-verification-slots         ProbeSlotBound violated, as required             generated=537 distinct=213 depth=6 2.5s
           shortest trace: Initial -> Start -> OtherStart -> OtherStart -> OtherStart -> Start
           break: start a fifth key probe
CAUGHT     mut-duplicate-probe            SingleFlight violated, as required               generated=11 distinct=8 depth=3 2.5s
           shortest trace: Initial -> Start -> Start
           break: probe a fingerprint that already has a pending verification
CAUGHT     mut-positive-cache             PositiveCacheHit violated, as required           generated=65 distinct=36 depth=4 2.3s
           shortest trace: Initial -> Start -> Finish -> Start
           break: probe before positive verdict expiry
CAUGHT     mut-negative-cache             NegativeCacheHit violated, as required           generated=54 distinct=31 depth=4 1.6s
           shortest trace: Initial -> Start -> Finish -> Start
           break: probe during the negative TTL
CAUGHT     mut-verdict-capacity           VerdictCacheBound violated, as required          generated=101 distinct=59 depth=5 1.4s
           shortest trace: Initial -> Start -> Start -> Finish -> Finish
           break: omit oldest verdict eviction
CAUGHT     mut-grace-at-start             GraceAtCompletion violated, as required          generated=4901 distinct=1621 depth=9 2.0s
           shortest trace: Initial -> Start -> Finish -> Tick -> Tick -> Start -> Tick -> Tick -> Finish
           break: measure grace before awaiting the probe
CAUGHT     mut-key-heavy                  OnlyLighterMayDisplace violated, as required     generated=5236 distinct=264 depth=5 3.4s
           shortest trace: Initial -> Request -> Request -> Request -> Request
           break: allow an equally heavy holder to evict a peer
CAUGHT     mut-key-byte-tie               HeaviestEviction violated, as required           generated=4883 distinct=250 depth=5 4.4s
           shortest trace: Initial -> Request -> Request -> Request
           break: prefer fewer bytes at equal entry count
CAUGHT     mut-key-newest                 HeaviestEviction violated, as required           generated=4529 distinct=230 depth=5 4.1s
           shortest trace: Initial -> Request -> Request -> Request
           break: evict the newest preview of the chosen holder
CAUGHT     mut-key-scope                  ScopeRespected violated, as required             generated=889 distinct=49 depth=4 3.3s
           shortest trace: Initial -> Request -> Consume
           break: dispatch mismatched business scope
CAUGHT     mut-key-keep-mismatch          WrongCallBurnsToken violated, as required        generated=889 distinct=49 depth=4 2.9s
           shortest trace: Initial -> Request -> Consume
           break: keep an owner token after a mismatched call
CAUGHT     mut-key-reveal-foreign         ConfirmationRecovery violated, as required       generated=854 distinct=49 depth=4 3.0s
           shortest trace: Initial -> Request -> Request -> Consume
           break: reveal a token in another binding
CAUGHT     mut-key-retry-unavailable      ConfirmationRecovery violated, as required       generated=87 distinct=18 depth=3 2.3s
           shortest trace: Initial -> Consume
           break: offer a fresh preview without read-back
CAUGHT     mut-key-remember-consumed      ConfirmationRecovery violated, as required       generated=5984 distinct=321 depth=5 4.6s
           shortest trace: Initial -> Request -> Consume -> Consume
           break: confirmation.ts remembers the key consume deletes, as pruneExpired does: a second confirm of an executed preview reads expired and is offered a fresh preview
CAUGHT     mut-key-remember-unbound       ConfirmationRecovery violated, as required       generated=28568 distinct=1197 depth=5 5.5s
           shortest trace: Initial -> Request -> Tick -> Request -> Consume
           break: confirmation.ts keys the expired memory by token alone: a confirm under another key or workspace learns that the token expired
CAUGHT     mut-key-forget-pruned          ConfirmationRecovery violated, as required       generated=31941 distinct=1317 depth=6 5.5s
           shortest trace: Initial -> Request -> Tick -> Request -> Consume
           break: transitionConsume no longer reads expiredKeys (D1 reverted): the owner's token pruned unused at expiry reads as used
CAUGHT     mut-key-unbounded-memory       ExpiredMemoryBound violated, as required         generated=1653810 distinct=38408 depth=9 22.2s
           shortest trace: Initial -> Request -> Request -> Request -> Tick -> Request -> Tick -> Request
           break: pruneExpired keeps every expired key, without the maxEntries cap
CAUGHT     mut-confirm-hide-expiry        ConfirmationRecovery violated, as required       generated=140131 distinct=73308 depth=10 8.1s
           shortest trace: Initial -> Load -> IssuePrune -> IssueLock -> IssueCred -> IssueQuota -> IssueCommit -> Load -> Tick -> ConsumeDelete
           break: collapse a resident expired row into an unknown token
CAUGHT     mut-write-drop-ack             DispatchedWriteRecovery violated, as required    generated=20 distinct=10 depth=2 2.1s
           shortest trace: Initial -> ErrorResult
           break: drop the successful HTTP acknowledgement
CAUGHT     mut-write-unsafe-delay         DispatchedWriteRecovery violated, as required    generated=24 distinct=10 depth=2 2.1s
           shortest trace: Initial -> ErrorResult
           break: offer a retry delay on an unsafe write
CAUGHT     mut-write-unmarked             DispatchedWriteRecovery violated, as required    generated=150 distinct=18 depth=3 1.9s
           shortest trace: Initial -> Fail -> ErrorResult
           break: forget an ambiguous dispatched write
CAUGHT     mut-write-mark-lookup          DispatchedWriteRecovery violated, as required    generated=150 distinct=22 depth=3 1.6s
           shortest trace: Initial -> Fail -> ErrorResult
           break: mark a failed lookup as a dispatched write
CAUGHT     mut-write-shared               DispatchedWriteRecovery violated, as required    generated=189 distinct=21 depth=3 1.7s
           shortest trace: Initial -> Fail -> ErrorResult
           break: share the verification flag across invocations
CAUGHT     mut-write-ignore-mark          DispatchedWriteRecovery violated, as required    generated=150 distinct=18 depth=3 1.6s
           shortest trace: Initial -> Fail -> ErrorResult
           break: return ordinary recovery after an ambiguous write
CAUGHT     mut-write-keep-write-action    DispatchedWriteRecovery violated, as required    generated=150 distinct=18 depth=3 1.4s
           shortest trace: Initial -> Fail -> ErrorResult
           break: keep a write action in the read-back override
CAUGHT     mut-write-forbidden-drops-read-back DispatchedWriteRecovery violated, as required    generated=158 distinct=20 depth=3 1.4s
           shortest trace: Initial -> Fail -> ErrorResult
           break: replace the read-back with the 403 explanation
CAUGHT     mut-write-repeat-limited-write DispatchedWriteRecovery violated, as required    generated=24 distinct=10 depth=2 1.4s
           shortest trace: Initial -> ErrorResult
           break: result.ts offerRepeatWhenRateLimited without the risk === "read" gate: a rate-limited write that may have applied offers itself again
CAUGHT     mut-key-unverified             VerifiedOwners violated, as required             generated=19 distinct=8 depth=3 1.8s
           shortest trace: Initial -> Request
           break: admit without an authenticated key
CAUGHT     mut-key-unbounded              StaleAdmissionBound violated, as required        generated=16324 distinct=717 depth=5 2.9s
           shortest trace: Initial -> Request -> Tick -> Tick -> Request
           break: admit indefinitely on an old success
CAUGHT     mut-key-negative               NegativeDenied violated, as required             generated=33 distinct=8 depth=3 1.8s
           shortest trace: Initial -> Request
           break: treat a definitive 401 as positive
CAUGHT     mut-key-evict-light            HeaviestEviction violated, as required           generated=25274 distinct=1029 depth=6 3.3s
           shortest trace: Initial -> Request -> Request -> Request -> Request
           break: evict from a lighter holder
CAUGHT     mut-key-workspace-quota        KeyQuota violated, as required                   generated=925 distinct=50 depth=4 1.6s
           shortest trace: Initial -> Request -> Request
           break: count previews per workspace binding
CAUGHT     mut-key-refuse-light           FairRefusal violated, as required                generated=4407 distinct=226 depth=5 2.2s
           shortest trace: Initial -> Request -> Request -> Request
           break: refuse every caller at global capacity
CAUGHT     mut-key-replay                 SingleUse violated, as required                  generated=6498 distinct=333 depth=5 2.3s
           shortest trace: Initial -> Request -> Request -> Consume -> Consume
           break: keep the token after consume
CAUGHT     mut-key-foreign                BindingIsolation violated, as required           generated=594 distinct=43 depth=3 1.5s
           shortest trace: Initial -> Request -> Consume
           break: delete a foreign binding's token
CAUGHT     mut-key-expiry                 ExpiryRespected violated, as required            generated=6631 distinct=331 depth=5 2.3s
           shortest trace: Initial -> Request -> Request -> Tick -> Consume
           break: dispatch an expired preview
CAUGHT     mut-key-capacity               CapacityBound violated, as required              generated=3812 distinct=214 depth=4 2.0s
           shortest trace: Initial -> Request -> Request -> Request
           break: insert without checking capacity
CAUGHT     mut-sdk-trust-stream-error     ForeignErrorKeepsStatus violated, as required    generated=490467 distinct=324531 depth=7 9.1s
           shortest trace: Initial -> GStart -> CDispatch -> CRespond -> CPost -> GOnCResolved -> GBodyReadFailed
           break: use a stream exception that claims a verified 429 instead of the outer 2xx
CAUGHT     mut-sdk-invalid-utf8           StrictDecodeKeepsStatus violated, as required    generated=490642 distinct=324625 depth=7 8.7s
           shortest trace: Initial -> GStart -> CDispatch -> CRespond -> CPost -> GOnCResolved -> GStrictDecodeFailed
           break: accept invalid UTF-8 after replacement
CAUGHT     mut-sdk-accept-raw-error       RawErrorInspected violated, as required          generated=496852 distinct=328272 depth=7 9.5s
           shortest trace: Initial -> GStart -> CDispatch -> CRespond -> CPost -> GOnCResolved -> GRawFailure
           break: accept a failed raw Response as a successful ID-less write
CAUGHT     mut-sdk-disable-create-id      CreateIdChecked violated, as required            generated=493161 distinct=326107 depth=7 11.0s
           shortest trace: Initial -> GStart -> CDispatch -> CRespond -> CPost -> GOnCResolved -> GMissingId
           break: allow false to suppress the required create ID
CAUGHT     mut-sdk-ignore-extractor       CreateIdChecked violated, as required            generated=493320 distinct=326192 depth=7 10.9s
           shortest trace: Initial -> GStart -> CDispatch -> CRespond -> CPost -> GOnCResolved -> GMissingId
           break: ignore a valid custom create ID
CAUGHT     mut-sdk-no-composed-deadline   ComposedAttemptBounded violated, as required     generated=12446 distinct=11325 depth=4 3.1s
           shortest trace: Initial -> GStart -> CDispatch -> CRespond
           break: stop the standalone deadline before inspecting a retryable 429
CAUGHT     mut-sdk-opt-in-post            NoUnsafeRedispatch violated, as required         generated=1444316 distinct=894422 depth=8 34.7s
           shortest trace: Initial -> GStart -> CDispatch -> TimerFires -> GAbandonOnSignal -> GSleepDone -> GStart -> CDispatch
           break: executeRequest drops isRetryableMutation: retryMutationMethods repeats a harmless-class POST
CAUGHT     mut-sdk-opt-in-patch           NoUnsafeRedispatch violated, as required         generated=358695 distinct=222293 depth=8 10.3s
           shortest trace: Initial -> GStart -> CDispatch -> TimerFires -> GAbandonOnSignal -> GSleepDone -> GStart -> CDispatch
           break: executeRequest drops isRetryableMutation: retryMutationMethods repeats a harmless-class PATCH
CAUGHT     mut-sdk-ignore-repeat-class    NoUnsafeRedispatch violated, as required         generated=1678619 distinct=1032910 depth=8 38.6s
           shortest trace: Initial -> GStart -> CDispatch -> TimerFires -> GAbandonOnSignal -> GSleepDone -> GStart -> CDispatch
           break: AM-4 reverted in executeRequest: retryMutationMethods alone makes a PUT or DELETE repeatable, without harmless-write evidence
CAUGHT     mut-sdk-resend-429             WriteSentAtMostOnce violated, as required        generated=2857642 distinct=1718922 depth=9 59.5s
           shortest trace: Initial -> GStart -> CDispatch -> CRespond -> CPost -> GOnCResolved -> GSleepDone -> GStart -> CDispatch
           break: AM-4 reverted in the generated loop: an opted-in PUT or DELETE answered 429 is sent again
CAUGHT     mut-composed-resend-429        AtMostOneApplication violated, as required       generated=829079 distinct=535289 depth=7 25.5s
           shortest trace: Initial -> GStart -> CDispatch -> CRespond -> CPost -> CSleep -> CDispatch
           break: AM-4 reverted in the composed loop: a PUT or DELETE answered 429 is sent again and applies twice
CAUGHT     mut-sdk-resend-5xx             UncertainStopsWrites violated, as required       generated=2859112 distinct=1720189 depth=9 77.3s
           shortest trace: Initial -> GStart -> CDispatch -> CRespond -> CPost -> GOnCResolved -> GSleepDone -> GStart -> CDispatch
           break: send a write again after a server failure
CAUGHT     mut-composed-resend-5xx        NoUnsafeRedispatch violated, as required         generated=828880 distinct=534819 depth=7 22.0s
           shortest trace: Initial -> GStart -> CDispatch -> CRespond -> CPost -> CSleep -> CDispatch
           break: use the configured 5xx status list for a write
CAUGHT     mut-sdk-apply-twice            AtMostOneApplication violated, as required       generated=829555 distinct=535250 depth=7 21.3s
           shortest trace: Initial -> GStart -> CDispatch -> CRespond -> CPost -> CSleep -> CDispatch
           break: apply both the write with a lost answer and its retry
CAUGHT     mut-sdk-resend-io              NoUnsafeRedispatch violated, as required         generated=2861333 distinct=1722121 depth=9 92.9s
           shortest trace: Initial -> GStart -> CDispatch -> CRespond -> CPost -> GOnCRejected -> GSleepDone -> GStart -> CDispatch
           break: retry a generated write in the transport catch
CAUGHT     mut-sdk-resend-connect         NoUnsafeRedispatch violated, as required         generated=2863394 distinct=1723314 depth=9 91.4s
           shortest trace: Initial -> GStart -> CDispatch -> CRespond -> CPost -> GOnCRejected -> GSleepDone -> GStart -> CDispatch
           break: use a proven connect failure as permission to resend a write
CAUGHT     mut-composed-resend-io         UncertainStopsWrites violated, as required       generated=828882 distinct=534821 depth=7 36.9s
           shortest trace: Initial -> GStart -> CDispatch -> CRespond -> CPost -> CSleep -> CDispatch
           break: enter the composed retry delay after an I/O failure on a write
CAUGHT     mut-sdk-resend-timeout         UncertainStopsWrites violated, as required       generated=1680635 distinct=1034744 depth=8 57.2s
           shortest trace: Initial -> GStart -> CDispatch -> TimerFires -> GAbandonOnSignal -> GSleepDone -> GStart -> CDispatch
           break: the generated catch retries a timed-out write
CAUGHT     mut-sdk-resend-oversized       UncertainStopsWrites violated, as required       generated=4521890 distinct=2624825 depth=10 189.3s
           shortest trace: Initial -> GStart -> CDispatch -> CRespond -> CPost -> GOnCResolved -> GBodyReadFailed -> GSleepDone -> GStart -> CDispatch
           break: send a write again when the response exceeds the byte limit
CAUGHT     mut-sdk-resend-decode          UncertainStopsWrites violated, as required       generated=4520628 distinct=2623981 depth=10 189.0s
           shortest trace: Initial -> GStart -> CDispatch -> CRespond -> CPost -> GOnCResolved -> GStrictDecodeFailed -> GSleepDone -> GStart -> CDispatch
           break: retry an undecodable successful write
CAUGHT     mut-sdk-resend-missing-id      UncertainStopsWrites violated, as required       generated=4814810 distinct=2774638 depth=10 202.2s
           shortest trace: Initial -> GStart -> CDispatch -> CRespond -> CPost -> GOnCResolved -> GMissingId -> GSleepDone -> GStart -> CDispatch
           break: repeat a create whose answer has no usable ID
CAUGHT     mut-sdk-readback-resends       UncertainStopsWrites violated, as required       generated=12723413 distinct=6284167 depth=13 509.8s
           shortest trace: Initial -> GStart -> CDispatch -> CRespond -> CPost -> GOnCRejected -> Resolve -> WaitForMarker -> ReadMarker -> WaitForMarker -> ReadMarker -> GStart -> CDispatch
           break: dispatch another write after two empty marker searches
CAUGHT     mut-sdk-readback-third         ReadbackBound violated, as required              generated=1556487 distinct=960313 depth=8 64.2s
           shortest trace: Initial -> GStart -> Resolve -> WaitForMarker -> ReadMarker -> WaitForMarker -> ReadMarker -> WaitForMarker
           break: confirm the second absence with a third lookup
CAUGHT     mut-sdk-disabled-429           ComposedRespectsPolicy violated, as required     generated=132319 distinct=108931 depth=5 21.5s
           shortest trace: Initial -> GStart -> CDispatch -> CRespond -> CPost
           break: repeat a harmless write after a 429 when the policy's statuses exclude 429
CAUGHT     mut-sdk-borrow-opt-in          GeneratedRespectsPolicy violated, as required    generated=45467 distinct=39988 depth=4 8.2s
           shortest trace: Initial -> GStart -> TimerFires -> GAbandonOnSignal
           break: let a composed method choice enable an unrequested generated retry
CAUGHT     mut-sdk-skip-confirm           ReadbackOrder violated, as required              generated=120559 distinct=100756 depth=5 10.3s
           shortest trace: Initial -> GStart -> Resolve -> WaitForMarker -> ReadMarker
           break: return absent before waiting for the second marker search
CAUGHT     mut-sdk-429-definite           WriteOutcomeSound violated, as required          generated=784648 distinct=508248 depth=7 36.1s
           shortest trace: Initial -> GStart -> CDispatch -> CRespond -> CPost -> GOnCResolved -> GConsumeDone
           break: AM-4 reverted in errors.ts classifyWriteOutcome: a 429 is definitely-failed
CAUGHT     mut-sdk-error-reply-definite   WriteOutcomeSound violated, as required          generated=784711 distinct=508271 depth=7 37.3s
           shortest trace: Initial -> GStart -> CDispatch -> CRespond -> CPost -> GOnCResolved -> GConsumeDone
           break: AM-4 reverted in errors.ts classifyWriteOutcome: a complete 4xx reply is definitely-failed
CAUGHT     mut-sdk-incomplete-definite    RefusalEvidence violated, as required            generated=785089 distinct=508493 depth=7 38.8s
           shortest trace: Initial -> GStart -> CDispatch -> CRespond -> CPost -> GOnCResolved -> GErrorBodyReadFailed
           break: treat an interrupted HTTP error body as proof of refusal
CAUGHT     mut-sdk-missing-id-definite    RefusalEvidence violated, as required            generated=947410 distinct=605014 depth=7 40.3s
           shortest trace: Initial -> GStart -> CDispatch -> CRespond -> CPost -> GOnCResolved -> GMissingId
           break: treat a missing create ID as proof the request failed
CAUGHT     mut-sdk-ignore-prior-mark      RefusalEvidence violated, as required            generated=41040 distinct=36242 depth=4 8.8s
           shortest trace: Initial -> GStart -> CBlockedBeforeSend -> GOnCRejected
           break: ignore prior uncertainty on a previously marked error
CAUGHT     mut-strict-json-success        StrictDecodeKeepsStatus violated, as required    generated=717540 distinct=475124 depth=7 29.0s
           shortest trace: Initial -> GStart -> CDispatch -> CRespond -> CPost -> GOnCResolved -> GStrictDecodeFailed
           break: strict decoding returns malformed or mislabelled JSON as a typed success
CAUGHT     revert-sdk-24                  BodyCutKeepsStatus violated, as required         generated=717111 distinct=474945 depth=7 32.9s
           shortest trace: Initial -> GStart -> CDispatch -> CRespond -> CPost -> GOnCResolved -> GBodyReadFailed
           break: SDK-24 fix and the 2xx-cut fix reverted: an interrupted 2xx body read surfaces its bare transport error
CAUGHT     revert-strict-cut-decode       BodyCutKeepsStatus violated, as required         generated=717067 distinct=474883 depth=7 27.3s
           shortest trace: Initial -> GStart -> CDispatch -> CRespond -> CPost -> GOnCResolved -> GBodyReadFailed
           break: 2xx-cut fix reverted in strict decoding: parseBody reads the body inside the JSON.parse try, so a cut reads as "Invalid JSON response"
CAUGHT     mut-body-cut-definite          WriteOutcomeSound violated, as required          generated=784999 distinct=508442 depth=7 29.4s
           shortest trace: Initial -> GStart -> CDispatch -> CRespond -> CPost -> GOnCResolved -> GBodyReadFailed
           break: errors.ts classifyWriteOutcome reads a connection error's 2xx status as an answer and calls the cut write definitely-failed
CAUGHT     mut-body-cut-retries-post      NoUnsafeRedispatch violated, as required         generated=4802450 distinct=2767171 depth=10 230.7s
           shortest trace: Initial -> GStart -> CDispatch -> CRespond -> CPost -> GOnCResolved -> GBodyReadFailed -> GSleepDone -> GStart -> CDispatch
           break: request.ts retries a POST whose 2xx body was cut
CAUGHT     mut-sent-failure-never-sent    WriteOutcomeSound violated, as required          generated=341127 distinct=252365 depth=6 21.6s
           shortest trace: Initial -> GStart -> CDispatch -> CRespond -> CPost -> GOnCRejected
           break: errors.ts NEVER_CONNECTED_CODES also lists a failure after the request was sent, such as ECONNRESET
CAUGHT     mut-body-cut-retries-write     BodyCutEndsWrite violated, as required           generated=4521425 distinct=2624363 depth=10 236.3s
           shortest trace: Initial -> GStart -> CDispatch -> CRespond -> CPost -> GOnCResolved -> GBodyReadFailed -> GSleepDone -> GStart -> CDispatch
           break: request.ts consume catch rethrows a write's 2xx body-read failure into the retry branch: an opted-in PUT or DELETE the server answered 2xx is sent again
CAUGHT     mut-timeout-ignores-unsent-mark WriteOutcomeSound violated, as required          generated=120039 distinct=100329 depth=5 16.3s
           shortest trace: Initial -> GStart -> CDispatch -> TimerFires -> GAbandonOnSignal
           break: request.ts timer latches NOT_SENT without the pacer's mark on the attempt: a write that was sent and then timed out reads definitely failed
CAUGHT     mut-timeout-retries-answered-write BodyCutEndsWrite violated, as required           generated=2860572 distinct=1721642 depth=9 175.8s
           shortest trace: Initial -> GStart -> CDispatch -> CRespond -> TimerFires -> GAbandonOnSignal -> GSleepDone -> GStart -> CDispatch
           break: request.ts catch retries a write whose attempt was answered 2xx when its timeout wins while an afterResponse hook still runs: an opted-in PUT or DELETE the server applied is sent again
CAUGHT     mut-body-timeout-retries-write BodyCutEndsWrite violated, as required           generated=6751763 distinct=3693679 depth=11 271.4s
           shortest trace: Initial -> GStart -> CDispatch -> CRespond -> CPost -> GOnCResolved -> TimerFires -> GAbandonOnSignal -> GSleepDone -> GStart -> CDispatch
           break: request.ts catch retries a write whose attempt was answered 2xx when its timeout wins while consume reads the body: an opted-in PUT or DELETE the server applied is sent again
CAUGHT     revert-sdk-34                  AbandonedResponseIsReleased violated, as required generated=103300 distinct=89105 depth=5 22.6s
           shortest trace: Initial -> GStart -> CDispatch -> ComposedDeadline -> CLateResponse
           break: SDK-34 fix reverted: the composed send omits discardBody on a late response
CAUGHT     revert-sdk-34-generated        AbandonedResponseIsReleased violated, as required generated=104073 distinct=89624 depth=5 27.3s
           shortest trace: Initial -> GStart -> CDispatch -> ComposedDeadline -> CLateResponse
           break: SDK-34 fix reverted in the generated runtime: dispatchTemplate passes no onAbandoned to abortable()
CAUGHT     mut-idem-post                  NoUnsafeRedispatch violated, as required         generated=1830767 distinct=1124073 depth=8 102.9s
           shortest trace: Initial -> GStart -> CDispatch -> TimerFires -> GAbandonOnSignal -> GSleepDone -> GStart -> CDispatch
           break: enable retries for POST carrying Idempotency-Key
CAUGHT     mut-composed-budget            RetryBudget violated, as required                generated=720564 distinct=477728 depth=7 64.1s
           shortest trace: Initial -> GStart -> CDispatch -> CRespond -> CPost -> CSleep -> CDispatch
           break: runWithRetries counts its own retries instead of spending the call's one RepeatBudget
CAUGHT     mut-composed-post              NoUnsafeRedispatch violated, as required         generated=1230847 distinct=782123 depth=7 82.7s
           shortest trace: Initial -> GStart -> CDispatch -> CRespond -> CPost -> CSleep -> CDispatch
           break: accept POST in mergeRetryPolicy and in the composed method check
CAUGHT     mut-dispatch-after-abort       NoDispatchAfterAbort violated, as required       generated=33365 distinct=30745 depth=4 17.3s
           shortest trace: Initial -> GStart -> Abort -> CDispatch
           break: omit the signal check before calling the transport after beforeRequest
CAUGHT     mut-follow                     AuthStaysOnTrustedOrigin violated, as required   generated=34406 distinct=31558 depth=4 15.2s
           shortest trace: Initial -> GStart -> CDispatch -> CRespond
           break: request.ts redirect 'follow' + authenticated-boundary-fetch.ts check removed
CAUGHT     mut-no-host-check              AuthStaysOnTrustedOrigin violated, as required   generated=14296 distinct=14293 depth=3 10.9s
           shortest trace: Initial -> GStart -> CDispatch
           break: validatedBaseUrl (request.ts) and validateClockifyBaseUrl (authenticated-boundary-fetch.ts) removed
CAUGHT     mut-no-clone                   ReplayIsComplete violated, as required           generated=721801 distinct=477213 depth=7 38.4s
           shortest trace: Initial -> GStart -> CDispatch -> CRespond -> CPost -> CSleep -> CDispatch
           break: runAttempts dispatches the composed template itself and cannot clone it for the next attempt
CAUGHT     mut-statusless-definite        WriteOutcomeSound violated, as required          generated=333361 distinct=246217 depth=6 24.3s
           shortest trace: Initial -> GStart -> CDispatch -> CRespond -> CPost -> GOnCRejected
           break: errors.ts `if (status == null) return "definitely-failed"`
CAUGHT     revert-F1                      BlockedRedirectIsTerminal violated, as required  generated=2596715 distinct=1589210 depth=9 107.1s
           shortest trace: Initial -> GStart -> CDispatch -> CRespond -> CPost -> GOnCRejected -> GSleepDone -> GStart -> CDispatch
           break: F1 fix reverted: executeRequest no longer treats a blocked redirect as terminal
CAUGHT     revert-F1-residual             BlockedRedirectIsTerminal violated, as required  generated=2589137 distinct=1578669 depth=9 107.3s
           shortest trace: Initial -> GStart -> CDispatch -> CRespond -> TimerFires -> GAbandonOnSignal -> GSleepDone -> GStart -> CDispatch
           break: F1 residual fix reverted: no BLOCKED_REDIRECT latch; timeoutInSeconds fires while an async onError hook runs after the 3xx
CAUGHT     revert-sdk-9                   ErrorBodyKeepsStatus violated, as required       generated=717125 distinct=474952 depth=7 51.3s
           shortest trace: Initial -> GStart -> CDispatch -> CRespond -> CPost -> GOnCResolved -> GErrorBodyReadFailed
           break: parseBody rejects before errorForResponse can retain the received status
CAUGHT     mut-body-signal-detached       AbortCancelsPassthroughBody violated, as required generated=1475007 distinct=919979 depth=8 52.4s
           shortest trace: Initial -> GStart -> CDispatch -> CRespond -> CPost -> GOnCResolved -> GConsumeDone -> Abort
           break: request.ts timed attempt sent with `signal: controller.signal` only (fbfa7d55 reverted): after headers, a caller abort no longer cancels a client.fetch() body read
CAUGHT     mut-ambiguous-resend-429       NoBlindResend violated, as required              generated=262 distinct=246 depth=5 3.5s
           shortest trace: Initial -> Attempt -> Respond -> DecideWrite -> Attempt
           break: AM-4 reverted: a write answered 429 is sent again without a read-back
CAUGHT     mut-ambiguous-trust-first-absence NoDuplicateApplication violated, as required     generated=933 distinct=546 depth=8 4.2s
           shortest trace: Initial -> Attempt -> Respond -> DecideWrite -> Settle -> Search -> Attempt -> Respond
           break: plan apply resends after one empty search, before lag.confirmedAbsent waits out the visibility lag
CAUGHT     mut-ambiguous-separate-budgets ReadBudgetBounded violated, as required          generated=1085 distinct=685 depth=8 4.9s
           shortest trace: Initial -> Attempt -> Respond -> DecideRead -> Attempt -> Respond -> DecideRead -> Attempt
           break: the generated and composed loops each keep a counter and the inner one restarts per outer attempt
CAUGHT     mut-ambiguous-reply-refusal    OutcomeTruthful violated, as required            generated=134 distinct=130 depth=4 5.1s
           shortest trace: Initial -> Attempt -> Respond -> DecideWrite
           break: AM-4 reverted: a write answered 429 or another 4xx is reported as never applied
CAUGHT     links-core-template            AbortReachesTransport violated, as required      generated=2544 distinct=2184 depth=5 5.2s
           shortest trace: Initial -> Start -> RespondFinal -> Next -> Abort
           break: dispatchTemplate omits the template from keepAbortable
CAUGHT     links-core-sent                AbortReachesTransport violated, as required      generated=1966 distinct=1715 depth=5 4.7s
           shortest trace: Initial -> Start -> RespondFinal -> Next -> Abort
           break: dispatchTemplate omits the attempt from keepAbortable
CAUGHT     links-property-request         AbortReachesTransport violated, as required      generated=1030 distinct=934 depth=4 4.9s
           shortest trace: Initial -> Start -> Next -> Abort
           break: client.fetch() keeps no property Request
CAUGHT     links-input                    AbortReachesTransport violated, as required      generated=941 distinct=856 depth=4 4.3s
           shortest trace: Initial -> Start -> Next -> Abort
           break: client.fetch() drops a Request input
CAUGHT     links-composed-template        AbortReachesTransport violated, as required      generated=2869 distinct=2434 depth=6 4.7s
           shortest trace: Initial -> Start -> HookDone -> RespondFinal -> Next -> Abort
           break: composed keepAbortable omits the template
CAUGHT     links-composed-sent            AbortReachesTransport violated, as required      generated=2884 distinct=2440 depth=6 3.5s
           shortest trace: Initial -> Start -> HookDone -> RespondFinal -> Next -> Abort
           break: composed keepAbortable omits the attempt
CAUGHT     links-composed-input           AbortReachesTransport violated, as required      generated=2741 distinct=2317 depth=5 3.4s
           shortest trace: Initial -> Start -> HookDone -> Next -> Abort
           break: the composed retry loop drops a Request input
CAUGHT     links-single-input             AbortReachesTransport violated, as required      generated=1065 distinct=983 depth=4 2.9s
           shortest trace: Initial -> Start -> Next -> Abort
           break: the composed single path drops a Request input
CAUGHT     links-single-caller            AbortReachesTransport violated, as required      generated=1124 distinct=1032 depth=5 3.4s
           shortest trace: Initial -> Start -> RespondFinal -> Next -> Abort
           break: the composed single path drops the caller signal of a URL call
CAUGHT     links-core-copy                RetriedBodySurvives violated, as required        generated=1924 distinct=1508 depth=5 3.2s
           shortest trace: Initial -> Start -> RespondRetryable -> Next -> BackoffDone
           break: the generated loop drops latestClone during an attempt or backoff
CAUGHT     links-composed-copy            RetriedBodySurvives violated, as required        generated=8356 distinct=5282 depth=7 4.1s
           shortest trace: Initial -> Start -> HookDone -> RespondRetryable -> Next -> BackoffDone -> HookDone
           break: the composed loop drops latestClone during an attempt or backoff
CAUGHT     links-composed-eager           RetriedBodySurvives violated, as required        generated=511 distinct=477 depth=4 2.9s
           shortest trace: Initial -> Start -> Next -> HookDone
           break: a composed preflight clone is orphaned while beforeRequest runs
CAUGHT     links-retry-cancel             NeverWaitsOnCaller violated, as required         generated=234 distinct=230 depth=3 2.8s
           shortest trace: Initial -> Start -> RespondRetryable
           break: a retry waits for the body it discards to cancel
CAUGHT     links-void-cancel              NeverWaitsOnCaller violated, as required         generated=284 distinct=280 depth=3 2.7s
           shortest trace: Initial -> Start -> RespondFinal
           break: a call that returns nothing waits for its body to cancel
CAUGHT     links-held-response            NeverWaitsOnCaller violated, as required         generated=497 distinct=461 depth=4 2.6s
           shortest trace: Initial -> Start -> RespondFinal -> DropResponse
           break: the links are keyed so that they hold the Response
CAUGHT     links-early-response           UploadIsFreed violated, as required              generated=330 distinct=326 depth=3 2.5s
           shortest trace: Initial -> Start -> RespondFinal
           break: clear pending before cleanup when the server answers before reading an upload
CAUGHT     links-core-release             UploadIsFreed violated, as required              generated=328 distinct=324 depth=3 2.5s
           shortest trace: Initial -> Start -> RespondFinal
           break: the generated loop never releases its replay copies
CAUGHT     links-composed-release         UploadIsFreed violated, as required              generated=476 distinct=444 depth=4 2.6s
           shortest trace: Initial -> Start -> HookDone -> RespondFinal
           break: the composed loop never releases its replay copies
CAUGHT     links-core-release-pending     UploadIsFreed violated, as required              generated=230 distinct=226 depth=3 2.5s
           shortest trace: Initial -> Start -> RespondRetryable
           break: the generated loop leaves its pending upload open
CAUGHT     links-composed-release-pending UploadIsFreed violated, as required              generated=474 distinct=442 depth=4 2.6s
           shortest trace: Initial -> Start -> HookDone -> RespondRetryable
           break: the composed loop leaves its pending upload open
CAUGHT     links-composed-release-preflight UploadIsFreed violated, as required              generated=482 distinct=448 depth=4 2.4s
           shortest trace: Initial -> Start -> Abort -> CallRejects
           break: an abort during beforeRequest leaves the preflight upload open
CAUGHT     links-strong-map               NothingOutlivesTheBody violated, as required     generated=473 distinct=441 depth=4 2.8s
           shortest trace: Initial -> Start -> Abort -> CallRejects
           break: the links are kept in a Map
PASS       layer-core-eager               all invariants hold                              generated=198136 distinct=47676 depth=17 5.1s
           layer: without generated preflight, nextRequest makes the same retained copy synchronously
CAUGHT     mut-skip-rollback              CleanNoteIsTruthful violated, as required        generated=102 distinct=87 depth=5 2.4s
           shortest trace: Initial -> RunStep -> RunStep -> FinishFailed
           break: compose.ts rollback(undos) never runs the undos
CAUGHT     mut-drop-no-undo               CleanNoteIsTruthful violated, as required        generated=83 distinct=76 depth=5 2.6s
           shortest trace: Initial -> RunStep -> RunStep -> FinishFailed
           break: compose.ts no_undo warning removed
CAUGHT     mut-undo-reused                NeverUndoReused violated, as required            generated=101 distinct=101 depth=5 2.4s
           shortest trace: Initial -> RunStep -> RunStep -> UndoStep
           break: compose.ts registers an undo for a reused entity
CAUGHT     revert-F3                      CleanNoteIsTruthful violated, as required        generated=76 distinct=72 depth=5 2.6s
           shortest trace: Initial -> RunStep -> RunStep -> FinishFailed
           break: F3 fix reverted: no possibly_committed rollback warning
CAUGHT     mut-ok-drops-possibly-committed OkReceiptIsTruthful violated, as required        generated=222 distinct=209 depth=6 2.6s
           shortest trace: Initial -> RunStep -> RunStep -> RunStep -> RunStep -> AllStepsDone
           break: compose.ts `if (ambiguous) warnings.push(ambiguous)` removed (1edf8485 reverted): an ok run reports a possibly-committed best-effort step only as step_failed
CAUGHT     mut-classifier-throw-escapes   StepFailureSettles violated, as required         generated=13 distinct=12 depth=3 2.3s
           shortest trace: Initial -> RunStep
           break: compose.ts classifyStepFailure try/catch removed (1edf8485 reverted): a throwing classifyFailure escapes runComposition before rollback
CAUGHT     mut-split-consume              SingleUse violated, as required                  generated=337172 distinct=152785 depth=15 16.7s
           shortest trace: Initial -> Load -> IssuePrune -> IssueLock -> IssueCred -> IssueQuota -> IssueCommit -> Load -> Load -> ConsumeDelete -> ConsumeDelete -> ConsumeDelete2 -> Execute -> ConsumeDelete2 -> Execute
           break: confirmations.ts DELETE ... RETURNING split into SELECT then DELETE
CAUGHT     mut-no-burn                    WrongCallBurnsToken violated, as required        generated=173793 distinct=82722 depth=12 11.3s
           shortest trace: Initial -> Load -> IssuePrune -> IssueLock -> IssueCred -> IssueQuota -> IssueCommit -> Load -> Load -> ConsumeDelete -> ConsumeDelete -> Execute
           break: consume deletes only when the call matches (mismatch leaves the token usable)
CAUGHT     mut-no-owner-predicate         CrossPrincipalIsolation violated, as required    generated=52810 distinct=28164 depth=9 5.9s
           shortest trace: Initial -> Load -> IssuePrune -> IssueLock -> IssueCred -> IssueQuota -> IssueCommit -> Load -> ConsumeDelete
           break: confirmations.ts DELETE drops `AND principal_id = $2 AND oauth_client_id = $3`
CAUGHT     mut-no-oauth-client-predicate  CrossPrincipalIsolation violated, as required    generated=99053 distinct=53646 depth=9 9.2s
           shortest trace: Initial -> Load -> IssuePrune -> IssueLock -> IssueCred -> IssueQuota -> IssueCommit -> Load -> ConsumeDelete
           break: same, seen between two OAuth clients of one principal
CAUGHT     mut-no-principal-lock          QuotaBound violated, as required                 generated=275794 distinct=104028 depth=13 13.2s
           shortest trace: Initial -> Load -> IssuePrune -> IssueLock -> IssueCred -> Load -> IssueQuota -> IssuePrune -> IssueLock -> IssueCred -> IssueQuota -> IssueCommit -> IssueCommit
           break: confirmations.ts issue() without SELECT ... FOR UPDATE
CAUGHT     mut-no-expiry-check            ExpiryRespected violated, as required            generated=109280 distinct=54269 depth=11 8.1s
           shortest trace: Initial -> Load -> IssuePrune -> IssueLock -> IssueCred -> IssueQuota -> IssueCommit -> Tick -> Load -> ConsumeDelete -> Execute
           break: confirmations.ts `if (row.unexpired !== true) return expired` removed
CAUGHT     mut-no-revision-check          DispatchMatchesIssue violated, as required       generated=60926 distinct=25980 depth=12 6.2s
           shortest trace: Initial -> Load -> IssuePrune -> IssueLock -> IssueCred -> IssueQuota -> IssueCommit -> AdminLock -> AdminCommit -> Load -> ConsumeDelete -> Execute
           break: confirmations.ts revision check AND credentials.ts rotation DELETE removed
CAUGHT     mut-no-workspace-guards        CrossWorkspaceIsolation violated, as required    generated=61533 distinct=26191 depth=12 4.4s
           shortest trace: Initial -> Load -> IssuePrune -> IssueLock -> IssueCred -> IssueQuota -> IssueCommit -> AdminLock -> AdminCommit -> Load -> ConsumeDelete -> Execute
           break: confirmations.ts workspace check AND the revision guard (revision comparison and deletion on rotation) removed
PASS       layer-workspace-check-alone    all invariants hold                              generated=103702 distinct=41300 depth=19 5.5s
           layer: revision guard removed: confirmations.ts workspace check alone keeps P10b
PASS       layer-revision-guard-alone     all invariants hold                              generated=102876 distinct=41384 depth=19 6.1s
           layer: workspace check removed: revision check + rotation DELETE alone keep P10b
CAUGHT     mut-no-entry-gate              LateArrivalsRejected violated, as required       generated=517 distinct=278 depth=6 2.3s
           shortest trace: Initial -> Sigterm -> Arrive -> AuthDone -> ProbeDone
           break: every lifecycle read removed: http.ts `handlerState !== "ready"` and both isReady() reads in currentReadiness
PASS       layer-no-entry-check           all invariants hold                              generated=128090 distinct=45231 depth=33 4.7s
           layer: http.ts entry check removed: the two currentReadiness reads alone keep P15
PASS       layer-no-pre-probe-check       all invariants hold                              generated=94569 distinct=32050 depth=33 4.0s
           layer: http.ts pre-await read removed: the post-await re-read alone keeps P17
CAUGHT     mut-pool-end-first             PoolEndsLast violated, as required               generated=10 distinct=10 depth=3 2.6s
           shortest trace: Initial -> Sigterm
           break: http-main.ts pool.end() moved before closeServer
CAUGHT     revert-F4                      NoAdmissionAfterDrain violated, as required      generated=139 distinct=96 depth=5 2.1s
           shortest trace: Initial -> Arrive -> AuthDone -> Sigterm -> ProbeDone
           break: F4 fix reverted: currentReadiness returns `await readiness()` without re-reading lifecycleState
CAUGHT     revert-F5-cut                  AdmittedRequestsDrain violated, as required      generated=386 distinct=217 depth=6 2.2s
           shortest trace: Initial -> Arrive -> AuthDone -> ProbeDone -> Sigterm -> CloseFallback
           break: F5 fix reverted: closeServer's 10s fallback closeAllConnections() instead of awaiting handlers.idle()
CAUGHT     revert-F5-pool                 PoolOutlivesAdmitted violated, as required       generated=4184 distinct=1932 depth=8 2.3s
           shortest trace: Initial -> Arrive -> AuthDone -> ProbeDone -> Sigterm -> CloseFallback -> ServiceClose -> PoolEnd
           break: same revert, pool side: pool.end() runs under a live admitted handler
CAUGHT     mut-no-handler-wait            PoolOutlivesAdmitted violated, as required       generated=12796 distinct=4714 depth=10 2.7s
           shortest trace: Initial -> Arrive -> AuthDone -> ProbeDone -> ClientDisconnect -> Sigterm -> HandlersIdle -> CloseResolved -> ServiceClose -> PoolEnd
           break: http-main.ts `await Promise.race([handlers.idle(), deadline])` removed (or handlers.enter()): a peer disconnect lets server.close resolve while the handler still runs
CAUGHT     mut-local-deadline-first       AdmittedRequestsDrain violated, as required      generated=437 distinct=256 depth=6 1.8s
           shortest trace: Initial -> Arrive -> AuthDone -> ProbeDone -> Sigterm -> CloseFallback
           break: assumption A6 broken: closeServer's own SHUTDOWN_DEADLINE_MS timer fires before the process.exit(1) deadline
total 1063.7s
exit 0 (all clear)
```

## Deep

Exit code 0.

```text
CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' node formal/verify.mjs --deep
TLC: ~/.cache/tla2tools/v1.7.4/tla2tools.jar (v1.7.4)   sync commit: 8e1bc5c96356a5a13ef36be8cbb6712ea40faa97   runs: 2
PASS       sdk-deep                       all invariants hold                              generated=56335386 distinct=22267202 depth=22 2007.4s
PASS       confirm-deep                   all invariants hold                              generated=9978800 distinct=3726528 depth=26 495.0s
total 2007.4s
exit 0 (all clear)
```

## Batch and ambiguous writes, 2026-12-24

The suites above are older than the answer `hourly` of `BatchRun`. These are the runs of `BatchRun` and `AmbiguousWrite` with it, each by itself with `node formal/verify.mjs --only ID`. Each run had the verdict that it needs. Each ended with exit code 4, because the pins of the changed sources waited for their review.

```text
PASS       batch-run                      all invariants hold                              generated=26517270 distinct=6637712 depth=21 118.8s
PASS       ambiguous-write                all invariants hold                              generated=11831 distinct=5329 depth=23 2.3s
CAUGHT     planted-resend-after-429       NoDuplicateApplication violated, as required     generated=1211 distinct=857 depth=6 1.5s
CAUGHT     mut-batch-missing-create-id    OutcomeIsTruthful violated, as required          generated=2475 distinct=1807 depth=3 1.9s
CAUGHT     mut-batch-resend-429           WriteSentOnce violated, as required              generated=9459 distinct=5569 depth=4 1.8s
CAUGHT     mut-batch-reply-rejected       OutcomeIsTruthful violated, as required          generated=2390 distinct=1768 depth=3 1.7s
CAUGHT     mut-batch-delay-stop           UnknownStopsBatch violated, as required          generated=5188 distinct=3226 depth=3 2.0s
CAUGHT     mut-batch-resend-unknown       ReadsResentOnlyAfter429 violated, as required    generated=2474 distinct=1821 depth=3 1.6s
CAUGHT     mut-batch-apply-twice          AppliedAtMostOnce violated, as required          generated=41322 distinct=19518 depth=5 2.5s
CAUGHT     mut-batch-resend-refused       ReadsResentOnlyAfter429 violated, as required    generated=1936 distinct=1488 depth=3 1.6s
CAUGHT     mut-batch-resend-current       CurrentSentOnce violated, as required            generated=13507 distinct=7021 depth=4 2.0s
CAUGHT     mut-batch-resend-hourly        ReadsResentOnlyAfter429 violated, as required    generated=2433 distinct=1815 depth=3 1.4s
CAUGHT     mut-batch-line-overtakes       LinesInOrder violated, as required               generated=17584 distinct=8446 depth=4 2.3s
CAUGHT     mut-batch-line-after-lost      LinesInOrder violated, as required               generated=289259 distinct=93379 depth=6 4.8s
CAUGHT     mut-batch-unbounded-waits      ReadsResentOnlyAfter429 violated, as required    generated=30555 distinct=13896 depth=5 2.5s
CAUGHT     mut-batch-unknown-goes-on      StopIsFinal violated, as required                generated=20512 distinct=9870 depth=4 2.4s
CAUGHT     mut-batch-limit-goes-on        StopIsFinal violated, as required                generated=18650 distinct=8960 depth=4 2.2s
CAUGHT     mut-batch-ignore-stop          StopIsFinal violated, as required                generated=2168 distinct=1637 depth=3 1.6s
CAUGHT     mut-batch-wake-ignores-stop    StopIsFinal violated, as required                generated=30323 distinct=13811 depth=5 2.1s
CAUGHT     mut-batch-skip-sends           SkippedWasNotSent violated, as required          generated=2151 distinct=1624 depth=3 1.6s
CAUGHT     mut-batch-hide-refused         EveryRowReportedOnce violated, as required       generated=2846240 distinct=788961 depth=10 12.7s
CAUGHT     mut-batch-drop-in-flight       EveryRowReportedOnce violated, as required       generated=572286 distinct=230955 depth=8 5.2s
CAUGHT     mut-batch-send-unchecked       InvalidBatchSendsNothing violated, as required   generated=264 distinct=264 depth=2 1.6s
CAUGHT     mut-batch-split-take           AppliedAtMostOnce violated, as required          generated=141497 distinct=55297 depth=7 2.7s
CAUGHT     mut-batch-rejected-may-apply   OutcomeIsTruthful violated, as required          generated=2473 distinct=1828 depth=3 2.0s
CAUGHT     mut-batch-output-goes-on       StopIsFinal violated, as required                generated=102235 distinct=38373 depth=6 3.1s
CAUGHT     mut-batch-quit-rejected        OutcomeIsTruthful violated, as required          generated=39034 distinct=16992 depth=5 2.3s
CAUGHT     mut-batch-quit-skipped         SkippedWasNotSent violated, as required          generated=37765 distinct=16506 depth=5 2.5s
CAUGHT     mut-batch-wait-for-reader      QuitEnds violated, as required                   generated=105731 distinct=39439 depth=6 3.0s
CAUGHT     mut-batch-quit-silent          EveryRowReportedOnce violated, as required       generated=8394332 distinct=2331418 depth=12 27.7s
CAUGHT     mut-ambiguous-resend-429       NoBlindResend violated, as required              generated=648 distinct=527 depth=5 1.3s
CAUGHT     mut-ambiguous-own429-applies   NoDuplicateApplication violated, as required     generated=1600 distinct=964 depth=7 1.3s
CAUGHT     mut-ambiguous-trust-first-absence NoDuplicateApplication violated, as required     generated=3151 distinct=1730 depth=9 1.1s
CAUGHT     mut-ambiguous-separate-budgets ReadBudgetBounded violated, as required          generated=4550 distinct=2509 depth=8 2.1s
CAUGHT     mut-ambiguous-reply-refusal    OutcomeTruthful violated, as required            generated=236 distinct=219 depth=4 1.3s
CAUGHT     mut-ambiguous-last-reply       OutcomeTruthful violated, as required            generated=1996 distinct=1209 depth=8 1.4s
```

## Plan apply, 2026-12-24

These runs follow the repair of the read-back of plan apply (`hidden` in `AmbiguousWrite`) and of its second round (`SharedPlan`), each with `node formal/verify.mjs --only ID`. For the runs of `AmbiguousWrite` they replace the results above. Each ended with exit code 4, because the pins of the changed sources waited for their review.

```text
PASS       ambiguous-write                all invariants hold                              generated=12236 distinct=5563 depth=23 1.9s
CAUGHT     planted-resend-after-429       NoDuplicateApplication violated, as required     generated=1983 distinct=1298 depth=7 1.1s
CAUGHT     mut-ambiguous-hidden-absent    NoDuplicateApplication violated, as required     generated=6934 distinct=3523 depth=12 1.2s
CAUGHT     mut-ambiguous-hidden-failed    OutcomeTruthful violated, as required            generated=5309 distinct=2830 depth=11 1.6s
CAUGHT     mut-ambiguous-resend-429       NoBlindResend violated, as required              generated=661 distinct=547 depth=5 1.3s
CAUGHT     mut-ambiguous-own429-applies   NoDuplicateApplication violated, as required     generated=1399 distinct=924 depth=6 1.4s
CAUGHT     mut-ambiguous-trust-first-absence NoDuplicateApplication violated, as required     generated=2959 distinct=1711 depth=8 1.1s
CAUGHT     mut-ambiguous-separate-budgets ReadBudgetBounded violated, as required          generated=5473 distinct=2993 depth=8 1.3s
CAUGHT     mut-ambiguous-reply-refusal    OutcomeTruthful violated, as required            generated=255 distinct=228 depth=4 1.0s
CAUGHT     mut-ambiguous-last-reply       OutcomeTruthful violated, as required            generated=3930 distinct=2166 depth=9 1.2s
PASS       shared-plan                    all invariants hold                              generated=12170 distinct=6974 depth=26 1.5s
CAUGHT     mut-shared-pending-once        LiveOwnerKept violated, as required              generated=3019 distinct=1954 depth=13 1.3s
CAUGHT     mut-shared-false-failed        FailedIsTruthful violated, as required           generated=3686 distinct=2347 depth=14 1.4s
```

## Changed runs of 2026-12-24

The sections above are the record of the revision they name. After it, `WorkPackageComposition`, `WriteRecovery` and `RemoteConfirmation` changed. Every configuration and mutant of these three models and of `ApiKeyConfirmation` ran again, each by itself with `--only`: 12 runs passed, 53 mutants were caught and one run failed. Each run also reported the reviewed-source pins that had drifted. The excerpt has the runs that are new or have another state space.

The review found that two questions can be open for one token. After a yes to one, the reply to a no on the other said that nothing was sent to Clockify, and a closed question offered a new preview of the write that ran. The reply now says so only when its own `consume` found the unused token. `confirm-ask` holds this rule (`NothingSentIsTruthful`), and `mut-ask-reply-unchecked` undoes the repair.

```text
PASS       write-recovery                 all invariants hold                              generated=3489 distinct=100 depth=7 1.7s
PASS       compose-current                all invariants hold                              generated=373 distinct=246 depth=7 2.1s
PASS       compose-ambiguous              all invariants hold                              generated=613 distinct=406 depth=7 1.5s
PASS       confirm-ask                    all invariants hold                              generated=523451 distinct=224674 depth=24 8.2s
CAUGHT     mut-ask-act-without-yes        WriteNeedsYes violated, as required              generated=157643 distinct=76131 depth=12 3.4s
           shortest trace: Initial -> Load -> IssuePrune -> IssueLock -> IssueCred -> IssueQuota -> IssueCommit -> Load -> Read -> Answer -> ConsumeDelete -> Execute
           break: result.ts runs the write after a no
CAUGHT     mut-ask-no-keeps-token         NoUsesUpToken violated, as required              generated=81769 distinct=41676 depth=10 2.3s
           shortest trace: Initial -> Load -> IssuePrune -> IssueLock -> IssueCred -> IssueQuota -> IssueCommit -> Load -> Read -> Answer
           break: result.ts answers a no without consuming the token
CAUGHT     mut-ask-reply-unchecked        NothingSentIsTruthful violated, as required      generated=301153 distinct=136603 depth=14 6.0s
           shortest trace: Initial -> Load -> IssuePrune -> IssueLock -> IssueCred -> IssueQuota -> IssueCommit -> Load -> Load -> Read -> ConsumeDelete -> Execute -> Answer -> ConsumeDelete
           break: result.ts ignores that its consume did not find the token: after a yes to a second question, the reply to a no says that nothing was sent
CAUGHT     mut-write-repeat-used-token    DispatchedWriteRecovery violated, as required    generated=208 distinct=28 depth=3 1.2s
           shortest trace: Initial -> ErrorResult
           break: result.ts offerNewPreview removed (d6915251d reverted): a confirmed call that applied nothing offers itself again with its used token
CAUGHT     mut-write-preview-always       DispatchedWriteRecovery violated, as required    generated=155 distinct=28 depth=3 0.9s
           shortest trace: Initial -> ErrorResult
           break: result.ts offerNewPreview without the retryable check: a write that may have applied reads as not applied
CAUGHT     mut-undoes-used                UsedRecordStays violated, as required            generated=324 distinct=283 depth=6 3.2s
           shortest trace: Initial -> RunStep -> RunStep -> RunStep -> UndoStep
           break: compose.ts rollback() ignores `keep`: the client of a project that may exist is deleted, and the project loses it
## Request lifecycle after 76918e1e

The sections above record the revision `8e1bc5c9`. Commits `968d2b6c`, `88d5ef4e` and `76918e1e` changed `SdkRequestLifecycle`; the first one also changed both of its configurations. On 2026-12-24 each run of `SdkRequestLifecycle`, `RequestLinks` and `IterPages` ran again, one at a time, with `node formal/verify.mjs --only ID`: 4 configurations passed, 87 mutants were caught, 1 control passed. Each command exited 4, because the maintainer had not yet pinned the reviewed sources. There was no anchor drift. The runs of `SdkRequestLifecycle` are those of `76918e1e`. `RequestLinks` and `IterPages` did not change, and their runs are those of `968d2b6c`. These are the configurations and the three new mutants.

```text
PASS       sdk-full                       all invariants hold                              generated=52053449 distinct=21198510 depth=22 134.3s
PASS       iter-pages                     all invariants hold                              generated=10920 distinct=7220 depth=10 1.8s
PASS       request-links                  all invariants hold                              generated=198136 distinct=47676 depth=17 1.9s
PASS       layer-core-eager               all invariants hold                              generated=198136 distinct=47676 depth=17 1.6s
PASS       sdk-deep                       all invariants hold                              generated=83329481 distinct=33393836 depth=22 540.4s
CAUGHT     revert-status-list-not-final   UnlistedStatusEndsCall violated, as required     generated=527808 distinct=392360 depth=6 3.6s
           shortest trace: Initial -> GStart -> CDispatch -> CRespond -> CPost -> GOnCResolved
           break: 82bdc5a99 reverted: runWithRetries leaves the budget open after a status outside retryableStatusCodes, and the loop of the client repeats a 429 that the policy does not list
CAUGHT     revert-check-not-marked        RefusalEvidence violated, as required            generated=10891 distinct=10891 depth=2 1.2s
           shortest trace: Initial -> GStart
           break: d69a8b27f reverted: beforeFirstAttempt puts no NOT_SENT on a failed check of the call, so a write that was never sent is reported as unknown
CAUGHT     revert-queue-full-not-marked   RefusalEvidence violated, as required            generated=83259 distinct=69645 depth=4 2.1s
           shortest trace: Initial -> GStart -> CBlockedBeforeSend -> GOnCRejected
           break: d69a8b27f reverted: dispatchTemplate withdraws the mark of a pacer with a full queue, so a write that was never sent is reported as possibly committed
```

## Shutdown of the HTTP server, 2026-12-24

The drain ends without the deadline when no request runs. These are the runs of `HttpDrain` with the two cuts, each by itself with `--only`.

```text
PASS       drain-current                  all invariants hold                              generated=167373 distinct=59103 depth=33 3.0s
CAUGHT     mut-no-last-cut                IdleDrainEnds violated, as required              generated=385 distinct=209 depth=5 2.6s
CAUGHT     mut-no-body-cut                IdleDrainEnds violated, as required              generated=585 distinct=314 depth=6 2.1s
```
