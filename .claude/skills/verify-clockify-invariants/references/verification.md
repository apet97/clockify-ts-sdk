# Verification results

Source revision `777350b0902cdb2ce676cecdd0a139e7ff738c92`. TLC v1.7.4 ran 204 distinct configurations. The runner reported zero `DRIFT`, `FINDING` or `UNEXPECTED` results.

| Suite | Runs | Generated states | Distinct states | Time | Exit |
| --- | ---: | ---: | ---: | ---: | ---: |
| Default | 17 | 87,439,871 | 7,889,942 | 120.8s | 0 |
| Mutants and controls | 185 | 43,939,058 | 23,277,671 | 132.8s | 0 |
| Deep | 2 | 24,571,544 | 9,598,164 | 51.0s | 0 |

| Mutation suite | Runs | Generated states | Distinct states |
| --- | ---: | ---: | ---: |
| Caught mutants | 180 | 43,311,709 | 23,070,042 |
| Passing controls | 5 | 627,349 | 207,629 |

The counts sum the results for each run. Times are in UTC. The excerpts include the sync test output, TLC revision, verdicts, durations and exit messages.

## Sync tests

Started `2026-12-16T12:44:22Z`. Finished `2026-12-16T12:44:23Z`. Exit code 0.

```text
CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' node --test formal/sync.test.mjs
✔ anchors match distinct ordered source fragments verbatim (0.439417ms)
✔ coverage must name current source symbols and model definitions (0.75325ms)
✔ the skill must identify exactly the runner's sync revision (0.186208ms)
✔ an edit outside the anchors still invalidates the reviewed source (329.069875ms)
✔ generated request code between anchors must match the tracked emitter (2.624291ms)
ℹ tests 5
ℹ suites 0
ℹ pass 5
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 413.871583
```

## Default

Started `2026-12-16T12:40:08Z`. Finished `2026-12-16T12:42:09Z`. Exit code 0.

```text
CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' node formal/verify.mjs
TLC: /Users/15x/.cache/tla2tools/v1.7.4/tla2tools.jar (v1.7.4)   sync commit: 777350b0902cdb2ce676cecdd0a139e7ff738c92   runs: 17
PASS       key-verification               all invariants hold                              generated=27011 distinct=4720 depth=15 1.4s
PASS       write-recovery                 all invariants hold                              generated=661 distinct=36 depth=5 1.1s
PASS       api-key-confirm                all invariants hold                              generated=67090317 distinct=609171 depth=21 120.8s
PASS       sdk-full                       all invariants hold                              generated=12587345 distinct=4935113 depth=28 62.5s
PASS       request-links                  all invariants hold                              generated=198112 distinct=47664 depth=17 2.0s
PASS       compose-current                all invariants hold                              generated=379 distinct=250 depth=7 1.2s
PASS       compose-ambiguous              all invariants hold                              generated=1087 distinct=726 depth=7 1.2s
PASS       confirm-race                   all invariants hold                              generated=467856 distinct=200376 depth=24 4.5s
PASS       confirm-read-only              all invariants hold                              generated=117264 distinct=49984 depth=18 3.1s
PASS       confirm-admin                  all invariants hold                              generated=102876 distinct=41384 depth=19 2.7s
PASS       confirm-clients                all invariants hold                              generated=742400 distinct=350256 depth=24 5.2s
PASS       drain-current                  all invariants hold                              generated=94569 distinct=32050 depth=33 1.8s
PASS       batch-run                      all invariants hold                              generated=5980784 distinct=1606528 depth=21 22.4s
PASS       bounded-stream                 all invariants hold                              generated=5684 distinct=2697 depth=25 1.6s
PASS       addon-lifecycle                all invariants hold                              generated=12490 distinct=1743 depth=10 1.3s
PASS       fault-controls                 all invariants hold                              generated=116 distinct=24 depth=4 1.1s
PASS       iter-pages                     all invariants hold                              generated=10920 distinct=7220 depth=10 1.6s
total 120.8s
exit 0 (all clear)
```

