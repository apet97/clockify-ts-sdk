# Verification results

Source revision `8dfe3f79fa936da4ef35a72e0fecd63f0fe16aa2`. TLC v1.7.4 ran 205 distinct configurations. The runner reported zero `DRIFT`, `FINDING` or `UNEXPECTED` results. Relative to `fe39034e`, this revision changes only a test and the changelog, so the covered sources are those of `fe39034e`.

| Suite | Runs | Generated states | Distinct states | Time | Exit |
| --- | ---: | ---: | ---: | ---: | ---: |
| Default | 17 | 87,439,895 | 7,889,954 | 159.2s | 0 |
| Mutants and controls | 186 | 43,914,196 | 23,273,720 | 195.0s | 0 |
| Deep | 2 | 24,571,544 | 9,598,164 | 84.4s | 0 |

| Mutation suite | Runs | Generated states | Distinct states |
| --- | ---: | ---: | ---: |
| Caught mutants | 181 | 43,286,823 | 23,066,079 |
| Passing controls | 5 | 627,373 | 207,641 |

The counts sum the results for each run. Times are in UTC. The excerpts include the sync test output, TLC revision, verdicts, durations and exit messages.

## Sync tests

Started `2026-12-18T01:36:33Z`. Finished `2026-12-18T01:36:34Z`. Exit code 0.

```text
CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' node --test formal/sync.test.mjs
✔ anchors match distinct ordered source fragments verbatim (0.7955ms)
✔ coverage must name current source symbols and model definitions (0.829167ms)
✔ the skill must identify exactly the runner's sync revision (0.186417ms)
✔ an edit outside the anchors still invalidates the reviewed source (338.451292ms)
✔ generated request code between anchors must match the tracked emitter (2.468625ms)
ℹ tests 5
ℹ suites 0
ℹ pass 5
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 426.28575
```

## Default

Started `2026-12-18T01:36:34Z`. Finished `2026-12-18T01:39:13Z`. Exit code 0.

```text
CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' node formal/verify.mjs
TLC: /Users/15x/.cache/tla2tools/v1.7.4/tla2tools.jar (v1.7.4)   sync commit: 8dfe3f79fa936da4ef35a72e0fecd63f0fe16aa2   runs: 17
PASS       key-verification               all invariants hold                              generated=27011 distinct=4720 depth=15 1.3s
PASS       write-recovery                 all invariants hold                              generated=661 distinct=36 depth=5 1.1s
PASS       api-key-confirm                all invariants hold                              generated=67090317 distinct=609171 depth=21 159.2s
PASS       sdk-full                       all invariants hold                              generated=12587345 distinct=4935113 depth=28 82.7s
PASS       request-links                  all invariants hold                              generated=198136 distinct=47676 depth=17 2.1s
PASS       compose-current                all invariants hold                              generated=379 distinct=250 depth=7 1.3s
PASS       compose-ambiguous              all invariants hold                              generated=1087 distinct=726 depth=7 1.2s
PASS       confirm-race                   all invariants hold                              generated=467856 distinct=200376 depth=24 5.1s
PASS       confirm-read-only              all invariants hold                              generated=117264 distinct=49984 depth=18 4.0s
PASS       confirm-admin                  all invariants hold                              generated=102876 distinct=41384 depth=19 3.7s
PASS       confirm-clients                all invariants hold                              generated=742400 distinct=350256 depth=24 6.0s
PASS       drain-current                  all invariants hold                              generated=94569 distinct=32050 depth=33 2.1s
PASS       batch-run                      all invariants hold                              generated=5980784 distinct=1606528 depth=21 30.1s
PASS       bounded-stream                 all invariants hold                              generated=5684 distinct=2697 depth=25 1.9s
PASS       addon-lifecycle                all invariants hold                              generated=12490 distinct=1743 depth=10 1.4s
PASS       fault-controls                 all invariants hold                              generated=116 distinct=24 depth=4 1.1s
PASS       iter-pages                     all invariants hold                              generated=10920 distinct=7220 depth=10 1.6s
total 159.2s
exit 0 (all clear)
```

