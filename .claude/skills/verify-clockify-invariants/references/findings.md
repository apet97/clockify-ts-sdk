# Findings and historical controls

The five findings from `305c0fd7` are closed. Run `node formal/verify.mjs --list` for the current controls. The retry design has changed since F2.

## Write and pagination review

The [per-run verification results](verification.md) list the default runs, caught mutants, layer controls and deep runs.

The reviewed runtime at `79901f7af8b87b2029226adebf753438b229f03c` uses a shared attempt loop. The former generated and composed ambiguity latches no longer describe a reachable retry. The new controls check the send decision, the effect on the server and the reported outcome independently.

| Case | Distinguishing control |
| --- | --- |
| AM-4 resend after 429 | `planted-resend-after-429` (default suite) and `mut-ambiguous-resend-429` send a write again after a 429; TLC finds the duplicate. `mut-sdk-resend-429` and `mut-composed-resend-429` do it in each SDK loop, `mut-batch-resend-429` in `batch`. `mut-sdk-ignore-repeat-class` lets `retryMutationMethods` repeat a PUT or DELETE without harmless-write evidence. |
| Read-back | `mut-ambiguous-trust-first-absence` resends after one empty search; `mut-ambiguous-reply-refusal` reports an answered write as never applied. |
| Method restrictions | `mut-sdk-opt-in-post` and `mut-sdk-opt-in-patch` let the generated option repeat the wrong method. |
| Shared budget | `mut-composed-budget` and `mut-ambiguous-separate-budgets` give each loop its own counter. `mut-sdk-borrow-opt-in` uses the composed opt-in in the generated layer. `mut-sdk-disabled-429` ignores the configured status list. |
| Lost answer | Separate generated and composed mutants retry on 5xx or I/O failure. `mut-sdk-apply-twice` checks the resulting server effect. The timeout, cut, oversize, decode and missing-ID controls test the paths after a send. Even a proven connect failure cannot authorize an automatic write retry. |
| Classification | `mut-sdk-429-definite`, `mut-sdk-error-reply-definite`, `mut-sdk-incomplete-definite` and `mut-sdk-missing-id-definite` claim a refusal without sufficient evidence. `mut-sdk-ignore-prior-mark` checks compatibility with previously marked errors. The old generated and composed latch-loss mutants are retired. |
| Marker search | `mut-sdk-skip-confirm` reports absence too early. `mut-sdk-readback-third` starts an extra lookup. `mut-sdk-readback-resends` sends the write again after two absences. |
| Body and write errors | The SDK controls substitute a stream error for the response, accept invalid UTF-8, treat an empty limited-user 404 as a refusal or accept a failed raw response. Two ID controls disable the required check or ignore a custom extractor. |
| Standalone deadline | `mut-sdk-no-composed-deadline` removes the timeout while an eligible attempt inspects a 429. |
| Testkit | The add-on controls accept a stale reply, restore status on settings or remove the timeout. The fault controls ignore the owner or target, or retain a consumed fault. |
| Batch | `mut-batch-missing-create-id` reports a create without the required ID as successful. `mut-batch-resend-429` waits to resend a write after a 429. `mut-batch-reply-rejected` reports an answered write as rejected. `mut-batch-delay-stop` leaves the batch running after an unknown result. |
| Pages | The `mut-iter-*` runs cover yield before skip rejection, missed non-adjacent repeats, a wrong first-seen page, an ignored history cap, truncation at the safety cap, a safety truncation notice and one extra request. |
| Upload lifetime | The generated and composed loops both use `runAttempts`. The pending upload must be released before backoff. `links-early-response` drops the pending upload before cleanup on success. A preflight copy must survive a composed hook and be cancelled on early failure. The latest clone must remain reachable while a retry is possible. |

## Historical findings

| Finding | Fix | Distinguishing failure |
| --- | --- | --- |
| F1 · P6 | `1c628266` | A blocked redirect used to enter the retry path or be wrapped. The residual case is a timeout while an async error hook runs after the 3xx. The attempt latch makes the redirect terminal in that race. |
| F2 · P5 | `1c628266` | A later failure hid an earlier uncertain write. The original repair copied ambiguity marks. The current loops stop at the first uncertain result. Error promotion still preserves marks supplied by earlier clients. |
| F3 · P7 | `6a60b553` | A possibly applied create could receive a clean rollback note. A step records when it sends its write and ambiguity survives rollback as a warning. |
| F4 · P17 | `d6c0d67a` | The readiness probe resolved after shutdown changed readiness. A post-await lifecycle read closes that admission window. |
| F5 · P18/P19 | `561b9691` | The old 10 s fallback could cut a live request or end the pool under it. Waiting for handlers matters even when a peer disconnect lets the server finish closing its socket. |

