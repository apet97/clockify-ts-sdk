# Clockify emulator agreement

The [offline benchmark](../scripts/emulator-agreement.mjs) scores the [testkit emulator](../testkit/README.md) against every row in the [historical role matrix](../spec/evidence/role-access-matrix.json) and every registered [workspace recording](../spec/evidence/live-probe-ledger.json). Each row counts once in each metric. The [machine-readable results](../spec/evidence/emulator-agreement.json) include a line for every recording, per-role counts, reasons for abstention and links to example differences.

<!-- emulator-agreement:start -->

| Recording pool | Rows | HTTP coverage | Exact HTTP | Support or restriction | Numeric error code |
|---|---:|---:|---:|---:|---:|
| Historical role matrix | 1,211 | 1,125/1,211 (92.90%) | 1,125/1,125 (100.00%) | 1,125/1,125 (100.00%) | 365/365 (100.00%) |
| Training pool | 9,350 | 7,174/9,350 (76.73%) | 7,174/7,174 (100.00%) | 7,005/7,005 (100.00%) | 1,233/1,233 (100.00%) |
| Held-out recordings | 1,305 | 1,114/1,305 (85.36%) | 1,114/1,114 (100.00%) | 1,110/1,110 (100.00%) | 279/279 (100.00%) |
| Other recordings | 545 | 510/545 (93.58%) | 510/510 (100.00%) | 510/510 (100.00%) | — |
| **All rows** | 12,411 | 9,923/12,411 (79.95%) | 9,923/9,923 (100.00%) | 9,750/9,750 (100.00%) | 1,877/1,877 (100.00%) |

Across all rows, including abstentions, the model matched HTTP on **9,923/12,411 (79.95%)**. Support was comparable on 9,750/12,411 (78.56%). The recordings include 12,381 HTTP replies.

| In-memory fetch | HTTP coverage | Exact HTTP | Write response fields |
|---|---:|---:|---:|
| Historical role matrix | 0/1,211 (0.00%) | — | — |
| Training pool | 4,783/9,350 (51.16%) | 4,783/4,783 (100.00%) | 961/961 (100.00%) |
| Held-out recordings | 596/1,305 (45.67%) | 596/596 (100.00%) | 111/111 (100.00%) |
| Other recordings | 382/545 (70.09%) | 382/382 (100.00%) | 80/80 (100.00%) |
| **All rows** | 5,761/12,411 (46.42%) | 5,761/5,761 (100.00%) | 1,152/1,152 (100.00%) |

The older manifest lists 134 successful operations. Its campaign receipt summarizes the same work and counts 2 deferred probe failures. The differential receipt lists 18 checked and 26 skipped operations. The repository also contains 5 golden fixtures and 3 replay examples.

<!-- emulator-agreement:end -->

Coverage divides comparable rows by **all rows**. Agreement divides exact matches by comparable rows. A dash means there was no comparison. Skipped prerequisites, connection failures and unmodeled requests all remain in the row count. An unknown answer never earns a match.

The historical matrix and training pool measure consistency with known examples. Interrupted training runs remain outside the training pool. Other recordings cover workflows such as sync and planning.

The held-out row includes every validation attempt, including interrupted or superseded runs, setup requests and report-subject verification. A labeled sweep profile tests a new settings combination across the primary run, supplements, manager settings and audit checks. The benchmark rejects held-out files in the emulator's declared evidence, compiled settings comparisons or an answer's source.

## What the scores measure

- **Exact HTTP** compares the predicted status with the recorded number. Historical rows use the role, original profile and named scenario. Workspace probes use settings, role and the recorded pre-request entity facts. For requests without a labeled target, the emulator derives context from the redacted wire request and earlier verified state.
- **Support or restriction** measures whether the operation was accepted. A 2xx reply counts as accepted except for unconfirmed probes. A 403 counts as restricted. A 400 needs a named entry refusal, and a 401 needs a controlled audit-log denial. Other failures remain unclassified. A successful list request alone says nothing about which rows were visible.
- **Numeric error code** compares the application code where both sides provided one. A matching status can still have the wrong code.
- **In-memory fetch** sends the projected request through a fresh emulator when the actor's identity is established. It measures exact HTTP again through the public transport. A local 501 for an unmodeled request and other synthetic replies are abstentions.
- **Write response fields** compares the [fixed field sets](../scripts/emulator-agreement-recordings.mjs) retained on successful creates and updates. All comparable fields on a write must match. These include archive and visibility flags, task status, billing flags, entry links, custom field references, duration and interval boundaries. Timestamps compare by instant. Redacted placeholders and generated IDs are excluded.

## Evidence limits

Each recording starts with an empty history. The first workspace read establishes the plan and settings for later calls. Prior successful reads and writes supply local targets, including the owner identified by the roster and the users identified by their own entries. The model receives no current response, expected status, outcome annotation or source pointer. Each fetch starts from the preceding recorded state. This measures one request at a time and cannot guarantee a full workflow.

The [visibility experiment](../scripts/emulator-agreement-timing.mjs) uses only completed, timestamped runs. It creates each resource in two independent local emulators with the recorded owner role and a synthetic owner ID. The default makes new objects readable immediately. The optional `upper-bound` mode uses the measured time from the POST response to the first successful GET response, including network and polling time. Both receive the same requests. Each GET checks the newly generated ID at dispatch and receipt because the server's lookup could occur anywhere in that interval. The JSON lists both endpoint scores and the number of comparable reads.

This experiment checks calibration against its own timing samples. It cannot tell us the exact server delay or predict future latency. Its synthetic results add no rows to the HTTP scores. The other recordings lack per-call timestamps. No rate-limit window or webhook retry schedule can be verified from them. The transport benchmark disables local rate limiting.

The [manifest](../spec/evidence/live-evidence-manifest.json) preserves HTTP classes and shape hashes. The [differential receipt](../spec/evidence/live-differential-receipt.json) counts schema paths. Golden fixtures and replay examples have no live status. The report inventories these artifacts separately because they provide no additional comparable request rows.

## Reproduce the report

From a checkout with dependencies installed, run the offline check or inspect every row of one registered file.

```sh
node scripts/emulator-agreement.mjs --check
node scripts/emulator-agreement.mjs --details spec/evidence/role-access-matrix.json
```

Pass an exact recording path from the JSON report to `--details`. Row indices are zero-based. A metric is `true` for a match, `false` for a difference, or a reason string when comparison was impossible. The output omits wire bodies and user identifiers.

Run `node scripts/emulator-agreement.mjs --write` to refresh both the JSON and these tables after an evidence or emulator change.
