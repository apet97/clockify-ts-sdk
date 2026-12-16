# Verification results

Source revision `79901f7af8b87b2029226adebf753438b229f03c`. TLC v1.7.4 ran 204 distinct configurations. The runner reported zero `DRIFT`, `FINDING` or `UNEXPECTED` results.

| Suite | Runs | Generated states | Distinct states | Time | Exit |
| --- | ---: | ---: | ---: | ---: | ---: |
| Default | 17 | 87,439,871 | 7,889,942 | 162.2s | 0 |
| Mutants and controls | 185 | 43,909,352 | 23,273,931 | 179.2s | 0 |
| Deep | 2 | 24,571,544 | 9,598,164 | 78.8s | 0 |

| Mutation suite | Runs | Generated states | Distinct states |
| --- | ---: | ---: | ---: |
| Caught mutants | 180 | 43,282,003 | 23,066,302 |
| Passing controls | 5 | 627,349 | 207,629 |

The counts sum the results for each run. Times are in UTC. The excerpts include the sync test output, TLC verdicts, durations and exit messages.

## Sync tests

Started `2026-12-16T08:04:36Z`. Finished `2026-12-16T08:04:36Z`. Exit code 0.

```text
CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' node --test formal/sync.test.mjs
✔ anchors match distinct ordered source fragments verbatim (1.018459ms)
✔ coverage must name current source symbols and model definitions (0.902541ms)
✔ the skill must identify exactly the runner's sync revision (0.205167ms)
✔ an edit outside the anchors still invalidates the reviewed source (368.436542ms)
✔ generated request code between anchors must match the tracked emitter (1.0245ms)
ℹ tests 5
ℹ suites 0
ℹ pass 5
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 461.161875
```

## Default

Started `2026-12-16T08:04:36Z`. Finished `2026-12-16T08:07:18Z`. Exit code 0.

```text
CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' node formal/verify.mjs
PASS       key-verification               all invariants hold                              generated=27011 distinct=4720 depth=15 1.6s
PASS       write-recovery                 all invariants hold                              generated=661 distinct=36 depth=5 1.3s
PASS       api-key-confirm                all invariants hold                              generated=67090317 distinct=609171 depth=20 162.1s
PASS       sdk-full                       all invariants hold                              generated=12587345 distinct=4935113 depth=28 82.8s
PASS       request-links                  all invariants hold                              generated=198112 distinct=47664 depth=17 2.4s
PASS       compose-current                all invariants hold                              generated=379 distinct=250 depth=7 1.6s
PASS       compose-ambiguous              all invariants hold                              generated=1087 distinct=726 depth=7 1.4s
PASS       confirm-race                   all invariants hold                              generated=467856 distinct=200376 depth=24 5.5s
PASS       confirm-read-only              all invariants hold                              generated=117264 distinct=49984 depth=18 3.8s
PASS       confirm-admin                  all invariants hold                              generated=102876 distinct=41384 depth=19 3.2s
PASS       confirm-clients                all invariants hold                              generated=742400 distinct=350256 depth=24 7.0s
PASS       drain-current                  all invariants hold                              generated=94569 distinct=32050 depth=33 2.2s
PASS       batch-run                      all invariants hold                              generated=5980784 distinct=1606528 depth=21 29.1s
PASS       bounded-stream                 all invariants hold                              generated=5684 distinct=2697 depth=25 1.9s
PASS       addon-lifecycle                all invariants hold                              generated=12490 distinct=1743 depth=10 1.6s
PASS       fault-controls                 all invariants hold                              generated=116 distinct=24 depth=4 1.1s
PASS       iter-pages                     all invariants hold                              generated=10920 distinct=7220 depth=10 1.6s
total 162.2s
exit 0 (all clear)
```

## Mutants and controls

Started `2026-12-16T08:07:18Z`. Finished `2026-12-16T08:10:18Z`. Exit code 0.

