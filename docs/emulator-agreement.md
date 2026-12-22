# Clockify emulator agreement

The [offline benchmark](../scripts/emulator-agreement.mjs) scores the [testkit emulator](../testkit/README.md) against every row in the [historical role matrix](../spec/evidence/role-access-matrix.json) and every registered [workspace recording](../spec/evidence/live-probe-ledger.json). Each row counts once in each metric. The [machine-readable results](../spec/evidence/emulator-agreement.json) include a line for every recording, per-role counts, reasons for abstention and row pointers for every disagreement. The disagreement table shows a model or fetch status only when it differs from the recorded one.

<!-- emulator-agreement:start -->

| Recording pool | Rows | HTTP coverage | Exact HTTP | Support or restriction | Numeric error code |
|---|---:|---:|---:|---:|---:|
| Historical role matrix | 1,211 | 1,127/1,211 (93.06%) | 1,125/1,127 (99.82%) | 1,125/1,125 (100.00%) | 367/367 (100.00%) |
| Training pool | 115,325 | 104,812/115,325 (90.88%) | 104,771/104,812 (99.96%) | 104,456/104,468 (99.99%) | 20,624/20,624 (100.00%) |
| Interrupted training runs | 28,064 | 25,608/28,064 (91.25%) | 25,589/25,608 (99.93%) | 25,549/25,549 (100.00%) | 5,691/5,691 (100.00%) |
| Held-out recordings | 61,984 | 52,500/61,984 (84.70%) | 52,472/52,500 (99.95%) | 51,724/51,728 (99.99%) | 6,687/6,687 (100.00%) |
| Timing experiments | 783 | 780/783 (99.62%) | 778/780 (99.74%) | 778/778 (100.00%) | — |
| Other recordings | 2,068 | 1,004/2,068 (48.55%) | 1,004/1,004 (100.00%) | 1,209/1,209 (100.00%) | — |
| **All rows** | 209,435 | 185,831/209,435 (88.73%) | 185,739/185,831 (99.95%) | 184,841/184,857 (99.99%) | 33,369/33,369 (100.00%) |

Across all rows, the model matched HTTP on **185,739/209,435 (88.69%)**. Support was comparable on 184,857/209,435 (88.26%).

Of 209,401 recorded HTTP replies, 23,570 had no HTTP prediction. A further 34 rows had no reply or a missing prerequisite.

The table includes every unscored HTTP row. It identifies one gap per request. More evidence may still be needed after that gap is filled.

| Missing evidence or response | Rows | Example |
|---|---:|---|
| Request or target outside the model | 9,651 | [Row 3](../spec/evidence/cassettes/elevation/capabilities-approved-20261213051250912.json) |
| Owner deletion without a current owner read or edit of the entry | 6,993 | [Row 15](../spec/evidence/cassettes/elevation/capabilities-baseline-20261213022250935.json) |
| No matching role, settings and target | 4,912 | [Row 44](../spec/evidence/cassettes/elevation/capabilities-access-20261213082625980.json) |
| No earlier workspace read | 1,218 | [Row 0](../spec/evidence/cassettes/elevation/capabilities-access-20261213044014330.json) |
| No established HTTP status | 691 | [Row 179](../spec/evidence/role-access-matrix.json) |
| Historical case without a measured outcome | 56 | [Row 18](../spec/evidence/role-access-matrix.json) |
| Missing prerequisite | 27 | [Row 107](../spec/evidence/role-access-matrix.json) |
| Unmeasured weekly report request | 20 | [Row 106](../spec/evidence/cassettes/elevation/capabilities-spot-check-sweep-checks-20261216010821390.json) |
| Missing or contradictory request facts | 17 | [Row 8](../spec/evidence/cassettes/elevation/capabilities-spot-check-sweep-checks-20261216011029460.json) |
| Weekly report without a verified caller | 12 | [Row 26](../spec/evidence/cassettes/elevation/reports-measures-20261213050121455.json) |
| No HTTP reply | 7 | [Row 28](../spec/evidence/cassettes/elevation/capabilities-hook-rotate-20261213063519676.json) |

Disagreements affected 92 HTTP predictions, 16 support outcomes, 0 numeric codes, 1,557 in-memory fetches and 660 response projections. A row can differ in more than one comparison.

Of the 92 HTTP differences, 16 had a proven retry: the same caller sent the identical request again in the same recording, received a 2xx reply, and no other write reached the object in between. These rows still count as differences above.

| HTTP difference | Rows | Example |
|---|---:|---|
| 400/501 or 404 on an object created earlier in the run | 15 | [Row 4](../spec/evidence/cassettes/elevation/capabilities-sweep-kiosk-on-hooks-20261214094156693.json) |
| Server error, or 404 from a collection | 1 | [Row 90](../spec/evidence/cassettes/elevation/capabilities-sweep-kiosk-on-hooks-20261214094156693.json) |
| No proven retry | 76 | [Row 314](../spec/evidence/role-access-matrix.json) |

Each line groups requests that differed in the same way. The example links to the recording and gives its zero-based row number.

