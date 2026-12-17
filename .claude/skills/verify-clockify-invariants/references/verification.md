# Verification results

Source revision `e2508df76915476e5c1c1398d720d30925e598df`. TLC v1.7.4 ran 205 distinct configurations. The runner reported zero `DRIFT`, `FINDING` or `UNEXPECTED` results.

| Suite | Runs | Generated states | Distinct states | Time | Exit |
| --- | ---: | ---: | ---: | ---: | ---: |
| Default | 17 | 87,439,895 | 7,889,954 | 154.3s | 0 |
| Mutants and controls | 186 | 43,912,304 | 23,268,540 | 196.0s | 0 |
| Deep | 2 | 24,571,544 | 9,598,164 | 78.6s | 0 |

| Mutation suite | Runs | Generated states | Distinct states |
| --- | ---: | ---: | ---: |
| Caught mutants | 181 | 43,284,931 | 23,060,899 |
| Passing controls | 5 | 627,373 | 207,641 |

The counts sum the results for each run. Times are in UTC. The excerpts include the sync test output, TLC revision, verdicts, durations and exit messages.

## Sync tests

Started `2026-12-17T20:19:36Z`. Finished `2026-12-17T20:19:36Z`. Exit code 0.

```text
CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' node --test formal/sync.test.mjs
✔ anchors match distinct ordered source fragments verbatim (0.943667ms)
✔ coverage must name current source symbols and model definitions (0.852708ms)
✔ the skill must identify exactly the runner's sync revision (0.194583ms)
✔ an edit outside the anchors still invalidates the reviewed source (331.709208ms)
✔ generated request code between anchors must match the tracked emitter (2.369667ms)
ℹ tests 5
ℹ suites 0
ℹ pass 5
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 420.883542
```

## Default

Started `2026-12-17T20:19:36Z`. Finished `2026-12-17T20:22:11Z`. Exit code 0.

```text
CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' node formal/verify.mjs
TLC: /Users/15x/.cache/tla2tools/v1.7.4/tla2tools.jar (v1.7.4)   sync commit: e2508df76915476e5c1c1398d720d30925e598df   runs: 17
PASS       key-verification               all invariants hold                              generated=27011 distinct=4720 depth=15 1.8s
PASS       write-recovery                 all invariants hold                              generated=661 distinct=36 depth=5 1.1s
PASS       api-key-confirm                all invariants hold                              generated=67090317 distinct=609171 depth=20 154.3s
PASS       sdk-full                       all invariants hold                              generated=12587345 distinct=4935113 depth=28 80.0s
PASS       request-links                  all invariants hold                              generated=198136 distinct=47676 depth=17 2.5s
PASS       compose-current                all invariants hold                              generated=379 distinct=250 depth=7 1.5s
PASS       compose-ambiguous              all invariants hold                              generated=1087 distinct=726 depth=7 1.2s
PASS       confirm-race                   all invariants hold                              generated=467856 distinct=200376 depth=24 5.5s
PASS       confirm-read-only              all invariants hold                              generated=117264 distinct=49984 depth=18 3.5s
PASS       confirm-admin                  all invariants hold                              generated=102876 distinct=41384 depth=19 2.9s
PASS       confirm-clients                all invariants hold                              generated=742400 distinct=350256 depth=24 6.0s
PASS       drain-current                  all invariants hold                              generated=94569 distinct=32050 depth=33 1.8s
PASS       batch-run                      all invariants hold                              generated=5980784 distinct=1606528 depth=21 23.0s
PASS       bounded-stream                 all invariants hold                              generated=5684 distinct=2697 depth=25 1.6s
PASS       addon-lifecycle                all invariants hold                              generated=12490 distinct=1743 depth=10 1.3s
PASS       fault-controls                 all invariants hold                              generated=116 distinct=24 depth=4 1.2s
PASS       iter-pages                     all invariants hold                              generated=10920 distinct=7220 depth=10 1.4s
total 154.3s
exit 0 (all clear)
```