## Subsequent regressions kept as controls

- At `8e1bc5c9`, the models follow AM-4: no write that may have reached Clockify is sent again automatically, a 429 included, and reads repeat within one budget per call. The refusal-evidence machinery (`refusalFor`, `consumedRefusals`, `RefusalInspection`) and its mutants (`mut-sdk-reject-at-cap`, `mut-sdk-oversized-429`, `mut-sdk-refusal-reused`, `mut-sdk-limited-404`) are retired; `Empty404Uncertain` stays as an invariant. The new `AmbiguousWrite` model checks the end-to-end rule with liveness, and the default suite runs a planted resend-after-429 bug.
- At `8dfe3f79`, three anchor fragments follow refactors that keep the behavior. `iterPages` takes its walk limit with `Math.min`, and its repeat scan uses one `same` predicate for each page. The lifecycle `post` of `emulateAddon` sends its headers in one object, and `Finish` still applies a reply only to the installation that it captured before the await. `emulator-faults.mjs` imports the same `assertNever` from `entry-shapes.mjs`. No model changed. Relative to `fe39034e`, `8dfe3f79` changes only a test and the changelog.
- At `73b2a79a`, the covered sources name their bounds. Nine anchor fragments now quote the constant names instead of the literals, and five new fragments pin the values of `DEFAULT_MAX_RETRIES`, `CURRENT_RUN_SETTLE_DEADLINES`, `DEFAULT_PAGE_SIZE`, `MAX_PAGE_SIZE` and `FIRST_WAIT_MS`. Each constant has the value of the literal that it replaced, so no model changed. The generated request marks an empty 404 as uncertain when the operation has `emptyNotFoundIsAmbiguous`. The spec sets that flag only on `POST /workspaces/{workspaceId}/limited-users`, so `mut-sdk-limited-404` checks the same case as before.
- At `e2508df7`, the covered sources hold no comments, and their reasons are in names, tests and the package `DECISIONS.md` files. No anchor changed. The sources also hold the composed single-path fix of `baefad83`, which `links-single-caller` checks, and the component requests that `182c95e6` and `f3edbce9` added to `emulateAddon`. Those requests go through the same receiver `dispatch` as `sendComponent`, so `Dispatch` and `Timeout` bound them.
- At `777350b0`, the merged emulator admits admins and combined managers. The covered sources match `ec8ab534`. The `mut-fault-owner` control checks that only an owner consumes a stale-rate fault. The add-on tests also verify that an admin sees the current rate, cannot make a synthetic rate edit and leaves the owner's pending read intact.
- At `ec8ab534`, add-on dispatch uses one timer to abort before rejecting with the same `TimeoutError`. The delivery callback retains the request because Node can lose the abort link when only the signal survives. `mut-addon-no-timeout` checks the deadline in the model. The mock clock in `testkit/test/addon.test.mjs` checks the signal and rejection on both dispatch paths.
- A cut 2xx once escaped as a bare `TypeError` or a strict decode error. `revert-sdk-24` and `revert-strict-cut-decode` cover P5d. `mut-body-cut-retries-write` checks that an opted-in PUT or DELETE stops on that cut. The two answered-timeout controls cover an async hook and body consumption separately.
- A previous loop could resend an uncertain write and lose its mark when a hook froze an error, when the runtime wrapped a transport error or when a queued retry timed out. The current no-resend checks supersede those loop controls. Connect codes now use an explicit list. `mut-sent-failure-never-sent` and `mut-timeout-ignores-unsent-mark` retain the distinction between lost and unsent attempts.
- The agent-qualification fixes made the API-key store remember tokens pruned unused at expiry, so a late confirmation reads expired rather than as used, and made a rate-limited read offer itself again. `mut-key-forget-pruned` keeps the old answer. `mut-key-remember-consumed`, `mut-key-remember-unbound` and `mut-key-unbounded-memory` keep the memory's three guards: only pruning remembers, the key holds the binding, and the memory is capped. `mut-write-repeat-limited-write` keeps the read-only gate of the repeat.
- `1edf8485` added a possibly-committed warning on best-effort success receipts and caught a throwing step classifier as possibly committed. The old branches violate P7b and P7c respectively.
- `fbfa7d55` made timed attempt signals follow the caller after headers. Previously clearing the timer and removing the caller listener detached a pending passthrough body read. Every generated attempt now has a timer. The source anchor, detached-signal mutant and A8’s fetch test cover the link to the caller.
- `client.fetch()` body reads lost the caller's abort when a derived Request was garbage-collected mid-read. The model had assumed those signal links last, so P3b passed while the runtime failed. `keepAbortable` now holds them, `RequestLinks` L1 checks that they suffice, and `wrapper/tests/abort-after-gc-*.test.ts` proves it against a real server and collector.
- The first `keepAbortable` fix dropped each attempt's clone. undici 6 cancels the source body when a clone is collected, so on Node 22.13 a retried write lost its body, which P4 could not express. It also let a streamed upload stay buffered twice. The shared loop now retains the latest clone through backoff (L2, L4). `wrapper/tests/retry-body-after-gc.test.ts` proves L2 on Node 22.13.0, the only one of the tested versions (22.13.0, 24.19.0, 26.13.0) that shows the fault.
- `022bef19` made the composed single path join the caller's signal with its attempt deadline through `AbortSignal.any`, and it kept only a Request input. Node 22.13 holds the sources of a joined signal weakly, so a URL call lost an `AbortSignal.timeout` during its body read. `keepAbortable` now also keeps the caller signal. `links-single-caller` checks the link, and `wrapper/tests/abort-after-gc-composed.test.ts` proves it on Node 22.13.0, the only tested version that shows the fault.
- A retry, and a call that returns nothing, waited for the body they discard to cancel. A hook that kept an unread `response.clone()` held that cancel open, so the call never settled (L3). `wrapper/tests/hook-clone-and-timers.test.ts` covers it.
- `links-*` mutants remove individual retention or release steps. In `layer-core-eager`, omitting the generated preflight still leaves a synchronously created copy. The composed hook has an intervening await.
- SDK-1 and SDK-9 (`1985d69d`) extended P5 through add-on 401 remapping and added P5b for error-body reads that reject with the attempt signal still live. The signal-abandon path remains possible. The HTTP tests check exact status, headers, cause, retries and cancellation separately.
- The per-key admission and quota work added the API-key confirmation family. It uses a memory-store binding distinct from the PostgreSQL principal/client predicate.
- The first `batch` stopped at the first 429, lost the results of applied writes on an interrupt outside NDJSON output, and went on sending rows after stdout was closed. `612a922c` fixed these before a release contained the command. The `mut-batch-*` runs keep them as faults. After the second interrupt it waited without end for an output that nobody read; `ab608ef3` fixed that, and `mut-batch-wait-for-reader` keeps it.