| Action | Rows | Live HTTP | Model HTTP | Fetch HTTP | Differences | Example |
|---|---:|---:|---:|---:|---|---|
| `approvals.resubmitForUser` | 2 | 400 | 403 | — | http | [Row 314](../spec/evidence/role-access-matrix.json) |
| `reports.detailed` | 23 | 200 | 403 | 403 | http, transport | [Row 45](../spec/evidence/cassettes/elevation/capabilities-access-20261213082625980.json) |
| `timeEntries.get` | 1 | 200 | — | 400 | transport | [Row 3](../spec/evidence/cassettes/elevation/capabilities-approved-20261213051250912.json) |
| `invoiceItems.create` | 263 | 200 | — | 400 | transport | [Row 90](../spec/evidence/cassettes/elevation/capabilities-finance-20261213053150397.json) |
| `invoiceItems.create` | 184 | 403 | — | 400 | transport | [Row 104](../spec/evidence/cassettes/elevation/capabilities-finance-20261213053150397.json) |
| `sharedReports.delete` | 1 | 204 | — | 404 | transport | [Row 3](../spec/evidence/cassettes/elevation/capabilities-private-check-20261213054322222.json) |
| `invoices.create` | 529 | 201 | — | 400 | transport | [Row 68](../spec/evidence/cassettes/elevation/capabilities-spot-check-sweep-checks-20261216010821390.json) |
| `invoicePayments.create` | 4 | 403 | — | 400 | transport | [Row 102](../spec/evidence/cassettes/elevation/capabilities-spot-check-sweep-checks-20261216080727443.json) |
| `projects.update` | 36 | 200 | — | — | `duration` | [Row 20](../spec/evidence/cassettes/elevation/capabilities-spot-check-sweep-checks-20261216082405326.json) |
| `invoices.update` | 74 | 200 | — | 400 | transport | [Row 804](../spec/evidence/cassettes/elevation/capabilities-sweep-baseline-20261213213822215.json) |
| `invoices.create` | 182 | 403 | — | 400 | transport | [Row 811](../spec/evidence/cassettes/elevation/capabilities-sweep-baseline-20261213213822215.json) |
| `invoices.update` | 181 | 403 | — | 400 | transport | [Row 818](../spec/evidence/cassettes/elevation/capabilities-sweep-baseline-20261213213822215.json) |
| `projects.get` | 559 | 200 | — | — | `duration` | [Row 83](../spec/evidence/cassettes/elevation/capabilities-sweep-combined-managed-manager-edit-20261216045216439.json) |
| `tags.delete` | 2 | 404 | 200 | 200 | http, transport | [Row 748](../spec/evidence/cassettes/elevation/capabilities-sweep-compact-duration-20261214072344371.json) |
| `expenses.get` | 1 | 400 | 200 | 200 | http, transport | [Row 1236](../spec/evidence/cassettes/elevation/capabilities-sweep-compact-duration-20261214072858001.json) |
| `templateDeprecated.getTemplate` | 1 | 500 | 200 | — | http | [Row 1642](../spec/evidence/cassettes/elevation/capabilities-sweep-full-task-billability-20261214012438751.json) |
| `timeEntries.delete` | 1 | 404 | — | 400 | transport | [Row 516](../spec/evidence/cassettes/elevation/capabilities-sweep-full-task-billability-20261214013304091.json) |
| `timeEntries.updateForUser` | 1 | 404 | 200 | — | http | [Row 701](../spec/evidence/cassettes/elevation/capabilities-sweep-kiosk-on-core-20261214091329148.json) |
| `scheduling.list` | 2 | 200 | — | — | `length` | [Row 640](../spec/evidence/cassettes/elevation/capabilities-sweep-kiosk-on-domains-20261214091821609.json) |
| `projects.get` | 8 | 400 | 200 | 200 | http, transport | [Row 4](../spec/evidence/cassettes/elevation/capabilities-sweep-kiosk-on-hooks-20261214094156693.json) |
| `webhooks.list` | 2 | 404 | 200 | 200 | http, transport | [Row 90](../spec/evidence/cassettes/elevation/capabilities-sweep-kiosk-on-hooks-20261214094156693.json) |
| `clients.delete` | 1 | 400 | 200 | 200 | http, transport | [Row 1321](../spec/evidence/cassettes/elevation/capabilities-sweep-member-projects-off-20261214025524981.json) |
| `expenses.get` | 1 | 404 | 200 | 200 | http, transport | [Row 1246](../spec/evidence/cassettes/elevation/capabilities-sweep-member-rates-on-20261214044552030.json) |
| `timeEntries.create` | 1 | 400 | 201 | 201 | http, transport | [Row 271](../spec/evidence/cassettes/elevation/capabilities-sweep-member-reports-off-20261214034751591.json) |
| `expenseCategories.delete` | 2 | 400 | 204 | 204 | http, transport | [Row 1205](../spec/evidence/cassettes/elevation/capabilities-sweep-member-team-off-20261214043038309.json) |
| `invoiceSettings.update` | 3 | 403 | — | 400 | transport | [Row 25](../spec/evidence/cassettes/elevation/capabilities-sweep-new-actions-invoice-settings-refusals-20261216040200938.json) |
| `invoicePayments.create` | 4 | 201 | — | 400 | transport | [Row 31](../spec/evidence/cassettes/elevation/capabilities-sweep-new-actions-payments-20261216035024394.json) |
| `invoicePayments.delete` | 4 | 200 | — | 400 | transport | [Row 33](../spec/evidence/cassettes/elevation/capabilities-sweep-new-actions-payments-20261216035024394.json) |
| `projects.delete` | 4 | 400 | 200 | 200 | http, transport | [Row 1845](../spec/evidence/cassettes/elevation/capabilities-sweep-private-default-20261213232424529.json) |
| `tasks.create` | 1 | 400 | 201 | 201 | http, transport | [Row 4](../spec/evidence/cassettes/elevation/capabilities-sweep-reference-entries-20261214003500496.json) |
| `projects.update` | 1 | 400 | 200 | 200 | http, transport | [Row 5](../spec/evidence/cassettes/elevation/capabilities-sweep-reference-entries-20261214003500496.json) |
| `timeEntries.create` | 24 | 201 | — | — | `customFieldValues` | [Row 125](../spec/evidence/cassettes/elevation/capabilities-sweep-reference-field-checkbox-20261214005442032.json) |
| `timeEntries.createForUser` | 2 | 201 | — | — | `customFieldValues` | [Row 370](../spec/evidence/cassettes/elevation/capabilities-sweep-reference-field-checkbox-20261214005442032.json) |
| `timeEntries.delete` | 3 | 400 | 204 | 204 | http, transport | [Row 371](../spec/evidence/cassettes/elevation/capabilities-sweep-reference-field-checkbox-20261214005442032.json) |
| `customFields.listForWorkspace` | 2 | 200 | — | — | `length` | [Row 375](../spec/evidence/cassettes/elevation/capabilities-sweep-reference-field-checkbox-20261214005442032.json) |
| `timeEntries.get` | 7 | 400 | 200 | 200 | http, transport | [Row 216](../spec/evidence/cassettes/elevation/capabilities-sweep-reference-field-number-20261214003925224.json) |
| `tags.get` | 1 | 500 | 200 | 200 | http, transport | [Row 263](../spec/evidence/cassettes/elevation/capabilities-sweep-round-up-core-20261214082906271.json) |
| `projects.updateMemberships` | 1 | 500 | 200 | 200 | http, transport | [Row 869](../spec/evidence/cassettes/elevation/capabilities-sweep-round-up-core-20261214084419020.json) |
| `projects.get` | 3 | 404 | 200 | 200 | http, transport | [Row 901](../spec/evidence/cassettes/elevation/capabilities-sweep-round-up-core-20261214084858367.json) |
| `timeOff.submitForUser` | 42 | 403 | — | 400 | transport | [Row 174](../spec/evidence/cassettes/elevation/capabilities-sweep-targeted-admin-pages-project-core8-hooks-20261216062159960.json) |
| `reports.detailed` | 12 | 200 | 403 | 403 | http, support, transport | [Row 152](../spec/evidence/cassettes/elevation/capabilities-sweep-wide-members-dashboard-20261214065611929.json) |
| `expenseCategories.archive` | 1 | 200 | — | — | `name` | [Row 1190](../spec/evidence/cassettes/elevation/capabilities-sweep-wide-members-dashboard-20261214065611929.json) |
| `tasks.updateBillableRate` | 2 | 200 | 403 | — | http, support | [Row 419](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-admin-heldout-b-20261215233045451.json) |
| `tasks.updateCostRate` | 2 | 200 | 403 | — | http, support | [Row 420](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-admin-heldout-b-20261215233045451.json) |
| `projects.setMembers` | 1 | 200 | — | — | `memberships` | [Row 469](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-admin-heldout-e-20261216001645965.json) |
| `tasks.update` | 28 | 200 | — | — | `billable` | [Row 132](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-a-entities-20261214101933105.json) |
| `tasks.get` | 2 | 200 | — | — | `duration` | [Row 494](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-a-entries-20261214102219905.json) |
| `timeEntries.get` | 3 | 404 | 200 | 200 | http, transport | [Row 17](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-a-entries-20261214102927930.json) |
| `tasks.get` | 2 | 400 | 200 | 200 | http, transport | [Row 297](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-a-entries-20261214103200666.json) |
| `tags.update` | 1 | 400 | 200 | 200 | http, transport | [Row 472](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-b-entities-20261214114554526.json) |
| `timeOffPolicies.get` | 1 | 404 | 200 | 200 | http, transport | [Row 165](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-c-administration-20261214130050577.json) |
| `timeEntries.update` | 1 | 400 | 200 | 200 | http, transport | [Row 444](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-c-entries-20261214133204774.json) |
| `tasks.update` | 1 | 200 | — | — | `duration` | [Row 589](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-c-entries-20261214134131614.json) |
| `clients.update` | 2 | 400 | 200 | 200 | http, transport | [Row 515](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-d-entities-20261214154159073.json) |
| `timeEntries.duplicate` | 1 | 201 | — | — | `description`, `tagIds` | [Row 483](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-d-entries-20261214155411108.json) |
| `customFields.listForProject` | 1 | 200 | — | — | `length` | [Row 208](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-d-fields-20261214150735917.json) |

| In-memory fetch | HTTP coverage | Exact HTTP | Response fields |
|---|---:|---:|---:|
| Historical role matrix | 0/1,211 (0.00%) | — | — |
| Training pool | 92,981/115,325 (80.63%) | 91,904/92,981 (98.84%) | 38,061/38,080 (99.95%) |
| Interrupted training runs | 23,503/28,064 (83.75%) | 23,242/23,503 (98.89%) | 10,050/10,063 (99.87%) |
| Held-out recordings | 46,674/61,984 (75.30%) | 46,464/46,674 (99.55%) | 16,732/17,357 (96.40%) |
| Timing experiments | 732/783 (93.49%) | 730/732 (99.73%) | 274/274 (100.00%) |
| Other recordings | 897/2,068 (43.38%) | 890/897 (99.22%) | 264/267 (98.88%) |
| **All rows** | 164,787/209,435 (78.68%) | 163,230/164,787 (99.06%) | 65,381/66,041 (99.00%) |

