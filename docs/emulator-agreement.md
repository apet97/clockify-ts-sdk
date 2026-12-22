# Clockify emulator agreement

The [offline benchmark](../scripts/emulator-agreement.mjs) scores the [testkit emulator](../testkit/README.md) against every row in the [historical role matrix](../spec/evidence/role-access-matrix.json) and every registered [workspace recording](../spec/evidence/live-probe-ledger.json). Each row counts once in each metric. The [machine-readable results](../spec/evidence/emulator-agreement.json) include a line for every recording, per-role counts, reasons for abstention and row pointers for every disagreement. The disagreement table shows a model or fetch status only when it differs from the recorded one.

<!-- emulator-agreement:start -->

## Scores

| Recording pool | Rows | HTTP coverage | Exact HTTP | Support or restriction | Numeric error code |
|---|---:|---:|---:|---:|---:|
| Historical role matrix | 1,211 | 1,127/1,211 (93.06%) | 1,125/1,127 (99.82%) | 1,125/1,125 (100.00%) | 367/367 (100.00%) |
| Training pool | 118,050 | 117,219/118,050 (99.30%) | 117,202/117,219 (99.99%) | 116,069/116,069 (100.00%) | 21,614/21,615 (100.00%) |
| Interrupted training runs | 28,064 | 28,013/28,064 (99.82%) | 27,985/28,013 (99.90%) | 27,764/27,764 (100.00%) | 5,719/5,719 (100.00%) |
| Held-out recordings | 61,984 | 59,910/61,984 (96.65%) | 59,881/59,910 (99.95%) | 58,646/58,646 (100.00%) | 6,932/6,932 (100.00%) |
| Timing experiments | 783 | 780/783 (99.62%) | 778/780 (99.74%) | 778/778 (100.00%) | — |
| Other recordings | 2,068 | 1,954/2,068 (94.49%) | 1,942/1,954 (99.39%) | 1,937/1,948 (99.44%) | 200/200 (100.00%) |
| **All rows** | 212,160 | 209,003/212,160 (98.51%) | 208,913/209,003 (99.96%) | 206,319/206,330 (99.99%) | 34,832/34,833 (100.00%) |

Over all rows, the model matched HTTP on **208,913/212,160 (98.47%)**. Support was comparable on 206,330/212,160 (97.25%). Of 212,126 recorded HTTP replies, 3,123 had no HTTP prediction; 34 more rows had no reply or a missing prerequisite.

| What decided the HTTP status | Exact HTTP |
|---|---:|
| A recorded decision covers the request, its settings and its target | 206,263/206,341 (99.96%) |
| The behaviour model decides from the replayed state (`decisions: "model"`) | 2,650/2,662 (99.55%) |

## Unscored rows

Each unscored HTTP row counts one time, under one gap. To fill that gap can leave another.

| Missing evidence or response | Rows | Example |
|---|---:|---|
| Caller that no row identifies | 1,686 | [Row 1](../spec/evidence/cassettes/elevation/capabilities-assignments-20261213022022951.json) |
| No earlier workspace read | 919 | [Row 0](../spec/evidence/cassettes/elevation/capabilities-access-20261213044014330.json) |
| Request body without a field that the recorder withheld | 223 | [Row 162](../spec/evidence/cassettes/elevation/capabilities-spot-check-sweep-checks-20261216010821390.json) |
| Currency, roster, client, expense, template or requested record that no earlier row shows | 102 | [Row 3](../spec/evidence/cassettes/elevation/capabilities-approved-20261213051250912.json) |
| The emulator gives no answer | 99 | [Row 6](../spec/evidence/cassettes/elevation/capabilities-entry-field-required-20261213070636283.json) |
| Historical case without a measured outcome | 57 | [Row 18](../spec/evidence/role-access-matrix.json) |
| Missing prerequisite | 27 | [Row 107](../spec/evidence/role-access-matrix.json) |
| Expense form that the recorder redacted | 20 | [Row 62](../spec/evidence/cassettes/elevation/capabilities-spot-check-sweep-checks-20261216010821390.json) |
| Missing or contradictory request facts | 17 | [Row 8](../spec/evidence/cassettes/elevation/capabilities-spot-check-sweep-checks-20261216011029460.json) |
| No HTTP reply | 7 | [Row 28](../spec/evidence/cassettes/elevation/capabilities-hook-rotate-20261213063519676.json) |

## Disagreements

Disagreements affected 90 HTTP predictions, 11 support outcomes, 1 numeric code, 99 in-memory fetches and 791 response projections. A row can differ in more than one comparison.

Of the 90 HTTP differences, 18 had a proven retry: in the same recording, the same caller sent the identical request again and got a 2xx reply, with no other write to the object between. These rows still count as differences.

| HTTP difference | Rows | Example |
|---|---:|---|
| 400/501 or 404 on an object created earlier in the run | 17 | [Row 193](../spec/evidence/cassettes/elevation/capabilities-sweep-compact-duration-domains-20261214074313933.json) |
| Server error, or 404 from a collection | 1 | [Row 90](../spec/evidence/cassettes/elevation/capabilities-sweep-kiosk-on-hooks-20261214094156693.json) |
| No proven retry | 72 | [Row 314](../spec/evidence/role-access-matrix.json) |

Each line is a group of requests that differed in the same way, with one example. Row numbers start at zero. Model HTTP and Fetch HTTP show a status only if it differs from the recorded one.