```text
CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' node formal/verify.mjs --mutants
CAUGHT     mut-addon-stale                StaleIgnored violated, as required               generated=1202 distinct=395 depth=5 1.2s
CAUGHT     mut-addon-settings             SettingsPreserveStatus violated, as required     generated=1266 distinct=408 depth=6 1.2s
CAUGHT     mut-addon-no-timeout           DispatchBounded violated, as required            generated=2 distinct=2 depth=2 1.1s
CAUGHT     mut-fault-owner                MatchingReadsOnly violated, as required          generated=55 distinct=18 depth=3 1.1s
CAUGHT     mut-fault-target               MatchingReadsOnly violated, as required          generated=40 distinct=16 depth=3 1.0s
CAUGHT     mut-fault-retained             ConsumptionBound violated, as required           generated=39 distinct=14 depth=3 1.0s
CAUGHT     mut-iter-yield-skipped         SkippedNeverYielded violated, as required        generated=180 distinct=166 depth=3 1.1s
CAUGHT     mut-iter-miss-nonadjacent      RepeatedNeverAccepted violated, as required      generated=4618 distinct=3715 depth=9 1.3s
CAUGHT     mut-iter-notify-safety         SafeLimitNeverNotifiesTruncated violated, as required generated=6547 distinct=5370 depth=10 1.2s
CAUGHT     mut-iter-unbounded-seen        SeenBounded violated, as required                generated=14298 distinct=11024 depth=12 1.5s
CAUGHT     mut-iter-truncate-at-cap       EndIsTruthful violated, as required              generated=6570 distinct=5344 depth=10 1.6s
CAUGHT     mut-iter-wrong-first           FirstSeenAccurate violated, as required          generated=4826 distinct=3832 depth=9 1.5s
CAUGHT     mut-iter-extra-request         RequestsWithinLimit violated, as required        generated=693 distinct=505 depth=5 0.9s
CAUGHT     mut-batch-missing-create-id    OutcomeIsTruthful violated, as required          generated=373 distinct=269 depth=3 1.0s
CAUGHT     mut-batch-resend-proxy429      ResentOnlyAfter429 violated, as required         generated=370 distinct=266 depth=3 1.1s
CAUGHT     mut-batch-reject-proxy429      OutcomeIsTruthful violated, as required          generated=367 distinct=266 depth=3 1.1s
CAUGHT     mut-batch-delay-stop           UnknownStopsBatch violated, as required          generated=704 distinct=464 depth=3 1.0s
CAUGHT     mut-batch-resend-unknown       ResentOnlyAfter429 violated, as required         generated=368 distinct=264 depth=3 1.0s
CAUGHT     mut-batch-apply-twice          AppliedAtMostOnce violated, as required          generated=6054 distinct=3108 depth=5 1.3s
CAUGHT     mut-batch-resend-refused       ResentOnlyAfter429 violated, as required         generated=254 distinct=194 depth=3 1.1s
CAUGHT     mut-batch-unbounded-waits      ResentOnlyAfter429 violated, as required         generated=3879 distinct=2042 depth=5 1.4s
CAUGHT     mut-batch-unknown-goes-on      StopIsFinal violated, as required                generated=2815 distinct=1537 depth=4 1.3s
CAUGHT     mut-batch-limit-goes-on        StopIsFinal violated, as required                generated=2305 distinct=1271 depth=4 1.2s
CAUGHT     mut-batch-ignore-stop          StopIsFinal violated, as required                generated=297 distinct=222 depth=3 1.1s
CAUGHT     mut-batch-wake-ignores-stop    StopIsFinal violated, as required                generated=3847 distinct=2037 depth=5 1.1s
CAUGHT     mut-batch-skip-sends           SkippedWasNotSent violated, as required          generated=288 distinct=216 depth=3 1.0s
CAUGHT     mut-batch-hide-refused         EveryRowReportedOnce violated, as required       generated=459460 distinct=145094 depth=10 3.2s
CAUGHT     mut-batch-drop-in-flight       EveryRowReportedOnce violated, as required       generated=82825 distinct=36903 depth=8 1.9s
CAUGHT     mut-batch-send-unchecked       InvalidBatchSendsNothing violated, as required   generated=34 distinct=34 depth=2 1.5s
CAUGHT     mut-batch-split-take           AppliedAtMostOnce violated, as required          generated=21220 distinct=9113 depth=7 1.8s
CAUGHT     mut-batch-rejected-may-apply   OutcomeIsTruthful violated, as required          generated=337 distinct=245 depth=3 1.0s
CAUGHT     mut-batch-output-goes-on       StopIsFinal violated, as required                generated=13999 distinct=6074 depth=6 1.3s
CAUGHT     mut-batch-quit-rejected        OutcomeIsTruthful violated, as required          generated=6027 distinct=2898 depth=5 1.4s
CAUGHT     mut-batch-quit-skipped         SkippedWasNotSent violated, as required          generated=5962 distinct=2874 depth=5 1.2s
CAUGHT     mut-batch-wait-for-reader      QuitEnds violated, as required                   generated=14663 distinct=6256 depth=6 1.4s
CAUGHT     mut-batch-quit-silent          EveryRowReportedOnce violated, as required       generated=1436807 distinct=440272 depth=12 6.5s
CAUGHT     mut-stream-skip-permit         Permits violated, as required                    generated=180 distinct=121 depth=7 1.3s
CAUGHT     mut-stream-running-only        Backpressure violated, as required               generated=283 distinct=180 depth=8 1.1s
CAUGHT     mut-stream-start-after-abort   NoLateStart violated, as required                generated=30 distinct=27 depth=4 1.0s
CAUGHT     mut-stream-start-after-close   NoLateStart violated, as required                generated=293 distinct=187 depth=8 1.0s
CAUGHT     mut-stream-lose-in-flight      EveryStartedYielded violated, as required        generated=81 distinct=51 depth=5 1.0s
CAUGHT     mut-stream-return-no-wait      ReturnWaits violated, as required                generated=443 distinct=262 depth=9 1.0s
CAUGHT     mut-read-only-executes         ReadOnlyNeverDispatches violated, as required    generated=77585 distinct=39740 depth=10 2.6s
CAUGHT     mut-read-only-burns            ReadOnlyKeepsTokens violated, as required        generated=18422 distinct=10848 depth=7 2.0s
CAUGHT     mut-verification-slots         ProbeSlotBound violated, as required             generated=570 distinct=225 depth=6 1.5s
CAUGHT     mut-duplicate-probe            SingleFlight violated, as required               generated=11 distinct=8 depth=3 1.0s
CAUGHT     mut-positive-cache             PositiveCacheHit violated, as required           generated=64 distinct=35 depth=4 1.1s
CAUGHT     mut-negative-cache             NegativeCacheHit violated, as required           generated=69 distinct=38 depth=4 1.0s
CAUGHT     mut-verdict-capacity           VerdictCacheBound violated, as required          generated=101 distinct=59 depth=5 0.9s
CAUGHT     mut-grace-at-start             GraceAtCompletion violated, as required          generated=5149 distinct=1679 depth=9 1.1s
CAUGHT     mut-key-heavy                  OnlyLighterMayDisplace violated, as required     generated=5237 distinct=268 depth=5 1.4s
CAUGHT     mut-key-byte-tie               HeaviestEviction violated, as required           generated=4651 distinct=237 depth=5 1.5s
CAUGHT     mut-key-newest                 HeaviestEviction violated, as required           generated=4529 distinct=230 depth=5 1.4s
CAUGHT     mut-key-scope                  ScopeRespected violated, as required             generated=889 distinct=49 depth=4 1.2s
CAUGHT     mut-key-keep-mismatch          WrongCallBurnsToken violated, as required        generated=889 distinct=49 depth=4 0.9s
CAUGHT     mut-key-reveal-foreign         ConfirmationRecovery violated, as required       generated=854 distinct=49 depth=4 1.0s
CAUGHT     mut-key-retry-unavailable      ConfirmationRecovery violated, as required       generated=87 distinct=18 depth=3 1.1s
CAUGHT     mut-key-remember-consumed      ConfirmationRecovery violated, as required       generated=5380 distinct=278 depth=5 1.3s
CAUGHT     mut-key-remember-unbound       ConfirmationRecovery violated, as required       generated=32365 distinct=1317 depth=6 2.4s
CAUGHT     mut-key-forget-pruned          ConfirmationRecovery violated, as required       generated=35848 distinct=1450 depth=6 2.4s
CAUGHT     mut-key-unbounded-memory       ExpiredMemoryBound violated, as required         generated=1646984 distinct=38107 depth=9 9.8s
CAUGHT     mut-confirm-hide-expiry        ConfirmationRecovery violated, as required       generated=140142 distinct=73310 depth=10 4.0s
CAUGHT     mut-write-drop-ack             DispatchedWriteRecovery violated, as required    generated=20 distinct=10 depth=2 1.4s
CAUGHT     mut-write-unsafe-delay         DispatchedWriteRecovery violated, as required    generated=24 distinct=10 depth=2 1.4s
CAUGHT     mut-write-unmarked             DispatchedWriteRecovery violated, as required    generated=150 distinct=18 depth=3 1.3s
CAUGHT     mut-write-mark-lookup          DispatchedWriteRecovery violated, as required    generated=192 distinct=26 depth=3 1.1s
CAUGHT     mut-write-shared               DispatchedWriteRecovery violated, as required    generated=189 distinct=21 depth=3 1.0s
CAUGHT     mut-write-ignore-mark          DispatchedWriteRecovery violated, as required    generated=171 distinct=20 depth=3 1.1s
CAUGHT     mut-write-keep-write-action    DispatchedWriteRecovery violated, as required    generated=150 distinct=18 depth=3 1.2s
CAUGHT     mut-write-forbidden-drops-read-back DispatchedWriteRecovery violated, as required    generated=158 distinct=20 depth=3 1.1s
CAUGHT     mut-write-repeat-limited-write DispatchedWriteRecovery violated, as required    generated=24 distinct=10 depth=2 1.1s
CAUGHT     mut-key-unverified             VerifiedOwners violated, as required             generated=19 distinct=8 depth=3 1.3s
CAUGHT     mut-key-unbounded              StaleAdmissionBound violated, as required        generated=14259 distinct=632 depth=5 1.7s
CAUGHT     mut-key-negative               NegativeDenied violated, as required             generated=33 distinct=8 depth=3 1.2s
CAUGHT     mut-key-evict-light            HeaviestEviction violated, as required           generated=27234 distinct=1108 depth=6 2.1s
CAUGHT     mut-key-workspace-quota        KeyQuota violated, as required                   generated=925 distinct=50 depth=4 1.4s
CAUGHT     mut-key-refuse-light           FairRefusal violated, as required                generated=4431 distinct=229 depth=5 1.5s
CAUGHT     mut-key-replay                 SingleUse violated, as required                  generated=5444 distinct=280 depth=5 1.5s
CAUGHT     mut-key-foreign                BindingIsolation violated, as required           generated=854 distinct=49 depth=4 1.3s
CAUGHT     mut-key-expiry                 ExpiryRespected violated, as required            generated=6496 distinct=331 depth=5 1.8s
CAUGHT     mut-key-capacity               CapacityBound violated, as required              generated=4431 distinct=243 depth=5 1.6s
CAUGHT     mut-sdk-trust-stream-error     ForeignErrorKeepsStatus violated, as required    generated=168313 distinct=111266 depth=7 3.7s
CAUGHT     mut-sdk-limited-404            Empty404Uncertain violated, as required          generated=170193 distinct=112355 depth=7 3.9s
CAUGHT     mut-sdk-invalid-utf8           StrictDecodeKeepsStatus violated, as required    generated=168521 distinct=111390 depth=7 4.3s
CAUGHT     mut-sdk-accept-raw-error       RawErrorInspected violated, as required          generated=171509 distinct=113129 depth=7 4.4s
CAUGHT     mut-sdk-disable-create-id      CreateIdChecked violated, as required            generated=169867 distinct=112211 depth=7 4.2s
CAUGHT     mut-sdk-ignore-extractor       CreateIdChecked violated, as required            generated=170109 distinct=112310 depth=7 4.0s
CAUGHT     mut-sdk-no-composed-deadline   ComposedAttemptBounded violated, as required     generated=5830 distinct=5303 depth=4 2.6s
CAUGHT     mut-sdk-opt-in-post            NoUnsafeRedispatch violated, as required         generated=799953 distinct=473581 depth=9 9.4s
CAUGHT     mut-sdk-opt-in-patch           NoUnsafeRedispatch violated, as required         generated=234264 distinct=138027 depth=9 4.4s
CAUGHT     mut-sdk-resend-proxy429        NoUnsafeRedispatch violated, as required         generated=1048010 distinct=619265 depth=9 12.0s
CAUGHT     mut-composed-resend-proxy429   UncertainStopsWrites violated, as required       generated=324906 distinct=207199 depth=7 5.1s
CAUGHT     mut-sdk-resend-5xx             UncertainStopsWrites violated, as required       generated=1049087 distinct=619855 depth=9 12.0s
CAUGHT     mut-composed-resend-5xx        NoUnsafeRedispatch violated, as required         generated=324800 distinct=207137 depth=7 6.1s
CAUGHT     mut-sdk-apply-twice            AtMostOneApplication violated, as required       generated=325001 distinct=207259 depth=7 5.4s
CAUGHT     mut-sdk-resend-io              NoUnsafeRedispatch violated, as required         generated=1050069 distinct=620781 depth=9 11.3s
CAUGHT     mut-sdk-resend-connect         NoUnsafeRedispatch violated, as required         generated=1050517 distinct=621004 depth=9 11.9s
CAUGHT     mut-composed-resend-io         UncertainStopsWrites violated, as required       generated=324831 distinct=207153 depth=7 4.9s
CAUGHT     mut-sdk-resend-timeout         UncertainStopsWrites violated, as required       generated=633668 distinct=384903 depth=8 7.7s
CAUGHT     mut-sdk-resend-oversized       UncertainStopsWrites violated, as required       generated=1630100 distinct=930597 depth=10 20.2s
CAUGHT     mut-sdk-resend-decode          UncertainStopsWrites violated, as required       generated=1629904 distinct=930428 depth=10 21.1s
CAUGHT     mut-sdk-resend-missing-id      UncertainStopsWrites violated, as required       generated=1726351 distinct=976798 depth=10 21.9s
CAUGHT     mut-sdk-readback-resends       UncertainStopsWrites violated, as required       generated=4634653 distinct=2259545 depth=13 44.0s
CAUGHT     mut-sdk-readback-third         ReadbackBound violated, as required              generated=584337 distinct=356040 depth=8 11.5s
CAUGHT     mut-sdk-refusal-reused         NoUnsafeRedispatch violated, as required         generated=4656258 distinct=2244710 depth=13 42.1s
CAUGHT     mut-sdk-disabled-429           ComposedRespectsPolicy violated, as required     generated=57891 distinct=46800 depth=5 2.8s
CAUGHT     mut-sdk-borrow-opt-in          GeneratedRespectsPolicy violated, as required    generated=150788 distinct=107913 depth=6 3.9s
CAUGHT     mut-sdk-oversized-429          NoUnsafeRedispatch violated, as required         generated=345754 distinct=220728 depth=7 5.6s
CAUGHT     mut-sdk-reject-at-cap          RefusalInspection violated, as required          generated=19468 distinct=16948 depth=4 2.1s
CAUGHT     mut-sdk-skip-confirm           ReadbackOrder violated, as required              generated=52939 distinct=43401 depth=5 2.8s
CAUGHT     mut-sdk-proxy429-definite      WriteOutcomeSound violated, as required          generated=306290 distinct=196233 depth=7 4.9s
CAUGHT     mut-sdk-incomplete-definite    RefusalEvidence violated, as required            generated=306646 distinct=196441 depth=7 5.7s
CAUGHT     mut-sdk-missing-id-definite    RefusalEvidence violated, as required            generated=369071 distinct=232996 depth=7 6.3s
CAUGHT     mut-sdk-ignore-prior-mark      RefusalEvidence violated, as required            generated=19321 distinct=16971 depth=4 2.9s
CAUGHT     mut-strict-json-success        StrictDecodeKeepsStatus violated, as required    generated=270787 distinct=178912 depth=7 4.4s
CAUGHT     revert-sdk-24                  BodyCutKeepsStatus violated, as required         generated=271182 distinct=179121 depth=7 4.8s
CAUGHT     revert-strict-cut-decode       BodyCutKeepsStatus violated, as required         generated=271025 distinct=179056 depth=7 4.2s
CAUGHT     mut-body-cut-definite          WriteOutcomeSound violated, as required          generated=306579 distinct=196399 depth=7 5.1s
CAUGHT     mut-body-cut-retries-post      NoUnsafeRedispatch violated, as required         generated=1721410 distinct=974016 depth=10 20.3s
CAUGHT     mut-sent-failure-never-sent    WriteOutcomeSound violated, as required          generated=139681 distinct=101919 depth=6 3.7s
CAUGHT     mut-body-cut-retries-write     BodyCutEndsWrite violated, as required           generated=1630013 distinct=930520 depth=10 20.7s
CAUGHT     mut-timeout-ignores-unsent-mark WriteOutcomeSound violated, as required          generated=52112 distinct=42796 depth=5 4.6s
CAUGHT     mut-timeout-retries-answered-write BodyCutEndsWrite violated, as required           generated=1049980 distinct=620678 depth=9 15.9s
CAUGHT     mut-body-timeout-retries-write BodyCutEndsWrite violated, as required           generated=2420374 distinct=1305662 depth=11 25.1s
CAUGHT     revert-sdk-34                  AbandonedResponseIsReleased violated, as required generated=43532 distinct=37086 depth=5 2.4s
CAUGHT     revert-sdk-34-generated        AbandonedResponseIsReleased violated, as required generated=44157 distinct=37495 depth=5 3.4s
CAUGHT     mut-idem-post                  NoUnsafeRedispatch violated, as required         generated=1133967 distinct=665894 depth=9 12.2s
CAUGHT     mut-composed-budget            RetryBudget violated, as required                generated=273952 distinct=180977 depth=7 5.4s
CAUGHT     mut-composed-post              NoUnsafeRedispatch violated, as required         generated=470645 distinct=295312 depth=7 7.5s
CAUGHT     mut-dispatch-after-abort       NoDispatchAfterAbort violated, as required       generated=15055 distinct=13897 depth=4 2.0s
CAUGHT     mut-follow                     AuthStaysOnTrustedOrigin violated, as required   generated=15620 distinct=14341 depth=4 1.9s
CAUGHT     mut-no-host-check              AuthStaysOnTrustedOrigin violated, as required   generated=6592 distinct=6589 depth=3 2.0s
CAUGHT     mut-no-clone                   ReplayIsComplete violated, as required           generated=274575 distinct=180783 depth=7 5.3s
CAUGHT     mut-statusless-definite        WriteOutcomeSound violated, as required          generated=136906 distinct=99730 depth=6 4.3s
CAUGHT     revert-F1                      BlockedRedirectIsTerminal violated, as required  generated=936092 distinct=563875 depth=9 10.0s
CAUGHT     revert-F1-residual             BlockedRedirectIsTerminal violated, as required  generated=933995 distinct=560569 depth=9 9.4s
CAUGHT     revert-sdk-9                   ErrorBodyKeepsStatus violated, as required       generated=270760 distinct=178930 depth=7 5.2s
CAUGHT     mut-body-signal-detached       AbortCancelsPassthroughBody violated, as required generated=542930 distinct=335463 depth=8 7.2s
CAUGHT     links-core-template            AbortReachesTransport violated, as required      generated=2536 distinct=2176 depth=5 1.5s
CAUGHT     links-core-sent                AbortReachesTransport violated, as required      generated=1927 distinct=1687 depth=5 1.5s
CAUGHT     links-property-request         AbortReachesTransport violated, as required      generated=1046 distinct=948 depth=4 1.3s
CAUGHT     links-input                    AbortReachesTransport violated, as required      generated=950 distinct=862 depth=4 1.3s
CAUGHT     links-composed-template        AbortReachesTransport violated, as required      generated=2872 distinct=2433 depth=6 1.3s
CAUGHT     links-composed-sent            AbortReachesTransport violated, as required      generated=2866 distinct=2426 depth=6 1.3s
CAUGHT     links-composed-input           AbortReachesTransport violated, as required      generated=2739 distinct=2314 depth=5 1.3s
CAUGHT     links-single-input             AbortReachesTransport violated, as required      generated=1070 distinct=986 depth=4 1.3s
CAUGHT     links-core-copy                RetriedBodySurvives violated, as required        generated=1969 distinct=1534 depth=5 1.2s
CAUGHT     links-composed-copy            RetriedBodySurvives violated, as required        generated=8362 distinct=5280 depth=7 1.4s
CAUGHT     links-composed-eager           RetriedBodySurvives violated, as required        generated=530 distinct=492 depth=4 1.2s
CAUGHT     links-retry-cancel             NeverWaitsOnCaller violated, as required         generated=238 distinct=234 depth=3 1.1s
CAUGHT     links-void-cancel              NeverWaitsOnCaller violated, as required         generated=288 distinct=284 depth=3 1.0s
CAUGHT     links-held-response            NeverWaitsOnCaller violated, as required         generated=492 distinct=457 depth=4 1.0s
CAUGHT     links-early-response           UploadIsFreed violated, as required              generated=330 distinct=326 depth=3 1.1s
CAUGHT     links-core-release             UploadIsFreed violated, as required              generated=328 distinct=324 depth=3 1.0s
CAUGHT     links-composed-release         UploadIsFreed violated, as required              generated=476 distinct=444 depth=4 1.1s
CAUGHT     links-core-release-pending     UploadIsFreed violated, as required              generated=230 distinct=226 depth=3 1.0s
CAUGHT     links-composed-release-pending UploadIsFreed violated, as required              generated=474 distinct=442 depth=4 1.2s
CAUGHT     links-composed-release-preflight UploadIsFreed violated, as required              generated=482 distinct=448 depth=4 1.3s
CAUGHT     links-strong-map               NothingOutlivesTheBody violated, as required     generated=482 distinct=448 depth=4 1.5s
PASS       layer-core-eager               all invariants hold                              generated=198112 distinct=47664 depth=17 2.5s
CAUGHT     mut-skip-rollback              CleanNoteIsTruthful violated, as required        generated=131 distinct=108 depth=5 1.4s
CAUGHT     mut-drop-no-undo               CleanNoteIsTruthful violated, as required        generated=73 distinct=66 depth=5 1.6s
CAUGHT     mut-undo-reused                NeverUndoReused violated, as required            generated=91 distinct=91 depth=5 1.2s
CAUGHT     revert-F3                      CleanNoteIsTruthful violated, as required        generated=99 distinct=92 depth=5 1.0s
CAUGHT     mut-ok-drops-possibly-committed OkReceiptIsTruthful violated, as required        generated=222 distinct=209 depth=6 1.3s
CAUGHT     mut-classifier-throw-escapes   StepFailureSettles violated, as required         generated=13 distinct=12 depth=3 1.2s
CAUGHT     mut-split-consume              SingleUse violated, as required                  generated=336033 distinct=152309 depth=15 6.7s
CAUGHT     mut-no-burn                    WrongCallBurnsToken violated, as required        generated=174966 distinct=83243 depth=12 5.0s
CAUGHT     mut-no-owner-predicate         CrossPrincipalIsolation violated, as required    generated=52820 distinct=28167 depth=9 4.0s
CAUGHT     mut-no-oauth-client-predicate  CrossPrincipalIsolation violated, as required    generated=99045 distinct=53643 depth=9 4.4s
CAUGHT     mut-no-principal-lock          QuotaBound violated, as required                 generated=276137 distinct=104137 depth=13 5.3s
CAUGHT     mut-no-expiry-check            ExpiryRespected violated, as required            generated=109409 distinct=54339 depth=11 4.2s
CAUGHT     mut-no-revision-check          DispatchMatchesIssue violated, as required       generated=62243 distinct=26425 depth=12 3.0s
CAUGHT     mut-no-workspace-guards        CrossWorkspaceIsolation violated, as required    generated=62209 distinct=26424 depth=12 3.2s
PASS       layer-workspace-check-alone    all invariants hold                              generated=103702 distinct=41300 depth=19 2.7s
PASS       layer-revision-guard-alone     all invariants hold                              generated=102876 distinct=41384 depth=19 2.7s
CAUGHT     mut-no-entry-gate              LateArrivalsRejected violated, as required       generated=548 distinct=288 depth=6 1.3s
PASS       layer-no-entry-check           all invariants hold                              generated=128090 distinct=45231 depth=33 2.1s
PASS       layer-no-pre-probe-check       all invariants hold                              generated=94569 distinct=32050 depth=33 1.8s
CAUGHT     mut-pool-end-first             PoolEndsLast violated, as required               generated=10 distinct=10 depth=3 1.3s
CAUGHT     revert-F4                      NoAdmissionAfterDrain violated, as required      generated=195 distinct=123 depth=5 1.0s
CAUGHT     revert-F5-cut                  AdmittedRequestsDrain violated, as required      generated=326 distinct=193 depth=6 1.1s
CAUGHT     revert-F5-pool                 PoolOutlivesAdmitted violated, as required       generated=3479 distinct=1635 depth=8 1.1s
CAUGHT     mut-no-handler-wait            PoolOutlivesAdmitted violated, as required       generated=11770 distinct=4428 depth=10 1.2s
CAUGHT     mut-local-deadline-first       AdmittedRequestsDrain violated, as required      generated=426 distinct=251 depth=6 1.0s
total 179.2s
exit 0 (all clear)
```

## Deep

Started `2026-12-16T08:10:18Z`. Finished `2026-12-16T08:11:37Z`. Exit code 0.

```text
CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' node formal/verify.mjs --deep
PASS       sdk-deep                       all invariants hold                              generated=14592744 distinct=5871636 depth=28 78.8s
PASS       confirm-deep                   all invariants hold                              generated=9978800 distinct=3726528 depth=26 59.8s
total 78.8s
exit 0 (all clear)
```