The response comparisons above include these report checks. Weekly reports come from the one-minute controls. Summary and detailed reports also include reports computed from local entries.

| Report response fields | Summary | Detailed | Weekly |
|---|---:|---:|---:|
| Training pool | 1,221/1,221 (100.00%) | 1,232/1,232 (100.00%) | 1,193/1,193 (100.00%) |
| Interrupted training runs | 560/560 (100.00%) | 560/560 (100.00%) | 560/560 (100.00%) |
| Held-out recordings | 521/521 (100.00%) | 579/579 (100.00%) | 432/432 (100.00%) |

| Validation profile | Files | Rows | HTTP coverage | Exact HTTP | Support or restriction |
|---|---:|---:|---:|---:|---:|
| holdout-a | 32 | 10057 | 8,879/10,057 (88.29%) | 8,872/8,879 (99.92%) | 8,681/8,681 (100.00%) |
| holdout-b | 30 | 9443 | 8,203/9,443 (86.87%) | 8,200/8,203 (99.96%) | 7,981/7,981 (100.00%) |
| holdout-c | 32 | 10001 | 8,613/10,001 (86.12%) | 8,607/8,613 (99.93%) | 8,547/8,547 (100.00%) |
| holdout-d | 37 | 10889 | 9,523/10,889 (87.46%) | 9,518/9,523 (99.95%) | 9,369/9,369 (100.00%) |
| holdout-e | 25 | 8842 | 7,788/8,842 (88.08%) | 7,788/7,788 (100.00%) | 7,633/7,633 (100.00%) |

<details>
<summary>Agreement by SDK operation (170 recorded)</summary>

Coverage counts predictions against every recorded attempt for that operation. Agreement counts matches among comparable results. A dash means there was no comparison.

