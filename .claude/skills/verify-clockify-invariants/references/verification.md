# Verification results

Source revision `ec8ab534771d486e5791cfc650d61d9de39f5f20`. TLC v1.7.4 ran 204 distinct configurations. The runner reported zero `DRIFT`, `FINDING` or `UNEXPECTED` results.

| Suite | Runs | Generated states | Distinct states | Time | Exit |
| --- | ---: | ---: | ---: | ---: | ---: |
| Default | 17 | 87,439,871 | 7,889,942 | 130.5s | 0 |
| Mutants and controls | 185 | 43,935,726 | 23,277,276 | 159.4s | 0 |
| Deep | 2 | 24,571,544 | 9,598,164 | 57.6s | 0 |

| Mutation suite | Runs | Generated states | Distinct states |
| --- | ---: | ---: | ---: |
| Caught mutants | 180 | 43,308,377 | 23,069,647 |
| Passing controls | 5 | 627,349 | 207,629 |

The counts sum the results for each run. Times are in UTC. The excerpts include the sync test output, TLC revision, verdicts, durations and exit messages.

## Sync tests

Started `2026-12-16T08:24:43Z`. Finished `2026-12-16T08:24:43Z`. Exit code 0.

```text
CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' node --test formal/sync.test.mjs
✔ anchors match distinct ordered source fragments verbatim (0.801333ms)
✔ coverage must name current source symbols and model definitions (0.791416ms)
✔ the skill must identify exactly the runner's sync revision (0.187084ms)
✔ an edit outside the anchors still invalidates the reviewed source (336.50775ms)
✔ generated request code between anchors must match the tracked emitter (1.816125ms)
ℹ tests 5
ℹ suites 0
ℹ pass 5
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 420.292667
```

## Default

Started `2026-12-16T08:24:43Z`. Finished `2026-12-16T08:26:54Z`. Exit code 0.

```text
CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' node formal/verify.mjs
TLC: /Users/15x/.cache/tla2tools/v1.7.4/tla2tools.jar (v1.7.4)   sync commit: ec8ab534771d486e5791cfc650d61d9de39f5f20   runs: 17
PASS       key-verification               all invariants hold                              generated=27011 distinct=4720 depth=15 1.5s
PASS       write-recovery                 all invariants hold                              generated=661 distinct=36 depth=5 1.1s
PASS       api-key-confirm                all invariants hold                              generated=67090317 distinct=609171 depth=21 130.5s
PASS       sdk-full                       all invariants hold                              generated=12587345 distinct=4935113 depth=28 68.8s
PASS       request-links                  all invariants hold                              generated=198112 distinct=47664 depth=17 2.1s
PASS       compose-current                all invariants hold                              generated=379 distinct=250 depth=7 1.2s
PASS       compose-ambiguous              all invariants hold                              generated=1087 distinct=726 depth=7 1.2s
PASS       confirm-race                   all invariants hold                              generated=467856 distinct=200376 depth=24 4.7s
PASS       confirm-read-only              all invariants hold                              generated=117264 distinct=49984 depth=18 3.4s
PASS       confirm-admin                  all invariants hold                              generated=102876 distinct=41384 depth=19 3.0s
PASS       confirm-clients                all invariants hold                              generated=742400 distinct=350256 depth=24 5.9s
PASS       drain-current                  all invariants hold                              generated=94569 distinct=32050 depth=33 1.8s
PASS       batch-run                      all invariants hold                              generated=5980784 distinct=1606528 depth=21 23.8s
PASS       bounded-stream                 all invariants hold                              generated=5684 distinct=2697 depth=25 1.6s
PASS       addon-lifecycle                all invariants hold                              generated=12490 distinct=1743 depth=9 1.3s
PASS       fault-controls                 all invariants hold                              generated=116 distinct=24 depth=4 1.1s
PASS       iter-pages                     all invariants hold                              generated=10920 distinct=7220 depth=10 1.5s
total 130.5s
exit 0 (all clear)
```

