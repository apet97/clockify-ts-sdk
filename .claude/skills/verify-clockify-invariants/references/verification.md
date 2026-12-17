# Verification results

Source revision `73b2a79abf1a88353b515ed638b18c915a7296e4`. TLC v1.7.4 ran 205 distinct configurations. The runner reported zero `DRIFT`, `FINDING` or `UNEXPECTED` results.

| Suite | Runs | Generated states | Distinct states | Time | Exit |
| --- | ---: | ---: | ---: | ---: | ---: |
| Default | 17 | 87,439,895 | 7,889,954 | 235.1s | 0 |
| Mutants and controls | 186 | 43,900,905 | 23,271,337 | 231.6s | 0 |
| Deep | 2 | 24,571,544 | 9,598,164 | 78.0s | 0 |

| Mutation suite | Runs | Generated states | Distinct states |
| --- | ---: | ---: | ---: |
| Caught mutants | 181 | 43,273,532 | 23,063,696 |
| Passing controls | 5 | 627,373 | 207,641 |

The counts sum the results for each run. Times are in UTC. The excerpts include the sync test output, TLC revision, verdicts, durations and exit messages.

## Sync tests

Started `2026-12-17T22:38:06Z`. Finished `2026-12-17T22:38:07Z`. Exit code 0.

```text
CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' node --test formal/sync.test.mjs
✔ anchors match distinct ordered source fragments verbatim (0.841834ms)
✔ coverage must name current source symbols and model definitions (0.848709ms)
✔ the skill must identify exactly the runner's sync revision (0.19125ms)
✔ an edit outside the anchors still invalidates the reviewed source (369.743708ms)
✔ generated request code between anchors must match the tracked emitter (0.949917ms)
ℹ tests 5
ℹ suites 0
ℹ pass 5
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 457.099709
```

## Default

Started `2026-12-17T22:38:07Z`. Finished `2026-12-17T22:42:02Z`. Exit code 0.

```text
CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' node formal/verify.mjs
TLC: /Users/15x/.cache/tla2tools/v1.7.4/tla2tools.jar (v1.7.4)   sync commit: 73b2a79abf1a88353b515ed638b18c915a7296e4   runs: 17
PASS       key-verification               all invariants hold                              generated=27011 distinct=4720 depth=15 1.4s
PASS       write-recovery                 all invariants hold                              generated=661 distinct=36 depth=5 1.0s
PASS       api-key-confirm                all invariants hold                              generated=67090317 distinct=609171 depth=20 235.1s
PASS       sdk-full                       all invariants hold                              generated=12587345 distinct=4935113 depth=28 103.6s
PASS       request-links                  all invariants hold                              generated=198136 distinct=47676 depth=17 2.3s
PASS       compose-current                all invariants hold                              generated=379 distinct=250 depth=7 1.4s
PASS       compose-ambiguous              all invariants hold                              generated=1087 distinct=726 depth=7 1.2s
PASS       confirm-race                   all invariants hold                              generated=467856 distinct=200376 depth=24 6.9s
PASS       confirm-read-only              all invariants hold                              generated=117264 distinct=49984 depth=18 5.5s
PASS       confirm-admin                  all invariants hold                              generated=102876 distinct=41384 depth=19 4.7s
PASS       confirm-clients                all invariants hold                              generated=742400 distinct=350256 depth=24 8.0s
PASS       drain-current                  all invariants hold                              generated=94569 distinct=32050 depth=33 4.0s
PASS       batch-run                      all invariants hold                              generated=5980784 distinct=1606528 depth=21 57.9s
PASS       bounded-stream                 all invariants hold                              generated=5684 distinct=2697 depth=25 2.5s
PASS       addon-lifecycle                all invariants hold                              generated=12490 distinct=1743 depth=9 1.3s
PASS       fault-controls                 all invariants hold                              generated=116 distinct=24 depth=4 1.2s
PASS       iter-pages                     all invariants hold                              generated=10920 distinct=7220 depth=10 2.3s
total 235.1s
exit 0 (all clear)
```