| Operation | Rows | HTTP coverage | Exact HTTP | Support or restriction | Fetch coverage | Exact fetch HTTP | Response fields |
|---|---:|---:|---:|---:|---:|---:|---:|
| `approvals.list` | 1,183 | 1,182/1,183 (99.92%) | 1,182/1,182 (100.00%) | 1,183/1,183 (100.00%) | 440/1,183 (37.19%) | 440/440 (100.00%) | — |
| `approvals.resubmit` | 12 | 8/12 (66.67%) | 8/8 (100.00%) | 8/8 (100.00%) | 0/12 (0.00%) | — | — |
| `approvals.resubmitForUser` | 8 | 6/8 (75.00%) | 4/6 (66.67%) | 4/4 (100.00%) | 0/8 (0.00%) | — | — |
| `approvals.submit` | 7 | 7/7 (100.00%) | 7/7 (100.00%) | 7/7 (100.00%) | 0/7 (0.00%) | — | — |
| `approvals.submitForUser` | 4 | 4/4 (100.00%) | 4/4 (100.00%) | 4/4 (100.00%) | 0/4 (0.00%) | — | — |
| `approvals.submitForUserWithType` | 4 | 4/4 (100.00%) | 4/4 (100.00%) | 4/4 (100.00%) | 0/4 (0.00%) | — | — |
| `approvals.submitWithType` | 4 | 4/4 (100.00%) | 4/4 (100.00%) | 4/4 (100.00%) | 0/4 (0.00%) | — | — |
| `approvals.updateStatus` | 26 | 24/26 (92.31%) | 24/24 (100.00%) | 24/24 (100.00%) | 0/26 (0.00%) | — | — |
| `auditLogReport.search` | 25 | 0/25 (0.00%) | — | 20/20 (100.00%) | 0/25 (0.00%) | — | — |
| `balanceAssignment.createBalanceAssignment` | 19 | 8/19 (42.11%) | 8/8 (100.00%) | 11/11 (100.00%) | 0/19 (0.00%) | — | — |
| `balanceAssignment.deleteBalanceAssignment` | 17 | 8/17 (47.06%) | 8/8 (100.00%) | 14/14 (100.00%) | 0/17 (0.00%) | — | — |
| `balanceAssignment.getBalanceAssignmentsForUserAndPolicy` | 543 | 520/543 (95.76%) | 520/520 (100.00%) | 522/522 (100.00%) | 505/543 (93.00%) | 505/505 (100.00%) | 391/391 (100.00%) |
| `balanceAssignment.updateBalanceAssignment` | 11 | 8/11 (72.73%) | 8/8 (100.00%) | 11/11 (100.00%) | 0/11 (0.00%) | — | — |
| `balances.getForUser` | 602 | 596/602 (99.00%) | 596/596 (100.00%) | 598/598 (100.00%) | 142/602 (23.59%) | 142/142 (100.00%) | — |
| `balances.listForPolicy` | 275 | 260/275 (94.55%) | 260/260 (100.00%) | 260/260 (100.00%) | 249/275 (90.55%) | 249/249 (100.00%) | 74/74 (100.00%) |
| `balances.update` | 13 | 8/13 (61.54%) | 8/8 (100.00%) | 8/8 (100.00%) | 0/13 (0.00%) | — | — |
| `clients.create` | 831 | 772/831 (92.90%) | 772/772 (100.00%) | 816/816 (100.00%) | 765/831 (92.06%) | 765/765 (100.00%) | 749/749 (100.00%) |
| `clients.delete` | 1,075 | 1,072/1,075 (99.72%) | 1,071/1,072 (99.91%) | 1,061/1,061 (100.00%) | 1,060/1,075 (98.60%) | 1,059/1,060 (99.91%) | — |
| `clients.get` | 806 | 800/806 (99.26%) | 800/800 (100.00%) | 800/800 (100.00%) | 773/806 (95.91%) | 773/773 (100.00%) | — |
| `clients.list` | 945 | 923/945 (97.67%) | 923/923 (100.00%) | 923/923 (100.00%) | 842/945 (89.10%) | 842/842 (100.00%) | — |
| `clients.update` | 1,171 | 1,166/1,171 (99.57%) | 1,164/1,166 (99.83%) | 1,166/1,166 (100.00%) | 1,153/1,171 (98.46%) | 1,151/1,153 (99.83%) | 897/897 (100.00%) |
| `customFields.createForWorkspace` | 1,307 | 1,180/1,307 (90.28%) | 1,180/1,180 (100.00%) | 1,179/1,179 (100.00%) | 1,180/1,307 (90.28%) | 1,180/1,180 (100.00%) | 1,016/1,016 (100.00%) |
| `customFields.deleteForWorkspace` | 1,307 | 1,151/1,307 (88.06%) | 1,151/1,151 (100.00%) | 1,150/1,150 (100.00%) | 1,147/1,307 (87.76%) | 1,147/1,147 (100.00%) | — |
| `customFields.listForProject` | 2,746 | 1,930/2,746 (70.28%) | 1,930/1,930 (100.00%) | 1,926/1,926 (100.00%) | 1,776/2,746 (64.68%) | 1,776/1,776 (100.00%) | 1,098/1,099 (99.91%) |
| `customFields.listForWorkspace` | 6,788 | 6,777/6,788 (99.84%) | 6,777/6,777 (100.00%) | 6,777/6,777 (100.00%) | 6,566/6,788 (96.73%) | 6,566/6,566 (100.00%) | 5,101/5,103 (99.96%) |
| `customFields.removeFromProject` | 769 | 683/769 (88.82%) | 683/683 (100.00%) | 615/615 (100.00%) | 513/769 (66.71%) | 513/513 (100.00%) | 79/79 (100.00%) |
| `customFields.updateForProject` | 1,123 | 1,065/1,123 (94.84%) | 1,065/1,065 (100.00%) | 1,067/1,067 (100.00%) | 958/1,123 (85.31%) | 958/958 (100.00%) | 726/726 (100.00%) |
| `customFields.updateForWorkspace` | 353 | 244/353 (69.12%) | 244/244 (100.00%) | 244/244 (100.00%) | 244/353 (69.12%) | 244/244 (100.00%) | 80/80 (100.00%) |
| `entityChangesExperimental.listCreated` | 895 | 891/895 (99.55%) | 891/891 (100.00%) | 895/895 (100.00%) | 548/895 (61.23%) | 548/548 (100.00%) | — |
| `entityChangesExperimental.listDeleted` | 900 | 892/900 (99.11%) | 892/892 (100.00%) | 899/899 (100.00%) | 548/900 (60.89%) | 548/548 (100.00%) | — |
| `entityChangesExperimental.listUpdated` | 900 | 895/900 (99.44%) | 895/895 (100.00%) | 900/900 (100.00%) | 548/900 (60.89%) | 548/548 (100.00%) | — |
| `expenseCategories.archive` | 637 | 633/637 (99.37%) | 633/633 (100.00%) | 633/633 (100.00%) | 627/637 (98.43%) | 627/627 (100.00%) | 433/434 (99.77%) |
| `expenseCategories.create` | 637 | 633/637 (99.37%) | 633/633 (100.00%) | 633/633 (100.00%) | 633/637 (99.37%) | 633/633 (100.00%) | 440/440 (100.00%) |
| `expenseCategories.delete` | 643 | 635/643 (98.76%) | 633/635 (99.69%) | 637/637 (100.00%) | 628/643 (97.67%) | 626/628 (99.68%) | — |
| `expenseCategories.list` | 408 | 408/408 (100.00%) | 408/408 (100.00%) | 408/408 (100.00%) | 361/408 (88.48%) | 361/361 (100.00%) | 20/20 (100.00%) |
| `expenseCategories.update` | 273 | 273/273 (100.00%) | 273/273 (100.00%) | 273/273 (100.00%) | 269/273 (98.53%) | 269/269 (100.00%) | 76/76 (100.00%) |
| `expenseReport.generateDetailedReportV1` | 294 | 290/294 (98.64%) | 290/290 (100.00%) | 290/290 (100.00%) | 0/294 (0.00%) | — | — |
| `expenses.create` | 1,083 | 1,000/1,083 (92.34%) | 1,000/1,000 (100.00%) | 1,004/1,004 (100.00%) | 0/1,083 (0.00%) | — | — |
| `expenses.delete` | 884 | 792/884 (89.59%) | 792/792 (100.00%) | 792/792 (100.00%) | 776/884 (87.78%) | 776/776 (100.00%) | — |
| `expenses.downloadReceipt` | 258 | 251/258 (97.29%) | 251/251 (100.00%) | 247/247 (100.00%) | 126/258 (48.84%) | 126/126 (100.00%) | — |
| `expenses.get` | 1,085 | 983/1,085 (90.60%) | 981/983 (99.80%) | 981/981 (100.00%) | 973/1,085 (89.68%) | 971/973 (99.79%) | 945/945 (100.00%) |
| `expenses.list` | 694 | 655/694 (94.38%) | 655/655 (100.00%) | 655/655 (100.00%) | 479/694 (69.02%) | 479/479 (100.00%) | — |
| `expenses.update` | 575 | 565/575 (98.26%) | 565/565 (100.00%) | 567/567 (100.00%) | 0/575 (0.00%) | — | — |
| `holidays.create` | 689 | 604/689 (87.66%) | 604/604 (100.00%) | 605/605 (100.00%) | 604/689 (87.66%) | 604/604 (100.00%) | 247/247 (100.00%) |
| `holidays.delete` | 426 | 419/426 (98.36%) | 419/419 (100.00%) | 418/418 (100.00%) | 419/426 (98.36%) | 419/419 (100.00%) | 246/246 (100.00%) |
| `holidays.list` | 2,339 | 2,339/2,339 (100.00%) | 2,339/2,339 (100.00%) | 2,338/2,338 (100.00%) | 2,319/2,339 (99.14%) | 2,319/2,319 (100.00%) | — |
| `holidays.listInPeriod` | 648 | 638/648 (98.46%) | 638/638 (100.00%) | 638/638 (100.00%) | 0/648 (0.00%) | — | — |
| `holidays.update` | 252 | 246/252 (97.62%) | 246/246 (100.00%) | 245/245 (100.00%) | 246/252 (97.62%) | 246/246 (100.00%) | 73/73 (100.00%) |
| `invoiceItems.create` | 451 | 263/451 (58.31%) | 263/263 (100.00%) | 263/263 (100.00%) | 447/451 (99.11%) | 0/447 (0.00%) | — |
| `invoiceItems.delete` | 445 | 259/445 (58.20%) | 259/259 (100.00%) | 262/262 (100.00%) | 444/445 (99.78%) | 444/444 (100.00%) | — |
| `invoiceItems.import` | 249 | 249/249 (100.00%) | 249/249 (100.00%) | 248/248 (100.00%) | 249/249 (100.00%) | 249/249 (100.00%) | — |
| `invoicePayments.create` | 9 | 5/9 (55.56%) | 5/5 (100.00%) | 6/6 (100.00%) | 8/9 (88.89%) | 0/8 (0.00%) | — |
| `invoicePayments.delete` | 8 | 5/8 (62.50%) | 5/5 (100.00%) | 5/5 (100.00%) | 7/8 (87.50%) | 3/7 (42.86%) | — |
| `invoicePayments.list` | 1,095 | 710/1,095 (64.84%) | 710/710 (100.00%) | 714/714 (100.00%) | 1,075/1,095 (98.17%) | 1,075/1,075 (100.00%) | 881/881 (100.00%) |
| `invoiceSettings.get` | 295 | 292/295 (98.98%) | 292/292 (100.00%) | 295/295 (100.00%) | 295/295 (100.00%) | 295/295 (100.00%) | — |
| `invoiceSettings.update` | 3 | 3/3 (100.00%) | 3/3 (100.00%) | 3/3 (100.00%) | 3/3 (100.00%) | 0/3 (0.00%) | — |
| `invoices.create` | 727 | 264/727 (36.31%) | 264/264 (100.00%) | 264/264 (100.00%) | 711/727 (97.80%) | 0/711 (0.00%) | — |
| `invoices.delete` | 798 | 540/798 (67.67%) | 540/540 (100.00%) | 541/541 (100.00%) | 784/798 (98.25%) | 784/784 (100.00%) | — |
| `invoices.duplicate` | 260 | 260/260 (100.00%) | 260/260 (100.00%) | 260/260 (100.00%) | 184/260 (70.77%) | 184/184 (100.00%) | — |
| `invoices.export` | 259 | 259/259 (100.00%) | 259/259 (100.00%) | 259/259 (100.00%) | 259/259 (100.00%) | 259/259 (100.00%) | — |
| `invoices.filter` | 611 | 597/611 (97.71%) | 597/597 (100.00%) | 597/597 (100.00%) | 589/611 (96.40%) | 589/589 (100.00%) | 302/302 (100.00%) |
| `invoices.get` | 2,362 | 712/2,362 (30.14%) | 712/712 (100.00%) | 714/714 (100.00%) | 1,196/2,362 (50.64%) | 1,196/1,196 (100.00%) | 1,013/1,013 (100.00%) |
| `invoices.list` | 316 | 294/316 (93.04%) | 294/294 (100.00%) | 294/294 (100.00%) | 292/316 (92.41%) | 292/292 (100.00%) | — |
| `invoices.update` | 260 | 260/260 (100.00%) | 260/260 (100.00%) | 260/260 (100.00%) | 255/260 (98.08%) | 0/255 (0.00%) | — |
| `invoices.updateStatus` | 251 | 250/251 (99.60%) | 250/250 (100.00%) | 249/249 (100.00%) | 245/251 (97.61%) | 245/245 (100.00%) | — |
| `memberProfiles.get` | 2,669 | 2,669/2,669 (100.00%) | 2,669/2,669 (100.00%) | 2,669/2,669 (100.00%) | 2,652/2,669 (99.36%) | 2,652/2,652 (100.00%) | 1,989/1,989 (100.00%) |
| `memberProfiles.update` | 505 | 504/505 (99.80%) | 504/504 (100.00%) | 505/505 (100.00%) | 478/505 (94.65%) | 478/478 (100.00%) | 130/130 (100.00%) |
| `projects.create` | 3,571 | 3,071/3,571 (86.00%) | 3,071/3,071 (100.00%) | 3,335/3,335 (100.00%) | 3,061/3,571 (85.72%) | 3,061/3,061 (100.00%) | 3,046/3,046 (100.00%) |
| `projects.createFromTemplate` | 279 | 255/279 (91.40%) | 255/255 (100.00%) | 255/255 (100.00%) | 0/279 (0.00%) | — | — |
| `projects.delete` | 4,117 | 3,943/4,117 (95.77%) | 3,939/3,943 (99.90%) | 3,922/3,922 (100.00%) | 3,813/4,117 (92.62%) | 3,809/3,813 (99.90%) | — |
| `projects.get` | 9,446 | 9,364/9,446 (99.13%) | 9,353/9,364 (99.88%) | 9,355/9,355 (100.00%) | 9,156/9,446 (96.93%) | 9,145/9,156 (99.88%) | 8,216/8,775 (93.63%) |
| `projects.list` | 2,259 | 2,231/2,259 (98.76%) | 2,231/2,231 (100.00%) | 2,231/2,231 (100.00%) | 1,875/2,259 (83.00%) | 1,875/1,875 (100.00%) | — |
| `projects.setMembers` | 283 | 276/283 (97.53%) | 276/276 (100.00%) | 275/275 (100.00%) | 207/283 (73.14%) | 207/207 (100.00%) | 81/82 (98.78%) |
| `projects.update` | 4,236 | 4,124/4,236 (97.36%) | 4,123/4,124 (99.98%) | 4,125/4,125 (100.00%) | 3,975/4,236 (93.84%) | 3,974/3,975 (99.97%) | 3,751/3,787 (99.05%) |
| `projects.updateEstimate` | 407 | 400/407 (98.28%) | 400/400 (100.00%) | 400/400 (100.00%) | 181/407 (44.47%) | 181/181 (100.00%) | — |
| `projects.updateMemberships` | 272 | 265/272 (97.43%) | 264/265 (99.62%) | 264/264 (100.00%) | 205/272 (75.37%) | 204/205 (99.51%) | 80/80 (100.00%) |
| `projects.updateTemplate` | 618 | 575/618 (93.04%) | 575/575 (100.00%) | 575/575 (100.00%) | 503/618 (81.39%) | 503/503 (100.00%) | 496/496 (100.00%) |
| `projects.updateUserCostRate` | 301 | 291/301 (96.68%) | 291/291 (100.00%) | 294/294 (100.00%) | 137/301 (45.51%) | 137/137 (100.00%) | — |
| `projects.updateUserHourlyRate` | 299 | 291/299 (97.32%) | 291/291 (100.00%) | 292/292 (100.00%) | 136/299 (45.48%) | 136/136 (100.00%) | — |
| `reports.attendance` | 324 | 318/324 (98.15%) | 318/318 (100.00%) | 318/318 (100.00%) | 3/324 (0.93%) | 3/3 (100.00%) | — |
| `reports.detailed` | 5,456 | 5,429/5,456 (99.51%) | 5,394/5,429 (99.36%) | 5,337/5,349 (99.78%) | 5,121/5,456 (93.86%) | 5,086/5,121 (99.32%) | 2,371/2,371 (100.00%) |
| `reports.summary` | 5,307 | 5,202/5,307 (98.02%) | 5,202/5,202 (100.00%) | 5,148/5,148 (100.00%) | 4,997/5,307 (94.16%) | 4,997/4,997 (100.00%) | 2,302/2,302 (100.00%) |
| `reports.weekly` | 5,262 | 5,144/5,262 (97.76%) | 5,144/5,144 (100.00%) | 5,104/5,104 (100.00%) | 4,863/5,262 (92.42%) | 4,863/4,863 (100.00%) | 2,185/2,185 (100.00%) |
| `scheduling.changeRecurringPeriod` | 231 | 223/231 (96.54%) | 223/223 (100.00%) | 222/222 (100.00%) | 0/231 (0.00%) | — | — |
| `scheduling.copy` | 233 | 223/233 (95.71%) | 223/223 (100.00%) | 224/224 (100.00%) | 0/233 (0.00%) | — | — |
| `scheduling.createRecurring` | 430 | 224/430 (52.09%) | 224/224 (100.00%) | 222/222 (100.00%) | 0/430 (0.00%) | — | — |
| `scheduling.deleteRecurring` | 501 | 221/501 (44.11%) | 221/221 (100.00%) | 223/223 (100.00%) | 0/501 (0.00%) | — | — |
| `scheduling.getUserCapacity` | 643 | 641/643 (99.69%) | 641/641 (100.00%) | 641/641 (100.00%) | 171/643 (26.59%) | 171/171 (100.00%) | — |
| `scheduling.getUsersCapacityFiltered` | 304 | 302/304 (99.34%) | 302/302 (100.00%) | 302/302 (100.00%) | 8/304 (2.63%) | 8/8 (100.00%) | — |
| `scheduling.list` | 2,665 | 2,654/2,665 (99.59%) | 2,654/2,654 (100.00%) | 2,656/2,656 (100.00%) | 2,626/2,665 (98.54%) | 2,626/2,626 (100.00%) | 2,327/2,329 (99.91%) |
| `scheduling.listOnProject` | 941 | 907/941 (96.39%) | 907/907 (100.00%) | 911/911 (100.00%) | 686/941 (72.90%) | 686/686 (100.00%) | — |
| `scheduling.listPerProject` | 305 | 302/305 (99.02%) | 302/302 (100.00%) | 303/303 (100.00%) | 144/305 (47.21%) | 144/144 (100.00%) | — |
| `scheduling.publish` | 223 | 220/223 (98.65%) | 220/220 (100.00%) | 221/221 (100.00%) | 0/223 (0.00%) | — | — |
| `scheduling.updateRecurring` | 234 | 221/234 (94.44%) | 221/221 (100.00%) | 221/221 (100.00%) | 0/234 (0.00%) | — | — |
| `schedulingDeprecated.getProjectTotals` | 304 | 302/304 (99.34%) | 302/302 (100.00%) | 304/304 (100.00%) | 144/304 (47.37%) | 144/144 (100.00%) | — |
| `sharedReports.create` | 421 | 419/421 (99.52%) | 419/419 (100.00%) | 418/418 (100.00%) | 415/421 (98.57%) | 415/415 (100.00%) | 248/248 (100.00%) |
| `sharedReports.delete` | 420 | 414/420 (98.57%) | 414/414 (100.00%) | 414/414 (100.00%) | 414/420 (98.57%) | 413/414 (99.76%) | — |
| `sharedReports.list` | 1,810 | 1,810/1,810 (100.00%) | 1,810/1,810 (100.00%) | 1,808/1,808 (100.00%) | 1,790/1,810 (98.90%) | 1,790/1,790 (100.00%) | — |
| `sharedReports.update` | 251 | 250/251 (99.60%) | 250/250 (100.00%) | 251/251 (100.00%) | 246/251 (98.01%) | 246/246 (100.00%) | 79/79 (100.00%) |
| `sharedReports.view` | 4 | 1/4 (25.00%) | 1/1 (100.00%) | 1/1 (100.00%) | 0/4 (0.00%) | — | — |
| `tags.create` | 1,236 | 1,198/1,236 (96.93%) | 1,198/1,198 (100.00%) | 1,214/1,214 (100.00%) | 1,182/1,236 (95.63%) | 1,182/1,182 (100.00%) | 1,173/1,173 (100.00%) |
| `tags.delete` | 1,474 | 1,454/1,474 (98.64%) | 1,452/1,454 (99.86%) | 1,452/1,452 (100.00%) | 1,435/1,474 (97.35%) | 1,433/1,435 (99.86%) | — |
| `tags.get` | 549 | 543/549 (98.91%) | 542/543 (99.82%) | 542/542 (100.00%) | 531/549 (96.72%) | 530/531 (99.81%) | — |
| `tags.list` | 777 | 755/777 (97.17%) | 755/755 (100.00%) | 755/755 (100.00%) | 674/777 (86.74%) | 674/674 (100.00%) | — |
| `tags.update` | 392 | 391/392 (99.74%) | 390/391 (99.74%) | 391/391 (100.00%) | 387/392 (98.72%) | 386/387 (99.74%) | 136/136 (100.00%) |
| `tasks.create` | 1,721 | 1,485/1,721 (86.29%) | 1,484/1,485 (99.93%) | 1,590/1,590 (100.00%) | 1,352/1,721 (78.56%) | 1,351/1,352 (99.93%) | 1,313/1,313 (100.00%) |
| `tasks.delete` | 582 | 573/582 (98.45%) | 573/573 (100.00%) | 533/533 (100.00%) | 429/582 (73.71%) | 429/429 (100.00%) | — |
| `tasks.get` | 906 | 857/906 (94.59%) | 855/857 (99.77%) | 858/858 (100.00%) | 707/906 (78.04%) | 705/707 (99.72%) | 640/642 (99.69%) |
| `tasks.list` | 870 | 851/870 (97.82%) | 851/851 (100.00%) | 853/853 (100.00%) | 619/870 (71.15%) | 619/619 (100.00%) | — |
| `tasks.update` | 857 | 810/857 (94.52%) | 810/810 (100.00%) | 813/813 (100.00%) | 685/857 (79.93%) | 685/685 (100.00%) | 597/626 (95.37%) |
| `tasks.updateBillableRate` | 489 | 480/489 (98.16%) | 478/480 (99.58%) | 487/489 (99.59%) | 267/489 (54.60%) | 267/267 (100.00%) | — |
| `tasks.updateCostRate` | 490 | 480/490 (97.96%) | 478/480 (99.58%) | 488/490 (99.59%) | 268/490 (54.69%) | 268/268 (100.00%) | — |
| `templateDeprecated.createMany` | 241 | 237/241 (98.34%) | 237/237 (100.00%) | 230/230 (100.00%) | 0/241 (0.00%) | — | — |
| `templateDeprecated.delete1` | 237 | 236/237 (99.58%) | 236/236 (100.00%) | 230/230 (100.00%) | 0/237 (0.00%) | — | — |
| `templateDeprecated.getTemplate` | 239 | 237/239 (99.16%) | 236/237 (99.58%) | 230/230 (100.00%) | 0/239 (0.00%) | — | — |
| `templateDeprecated.getTemplates` | 816 | 766/816 (93.87%) | 766/766 (100.00%) | 766/766 (100.00%) | 0/816 (0.00%) | — | — |
| `templateDeprecated.update` | 236 | 236/236 (100.00%) | 236/236 (100.00%) | 230/230 (100.00%) | 0/236 (0.00%) | — | — |
| `timeEntries.create` | 14,197 | 12,432/14,197 (87.57%) | 12,431/12,432 (99.99%) | 11,992/11,992 (100.00%) | 10,968/14,197 (77.26%) | 10,967/10,968 (99.99%) | 9,912/9,936 (99.76%) |
| `timeEntries.createForUser` | 3,419 | 2,923/3,419 (85.49%) | 2,923/2,923 (100.00%) | 2,628/2,628 (100.00%) | 2,495/3,419 (72.97%) | 2,495/2,495 (100.00%) | 1,821/1,823 (99.89%) |
| `timeEntries.delete` | 15,471 | 5,749/15,471 (37.16%) | 5,746/5,749 (99.95%) | 5,747/5,747 (100.00%) | 5,727/15,471 (37.02%) | 5,723/5,727 (99.93%) | — |
| `timeEntries.deleteMany` | 435 | 427/435 (98.16%) | 427/427 (100.00%) | 429/429 (100.00%) | 407/435 (93.56%) | 407/407 (100.00%) | 376/376 (100.00%) |
| `timeEntries.duplicate` | 677 | 643/677 (94.98%) | 643/643 (100.00%) | 595/595 (100.00%) | 612/677 (90.40%) | 612/612 (100.00%) | 553/554 (99.82%) |
| `timeEntries.get` | 7,255 | 6,965/7,255 (96.00%) | 6,955/6,965 (99.86%) | 6,955/6,955 (100.00%) | 6,953/7,255 (95.84%) | 6,942/6,953 (99.84%) | — |
| `timeEntries.getMultipleTimeEntries` | 1,260 | 1,248/1,260 (99.05%) | 1,248/1,248 (100.00%) | 1,248/1,248 (100.00%) | 1,243/1,260 (98.65%) | 1,243/1,243 (100.00%) | — |
| `timeEntries.listForUser` | 17,131 | 15,800/17,131 (92.23%) | 15,800/15,800 (100.00%) | 15,799/15,799 (100.00%) | 15,773/17,131 (92.07%) | 15,773/15,773 (100.00%) | — |
| `timeEntries.listInProgress` | 2,196 | 2,194/2,196 (99.91%) | 2,194/2,194 (100.00%) | 2,194/2,194 (100.00%) | 2,021/2,196 (92.03%) | 2,021/2,021 (100.00%) | — |
| `timeEntries.markInvoiced` | 526 | 520/526 (98.86%) | 520/520 (100.00%) | 524/524 (100.00%) | 501/526 (95.25%) | 501/501 (100.00%) | — |
| `timeEntries.startTimer` | 1,303 | 1,288/1,303 (98.85%) | 1,288/1,288 (100.00%) | 1,290/1,290 (100.00%) | 1,244/1,303 (95.47%) | 1,244/1,244 (100.00%) | 1,134/1,134 (100.00%) |
| `timeEntries.update` | 2,364 | 2,220/2,364 (93.91%) | 2,219/2,220 (99.95%) | 2,238/2,238 (100.00%) | 2,156/2,364 (91.20%) | 2,155/2,156 (99.95%) | 1,778/1,778 (100.00%) |
| `timeEntries.updateForUser` | 2,532 | 2,407/2,532 (95.06%) | 2,406/2,407 (99.96%) | 2,012/2,012 (100.00%) | 2,301/2,532 (90.88%) | 2,301/2,301 (100.00%) | 1,831/1,831 (100.00%) |
| `timeOff.changeTimeOffRequestStatus` | 120 | 92/120 (76.67%) | 92/92 (100.00%) | 93/93 (100.00%) | 0/120 (0.00%) | — | — |
| `timeOff.list` | 1,122 | 1,113/1,122 (99.20%) | 1,113/1,113 (100.00%) | 1,114/1,114 (100.00%) | 4/1,122 (0.36%) | 4/4 (100.00%) | — |
| `timeOff.submit` | 95 | 88/95 (92.63%) | 88/88 (100.00%) | 88/88 (100.00%) | 0/95 (0.00%) | — | — |
| `timeOff.submitForUser` | 310 | 88/310 (28.39%) | 88/88 (100.00%) | 88/88 (100.00%) | 42/310 (13.55%) | 0/42 (0.00%) | — |
| `timeOff.withdraw` | 328 | 172/328 (52.44%) | 172/172 (100.00%) | 172/172 (100.00%) | 0/328 (0.00%) | — | — |
| `timeOffPolicies.create` | 745 | 440/745 (59.06%) | 440/440 (100.00%) | 440/440 (100.00%) | 0/745 (0.00%) | — | — |
| `timeOffPolicies.delete` | 489 | 453/489 (92.64%) | 453/453 (100.00%) | 453/453 (100.00%) | 442/489 (90.39%) | 442/442 (100.00%) | — |
| `timeOffPolicies.get` | 551 | 529/551 (96.01%) | 528/529 (99.81%) | 530/530 (100.00%) | 518/551 (94.01%) | 517/518 (99.81%) | 343/343 (100.00%) |
| `timeOffPolicies.list` | 490 | 476/490 (97.14%) | 476/476 (100.00%) | 476/476 (100.00%) | 452/490 (92.24%) | 452/452 (100.00%) | — |
| `timeOffPolicies.update` | 266 | 260/266 (97.74%) | 260/260 (100.00%) | 262/262 (100.00%) | 0/266 (0.00%) | — | — |
| `timeOffPolicies.updateStatus` | 493 | 453/493 (91.89%) | 453/453 (100.00%) | 453/453 (100.00%) | 442/493 (89.66%) | 442/442 (100.00%) | 268/268 (100.00%) |
| `userGroups.addMembers` | 18 | 8/18 (44.44%) | 8/8 (100.00%) | 15/15 (100.00%) | 0/18 (0.00%) | — | — |
| `userGroups.create` | 704 | 699/704 (99.29%) | 699/699 (100.00%) | 699/699 (100.00%) | 695/704 (98.72%) | 695/695 (100.00%) | 513/513 (100.00%) |
| `userGroups.delete` | 705 | 696/705 (98.72%) | 696/696 (100.00%) | 697/697 (100.00%) | 692/705 (98.16%) | 692/692 (100.00%) | — |
| `userGroups.list` | 5,367 | 5,354/5,367 (99.76%) | 5,354/5,354 (100.00%) | 5,354/5,354 (100.00%) | 5,317/5,367 (99.07%) | 5,317/5,317 (100.00%) | — |
| `userGroups.removeMember` | 11 | 8/11 (72.73%) | 8/8 (100.00%) | 8/8 (100.00%) | 0/11 (0.00%) | — | — |
| `userGroups.update` | 262 | 261/262 (99.62%) | 261/261 (100.00%) | 261/261 (100.00%) | 258/262 (98.47%) | 258/258 (100.00%) | 76/76 (100.00%) |
| `users.filterWorkspaceUsers` | 318 | 318/318 (100.00%) | 318/318 (100.00%) | 318/318 (100.00%) | 3/318 (0.94%) | 3/3 (100.00%) | — |
| `users.findUserTeamManagers` | 822 | 812/822 (98.78%) | 812/812 (100.00%) | 812/812 (100.00%) | 480/822 (58.39%) | 480/480 (100.00%) | — |
| `users.getCurrentUser` | 16 | 16/16 (100.00%) | 16/16 (100.00%) | 16/16 (100.00%) | 0/16 (0.00%) | — | — |
| `users.giveRole` | 17 | 8/17 (47.06%) | 8/8 (100.00%) | 8/8 (100.00%) | 0/17 (0.00%) | — | — |
| `users.list` | 2,419 | 2,399/2,419 (99.17%) | 2,399/2,399 (100.00%) | 2,399/2,399 (100.00%) | 1,451/2,419 (59.98%) | 1,451/1,451 (100.00%) | — |
| `users.removeRole` | 22 | 9/22 (40.91%) | 9/9 (100.00%) | 12/12 (100.00%) | 1/22 (4.55%) | 1/1 (100.00%) | — |
| `users.updateUserCustomFieldValue` | 498 | 497/498 (99.80%) | 497/497 (100.00%) | 497/497 (100.00%) | 473/498 (94.98%) | 473/473 (100.00%) | 124/124 (100.00%) |
| `webhooks.create` | 633 | 629/633 (99.37%) | 629/629 (100.00%) | 631/631 (100.00%) | 622/633 (98.26%) | 622/622 (100.00%) | 465/465 (100.00%) |
| `webhooks.delete` | 631 | 626/631 (99.21%) | 626/626 (100.00%) | 626/626 (100.00%) | 622/631 (98.57%) | 622/622 (100.00%) | — |
| `webhooks.get` | 933 | 931/933 (99.79%) | 931/931 (100.00%) | 932/932 (100.00%) | 924/933 (99.04%) | 924/924 (100.00%) | — |
| `webhooks.getWebhookEventStatusesWithLatestLog` | 701 | 694/701 (99.00%) | 694/694 (100.00%) | 696/696 (100.00%) | 690/701 (98.43%) | 690/690 (100.00%) | — |
| `webhooks.list` | 3,713 | 3,686/3,713 (99.27%) | 3,684/3,686 (99.95%) | 3,685/3,685 (100.00%) | 3,146/3,713 (84.73%) | 3,144/3,146 (99.94%) | — |
| `webhooks.listForAddon` | 236 | 236/236 (100.00%) | 236/236 (100.00%) | 236/236 (100.00%) | 0/236 (0.00%) | — | — |
| `webhooks.searchLogs` | 698 | 698/698 (100.00%) | 698/698 (100.00%) | 698/698 (100.00%) | 694/698 (99.43%) | 694/694 (100.00%) | — |
| `webhooks.update` | 234 | 234/234 (100.00%) | 234/234 (100.00%) | 234/234 (100.00%) | 230/234 (98.29%) | 230/230 (100.00%) | 73/73 (100.00%) |
| `webhooks.updateToken` | 231 | 225/231 (97.40%) | 225/225 (100.00%) | 222/222 (100.00%) | 219/231 (94.81%) | 219/219 (100.00%) | 67/67 (100.00%) |
| `workspaces.get` | 3,448 | 2,471/3,448 (71.66%) | 2,471/2,471 (100.00%) | 2,471/2,471 (100.00%) | 1,964/3,448 (56.96%) | 1,964/1,964 (100.00%) | — |
| `workspaces.list` | 16 | 16/16 (100.00%) | 16/16 (100.00%) | 16/16 (100.00%) | 0/16 (0.00%) | — | — |
| `workspaces.updateBillableRate` | 114 | 90/114 (78.95%) | 90/90 (100.00%) | 90/90 (100.00%) | 0/114 (0.00%) | — | — |
| `workspaces.updateCostRate` | 114 | 90/114 (78.95%) | 90/90 (100.00%) | 90/90 (100.00%) | 0/114 (0.00%) | — | — |
| `workspaces.updateUserCostRate` | 113 | 89/113 (78.76%) | 89/89 (100.00%) | 89/89 (100.00%) | 0/113 (0.00%) | — | — |
| `workspaces.updateUserHourlyRate` | 118 | 92/118 (77.97%) | 92/92 (100.00%) | 93/93 (100.00%) | 0/118 (0.00%) | — | — |
| `workspaces.updateUserStatus` | 12 | 10/12 (83.33%) | 10/10 (100.00%) | 10/10 (100.00%) | 2/12 (16.67%) | 2/2 (100.00%) | — |

