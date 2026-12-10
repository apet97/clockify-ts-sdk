# Findings and historical controls

The five findings from `305c0fd7` are closed. Their pre-fix behaviours remain selectable in the mutant suite. The runner’s `--list` enumerates current runs.

| Finding | Fix | Distinguishing failure |
| --- | --- | --- |
| F1 · P6 | `1c628266` | A blocked redirect used to enter the retry path or be wrapped. The residual case is a timeout while an async error hook runs after the 3xx. The attempt latch makes the redirect terminal in that race. |
| F2 · P5 | `1c628266` | A later definite-looking failure hid an earlier ambiguous write. Either retry loop can set the latch. Promotion to a newly allocated error must copy it. |
| F3 · P7 | `6a60b553` | A possibly applied create could receive a clean rollback note. A step records when it sends its write and ambiguity survives rollback as a warning. |
| F4 · P17 | `d6c0d67a` | The readiness probe resolved after shutdown changed readiness. A post-await lifecycle read closes that admission window. |
| F5 · P18/P19 | `561b9691` | The old 10 s fallback could cut a live request or end the pool under it. Waiting for handlers matters even when a peer disconnect lets the server finish closing its socket. |

## Subsequent regressions kept as controls

- A 2xx whose connection dropped while its body was read escaped as a bare `TypeError` (tolerant) or as `ClockifyResponseDecodeError` (strict), unretried. `revert-sdk-24` and `revert-strict-cut-decode` keep both as controls for P5d. Making a connect-phase failure definitely failed exposed that `request()` dropped the ambiguity latch when it wrapped a transport error; harmless while every status-less error was possibly committed. `revert-wrap-drops-latch` keeps it for P5, and `wrapper/tests/transport-failure-outcome.test.ts` covers both loops against a real socket.

- The Campaign A review found three gaps in that work. A hook that froze the final transport error or response made the latch fail silently, so an applied write read definitely failed; the latch now lives on the template and the attempt Request, and `wrapper/tests/transport-failure-outcome.test.ts` freezes both in both loops. An opted-in PUT or DELETE whose 2xx body was cut was sent again; `mut-body-cut-retries-write` keeps that for P5e. The `CERT_` prefix let an unknown code read definitely failed; the codes are now listed. A pacer-held timeout became definitely failed in the same change; `mut-unsent-ignores-ambiguity` and `mut-timeout-ignores-unsent-mark` keep its two guards for P5.

- The agent-qualification fixes made the API-key store remember tokens pruned unused at expiry, so a late confirmation reads expired rather than as used, and made a rate-limited read offer itself again. `mut-key-forget-pruned` keeps the old answer. `mut-key-remember-consumed`, `mut-key-remember-unbound` and `mut-key-unbounded-memory` keep the memory's three guards: only pruning remembers, the key holds the binding, and the memory is capped. `mut-write-repeat-limited-write` keeps the read-only gate of the repeat.
- `1edf8485` added a possibly-committed warning on best-effort success receipts and caught a throwing step classifier as possibly committed. The old branches violate P7b and P7c respectively.
- `fbfa7d55` made timed attempt signals follow the caller after headers. Previously clearing the timer and removing the caller listener detached a pending passthrough body read. The untimed clone already followed the template. P3b on the current model follows directly from the signal definition; the changed source anchor, detached-signal mutant and A8’s fetch test carry the regression evidence.
- `client.fetch()` body reads lost the caller's abort when a derived Request was garbage-collected mid-read. The model had assumed those signal links last, so P3b passed while the runtime failed. `keepAbortable` now holds them, `RequestLinks` L1 checks that they suffice, and `wrapper/tests/abort-after-gc-*.test.ts` proves it against a real server and collector.
- The first `keepAbortable` fix dropped each attempt's clone. undici 6 cancels the source body when a clone is collected, so on Node 22.13 a retried write lost its body, which P4 could not express. It also let a streamed upload stay buffered twice. Templates now keep their clones until no attempt can follow (L2, L4); `wrapper/tests/retry-body-after-gc.test.ts` proves L2 on Node 22.13.0, the only one of the tested versions (22.13.0, 24.19.0, 26.13.0) that shows the fault.
- A retry, and a call that returns nothing, waited for the body they discard to cancel. A hook that kept an unread `response.clone()` held that cancel open, so the call never settled (L3). `wrapper/tests/hook-clone-and-timers.test.ts` covers it.
- `links-*` mutants remove one such fact each. The same removals applied to the source fail the wrapper tests, except the generated loop's eager clone, which model and tests agree is superseded before a collection can run (`layer-core-eager`).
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