## Mutants and controls

Started `2026-12-16T12:42:09Z`. Finished `2026-12-16T12:44:22Z`. Exit code 0.

```text
CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' node formal/verify.mjs --mutants
TLC: /Users/15x/.cache/tla2tools/v1.7.4/tla2tools.jar (v1.7.4)   sync commit: 777350b0902cdb2ce676cecdd0a139e7ff738c92   runs: 185
CAUGHT     mut-addon-stale                StaleIgnored violated, as required               generated=1226 distinct=395 depth=5 1.1s
CAUGHT     mut-addon-settings             SettingsPreserveStatus violated, as required     generated=553 distinct=196 depth=5 1.0s
CAUGHT     mut-addon-no-timeout           DispatchBounded violated, as required            generated=2 distinct=2 depth=2 1.0s
CAUGHT     mut-fault-owner                MatchingReadsOnly violated, as required          generated=54 distinct=18 depth=3 1.0s
CAUGHT     mut-fault-target               MatchingReadsOnly violated, as required          generated=39 distinct=15 depth=3 1.0s
CAUGHT     mut-fault-retained             ConsumptionBound violated, as required           generated=47 distinct=16 depth=3 1.0s
CAUGHT     mut-iter-yield-skipped         SkippedNeverYielded violated, as required        generated=180 distinct=166 depth=3 1.0s
CAUGHT     mut-iter-miss-nonadjacent      RepeatedNeverAccepted violated, as required      generated=4762 distinct=3832 depth=9 1.1s
CAUGHT     mut-iter-notify-safety         SafeLimitNeverNotifiesTruncated violated, as required generated=6531 distinct=5355 depth=10 1.3s
CAUGHT     mut-iter-unbounded-seen        SeenBounded violated, as required                generated=14370 distinct=10972 depth=12 1.3s
CAUGHT     mut-iter-truncate-at-cap       EndIsTruthful violated, as required              generated=6687 distinct=5449 depth=10 1.3s
CAUGHT     mut-iter-wrong-first           FirstSeenAccurate violated, as required          generated=4826 distinct=3832 depth=9 1.4s
CAUGHT     mut-iter-extra-request         RequestsWithinLimit violated, as required        generated=754 distinct=531 depth=5 1.0s
CAUGHT     mut-batch-missing-create-id    OutcomeIsTruthful violated, as required          generated=384 distinct=274 depth=3 1.0s
CAUGHT     mut-batch-resend-proxy429      ResentOnlyAfter429 violated, as required         generated=370 distinct=266 depth=3 1.1s
CAUGHT     mut-batch-reject-proxy429      OutcomeIsTruthful violated, as required          generated=359 distinct=261 depth=3 1.0s
CAUGHT     mut-batch-delay-stop           UnknownStopsBatch violated, as required          generated=698 distinct=464 depth=3 0.9s
CAUGHT     mut-batch-resend-unknown       ResentOnlyAfter429 violated, as required         generated=357 distinct=259 depth=3 1.0s
CAUGHT     mut-batch-apply-twice          AppliedAtMostOnce violated, as required          generated=6500 distinct=3295 depth=5 1.2s
CAUGHT     mut-batch-resend-refused       ResentOnlyAfter429 violated, as required         generated=254 distinct=194 depth=3 1.0s
CAUGHT     mut-batch-unbounded-waits      ResentOnlyAfter429 violated, as required         generated=3801 distinct=2033 depth=5 1.0s
CAUGHT     mut-batch-unknown-goes-on      StopIsFinal violated, as required                generated=2834 distinct=1552 depth=4 1.0s
CAUGHT     mut-batch-limit-goes-on        StopIsFinal violated, as required                generated=2279 distinct=1265 depth=4 1.1s
CAUGHT     mut-batch-ignore-stop          StopIsFinal violated, as required                generated=298 distinct=223 depth=3 1.0s
CAUGHT     mut-batch-wake-ignores-stop    StopIsFinal violated, as required                generated=3879 distinct=2053 depth=5 1.1s
CAUGHT     mut-batch-skip-sends           SkippedWasNotSent violated, as required          generated=297 distinct=222 depth=3 0.9s
CAUGHT     mut-batch-hide-refused         EveryRowReportedOnce violated, as required       generated=465608 distinct=146965 depth=10 3.0s
CAUGHT     mut-batch-drop-in-flight       EveryRowReportedOnce violated, as required       generated=82854 distinct=36909 depth=8 1.7s
CAUGHT     mut-batch-send-unchecked       InvalidBatchSendsNothing violated, as required   generated=34 distinct=34 depth=2 1.4s
CAUGHT     mut-batch-split-take           AppliedAtMostOnce violated, as required          generated=21892 distinct=9322 depth=7 1.6s
CAUGHT     mut-batch-rejected-may-apply   OutcomeIsTruthful violated, as required          generated=368 distinct=264 depth=3 0.9s
CAUGHT     mut-batch-output-goes-on       StopIsFinal violated, as required                generated=14034 distinct=6078 depth=6 1.2s
CAUGHT     mut-batch-quit-rejected        OutcomeIsTruthful violated, as required          generated=6045 distinct=2910 depth=5 1.2s
CAUGHT     mut-batch-quit-skipped         SkippedWasNotSent violated, as required          generated=5946 distinct=2872 depth=5 1.1s
CAUGHT     mut-batch-wait-for-reader      QuitEnds violated, as required                   generated=14686 distinct=6269 depth=6 1.2s
CAUGHT     mut-batch-quit-silent          EveryRowReportedOnce violated, as required       generated=1431528 distinct=438834 depth=12 5.5s
CAUGHT     mut-stream-skip-permit         Permits violated, as required                    generated=179 distinct=113 depth=7 1.0s
CAUGHT     mut-stream-running-only        Backpressure violated, as required               generated=277 distinct=176 depth=8 1.0s
CAUGHT     mut-stream-start-after-abort   NoLateStart violated, as required                generated=30 distinct=27 depth=4 1.0s
CAUGHT     mut-stream-start-after-close   NoLateStart violated, as required                generated=319 distinct=201 depth=8 0.9s
CAUGHT     mut-stream-lose-in-flight      EveryStartedYielded violated, as required        generated=68 distinct=49 depth=5 0.9s
CAUGHT     mut-stream-return-no-wait      ReturnWaits violated, as required                generated=321 distinct=198 depth=9 0.9s
CAUGHT     mut-read-only-executes         ReadOnlyNeverDispatches violated, as required    generated=77599 distinct=39744 depth=10 2.5s
CAUGHT     mut-read-only-burns            ReadOnlyKeepsTokens violated, as required        generated=18430 distinct=10850 depth=7 1.8s
CAUGHT     mut-verification-slots         ProbeSlotBound violated, as required             generated=498 distinct=198 depth=6 1.4s
CAUGHT     mut-duplicate-probe            SingleFlight violated, as required               generated=11 distinct=8 depth=3 0.9s
CAUGHT     mut-positive-cache             PositiveCacheHit violated, as required           generated=46 distinct=27 depth=4 0.9s
CAUGHT     mut-negative-cache             NegativeCacheHit violated, as required           generated=74 distinct=41 depth=5 0.8s
CAUGHT     mut-verdict-capacity           VerdictCacheBound violated, as required          generated=101 distinct=59 depth=5 0.8s
CAUGHT     mut-grace-at-start             GraceAtCompletion violated, as required          generated=4715 distinct=1553 depth=9 0.9s
CAUGHT     mut-key-heavy                  OnlyLighterMayDisplace violated, as required     generated=5110 distinct=262 depth=5 1.3s
CAUGHT     mut-key-byte-tie               HeaviestEviction violated, as required           generated=4883 distinct=250 depth=5 1.3s
CAUGHT     mut-key-newest                 HeaviestEviction violated, as required           generated=4901 distinct=254 depth=5 1.3s
CAUGHT     mut-key-scope                  ScopeRespected violated, as required             generated=889 distinct=49 depth=4 1.1s
CAUGHT     mut-key-keep-mismatch          WrongCallBurnsToken violated, as required        generated=889 distinct=49 depth=4 0.9s
CAUGHT     mut-key-reveal-foreign         ConfirmationRecovery violated, as required       generated=854 distinct=49 depth=4 0.9s
CAUGHT     mut-key-retry-unavailable      ConfirmationRecovery violated, as required       generated=87 distinct=18 depth=3 0.9s
CAUGHT     mut-key-remember-consumed      ConfirmationRecovery violated, as required       generated=6161 distinct=321 depth=5 1.1s
CAUGHT     mut-key-remember-unbound       ConfirmationRecovery violated, as required       generated=35569 distinct=1436 depth=6 1.8s
CAUGHT     mut-key-forget-pruned          ConfirmationRecovery violated, as required       generated=36316 distinct=1470 depth=6 1.8s
CAUGHT     mut-key-unbounded-memory       ExpiredMemoryBound violated, as required         generated=1657886 distinct=38336 depth=9 7.5s
CAUGHT     mut-confirm-hide-expiry        ConfirmationRecovery violated, as required       generated=140151 distinct=73314 depth=10 2.9s
CAUGHT     mut-write-drop-ack             DispatchedWriteRecovery violated, as required    generated=20 distinct=10 depth=2 1.3s
CAUGHT     mut-write-unsafe-delay         DispatchedWriteRecovery violated, as required    generated=24 distinct=10 depth=2 1.3s
CAUGHT     mut-write-unmarked             DispatchedWriteRecovery violated, as required    generated=150 distinct=18 depth=3 0.9s
CAUGHT     mut-write-mark-lookup          DispatchedWriteRecovery violated, as required    generated=176 distinct=23 depth=3 0.9s
CAUGHT     mut-write-shared               DispatchedWriteRecovery violated, as required    generated=189 distinct=21 depth=3 0.8s
CAUGHT     mut-write-ignore-mark          DispatchedWriteRecovery violated, as required    generated=192 distinct=21 depth=3 1.0s
CAUGHT     mut-write-keep-write-action    DispatchedWriteRecovery violated, as required    generated=192 distinct=21 depth=3 0.9s
CAUGHT     mut-write-forbidden-drops-read-back DispatchedWriteRecovery violated, as required    generated=179 distinct=22 depth=3 0.9s
CAUGHT     mut-write-repeat-limited-write DispatchedWriteRecovery violated, as required    generated=24 distinct=10 depth=2 0.9s
CAUGHT     mut-key-unverified             VerifiedOwners violated, as required             generated=19 distinct=8 depth=3 0.9s
CAUGHT     mut-key-unbounded              StaleAdmissionBound violated, as required        generated=21944 distinct=923 depth=5 1.4s
CAUGHT     mut-key-negative               NegativeDenied violated, as required             generated=33 distinct=8 depth=3 1.1s
CAUGHT     mut-key-evict-light            HeaviestEviction violated, as required           generated=27334 distinct=1108 depth=6 1.7s
CAUGHT     mut-key-workspace-quota        KeyQuota violated, as required                   generated=1046 distinct=58 depth=4 1.2s
CAUGHT     mut-key-refuse-light           FairRefusal violated, as required                generated=4682 distinct=240 depth=5 1.1s
CAUGHT     mut-key-replay                 SingleUse violated, as required                  generated=6728 distinct=342 depth=5 1.2s
CAUGHT     mut-key-foreign                BindingIsolation violated, as required           generated=854 distinct=49 depth=4 1.1s
CAUGHT     mut-key-expiry                 ExpiryRespected violated, as required            generated=6399 distinct=317 depth=5 1.4s
CAUGHT     mut-key-capacity               CapacityBound violated, as required              generated=3340 distinct=192 depth=4 1.3s
CAUGHT     mut-sdk-trust-stream-error     ForeignErrorKeepsStatus violated, as required    generated=168235 distinct=111253 depth=7 2.8s
CAUGHT     mut-sdk-limited-404            Empty404Uncertain violated, as required          generated=170610 distinct=112603 depth=7 3.3s
CAUGHT     mut-sdk-invalid-utf8           StrictDecodeKeepsStatus violated, as required    generated=168404 distinct=111344 depth=7 3.6s
CAUGHT     mut-sdk-accept-raw-error       RawErrorInspected violated, as required          generated=171518 distinct=113138 depth=7 3.5s
CAUGHT     mut-sdk-disable-create-id      CreateIdChecked violated, as required            generated=169923 distinct=112210 depth=7 2.9s
CAUGHT     mut-sdk-ignore-extractor       CreateIdChecked violated, as required            generated=170051 distinct=112284 depth=7 2.9s
CAUGHT     mut-sdk-no-composed-deadline   ComposedAttemptBounded violated, as required     generated=5833 distinct=5305 depth=4 1.9s
CAUGHT     mut-sdk-opt-in-post            NoUnsafeRedispatch violated, as required         generated=800329 distinct=473816 depth=9 7.7s
CAUGHT     mut-sdk-opt-in-patch           NoUnsafeRedispatch violated, as required         generated=234174 distinct=137973 depth=9 3.8s
CAUGHT     mut-sdk-resend-proxy429        NoUnsafeRedispatch violated, as required         generated=1049262 distinct=619922 depth=9 9.5s
CAUGHT     mut-composed-resend-proxy429   UncertainStopsWrites violated, as required       generated=324179 distinct=206770 depth=7 4.3s
CAUGHT     mut-sdk-resend-5xx             UncertainStopsWrites violated, as required       generated=1049063 distinct=619841 depth=9 9.3s
CAUGHT     mut-composed-resend-5xx        NoUnsafeRedispatch violated, as required         generated=324696 distinct=207100 depth=7 4.6s
CAUGHT     mut-sdk-apply-twice            AtMostOneApplication violated, as required       generated=325163 distinct=207354 depth=7 4.0s
CAUGHT     mut-sdk-resend-io              NoUnsafeRedispatch violated, as required         generated=1049864 distinct=620667 depth=9 9.1s
CAUGHT     mut-sdk-resend-connect         NoUnsafeRedispatch violated, as required         generated=1050486 distinct=620998 depth=9 9.2s
CAUGHT     mut-composed-resend-io         UncertainStopsWrites violated, as required       generated=324663 distinct=207052 depth=7 4.2s
CAUGHT     mut-sdk-resend-timeout         UncertainStopsWrites violated, as required       generated=633901 distinct=385054 depth=8 6.1s
CAUGHT     mut-sdk-resend-oversized       UncertainStopsWrites violated, as required       generated=1630086 distinct=930594 depth=10 12.7s
CAUGHT     mut-sdk-resend-decode          UncertainStopsWrites violated, as required       generated=1629905 distinct=930428 depth=10 13.0s
CAUGHT     mut-sdk-resend-missing-id      UncertainStopsWrites violated, as required       generated=1726330 distinct=976804 depth=10 13.7s
CAUGHT     mut-sdk-readback-resends       UncertainStopsWrites violated, as required       generated=4634623 distinct=2259530 depth=13 29.3s
CAUGHT     mut-sdk-readback-third         ReadbackBound violated, as required              generated=585709 distinct=356775 depth=8 5.8s
CAUGHT     mut-sdk-refusal-reused         NoUnsafeRedispatch violated, as required         generated=4656344 distinct=2244697 depth=13 29.8s
CAUGHT     mut-sdk-disabled-429           ComposedRespectsPolicy violated, as required     generated=57826 distinct=46756 depth=5 2.7s
CAUGHT     mut-sdk-borrow-opt-in          GeneratedRespectsPolicy violated, as required    generated=150725 distinct=107874 depth=6 3.2s
CAUGHT     mut-sdk-oversized-429          NoUnsafeRedispatch violated, as required         generated=345753 distinct=220728 depth=7 3.7s
CAUGHT     mut-sdk-reject-at-cap          RefusalInspection violated, as required          generated=19470 distinct=16948 depth=4 2.2s
CAUGHT     mut-sdk-skip-confirm           ReadbackOrder violated, as required              generated=52875 distinct=43352 depth=5 2.0s
CAUGHT     mut-sdk-proxy429-definite      WriteOutcomeSound violated, as required          generated=306352 distinct=196282 depth=7 4.1s
CAUGHT     mut-sdk-incomplete-definite    RefusalEvidence violated, as required            generated=306519 distinct=196378 depth=7 3.9s
CAUGHT     mut-sdk-missing-id-definite    RefusalEvidence violated, as required            generated=369007 distinct=232971 depth=7 4.2s
CAUGHT     mut-sdk-ignore-prior-mark      RefusalEvidence violated, as required            generated=19298 distinct=16950 depth=4 1.9s
CAUGHT     mut-strict-json-success        StrictDecodeKeepsStatus violated, as required    generated=270979 distinct=179033 depth=7 3.4s
CAUGHT     revert-sdk-24                  BodyCutKeepsStatus violated, as required         generated=271024 distinct=179052 depth=7 3.5s
CAUGHT     revert-strict-cut-decode       BodyCutKeepsStatus violated, as required         generated=271320 distinct=179182 depth=7 3.6s
CAUGHT     mut-body-cut-definite          WriteOutcomeSound violated, as required          generated=306579 distinct=196397 depth=7 4.1s
CAUGHT     mut-body-cut-retries-post      NoUnsafeRedispatch violated, as required         generated=1721434 distinct=974024 depth=10 12.8s
CAUGHT     mut-sent-failure-never-sent    WriteOutcomeSound violated, as required          generated=140088 distinct=102173 depth=6 3.2s
CAUGHT     mut-body-cut-retries-write     BodyCutEndsWrite violated, as required           generated=1630561 distinct=930776 depth=10 11.8s
CAUGHT     mut-timeout-ignores-unsent-mark WriteOutcomeSound violated, as required          generated=52111 distinct=42789 depth=5 2.3s
CAUGHT     mut-timeout-retries-answered-write BodyCutEndsWrite violated, as required           generated=1049752 distinct=620577 depth=9 8.6s
CAUGHT     mut-body-timeout-retries-write BodyCutEndsWrite violated, as required           generated=2420410 distinct=1305681 depth=11 15.5s
CAUGHT     revert-sdk-34                  AbandonedResponseIsReleased violated, as required generated=43532 distinct=37086 depth=5 2.1s
CAUGHT     revert-sdk-34-generated        AbandonedResponseIsReleased violated, as required generated=43452 distinct=37037 depth=5 1.9s
CAUGHT     mut-idem-post                  NoUnsafeRedispatch violated, as required         generated=1134518 distinct=666193 depth=9 8.5s
CAUGHT     mut-composed-budget            RetryBudget violated, as required                generated=273854 distinct=180924 depth=7 4.0s
CAUGHT     mut-composed-post              NoUnsafeRedispatch violated, as required         generated=470776 distinct=295402 depth=7 5.1s
CAUGHT     mut-dispatch-after-abort       NoDispatchAfterAbort violated, as required       generated=15037 distinct=13881 depth=4 1.6s
CAUGHT     mut-follow                     AuthStaysOnTrustedOrigin violated, as required   generated=15624 distinct=14343 depth=4 1.6s
CAUGHT     mut-no-host-check              AuthStaysOnTrustedOrigin violated, as required   generated=6592 distinct=6589 depth=3 1.5s
CAUGHT     mut-no-clone                   ReplayIsComplete violated, as required           generated=274575 distinct=180783 depth=7 3.7s
CAUGHT     mut-statusless-definite        WriteOutcomeSound violated, as required          generated=136991 distinct=99778 depth=6 3.1s
CAUGHT     revert-F1                      BlockedRedirectIsTerminal violated, as required  generated=936190 distinct=563898 depth=9 8.0s
CAUGHT     revert-F1-residual             BlockedRedirectIsTerminal violated, as required  generated=935248 distinct=561227 depth=9 7.1s
CAUGHT     revert-sdk-9                   ErrorBodyKeepsStatus violated, as required       generated=270793 distinct=178949 depth=7 4.2s
CAUGHT     mut-body-signal-detached       AbortCancelsPassthroughBody violated, as required generated=543126 distinct=335563 depth=8 5.5s
CAUGHT     links-core-template            AbortReachesTransport violated, as required      generated=2536 distinct=2176 depth=5 1.2s
CAUGHT     links-core-sent                AbortReachesTransport violated, as required      generated=1954 distinct=1704 depth=5 1.2s
CAUGHT     links-property-request         AbortReachesTransport violated, as required      generated=1051 distinct=953 depth=4 1.1s
CAUGHT     links-input                    AbortReachesTransport violated, as required      generated=954 distinct=864 depth=4 1.3s
CAUGHT     links-composed-template        AbortReachesTransport violated, as required      generated=2850 distinct=2417 depth=6 1.1s
CAUGHT     links-composed-sent            AbortReachesTransport violated, as required      generated=2876 distinct=2434 depth=6 1.2s
CAUGHT     links-composed-input           AbortReachesTransport violated, as required      generated=2734 distinct=2311 depth=5 1.2s
CAUGHT     links-single-input             AbortReachesTransport violated, as required      generated=1076 distinct=992 depth=4 1.2s
CAUGHT     links-core-copy                RetriedBodySurvives violated, as required        generated=1978 distinct=1541 depth=5 1.0s
CAUGHT     links-composed-copy            RetriedBodySurvives violated, as required        generated=8380 distinct=5287 depth=7 1.1s
CAUGHT     links-composed-eager           RetriedBodySurvives violated, as required        generated=534 distinct=494 depth=4 1.1s
CAUGHT     links-retry-cancel             NeverWaitsOnCaller violated, as required         generated=238 distinct=234 depth=3 1.0s
CAUGHT     links-void-cancel              NeverWaitsOnCaller violated, as required         generated=284 distinct=280 depth=3 0.8s
CAUGHT     links-held-response            NeverWaitsOnCaller violated, as required         generated=497 distinct=461 depth=4 0.9s
CAUGHT     links-early-response           UploadIsFreed violated, as required              generated=330 distinct=326 depth=3 0.9s
CAUGHT     links-core-release             UploadIsFreed violated, as required              generated=328 distinct=324 depth=3 1.0s
CAUGHT     links-composed-release         UploadIsFreed violated, as required              generated=476 distinct=444 depth=4 0.9s
CAUGHT     links-core-release-pending     UploadIsFreed violated, as required              generated=230 distinct=226 depth=3 0.9s
CAUGHT     links-composed-release-pending UploadIsFreed violated, as required              generated=474 distinct=442 depth=4 0.9s
CAUGHT     links-composed-release-preflight UploadIsFreed violated, as required              generated=482 distinct=448 depth=4 0.9s
CAUGHT     links-strong-map               NothingOutlivesTheBody violated, as required     generated=482 distinct=448 depth=4 0.9s
PASS       layer-core-eager               all invariants hold                              generated=198112 distinct=47664 depth=17 1.5s
CAUGHT     mut-skip-rollback              CleanNoteIsTruthful violated, as required        generated=99 distinct=85 depth=5 1.0s
CAUGHT     mut-drop-no-undo               CleanNoteIsTruthful violated, as required        generated=81 distinct=74 depth=5 1.1s
CAUGHT     mut-undo-reused                NeverUndoReused violated, as required            generated=53 distinct=53 depth=5 1.0s
CAUGHT     revert-F3                      CleanNoteIsTruthful violated, as required        generated=106 distinct=102 depth=5 0.8s
CAUGHT     mut-ok-drops-possibly-committed OkReceiptIsTruthful violated, as required        generated=178 distinct=165 depth=6 0.9s
CAUGHT     mut-classifier-throw-escapes   StepFailureSettles violated, as required         generated=13 distinct=12 depth=3 0.9s
CAUGHT     mut-split-consume              SingleUse violated, as required                  generated=339185 distinct=153660 depth=15 4.7s
CAUGHT     mut-no-burn                    WrongCallBurnsToken violated, as required        generated=174840 distinct=83188 depth=12 3.8s
CAUGHT     mut-no-owner-predicate         CrossPrincipalIsolation violated, as required    generated=52830 distinct=28171 depth=9 3.0s
CAUGHT     mut-no-oauth-client-predicate  CrossPrincipalIsolation violated, as required    generated=99038 distinct=53637 depth=9 3.2s
CAUGHT     mut-no-principal-lock          QuotaBound violated, as required                 generated=276034 distinct=104102 depth=13 4.2s
CAUGHT     mut-no-expiry-check            ExpiryRespected violated, as required            generated=108607 distinct=53938 depth=11 3.4s
CAUGHT     mut-no-revision-check          DispatchMatchesIssue violated, as required       generated=61795 distinct=26264 depth=12 2.8s
CAUGHT     mut-no-workspace-guards        CrossWorkspaceIsolation violated, as required    generated=62523 distinct=26525 depth=12 2.7s
PASS       layer-workspace-check-alone    all invariants hold                              generated=103702 distinct=41300 depth=19 2.3s
PASS       layer-revision-guard-alone     all invariants hold                              generated=102876 distinct=41384 depth=19 2.3s
CAUGHT     mut-no-entry-gate              LateArrivalsRejected violated, as required       generated=529 distinct=281 depth=6 1.4s
PASS       layer-no-entry-check           all invariants hold                              generated=128090 distinct=45231 depth=33 2.0s
PASS       layer-no-pre-probe-check       all invariants hold                              generated=94569 distinct=32050 depth=33 1.5s
CAUGHT     mut-pool-end-first             PoolEndsLast violated, as required               generated=10 distinct=10 depth=3 0.9s
CAUGHT     revert-F4                      NoAdmissionAfterDrain violated, as required      generated=119 distinct=82 depth=5 0.9s
CAUGHT     revert-F5-cut                  AdmittedRequestsDrain violated, as required      generated=315 distinct=185 depth=6 0.9s
CAUGHT     revert-F5-pool                 PoolOutlivesAdmitted violated, as required       generated=3158 distinct=1464 depth=8 0.9s
CAUGHT     mut-no-handler-wait            PoolOutlivesAdmitted violated, as required       generated=10160 distinct=3902 depth=10 1.0s
CAUGHT     mut-local-deadline-first       AdmittedRequestsDrain violated, as required      generated=325 distinct=198 depth=6 0.9s
total 132.8s
exit 0 (all clear)
```

## Deep

Started `2026-12-16T12:44:23Z`. Finished `2026-12-16T12:45:14Z`. Exit code 0.

```text
CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' node formal/verify.mjs --deep
TLC: /Users/15x/.cache/tla2tools/v1.7.4/tla2tools.jar (v1.7.4)   sync commit: 777350b0902cdb2ce676cecdd0a139e7ff738c92   runs: 2
PASS       sdk-deep                       all invariants hold                              generated=14592744 distinct=5871636 depth=28 51.0s
PASS       confirm-deep                   all invariants hold                              generated=9978800 distinct=3726528 depth=26 39.7s
total 51.0s
exit 0 (all clear)
```