</details>

The visibility trial compares each simulated read at dispatch and receipt using [capture 1](../spec/evidence/cassettes/elevation/testkit-timing-read-after-write-20261214045524081.json), [capture 2](../spec/evidence/cassettes/elevation/testkit-timing-read-after-write-20261214082619079.json), [capture 3](../spec/evidence/cassettes/elevation/testkit-timing-read-after-write-20261214090046077.json). The table shows how often either endpoint agreed with the recorded visibility. The owner read every entry. Each writer has a separate calibration series in the four-role run.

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

The last missed GET's dispatch gives a lower bound of elapsed time since POST receipt. A first-attempt success has a zero lower bound. The upper bounds include client pacing and network time. Each recording starts a fresh emulator at the first delay in each calibration series. Its synthetic misses do not estimate how often the live service will miss.

The separate [NEW_TAG delivery](../wrapper/tests/fixtures/webhook-events/new-tag.json) matched **1/1** recorded deliveries. The local receiver checks the header names, event, content type, action URL, token relationship, presence of an idempotency key and the new tag’s fields. It excludes the constructed examples and does not add deliveries to the HTTP denominator.

The [NEW_TIME_ENTRY delivery](../wrapper/tests/fixtures/webhook-events/new-time-entry.json) matched **0/1** recorded deliveries. An add-on receiver checks the header names, event, content type, fields at every depth where both bodies hold a value, and the new entry’s identity. Extra nested fields: project.memberships[].targetId, project.memberships[].membershipType, project.memberships[].membershipStatus, project.timeEstimate.active. Missing nested fields: project.activeEstimate, project.estimateReset, project.sourceType, project.auditMetadata, project.accessOnPaidPlan, project.memberships[].workspaceNickname. Nested fields of another type: project.timeEstimate.estimate.