## Mutants and controls

Started `2026-12-18T01:39:13Z`. Finished `2026-12-18T01:42:29Z`. Exit code 0.

```text
CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' node formal/verify.mjs --mutants
TLC: /Users/15x/.cache/tla2tools/v1.7.4/tla2tools.jar (v1.7.4)   sync commit: 8dfe3f79fa936da4ef35a72e0fecd63f0fe16aa2   runs: 186
CAUGHT     mut-addon-stale                StaleIgnored violated, as required               generated=1267 distinct=411 depth=5 1.0s
CAUGHT     mut-addon-settings             SettingsPreserveStatus violated, as required     generated=677 distinct=227 depth=5 1.0s
CAUGHT     mut-addon-no-timeout           DispatchBounded violated, as required            generated=2 distinct=2 depth=2 1.0s
CAUGHT     mut-fault-owner                MatchingReadsOnly violated, as required          generated=45 distinct=15 depth=3 1.0s
CAUGHT     mut-fault-target               MatchingReadsOnly violated, as required          generated=39 distinct=15 depth=3 1.0s
CAUGHT     mut-fault-retained             ConsumptionBound violated, as required           generated=39 distinct=14 depth=3 0.9s
CAUGHT     mut-iter-yield-skipped         SkippedNeverYielded violated, as required        generated=192 distinct=172 depth=3 1.1s
CAUGHT     mut-iter-miss-nonadjacent      RepeatedNeverAccepted violated, as required      generated=4761 distinct=3832 depth=9 1.2s
CAUGHT     mut-iter-notify-safety         SafeLimitNeverNotifiesTruncated violated, as required generated=6662 distinct=5474 depth=10 1.2s
CAUGHT     mut-iter-unbounded-seen        SeenBounded violated, as required                generated=14350 distinct=10985 depth=12 1.1s
CAUGHT     mut-iter-truncate-at-cap       EndIsTruthful violated, as required              generated=6643 distinct=5409 depth=10 1.2s
CAUGHT     mut-iter-wrong-first           FirstSeenAccurate violated, as required          generated=4826 distinct=3832 depth=9 1.2s
CAUGHT     mut-iter-extra-request         RequestsWithinLimit violated, as required        generated=698 distinct=505 depth=5 1.0s
CAUGHT     mut-batch-missing-create-id    OutcomeIsTruthful violated, as required          generated=373 distinct=269 depth=3 1.0s
CAUGHT     mut-batch-resend-proxy429      ResentOnlyAfter429 violated, as required         generated=370 distinct=266 depth=3 1.1s
CAUGHT     mut-batch-reject-proxy429      OutcomeIsTruthful violated, as required          generated=370 distinct=266 depth=3 1.0s
CAUGHT     mut-batch-delay-stop           UnknownStopsBatch violated, as required          generated=698 distinct=464 depth=3 1.0s
CAUGHT     mut-batch-resend-unknown       ResentOnlyAfter429 violated, as required         generated=357 distinct=259 depth=3 1.0s
CAUGHT     mut-batch-apply-twice          AppliedAtMostOnce violated, as required          generated=6213 distinct=3180 depth=5 1.3s
CAUGHT     mut-batch-resend-refused       ResentOnlyAfter429 violated, as required         generated=250 distinct=194 depth=3 1.1s
CAUGHT     mut-batch-unbounded-waits      ResentOnlyAfter429 violated, as required         generated=3827 distinct=2029 depth=5 1.3s
CAUGHT     mut-batch-unknown-goes-on      StopIsFinal violated, as required                generated=2788 distinct=1523 depth=4 1.2s
CAUGHT     mut-batch-limit-goes-on        StopIsFinal violated, as required                generated=2280 distinct=1266 depth=4 1.2s
CAUGHT     mut-batch-ignore-stop          StopIsFinal violated, as required                generated=288 distinct=216 depth=3 1.1s
CAUGHT     mut-batch-wake-ignores-stop    StopIsFinal violated, as required                generated=3859 distinct=2044 depth=5 1.1s
CAUGHT     mut-batch-skip-sends           SkippedWasNotSent violated, as required          generated=308 distinct=230 depth=3 0.9s
CAUGHT     mut-batch-hide-refused         EveryRowReportedOnce violated, as required       generated=465448 distinct=146906 depth=10 3.2s
CAUGHT     mut-batch-drop-in-flight       EveryRowReportedOnce violated, as required       generated=82863 distinct=36915 depth=8 1.8s
CAUGHT     mut-batch-send-unchecked       InvalidBatchSendsNothing violated, as required   generated=34 distinct=34 depth=2 1.6s
CAUGHT     mut-batch-split-take           AppliedAtMostOnce violated, as required          generated=21023 distinct=9011 depth=7 1.7s
CAUGHT     mut-batch-rejected-may-apply   OutcomeIsTruthful violated, as required          generated=337 distinct=245 depth=3 1.0s
CAUGHT     mut-batch-output-goes-on       StopIsFinal violated, as required                generated=14324 distinct=6164 depth=6 1.2s
CAUGHT     mut-batch-quit-rejected        OutcomeIsTruthful violated, as required          generated=6275 distinct=3008 depth=5 1.3s
CAUGHT     mut-batch-quit-skipped         SkippedWasNotSent violated, as required          generated=5986 distinct=2885 depth=5 1.1s
CAUGHT     mut-batch-wait-for-reader      QuitEnds violated, as required                   generated=15237 distinct=6435 depth=6 1.4s
CAUGHT     mut-batch-quit-silent          EveryRowReportedOnce violated, as required       generated=1424305 distinct=436552 depth=12 6.2s
CAUGHT     mut-stream-skip-permit         Permits violated, as required                    generated=187 distinct=123 depth=7 1.3s
CAUGHT     mut-stream-running-only        Backpressure violated, as required               generated=278 distinct=175 depth=8 1.2s
CAUGHT     mut-stream-start-after-abort   NoLateStart violated, as required                generated=31 distinct=27 depth=4 1.0s
CAUGHT     mut-stream-start-after-close   NoLateStart violated, as required                generated=338 distinct=214 depth=8 1.0s
CAUGHT     mut-stream-lose-in-flight      EveryStartedYielded violated, as required        generated=75 distinct=51 depth=6 1.0s
CAUGHT     mut-stream-return-no-wait      ReturnWaits violated, as required                generated=450 distinct=267 depth=9 0.9s
CAUGHT     mut-read-only-executes         ReadOnlyNeverDispatches violated, as required    generated=77593 distinct=39742 depth=10 2.6s
CAUGHT     mut-read-only-burns            ReadOnlyKeepsTokens violated, as required        generated=18420 distinct=10847 depth=7 1.7s
CAUGHT     mut-verification-slots         ProbeSlotBound violated, as required             generated=539 distinct=213 depth=6 1.4s
CAUGHT     mut-duplicate-probe            SingleFlight violated, as required               generated=11 distinct=8 depth=3 1.0s
CAUGHT     mut-positive-cache             PositiveCacheHit violated, as required           generated=50 distinct=29 depth=4 1.0s
CAUGHT     mut-negative-cache             NegativeCacheHit violated, as required           generated=39 distinct=23 depth=4 0.8s
CAUGHT     mut-verdict-capacity           VerdictCacheBound violated, as required          generated=92 distinct=58 depth=5 0.8s
CAUGHT     mut-grace-at-start             GraceAtCompletion violated, as required          generated=4530 distinct=1464 depth=9 0.9s
CAUGHT     mut-key-heavy                  OnlyLighterMayDisplace violated, as required     generated=5253 distinct=272 depth=5 1.2s
CAUGHT     mut-key-byte-tie               HeaviestEviction violated, as required           generated=4768 distinct=243 depth=5 1.3s
CAUGHT     mut-key-newest                 HeaviestEviction violated, as required           generated=4650 distinct=239 depth=5 1.4s
CAUGHT     mut-key-scope                  ScopeRespected violated, as required             generated=889 distinct=49 depth=4 1.2s
CAUGHT     mut-key-keep-mismatch          WrongCallBurnsToken violated, as required        generated=889 distinct=49 depth=4 1.0s
CAUGHT     mut-key-reveal-foreign         ConfirmationRecovery violated, as required       generated=594 distinct=43 depth=3 0.9s
CAUGHT     mut-key-retry-unavailable      ConfirmationRecovery violated, as required       generated=87 distinct=18 depth=3 0.9s
CAUGHT     mut-key-remember-consumed      ConfirmationRecovery violated, as required       generated=6033 distinct=315 depth=5 1.3s
CAUGHT     mut-key-remember-unbound       ConfirmationRecovery violated, as required       generated=36065 distinct=1453 depth=6 2.2s
CAUGHT     mut-key-forget-pruned          ConfirmationRecovery violated, as required       generated=35492 distinct=1462 depth=6 2.2s
CAUGHT     mut-key-unbounded-memory       ExpiredMemoryBound violated, as required         generated=1653056 distinct=38354 depth=9 9.0s
CAUGHT     mut-confirm-hide-expiry        ConfirmationRecovery violated, as required       generated=140147 distinct=73313 depth=10 3.4s
CAUGHT     mut-write-drop-ack             DispatchedWriteRecovery violated, as required    generated=20 distinct=10 depth=2 1.2s
CAUGHT     mut-write-unsafe-delay         DispatchedWriteRecovery violated, as required    generated=24 distinct=10 depth=2 1.3s
CAUGHT     mut-write-unmarked             DispatchedWriteRecovery violated, as required    generated=150 distinct=18 depth=3 1.0s
CAUGHT     mut-write-mark-lookup          DispatchedWriteRecovery violated, as required    generated=176 distinct=23 depth=3 0.9s
CAUGHT     mut-write-shared               DispatchedWriteRecovery violated, as required    generated=189 distinct=21 depth=3 1.0s
CAUGHT     mut-write-ignore-mark          DispatchedWriteRecovery violated, as required    generated=162 distinct=19 depth=3 1.1s
CAUGHT     mut-write-keep-write-action    DispatchedWriteRecovery violated, as required    generated=150 distinct=18 depth=3 1.0s
CAUGHT     mut-write-forbidden-drops-read-back DispatchedWriteRecovery violated, as required    generated=158 distinct=20 depth=3 0.9s
CAUGHT     mut-write-repeat-limited-write DispatchedWriteRecovery violated, as required    generated=24 distinct=10 depth=2 0.9s
CAUGHT     mut-key-unverified             VerifiedOwners violated, as required             generated=19 distinct=8 depth=3 1.0s
CAUGHT     mut-key-unbounded              StaleAdmissionBound violated, as required        generated=14615 distinct=646 depth=5 1.5s
CAUGHT     mut-key-negative               NegativeDenied violated, as required             generated=33 distinct=8 depth=3 1.2s
CAUGHT     mut-key-evict-light            HeaviestEviction violated, as required           generated=28198 distinct=1135 depth=6 2.0s
CAUGHT     mut-key-workspace-quota        KeyQuota violated, as required                   generated=795 distinct=48 depth=4 1.3s
CAUGHT     mut-key-refuse-light           FairRefusal violated, as required                generated=4553 distinct=233 depth=5 1.4s
CAUGHT     mut-key-replay                 SingleUse violated, as required                  generated=6151 distinct=315 depth=5 1.7s
CAUGHT     mut-key-foreign                BindingIsolation violated, as required           generated=854 distinct=49 depth=4 1.3s
CAUGHT     mut-key-expiry                 ExpiryRespected violated, as required            generated=6619 distinct=333 depth=5 2.0s
CAUGHT     mut-key-capacity               CapacityBound violated, as required              generated=4678 distinct=251 depth=5 1.6s
CAUGHT     mut-sdk-trust-stream-error     ForeignErrorKeepsStatus violated, as required    generated=168399 distinct=111327 depth=7 6.1s
CAUGHT     mut-sdk-limited-404            Empty404Uncertain violated, as required          generated=170456 distinct=112514 depth=7 6.3s
CAUGHT     mut-sdk-invalid-utf8           StrictDecodeKeepsStatus violated, as required    generated=168432 distinct=111344 depth=7 8.3s
CAUGHT     mut-sdk-accept-raw-error       RawErrorInspected violated, as required          generated=171270 distinct=112989 depth=7 8.8s
CAUGHT     mut-sdk-disable-create-id      CreateIdChecked violated, as required            generated=170101 distinct=112305 depth=7 5.2s
CAUGHT     mut-sdk-ignore-extractor       CreateIdChecked violated, as required            generated=169908 distinct=112201 depth=7 5.4s
CAUGHT     mut-sdk-no-composed-deadline   ComposedAttemptBounded violated, as required     generated=5845 distinct=5316 depth=4 2.0s
CAUGHT     mut-sdk-opt-in-post            NoUnsafeRedispatch violated, as required         generated=799739 distinct=473490 depth=9 10.0s
CAUGHT     mut-sdk-opt-in-patch           NoUnsafeRedispatch violated, as required         generated=233851 distinct=137776 depth=9 4.8s
CAUGHT     mut-sdk-resend-proxy429        NoUnsafeRedispatch violated, as required         generated=1049044 distinct=619828 depth=9 12.9s
CAUGHT     mut-composed-resend-proxy429   UncertainStopsWrites violated, as required       generated=324930 distinct=207241 depth=7 5.2s
CAUGHT     mut-sdk-resend-5xx             UncertainStopsWrites violated, as required       generated=1048853 distinct=619708 depth=9 12.6s
CAUGHT     mut-composed-resend-5xx        NoUnsafeRedispatch violated, as required         generated=324775 distinct=207125 depth=7 6.9s
CAUGHT     mut-sdk-apply-twice            AtMostOneApplication violated, as required       generated=324967 distinct=207237 depth=7 5.8s
CAUGHT     mut-sdk-resend-io              NoUnsafeRedispatch violated, as required         generated=1050104 distinct=620788 depth=9 11.7s
CAUGHT     mut-sdk-resend-connect         NoUnsafeRedispatch violated, as required         generated=1051100 distinct=621343 depth=9 12.5s
CAUGHT     mut-composed-resend-io         UncertainStopsWrites violated, as required       generated=324827 distinct=207149 depth=7 5.2s
CAUGHT     mut-sdk-resend-timeout         UncertainStopsWrites violated, as required       generated=633826 distinct=384999 depth=8 8.0s
CAUGHT     mut-sdk-resend-oversized       UncertainStopsWrites violated, as required       generated=1630073 distinct=930585 depth=10 24.1s
CAUGHT     mut-sdk-resend-decode          UncertainStopsWrites violated, as required       generated=1630076 distinct=930525 depth=10 23.5s
CAUGHT     mut-sdk-resend-missing-id      UncertainStopsWrites violated, as required       generated=1725214 distinct=976263 depth=10 23.6s
CAUGHT     mut-sdk-readback-resends       UncertainStopsWrites violated, as required       generated=4629325 distinct=2257518 depth=13 55.0s
CAUGHT     mut-sdk-readback-third         ReadbackBound violated, as required              generated=584558 distinct=356130 depth=8 9.3s
CAUGHT     mut-sdk-refusal-reused         NoUnsafeRedispatch violated, as required         generated=4656358 distinct=2244703 depth=13 52.4s
CAUGHT     mut-sdk-disabled-429           ComposedRespectsPolicy violated, as required     generated=57894 distinct=46811 depth=5 3.0s
CAUGHT     mut-sdk-borrow-opt-in          GeneratedRespectsPolicy violated, as required    generated=150835 distinct=107940 depth=6 3.5s
CAUGHT     mut-sdk-oversized-429          NoUnsafeRedispatch violated, as required         generated=345892 distinct=220814 depth=7 5.2s
CAUGHT     mut-sdk-reject-at-cap          RefusalInspection violated, as required          generated=19472 distinct=16950 depth=4 2.8s
CAUGHT     mut-sdk-skip-confirm           ReadbackOrder violated, as required              generated=53025 distinct=43450 depth=5 3.0s
CAUGHT     mut-sdk-proxy429-definite      WriteOutcomeSound violated, as required          generated=306500 distinct=196381 depth=7 5.7s
CAUGHT     mut-sdk-incomplete-definite    RefusalEvidence violated, as required            generated=306661 distinct=196450 depth=7 12.7s
CAUGHT     mut-sdk-missing-id-definite    RefusalEvidence violated, as required            generated=369041 distinct=232984 depth=7 15.2s
CAUGHT     mut-sdk-ignore-prior-mark      RefusalEvidence violated, as required            generated=19299 distinct=16952 depth=4 5.7s
CAUGHT     mut-strict-json-success        StrictDecodeKeepsStatus violated, as required    generated=271036 distinct=179057 depth=7 5.8s
CAUGHT     revert-sdk-24                  BodyCutKeepsStatus violated, as required         generated=271009 distinct=179044 depth=7 5.9s
CAUGHT     revert-strict-cut-decode       BodyCutKeepsStatus violated, as required         generated=270999 distinct=179043 depth=7 5.7s
CAUGHT     mut-body-cut-definite          WriteOutcomeSound violated, as required          generated=306588 distinct=196405 depth=7 7.6s
CAUGHT     mut-body-cut-retries-post      NoUnsafeRedispatch violated, as required         generated=1721423 distinct=974020 depth=10 21.2s
CAUGHT     mut-sent-failure-never-sent    WriteOutcomeSound violated, as required          generated=140162 distinct=102216 depth=6 5.0s
CAUGHT     mut-body-cut-retries-write     BodyCutEndsWrite violated, as required           generated=1630527 distinct=930771 depth=10 20.8s
CAUGHT     mut-timeout-ignores-unsent-mark WriteOutcomeSound violated, as required          generated=52090 distinct=42782 depth=5 3.6s
CAUGHT     mut-timeout-retries-answered-write BodyCutEndsWrite violated, as required           generated=1049603 distinct=620481 depth=9 15.7s
CAUGHT     mut-body-timeout-retries-write BodyCutEndsWrite violated, as required           generated=2420274 distinct=1305631 depth=11 23.1s
CAUGHT     revert-sdk-34                  AbandonedResponseIsReleased violated, as required generated=43532 distinct=37086 depth=5 5.5s
CAUGHT     revert-sdk-34-generated        AbandonedResponseIsReleased violated, as required generated=45757 distinct=38567 depth=5 2.8s
CAUGHT     mut-idem-post                  NoUnsafeRedispatch violated, as required         generated=1135010 distinct=666464 depth=9 11.1s
CAUGHT     mut-composed-budget            RetryBudget violated, as required                generated=273969 distinct=180986 depth=7 4.8s
CAUGHT     mut-composed-post              NoUnsafeRedispatch violated, as required         generated=470907 distinct=295475 depth=7 6.7s
CAUGHT     mut-dispatch-after-abort       NoDispatchAfterAbort violated, as required       generated=15037 distinct=13881 depth=4 2.7s
CAUGHT     mut-follow                     AuthStaysOnTrustedOrigin violated, as required   generated=15619 distinct=14339 depth=4 2.5s
CAUGHT     mut-no-host-check              AuthStaysOnTrustedOrigin violated, as required   generated=6586 distinct=6584 depth=3 1.5s
CAUGHT     mut-no-clone                   ReplayIsComplete violated, as required           generated=274591 distinct=180788 depth=7 4.8s
CAUGHT     mut-statusless-definite        WriteOutcomeSound violated, as required          generated=136911 distinct=99732 depth=6 4.2s
CAUGHT     revert-F1                      BlockedRedirectIsTerminal violated, as required  generated=936196 distinct=563898 depth=9 10.7s
CAUGHT     revert-F1-residual             BlockedRedirectIsTerminal violated, as required  generated=933767 distinct=560433 depth=9 10.6s
CAUGHT     revert-sdk-9                   ErrorBodyKeepsStatus violated, as required       generated=270862 distinct=178975 depth=7 4.7s
CAUGHT     mut-body-signal-detached       AbortCancelsPassthroughBody violated, as required generated=542925 distinct=335499 depth=8 6.8s
CAUGHT     links-core-template            AbortReachesTransport violated, as required      generated=2544 distinct=2184 depth=5 1.9s
CAUGHT     links-core-sent                AbortReachesTransport violated, as required      generated=1959 distinct=1710 depth=5 1.0s
CAUGHT     links-property-request         AbortReachesTransport violated, as required      generated=1042 distinct=944 depth=4 1.1s
CAUGHT     links-input                    AbortReachesTransport violated, as required      generated=965 distinct=875 depth=4 1.2s
CAUGHT     links-composed-template        AbortReachesTransport violated, as required      generated=2876 distinct=2438 depth=6 1.3s
CAUGHT     links-composed-sent            AbortReachesTransport violated, as required      generated=2876 distinct=2436 depth=6 1.2s
CAUGHT     links-composed-input           AbortReachesTransport violated, as required      generated=2742 distinct=2319 depth=5 1.1s
CAUGHT     links-single-input             AbortReachesTransport violated, as required      generated=1076 distinct=992 depth=4 1.2s
CAUGHT     links-single-caller            AbortReachesTransport violated, as required      generated=1134 distinct=1041 depth=5 1.2s
CAUGHT     links-core-copy                RetriedBodySurvives violated, as required        generated=1956 distinct=1530 depth=5 1.2s
CAUGHT     links-composed-copy            RetriedBodySurvives violated, as required        generated=8397 distinct=5298 depth=7 1.5s
CAUGHT     links-composed-eager           RetriedBodySurvives violated, as required        generated=530 distinct=490 depth=4 1.5s
CAUGHT     links-retry-cancel             NeverWaitsOnCaller violated, as required         generated=234 distinct=230 depth=3 1.3s
CAUGHT     links-void-cancel              NeverWaitsOnCaller violated, as required         generated=288 distinct=284 depth=3 1.1s
CAUGHT     links-held-response            NeverWaitsOnCaller violated, as required         generated=497 distinct=461 depth=4 1.0s
CAUGHT     links-early-response           UploadIsFreed violated, as required              generated=330 distinct=326 depth=3 1.0s
CAUGHT     links-core-release             UploadIsFreed violated, as required              generated=326 distinct=322 depth=3 1.1s
CAUGHT     links-composed-release         UploadIsFreed violated, as required              generated=476 distinct=444 depth=4 1.0s
CAUGHT     links-core-release-pending     UploadIsFreed violated, as required              generated=230 distinct=226 depth=3 1.1s
CAUGHT     links-composed-release-pending UploadIsFreed violated, as required              generated=474 distinct=442 depth=4 1.2s
CAUGHT     links-composed-release-preflight UploadIsFreed violated, as required              generated=482 distinct=448 depth=4 1.2s
CAUGHT     links-strong-map               NothingOutlivesTheBody violated, as required     generated=486 distinct=451 depth=4 1.3s
PASS       layer-core-eager               all invariants hold                              generated=198136 distinct=47676 depth=17 1.8s
CAUGHT     mut-skip-rollback              CleanNoteIsTruthful violated, as required        generated=99 distinct=85 depth=5 1.1s
CAUGHT     mut-drop-no-undo               CleanNoteIsTruthful violated, as required        generated=83 distinct=73 depth=5 1.2s
CAUGHT     mut-undo-reused                NeverUndoReused violated, as required            generated=49 distinct=49 depth=5 1.1s
CAUGHT     revert-F3                      CleanNoteIsTruthful violated, as required        generated=127 distinct=123 depth=5 0.9s
CAUGHT     mut-ok-drops-possibly-committed OkReceiptIsTruthful violated, as required        generated=315 distinct=287 depth=6 1.0s
CAUGHT     mut-classifier-throw-escapes   StepFailureSettles violated, as required         generated=13 distinct=12 depth=3 1.1s
CAUGHT     mut-split-consume              SingleUse violated, as required                  generated=336027 distinct=152302 depth=15 6.6s
CAUGHT     mut-no-burn                    WrongCallBurnsToken violated, as required        generated=174102 distinct=82854 depth=12 4.7s
CAUGHT     mut-no-owner-predicate         CrossPrincipalIsolation violated, as required    generated=52831 distinct=28171 depth=9 3.7s
CAUGHT     mut-no-oauth-client-predicate  CrossPrincipalIsolation violated, as required    generated=99045 distinct=53643 depth=9 3.9s
CAUGHT     mut-no-principal-lock          QuotaBound violated, as required                 generated=275875 distinct=104055 depth=13 5.4s
CAUGHT     mut-no-expiry-check            ExpiryRespected violated, as required            generated=109346 distinct=54301 depth=11 3.7s
CAUGHT     mut-no-revision-check          DispatchMatchesIssue violated, as required       generated=60620 distinct=25868 depth=12 3.1s
CAUGHT     mut-no-workspace-guards        CrossWorkspaceIsolation violated, as required    generated=60807 distinct=25950 depth=12 2.7s
PASS       layer-workspace-check-alone    all invariants hold                              generated=103702 distinct=41300 depth=19 3.1s
PASS       layer-revision-guard-alone     all invariants hold                              generated=102876 distinct=41384 depth=19 3.0s
CAUGHT     mut-no-entry-gate              LateArrivalsRejected violated, as required       generated=540 distinct=284 depth=6 1.5s
PASS       layer-no-entry-check           all invariants hold                              generated=128090 distinct=45231 depth=33 2.0s
PASS       layer-no-pre-probe-check       all invariants hold                              generated=94569 distinct=32050 depth=33 1.7s
CAUGHT     mut-pool-end-first             PoolEndsLast violated, as required               generated=10 distinct=10 depth=3 1.1s
CAUGHT     revert-F4                      NoAdmissionAfterDrain violated, as required      generated=151 distinct=102 depth=5 1.1s
CAUGHT     revert-F5-cut                  AdmittedRequestsDrain violated, as required      generated=314 distinct=186 depth=6 0.9s
CAUGHT     revert-F5-pool                 PoolOutlivesAdmitted violated, as required       generated=2826 distinct=1345 depth=8 1.0s
CAUGHT     mut-no-handler-wait            PoolOutlivesAdmitted violated, as required       generated=15284 distinct=5544 depth=10 1.2s
CAUGHT     mut-local-deadline-first       AdmittedRequestsDrain violated, as required      generated=271 distinct=171 depth=6 1.1s
total 195.0s
exit 0 (all clear)
```

## Deep

Started `2026-12-18T01:42:29Z`. Finished `2026-12-18T01:43:53Z`. Exit code 0.

```text
CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' node formal/verify.mjs --deep
TLC: /Users/15x/.cache/tla2tools/v1.7.4/tla2tools.jar (v1.7.4)   sync commit: 8dfe3f79fa936da4ef35a72e0fecd63f0fe16aa2   runs: 2
PASS       sdk-deep                       all invariants hold                              generated=14592744 distinct=5871636 depth=28 84.4s
PASS       confirm-deep                   all invariants hold                              generated=9978800 distinct=3726528 depth=26 69.4s
total 84.4s
exit 0 (all clear)
```