## Mutants and controls

Started `2026-12-17T20:22:11Z`. Finished `2026-12-17T20:25:27Z`. Exit code 0.

```text
CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' node formal/verify.mjs --mutants
TLC: /Users/15x/.cache/tla2tools/v1.7.4/tla2tools.jar (v1.7.4)   sync commit: e2508df76915476e5c1c1398d720d30925e598df   runs: 186
CAUGHT     mut-addon-stale                StaleIgnored violated, as required               generated=862 distinct=292 depth=5 1.0s
CAUGHT     mut-addon-settings             SettingsPreserveStatus violated, as required     generated=1054 distinct=327 depth=5 1.0s
CAUGHT     mut-addon-no-timeout           DispatchBounded violated, as required            generated=2 distinct=2 depth=2 1.0s
CAUGHT     mut-fault-owner                MatchingReadsOnly violated, as required          generated=55 distinct=18 depth=3 1.0s
CAUGHT     mut-fault-target               MatchingReadsOnly violated, as required          generated=40 distinct=16 depth=3 1.2s
CAUGHT     mut-fault-retained             ConsumptionBound violated, as required           generated=47 distinct=16 depth=3 1.2s
CAUGHT     mut-iter-yield-skipped         SkippedNeverYielded violated, as required        generated=182 distinct=167 depth=3 1.3s
CAUGHT     mut-iter-miss-nonadjacent      RepeatedNeverAccepted violated, as required      generated=4762 distinct=3832 depth=9 1.3s
CAUGHT     mut-iter-notify-safety         SafeLimitNeverNotifiesTruncated violated, as required generated=6634 distinct=5448 depth=10 1.2s
CAUGHT     mut-iter-unbounded-seen        SeenBounded violated, as required                generated=14420 distinct=11028 depth=12 1.5s
CAUGHT     mut-iter-truncate-at-cap       EndIsTruthful violated, as required              generated=6705 distinct=5463 depth=10 1.4s
CAUGHT     mut-iter-wrong-first           FirstSeenAccurate violated, as required          generated=4826 distinct=3832 depth=9 1.5s
CAUGHT     mut-iter-extra-request         RequestsWithinLimit violated, as required        generated=714 distinct=508 depth=5 0.9s
CAUGHT     mut-batch-missing-create-id    OutcomeIsTruthful violated, as required          generated=373 distinct=269 depth=3 1.0s
CAUGHT     mut-batch-resend-proxy429      ResentOnlyAfter429 violated, as required         generated=370 distinct=266 depth=3 1.0s
CAUGHT     mut-batch-reject-proxy429      OutcomeIsTruthful violated, as required          generated=364 distinct=266 depth=3 1.0s
CAUGHT     mut-batch-delay-stop           UnknownStopsBatch violated, as required          generated=683 distinct=451 depth=3 0.9s
CAUGHT     mut-batch-resend-unknown       ResentOnlyAfter429 violated, as required         generated=368 distinct=264 depth=3 0.9s
CAUGHT     mut-batch-apply-twice          AppliedAtMostOnce violated, as required          generated=6212 distinct=3176 depth=5 1.1s
CAUGHT     mut-batch-resend-refused       ResentOnlyAfter429 violated, as required         generated=254 distinct=194 depth=3 1.1s
CAUGHT     mut-batch-unbounded-waits      ResentOnlyAfter429 violated, as required         generated=3746 distinct=2003 depth=5 1.1s
CAUGHT     mut-batch-unknown-goes-on      StopIsFinal violated, as required                generated=2830 distinct=1550 depth=4 1.1s
CAUGHT     mut-batch-limit-goes-on        StopIsFinal violated, as required                generated=2321 distinct=1283 depth=4 1.2s
CAUGHT     mut-batch-ignore-stop          StopIsFinal violated, as required                generated=298 distinct=223 depth=3 1.1s
CAUGHT     mut-batch-wake-ignores-stop    StopIsFinal violated, as required                generated=3839 distinct=2031 depth=5 1.3s
CAUGHT     mut-batch-skip-sends           SkippedWasNotSent violated, as required          generated=282 distinct=214 depth=3 1.0s
CAUGHT     mut-batch-hide-refused         EveryRowReportedOnce violated, as required       generated=459416 distinct=145207 depth=10 4.0s
CAUGHT     mut-batch-drop-in-flight       EveryRowReportedOnce violated, as required       generated=83146 distinct=37030 depth=8 2.0s
CAUGHT     mut-batch-send-unchecked       InvalidBatchSendsNothing violated, as required   generated=34 distinct=34 depth=2 1.6s
CAUGHT     mut-batch-split-take           AppliedAtMostOnce violated, as required          generated=20806 distinct=8931 depth=7 1.9s
CAUGHT     mut-batch-rejected-may-apply   OutcomeIsTruthful violated, as required          generated=368 distinct=264 depth=3 1.2s
CAUGHT     mut-batch-output-goes-on       StopIsFinal violated, as required                generated=14109 distinct=6090 depth=6 1.8s
CAUGHT     mut-batch-quit-rejected        OutcomeIsTruthful violated, as required          generated=6185 distinct=2969 depth=5 1.7s
CAUGHT     mut-batch-quit-skipped         SkippedWasNotSent violated, as required          generated=6055 distinct=2915 depth=5 1.4s
CAUGHT     mut-batch-wait-for-reader      QuitEnds violated, as required                   generated=15230 distinct=6435 depth=6 1.7s
CAUGHT     mut-batch-quit-silent          EveryRowReportedOnce violated, as required       generated=1413808 distinct=433528 depth=12 7.2s
CAUGHT     mut-stream-skip-permit         Permits violated, as required                    generated=174 distinct=112 depth=7 1.4s
CAUGHT     mut-stream-running-only        Backpressure violated, as required               generated=267 distinct=171 depth=8 1.3s
CAUGHT     mut-stream-start-after-abort   NoLateStart violated, as required                generated=31 distinct=27 depth=4 1.4s
CAUGHT     mut-stream-start-after-close   NoLateStart violated, as required                generated=340 distinct=211 depth=8 1.4s
CAUGHT     mut-stream-lose-in-flight      EveryStartedYielded violated, as required        generated=63 distinct=36 depth=6 1.4s
CAUGHT     mut-stream-return-no-wait      ReturnWaits violated, as required                generated=439 distinct=261 depth=9 1.0s
CAUGHT     mut-read-only-executes         ReadOnlyNeverDispatches violated, as required    generated=77605 distinct=39746 depth=10 2.9s
CAUGHT     mut-read-only-burns            ReadOnlyKeepsTokens violated, as required        generated=18433 distinct=10851 depth=7 2.2s
CAUGHT     mut-verification-slots         ProbeSlotBound violated, as required             generated=477 distinct=190 depth=6 1.3s
CAUGHT     mut-duplicate-probe            SingleFlight violated, as required               generated=11 distinct=8 depth=3 1.0s
CAUGHT     mut-positive-cache             PositiveCacheHit violated, as required           generated=47 distinct=28 depth=4 0.8s
CAUGHT     mut-negative-cache             NegativeCacheHit violated, as required           generated=77 distinct=41 depth=4 0.8s
CAUGHT     mut-verdict-capacity           VerdictCacheBound violated, as required          generated=95 distinct=57 depth=5 0.9s
CAUGHT     mut-grace-at-start             GraceAtCompletion violated, as required          generated=5059 distinct=1653 depth=9 0.9s
CAUGHT     mut-key-heavy                  OnlyLighterMayDisplace violated, as required     generated=5236 distinct=264 depth=5 1.3s
CAUGHT     mut-key-byte-tie               HeaviestEviction violated, as required           generated=4883 distinct=250 depth=5 1.2s
CAUGHT     mut-key-newest                 HeaviestEviction violated, as required           generated=4650 distinct=239 depth=5 1.6s
CAUGHT     mut-key-scope                  ScopeRespected violated, as required             generated=759 distinct=47 depth=4 1.3s
CAUGHT     mut-key-keep-mismatch          WrongCallBurnsToken violated, as required        generated=889 distinct=49 depth=4 1.1s
CAUGHT     mut-key-reveal-foreign         ConfirmationRecovery violated, as required       generated=724 distinct=47 depth=4 1.0s
CAUGHT     mut-key-retry-unavailable      ConfirmationRecovery violated, as required       generated=87 distinct=18 depth=3 1.0s
CAUGHT     mut-key-remember-consumed      ConfirmationRecovery violated, as required       generated=5983 distinct=323 depth=5 1.3s
CAUGHT     mut-key-remember-unbound       ConfirmationRecovery violated, as required       generated=35247 distinct=1428 depth=6 2.2s
CAUGHT     mut-key-forget-pruned          ConfirmationRecovery violated, as required       generated=35597 distinct=1437 depth=6 2.2s
CAUGHT     mut-key-unbounded-memory       ExpiredMemoryBound violated, as required         generated=1659519 distinct=38458 depth=9 8.6s
CAUGHT     mut-confirm-hide-expiry        ConfirmationRecovery violated, as required       generated=140126 distinct=73308 depth=10 3.4s
CAUGHT     mut-write-drop-ack             DispatchedWriteRecovery violated, as required    generated=20 distinct=10 depth=2 1.2s
CAUGHT     mut-write-unsafe-delay         DispatchedWriteRecovery violated, as required    generated=24 distinct=10 depth=2 1.2s
CAUGHT     mut-write-unmarked             DispatchedWriteRecovery violated, as required    generated=150 distinct=18 depth=3 1.0s
CAUGHT     mut-write-mark-lookup          DispatchedWriteRecovery violated, as required    generated=150 distinct=22 depth=3 1.0s
CAUGHT     mut-write-shared               DispatchedWriteRecovery violated, as required    generated=189 distinct=21 depth=3 0.9s
CAUGHT     mut-write-ignore-mark          DispatchedWriteRecovery violated, as required    generated=150 distinct=18 depth=3 0.9s
CAUGHT     mut-write-keep-write-action    DispatchedWriteRecovery violated, as required    generated=150 distinct=18 depth=3 0.9s
CAUGHT     mut-write-forbidden-drops-read-back DispatchedWriteRecovery violated, as required    generated=158 distinct=20 depth=3 0.9s
CAUGHT     mut-write-repeat-limited-write DispatchedWriteRecovery violated, as required    generated=24 distinct=10 depth=2 0.9s
CAUGHT     mut-key-unverified             VerifiedOwners violated, as required             generated=19 distinct=8 depth=3 1.0s
CAUGHT     mut-key-unbounded              StaleAdmissionBound violated, as required        generated=23969 distinct=1007 depth=5 1.6s
CAUGHT     mut-key-negative               NegativeDenied violated, as required             generated=33 distinct=8 depth=3 1.3s
CAUGHT     mut-key-evict-light            HeaviestEviction violated, as required           generated=27111 distinct=1105 depth=6 1.8s
CAUGHT     mut-key-workspace-quota        KeyQuota violated, as required                   generated=925 distinct=50 depth=4 1.1s
CAUGHT     mut-key-refuse-light           FairRefusal violated, as required                generated=4553 distinct=233 depth=5 1.3s
CAUGHT     mut-key-replay                 SingleUse violated, as required                  generated=6151 distinct=315 depth=5 1.3s
CAUGHT     mut-key-foreign                BindingIsolation violated, as required           generated=854 distinct=49 depth=4 1.0s
CAUGHT     mut-key-expiry                 ExpiryRespected violated, as required            generated=5924 distinct=301 depth=5 1.4s
CAUGHT     mut-key-capacity               CapacityBound violated, as required              generated=4553 distinct=247 depth=5 1.2s
CAUGHT     mut-sdk-trust-stream-error     ForeignErrorKeepsStatus violated, as required    generated=168325 distinct=111271 depth=7 3.5s
CAUGHT     mut-sdk-limited-404            Empty404Uncertain violated, as required          generated=170215 distinct=112362 depth=7 3.4s
CAUGHT     mut-sdk-invalid-utf8           StrictDecodeKeepsStatus violated, as required    generated=168476 distinct=111368 depth=7 4.0s
CAUGHT     mut-sdk-accept-raw-error       RawErrorInspected violated, as required          generated=171517 distinct=113135 depth=7 4.2s
CAUGHT     mut-sdk-disable-create-id      CreateIdChecked violated, as required            generated=170031 distinct=112274 depth=7 4.5s
CAUGHT     mut-sdk-ignore-extractor       CreateIdChecked violated, as required            generated=169793 distinct=112159 depth=7 4.3s
CAUGHT     mut-sdk-no-composed-deadline   ComposedAttemptBounded violated, as required     generated=5826 distinct=5300 depth=4 3.0s
CAUGHT     mut-sdk-opt-in-post            NoUnsafeRedispatch violated, as required         generated=799811 distinct=473530 depth=9 10.5s
CAUGHT     mut-sdk-opt-in-patch           NoUnsafeRedispatch violated, as required         generated=234173 distinct=137969 depth=9 5.1s
CAUGHT     mut-sdk-resend-proxy429        NoUnsafeRedispatch violated, as required         generated=1048446 distinct=619503 depth=9 11.9s
CAUGHT     mut-composed-resend-proxy429   UncertainStopsWrites violated, as required       generated=324658 distinct=207046 depth=7 5.8s
CAUGHT     mut-sdk-resend-5xx             UncertainStopsWrites violated, as required       generated=1049013 distinct=619809 depth=9 11.5s
CAUGHT     mut-composed-resend-5xx        NoUnsafeRedispatch violated, as required         generated=324836 distinct=207155 depth=7 5.8s
CAUGHT     mut-sdk-apply-twice            AtMostOneApplication violated, as required       generated=325170 distinct=207357 depth=7 5.1s
CAUGHT     mut-sdk-resend-io              NoUnsafeRedispatch violated, as required         generated=1050146 distinct=620807 depth=9 12.8s
CAUGHT     mut-sdk-resend-connect         NoUnsafeRedispatch violated, as required         generated=1050470 distinct=620987 depth=9 12.7s
CAUGHT     mut-composed-resend-io         UncertainStopsWrites violated, as required       generated=324826 distinct=207154 depth=7 5.7s
CAUGHT     mut-sdk-resend-timeout         UncertainStopsWrites violated, as required       generated=633520 distinct=384825 depth=8 8.7s
CAUGHT     mut-sdk-resend-oversized       UncertainStopsWrites violated, as required       generated=1630174 distinct=930646 depth=10 22.6s
CAUGHT     mut-sdk-resend-decode          UncertainStopsWrites violated, as required       generated=1630465 distinct=930698 depth=10 22.1s
CAUGHT     mut-sdk-resend-missing-id      UncertainStopsWrites violated, as required       generated=1726411 distinct=976833 depth=10 23.5s
CAUGHT     mut-sdk-readback-resends       UncertainStopsWrites violated, as required       generated=4634268 distinct=2259395 depth=13 53.8s
CAUGHT     mut-sdk-readback-third         ReadbackBound violated, as required              generated=584482 distinct=356081 depth=8 14.5s
CAUGHT     mut-sdk-refusal-reused         NoUnsafeRedispatch violated, as required         generated=4656440 distinct=2244756 depth=13 50.8s
CAUGHT     mut-sdk-disabled-429           ComposedRespectsPolicy violated, as required     generated=57856 distinct=46775 depth=5 3.4s
CAUGHT     mut-sdk-borrow-opt-in          GeneratedRespectsPolicy violated, as required    generated=150698 distinct=107857 depth=6 5.8s
CAUGHT     mut-sdk-oversized-429          NoUnsafeRedispatch violated, as required         generated=345902 distinct=220825 depth=7 7.5s
CAUGHT     mut-sdk-reject-at-cap          RefusalInspection violated, as required          generated=19484 distinct=16960 depth=4 3.1s
CAUGHT     mut-sdk-skip-confirm           ReadbackOrder violated, as required              generated=53004 distinct=43439 depth=5 3.7s
CAUGHT     mut-sdk-proxy429-definite      WriteOutcomeSound violated, as required          generated=306348 distinct=196280 depth=7 6.4s
CAUGHT     mut-sdk-incomplete-definite    RefusalEvidence violated, as required            generated=306374 distinct=196289 depth=7 7.1s
CAUGHT     mut-sdk-missing-id-definite    RefusalEvidence violated, as required            generated=369008 distinct=232970 depth=7 8.2s
CAUGHT     mut-sdk-ignore-prior-mark      RefusalEvidence violated, as required            generated=19319 distinct=16969 depth=4 3.3s
CAUGHT     mut-strict-json-success        StrictDecodeKeepsStatus violated, as required    generated=271004 distinct=179038 depth=7 5.6s
CAUGHT     revert-sdk-24                  BodyCutKeepsStatus violated, as required         generated=271012 distinct=179048 depth=7 5.5s
CAUGHT     revert-strict-cut-decode       BodyCutKeepsStatus violated, as required         generated=271016 distinct=179046 depth=7 6.4s
CAUGHT     mut-body-cut-definite          WriteOutcomeSound violated, as required          generated=306551 distinct=196391 depth=7 8.2s
CAUGHT     mut-body-cut-retries-post      NoUnsafeRedispatch violated, as required         generated=1720996 distinct=973828 depth=10 24.2s
CAUGHT     mut-sent-failure-never-sent    WriteOutcomeSound violated, as required          generated=139924 distinct=102078 depth=6 5.9s
CAUGHT     mut-body-cut-retries-write     BodyCutEndsWrite violated, as required           generated=1630540 distinct=930768 depth=10 20.8s
CAUGHT     mut-timeout-ignores-unsent-mark WriteOutcomeSound violated, as required          generated=52128 distinct=42801 depth=5 3.1s
CAUGHT     mut-timeout-retries-answered-write BodyCutEndsWrite violated, as required           generated=1049983 distinct=620685 depth=9 16.7s
CAUGHT     mut-body-timeout-retries-write BodyCutEndsWrite violated, as required           generated=2419697 distinct=1305341 depth=11 27.4s
CAUGHT     revert-sdk-34                  AbandonedResponseIsReleased violated, as required generated=43532 distinct=37086 depth=5 3.2s
CAUGHT     revert-sdk-34-generated        AbandonedResponseIsReleased violated, as required generated=42365 distinct=36322 depth=5 2.9s
CAUGHT     mut-idem-post                  NoUnsafeRedispatch violated, as required         generated=1133949 distinct=665882 depth=9 12.7s
CAUGHT     mut-composed-budget            RetryBudget violated, as required                generated=273804 distinct=180907 depth=7 6.0s
CAUGHT     mut-composed-post              NoUnsafeRedispatch violated, as required         generated=470534 distinct=295253 depth=7 7.4s
CAUGHT     mut-dispatch-after-abort       NoDispatchAfterAbort violated, as required       generated=15051 distinct=13894 depth=4 2.1s
CAUGHT     mut-follow                     AuthStaysOnTrustedOrigin violated, as required   generated=15622 distinct=14342 depth=4 2.3s
CAUGHT     mut-no-host-check              AuthStaysOnTrustedOrigin violated, as required   generated=6593 distinct=6590 depth=3 2.0s
CAUGHT     mut-no-clone                   ReplayIsComplete violated, as required           generated=274439 distinct=180721 depth=7 5.2s
CAUGHT     mut-statusless-definite        WriteOutcomeSound violated, as required          generated=137029 distinct=99799 depth=6 4.2s
CAUGHT     revert-F1                      BlockedRedirectIsTerminal violated, as required  generated=936172 distinct=563891 depth=9 9.7s
CAUGHT     revert-F1-residual             BlockedRedirectIsTerminal violated, as required  generated=934011 distinct=560580 depth=9 9.3s
CAUGHT     revert-sdk-9                   ErrorBodyKeepsStatus violated, as required       generated=270847 distinct=178967 depth=7 4.7s
CAUGHT     mut-body-signal-detached       AbortCancelsPassthroughBody violated, as required generated=543084 distinct=335555 depth=8 6.5s
CAUGHT     links-core-template            AbortReachesTransport violated, as required      generated=2544 distinct=2184 depth=5 1.7s
CAUGHT     links-core-sent                AbortReachesTransport violated, as required      generated=1966 distinct=1715 depth=5 1.5s
CAUGHT     links-property-request         AbortReachesTransport violated, as required      generated=1040 distinct=944 depth=4 1.4s
CAUGHT     links-input                    AbortReachesTransport violated, as required      generated=965 distinct=875 depth=4 1.4s
CAUGHT     links-composed-template        AbortReachesTransport violated, as required      generated=2876 distinct=2438 depth=6 1.7s
CAUGHT     links-composed-sent            AbortReachesTransport violated, as required      generated=2880 distinct=2439 depth=6 1.5s
CAUGHT     links-composed-input           AbortReachesTransport violated, as required      generated=2738 distinct=2316 depth=5 1.7s
CAUGHT     links-single-input             AbortReachesTransport violated, as required      generated=1062 distinct=978 depth=4 1.7s
CAUGHT     links-single-caller            AbortReachesTransport violated, as required      generated=1143 distinct=1047 depth=5 1.6s
CAUGHT     links-core-copy                RetriedBodySurvives violated, as required        generated=1999 distinct=1557 depth=5 1.6s
CAUGHT     links-composed-copy            RetriedBodySurvives violated, as required        generated=8381 distinct=5292 depth=7 1.9s
CAUGHT     links-composed-eager           RetriedBodySurvives violated, as required        generated=530 distinct=490 depth=4 1.6s
CAUGHT     links-retry-cancel             NeverWaitsOnCaller violated, as required         generated=238 distinct=234 depth=3 1.4s
CAUGHT     links-void-cancel              NeverWaitsOnCaller violated, as required         generated=288 distinct=284 depth=3 1.2s
CAUGHT     links-held-response            NeverWaitsOnCaller violated, as required         generated=494 distinct=458 depth=4 1.3s
CAUGHT     links-early-response           UploadIsFreed violated, as required              generated=330 distinct=326 depth=3 1.2s
CAUGHT     links-core-release             UploadIsFreed violated, as required              generated=326 distinct=322 depth=3 1.2s
CAUGHT     links-composed-release         UploadIsFreed violated, as required              generated=476 distinct=444 depth=4 1.3s
CAUGHT     links-core-release-pending     UploadIsFreed violated, as required              generated=230 distinct=226 depth=3 1.2s
CAUGHT     links-composed-release-pending UploadIsFreed violated, as required              generated=474 distinct=442 depth=4 1.3s
CAUGHT     links-composed-release-preflight UploadIsFreed violated, as required              generated=482 distinct=448 depth=4 1.4s
CAUGHT     links-strong-map               NothingOutlivesTheBody violated, as required     generated=482 distinct=448 depth=4 1.4s
PASS       layer-core-eager               all invariants hold                              generated=198136 distinct=47676 depth=17 2.0s
CAUGHT     mut-skip-rollback              CleanNoteIsTruthful violated, as required        generated=99 distinct=85 depth=5 1.2s
CAUGHT     mut-drop-no-undo               CleanNoteIsTruthful violated, as required        generated=95 distinct=85 depth=5 1.3s
CAUGHT     mut-undo-reused                NeverUndoReused violated, as required            generated=89 distinct=89 depth=5 1.2s
CAUGHT     revert-F3                      CleanNoteIsTruthful violated, as required        generated=98 distinct=91 depth=5 0.9s
CAUGHT     mut-ok-drops-possibly-committed OkReceiptIsTruthful violated, as required        generated=220 distinct=209 depth=6 1.3s
CAUGHT     mut-classifier-throw-escapes   StepFailureSettles violated, as required         generated=13 distinct=12 depth=3 1.2s
CAUGHT     mut-split-consume              SingleUse violated, as required                  generated=338485 distinct=153349 depth=15 9.2s
CAUGHT     mut-no-burn                    WrongCallBurnsToken violated, as required        generated=174334 distinct=82959 depth=12 5.6s
CAUGHT     mut-no-owner-predicate         CrossPrincipalIsolation violated, as required    generated=52816 distinct=28164 depth=9 4.2s
CAUGHT     mut-no-oauth-client-predicate  CrossPrincipalIsolation violated, as required    generated=99049 distinct=53645 depth=9 4.5s
CAUGHT     mut-no-principal-lock          QuotaBound violated, as required                 generated=276218 distinct=104149 depth=13 6.7s
CAUGHT     mut-no-expiry-check            ExpiryRespected violated, as required            generated=109288 distinct=54272 depth=11 4.3s
CAUGHT     mut-no-revision-check          DispatchMatchesIssue violated, as required       generated=61916 distinct=26314 depth=12 3.5s
CAUGHT     mut-no-workspace-guards        CrossWorkspaceIsolation violated, as required    generated=61844 distinct=26287 depth=12 2.8s
PASS       layer-workspace-check-alone    all invariants hold                              generated=103702 distinct=41300 depth=19 3.4s
PASS       layer-revision-guard-alone     all invariants hold                              generated=102876 distinct=41384 depth=19 3.2s
CAUGHT     mut-no-entry-gate              LateArrivalsRejected violated, as required       generated=544 distinct=286 depth=6 1.3s
PASS       layer-no-entry-check           all invariants hold                              generated=128090 distinct=45231 depth=33 2.1s
PASS       layer-no-pre-probe-check       all invariants hold                              generated=94569 distinct=32050 depth=33 1.7s
CAUGHT     mut-pool-end-first             PoolEndsLast violated, as required               generated=10 distinct=10 depth=3 1.2s
CAUGHT     revert-F4                      NoAdmissionAfterDrain violated, as required      generated=167 distinct=112 depth=5 1.2s
CAUGHT     revert-F5-cut                  AdmittedRequestsDrain violated, as required      generated=279 distinct=166 depth=6 0.9s
CAUGHT     revert-F5-pool                 PoolOutlivesAdmitted violated, as required       generated=2867 distinct=1342 depth=8 1.1s
CAUGHT     mut-no-handler-wait            PoolOutlivesAdmitted violated, as required       generated=11593 distinct=4331 depth=10 1.5s
CAUGHT     mut-local-deadline-first       AdmittedRequestsDrain violated, as required      generated=270 distinct=166 depth=6 1.4s
total 196.0s
exit 0 (all clear)
```

## Deep

Started `2026-12-17T20:25:27Z`. Finished `2026-12-17T20:26:46Z`. Exit code 0.

```text
CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' node formal/verify.mjs --deep
TLC: /Users/15x/.cache/tla2tools/v1.7.4/tla2tools.jar (v1.7.4)   sync commit: e2508df76915476e5c1c1398d720d30925e598df   runs: 2
PASS       sdk-deep                       all invariants hold                              generated=14592744 distinct=5871636 depth=28 78.6s
PASS       confirm-deep                   all invariants hold                              generated=9978800 distinct=3726528 depth=26 59.6s
total 78.6s
exit 0 (all clear)
```