| Action | Rows | Live HTTP | Model HTTP | Fetch HTTP | Differences | Example |
|---|---:|---:|---:|---:|---|---|
| `approvals.resubmitForUser` | 2 | 400 | 403 | — | http | [Row 314](../spec/evidence/role-access-matrix.json) |
| `customFields.listForWorkspace` | 67 | 200 | — | — | `length` | [Row 1](../spec/evidence/cassettes/elevation/capabilities-entry-field-measure-20261213070151779.json) |
| `timeOffPolicies.create` | 1 | 400 | — | — | code | [Row 2](../spec/evidence/cassettes/elevation/capabilities-policy-20261213053538541.json) |
| `projects.updateUserCostRate` | 1 | 403 | 200 | 200 | http, transport | [Row 91](../spec/evidence/cassettes/elevation/capabilities-spot-check-sweep-checks-20261216080727443.json) |
| `timeEntries.updateForUser` | 11 | 200 | 400 | 400 | http, support, transport, fields | [Row 40](../spec/evidence/cassettes/elevation/capabilities-spot-check-sweep-checks-20261216081730910.json) |
| `projects.update` | 45 | 200 | — | — | `duration` | [Row 20](../spec/evidence/cassettes/elevation/capabilities-spot-check-sweep-checks-20261216082405326.json) |
| `projects.get` | 575 | 200 | — | — | `duration` | [Row 83](../spec/evidence/cassettes/elevation/capabilities-sweep-combined-managed-manager-edit-20261216045216439.json) |
| `tags.delete` | 2 | 404 | 200 | 200 | http, transport | [Row 748](../spec/evidence/cassettes/elevation/capabilities-sweep-compact-duration-20261214072344371.json) |
| `expenses.get` | 1 | 400 | 200 | 200 | http, transport | [Row 1236](../spec/evidence/cassettes/elevation/capabilities-sweep-compact-duration-20261214072858001.json) |
| `invoices.get` | 4 | 400 | 200 | 200 | http, transport | [Row 193](../spec/evidence/cassettes/elevation/capabilities-sweep-compact-duration-domains-20261214074313933.json) |
| `customFields.listForProject` | 2 | 200 | — | — | `length` | [Row 37](../spec/evidence/cassettes/elevation/capabilities-sweep-default-billability-off-fields-20261214091130893.json) |
| `timeEntries.delete` | 1 | 404 | 204 | 204 | http, transport | [Row 13](../spec/evidence/cassettes/elevation/capabilities-sweep-full-baseline-20261214001659088.json) |
| `templateDeprecated.getTemplate` | 1 | 500 | 200 | 200 | http, transport | [Row 1642](../spec/evidence/cassettes/elevation/capabilities-sweep-full-task-billability-20261214012438751.json) |
| `timeEntries.delete` | 1 | 404 | 400 | 400 | http, transport | [Row 516](../spec/evidence/cassettes/elevation/capabilities-sweep-full-task-billability-20261214013304091.json) |
| `timeEntries.updateForUser` | 1 | 404 | 200 | 200 | http, transport | [Row 701](../spec/evidence/cassettes/elevation/capabilities-sweep-kiosk-on-core-20261214091329148.json) |
| `scheduling.list` | 2 | 200 | — | — | `length` | [Row 640](../spec/evidence/cassettes/elevation/capabilities-sweep-kiosk-on-domains-20261214091821609.json) |
| `projects.get` | 8 | 400 | 200 | 200 | http, transport | [Row 4](../spec/evidence/cassettes/elevation/capabilities-sweep-kiosk-on-hooks-20261214094156693.json) |
| `webhooks.list` | 2 | 404 | 200 | 200 | http, transport | [Row 90](../spec/evidence/cassettes/elevation/capabilities-sweep-kiosk-on-hooks-20261214094156693.json) |
| `clients.delete` | 1 | 400 | 200 | 200 | http, transport | [Row 1321](../spec/evidence/cassettes/elevation/capabilities-sweep-member-projects-off-20261214025524981.json) |
| `expenses.get` | 1 | 404 | 200 | 200 | http, transport | [Row 1246](../spec/evidence/cassettes/elevation/capabilities-sweep-member-rates-on-20261214044552030.json) |
| `timeEntries.create` | 2 | 400 | 201 | 201 | http, transport | [Row 271](../spec/evidence/cassettes/elevation/capabilities-sweep-member-reports-off-20261214034751591.json) |
| `tasks.create` | 3 | 403 | — | 201 | transport | [Row 802](../spec/evidence/cassettes/elevation/capabilities-sweep-member-tasks-off-20261214031741139.json) |
| `expenseCategories.delete` | 2 | 400 | 204 | 204 | http, transport | [Row 1205](../spec/evidence/cassettes/elevation/capabilities-sweep-member-team-off-20261214043038309.json) |
| `projects.delete` | 4 | 400 | 200 | 200 | http, transport | [Row 1845](../spec/evidence/cassettes/elevation/capabilities-sweep-private-default-20261213232424529.json) |
| `tasks.create` | 1 | 400 | 201 | 201 | http, transport | [Row 4](../spec/evidence/cassettes/elevation/capabilities-sweep-reference-entries-20261214003500496.json) |
| `projects.update` | 1 | 400 | 200 | 200 | http, transport | [Row 5](../spec/evidence/cassettes/elevation/capabilities-sweep-reference-entries-20261214003500496.json) |
| `timeEntries.create` | 36 | 201 | — | — | `customFieldValues` | [Row 125](../spec/evidence/cassettes/elevation/capabilities-sweep-reference-field-checkbox-20261214005442032.json) |
| `timeEntries.createForUser` | 8 | 201 | — | — | `customFieldValues` | [Row 370](../spec/evidence/cassettes/elevation/capabilities-sweep-reference-field-checkbox-20261214005442032.json) |
| `timeEntries.delete` | 12 | 400 | 204 | 204 | http, transport | [Row 371](../spec/evidence/cassettes/elevation/capabilities-sweep-reference-field-checkbox-20261214005442032.json) |
| `timeEntries.get` | 7 | 400 | 200 | 200 | http, transport | [Row 216](../spec/evidence/cassettes/elevation/capabilities-sweep-reference-field-number-20261214003925224.json) |
| `tags.get` | 1 | 500 | 200 | 200 | http, transport | [Row 263](../spec/evidence/cassettes/elevation/capabilities-sweep-round-up-core-20261214082906271.json) |
| `projects.updateMemberships` | 1 | 500 | 200 | 200 | http, transport | [Row 869](../spec/evidence/cassettes/elevation/capabilities-sweep-round-up-core-20261214084419020.json) |
| `projects.get` | 3 | 404 | 200 | 200 | http, transport | [Row 901](../spec/evidence/cassettes/elevation/capabilities-sweep-round-up-core-20261214084858367.json) |
| `timeOffPolicies.create` | 23 | 201 | — | — | `userIds` | [Row 129](../spec/evidence/cassettes/elevation/capabilities-sweep-targeted-admin-pages-project-core8-hooks-20261216062159960.json) |
| `timeEntries.duplicate` | 8 | 400 | — | 201 | transport | [Row 85](../spec/evidence/cassettes/elevation/capabilities-sweep-targets-forcedescription-20261213234252937.json) |
| `expenseCategories.archive` | 1 | 200 | — | — | `name` | [Row 1190](../spec/evidence/cassettes/elevation/capabilities-sweep-wide-members-dashboard-20261214065611929.json) |
| `projects.setMembers` | 1 | 200 | — | — | `memberships` | [Row 469](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-admin-heldout-e-20261216001645965.json) |
| `tasks.get` | 8 | 200 | — | — | `duration` | [Row 494](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-a-entries-20261214102219905.json) |
| `timeEntries.get` | 3 | 404 | 200 | 200 | http, transport | [Row 17](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-a-entries-20261214102927930.json) |
| `tasks.get` | 2 | 400 | 200 | 200 | http, transport | [Row 297](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-a-entries-20261214103200666.json) |
| `tags.update` | 1 | 400 | 200 | 200 | http, transport | [Row 472](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-b-entities-20261214114554526.json) |
| `timeEntries.update` | 1 | 404 | 200 | 200 | http, transport | [Row 407](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-b-entries-20261214120223081.json) |
| `timeOffPolicies.get` | 1 | 404 | 200 | 200 | http, transport | [Row 165](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-c-administration-20261214130050577.json) |
| `timeEntries.update` | 1 | 400 | 200 | 200 | http, transport | [Row 444](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-c-entries-20261214133204774.json) |
| `tasks.update` | 4 | 200 | — | — | `duration` | [Row 589](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-c-entries-20261214134131614.json) |
| `clients.update` | 2 | 400 | 200 | 200 | http, transport | [Row 515](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-d-entities-20261214154159073.json) |
| `timeEntries.duplicate` | 1 | 201 | — | — | `description`, `tagIds` | [Row 483](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-d-entries-20261214155411108.json) |
| `timeEntries.update` | 2 | 200 | — | — | `customFieldValues` | [Row 16](../spec/evidence/cassettes/elevation/developer-reports-a-20261219171554010.json) |
| `timeEntries.create` | 1 | 201 | — | — | `tagIds` | [Row 32](../spec/evidence/cassettes/elevation/developer-walk-001-20261221210901542.json) |
| `tasks.create` | 1 | 400 | 201 | — | http | [Row 606](../spec/evidence/cassettes/elevation/developer-walk-001-20261221210901542.json) |
| `projects.update` | 2 | 400 | 200 | — | http | [Row 743](../spec/evidence/cassettes/elevation/developer-walk-001-20261221210901542.json) |
| `tasks.list` | 2 | 404 | 400 | 400 | http, transport | [Row 753](../spec/evidence/cassettes/elevation/developer-walk-001-20261221210901542.json) |
| `timeEntries.update` | 1 | 200 | — | — | `tagIds` | [Row 1389](../spec/evidence/cassettes/elevation/developer-walk-001-20261221210901542.json) |
| `tasks.list` | 3 | 403 | 400 | 400 | http, transport | [Row 1585](../spec/evidence/cassettes/elevation/developer-walk-001-20261221210901542.json) |
| `clients.update` | 3 | 200 | — | 400 | transport, `name`, `archived`, `id` | [Row 8](../spec/evidence/cassettes/elevation/reports-rates-20261213035604129.json) |

## In-memory fetch

| In-memory fetch | HTTP coverage | Exact HTTP | Response fields |
|---|---:|---:|---:|
| Historical role matrix | 0/1,211 (0.00%) | — | — |
| Training pool | 114,495/118,050 (96.99%) | 114,469/114,495 (99.98%) | 42,873/43,019 (99.66%) |
| Interrupted training runs | 27,598/28,064 (98.34%) | 27,570/27,598 (99.90%) | 10,876/10,890 (99.87%) |
| Held-out recordings | 58,228/61,984 (93.94%) | 58,197/58,228 (99.95%) | 20,952/21,569 (97.14%) |
| Timing experiments | 780/783 (99.62%) | 778/780 (99.74%) | 296/296 (100.00%) |
| Other recordings | 1,930/2,068 (93.33%) | 1,918/1,930 (99.38%) | 600/614 (97.72%) |
| **All rows** | 203,031/212,160 (95.70%) | 202,932/203,031 (99.95%) | 75,597/76,388 (98.96%) |

The response fields include these report checks. Weekly reports come from the one-minute controls; summary and detailed reports also include reports computed from local entries.

| Report response fields | Summary | Detailed | Weekly |
|---|---:|---:|---:|
| Training pool | 1,320/1,320 (100.00%) | 1,320/1,320 (100.00%) | 1,316/1,316 (100.00%) |
| Interrupted training runs | 560/560 (100.00%) | 560/560 (100.00%) | 560/560 (100.00%) |
| Held-out recordings | 564/564 (100.00%) | 726/726 (100.00%) | 557/557 (100.00%) |

| Validation profile | Files | Rows | HTTP coverage | Exact HTTP | Support or restriction |
|---|---:|---:|---:|---:|---:|
| holdout-a | 32 | 10057 | 9,998/10,057 (99.41%) | 9,991/9,998 (99.93%) | 9,792/9,792 (100.00%) |
| holdout-b | 30 | 9443 | 9,377/9,443 (99.30%) | 9,368/9,377 (99.90%) | 9,111/9,111 (100.00%) |
| holdout-c | 32 | 10001 | 9,935/10,001 (99.34%) | 9,929/9,935 (99.94%) | 9,696/9,696 (100.00%) |
| holdout-d | 37 | 10889 | 10,799/10,889 (99.17%) | 10,794/10,799 (99.95%) | 10,529/10,529 (100.00%) |
| holdout-e | 25 | 8842 | 8,786/8,842 (99.37%) | 8,786/8,786 (100.00%) | 8,591/8,591 (100.00%) |

<details>
<summary>Agreement by SDK operation (170 recorded)</summary>

Coverage counts predictions against every recorded attempt of the operation.

