# Findings and controls

`node formal/verify.mjs --list` lists the current controls. The [verification results](verification.md) list the default runs, caught mutants, layer controls and deep runs. No finding is open.

## Controls of the write and page rules

| Case | Controls |
| --- | --- |
| AM-4 resend after 429 | `planted-resend-after-429` (default suite) and `mut-ambiguous-resend-429` send a write again after a 429 with another body, and TLC finds the duplicate. `mut-ambiguous-own429-applies` lets Clockify's own refusal apply the write, to show what the resend depends on. `mut-sdk-resend-429` and `mut-composed-resend-429` do it in each SDK loop, `mut-batch-resend-429` in `batch`. `mut-sdk-ignore-repeat-class` lets `retryMutationMethods` repeat a PUT or DELETE without harmless-write evidence. |
| Read-back | `mut-ambiguous-trust-first-absence` resends after one empty search. `mut-ambiguous-reply-refusal` reports an answered write as never applied. `mut-ambiguous-hidden-absent` and `mut-ambiguous-hidden-failed` call an update absent whose effect a read does not show: plan apply sends it twice, or reports as not applied what Clockify applied. |
| Shared journal | `mut-shared-pending-once` and `mut-shared-false-failed` look for a pending record before the first round only. In its second round one worker then settles the live reservation of the other, and the journal says `failed` for a change that Clockify applied. |
| Harmless repeat | `mut-ambiguous-last-reply` judges a repeated harmless write by its last reply. TLC finds the write that the first attempt applied and that is reported as refused. |
| Method restrictions | `mut-sdk-opt-in-post` and `mut-sdk-opt-in-patch` let the generated option repeat the wrong method. |
| Shared budget | `mut-composed-budget` and `mut-ambiguous-separate-budgets` give each loop its own counter. `mut-sdk-borrow-opt-in` uses the composed opt-in in the generated layer. `mut-sdk-disabled-429` ignores the configured status list. |
| Lost answer | Generated and composed mutants retry on a 5xx or I/O failure. `mut-sdk-apply-twice` checks the effect on the server. The timeout, cut, oversize, decode and missing-ID controls test the paths after a send. A proven connect failure also permits no automatic write retry. |
| Classification | `mut-sdk-429-definite`, `mut-sdk-error-reply-definite`, `mut-sdk-incomplete-definite` and `mut-sdk-missing-id-definite` claim a refusal without sufficient evidence. `mut-sdk-ignore-prior-mark` checks errors that were marked before. |
| Marker search | `mut-sdk-skip-confirm` reports absence too early. `mut-sdk-readback-third` starts one more lookup. `mut-sdk-readback-resends` sends the write again after two absences. |
| Body and write errors | SDK controls replace the response with a stream error, accept invalid UTF-8, treat an empty limited-user 404 as a refusal or accept a failed raw response. Two ID controls disable the required check or ignore a custom extractor. |
| Standalone deadline | `mut-sdk-no-composed-deadline` removes the timeout while an eligible attempt inspects a 429. |
| Testkit | The add-on controls accept a stale reply, restore the status on settings, remove the timeout, keep the token while the add-on hears of its removal, accept it after a failed `INSTALLED`, let the current installation decide about an older token, open the tokens after the first of two answers, undo an `INACTIVE` with the answer to an older call, accept a user token while the status is `DELETED`, or never open the tokens. The fault controls ignore the owner or target, or keep a consumed fault. |
| Batch | `mut-batch-missing-create-id` reports a create without the required ID as successful. `mut-batch-reply-rejected` reports an answered write as rejected. `mut-batch-delay-stop` lets the batch run after an unknown result. `mut-batch-wait-for-reader` waits for an output that nobody reads. `mut-batch-resend-current` sends a stop of the running timer again after a pause. |
| Pages | The `mut-iter-*` runs cover: yield before the skip rejection, a missed non-adjacent repeat, a wrong first-seen page, an ignored history cap, truncation at the safety cap, a safety truncation notice and one extra request. |
| Upload lifetime | Both loops use `runAttempts`, which must release the pending upload before backoff. `links-early-response` drops the pending upload before cleanup on success. A preflight copy must survive a composed hook and be cancelled on an early failure. The latest clone must stay reachable while a retry is possible. |
| Expired tokens and read repeat | `mut-key-forget-pruned` makes a late confirmation read as used, not as expired. `mut-key-remember-consumed`, `mut-key-remember-unbound` and `mut-key-unbounded-memory` break the three guards of that memory: only pruning remembers, the key holds the binding, the memory is capped. `mut-write-repeat-limited-write` removes the read-only gate of the repeat. `mut-write-ignore-applied` reports a call whose earlier write stays applied as an ordinary failure. |