## Mutants and controls

Started `2026-12-17T22:42:02Z`. Finished `2026-12-17T22:45:54Z`. Exit code 0.

```text
CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' node formal/verify.mjs --mutants
TLC: /Users/15x/.cache/tla2tools/v1.7.4/tla2tools.jar (v1.7.4)   sync commit: 73b2a79abf1a88353b515ed638b18c915a7296e4   runs: 186
CAUGHT     mut-addon-stale                StaleIgnored violated, as required               generated=1269 distinct=411 depth=5 1.4s
CAUGHT     mut-addon-settings             SettingsPreserveStatus violated, as required     generated=662 distinct=218 depth=5 1.5s
CAUGHT     mut-addon-no-timeout           DispatchBounded violated, as required            generated=2 distinct=2 depth=2 1.4s
CAUGHT     mut-fault-owner                MatchingReadsOnly violated, as required          generated=53 distinct=17 depth=3 1.4s
CAUGHT     mut-fault-target               MatchingReadsOnly violated, as required          generated=40 distinct=16 depth=3 1.5s
CAUGHT     mut-fault-retained             ConsumptionBound violated, as required           generated=47 distinct=16 depth=3 1.5s
CAUGHT     mut-iter-yield-skipped         SkippedNeverYielded violated, as required        generated=176 distinct=164 depth=3 1.6s
CAUGHT     mut-iter-miss-nonadjacent      RepeatedNeverAccepted violated, as required      generated=4761 distinct=3832 depth=9 1.8s
CAUGHT     mut-iter-notify-safety         SafeLimitNeverNotifiesTruncated violated, as required generated=6663 distinct=5474 depth=10 1.6s
CAUGHT     mut-iter-unbounded-seen        SeenBounded violated, as required                generated=13478 distinct=10248 depth=12 1.6s
CAUGHT     mut-iter-truncate-at-cap       EndIsTruthful violated, as required              generated=6718 distinct=5476 depth=10 1.7s
CAUGHT     mut-iter-wrong-first           FirstSeenAccurate violated, as required          generated=4825 distinct=3832 depth=9 1.6s
CAUGHT     mut-iter-extra-request         RequestsWithinLimit violated, as required        generated=753 distinct=530 depth=5 1.2s
CAUGHT     mut-batch-missing-create-id    OutcomeIsTruthful violated, as required          generated=363 distinct=262 depth=3 1.3s
CAUGHT     mut-batch-resend-proxy429      ResentOnlyAfter429 violated, as required         generated=359 distinct=261 depth=3 1.3s
CAUGHT     mut-batch-reject-proxy429      OutcomeIsTruthful violated, as required          generated=370 distinct=266 depth=3 1.3s
CAUGHT     mut-batch-delay-stop           UnknownStopsBatch violated, as required          generated=704 distinct=464 depth=3 1.2s
CAUGHT     mut-batch-resend-unknown       ResentOnlyAfter429 violated, as required         generated=368 distinct=264 depth=3 1.2s
CAUGHT     mut-batch-apply-twice          AppliedAtMostOnce violated, as required          generated=6334 distinct=3221 depth=5 1.5s
CAUGHT     mut-batch-resend-refused       ResentOnlyAfter429 violated, as required         generated=254 distinct=194 depth=3 1.3s
CAUGHT     mut-batch-unbounded-waits      ResentOnlyAfter429 violated, as required         generated=3840 distinct=2036 depth=5 1.6s
CAUGHT     mut-batch-unknown-goes-on      StopIsFinal violated, as required                generated=2835 distinct=1549 depth=4 1.5s
CAUGHT     mut-batch-limit-goes-on        StopIsFinal violated, as required                generated=2289 distinct=1269 depth=4 1.5s
CAUGHT     mut-batch-ignore-stop          StopIsFinal violated, as required                generated=284 distinct=214 depth=3 1.3s
CAUGHT     mut-batch-wake-ignores-stop    StopIsFinal violated, as required                generated=3864 distinct=2044 depth=5 1.3s
CAUGHT     mut-batch-skip-sends           SkippedWasNotSent violated, as required          generated=298 distinct=223 depth=3 1.1s
CAUGHT     mut-batch-hide-refused         EveryRowReportedOnce violated, as required       generated=464565 distinct=146609 depth=10 5.0s
CAUGHT     mut-batch-drop-in-flight       EveryRowReportedOnce violated, as required       generated=83850 distinct=37343 depth=8 2.9s
CAUGHT     mut-batch-send-unchecked       InvalidBatchSendsNothing violated, as required   generated=34 distinct=34 depth=2 1.8s
CAUGHT     mut-batch-split-take           AppliedAtMostOnce violated, as required          generated=21157 distinct=9062 depth=7 2.5s
CAUGHT     mut-batch-rejected-may-apply   OutcomeIsTruthful violated, as required          generated=365 distinct=264 depth=3 1.5s
CAUGHT     mut-batch-output-goes-on       StopIsFinal violated, as required                generated=14114 distinct=6090 depth=6 1.6s
CAUGHT     mut-batch-quit-rejected        OutcomeIsTruthful violated, as required          generated=6078 distinct=2941 depth=5 1.7s
CAUGHT     mut-batch-quit-skipped         SkippedWasNotSent violated, as required          generated=6211 distinct=2978 depth=5 1.6s
CAUGHT     mut-batch-wait-for-reader      QuitEnds violated, as required                   generated=14694 distinct=6273 depth=6 1.4s
CAUGHT     mut-batch-quit-silent          EveryRowReportedOnce violated, as required       generated=1412999 distinct=433246 depth=12 7.6s
CAUGHT     mut-stream-skip-permit         Permits violated, as required                    generated=147 distinct=97 depth=7 1.1s
CAUGHT     mut-stream-running-only        Backpressure violated, as required               generated=261 distinct=166 depth=8 1.2s
CAUGHT     mut-stream-start-after-abort   NoLateStart violated, as required                generated=30 distinct=26 depth=4 1.2s
CAUGHT     mut-stream-start-after-close   NoLateStart violated, as required                generated=297 distinct=191 depth=8 1.1s
CAUGHT     mut-stream-lose-in-flight      EveryStartedYielded violated, as required        generated=60 distinct=39 depth=5 1.0s
CAUGHT     mut-stream-return-no-wait      ReturnWaits violated, as required                generated=493 distinct=284 depth=9 1.1s
CAUGHT     mut-read-only-executes         ReadOnlyNeverDispatches violated, as required    generated=78190 distinct=40057 depth=10 2.8s
CAUGHT     mut-read-only-burns            ReadOnlyKeepsTokens violated, as required        generated=18459 distinct=10864 depth=7 2.1s
CAUGHT     mut-verification-slots         ProbeSlotBound violated, as required             generated=687 distinct=268 depth=6 1.4s
CAUGHT     mut-duplicate-probe            SingleFlight violated, as required               generated=11 distinct=8 depth=3 1.2s
CAUGHT     mut-positive-cache             PositiveCacheHit violated, as required           generated=50 distinct=29 depth=4 1.2s
CAUGHT     mut-negative-cache             NegativeCacheHit violated, as required           generated=69 distinct=38 depth=4 1.2s
CAUGHT     mut-verdict-capacity           VerdictCacheBound violated, as required          generated=101 distinct=59 depth=5 1.2s
CAUGHT     mut-grace-at-start             GraceAtCompletion violated, as required          generated=5194 distinct=1678 depth=9 1.3s
CAUGHT     mut-key-heavy                  OnlyLighterMayDisplace violated, as required     generated=5110 distinct=262 depth=5 1.3s
CAUGHT     mut-key-byte-tie               HeaviestEviction violated, as required           generated=4516 distinct=230 depth=5 1.2s
CAUGHT     mut-key-newest                 HeaviestEviction violated, as required           generated=4026 distinct=213 depth=4 1.3s
CAUGHT     mut-key-scope                  ScopeRespected violated, as required             generated=889 distinct=49 depth=4 1.4s
CAUGHT     mut-key-keep-mismatch          WrongCallBurnsToken violated, as required        generated=889 distinct=49 depth=4 1.3s
CAUGHT     mut-key-reveal-foreign         ConfirmationRecovery violated, as required       generated=854 distinct=49 depth=4 1.0s
CAUGHT     mut-key-retry-unavailable      ConfirmationRecovery violated, as required       generated=87 distinct=18 depth=3 1.0s
CAUGHT     mut-key-remember-consumed      ConfirmationRecovery violated, as required       generated=5752 distinct=299 depth=5 1.5s
CAUGHT     mut-key-remember-unbound       ConfirmationRecovery violated, as required       generated=31485 distinct=1303 depth=6 2.0s
CAUGHT     mut-key-forget-pruned          ConfirmationRecovery violated, as required       generated=33515 distinct=1359 depth=6 2.1s
CAUGHT     mut-key-unbounded-memory       ExpiredMemoryBound violated, as required         generated=1652817 distinct=38341 depth=9 12.9s
CAUGHT     mut-confirm-hide-expiry        ConfirmationRecovery violated, as required       generated=140205 distinct=73345 depth=10 3.4s
CAUGHT     mut-write-drop-ack             DispatchedWriteRecovery violated, as required    generated=20 distinct=10 depth=2 1.1s
CAUGHT     mut-write-unsafe-delay         DispatchedWriteRecovery violated, as required    generated=24 distinct=10 depth=2 1.2s
CAUGHT     mut-write-unmarked             DispatchedWriteRecovery violated, as required    generated=164 distinct=19 depth=3 1.2s
CAUGHT     mut-write-mark-lookup          DispatchedWriteRecovery violated, as required    generated=150 distinct=22 depth=3 1.1s
CAUGHT     mut-write-shared               DispatchedWriteRecovery violated, as required    generated=192 distinct=22 depth=3 1.0s
CAUGHT     mut-write-ignore-mark          DispatchedWriteRecovery violated, as required    generated=164 distinct=19 depth=3 1.2s
CAUGHT     mut-write-keep-write-action    DispatchedWriteRecovery violated, as required    generated=150 distinct=18 depth=3 1.2s
CAUGHT     mut-write-forbidden-drops-read-back DispatchedWriteRecovery violated, as required    generated=158 distinct=20 depth=3 1.2s
CAUGHT     mut-write-repeat-limited-write DispatchedWriteRecovery violated, as required    generated=24 distinct=10 depth=2 1.2s
CAUGHT     mut-key-unverified             VerifiedOwners violated, as required             generated=19 distinct=8 depth=3 1.3s
CAUGHT     mut-key-unbounded              StaleAdmissionBound violated, as required        generated=18791 distinct=799 depth=5 2.2s
CAUGHT     mut-key-negative               NegativeDenied violated, as required             generated=33 distinct=8 depth=3 1.3s
CAUGHT     mut-key-evict-light            HeaviestEviction violated, as required           generated=26132 distinct=1077 depth=6 2.2s
CAUGHT     mut-key-workspace-quota        KeyQuota violated, as required                   generated=1045 distinct=58 depth=4 1.3s
CAUGHT     mut-key-refuse-light           FairRefusal violated, as required                generated=4909 distinct=252 depth=5 1.7s
CAUGHT     mut-key-replay                 SingleUse violated, as required                  generated=6496 distinct=333 depth=5 1.7s
CAUGHT     mut-key-foreign                BindingIsolation violated, as required           generated=854 distinct=49 depth=4 1.2s
CAUGHT     mut-key-expiry                 ExpiryRespected violated, as required            generated=6498 distinct=332 depth=5 1.8s
CAUGHT     mut-key-capacity               CapacityBound violated, as required              generated=4407 distinct=240 depth=5 1.9s
CAUGHT     mut-sdk-trust-stream-error     ForeignErrorKeepsStatus violated, as required    generated=168509 distinct=111388 depth=7 4.7s
CAUGHT     mut-sdk-limited-404            Empty404Uncertain violated, as required          generated=170748 distinct=112702 depth=7 4.1s
CAUGHT     mut-sdk-invalid-utf8           StrictDecodeKeepsStatus violated, as required    generated=168206 distinct=111224 depth=7 4.0s
CAUGHT     mut-sdk-accept-raw-error       RawErrorInspected violated, as required          generated=171368 distinct=113072 depth=7 3.7s
CAUGHT     mut-sdk-disable-create-id      CreateIdChecked violated, as required            generated=170022 distinct=112258 depth=7 4.2s
CAUGHT     mut-sdk-ignore-extractor       CreateIdChecked violated, as required            generated=169778 distinct=112152 depth=7 4.1s
CAUGHT     mut-sdk-no-composed-deadline   ComposedAttemptBounded violated, as required     generated=5827 distinct=5301 depth=4 2.9s
CAUGHT     mut-sdk-opt-in-post            NoUnsafeRedispatch violated, as required         generated=800141 distinct=473698 depth=9 11.8s
CAUGHT     mut-sdk-opt-in-patch           NoUnsafeRedispatch violated, as required         generated=233050 distinct=137350 depth=9 5.4s
CAUGHT     mut-sdk-resend-proxy429        NoUnsafeRedispatch violated, as required         generated=1049219 distinct=619903 depth=9 14.2s
CAUGHT     mut-composed-resend-proxy429   UncertainStopsWrites violated, as required       generated=324839 distinct=207156 depth=7 7.3s
CAUGHT     mut-sdk-resend-5xx             UncertainStopsWrites violated, as required       generated=1049021 distinct=619819 depth=9 12.6s
CAUGHT     mut-composed-resend-5xx        NoUnsafeRedispatch violated, as required         generated=324841 distinct=207158 depth=7 6.3s
CAUGHT     mut-sdk-apply-twice            AtMostOneApplication violated, as required       generated=325159 distinct=207351 depth=7 5.8s
CAUGHT     mut-sdk-resend-io              NoUnsafeRedispatch violated, as required         generated=1050163 distinct=620814 depth=9 15.0s
CAUGHT     mut-sdk-resend-connect         NoUnsafeRedispatch violated, as required         generated=1050778 distinct=621147 depth=9 15.5s
CAUGHT     mut-composed-resend-io         UncertainStopsWrites violated, as required       generated=324683 distinct=207067 depth=7 6.8s
CAUGHT     mut-sdk-resend-timeout         UncertainStopsWrites violated, as required       generated=632983 distinct=384510 depth=8 11.3s
CAUGHT     mut-sdk-resend-oversized       UncertainStopsWrites violated, as required       generated=1630606 distinct=930846 depth=10 28.9s
CAUGHT     mut-sdk-resend-decode          UncertainStopsWrites violated, as required       generated=1630031 distinct=930510 depth=10 28.7s
CAUGHT     mut-sdk-resend-missing-id      UncertainStopsWrites violated, as required       generated=1726177 distinct=976736 depth=10 30.1s
CAUGHT     mut-sdk-readback-resends       UncertainStopsWrites violated, as required       generated=4634681 distinct=2259557 depth=13 64.5s
CAUGHT     mut-sdk-readback-third         ReadbackBound violated, as required              generated=584288 distinct=355979 depth=8 13.2s
CAUGHT     mut-sdk-refusal-reused         NoUnsafeRedispatch violated, as required         generated=4656536 distinct=2244815 depth=13 56.2s
CAUGHT     mut-sdk-disabled-429           ComposedRespectsPolicy violated, as required     generated=57809 distinct=46743 depth=5 4.5s
CAUGHT     mut-sdk-borrow-opt-in          GeneratedRespectsPolicy violated, as required    generated=150785 distinct=107910 depth=6 4.3s
CAUGHT     mut-sdk-oversized-429          NoUnsafeRedispatch violated, as required         generated=346028 distinct=220902 depth=7 6.7s
CAUGHT     mut-sdk-reject-at-cap          RefusalInspection violated, as required          generated=19456 distinct=16937 depth=4 3.5s
CAUGHT     mut-sdk-skip-confirm           ReadbackOrder violated, as required              generated=53136 distinct=43521 depth=5 3.2s
CAUGHT     mut-sdk-proxy429-definite      WriteOutcomeSound violated, as required          generated=306373 distinct=196288 depth=7 14.1s
CAUGHT     mut-sdk-incomplete-definite    RefusalEvidence violated, as required            generated=306587 distinct=196421 depth=7 12.5s
CAUGHT     mut-sdk-missing-id-definite    RefusalEvidence violated, as required            generated=368831 distinct=232855 depth=7 9.1s
CAUGHT     mut-sdk-ignore-prior-mark      RefusalEvidence violated, as required            generated=19313 distinct=16966 depth=4 3.5s
CAUGHT     mut-strict-json-success        StrictDecodeKeepsStatus violated, as required    generated=270904 distinct=178998 depth=7 8.4s
CAUGHT     revert-sdk-24                  BodyCutKeepsStatus violated, as required         generated=270919 distinct=179003 depth=7 5.2s
CAUGHT     revert-strict-cut-decode       BodyCutKeepsStatus violated, as required         generated=271606 distinct=179294 depth=7 5.0s
CAUGHT     mut-body-cut-definite          WriteOutcomeSound violated, as required          generated=306497 distinct=196363 depth=7 6.5s
CAUGHT     mut-body-cut-retries-post      NoUnsafeRedispatch violated, as required         generated=1720968 distinct=973812 depth=10 22.9s
CAUGHT     mut-sent-failure-never-sent    WriteOutcomeSound violated, as required          generated=140005 distinct=102121 depth=6 4.9s
CAUGHT     mut-body-cut-retries-write     BodyCutEndsWrite violated, as required           generated=1629954 distinct=930487 depth=10 23.7s
CAUGHT     mut-timeout-ignores-unsent-mark WriteOutcomeSound violated, as required          generated=52131 distinct=42805 depth=5 3.8s
CAUGHT     mut-timeout-retries-answered-write BodyCutEndsWrite violated, as required           generated=1049532 distinct=620439 depth=9 19.1s
CAUGHT     mut-body-timeout-retries-write BodyCutEndsWrite violated, as required           generated=2419915 distinct=1305441 depth=11 36.6s
CAUGHT     revert-sdk-34                  AbandonedResponseIsReleased violated, as required generated=43524 distinct=37081 depth=5 6.8s
CAUGHT     revert-sdk-34-generated        AbandonedResponseIsReleased violated, as required generated=46043 distinct=38758 depth=5 3.7s
CAUGHT     mut-idem-post                  NoUnsafeRedispatch violated, as required         generated=1135015 distinct=666469 depth=9 20.5s
CAUGHT     mut-composed-budget            RetryBudget violated, as required                generated=273843 distinct=180921 depth=7 8.6s
CAUGHT     mut-composed-post              NoUnsafeRedispatch violated, as required         generated=470852 distinct=295440 depth=7 14.1s
CAUGHT     mut-dispatch-after-abort       NoDispatchAfterAbort violated, as required       generated=15036 distinct=13880 depth=4 3.7s
CAUGHT     mut-follow                     AuthStaysOnTrustedOrigin violated, as required   generated=15624 distinct=14343 depth=4 4.3s
CAUGHT     mut-no-host-check              AuthStaysOnTrustedOrigin violated, as required   generated=6592 distinct=6589 depth=3 3.8s
CAUGHT     mut-no-clone                   ReplayIsComplete violated, as required           generated=274571 distinct=180782 depth=7 7.9s
CAUGHT     mut-statusless-definite        WriteOutcomeSound violated, as required          generated=136910 distinct=99730 depth=6 5.2s
CAUGHT     revert-F1                      BlockedRedirectIsTerminal violated, as required  generated=936200 distinct=563901 depth=9 13.2s
CAUGHT     revert-F1-residual             BlockedRedirectIsTerminal violated, as required  generated=934075 distinct=560596 depth=9 12.6s
CAUGHT     revert-sdk-9                   ErrorBodyKeepsStatus violated, as required       generated=270760 distinct=178931 depth=7 5.1s
CAUGHT     mut-body-signal-detached       AbortCancelsPassthroughBody violated, as required generated=542929 distinct=335444 depth=8 8.7s
CAUGHT     links-core-template            AbortReachesTransport violated, as required      generated=2548 distinct=2184 depth=5 2.2s
CAUGHT     links-core-sent                AbortReachesTransport violated, as required      generated=1962 distinct=1712 depth=5 2.3s
CAUGHT     links-property-request         AbortReachesTransport violated, as required      generated=1034 distinct=936 depth=4 2.1s
CAUGHT     links-input                    AbortReachesTransport violated, as required      generated=939 distinct=854 depth=4 2.0s
CAUGHT     links-composed-template        AbortReachesTransport violated, as required      generated=2873 distinct=2438 depth=6 1.9s
CAUGHT     links-composed-sent            AbortReachesTransport violated, as required      generated=2881 distinct=2440 depth=6 1.9s
CAUGHT     links-composed-input           AbortReachesTransport violated, as required      generated=2743 distinct=2319 depth=5 1.8s
CAUGHT     links-single-input             AbortReachesTransport violated, as required      generated=1076 distinct=992 depth=4 1.9s
CAUGHT     links-single-caller            AbortReachesTransport violated, as required      generated=1136 distinct=1042 depth=5 1.9s
CAUGHT     links-core-copy                RetriedBodySurvives violated, as required        generated=1969 distinct=1539 depth=5 1.8s
CAUGHT     links-composed-copy            RetriedBodySurvives violated, as required        generated=8373 distinct=5289 depth=7 1.8s
CAUGHT     links-composed-eager           RetriedBodySurvives violated, as required        generated=530 distinct=490 depth=4 1.6s
CAUGHT     links-retry-cancel             NeverWaitsOnCaller violated, as required         generated=238 distinct=234 depth=3 1.5s
CAUGHT     links-void-cancel              NeverWaitsOnCaller violated, as required         generated=290 distinct=286 depth=3 1.5s
CAUGHT     links-held-response            NeverWaitsOnCaller violated, as required         generated=496 distinct=460 depth=4 1.5s
CAUGHT     links-early-response           UploadIsFreed violated, as required              generated=330 distinct=326 depth=3 1.5s
CAUGHT     links-core-release             UploadIsFreed violated, as required              generated=328 distinct=324 depth=3 1.5s
CAUGHT     links-composed-release         UploadIsFreed violated, as required              generated=476 distinct=444 depth=4 1.4s
CAUGHT     links-core-release-pending     UploadIsFreed violated, as required              generated=230 distinct=226 depth=3 1.2s
CAUGHT     links-composed-release-pending UploadIsFreed violated, as required              generated=474 distinct=442 depth=4 1.4s
CAUGHT     links-composed-release-preflight UploadIsFreed violated, as required              generated=482 distinct=448 depth=4 1.6s
CAUGHT     links-strong-map               NothingOutlivesTheBody violated, as required     generated=482 distinct=448 depth=4 1.5s
PASS       layer-core-eager               all invariants hold                              generated=198136 distinct=47676 depth=17 2.3s
CAUGHT     mut-skip-rollback              CleanNoteIsTruthful violated, as required        generated=97 distinct=84 depth=5 1.5s
CAUGHT     mut-drop-no-undo               CleanNoteIsTruthful violated, as required        generated=57 distinct=56 depth=4 1.5s
CAUGHT     mut-undo-reused                NeverUndoReused violated, as required            generated=82 distinct=82 depth=5 1.4s
CAUGHT     revert-F3                      CleanNoteIsTruthful violated, as required        generated=118 distinct=117 depth=4 1.1s
CAUGHT     mut-ok-drops-possibly-committed OkReceiptIsTruthful violated, as required        generated=220 distinct=207 depth=6 1.2s
CAUGHT     mut-classifier-throw-escapes   StepFailureSettles violated, as required         generated=13 distinct=12 depth=3 1.2s
CAUGHT     mut-split-consume              SingleUse violated, as required                  generated=338536 distinct=153367 depth=15 6.4s
CAUGHT     mut-no-burn                    WrongCallBurnsToken violated, as required        generated=174935 distinct=83233 depth=12 4.8s
CAUGHT     mut-no-owner-predicate         CrossPrincipalIsolation violated, as required    generated=52808 distinct=28163 depth=9 3.7s
CAUGHT     mut-no-oauth-client-predicate  CrossPrincipalIsolation violated, as required    generated=99050 distinct=53645 depth=9 4.0s
CAUGHT     mut-no-principal-lock          QuotaBound violated, as required                 generated=275915 distinct=104068 depth=13 5.3s
CAUGHT     mut-no-expiry-check            ExpiryRespected violated, as required            generated=109277 distinct=54271 depth=11 4.0s
CAUGHT     mut-no-revision-check          DispatchMatchesIssue violated, as required       generated=60044 distinct=25628 depth=12 3.2s
CAUGHT     mut-no-workspace-guards        CrossWorkspaceIsolation violated, as required    generated=60531 distinct=25837 depth=12 3.1s
PASS       layer-workspace-check-alone    all invariants hold                              generated=103702 distinct=41300 depth=19 3.3s
PASS       layer-revision-guard-alone     all invariants hold                              generated=102876 distinct=41384 depth=19 3.5s
CAUGHT     mut-no-entry-gate              LateArrivalsRejected violated, as required       generated=502 distinct=272 depth=6 1.7s
PASS       layer-no-entry-check           all invariants hold                              generated=128090 distinct=45231 depth=33 2.6s
PASS       layer-no-pre-probe-check       all invariants hold                              generated=94569 distinct=32050 depth=33 2.4s
CAUGHT     mut-pool-end-first             PoolEndsLast violated, as required               generated=10 distinct=10 depth=3 1.5s
CAUGHT     revert-F4                      NoAdmissionAfterDrain violated, as required      generated=102 distinct=74 depth=5 1.3s
CAUGHT     revert-F5-cut                  AdmittedRequestsDrain violated, as required      generated=321 distinct=190 depth=6 1.5s
CAUGHT     revert-F5-pool                 PoolOutlivesAdmitted violated, as required       generated=2941 distinct=1403 depth=8 1.3s
CAUGHT     mut-no-handler-wait            PoolOutlivesAdmitted violated, as required       generated=11299 distinct=4261 depth=10 1.6s
CAUGHT     mut-local-deadline-first       AdmittedRequestsDrain violated, as required      generated=307 distinct=189 depth=6 1.5s
total 231.6s
exit 0 (all clear)
```

## Deep

Started `2026-12-17T22:45:54Z`. Finished `2026-12-17T22:47:12Z`. Exit code 0.

```text
CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' node formal/verify.mjs --deep
TLC: /Users/15x/.cache/tla2tools/v1.7.4/tla2tools.jar (v1.7.4)   sync commit: 73b2a79abf1a88353b515ed638b18c915a7296e4   runs: 2
PASS       sdk-deep                       all invariants hold                              generated=14592744 distinct=5871636 depth=28 78.0s
PASS       confirm-deep                   all invariants hold                              generated=9978800 distinct=3726528 depth=26 57.7s
total 78.0s
exit 0 (all clear)
```