| Operation | Rows | HTTP coverage | Exact HTTP | Support or restriction | Fetch coverage | Exact fetch HTTP | Response fields |
|---|---:|---:|---:|---:|---:|---:|---:|
| `approvals.list` | 1,183 | 1,183/1,183 (100.00%) | 1,183/1,183 (100.00%) | 1,183/1,183 (100.00%) | 1,071/1,183 (90.53%) | 1,071/1,071 (100.00%) | — |
| `approvals.resubmit` | 12 | 8/12 (66.67%) | 8/8 (100.00%) | 8/8 (100.00%) | 0/12 (0.00%) | — | — |
| `approvals.resubmitForUser` | 8 | 6/8 (75.00%) | 4/6 (66.67%) | 4/4 (100.00%) | 0/8 (0.00%) | — | — |
| `approvals.submit` | 7 | 7/7 (100.00%) | 7/7 (100.00%) | 7/7 (100.00%) | 0/7 (0.00%) | — | — |
| `approvals.submitForUser` | 4 | 4/4 (100.00%) | 4/4 (100.00%) | 4/4 (100.00%) | 0/4 (0.00%) | — | — |
| `approvals.submitForUserWithType` | 4 | 4/4 (100.00%) | 4/4 (100.00%) | 4/4 (100.00%) | 0/4 (0.00%) | — | — |
| `approvals.submitWithType` | 4 | 4/4 (100.00%) | 4/4 (100.00%) | 4/4 (100.00%) | 0/4 (0.00%) | — | — |
| `approvals.updateStatus` | 26 | 24/26 (92.31%) | 24/24 (100.00%) | 24/24 (100.00%) | 0/26 (0.00%) | — | — |
| `auditLogReport.search` | 25 | 4/25 (16.00%) | 4/4 (100.00%) | 20/20 (100.00%) | 4/25 (16.00%) | 4/4 (100.00%) | — |
| `balanceAssignment.createBalanceAssignment` | 19 | 19/19 (100.00%) | 19/19 (100.00%) | 19/19 (100.00%) | 15/19 (78.95%) | 15/15 (100.00%) | — |
| `balanceAssignment.deleteBalanceAssignment` | 17 | 14/17 (82.35%) | 14/14 (100.00%) | 14/14 (100.00%) | 9/17 (52.94%) | 9/9 (100.00%) | — |
| `balanceAssignment.getBalanceAssignmentsForUserAndPolicy` | 543 | 543/543 (100.00%) | 543/543 (100.00%) | 543/543 (100.00%) | 476/543 (87.66%) | 476/476 (100.00%) | 331/331 (100.00%) |
| `balanceAssignment.updateBalanceAssignment` | 11 | 11/11 (100.00%) | 11/11 (100.00%) | 11/11 (100.00%) | 6/11 (54.55%) | 6/6 (100.00%) | — |
| `balances.getForUser` | 602 | 598/602 (99.34%) | 598/598 (100.00%) | 598/598 (100.00%) | 522/602 (86.71%) | 522/522 (100.00%) | — |
| `balances.listForPolicy` | 275 | 269/275 (97.82%) | 269/269 (100.00%) | 269/269 (100.00%) | 262/275 (95.27%) | 262/262 (100.00%) | 74/74 (100.00%) |
| `balances.update` | 13 | 9/13 (69.23%) | 9/9 (100.00%) | 9/9 (100.00%) | 5/13 (38.46%) | 5/5 (100.00%) | — |
| `clients.create` | 884 | 883/884 (99.89%) | 883/883 (100.00%) | 871/871 (100.00%) | 872/884 (98.64%) | 872/872 (100.00%) | 831/831 (100.00%) |
| `clients.delete` | 1,102 | 1,102/1,102 (100.00%) | 1,101/1,102 (99.91%) | 1,078/1,078 (100.00%) | 1,093/1,102 (99.18%) | 1,092/1,093 (99.91%) | — |
| `clients.get` | 894 | 891/894 (99.66%) | 891/891 (100.00%) | 884/884 (100.00%) | 875/894 (97.87%) | 875/875 (100.00%) | — |
| `clients.list` | 1,084 | 1,084/1,084 (100.00%) | 1,084/1,084 (100.00%) | 1,074/1,074 (100.00%) | 1,017/1,084 (93.82%) | 1,017/1,017 (100.00%) | — |
| `clients.update` | 1,208 | 1,208/1,208 (100.00%) | 1,206/1,208 (99.83%) | 1,206/1,206 (100.00%) | 1,200/1,208 (99.34%) | 1,195/1,200 (99.58%) | 925/928 (99.68%) |
| `customFields.createForWorkspace` | 1,307 | 1,303/1,307 (99.69%) | 1,303/1,303 (100.00%) | 1,302/1,302 (100.00%) | 1,303/1,307 (99.69%) | 1,303/1,303 (100.00%) | 1,139/1,139 (100.00%) |
| `customFields.deleteForWorkspace` | 1,307 | 1,293/1,307 (98.93%) | 1,293/1,293 (100.00%) | 1,292/1,292 (100.00%) | 1,289/1,307 (98.62%) | 1,289/1,289 (100.00%) | — |
| `customFields.listForProject` | 2,746 | 2,746/2,746 (100.00%) | 2,746/2,746 (100.00%) | 2,742/2,742 (100.00%) | 2,741/2,746 (99.82%) | 2,741/2,741 (100.00%) | 1,902/1,904 (99.89%) |
| `customFields.listForWorkspace` | 6,789 | 6,789/6,789 (100.00%) | 6,789/6,789 (100.00%) | 6,789/6,789 (100.00%) | 6,716/6,789 (98.92%) | 6,716/6,716 (100.00%) | 5,101/5,168 (98.70%) |
| `customFields.removeFromProject` | 769 | 769/769 (100.00%) | 769/769 (100.00%) | 622/622 (100.00%) | 769/769 (100.00%) | 769/769 (100.00%) | 79/79 (100.00%) |
| `customFields.updateForProject` | 1,123 | 1,123/1,123 (100.00%) | 1,123/1,123 (100.00%) | 1,122/1,122 (100.00%) | 1,123/1,123 (100.00%) | 1,123/1,123 (100.00%) | 768/768 (100.00%) |
| `customFields.updateForWorkspace` | 353 | 339/353 (96.03%) | 339/339 (100.00%) | 338/338 (100.00%) | 339/353 (96.03%) | 339/339 (100.00%) | 174/174 (100.00%) |
| `entityChangesExperimental.listCreated` | 895 | 895/895 (100.00%) | 895/895 (100.00%) | 895/895 (100.00%) | 750/895 (83.80%) | 750/750 (100.00%) | — |
| `entityChangesExperimental.listDeleted` | 900 | 900/900 (100.00%) | 900/900 (100.00%) | 899/899 (100.00%) | 754/900 (83.78%) | 754/754 (100.00%) | — |
| `entityChangesExperimental.listUpdated` | 900 | 900/900 (100.00%) | 900/900 (100.00%) | 900/900 (100.00%) | 751/900 (83.44%) | 751/751 (100.00%) | — |
| `expenseCategories.archive` | 637 | 637/637 (100.00%) | 637/637 (100.00%) | 637/637 (100.00%) | 627/637 (98.43%) | 627/627 (100.00%) | 433/434 (99.77%) |
| `expenseCategories.create` | 637 | 637/637 (100.00%) | 637/637 (100.00%) | 637/637 (100.00%) | 633/637 (99.37%) | 633/633 (100.00%) | 440/440 (100.00%) |
| `expenseCategories.delete` | 643 | 643/643 (100.00%) | 641/643 (99.69%) | 641/641 (100.00%) | 628/643 (97.67%) | 626/628 (99.68%) | — |
| `expenseCategories.list` | 408 | 408/408 (100.00%) | 408/408 (100.00%) | 408/408 (100.00%) | 361/408 (88.48%) | 361/361 (100.00%) | 20/20 (100.00%) |
| `expenseCategories.update` | 273 | 273/273 (100.00%) | 273/273 (100.00%) | 273/273 (100.00%) | 269/273 (98.53%) | 269/269 (100.00%) | 76/76 (100.00%) |
| `expenseReport.generateDetailedReportV1` | 294 | 294/294 (100.00%) | 294/294 (100.00%) | 294/294 (100.00%) | 285/294 (96.94%) | 285/285 (100.00%) | — |
| `expenses.create` | 1,083 | 1,071/1,083 (98.89%) | 1,071/1,071 (100.00%) | 1,075/1,075 (100.00%) | 0/1,083 (0.00%) | — | — |
| `expenses.delete` | 884 | 858/884 (97.06%) | 858/858 (100.00%) | 858/858 (100.00%) | 840/884 (95.02%) | 840/840 (100.00%) | — |
| `expenses.downloadReceipt` | 258 | 251/258 (97.29%) | 251/251 (100.00%) | 247/247 (100.00%) | 126/258 (48.84%) | 126/126 (100.00%) | — |
| `expenses.get` | 1,085 | 1,052/1,085 (96.96%) | 1,050/1,052 (99.81%) | 1,050/1,050 (100.00%) | 1,040/1,085 (95.85%) | 1,038/1,040 (99.81%) | 1,012/1,012 (100.00%) |
| `expenses.list` | 694 | 655/694 (94.38%) | 655/655 (100.00%) | 655/655 (100.00%) | 648/694 (93.37%) | 648/648 (100.00%) | — |
| `expenses.update` | 575 | 565/575 (98.26%) | 565/565 (100.00%) | 567/567 (100.00%) | 0/575 (0.00%) | — | — |
| `holidays.create` | 689 | 681/689 (98.84%) | 681/681 (100.00%) | 605/605 (100.00%) | 681/689 (98.84%) | 681/681 (100.00%) | 247/247 (100.00%) |
| `holidays.delete` | 426 | 419/426 (98.36%) | 419/419 (100.00%) | 418/418 (100.00%) | 419/426 (98.36%) | 419/419 (100.00%) | 246/246 (100.00%) |
| `holidays.list` | 2,339 | 2,339/2,339 (100.00%) | 2,339/2,339 (100.00%) | 2,338/2,338 (100.00%) | 2,319/2,339 (99.14%) | 2,319/2,319 (100.00%) | — |
| `holidays.listInPeriod` | 648 | 638/648 (98.46%) | 638/638 (100.00%) | 638/638 (100.00%) | 634/648 (97.84%) | 634/634 (100.00%) | — |
| `holidays.update` | 252 | 246/252 (97.62%) | 246/246 (100.00%) | 245/245 (100.00%) | 246/252 (97.62%) | 246/246 (100.00%) | 73/73 (100.00%) |
| `invoiceItems.create` | 451 | 451/451 (100.00%) | 451/451 (100.00%) | 451/451 (100.00%) | 447/451 (99.11%) | 447/447 (100.00%) | — |
| `invoiceItems.delete` | 445 | 445/445 (100.00%) | 445/445 (100.00%) | 445/445 (100.00%) | 444/445 (99.78%) | 444/444 (100.00%) | — |
| `invoiceItems.import` | 249 | 249/249 (100.00%) | 249/249 (100.00%) | 248/248 (100.00%) | 249/249 (100.00%) | 249/249 (100.00%) | — |
| `invoicePayments.create` | 9 | 6/9 (66.67%) | 6/6 (100.00%) | 6/6 (100.00%) | 4/9 (44.44%) | 4/4 (100.00%) | — |
| `invoicePayments.delete` | 8 | 5/8 (62.50%) | 5/5 (100.00%) | 5/5 (100.00%) | 3/8 (37.50%) | 3/3 (100.00%) | — |
| `invoicePayments.list` | 1,095 | 1,088/1,095 (99.36%) | 1,088/1,088 (100.00%) | 1,088/1,088 (100.00%) | 1,075/1,095 (98.17%) | 1,075/1,075 (100.00%) | 881/881 (100.00%) |
| `invoiceSettings.get` | 295 | 295/295 (100.00%) | 295/295 (100.00%) | 295/295 (100.00%) | 295/295 (100.00%) | 295/295 (100.00%) | — |
| `invoiceSettings.update` | 3 | 3/3 (100.00%) | 3/3 (100.00%) | 3/3 (100.00%) | 3/3 (100.00%) | 3/3 (100.00%) | — |
| `invoices.create` | 727 | 727/727 (100.00%) | 727/727 (100.00%) | 727/727 (100.00%) | 711/727 (97.80%) | 711/711 (100.00%) | 529/529 (100.00%) |
| `invoices.delete` | 798 | 792/798 (99.25%) | 792/792 (100.00%) | 792/792 (100.00%) | 784/798 (98.25%) | 784/784 (100.00%) | — |
| `invoices.duplicate` | 260 | 260/260 (100.00%) | 260/260 (100.00%) | 260/260 (100.00%) | 184/260 (70.77%) | 184/184 (100.00%) | — |
| `invoices.export` | 259 | 259/259 (100.00%) | 259/259 (100.00%) | 259/259 (100.00%) | 259/259 (100.00%) | 259/259 (100.00%) | — |
| `invoices.filter` | 611 | 599/611 (98.04%) | 599/599 (100.00%) | 599/599 (100.00%) | 589/611 (96.40%) | 589/589 (100.00%) | 302/302 (100.00%) |
| `invoices.get` | 2,362 | 2,327/2,362 (98.52%) | 2,323/2,327 (99.83%) | 2,323/2,323 (100.00%) | 2,312/2,362 (97.88%) | 2,308/2,312 (99.83%) | 2,124/2,124 (100.00%) |
| `invoices.list` | 316 | 296/316 (93.67%) | 296/296 (100.00%) | 296/296 (100.00%) | 292/316 (92.41%) | 292/292 (100.00%) | — |
| `invoices.update` | 260 | 260/260 (100.00%) | 260/260 (100.00%) | 260/260 (100.00%) | 255/260 (98.08%) | 255/255 (100.00%) | 74/74 (100.00%) |
| `invoices.updateStatus` | 251 | 250/251 (99.60%) | 250/250 (100.00%) | 249/249 (100.00%) | 245/251 (97.61%) | 245/245 (100.00%) | — |
| `memberProfiles.get` | 2,669 | 2,669/2,669 (100.00%) | 2,669/2,669 (100.00%) | 2,669/2,669 (100.00%) | 2,652/2,669 (99.36%) | 2,652/2,652 (100.00%) | 1,989/1,989 (100.00%) |
| `memberProfiles.update` | 505 | 505/505 (100.00%) | 505/505 (100.00%) | 505/505 (100.00%) | 497/505 (98.42%) | 497/497 (100.00%) | 144/144 (100.00%) |
| `projects.create` | 3,622 | 3,618/3,622 (99.89%) | 3,618/3,618 (100.00%) | 3,606/3,606 (100.00%) | 3,599/3,622 (99.36%) | 3,599/3,599 (100.00%) | 3,551/3,551 (100.00%) |
| `projects.createFromTemplate` | 279 | 273/279 (97.85%) | 273/273 (100.00%) | 273/273 (100.00%) | 258/279 (92.47%) | 258/258 (100.00%) | — |
| `projects.delete` | 4,133 | 4,115/4,133 (99.56%) | 4,111/4,115 (99.90%) | 4,088/4,088 (100.00%) | 4,089/4,133 (98.94%) | 4,085/4,089 (99.90%) | — |
| `projects.get` | 9,526 | 9,513/9,526 (99.86%) | 9,502/9,513 (99.88%) | 9,490/9,490 (100.00%) | 9,406/9,526 (98.74%) | 9,395/9,406 (99.88%) | 8,407/8,982 (93.60%) |
| `projects.list` | 2,395 | 2,389/2,395 (99.75%) | 2,389/2,389 (100.00%) | 2,384/2,384 (100.00%) | 2,132/2,395 (89.02%) | 2,132/2,132 (100.00%) | — |
| `projects.setMembers` | 283 | 283/283 (100.00%) | 283/283 (100.00%) | 282/282 (100.00%) | 269/283 (95.05%) | 269/269 (100.00%) | 81/82 (98.78%) |
| `projects.update` | 4,277 | 4,269/4,277 (99.81%) | 4,266/4,269 (99.93%) | 4,264/4,264 (100.00%) | 4,219/4,277 (98.64%) | 4,218/4,219 (99.98%) | 3,869/3,914 (98.85%) |
| `projects.updateEstimate` | 407 | 407/407 (100.00%) | 407/407 (100.00%) | 407/407 (100.00%) | 391/407 (96.07%) | 391/391 (100.00%) | — |
| `projects.updateMemberships` | 272 | 272/272 (100.00%) | 271/272 (99.63%) | 271/271 (100.00%) | 267/272 (98.16%) | 266/267 (99.63%) | 80/80 (100.00%) |
| `projects.updateTemplate` | 618 | 612/618 (99.03%) | 612/612 (100.00%) | 612/612 (100.00%) | 601/618 (97.25%) | 601/601 (100.00%) | 594/594 (100.00%) |
| `projects.updateUserCostRate` | 301 | 301/301 (100.00%) | 300/301 (99.67%) | 301/301 (100.00%) | 288/301 (95.68%) | 287/288 (99.65%) | — |
| `projects.updateUserHourlyRate` | 299 | 299/299 (100.00%) | 299/299 (100.00%) | 299/299 (100.00%) | 286/299 (95.65%) | 286/286 (100.00%) | — |
| `reports.attendance` | 324 | 324/324 (100.00%) | 324/324 (100.00%) | 318/318 (100.00%) | 244/324 (75.31%) | 244/244 (100.00%) | — |
| `reports.detailed` | 5,456 | 5,456/5,456 (100.00%) | 5,456/5,456 (100.00%) | 5,367/5,367 (100.00%) | 5,331/5,456 (97.71%) | 5,331/5,331 (100.00%) | 2,606/2,606 (100.00%) |
| `reports.summary` | 5,307 | 5,307/5,307 (100.00%) | 5,307/5,307 (100.00%) | 5,220/5,220 (100.00%) | 5,170/5,307 (97.42%) | 5,170/5,170 (100.00%) | 2,444/2,444 (100.00%) |
| `reports.weekly` | 5,262 | 5,262/5,262 (100.00%) | 5,262/5,262 (100.00%) | 5,157/5,157 (100.00%) | 5,179/5,262 (98.42%) | 5,179/5,179 (100.00%) | 2,433/2,433 (100.00%) |
| `scheduling.changeRecurringPeriod` | 231 | 229/231 (99.13%) | 229/229 (100.00%) | 228/228 (100.00%) | 225/231 (97.40%) | 225/225 (100.00%) | 66/66 (100.00%) |
| `scheduling.copy` | 233 | 231/233 (99.14%) | 231/231 (100.00%) | 230/230 (100.00%) | 227/233 (97.42%) | 227/227 (100.00%) | 66/66 (100.00%) |
| `scheduling.createRecurring` | 430 | 422/430 (98.14%) | 422/422 (100.00%) | 420/420 (100.00%) | 418/430 (97.21%) | 418/418 (100.00%) | 259/259 (100.00%) |
| `scheduling.deleteRecurring` | 501 | 488/501 (97.41%) | 488/488 (100.00%) | 487/487 (100.00%) | 486/501 (97.01%) | 486/486 (100.00%) | 324/324 (100.00%) |
| `scheduling.getUserCapacity` | 643 | 641/643 (99.69%) | 641/641 (100.00%) | 641/641 (100.00%) | 634/643 (98.60%) | 634/634 (100.00%) | — |
| `scheduling.getUsersCapacityFiltered` | 304 | 302/304 (99.34%) | 302/302 (100.00%) | 302/302 (100.00%) | 298/304 (98.03%) | 298/298 (100.00%) | 4/4 (100.00%) |
| `scheduling.list` | 2,665 | 2,657/2,665 (99.70%) | 2,657/2,657 (100.00%) | 2,657/2,657 (100.00%) | 2,629/2,665 (98.65%) | 2,629/2,629 (100.00%) | 2,330/2,332 (99.91%) |
| `scheduling.listOnProject` | 941 | 939/941 (99.79%) | 939/939 (100.00%) | 939/939 (100.00%) | 932/941 (99.04%) | 932/932 (100.00%) | — |
| `scheduling.listPerProject` | 305 | 303/305 (99.34%) | 303/303 (100.00%) | 303/303 (100.00%) | 299/305 (98.03%) | 299/299 (100.00%) | 4/4 (100.00%) |
| `scheduling.publish` | 223 | 221/223 (99.10%) | 221/221 (100.00%) | 221/221 (100.00%) | 217/223 (97.31%) | 217/217 (100.00%) | — |
| `scheduling.updateRecurring` | 234 | 228/234 (97.44%) | 228/228 (100.00%) | 227/227 (100.00%) | 226/234 (96.58%) | 226/226 (100.00%) | 66/66 (100.00%) |
| `schedulingDeprecated.getProjectTotals` | 304 | 304/304 (100.00%) | 304/304 (100.00%) | 304/304 (100.00%) | 300/304 (98.68%) | 300/300 (100.00%) | — |
| `sharedReports.create` | 421 | 421/421 (100.00%) | 421/421 (100.00%) | 419/419 (100.00%) | 417/421 (99.05%) | 417/417 (100.00%) | 249/249 (100.00%) |
| `sharedReports.delete` | 420 | 416/420 (99.05%) | 416/416 (100.00%) | 416/416 (100.00%) | 415/420 (98.81%) | 415/415 (100.00%) | — |
| `sharedReports.list` | 1,810 | 1,810/1,810 (100.00%) | 1,810/1,810 (100.00%) | 1,808/1,808 (100.00%) | 1,790/1,810 (98.90%) | 1,790/1,790 (100.00%) | — |
| `sharedReports.update` | 251 | 251/251 (100.00%) | 251/251 (100.00%) | 251/251 (100.00%) | 247/251 (98.41%) | 247/247 (100.00%) | 79/79 (100.00%) |
| `sharedReports.view` | 4 | 1/4 (25.00%) | 1/1 (100.00%) | 1/1 (100.00%) | 0/4 (0.00%) | — | — |
| `tags.create` | 1,299 | 1,299/1,299 (100.00%) | 1,299/1,299 (100.00%) | 1,282/1,282 (100.00%) | 1,287/1,299 (99.08%) | 1,287/1,287 (100.00%) | 1,261/1,261 (100.00%) |
| `tags.delete` | 1,516 | 1,516/1,516 (100.00%) | 1,514/1,516 (99.87%) | 1,513/1,513 (100.00%) | 1,505/1,516 (99.27%) | 1,503/1,505 (99.87%) | — |
| `tags.get` | 685 | 679/685 (99.12%) | 678/679 (99.85%) | 656/656 (100.00%) | 669/685 (97.66%) | 668/669 (99.85%) | — |
| `tags.list` | 950 | 950/950 (100.00%) | 950/950 (100.00%) | 947/947 (100.00%) | 885/950 (93.16%) | 885/885 (100.00%) | — |
| `tags.update` | 442 | 442/442 (100.00%) | 441/442 (99.77%) | 439/439 (100.00%) | 438/442 (99.10%) | 437/438 (99.77%) | 155/155 (100.00%) |
| `tasks.create` | 1,776 | 1,763/1,776 (99.27%) | 1,761/1,763 (99.89%) | 1,747/1,747 (100.00%) | 1,714/1,776 (96.51%) | 1,710/1,714 (99.77%) | 1,623/1,623 (100.00%) |
| `tasks.delete` | 605 | 605/605 (100.00%) | 605/605 (100.00%) | 557/557 (100.00%) | 596/605 (98.51%) | 596/596 (100.00%) | — |
| `tasks.get` | 991 | 988/991 (99.70%) | 986/988 (99.80%) | 967/967 (100.00%) | 971/991 (97.98%) | 969/971 (99.79%) | 828/836 (99.04%) |
| `tasks.list` | 1,043 | 1,033/1,043 (99.04%) | 1,028/1,033 (99.52%) | 1,026/1,026 (100.00%) | 943/1,043 (90.41%) | 938/943 (99.47%) | — |
| `tasks.update` | 895 | 895/895 (100.00%) | 895/895 (100.00%) | 890/890 (100.00%) | 877/895 (97.99%) | 877/877 (100.00%) | 763/767 (99.48%) |
| `tasks.updateBillableRate` | 489 | 489/489 (100.00%) | 489/489 (100.00%) | 489/489 (100.00%) | 479/489 (97.96%) | 479/479 (100.00%) | — |
| `tasks.updateCostRate` | 490 | 490/490 (100.00%) | 490/490 (100.00%) | 490/490 (100.00%) | 480/490 (97.96%) | 480/480 (100.00%) | — |
| `templateDeprecated.createMany` | 241 | 238/241 (98.76%) | 238/238 (100.00%) | 230/230 (100.00%) | 235/241 (97.51%) | 235/235 (100.00%) | — |
| `templateDeprecated.delete1` | 237 | 236/237 (99.58%) | 236/236 (100.00%) | 230/230 (100.00%) | 233/237 (98.31%) | 233/233 (100.00%) | — |
| `templateDeprecated.getTemplate` | 239 | 237/239 (99.16%) | 236/237 (99.58%) | 230/230 (100.00%) | 234/239 (97.91%) | 233/234 (99.57%) | — |
| `templateDeprecated.getTemplates` | 816 | 766/816 (93.87%) | 766/766 (100.00%) | 766/766 (100.00%) | 766/816 (93.87%) | 766/766 (100.00%) | — |
| `templateDeprecated.update` | 236 | 236/236 (100.00%) | 236/236 (100.00%) | 230/230 (100.00%) | 233/236 (98.73%) | 233/233 (100.00%) | — |
| `timeEntries.create` | 14,438 | 14,284/14,438 (98.93%) | 14,282/14,284 (99.99%) | 13,673/13,673 (100.00%) | 13,837/14,438 (95.84%) | 13,835/13,837 (99.99%) | 12,509/12,546 (99.71%) |
| `timeEntries.createForUser` | 3,419 | 3,419/3,419 (100.00%) | 3,419/3,419 (100.00%) | 3,004/3,004 (100.00%) | 3,392/3,419 (99.21%) | 3,392/3,392 (100.00%) | 2,580/2,588 (99.69%) |
| `timeEntries.delete` | 15,542 | 15,523/15,542 (99.88%) | 15,509/15,523 (99.91%) | 15,499/15,499 (100.00%) | 15,509/15,542 (99.79%) | 15,495/15,509 (99.91%) | — |
| `timeEntries.deleteMany` | 435 | 435/435 (100.00%) | 435/435 (100.00%) | 435/435 (100.00%) | 418/435 (96.09%) | 418/418 (100.00%) | 385/385 (100.00%) |
| `timeEntries.duplicate` | 677 | 677/677 (100.00%) | 677/677 (100.00%) | 609/609 (100.00%) | 673/677 (99.41%) | 665/673 (98.81%) | 593/594 (99.83%) |
| `timeEntries.get` | 7,511 | 7,461/7,511 (99.33%) | 7,451/7,461 (99.87%) | 7,391/7,391 (100.00%) | 7,448/7,511 (99.16%) | 7,438/7,448 (99.87%) | — |
| `timeEntries.getMultipleTimeEntries` | 1,260 | 1,260/1,260 (100.00%) | 1,260/1,260 (100.00%) | 1,260/1,260 (100.00%) | 1,255/1,260 (99.60%) | 1,255/1,255 (100.00%) | — |
| `timeEntries.listForUser` | 17,651 | 16,513/17,651 (93.55%) | 16,513/16,513 (100.00%) | 16,495/16,495 (100.00%) | 16,486/17,651 (93.40%) | 16,486/16,486 (100.00%) | — |
| `timeEntries.listInProgress` | 2,196 | 2,196/2,196 (100.00%) | 2,196/2,196 (100.00%) | 2,196/2,196 (100.00%) | 2,147/2,196 (97.77%) | 2,147/2,147 (100.00%) | — |
| `timeEntries.markInvoiced` | 526 | 526/526 (100.00%) | 526/526 (100.00%) | 526/526 (100.00%) | 526/526 (100.00%) | 526/526 (100.00%) | — |
| `timeEntries.startTimer` | 1,303 | 1,303/1,303 (100.00%) | 1,303/1,303 (100.00%) | 1,299/1,299 (100.00%) | 1,290/1,303 (99.00%) | 1,290/1,290 (100.00%) | 1,174/1,174 (100.00%) |
| `timeEntries.update` | 2,480 | 2,471/2,480 (99.64%) | 2,469/2,471 (99.92%) | 2,411/2,411 (100.00%) | 2,437/2,480 (98.27%) | 2,435/2,437 (99.92%) | 1,954/1,957 (99.85%) |
| `timeEntries.updateForUser` | 2,541 | 2,529/2,541 (99.53%) | 2,517/2,529 (99.53%) | 2,028/2,039 (99.46%) | 2,512/2,541 (98.86%) | 2,500/2,512 (99.52%) | 2,007/2,018 (99.45%) |
| `timeOff.changeTimeOffRequestStatus` | 120 | 118/120 (98.33%) | 118/118 (100.00%) | 118/118 (100.00%) | 92/120 (76.67%) | 92/92 (100.00%) | — |
| `timeOff.list` | 1,122 | 1,114/1,122 (99.29%) | 1,114/1,114 (100.00%) | 1,114/1,114 (100.00%) | 1,038/1,122 (92.51%) | 1,038/1,038 (100.00%) | — |
| `timeOff.submit` | 95 | 88/95 (92.63%) | 88/88 (100.00%) | 88/88 (100.00%) | 0/95 (0.00%) | — | — |
| `timeOff.submitForUser` | 310 | 88/310 (28.39%) | 88/88 (100.00%) | 88/88 (100.00%) | 0/310 (0.00%) | — | — |
| `timeOff.withdraw` | 328 | 326/328 (99.39%) | 326/326 (100.00%) | 324/324 (100.00%) | 301/328 (91.77%) | 301/301 (100.00%) | — |
| `timeOffPolicies.create` | 745 | 741/745 (99.46%) | 741/741 (100.00%) | 666/666 (100.00%) | 731/745 (98.12%) | 731/731 (100.00%) | 278/301 (92.36%) |
| `timeOffPolicies.delete` | 489 | 485/489 (99.18%) | 485/485 (100.00%) | 485/485 (100.00%) | 478/489 (97.75%) | 478/478 (100.00%) | — |
| `timeOffPolicies.get` | 551 | 543/551 (98.55%) | 542/543 (99.82%) | 542/542 (100.00%) | 536/551 (97.28%) | 535/536 (99.81%) | 355/355 (100.00%) |
| `timeOffPolicies.list` | 490 | 486/490 (99.18%) | 486/486 (100.00%) | 486/486 (100.00%) | 465/490 (94.90%) | 465/465 (100.00%) | — |
| `timeOffPolicies.update` | 266 | 262/266 (98.50%) | 262/262 (100.00%) | 262/262 (100.00%) | 255/266 (95.86%) | 255/255 (100.00%) | 75/75 (100.00%) |
| `timeOffPolicies.updateStatus` | 493 | 485/493 (98.38%) | 485/485 (100.00%) | 485/485 (100.00%) | 478/493 (96.96%) | 478/478 (100.00%) | 300/300 (100.00%) |
| `userGroups.addMembers` | 18 | 18/18 (100.00%) | 18/18 (100.00%) | 18/18 (100.00%) | 14/18 (77.78%) | 14/14 (100.00%) | — |
| `userGroups.create` | 704 | 704/704 (100.00%) | 704/704 (100.00%) | 704/704 (100.00%) | 700/704 (99.43%) | 700/700 (100.00%) | 518/518 (100.00%) |
| `userGroups.delete` | 705 | 703/705 (99.72%) | 703/703 (100.00%) | 703/703 (100.00%) | 699/705 (99.15%) | 699/699 (100.00%) | — |
| `userGroups.list` | 5,367 | 5,367/5,367 (100.00%) | 5,367/5,367 (100.00%) | 5,367/5,367 (100.00%) | 5,336/5,367 (99.42%) | 5,336/5,336 (100.00%) | — |
| `userGroups.removeMember` | 11 | 11/11 (100.00%) | 11/11 (100.00%) | 11/11 (100.00%) | 7/11 (63.64%) | 7/7 (100.00%) | — |
| `userGroups.update` | 262 | 261/262 (99.62%) | 261/261 (100.00%) | 261/261 (100.00%) | 258/262 (98.47%) | 258/258 (100.00%) | 76/76 (100.00%) |
| `users.filterWorkspaceUsers` | 318 | 318/318 (100.00%) | 318/318 (100.00%) | 318/318 (100.00%) | 314/318 (98.74%) | 314/314 (100.00%) | — |
| `users.findUserTeamManagers` | 822 | 813/822 (98.91%) | 813/813 (100.00%) | 813/813 (100.00%) | 800/822 (97.32%) | 800/800 (100.00%) | — |
| `users.getCurrentUser` | 16 | 16/16 (100.00%) | 16/16 (100.00%) | 16/16 (100.00%) | 0/16 (0.00%) | — | — |
| `users.giveRole` | 17 | 8/17 (47.06%) | 8/8 (100.00%) | 8/8 (100.00%) | 3/17 (17.65%) | 3/3 (100.00%) | — |
| `users.list` | 2,420 | 2,418/2,420 (99.92%) | 2,418/2,418 (100.00%) | 2,418/2,418 (100.00%) | 2,287/2,420 (94.50%) | 2,287/2,287 (100.00%) | — |
| `users.removeRole` | 22 | 13/22 (59.09%) | 13/13 (100.00%) | 12/12 (100.00%) | 8/22 (36.36%) | 8/8 (100.00%) | — |
| `users.updateUserCustomFieldValue` | 498 | 498/498 (100.00%) | 498/498 (100.00%) | 497/497 (100.00%) | 478/498 (95.98%) | 478/478 (100.00%) | 124/124 (100.00%) |
| `webhooks.create` | 633 | 633/633 (100.00%) | 633/633 (100.00%) | 633/633 (100.00%) | 626/633 (98.89%) | 626/626 (100.00%) | 467/467 (100.00%) |
| `webhooks.delete` | 631 | 628/631 (99.52%) | 628/628 (100.00%) | 628/628 (100.00%) | 624/631 (98.89%) | 624/624 (100.00%) | — |
| `webhooks.get` | 933 | 932/933 (99.89%) | 932/932 (100.00%) | 932/932 (100.00%) | 925/933 (99.14%) | 925/925 (100.00%) | — |
| `webhooks.getWebhookEventStatusesWithLatestLog` | 701 | 696/701 (99.29%) | 696/696 (100.00%) | 696/696 (100.00%) | 692/701 (98.72%) | 692/692 (100.00%) | — |
| `webhooks.list` | 3,713 | 3,713/3,713 (100.00%) | 3,711/3,713 (99.95%) | 3,711/3,711 (100.00%) | 3,634/3,713 (97.87%) | 3,632/3,634 (99.94%) | — |
| `webhooks.listForAddon` | 236 | 236/236 (100.00%) | 236/236 (100.00%) | 236/236 (100.00%) | 236/236 (100.00%) | 236/236 (100.00%) | — |
| `webhooks.searchLogs` | 698 | 698/698 (100.00%) | 698/698 (100.00%) | 698/698 (100.00%) | 694/698 (99.43%) | 694/694 (100.00%) | — |
| `webhooks.update` | 234 | 234/234 (100.00%) | 234/234 (100.00%) | 234/234 (100.00%) | 230/234 (98.29%) | 230/230 (100.00%) | 73/73 (100.00%) |
| `webhooks.updateToken` | 231 | 231/231 (100.00%) | 231/231 (100.00%) | 228/228 (100.00%) | 225/231 (97.40%) | 225/225 (100.00%) | 73/73 (100.00%) |
| `workspaces.get` | 3,452 | 2,530/3,452 (73.29%) | 2,530/2,530 (100.00%) | 2,530/2,530 (100.00%) | 2,441/3,452 (70.71%) | 2,441/2,441 (100.00%) | — |
| `workspaces.list` | 16 | 16/16 (100.00%) | 16/16 (100.00%) | 16/16 (100.00%) | 0/16 (0.00%) | — | — |
| `workspaces.updateBillableRate` | 114 | 113/114 (99.12%) | 113/113 (100.00%) | 113/113 (100.00%) | 109/114 (95.61%) | 109/109 (100.00%) | — |
| `workspaces.updateCostRate` | 114 | 113/114 (99.12%) | 113/113 (100.00%) | 113/113 (100.00%) | 109/114 (95.61%) | 109/109 (100.00%) | — |
| `workspaces.updateUserCostRate` | 113 | 112/113 (99.12%) | 112/112 (100.00%) | 112/112 (100.00%) | 109/113 (96.46%) | 109/109 (100.00%) | — |
| `workspaces.updateUserHourlyRate` | 118 | 116/118 (98.31%) | 116/116 (100.00%) | 116/116 (100.00%) | 110/118 (93.22%) | 110/110 (100.00%) | — |
| `workspaces.updateUserStatus` | 12 | 10/12 (83.33%) | 10/10 (100.00%) | 10/10 (100.00%) | 7/12 (58.33%) | 7/7 (100.00%) | — |

