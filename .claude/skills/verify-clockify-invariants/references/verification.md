# TLC results for the 494b4d7d source review

On 16 December 2026, TLC v1.7.4 checked the local models against SDK source at `494b4d7dcc39e708917342c0fe0a1016d0cfbfcd`. The three suites checked 187 distinct run IDs with zero `DRIFT`, `FINDING` or `UNEXPECTED` results. The [bounds](bounds.md) and [exclusions](exclusions.md) apply to these results.

| Suite | Runs | Generated states | Distinct states | Time | Exit |
| --- | ---: | ---: | ---: | ---: | ---: |
| Default | 15 | 84,668,252 | 6,649,044 | 124.0s | 0 |
| Mutants and controls | 170 | 26,362,958 | 12,707,373 | 116.7s | 0 |
| Deep | 2 | 20,840,068 | 7,853,376 | 50.2s | 0 |

The 165 caught mutants generated 25,736,145 states with 12,499,936 distinct. The 5 passing layer controls generated 626,813 states with 207,437 distinct. Counts sum individual runs. Mutant searches stop at the designated violation. Worker scheduling can change their counts and the reported depths.

All five tests in `formal/sync.test.mjs` passed. The comment checks against `b7a87002707f0188ab6f692bc4a7fdeac11d71c2` and `494b4d7dcc39e708917342c0fe0a1016d0cfbfcd` each returned zero findings. The tests and both checks exited with code 0.

The following verdict lines, durations and exit messages come directly from the runner. Use `--only ID --trace` to reproduce a counterexample.

## Default

```text
CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' node formal/verify.mjs
PASS       key-verification               all invariants hold                              generated=27011 distinct=4720 depth=15 1.4s
PASS       write-recovery                 all invariants hold                              generated=661 distinct=36 depth=5 1.1s
PASS       api-key-confirm                all invariants hold                              generated=67090317 distinct=609171 depth=20 124.0s
PASS       sdk-full                       all invariants hold                              generated=9944756 distinct=3698058 depth=28 49.1s
PASS       request-links                  all invariants hold                              generated=197576 distinct=47472 depth=17 2.2s
PASS       compose-current                all invariants hold                              generated=379 distinct=250 depth=7 1.3s
PASS       compose-ambiguous              all invariants hold                              generated=1087 distinct=726 depth=7 1.2s
PASS       confirm-race                   all invariants hold                              generated=467856 distinct=200376 depth=24 4.6s
PASS       confirm-read-only              all invariants hold                              generated=117264 distinct=49984 depth=18 3.5s
PASS       confirm-admin                  all invariants hold                              generated=102876 distinct=41384 depth=19 3.2s
PASS       confirm-clients                all invariants hold                              generated=742400 distinct=350256 depth=24 5.9s
PASS       drain-current                  all invariants hold                              generated=94569 distinct=32050 depth=33 1.8s
PASS       batch-run                      all invariants hold                              generated=5867760 distinct=1606528 depth=21 22.7s
PASS       bounded-stream                 all invariants hold                              generated=5684 distinct=2697 depth=25 1.7s
PASS       iter-pages                     all invariants hold                              generated=8056 distinct=5336 depth=13 1.5s
total 124.0s
exit 0 (all clear)
```

## Mutants and layer controls