The older manifest lists 134 successful operations. Its campaign receipt summarizes the same work and counts 2 deferred probe failures. The differential receipt lists 18 checked and 26 skipped operations. The repository also contains 5 golden fixtures and 3 replay examples.

<!-- emulator-agreement:end -->

Coverage divides comparable rows by **all rows**. Agreement divides exact matches by comparable rows. A dash means there was no comparison. Skipped prerequisites, connection failures and unmodeled requests all remain in the row count. An unknown answer never earns a match.

The historical matrix and training pool measure consistency with known examples. Interrupted training runs remain outside the training pool. Other recordings cover workflows such as sync and planning.

The held-out row includes every validation attempt, including interrupted or superseded runs, setup requests and report-subject verification. A labeled sweep profile tests a new settings combination across the primary run, supplements, manager settings and audit checks. The benchmark rejects held-out files in the emulator's declared evidence, compiled settings comparisons or an answer's source.

Workspace settings come from an earlier owner read. When the same caller previously read a complete settings response on this profile, the benchmark uses that response for their own requests. Rate visibility can vary by actor. Changing workspace, plan or profile clears all caller overrides.

## The agreement budget

The [budget](../spec/evidence/agreement-budget.json) holds the largest allowed value of each count that can get worse: the mismatches of each metric (`mismatches.http`), the number of disagreement groups (`disagreements`) and the rows of each abstention reason (`omitted.http.unmodeled-request-or-target`). The counts come from the totals, the disagreement table and the abstention counts of the report above.