</details>

## Delayed visibility

The visibility trial compares each simulated read at dispatch and at receipt using [capture 1](../spec/evidence/cassettes/elevation/testkit-timing-read-after-write-20261214045524081.json), [capture 2](../spec/evidence/cassettes/elevation/testkit-timing-read-after-write-20261214082619079.json), [capture 3](../spec/evidence/cassettes/elevation/testkit-timing-read-after-write-20261214090046077.json). The table counts the reads where one of the two agreed with the recording. The owner read every entry. In the four-role run, each writer has its own calibration series.

| Resource and writer | Creates | Reads | Live misses | First successful reply after POST | Default | Calibrated upper bound |
|---|---:|---:|---:|---:|---:|---:|
| clients | 24 | 24 | 0 | 86–184 ms | 24/24 (100.00%) | 19/24 (79.17%) |
| projects | 24 | 24 | 0 | 101–171 ms | 24/24 (100.00%) | 21/24 (87.50%) |
| tags | 24 | 24 | 0 | 121–187 ms | 24/24 (100.00%) | 20/24 (83.33%) |
| tasks | 24 | 24 | 0 | 120–183 ms | 24/24 (100.00%) | 17/21 (80.95%) |
| timeEntries (original owner run) | 24 | 24 | 0 | 73–151 ms | 24/24 (100.00%) | 19/24 (79.17%) |
| timeEntries / member | 20 | 22 | 2 | 83–720 ms | 20/22 (90.91%) | 22/22 (100.00%) |
| timeEntries / owner | 20 | 20 | 0 | 81–336 ms | 20/20 (100.00%) | 20/20 (100.00%) |
| timeEntries / project_manager | 20 | 20 | 0 | 81–216 ms | 20/20 (100.00%) | 20/20 (100.00%) |
| timeEntries / team_manager | 20 | 20 | 0 | 79–163 ms | 20/20 (100.00%) | 20/20 (100.00%) |