## Prior-scope receipts

These historical counts document like-for-like controls. Counts are generated/distinct/depth. A live run prints the figures for today’s models.

| Reviewed change | Control and recorded result |
| --- | --- |
| `490bbc47` | Old invariants and pre-fix guards recovered `305c0fd7`: SDK 3,101,984/1,083,312/24; drain without connection churn 102,917/44,774/29; definite and ambiguous composition 379/250 and 1,087/726. |
| `3d7c6bf2` | Old P7/P8, with the success warning dropped in the ambiguous config, recovered 379/250/7 and 1,087/726/7. |
| `87bac01e` | Disabling passthrough body reads and omitting P3b recovered 2,752,364/953,848/24. The detached-signal mutant with timeouts disabled passed at 162,244/87,412/23. |
| `87bac01e` suite | The SDK default was 2,813,484/988,192/24. SQL race 467,856/200,376/24, admin 102,876/41,384/19 and clients 742,400/350,256/24; drain 94,569/32,050/33. All seven default configs passed. The mutation run caught 36 faults (seven fix reverts) with four passing controls. Deep SDK 4,423,576/1,553,776/24 and deep SQL 9,978,800/3,726,528/26 passed. |
| SDK-9 | Disabling the `GErrorBodyReadFailed` action and omitting P5b recovered the prior SDK default exactly. Enabling the new read-failure path reached 994,388 distinct states at depth 24. |
| Expired-token memory and read repeat | `ApiKeyConfirmation` with the memory disabled (`Remember` empty) recovered the prior default 17,878,421/161,076; with it, 67,090,317/609,171. The parallel search reports depth 20 or 21 for either. `WriteRecovery` with every invocation a write recovered 341/16/5; with reads, 661/36/5. |