## Mutants and controls

Started `2026-12-16T08:26:54Z`. Finished `2026-12-16T08:29:33Z`. Exit code 0.

```text
CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' node formal/verify.mjs --mutants
TLC: /Users/15x/.cache/tla2tools/v1.7.4/tla2tools.jar (v1.7.4)   sync commit: ec8ab534771d486e5791cfc650d61d9de39f5f20   runs: 185
CAUGHT     mut-addon-stale                StaleIgnored violated, as required               generated=1261 distinct=411 depth=5 1.1s
CAUGHT     mut-addon-settings             SettingsPreserveStatus violated, as required     generated=1234 distinct=395 depth=5 1.1s
CAUGHT     mut-addon-no-timeout           DispatchBounded violated, as required            generated=2 distinct=2 depth=2 1.0s
CAUGHT     mut-fault-owner                MatchingReadsOnly violated, as required          generated=54 distinct=18 depth=3 1.0s
CAUGHT     mut-fault-target               MatchingReadsOnly violated, as required          generated=40 distinct=16 depth=3 1.0s
CAUGHT     mut-fault-retained             ConsumptionBound violated, as required           generated=39 distinct=14 depth=3 1.0s
CAUGHT     mut-iter-yield-skipped         SkippedNeverYielded violated, as required        generated=184 distinct=168 depth=3 1.1s
CAUGHT     mut-iter-miss-nonadjacent      RepeatedNeverAccepted violated, as required      generated=4762 distinct=3832 depth=9 1.2s
CAUGHT     mut-iter-notify-safety         SafeLimitNeverNotifiesTruncated violated, as required generated=6473 distinct=5303 depth=10 1.2s
CAUGHT     mut-iter-unbounded-seen        SeenBounded violated, as required                generated=14416 distinct=11009 depth=12 1.2s
CAUGHT     mut-iter-truncate-at-cap       EndIsTruthful violated, as required              generated=6716 distinct=5474 depth=10 1.3s
CAUGHT     mut-iter-wrong-first           FirstSeenAccurate violated, as required          generated=4812 distinct=3819 depth=9 1.4s
CAUGHT     mut-iter-extra-request         RequestsWithinLimit violated, as required        generated=813 distinct=557 depth=5 0.8s
CAUGHT     mut-batch-missing-create-id    OutcomeIsTruthful violated, as required          generated=384 distinct=274 depth=3 0.9s
CAUGHT     mut-batch-resend-proxy429      ResentOnlyAfter429 violated, as required         generated=359 distinct=261 depth=3 1.0s
CAUGHT     mut-batch-reject-proxy429      OutcomeIsTruthful violated, as required          generated=349 distinct=254 depth=3 1.0s
CAUGHT     mut-batch-delay-stop           UnknownStopsBatch violated, as required          generated=704 distinct=464 depth=3 0.9s
CAUGHT     mut-batch-resend-unknown       ResentOnlyAfter429 violated, as required         generated=362 distinct=264 depth=3 0.9s
CAUGHT     mut-batch-apply-twice          AppliedAtMostOnce violated, as required          generated=6212 distinct=3176 depth=5 1.1s
CAUGHT     mut-batch-resend-refused       ResentOnlyAfter429 violated, as required         generated=254 distinct=194 depth=3 0.9s
CAUGHT     mut-batch-unbounded-waits      ResentOnlyAfter429 violated, as required         generated=3756 distinct=2009 depth=5 1.1s
CAUGHT     mut-batch-unknown-goes-on      StopIsFinal violated, as required                generated=2818 distinct=1541 depth=4 1.1s
CAUGHT     mut-batch-limit-goes-on        StopIsFinal violated, as required                generated=2279 distinct=1265 depth=4 1.0s
CAUGHT     mut-batch-ignore-stop          StopIsFinal violated, as required                generated=308 distinct=230 depth=3 1.0s
CAUGHT     mut-batch-wake-ignores-stop    StopIsFinal violated, as required                generated=3965 distinct=2087 depth=5 1.0s
CAUGHT     mut-batch-skip-sends           SkippedWasNotSent violated, as required          generated=308 distinct=230 depth=3 0.9s
CAUGHT     mut-batch-hide-refused         EveryRowReportedOnce violated, as required       generated=472632 distinct=148969 depth=10 2.9s
CAUGHT     mut-batch-drop-in-flight       EveryRowReportedOnce violated, as required       generated=82737 distinct=36865 depth=8 1.7s
CAUGHT     mut-batch-send-unchecked       InvalidBatchSendsNothing violated, as required   generated=33 distinct=33 depth=2 1.4s
CAUGHT     mut-batch-split-take           AppliedAtMostOnce violated, as required          generated=20801 distinct=8927 depth=7 1.6s
CAUGHT     mut-batch-rejected-may-apply   OutcomeIsTruthful violated, as required          generated=368 distinct=264 depth=3 1.0s
CAUGHT     mut-batch-output-goes-on       StopIsFinal violated, as required                generated=14112 distinct=6090 depth=6 1.2s
CAUGHT     mut-batch-quit-rejected        OutcomeIsTruthful violated, as required          generated=5967 distinct=2874 depth=5 1.2s
CAUGHT     mut-batch-quit-skipped         SkippedWasNotSent violated, as required          generated=5939 distinct=2871 depth=5 1.1s
CAUGHT     mut-batch-wait-for-reader      QuitEnds violated, as required                   generated=14245 distinct=6110 depth=6 1.2s
CAUGHT     mut-batch-quit-silent          EveryRowReportedOnce violated, as required       generated=1436693 distinct=440244 depth=12 5.9s
CAUGHT     mut-stream-skip-permit         Permits violated, as required                    generated=193 distinct=127 depth=7 1.1s
CAUGHT     mut-stream-running-only        Backpressure violated, as required               generated=206 distinct=129 depth=8 1.2s
CAUGHT     mut-stream-start-after-abort   NoLateStart violated, as required                generated=32 distinct=27 depth=4 1.1s
CAUGHT     mut-stream-start-after-close   NoLateStart violated, as required                generated=362 distinct=224 depth=8 1.1s
CAUGHT     mut-stream-lose-in-flight      EveryStartedYielded violated, as required        generated=76 distinct=50 depth=5 1.0s
CAUGHT     mut-stream-return-no-wait      ReturnWaits violated, as required                generated=461 distinct=272 depth=9 1.1s
CAUGHT     mut-read-only-executes         ReadOnlyNeverDispatches violated, as required    generated=77607 distinct=39748 depth=10 2.5s
CAUGHT     mut-read-only-burns            ReadOnlyKeepsTokens violated, as required        generated=18423 distinct=10848 depth=7 1.9s
CAUGHT     mut-verification-slots         ProbeSlotBound violated, as required             generated=599 distinct=233 depth=6 1.4s
CAUGHT     mut-duplicate-probe            SingleFlight violated, as required               generated=11 distinct=8 depth=3 0.8s
CAUGHT     mut-positive-cache             PositiveCacheHit violated, as required           generated=46 distinct=27 depth=4 0.9s
CAUGHT     mut-negative-cache             NegativeCacheHit violated, as required           generated=54 distinct=31 depth=4 0.9s
CAUGHT     mut-verdict-capacity           VerdictCacheBound violated, as required          generated=101 distinct=59 depth=5 0.8s
CAUGHT     mut-grace-at-start             GraceAtCompletion violated, as required          generated=4695 distinct=1542 depth=9 1.0s
CAUGHT     mut-key-heavy                  OnlyLighterMayDisplace violated, as required     generated=5002 distinct=257 depth=5 1.3s
CAUGHT     mut-key-byte-tie               HeaviestEviction violated, as required           generated=5134 distinct=265 depth=5 1.3s
CAUGHT     mut-key-newest                 HeaviestEviction violated, as required           generated=5128 distinct=266 depth=5 1.4s
CAUGHT     mut-key-scope                  ScopeRespected violated, as required             generated=889 distinct=49 depth=4 1.1s
CAUGHT     mut-key-keep-mismatch          WrongCallBurnsToken violated, as required        generated=889 distinct=49 depth=4 1.0s
CAUGHT     mut-key-reveal-foreign         ConfirmationRecovery violated, as required       generated=724 distinct=47 depth=4 1.0s
CAUGHT     mut-key-retry-unavailable      ConfirmationRecovery violated, as required       generated=87 distinct=18 depth=3 0.9s
CAUGHT     mut-key-remember-consumed      ConfirmationRecovery violated, as required       generated=6285 distinct=328 depth=5 1.2s
CAUGHT     mut-key-remember-unbound       ConfirmationRecovery violated, as required       generated=35569 distinct=1436 depth=6 1.9s
CAUGHT     mut-key-forget-pruned          ConfirmationRecovery violated, as required       generated=35611 distinct=1433 depth=6 1.9s
CAUGHT     mut-key-unbounded-memory       ExpiredMemoryBound violated, as required         generated=1652069 distinct=38325 depth=9 8.5s
CAUGHT     mut-confirm-hide-expiry        ConfirmationRecovery violated, as required       generated=140031 distinct=73275 depth=10 3.6s
CAUGHT     mut-write-drop-ack             DispatchedWriteRecovery violated, as required    generated=20 distinct=10 depth=2 1.3s
CAUGHT     mut-write-unsafe-delay         DispatchedWriteRecovery violated, as required    generated=24 distinct=10 depth=2 1.3s
CAUGHT     mut-write-unmarked             DispatchedWriteRecovery violated, as required    generated=150 distinct=18 depth=3 1.3s
CAUGHT     mut-write-mark-lookup          DispatchedWriteRecovery violated, as required    generated=192 distinct=26 depth=3 1.2s
CAUGHT     mut-write-shared               DispatchedWriteRecovery violated, as required    generated=189 distinct=21 depth=3 1.1s
CAUGHT     mut-write-ignore-mark          DispatchedWriteRecovery violated, as required    generated=171 distinct=20 depth=3 1.1s
CAUGHT     mut-write-keep-write-action    DispatchedWriteRecovery violated, as required    generated=150 distinct=18 depth=3 1.1s
CAUGHT     mut-write-forbidden-drops-read-back DispatchedWriteRecovery violated, as required    generated=158 distinct=20 depth=3 1.0s
CAUGHT     mut-write-repeat-limited-write DispatchedWriteRecovery violated, as required    generated=24 distinct=10 depth=2 1.1s
CAUGHT     mut-key-unverified             VerifiedOwners violated, as required             generated=19 distinct=8 depth=3 1.1s
CAUGHT     mut-key-unbounded              StaleAdmissionBound violated, as required        generated=18817 distinct=801 depth=5 1.6s
CAUGHT     mut-key-negative               NegativeDenied violated, as required             generated=33 distinct=8 depth=3 1.3s
CAUGHT     mut-key-evict-light            HeaviestEviction violated, as required           generated=27725 distinct=1133 depth=6 1.9s
CAUGHT     mut-key-workspace-quota        KeyQuota violated, as required                   generated=1046 distinct=58 depth=4 1.1s
CAUGHT     mut-key-refuse-light           FairRefusal violated, as required                generated=4553 distinct=233 depth=5 1.2s
CAUGHT     mut-key-replay                 SingleUse violated, as required                  generated=6507 distinct=330 depth=5 1.2s
CAUGHT     mut-key-foreign                BindingIsolation violated, as required           generated=854 distinct=49 depth=4 1.1s
CAUGHT     mut-key-expiry                 ExpiryRespected violated, as required            generated=6517 distinct=323 depth=5 1.5s
CAUGHT     mut-key-capacity               CapacityBound violated, as required              generated=3812 distinct=214 depth=4 1.4s
CAUGHT     mut-sdk-trust-stream-error     ForeignErrorKeepsStatus violated, as required    generated=168413 distinct=111352 depth=7 3.9s
CAUGHT     mut-sdk-limited-404            Empty404Uncertain violated, as required          generated=170641 distinct=112618 depth=7 3.5s
CAUGHT     mut-sdk-invalid-utf8           StrictDecodeKeepsStatus violated, as required    generated=168356 distinct=111285 depth=7 4.0s
CAUGHT     mut-sdk-accept-raw-error       RawErrorInspected violated, as required          generated=171255 distinct=113019 depth=7 3.9s
CAUGHT     mut-sdk-disable-create-id      CreateIdChecked violated, as required            generated=170104 distinct=112313 depth=7 3.4s
CAUGHT     mut-sdk-ignore-extractor       CreateIdChecked violated, as required            generated=170065 distinct=112290 depth=7 3.4s
CAUGHT     mut-sdk-no-composed-deadline   ComposedAttemptBounded violated, as required     generated=5827 distinct=5301 depth=4 2.2s
CAUGHT     mut-sdk-opt-in-post            NoUnsafeRedispatch violated, as required         generated=800142 distinct=473698 depth=9 8.6s
CAUGHT     mut-sdk-opt-in-patch           NoUnsafeRedispatch violated, as required         generated=234043 distinct=137892 depth=9 3.9s
CAUGHT     mut-sdk-resend-proxy429        NoUnsafeRedispatch violated, as required         generated=1049033 distinct=619822 depth=9 10.7s
CAUGHT     mut-composed-resend-proxy429   UncertainStopsWrites violated, as required       generated=324837 distinct=207153 depth=7 5.1s
CAUGHT     mut-sdk-resend-5xx             UncertainStopsWrites violated, as required       generated=1049358 distinct=619980 depth=9 11.4s
CAUGHT     mut-composed-resend-5xx        NoUnsafeRedispatch violated, as required         generated=324428 distinct=206919 depth=7 5.4s
CAUGHT     mut-sdk-apply-twice            AtMostOneApplication violated, as required       generated=325038 distinct=207284 depth=7 4.8s
CAUGHT     mut-sdk-resend-io              NoUnsafeRedispatch violated, as required         generated=1050178 distinct=620823 depth=9 11.6s
CAUGHT     mut-sdk-resend-connect         NoUnsafeRedispatch violated, as required         generated=1050745 distinct=621139 depth=9 11.7s
CAUGHT     mut-composed-resend-io         UncertainStopsWrites violated, as required       generated=324737 distinct=207101 depth=7 4.8s
CAUGHT     mut-sdk-resend-timeout         UncertainStopsWrites violated, as required       generated=633568 distinct=384841 depth=8 8.0s
CAUGHT     mut-sdk-resend-oversized       UncertainStopsWrites violated, as required       generated=1630513 distinct=930813 depth=10 19.4s
CAUGHT     mut-sdk-resend-decode          UncertainStopsWrites violated, as required       generated=1630291 distinct=930631 depth=10 19.1s
CAUGHT     mut-sdk-resend-missing-id      UncertainStopsWrites violated, as required       generated=1724822 distinct=976082 depth=10 20.3s
CAUGHT     mut-sdk-readback-resends       UncertainStopsWrites violated, as required       generated=4634158 distinct=2259345 depth=13 41.3s
CAUGHT     mut-sdk-readback-third         ReadbackBound violated, as required              generated=584282 distinct=356009 depth=8 9.7s
CAUGHT     mut-sdk-refusal-reused         NoUnsafeRedispatch violated, as required         generated=4655907 distinct=2244449 depth=13 35.4s
CAUGHT     mut-sdk-disabled-429           ComposedRespectsPolicy violated, as required     generated=57889 distinct=46798 depth=5 2.5s
CAUGHT     mut-sdk-borrow-opt-in          GeneratedRespectsPolicy violated, as required    generated=150760 distinct=107897 depth=6 3.5s
CAUGHT     mut-sdk-oversized-429          NoUnsafeRedispatch violated, as required         generated=345819 distinct=220773 depth=7 5.0s
CAUGHT     mut-sdk-reject-at-cap          RefusalInspection violated, as required          generated=19469 distinct=16948 depth=4 2.1s
CAUGHT     mut-sdk-skip-confirm           ReadbackOrder violated, as required              generated=52903 distinct=43368 depth=5 2.3s
CAUGHT     mut-sdk-proxy429-definite      WriteOutcomeSound violated, as required          generated=306287 distinct=196232 depth=7 4.6s
CAUGHT     mut-sdk-incomplete-definite    RefusalEvidence violated, as required            generated=306573 distinct=196410 depth=7 4.2s
CAUGHT     mut-sdk-missing-id-definite    RefusalEvidence violated, as required            generated=368811 distinct=232843 depth=7 5.0s
CAUGHT     mut-sdk-ignore-prior-mark      RefusalEvidence violated, as required            generated=19321 distinct=16971 depth=4 2.4s
CAUGHT     mut-strict-json-success        StrictDecodeKeepsStatus violated, as required    generated=271018 distinct=179048 depth=7 4.6s
CAUGHT     revert-sdk-24                  BodyCutKeepsStatus violated, as required         generated=271016 distinct=179051 depth=7 4.3s
CAUGHT     revert-strict-cut-decode       BodyCutKeepsStatus violated, as required         generated=271014 distinct=179050 depth=7 4.7s
CAUGHT     mut-body-cut-definite          WriteOutcomeSound violated, as required          generated=306380 distinct=196306 depth=7 5.4s
CAUGHT     mut-body-cut-retries-post      NoUnsafeRedispatch violated, as required         generated=1721132 distinct=973897 depth=10 16.0s
CAUGHT     mut-sent-failure-never-sent    WriteOutcomeSound violated, as required          generated=139934 distinct=102085 depth=6 3.3s
CAUGHT     mut-body-cut-retries-write     BodyCutEndsWrite violated, as required           generated=1629897 distinct=930466 depth=10 14.9s
CAUGHT     mut-timeout-ignores-unsent-mark WriteOutcomeSound violated, as required          generated=52138 distinct=42808 depth=5 3.4s
CAUGHT     mut-timeout-retries-answered-write BodyCutEndsWrite violated, as required           generated=1049633 distinct=620502 depth=9 10.9s
CAUGHT     mut-body-timeout-retries-write BodyCutEndsWrite violated, as required           generated=2419784 distinct=1305386 depth=11 19.7s
CAUGHT     revert-sdk-34                  AbandonedResponseIsReleased violated, as required generated=43529 distinct=37085 depth=5 2.7s
CAUGHT     revert-sdk-34-generated        AbandonedResponseIsReleased violated, as required generated=43106 distinct=36810 depth=5 2.6s
CAUGHT     mut-idem-post                  NoUnsafeRedispatch violated, as required         generated=1134118 distinct=666007 depth=9 10.4s
CAUGHT     mut-composed-budget            RetryBudget violated, as required                generated=273769 distinct=180873 depth=7 5.1s
CAUGHT     mut-composed-post              NoUnsafeRedispatch violated, as required         generated=470739 distinct=295373 depth=7 6.4s
CAUGHT     mut-dispatch-after-abort       NoDispatchAfterAbort violated, as required       generated=15037 distinct=13881 depth=4 1.9s
CAUGHT     mut-follow                     AuthStaysOnTrustedOrigin violated, as required   generated=15629 distinct=14347 depth=4 1.7s
CAUGHT     mut-no-host-check              AuthStaysOnTrustedOrigin violated, as required   generated=6593 distinct=6590 depth=3 1.8s
CAUGHT     mut-no-clone                   ReplayIsComplete violated, as required           generated=274498 distinct=180751 depth=7 3.8s
CAUGHT     mut-statusless-definite        WriteOutcomeSound violated, as required          generated=136958 distinct=99756 depth=6 3.1s
CAUGHT     revert-F1                      BlockedRedirectIsTerminal violated, as required  generated=936197 distinct=563898 depth=9 9.0s
CAUGHT     revert-F1-residual             BlockedRedirectIsTerminal violated, as required  generated=934001 distinct=560577 depth=9 8.7s
CAUGHT     revert-sdk-9                   ErrorBodyKeepsStatus violated, as required       generated=270862 distinct=178975 depth=7 4.5s
CAUGHT     mut-body-signal-detached       AbortCancelsPassthroughBody violated, as required generated=543142 distinct=335572 depth=8 6.3s
CAUGHT     links-core-template            AbortReachesTransport violated, as required      generated=2524 distinct=2164 depth=5 1.5s
CAUGHT     links-core-sent                AbortReachesTransport violated, as required      generated=1958 distinct=1707 depth=5 1.1s
CAUGHT     links-property-request         AbortReachesTransport violated, as required      generated=1025 distinct=932 depth=4 1.3s
CAUGHT     links-input                    AbortReachesTransport violated, as required      generated=952 distinct=864 depth=4 1.2s
CAUGHT     links-composed-template        AbortReachesTransport violated, as required      generated=2867 distinct=2429 depth=6 1.2s
CAUGHT     links-composed-sent            AbortReachesTransport violated, as required      generated=2869 distinct=2431 depth=6 1.1s
CAUGHT     links-composed-input           AbortReachesTransport violated, as required      generated=2721 distinct=2302 depth=5 1.2s
CAUGHT     links-single-input             AbortReachesTransport violated, as required      generated=1070 distinct=986 depth=4 1.2s
CAUGHT     links-core-copy                RetriedBodySurvives violated, as required        generated=2004 distinct=1555 depth=5 1.2s
CAUGHT     links-composed-copy            RetriedBodySurvives violated, as required        generated=8317 distinct=5260 depth=7 1.3s
CAUGHT     links-composed-eager           RetriedBodySurvives violated, as required        generated=530 distinct=490 depth=4 1.1s
CAUGHT     links-retry-cancel             NeverWaitsOnCaller violated, as required         generated=238 distinct=234 depth=3 1.1s
CAUGHT     links-void-cancel              NeverWaitsOnCaller violated, as required         generated=288 distinct=284 depth=3 1.0s
CAUGHT     links-held-response            NeverWaitsOnCaller violated, as required         generated=496 distinct=460 depth=4 1.0s
CAUGHT     links-early-response           UploadIsFreed violated, as required              generated=330 distinct=326 depth=3 1.0s
CAUGHT     links-core-release             UploadIsFreed violated, as required              generated=328 distinct=324 depth=3 1.1s
CAUGHT     links-composed-release         UploadIsFreed violated, as required              generated=476 distinct=444 depth=4 1.1s
CAUGHT     links-core-release-pending     UploadIsFreed violated, as required              generated=230 distinct=226 depth=3 1.0s
CAUGHT     links-composed-release-pending UploadIsFreed violated, as required              generated=474 distinct=442 depth=4 1.0s
CAUGHT     links-composed-release-preflight UploadIsFreed violated, as required              generated=482 distinct=448 depth=4 1.0s
CAUGHT     links-strong-map               NothingOutlivesTheBody violated, as required     generated=482 distinct=448 depth=4 1.1s
PASS       layer-core-eager               all invariants hold                              generated=198112 distinct=47664 depth=17 1.7s
CAUGHT     mut-skip-rollback              CleanNoteIsTruthful violated, as required        generated=108 distinct=91 depth=5 1.1s
CAUGHT     mut-drop-no-undo               CleanNoteIsTruthful violated, as required        generated=72 distinct=67 depth=5 1.2s
CAUGHT     mut-undo-reused                NeverUndoReused violated, as required            generated=61 distinct=61 depth=5 1.0s
CAUGHT     revert-F3                      CleanNoteIsTruthful violated, as required        generated=76 distinct=74 depth=5 0.8s
CAUGHT     mut-ok-drops-possibly-committed OkReceiptIsTruthful violated, as required        generated=218 distinct=208 depth=6 1.0s
CAUGHT     mut-classifier-throw-escapes   StepFailureSettles violated, as required         generated=13 distinct=12 depth=3 1.1s
CAUGHT     mut-split-consume              SingleUse violated, as required                  generated=339166 distinct=153654 depth=15 6.0s
CAUGHT     mut-no-burn                    WrongCallBurnsToken violated, as required        generated=175023 distinct=83266 depth=12 4.4s
CAUGHT     mut-no-owner-predicate         CrossPrincipalIsolation violated, as required    generated=52813 distinct=28163 depth=9 3.7s
CAUGHT     mut-no-oauth-client-predicate  CrossPrincipalIsolation violated, as required    generated=99053 distinct=53646 depth=9 3.7s
CAUGHT     mut-no-principal-lock          QuotaBound violated, as required                 generated=276097 distinct=104123 depth=13 5.1s
CAUGHT     mut-no-expiry-check            ExpiryRespected violated, as required            generated=108589 distinct=53932 depth=11 3.8s
CAUGHT     mut-no-revision-check          DispatchMatchesIssue violated, as required       generated=62028 distinct=26355 depth=12 3.0s
CAUGHT     mut-no-workspace-guards        CrossWorkspaceIsolation violated, as required    generated=61947 distinct=26323 depth=12 2.9s
PASS       layer-workspace-check-alone    all invariants hold                              generated=103702 distinct=41300 depth=19 2.8s
PASS       layer-revision-guard-alone     all invariants hold                              generated=102876 distinct=41384 depth=19 2.8s
CAUGHT     mut-no-entry-gate              LateArrivalsRejected violated, as required       generated=539 distinct=283 depth=6 1.5s
PASS       layer-no-entry-check           all invariants hold                              generated=128090 distinct=45231 depth=33 2.2s
PASS       layer-no-pre-probe-check       all invariants hold                              generated=94569 distinct=32050 depth=33 1.7s
CAUGHT     mut-pool-end-first             PoolEndsLast violated, as required               generated=10 distinct=10 depth=3 1.2s
CAUGHT     revert-F4                      NoAdmissionAfterDrain violated, as required      generated=116 distinct=81 depth=5 0.9s
CAUGHT     revert-F5-cut                  AdmittedRequestsDrain violated, as required      generated=331 distinct=195 depth=6 0.9s
CAUGHT     revert-F5-pool                 PoolOutlivesAdmitted violated, as required       generated=2486 distinct=1171 depth=8 1.1s
CAUGHT     mut-no-handler-wait            PoolOutlivesAdmitted violated, as required       generated=12302 distinct=4584 depth=10 1.1s
CAUGHT     mut-local-deadline-first       AdmittedRequestsDrain violated, as required      generated=335 distinct=202 depth=6 1.0s
total 159.4s
exit 0 (all clear)
```

## Deep

Started `2026-12-16T08:29:33Z`. Finished `2026-12-16T08:30:31Z`. Exit code 0.

```text
CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' node formal/verify.mjs --deep
TLC: /Users/15x/.cache/tla2tools/v1.7.4/tla2tools.jar (v1.7.4)   sync commit: ec8ab534771d486e5791cfc650d61d9de39f5f20   runs: 2
PASS       sdk-deep                       all invariants hold                              generated=14592744 distinct=5871636 depth=28 57.6s
PASS       confirm-deep                   all invariants hold                              generated=9978800 distinct=3726528 depth=26 45.0s
total 57.6s
exit 0 (all clear)
```