The last missed GET's dispatch gives a lower bound of elapsed time since POST receipt. A first-attempt success has a zero lower bound. The upper bounds include client pacing and network time. Each recording starts a fresh emulator at the first delay of each series, so its synthetic misses do not estimate how often the live service misses.

The separate [NEW_TAG delivery](../wrapper/tests/fixtures/webhook-events/new-tag.json) matched **1/1** recorded deliveries. The local receiver checks the header names, event, content type, action URL, token relationship, presence of an idempotency key and the new tag’s fields. It excludes the constructed examples and does not add deliveries to the HTTP denominator.

The [NEW_TIME_ENTRY delivery](../wrapper/tests/fixtures/webhook-events/new-time-entry.json) matched **1/1** recorded deliveries. An add-on receiver checks the header names, event, content type, fields at every depth where both bodies hold a value, and the new entry’s identity.

<!-- emulator-agreement:end -->

Coverage divides comparable rows by **all rows**. Agreement divides exact matches by comparable rows. A dash means there was no comparison. Skipped prerequisites, connection failures and unmodeled requests all remain in the row count. An unknown answer never earns a match.

The historical matrix and training pool measure consistency with known examples. Interrupted training runs remain outside the training pool. Other recordings cover workflows such as sync and planning.

The held-out row includes every validation attempt, including interrupted or superseded runs, setup requests and report-subject verification. A labeled sweep profile tests a new settings combination across the primary run, supplements, manager settings and audit checks. The benchmark rejects held-out files in the emulator's declared evidence, compiled settings comparisons or an answer's source.