- `node scripts/emulator-agreement.mjs --check` fails when a count is above its entry, and names the count. It also fails when an entry is above its count.
- `--write` lowers an entry when its count fell. It never raises an entry.
- To accept a rise, edit the entry by hand: raise `allowed` and write a `reason` next to it, for example `{"allowed":93,"reason":"The R14 recordings add one 404 that the twin answers 200."}`. Then run `--write`. A new recording adds rows to the abstention counts, so it needs such an edit for each count it raises.

## What the scores measure

- **Exact HTTP** compares the predicted status with the recorded number. Historical rows use the role, original profile and named scenario. Workspace probes use settings, role and the recorded pre-request entity facts. For requests without a labeled target, the emulator derives context from the redacted request and earlier verified state. Dated weekly reports always use the request predictor for HTTP because the permission question omits the date range. The permission answer remains separately scored. A conflicting workspace ID, plan or setting on the owner read invalidates the profile until a new consistent read. Omitted response fields cannot supply missing settings.
- **Support or restriction** measures whether the operation was accepted. A 2xx reply counts as accepted except for attempts and unconfirmed or unverified probes, including reports whose contents could not be confirmed. A 403 counts as restricted. A 400 needs a named entry refusal, and a 401 needs a controlled audit-log denial. Other failures remain unclassified. A successful list request alone says nothing about which rows were visible.
- **Numeric error code** compares the application code where both sides provided one. A matching status can still have the wrong code.
- **In-memory fetch** sends the projected request through a fresh emulator when the actor's identity is established. It measures exact HTTP again through the public transport. A local 501 for an unmodeled request and other synthetic replies are abstentions.
- **Response fields** compares the [fixed field sets](../scripts/emulator-agreement-recordings.mjs) retained on successful creates, duplicates, updates and bulk entry deletions. All comparable fields on a write must match. These include archive and visibility flags, creator membership, group members, private report audiences, task status, billing flags, entry links, custom field references, duration and interval boundaries. Updates must identify the same target. Lists and bulk replies match existing IDs one to one, regardless of order. Timestamps on writes compare by instant. Redacted placeholders and newly generated IDs are excluded.
- For [draft assignments](./testkit.md#unpublished-assignments), compare retained links, hours, dates, publication, repetition and billability. A short list counts as a mismatch even when the HTTP status is correct. The [first read after a draft creation](../spec/evidence/cassettes/elevation/capabilities-sweep-kiosk-on-domains-20261214091821609.json) at zero-based row 640 returned an empty list. Missing notes or recurrence options prevent replay of the original write. The next request can still use the draft state from the recording.
- For `projects.get` and `tasks.get`, compare the returned ID and duration. Check projects created earlier in the recording and tasks created on those projects. A previous read of an unrelated project cannot establish its full time history. A hidden duration (`null`) has to match. Masked and missing durations provide no comparison. The operation table reports these checks under response fields.
- In the [public task controls](../spec/evidence/cassettes/elevation/capabilities-entities-public-active-20261213050304140.json), rows 11, 13 and 15 create, list and read the same untimed task. The list shows `null` while the other two responses show `PT0S`. Replay preserves the known total across that list read. These controls do not establish how quickly a task total changes after logging time.
- For [expense categories](./testkit.md#expense-categories), check the name, workspace and archive flag, plus existing IDs after a change. When a recording retains the list, compare the count, IDs and category fields. A count without the list cannot establish which categories were present.
- For [expenses](./testkit.md#expenses), the recorder omits notes and file contents. The transport skips multipart creates and updates. The permission and HTTP comparisons still use the retained facts when possible. A successful no-file create can establish a category and quantity for later requests. Individual GETs compare retained IDs, date, billing flag, lock state and links. A missing field contributes no agreement.
- For [member profiles](./testkit.md#custom-field-workflows), only an earlier successful field write for the same user and definition can initialize a value. Compare retained field IDs, user IDs and values. Masked names are excluded.
- Project membership and template edits use the [verified fresh-project shape](./testkit.md#empty-groups-and-private-reports). A masked client ID never establishes a missing client. Only a preceding client-free create in the same recording can supply that fact. A [membership PATCH](../spec/evidence/cassettes/elevation/capabilities-sweep-round-up-core-20261214084419020.json) returned 500 where the emulator expected 200. That counts as an HTTP and transport miss. A 500 cannot identify the role decision.
- For [calendar controls](./testkit.md#empty-groups-and-private-reports), compare the retained group, enabled flags, dates, archive status, assignments and balance count where present. The policy request recorder omitted the color sent by the live probe. Those creates and updates can still have permission results but cannot be sent through the transport from the recording alone.
- For [custom fields](./testkit.md#custom-field-workflows), the comparison includes the saved type, entity, name, requirement, edit restriction and status. It checks existing IDs on updates and project removals. Nonempty lists must contain the same IDs and retained definitions. A different list length counts as a disagreement. Two empty lists contribute no field comparison.
- Where the model includes [one-minute report controls](./testkit.md#one-minute-time-reports) or [computed detailed](../testkit/README.md#detailed-reports) and [summary reports](../testkit/README.md#summary-reports), the response metric also checks the complete retained totals, details, nested groups, daily values and visibility of monetary fields. It checks `Last-Page` when recorded. Only earlier workspace and roster reads can establish the single USD currency, active users and role assignments. A report without a users filter needs only an established, active caller. Each comparable report counts once, regardless of its number of fields.

## Evidence limits

Each recording starts with an empty history. The first workspace read establishes the plan and settings for later calls. Prior successful reads and writes supply local targets, including the owner identified by the roster and the users identified by their own entries. A stale list cannot restore a deleted record. When the recorder masks an empty timer description as `Example`, a matching earlier POST with a confirmed omission preserves the blank. The model receives no current response, expected status, outcome annotation or source pointer. Each fetch starts from the preceding recorded state. This measures one request at a time and cannot guarantee a full workflow.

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