## Closed findings

| Finding | Failure that the control shows |
| --- | --- |
| F1 · P6 | A blocked redirect entered the retry path or was wrapped. The last case was a timeout while an async error hook ran after the 3xx. The attempt latch makes the redirect terminal. |
| F2 · P5 | A later failure hid an earlier uncertain write. The loops now stop at the first uncertain result. Error promotion keeps the marks of earlier clients. |
| F3 · P7 | A create that can have applied got a clean rollback note. A step records when it sends its write, and the ambiguity survives rollback as a warning. |
| F4 · P17 | The readiness probe resolved after shutdown changed readiness. A lifecycle read after the await closes that window. |
| F5 · P18/P19 | A 10 s fallback cut a live request or ended the pool under it. The wait for handlers matters also when a peer disconnect lets the server close its socket. |

## Regressions that controls keep

| Fault | Guard |
| --- | --- |
| A cut 2xx escaped as a bare `TypeError` or a strict decode error. | `revert-sdk-24` and `revert-strict-cut-decode` cover P5d. `mut-body-cut-retries-write` checks that an opted-in PUT or DELETE stops on that cut. Two answered-timeout controls cover an async hook and body consumption. |
| A loop resent an uncertain write and lost its mark when a hook froze an error, the runtime wrapped a transport error or a queued retry timed out. | The no-resend checks. Connect codes come from an explicit list. `mut-sent-failure-never-sent` and `mut-timeout-ignores-unsent-mark` keep lost and unsent attempts apart. |
| A best-effort success receipt had no possibly-committed warning, and a step classifier that threw escaped. | P7b and P7c. |
| Timed attempt signals stopped following the caller after the headers, which detached a pending passthrough body read. | The source anchor, the detached-signal mutant and the fetch test of A8. Each generated attempt has a timer. |
| `client.fetch()` body reads lost the caller's abort when a derived Request was collected during the read (the model assumed that the links last). | `keepAbortable` holds them, `RequestLinks` L1 checks that they suffice, and `wrapper/tests/abort-after-gc-*.test.ts` proves it against a real server and collector. |
| A dropped clone made undici 6 cancel the source body, so a retried write lost its body on Node 22.13 (also a streamed upload stayed buffered twice). | The shared loop keeps the latest clone through backoff (L2, L4). `wrapper/tests/retry-body-after-gc.test.ts` proves L2 on Node 22.13.0, the only tested version (22.13.0, 24.19.0, 26.13.0) with the fault. |
| Node 22.13 holds the sources of an `AbortSignal.any` signal weakly, so a URL call lost an `AbortSignal.timeout` during its body read. | `keepAbortable` keeps the caller signal. `links-single-caller` checks the link, and `wrapper/tests/abort-after-gc-composed.test.ts` proves it on Node 22.13.0, the only tested version with the fault. |
| A retry, or a call that returns nothing, waited for the cancel of the body it discards, so a hook that kept an unread `response.clone()` blocked the call (L3). | `wrapper/tests/hook-clone-and-timers.test.ts`. The `links-*` mutants remove single retention or release steps. |
| The add-on dispatch could lose the abort link when only the signal survived. | One timer aborts before it rejects with the same `TimeoutError`, and the callback keeps the request. `mut-addon-no-timeout` checks the deadline. The mock clock in `testkit/test/addon.test.mjs` checks both dispatch paths. |
| The first `batch` stopped at the first 429, lost the results of applied writes on an interrupt outside NDJSON output, sent rows after stdout closed and, after the second interrupt, waited for an output that nobody read. | The `mut-batch-*` runs. |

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