A cited row must show the answer that cites it: the same operation and the same HTTP status. An answer without an HTTP status needs a row that shows the same restriction or permission, by the rule of the support score below. A 404, a 429 or a 500 shows neither.

Workspace settings come from an earlier owner read. When the same caller previously read a complete settings response on this profile, the benchmark uses that response for their own requests. Rate visibility can vary by actor. Changing workspace, plan or profile clears all caller overrides.

## The agreement budget

The [budget](../spec/evidence/agreement-budget.json) holds the largest allowed value of each count that can get worse: the mismatches of each metric (`mismatches.http`), the number of disagreement groups (`disagreements`) and the rows of each abstention reason (`omitted.http.actor-not-established`). The counts come from the totals, the disagreement table and the abstention counts of the report above.

- `node scripts/emulator-agreement.mjs --check` fails when a count is above its entry, and names the count. It also fails when an entry is above its count.
- Each entry above zero needs a `reason`: which recorded fact is missing, or where the open work on the emulator is listed. `--check` fails for an entry without one.
- `--write` lowers an entry when its count fell, and keeps the reason until the count is zero. It never raises an entry.
- To accept a rise, edit the entry by hand: raise `allowed`, and check that the `reason` is true for the new rows too. Then run `--write`. A new recording adds rows to the abstention counts, so it needs such an edit for each count it raises.