```text
CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' node formal/verify.mjs --mutants
CAUGHT     mut-iter-yield-skipped         SkippedNeverYielded violated, as required        generated=148 distinct=140 depth=3 1.1s
CAUGHT     mut-iter-miss-nonadjacent      RepeatedNeverAccepted violated, as required      generated=2770 distinct=2094 depth=9 1.3s
CAUGHT     mut-iter-notify-safety         SafeLimitNeverNotifiesTruncated violated, as required generated=1317 distinct=1099 depth=7 1.2s
CAUGHT     mut-iter-unbounded-seen        SeenBounded violated, as required                generated=2824 distinct=2098 depth=9 1.3s
CAUGHT     mut-iter-evict-newest          SeenIsFIFO violated, as required                 generated=2824 distinct=2098 depth=9 1.0s
CAUGHT     mut-iter-wrong-first           FirstSeenAccurate violated, as required          generated=2818 distinct=2094 depth=9 1.0s
CAUGHT     mut-iter-extra-request         RequestsWithinLimit violated, as required        generated=566 distinct=410 depth=5 1.1s
CAUGHT     mut-batch-resend-proxy429      ResentOnlyAfter429 violated, as required         generated=370 distinct=266 depth=3 1.1s
CAUGHT     mut-batch-reject-proxy429      OutcomeIsTruthful violated, as required          generated=359 distinct=261 depth=3 0.9s
CAUGHT     mut-batch-delay-stop           UnknownStopsBatch violated, as required          generated=696 distinct=464 depth=3 1.0s
CAUGHT     mut-batch-resend-unknown       ResentOnlyAfter429 violated, as required         generated=368 distinct=264 depth=3 1.0s
CAUGHT     mut-batch-apply-twice          AppliedAtMostOnce violated, as required          generated=6115 distinct=3215 depth=5 1.2s
CAUGHT     mut-batch-resend-refused       ResentOnlyAfter429 violated, as required         generated=254 distinct=194 depth=3 0.9s
CAUGHT     mut-batch-unbounded-waits      ResentOnlyAfter429 violated, as required         generated=3756 distinct=2040 depth=5 1.1s
CAUGHT     mut-batch-unknown-goes-on      StopIsFinal violated, as required                generated=2690 distinct=1508 depth=4 1.2s
CAUGHT     mut-batch-limit-goes-on        StopIsFinal violated, as required                generated=2274 distinct=1290 depth=4 1.2s
CAUGHT     mut-batch-ignore-stop          StopIsFinal violated, as required                generated=308 distinct=230 depth=3 1.0s
CAUGHT     mut-batch-wake-ignores-stop    StopIsFinal violated, as required                generated=3965 distinct=2113 depth=5 1.0s
CAUGHT     mut-batch-skip-sends           SkippedWasNotSent violated, as required          generated=288 distinct=216 depth=3 1.0s
CAUGHT     mut-batch-hide-refused         EveryRowReportedOnce violated, as required       generated=444089 distinct=144199 depth=10 2.8s
CAUGHT     mut-batch-drop-in-flight       EveryRowReportedOnce violated, as required       generated=82381 distinct=37415 depth=8 1.7s
CAUGHT     mut-batch-send-unchecked       InvalidBatchSendsNothing violated, as required   generated=33 distinct=33 depth=2 1.5s
CAUGHT     mut-batch-split-take           AppliedAtMostOnce violated, as required          generated=20702 distinct=9024 depth=7 1.5s
CAUGHT     mut-batch-rejected-may-apply   OutcomeIsTruthful violated, as required          generated=362 distinct=264 depth=3 0.9s
CAUGHT     mut-batch-output-goes-on       StopIsFinal violated, as required                generated=13672 distinct=6084 depth=6 1.2s
CAUGHT     mut-batch-quit-rejected        OutcomeIsTruthful violated, as required          generated=5871 distinct=2896 depth=5 1.1s
CAUGHT     mut-batch-quit-skipped         SkippedWasNotSent violated, as required          generated=5825 distinct=2874 depth=5 1.2s
CAUGHT     mut-batch-wait-for-reader      QuitEnds violated, as required                   generated=13795 distinct=6110 depth=6 1.3s
CAUGHT     mut-batch-quit-silent          EveryRowReportedOnce violated, as required       generated=1388229 distinct=436540 depth=12 5.5s
CAUGHT     mut-stream-skip-permit         Permits violated, as required                    generated=135 distinct=83 depth=7 1.1s
CAUGHT     mut-stream-running-only        Backpressure violated, as required               generated=246 distinct=155 depth=8 1.1s
CAUGHT     mut-stream-start-after-abort   NoLateStart violated, as required                generated=46 distinct=35 depth=5 1.1s
CAUGHT     mut-stream-start-after-close   NoLateStart violated, as required                generated=321 distinct=205 depth=8 1.0s
CAUGHT     mut-stream-lose-in-flight      EveryStartedYielded violated, as required        generated=68 distinct=49 depth=5 1.0s
CAUGHT     mut-stream-return-no-wait      ReturnWaits violated, as required                generated=443 distinct=262 depth=9 1.0s
CAUGHT     mut-read-only-executes         ReadOnlyNeverDispatches violated, as required    generated=77556 distinct=39724 depth=10 2.4s
CAUGHT     mut-read-only-burns            ReadOnlyKeepsTokens violated, as required        generated=18430 distinct=10850 depth=7 1.7s
CAUGHT     mut-verification-slots         ProbeSlotBound violated, as required             generated=815 distinct=315 depth=7 1.3s
CAUGHT     mut-duplicate-probe            SingleFlight violated, as required               generated=11 distinct=8 depth=3 0.8s
CAUGHT     mut-positive-cache             PositiveCacheHit violated, as required           generated=65 distinct=36 depth=4 0.9s
CAUGHT     mut-negative-cache             NegativeCacheHit violated, as required           generated=54 distinct=31 depth=4 0.9s
CAUGHT     mut-verdict-capacity           VerdictCacheBound violated, as required          generated=108 distinct=64 depth=5 0.7s
CAUGHT     mut-grace-at-start             GraceAtCompletion violated, as required          generated=5964 distinct=1851 depth=9 1.1s
CAUGHT     mut-key-heavy                  OnlyLighterMayDisplace violated, as required     generated=5743 distinct=292 depth=5 1.3s
CAUGHT     mut-key-byte-tie               HeaviestEviction violated, as required           generated=4898 distinct=252 depth=5 1.3s
CAUGHT     mut-key-newest                 HeaviestEviction violated, as required           generated=4659 distinct=239 depth=5 1.4s
CAUGHT     mut-key-scope                  ScopeRespected violated, as required             generated=889 distinct=49 depth=4 1.0s
CAUGHT     mut-key-keep-mismatch          WrongCallBurnsToken violated, as required        generated=889 distinct=49 depth=4 1.0s
CAUGHT     mut-key-reveal-foreign         ConfirmationRecovery violated, as required       generated=854 distinct=49 depth=4 1.0s
CAUGHT     mut-key-retry-unavailable      ConfirmationRecovery violated, as required       generated=87 distinct=18 depth=3 0.9s
CAUGHT     mut-key-remember-consumed      ConfirmationRecovery violated, as required       generated=6107 distinct=326 depth=5 1.2s
CAUGHT     mut-key-remember-unbound       ConfirmationRecovery violated, as required       generated=30162 distinct=1274 depth=6 1.8s
CAUGHT     mut-key-forget-pruned          ConfirmationRecovery violated, as required       generated=35548 distinct=1434 depth=6 2.1s
CAUGHT     mut-key-unbounded-memory       ExpiredMemoryBound violated, as required         generated=1649444 distinct=38286 depth=9 7.9s
CAUGHT     mut-confirm-hide-expiry        ConfirmationRecovery violated, as required       generated=140166 distinct=73323 depth=10 3.1s
CAUGHT     mut-write-drop-ack             DispatchedWriteRecovery violated, as required    generated=20 distinct=10 depth=2 1.2s
CAUGHT     mut-write-unsafe-delay         DispatchedWriteRecovery violated, as required    generated=24 distinct=10 depth=2 1.2s
CAUGHT     mut-write-unmarked             DispatchedWriteRecovery violated, as required    generated=150 distinct=18 depth=3 1.1s
CAUGHT     mut-write-mark-lookup          DispatchedWriteRecovery violated, as required    generated=176 distinct=23 depth=3 1.0s
CAUGHT     mut-write-shared               DispatchedWriteRecovery violated, as required    generated=189 distinct=21 depth=3 0.9s
CAUGHT     mut-write-ignore-mark          DispatchedWriteRecovery violated, as required    generated=150 distinct=18 depth=3 1.0s
CAUGHT     mut-write-keep-write-action    DispatchedWriteRecovery violated, as required    generated=150 distinct=18 depth=3 0.9s
CAUGHT     mut-write-forbidden-drops-read-back DispatchedWriteRecovery violated, as required    generated=158 distinct=20 depth=3 1.0s
CAUGHT     mut-write-repeat-limited-write DispatchedWriteRecovery violated, as required    generated=24 distinct=10 depth=2 1.0s
CAUGHT     mut-key-unverified             VerifiedOwners violated, as required             generated=19 distinct=8 depth=3 1.0s
CAUGHT     mut-key-unbounded              StaleAdmissionBound violated, as required        generated=17156 distinct=753 depth=5 1.5s
CAUGHT     mut-key-negative               NegativeDenied violated, as required             generated=33 distinct=8 depth=3 1.2s
CAUGHT     mut-key-evict-light            HeaviestEviction violated, as required           generated=29881 distinct=1207 depth=6 1.9s
CAUGHT     mut-key-workspace-quota        KeyQuota violated, as required                   generated=925 distinct=50 depth=4 1.0s
CAUGHT     mut-key-refuse-light           FairRefusal violated, as required                generated=4683 distinct=242 depth=5 1.1s
CAUGHT     mut-key-replay                 SingleUse violated, as required                  generated=6273 distinct=316 depth=5 1.4s
CAUGHT     mut-key-foreign                BindingIsolation violated, as required           generated=854 distinct=49 depth=4 1.2s
CAUGHT     mut-key-expiry                 ExpiryRespected violated, as required            generated=6952 distinct=356 depth=5 1.5s
CAUGHT     mut-key-capacity               CapacityBound violated, as required              generated=4301 distinct=234 depth=5 1.4s
CAUGHT     mut-sdk-opt-in-post            NoUnsafeRedispatch violated, as required         generated=289708 distinct=159258 depth=9 4.7s
CAUGHT     mut-sdk-opt-in-patch           NoUnsafeRedispatch violated, as required         generated=144918 distinct=79644 depth=9 3.4s
CAUGHT     mut-sdk-resend-proxy429        NoUnsafeRedispatch violated, as required         generated=578640 distinct=318221 depth=9 7.2s
CAUGHT     mut-composed-resend-proxy429   UncertainStopsWrites violated, as required       generated=221587 distinct=135627 depth=7 4.4s
CAUGHT     mut-sdk-resend-5xx             UncertainStopsWrites violated, as required       generated=578654 distinct=318224 depth=9 6.4s
CAUGHT     mut-composed-resend-5xx        NoUnsafeRedispatch violated, as required         generated=221642 distinct=135653 depth=7 4.1s
CAUGHT     mut-sdk-apply-twice            AtMostOneApplication violated, as required       generated=221825 distinct=135737 depth=7 4.1s
CAUGHT     mut-sdk-resend-io              NoUnsafeRedispatch violated, as required         generated=579242 distinct=318833 depth=9 6.7s
CAUGHT     mut-sdk-resend-connect         NoUnsafeRedispatch violated, as required         generated=579295 distinct=318779 depth=9 6.6s
CAUGHT     mut-composed-resend-io         UncertainStopsWrites violated, as required       generated=221512 distinct=135596 depth=7 4.6s
CAUGHT     mut-sdk-resend-timeout         UncertainStopsWrites violated, as required       generated=393858 distinct=223720 depth=8 5.7s
CAUGHT     mut-sdk-resend-oversized       UncertainStopsWrites violated, as required       generated=817899 distinct=440068 depth=10 11.1s
CAUGHT     mut-sdk-resend-decode          UncertainStopsWrites violated, as required       generated=818410 distinct=440321 depth=10 11.5s
CAUGHT     mut-sdk-resend-missing-id      UncertainStopsWrites violated, as required       generated=850932 distinct=455743 depth=10 11.7s
CAUGHT     mut-sdk-readback-resends       UncertainStopsWrites violated, as required       generated=2552291 distinct=1189259 depth=13 23.8s
CAUGHT     mut-sdk-readback-third         ReadbackBound violated, as required              generated=368275 distinct=209836 depth=8 5.6s
CAUGHT     mut-sdk-refusal-reused         NoUnsafeRedispatch violated, as required         generated=2584979 distinct=1197376 depth=13 20.8s
CAUGHT     mut-sdk-disabled-429           ComposedRespectsPolicy violated, as required     generated=43119 distinct=32424 depth=5 2.7s
CAUGHT     mut-sdk-borrow-opt-in          GeneratedRespectsPolicy violated, as required    generated=107210 distinct=73350 depth=6 2.9s
CAUGHT     mut-sdk-oversized-429          NoUnsafeRedispatch violated, as required         generated=236315 distinct=144903 depth=7 4.7s
CAUGHT     mut-sdk-reject-at-cap          RefusalInspection violated, as required          generated=16297 distinct=13078 depth=4 2.4s
CAUGHT     mut-sdk-skip-confirm           ReadbackOrder violated, as required              generated=40646 distinct=30723 depth=5 2.5s
CAUGHT     mut-sdk-proxy429-definite      WriteOutcomeSound violated, as required          generated=208503 distinct=128802 depth=7 4.5s
CAUGHT     mut-sdk-incomplete-definite    RefusalEvidence violated, as required            generated=209739 distinct=129394 depth=7 4.5s
CAUGHT     mut-sdk-missing-id-definite    RefusalEvidence violated, as required            generated=209635 distinct=129327 depth=7 3.4s
CAUGHT     mut-sdk-ignore-prior-mark      RefusalEvidence violated, as required            generated=16105 distinct=13058 depth=4 2.4s
CAUGHT     mut-strict-json-success        StrictDecodeKeepsStatus violated, as required    generated=174067 distinct=111949 depth=7 3.6s
CAUGHT     revert-sdk-24                  BodyCutKeepsStatus violated, as required         generated=174412 distinct=112129 depth=7 3.6s
CAUGHT     revert-strict-cut-decode       BodyCutKeepsStatus violated, as required         generated=174250 distinct=112032 depth=7 3.8s
CAUGHT     mut-body-cut-definite          WriteOutcomeSound violated, as required          generated=209450 distinct=129235 depth=7 4.4s
CAUGHT     mut-body-cut-retries-post      NoUnsafeRedispatch violated, as required         generated=851378 distinct=455953 depth=10 9.4s
CAUGHT     mut-sent-failure-never-sent    WriteOutcomeSound violated, as required          generated=99197 distinct=69115 depth=6 3.9s
CAUGHT     mut-body-cut-retries-write     BodyCutEndsWrite violated, as required           generated=817827 distinct=440050 depth=10 9.3s
CAUGHT     mut-timeout-ignores-unsent-mark WriteOutcomeSound violated, as required          generated=38680 distinct=29380 depth=5 2.5s
CAUGHT     mut-timeout-retries-answered-write BodyCutEndsWrite violated, as required           generated=579445 distinct=318820 depth=9 7.2s
CAUGHT     mut-body-timeout-retries-write BodyCutEndsWrite violated, as required           generated=1182506 distinct=612353 depth=11 11.9s
CAUGHT     revert-sdk-34                  AbandonedResponseIsReleased violated, as required generated=75666 distinct=54452 depth=6 3.3s
CAUGHT     revert-sdk-34-generated        AbandonedResponseIsReleased violated, as required generated=73886 distinct=53452 depth=6 3.0s
CAUGHT     mut-idem-post                  NoUnsafeRedispatch violated, as required         generated=611393 distinct=334667 depth=9 7.0s
CAUGHT     mut-composed-budget            RetryBudget violated, as required                generated=176696 distinct=113765 depth=7 3.7s
CAUGHT     mut-composed-post              NoUnsafeRedispatch violated, as required         generated=298108 distinct=176825 depth=7 4.9s
CAUGHT     mut-dispatch-after-abort       NoDispatchAfterAbort violated, as required       generated=11985 distinct=10108 depth=4 2.2s
CAUGHT     mut-follow                     AuthStaysOnTrustedOrigin violated, as required   generated=12720 distinct=10847 depth=4 1.4s
CAUGHT     mut-no-host-check              AuthStaysOnTrustedOrigin violated, as required   generated=5824 distinct=5814 depth=3 1.4s
CAUGHT     mut-no-clone                   ReplayIsComplete violated, as required           generated=177338 distinct=113590 depth=7 3.7s
CAUGHT     mut-statusless-definite        WriteOutcomeSound violated, as required          generated=96159 distinct=66964 depth=6 3.3s
CAUGHT     revert-F1                      BlockedRedirectIsTerminal violated, as required  generated=501254 distinct=281486 depth=9 7.3s
CAUGHT     revert-F1-residual             BlockedRedirectIsTerminal violated, as required  generated=500628 distinct=279983 depth=9 7.3s
CAUGHT     revert-sdk-9                   ErrorBodyKeepsStatus violated, as required       generated=174189 distinct=112039 depth=7 4.0s
CAUGHT     mut-body-signal-detached       AbortCancelsPassthroughBody violated, as required generated=325548 distinct=188687 depth=8 5.0s
CAUGHT     links-core-template            AbortReachesTransport violated, as required      generated=2308 distinct=2079 depth=5 1.3s
CAUGHT     links-core-sent                AbortReachesTransport violated, as required      generated=1744 distinct=1611 depth=5 1.0s
CAUGHT     links-property-request         AbortReachesTransport violated, as required      generated=916 distinct=896 depth=4 1.0s
CAUGHT     links-input                    AbortReachesTransport violated, as required      generated=834 distinct=816 depth=4 1.0s
CAUGHT     links-composed-template        AbortReachesTransport violated, as required      generated=2622 distinct=2319 depth=6 1.1s
CAUGHT     links-composed-sent            AbortReachesTransport violated, as required      generated=2628 distinct=2322 depth=6 1.1s
CAUGHT     links-composed-input           AbortReachesTransport violated, as required      generated=2501 distinct=2215 depth=5 1.1s
CAUGHT     links-single-input             AbortReachesTransport violated, as required      generated=944 distinct=942 depth=4 1.1s
CAUGHT     links-core-copy                RetriedBodySurvives violated, as required        generated=1712 distinct=1429 depth=5 1.1s
CAUGHT     links-composed-copy            RetriedBodySurvives violated, as required        generated=7980 distinct=5151 depth=7 1.2s
CAUGHT     links-composed-eager           RetriedBodySurvives violated, as required        generated=486 distinct=482 depth=4 1.0s
CAUGHT     links-retry-cancel             NeverWaitsOnCaller violated, as required         generated=232 distinct=232 depth=3 1.0s
CAUGHT     links-void-cancel              NeverWaitsOnCaller violated, as required         generated=271 distinct=271 depth=3 1.0s
CAUGHT     links-held-response            NeverWaitsOnCaller violated, as required         generated=444 distinct=444 depth=4 0.9s
CAUGHT     links-core-release             UploadIsFreed violated, as required              generated=308 distinct=308 depth=3 0.9s
CAUGHT     links-composed-release         UploadIsFreed violated, as required              generated=428 distinct=428 depth=4 1.0s
CAUGHT     links-core-release-pending     UploadIsFreed violated, as required              generated=226 distinct=226 depth=3 0.9s
CAUGHT     links-composed-release-pending UploadIsFreed violated, as required              generated=426 distinct=426 depth=4 0.9s
CAUGHT     links-composed-release-preflight UploadIsFreed violated, as required              generated=435 distinct=435 depth=4 1.0s
CAUGHT     links-strong-map               NothingOutlivesTheBody violated, as required     generated=435 distinct=435 depth=4 1.0s
PASS       layer-core-eager               all invariants hold                              generated=197576 distinct=47472 depth=17 1.6s
CAUGHT     mut-skip-rollback              CleanNoteIsTruthful violated, as required        generated=130 distinct=107 depth=5 1.0s
CAUGHT     mut-drop-no-undo               CleanNoteIsTruthful violated, as required        generated=67 distinct=63 depth=5 1.1s
CAUGHT     mut-undo-reused                NeverUndoReused violated, as required            generated=57 distinct=57 depth=5 0.9s
CAUGHT     revert-F3                      CleanNoteIsTruthful violated, as required        generated=130 distinct=125 depth=5 0.8s
CAUGHT     mut-ok-drops-possibly-committed OkReceiptIsTruthful violated, as required        generated=196 distinct=183 depth=6 0.9s
CAUGHT     mut-classifier-throw-escapes   StepFailureSettles violated, as required         generated=13 distinct=12 depth=3 0.9s
CAUGHT     mut-split-consume              SingleUse violated, as required                  generated=338935 distinct=153543 depth=15 5.4s
CAUGHT     mut-no-burn                    WrongCallBurnsToken violated, as required        generated=174025 distinct=82817 depth=12 4.0s
CAUGHT     mut-no-owner-predicate         CrossPrincipalIsolation violated, as required    generated=52823 distinct=28168 depth=9 3.1s
CAUGHT     mut-no-oauth-client-predicate  CrossPrincipalIsolation violated, as required    generated=99051 distinct=53645 depth=9 3.8s
CAUGHT     mut-no-principal-lock          QuotaBound violated, as required                 generated=276109 distinct=104127 depth=13 4.6s
CAUGHT     mut-no-expiry-check            ExpiryRespected violated, as required            generated=109281 distinct=54270 depth=11 3.6s
CAUGHT     mut-no-revision-check          DispatchMatchesIssue violated, as required       generated=62194 distinct=26418 depth=12 2.6s
CAUGHT     mut-no-workspace-guards        CrossWorkspaceIsolation violated, as required    generated=60747 distinct=25928 depth=12 2.7s
PASS       layer-workspace-check-alone    all invariants hold                              generated=103702 distinct=41300 depth=19 2.8s
PASS       layer-revision-guard-alone     all invariants hold                              generated=102876 distinct=41384 depth=19 2.4s
CAUGHT     mut-no-entry-gate              LateArrivalsRejected violated, as required       generated=465 distinct=255 depth=6 1.6s
PASS       layer-no-entry-check           all invariants hold                              generated=128090 distinct=45231 depth=33 2.1s
PASS       layer-no-pre-probe-check       all invariants hold                              generated=94569 distinct=32050 depth=33 1.5s
CAUGHT     mut-pool-end-first             PoolEndsLast violated, as required               generated=10 distinct=10 depth=3 0.9s
CAUGHT     revert-F4                      NoAdmissionAfterDrain violated, as required      generated=106 distinct=74 depth=5 1.1s
CAUGHT     revert-F5-cut                  AdmittedRequestsDrain violated, as required      generated=308 distinct=182 depth=6 1.0s
CAUGHT     revert-F5-pool                 PoolOutlivesAdmitted violated, as required       generated=2628 distinct=1224 depth=8 0.9s
CAUGHT     mut-no-handler-wait            PoolOutlivesAdmitted violated, as required       generated=11385 distinct=4278 depth=10 1.0s
CAUGHT     mut-local-deadline-first       AdmittedRequestsDrain violated, as required      generated=268 distinct=171 depth=6 0.9s
total 116.7s
exit 0 (all clear)
```

## Deep

```text
CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' node formal/verify.mjs --deep
PASS       sdk-deep                       all invariants hold                              generated=10861268 distinct=4126848 depth=28 50.1s
PASS       confirm-deep                   all invariants hold                              generated=9978800 distinct=3726528 depth=26 49.1s
total 50.2s
exit 0 (all clear)
```