## Requests without an answer

The emulator answers a request outside its model with a local 501. No recording is the limit there, so the budget does not hold these rows. [agreement-abstained.json](../spec/evidence/agreement-abstained.json) lists them as open work: for each operation, the rows of each metric that `transport-abstained` leaves out. `abstained` in the machine-readable results has an example for each operation. `--check` fails when a count is above its line and prints how many rows are open. `--write` lowers a count and never raises one. The list must become empty.

## Reasons for disagreements

Each line of the disagreement table needs a reason why the recording cannot decide the answer. The files in [agreement-reasons](../spec/evidence/agreement-reasons/) hold the reasons, one file for each domain. A file is an array of entries:

```json
{ "match": { "action": "tags.delete", "metrics": ["http"], "observed": 404, "predicted": 200 },
  "reason": "The next identical request got 200.", "evidence": "spec/evidence/cassettes/elevation/example.json#rows/4" }
```

`match` holds the group's own keys, as `disagreements` in the machine-readable results gives them, without `count` and `example`. `evidence` names one recorded row of that group, where the emulator and the recording differ. The `example` of the group is such a row. `--details <recording>` prints the results of each row of a recording.

`--check` fails for a group without a reason, for a reason that matches no group, for an empty reason and for evidence that is no row of the group. `open.json` lists the groups that nobody has explained yet. `--check` prints how many are open. `--write` removes a line from `open.json` when its group is gone or has a reason, and never adds one. The list must become empty.

## What the scores measure

- **Exact HTTP** compares the predicted status with the recorded number. Historical rows use the role, original profile and named scenario. Workspace probes use settings, role and the recorded pre-request entity facts. For requests without a labeled target, the emulator derives context from the redacted request and earlier verified state. Dated weekly reports always use the request predictor for HTTP because the permission question omits the date range. The permission answer remains separately scored. A conflicting workspace ID, plan or setting on the owner read invalidates the profile until a new consistent read. Omitted response fields cannot supply missing settings.
- Two kinds of decision give the exact HTTP prediction, and the report counts each kind separately. A recorded decision comes first. Where no recorded decision covers the request, the emulator answers the same request from the replayed state with [`decisions: "model"`](../testkit/README.md). An answer of the second kind that equals the recorded status counts only when another recorded row shows that status to that role, or to the owner for an admin. The row can come from a training, historical, interrupted or measured recording, never from a held-out one. Without such a row, the answer is not scored. An answer that differs from the recorded status always counts as a disagreement, because the compared row disproves it. A request that the emulator was not asked, for example the first workspace read, or did not answer has no prediction, even when all recordings of the operation show one status.
- **Support or restriction** measures whether the operation was accepted. A 2xx reply counts as accepted except for attempts and unconfirmed or unverified probes, including reports whose contents could not be confirmed. A 403 counts as restricted. A 400 needs a named entry refusal, and a 401 needs a controlled audit-log denial. Other failures remain unclassified. A successful list request alone says nothing about which rows were visible.
- **Numeric error code** compares the application code where both sides provided one. A matching status can still have the wrong code.
- **In-memory fetch** sends the projected request through a fresh emulator when the actor's identity is established. It measures exact HTTP again through the public transport. The emulator answers from a recorded decision, or else from its behaviour model. A local 501 for an unmodeled request and other synthetic replies are abstentions.
- **Response fields** compares the [fixed field sets](../scripts/emulator-agreement-recordings.mjs) retained on successful creates, duplicates, updates and bulk entry deletions. All comparable fields on a write must match. These include archive and visibility flags, creator membership, group members, private report audiences, task status, billing flags, entry links, custom field references, duration and interval boundaries. Updates must identify the same target. Lists and bulk replies match existing IDs one to one, regardless of order. Timestamps on writes compare by instant. Redacted placeholders and newly generated IDs are excluded. The recorder keeps a fixed vocabulary of keys. Where the gate compares a whole item, it first reduces the emulator's reply by the same vocabulary, with [the projection](../scripts/twin/projection.mjs) of the twin's measured score. A key that the recorder never keeps is so no difference. A wrong value, a missing key and an additional key of the vocabulary still are.
- For [draft assignments](./testkit.md#unpublished-assignments), compare retained links, hours, dates, publication, repetition and billability. A short list counts as a mismatch even when the HTTP status is correct. The [first read after a draft creation](../spec/evidence/cassettes/elevation/capabilities-sweep-kiosk-on-domains-20261214091821609.json) at zero-based row 640 returned an empty list. Missing notes or recurrence options prevent replay of the original write. The next request can still use the draft state from the recording.
- For `projects.get` and `tasks.get`, compare the returned ID and duration. Check projects created earlier in the recording and tasks created on those projects. A previous read of an unrelated project cannot establish its full time history. A hidden duration (`null`) has to match. Masked and missing durations provide no comparison. The operation table reports these checks under response fields.
- In the [public task controls](../spec/evidence/cassettes/elevation/capabilities-entities-public-active-20261213050304140.json), rows 11, 13 and 15 create, list and read the same untimed task. The list shows `null` while the other two responses show `PT0S`. Replay preserves the known total across that list read. These controls do not establish how quickly a task total changes after logging time.
- For [expense categories](./testkit.md#expense-categories), check the name, workspace and archive flag, plus existing IDs after a change. When a recording retains the list, compare the count, IDs and category fields. A count without the list cannot establish which categories were present.
- For [expenses](./testkit.md#expenses), the recorder omits notes and file contents. The transport skips multipart creates and updates. The permission and HTTP comparisons still use the retained facts when possible. A successful create can establish a category and quantity for later requests. For a receipt, the recorder keeps only the name of the file, and the replay needs no more. Individual GETs compare retained IDs, date, billing flag, lock state and links. A missing field contributes no agreement.
- For draft invoices, many recorded replies leave out the list of items. The replay keeps the lines from the creation of the invoice and each item write after it. The lines of any other invoice stay unknown.
- For personal time-entry templates, the replay follows each template from its creation to its deletion. After an empty list without a filter it knows every template of that caller. Without such a list, a request for a template that no earlier row shows is not sent to the emulator, because a missing record there means that the template does not exist.
- For [member profiles](./testkit.md#custom-field-workflows), only an earlier successful field write for the same user and definition can initialize a value. Compare retained field IDs, user IDs and values. Masked names are excluded.
- Project membership and template edits use the [verified fresh-project shape](./testkit.md#empty-groups-and-private-reports). A masked client ID never establishes a missing client. Only a preceding client-free create in the same recording can supply that fact. A [membership PATCH](../spec/evidence/cassettes/elevation/capabilities-sweep-round-up-core-20261214084419020.json) returned 500 where the emulator expected 200. That counts as an HTTP and transport miss. A 500 cannot identify the role decision.
- For [calendar controls](./testkit.md#empty-groups-and-private-reports), compare the retained group, enabled flags, dates, archive status, assignments and balance count where present. The policy request recorder omitted the color sent by the live probe. Those creates and updates can still have permission results but cannot be sent through the transport from the recording alone.
- For [custom fields](./testkit.md#custom-field-workflows), the comparison includes the saved type, entity, name, requirement, edit restriction and status. It checks existing IDs on updates and project removals. Nonempty lists must contain the same IDs and retained definitions. A different list length counts as a disagreement. Two empty lists contribute no field comparison.
- Where the model includes [one-minute report controls](./testkit.md#one-minute-time-reports) or [computed detailed](../testkit/README.md#detailed-reports) and [summary reports](../testkit/README.md#summary-reports), the response metric also checks the complete retained totals, details, nested groups, daily values and visibility of monetary fields. It checks `Last-Page` when recorded. Only earlier workspace and roster reads can establish the single USD currency, active users and role assignments. Without the single USD currency, the HTTP status still counts, but the amounts do not. A report without a users filter needs only an established, active caller. Each comparable report counts once, regardless of its number of fields.

## Evidence limits

Each recording starts with an empty history. The first workspace read establishes the plan and settings for later calls. Prior successful reads and writes supply local targets, including the owner identified by the roster and the users identified by their own entries. One API key belongs to one user for a whole recording, so a later row can also name the caller of an earlier row. No row names its own caller. A stale list cannot restore a deleted record. When the recorder masks an empty timer description as `Example`, a matching earlier POST with a confirmed omission preserves the blank. The model receives no current response, expected status, outcome annotation or source pointer. Each fetch starts from the preceding recorded state. This measures one request at a time and cannot guarantee a full workflow.

The benchmark checks each established caller against any earlier roster entry. A user filter or manager lookup that omits roles can preserve an earlier verified assignment. Missing roles alone never establish membership. When a manager's grant concerns another user, the benchmark binds it to the target in the request or a previously confirmed record.

Field setup controls use only verified training files that supply SDK evidence. Additional owner operations require the exact earlier trial settings, field state and request shape. A conflicting HTTP outcome or field definition vetoes that control for the profile. In one profile, a project list omitted a newly assigned field. The subsequent read with an explicit `VISIBLE` filter found it. The benchmark keeps the original miss. The transport abstains when a project manager's assignment list is missing.

The recorder omits dropdown choices and project defaults. The emulator uses the [guarded choice shape](../scripts/live/elevation-entry-field.mjs) and remembers the caller's default after a successful [project patch](../scripts/live/elevation-crud.mjs). A redacted request without the required choices cannot run as a dropdown write. The benchmark never compares the omitted values.

The [completed entry controls](./testkit.md#completed-entries) use only registered training recordings that supply SDK evidence. For a manual POST the build checks the saved user against the preceding roster, verifies the earlier project, task and tag, and retains separate controls for the submitted and stored billing flags. The request predictor can answer a self POST before the caller's ID is known. Fetch still requires an established identity. For an extra owner DELETE the model requires a matching snapshot from that owner's successful earlier read or edit. Another caller's read cannot supply it. A successful edit by any user invalidates the previous snapshot. The benchmark validates both training references and their order. A conflicting outcome disqualifies that extra control. Interrupted and held-out recordings remain comparison inputs only.

For the [Force timer comparison](./testkit.md#force-timer), the client recorded `observed.startOffsetMs` just before sending the POST. Adding it to the requested start reconstructs the local dispatch instant. The benchmark checks it against the run start, the request fields and the control label. Only the current UTC second and exactly 65 seconds earlier qualify. A missing or conflicting measurement leaves the comparison unanswered. The emulator receives the reconstructed clock, with no response timestamp or raw observation. This tests the two recorded starts and cannot establish Clockify's server clock or its tolerance for other offsets.

Computed detailed reports follow the training captures of owner reports: [reports-measures](../spec/evidence/cassettes/elevation/reports-measures-20261213050121455.json), [reports-measures-rounded](../spec/evidence/cassettes/elevation/reports-measures-rounded-20261213091208931.json), the four rounding captures such as [nearest 15](../spec/evidence/cassettes/elevation/reports-rounding-nearest-15-20261213044720622.json), and [reports-verify](../spec/evidence/cassettes/elevation/reports-verify-20261213035909229.json) for the wall-clock range. Those captures filter one user and one or two projects, use the `UTC` and `America/Los_Angeles` zones and page sizes 2, 5 and 50, and hold at most one tag per row. Other zones, sizes and filter lengths use the same rules without a recording of their own. No training capture omits the users filter on a detailed report. The [held-out owner reports](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-e-reports-20261214173229407.json) without one matched the computed rows of up to four users. Recorded `clients` filters appear only in summary reports. The recorder keeps a fixed set of row fields and redacts the totals `_id` and the `clientId` of a client-free project, so the emulator omits them and cannot supply names. No recorded row has an empty or null description; a computed row repeats the entry's description. A computed row has no `timeZone` when its entry has none, as with entries the emulator creates. Computed summary reports use the same rows and the group shapes of reports-measures and reports-verify. [reports-measures-summary-order-readonly](../spec/evidence/cassettes/elevation/reports-measures-summary-order-readonly-20261218002137166.json) shows four projects and four users of a one-currency workspace in descending name order at both levels, and descending ID fits its project level too. A computed summary sorts both levels by name and returns `emulator_unknown` for two groups with one name. The training captures chose their measure with `amountShown`. [reports-measures-amounts-readonly](../spec/evidence/cassettes/elevation/reports-measures-amounts-readonly-20261218002059863.json) also sent `amounts` and kept only totals. Billable seconds appeared only when `EARNED` was requested through either field, `amounts` decided when both were sent, `totals.amounts` listed `EARNED`, `COST` and `PROFIT` in that order, `totalAmount` carried the first requested measure, and `HIDE_AMOUNT` gave `amounts: []` and `totalAmount: 0`. Rows, groups and per-currency amounts under `amounts` are unrecorded, so every request with `amounts` returns `emulator_unknown`. Requests beyond these facts, listed in the [testkit README](../testkit/README.md#detailed-reports), return `emulator_unknown`.

These examples show why a matching HTTP response can still have a field disagreement. Row numbers start at zero.

- In the [duration comparison](../spec/evidence/cassettes/elevation/capabilities-sweep-decimal-duration-domains-20261214075912712.json), rows 18–21 delete the last one-minute entry, delete the tag, archive the project and delete the project. The archive still returns `PT1M`. The next reply returns `PT0S`. The emulator recomputes the total from the saved entries as soon as each deletion succeeds.
- In the [checkbox comparison](../spec/evidence/cassettes/elevation/capabilities-sweep-reference-field-checkbox-20261214005442032.json), row 125 returns an empty field list on a timer. The read at row 126 already includes the field. At rows 374–375 a list still contains the field after deletion. These comparisons count against agreement. Neither sequence establishes a repeatable delay.
- In the [category comparison](../spec/evidence/cassettes/elevation/capabilities-sweep-wide-members-dashboard-20261214065611929.json), row 1189 returns a renamed category. The archive at row 1190 returns the original name for that same ID. The emulator retains the new name. Both the field difference and the first failed deletion count in their respective scores.

The [visibility experiment](../scripts/emulator-agreement-timing.mjs) uses only completed, timestamped runs. Each recording starts two fresh local emulators. The default makes new objects readable immediately. The optional `upper-bound` mode uses the measured time from the POST response to the first successful GET response, including network and polling time. Both receive the same requests. Each GET checks the newly generated ID at dispatch and receipt because the server's lookup could occur anywhere in that interval. The JSON lists both endpoint scores and the number of comparable reads.

Every fresh emulator starts at the first delay in each series. If two recordings measured the same resource, the first creation in each trial gets the same delay. Later captures can disagree with that delay even when all first GETs succeeded. A separate [cycle test](../testkit/test/emulator-measurements.test.mjs) checks that a single emulator eventually uses every recorded delay.

For the original experiment, the owner created and read each record. The separate four-role experiment cycles through 20 entries per writer. The owner always reads. The benchmark assigns four local identities in advance, sends each POST as the corresponding writer and follows the ID generated by that emulator. It never seeds an identity from a recorded POST response. Each writer has a separate `actor-upper-bound` series. The JSON keeps the original `timeEntries` group separate from `timeEntries/owner`, `timeEntries/team_manager`, `timeEntries/project_manager` and `timeEntries/member`. Unavailable actor support leaves those reads unscored.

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
