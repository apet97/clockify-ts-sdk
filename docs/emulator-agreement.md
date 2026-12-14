# Clockify emulator agreement

The [offline benchmark](../scripts/emulator-agreement.mjs) scores the [testkit emulator](../testkit/README.md) against every row in the [historical role matrix](../spec/evidence/role-access-matrix.json) and every registered [workspace recording](../spec/evidence/live-probe-ledger.json). Each row counts once in each metric. The [machine-readable results](../spec/evidence/emulator-agreement.json) include a line for every recording, per-role counts, reasons for abstention and row pointers for every disagreement. The disagreement table shows a model or fetch status only when it differs from the recorded one.

<!-- emulator-agreement:start -->

| Recording pool | Rows | HTTP coverage | Exact HTTP | Support or restriction | Numeric error code |
|---|---:|---:|---:|---:|---:|
| Historical role matrix | 1,211 | 1,125/1,211 (92.90%) | 1,125/1,125 (100.00%) | 1,125/1,125 (100.00%) | 365/365 (100.00%) |
| Training pool | 100,065 | 90,754/100,065 (90.70%) | 90,747/90,754 (99.99%) | 90,404/90,404 (100.00%) | 18,539/18,539 (100.00%) |
| Interrupted training runs | 27,931 | 24,766/27,931 (88.67%) | 24,748/24,766 (99.93%) | 24,773/24,773 (100.00%) | 5,551/5,551 (100.00%) |
| Held-out recordings | 51,390 | 39,641/51,390 (77.14%) | 39,624/39,641 (99.96%) | 39,273/39,273 (100.00%) | 5,823/5,823 (100.00%) |
| Timing experiments | 783 | 780/783 (99.62%) | 778/780 (99.74%) | 778/778 (100.00%) | — |
| Other recordings | 545 | 509/545 (93.39%) | 509/509 (100.00%) | 509/509 (100.00%) | — |
| **All rows** | 181,925 | 157,575/181,925 (86.62%) | 157,531/157,575 (99.97%) | 156,862/156,862 (100.00%) | 30,278/30,278 (100.00%) |

Across all rows, the model matched HTTP on **157,531/181,925 (86.59%)**. Support was comparable on 156,862/181,925 (86.22%).

Of 181,891 recorded HTTP replies, 24,316 had no HTTP prediction. A further 34 rows had no reply or a missing prerequisite.

The table includes every unscored HTTP row. It identifies one gap per request. More evidence may still be needed after that gap is filled.

| Missing evidence or response | Rows | Example |
|---|---:|---|
| Request or target outside the model | 9,144 | [Row 3](../spec/evidence/cassettes/elevation/capabilities-approved-20261213051250912.json) |
| No matching role, settings and target | 6,833 | [Row 44](../spec/evidence/cassettes/elevation/capabilities-access-20261213082625980.json) |
| Owner deletion without a current owner read or edit of the entry | 6,675 | [Row 15](../spec/evidence/cassettes/elevation/capabilities-baseline-20261213022250935.json) |
| No earlier workspace read | 801 | [Row 0](../spec/evidence/cassettes/elevation/capabilities-access-20261213044014330.json) |
| No established HTTP status | 784 | [Row 179](../spec/evidence/role-access-matrix.json) |
| Historical case without a measured outcome | 58 | [Row 18](../spec/evidence/role-access-matrix.json) |
| Missing prerequisite | 27 | [Row 107](../spec/evidence/role-access-matrix.json) |
| Weekly report without a verified caller | 12 | [Row 26](../spec/evidence/cassettes/elevation/reports-measures-20261213050121455.json) |
| Unmeasured weekly report request | 8 | [Row 87](../spec/evidence/cassettes/elevation/capabilities-sweep-baseline-20261213213822215.json) |
| No HTTP reply | 7 | [Row 28](../spec/evidence/cassettes/elevation/capabilities-hook-rotate-20261213063519676.json) |
| Missing or contradictory request facts | 1 | [Row 8](../spec/evidence/cassettes/elevation/capabilities-sweep-timer-only-20261214062743891.json) |

Disagreements affected 44 HTTP predictions, 0 support outcomes, 0 numeric codes, 42 in-memory fetches and 645 response projections. A row can differ in more than one comparison.

Each line groups requests that differed in the same way. The example links to the recording and gives its zero-based row number.

| Action | Rows | Live HTTP | Model HTTP | Fetch HTTP | Differences | Example |
|---|---:|---:|---:|---:|---|---|
| `tags.delete` | 2 | 404 | 200 | 200 | http, transport | [Row 748](../spec/evidence/cassettes/elevation/capabilities-sweep-compact-duration-20261214072344371.json) |
| `expenses.get` | 1 | 400 | 200 | 200 | http, transport | [Row 1236](../spec/evidence/cassettes/elevation/capabilities-sweep-compact-duration-20261214072858001.json) |
| `projects.update` | 27 | 200 | — | — | `duration` | [Row 20](../spec/evidence/cassettes/elevation/capabilities-sweep-decimal-duration-domains-20261214075912712.json) |
| `templateDeprecated.getTemplate` | 1 | 500 | 200 | — | http | [Row 1642](../spec/evidence/cassettes/elevation/capabilities-sweep-full-task-billability-20261214012438751.json) |
| `timeEntries.updateForUser` | 1 | 404 | 200 | — | http | [Row 701](../spec/evidence/cassettes/elevation/capabilities-sweep-kiosk-on-core-20261214091329148.json) |
| `scheduling.list` | 1 | 200 | — | — | `length` | [Row 640](../spec/evidence/cassettes/elevation/capabilities-sweep-kiosk-on-domains-20261214091821609.json) |
| `projects.get` | 7 | 400 | 200 | 200 | http, transport | [Row 4](../spec/evidence/cassettes/elevation/capabilities-sweep-kiosk-on-hooks-20261214094156693.json) |
| `webhooks.list` | 2 | 404 | 200 | 200 | http, transport | [Row 90](../spec/evidence/cassettes/elevation/capabilities-sweep-kiosk-on-hooks-20261214094156693.json) |
| `projects.get` | 556 | 200 | — | — | `duration` | [Row 741](../spec/evidence/cassettes/elevation/capabilities-sweep-member-project-info-off-20261214041339747.json) |
| `clients.delete` | 1 | 400 | 200 | 200 | http, transport | [Row 1321](../spec/evidence/cassettes/elevation/capabilities-sweep-member-projects-off-20261214025524981.json) |
| `expenses.get` | 1 | 404 | 200 | 200 | http, transport | [Row 1246](../spec/evidence/cassettes/elevation/capabilities-sweep-member-rates-on-20261214044552030.json) |
| `timeEntries.create` | 1 | 400 | 201 | 201 | http, transport | [Row 271](../spec/evidence/cassettes/elevation/capabilities-sweep-member-reports-off-20261214034751591.json) |
| `expenseCategories.delete` | 2 | 400 | 204 | 204 | http, transport | [Row 1205](../spec/evidence/cassettes/elevation/capabilities-sweep-member-team-off-20261214043038309.json) |
| `projects.delete` | 4 | 400 | 200 | 200 | http, transport | [Row 1845](../spec/evidence/cassettes/elevation/capabilities-sweep-private-default-20261213232424529.json) |
| `tasks.create` | 1 | 400 | 201 | 201 | http, transport | [Row 4](../spec/evidence/cassettes/elevation/capabilities-sweep-reference-entries-20261214003500496.json) |
| `projects.update` | 1 | 400 | 200 | 200 | http, transport | [Row 5](../spec/evidence/cassettes/elevation/capabilities-sweep-reference-entries-20261214003500496.json) |
| `timeEntries.create` | 24 | 201 | — | — | `customFieldValues` | [Row 125](../spec/evidence/cassettes/elevation/capabilities-sweep-reference-field-checkbox-20261214005442032.json) |
| `timeEntries.createForUser` | 1 | 201 | — | — | `customFieldValues` | [Row 370](../spec/evidence/cassettes/elevation/capabilities-sweep-reference-field-checkbox-20261214005442032.json) |
| `timeEntries.delete` | 3 | 400 | 204 | 204 | http, transport | [Row 371](../spec/evidence/cassettes/elevation/capabilities-sweep-reference-field-checkbox-20261214005442032.json) |
| `customFields.listForWorkspace` | 2 | 200 | — | — | `length` | [Row 375](../spec/evidence/cassettes/elevation/capabilities-sweep-reference-field-checkbox-20261214005442032.json) |
| `timeEntries.get` | 6 | 400 | 200 | 200 | http, transport | [Row 11](../spec/evidence/cassettes/elevation/capabilities-sweep-round-six-minutes-domains-20261214082109225.json) |
| `tags.get` | 1 | 500 | 200 | 200 | http, transport | [Row 263](../spec/evidence/cassettes/elevation/capabilities-sweep-round-up-core-20261214082906271.json) |
| `projects.updateMemberships` | 1 | 500 | 200 | 200 | http, transport | [Row 869](../spec/evidence/cassettes/elevation/capabilities-sweep-round-up-core-20261214084419020.json) |
| `projects.get` | 2 | 404 | 200 | 200 | http, transport | [Row 901](../spec/evidence/cassettes/elevation/capabilities-sweep-round-up-core-20261214084858367.json) |
| `expenseCategories.archive` | 1 | 200 | — | — | `name` | [Row 1190](../spec/evidence/cassettes/elevation/capabilities-sweep-wide-members-dashboard-20261214065611929.json) |
| `tasks.update` | 28 | 200 | — | — | `billable` | [Row 132](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-a-entities-20261214101933105.json) |
| `tasks.get` | 2 | 200 | — | — | `duration` | [Row 494](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-a-entries-20261214102219905.json) |
| `timeEntries.get` | 1 | 404 | 200 | 200 | http, transport | [Row 17](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-a-entries-20261214102927930.json) |
| `tasks.get` | 2 | 400 | 200 | 200 | http, transport | [Row 297](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-a-entries-20261214103200666.json) |
| `tags.update` | 1 | 400 | 200 | 200 | http, transport | [Row 472](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-b-entities-20261214114554526.json) |
| `tasks.update` | 1 | 200 | — | — | `duration` | [Row 589](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-c-entries-20261214134131614.json) |
| `clients.update` | 2 | 400 | 200 | 200 | http, transport | [Row 515](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-d-entities-20261214154159073.json) |
| `timeEntries.duplicate` | 1 | 201 | — | — | `description`, `tagIds` | [Row 483](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-d-entries-20261214155411108.json) |
| `customFields.listForProject` | 1 | 200 | — | — | `length` | [Row 208](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-d-fields-20261214150735917.json) |

| In-memory fetch | HTTP coverage | Exact HTTP | Response fields |
|---|---:|---:|---:|
| Historical role matrix | 0/1,211 (0.00%) | — | — |
| Training pool | 77,313/100,065 (77.26%) | 77,307/77,313 (99.99%) | 33,761/33,773 (99.96%) |
| Interrupted training runs | 21,760/27,931 (77.91%) | 21,743/21,760 (99.92%) | 9,526/9,539 (99.86%) |
| Held-out recordings | 34,566/51,390 (67.26%) | 34,549/34,566 (99.95%) | 11,276/11,896 (94.79%) |
| Timing experiments | 710/783 (90.68%) | 708/710 (99.72%) | 274/274 (100.00%) |
| Other recordings | 383/545 (70.28%) | 383/383 (100.00%) | 80/80 (100.00%) |
| **All rows** | 134,732/181,925 (74.06%) | 134,690/134,732 (99.97%) | 54,917/55,562 (98.84%) |

The response comparisons above include these one-minute report checks.

| Report response fields | Summary | Detailed | Weekly |
|---|---:|---:|---:|
| Training pool | 1,145/1,145 (100.00%) | 1,145/1,145 (100.00%) | 1,145/1,145 (100.00%) |
| Interrupted training runs | 560/560 (100.00%) | 560/560 (100.00%) | 560/560 (100.00%) |
| Held-out recordings | 188/188 (100.00%) | 188/188 (100.00%) | 188/188 (100.00%) |

| Validation profile | Files | Rows | HTTP coverage | Exact HTTP | Support or restriction |
|---|---:|---:|---:|---:|---:|
| holdout-a | 31 | 9825 | 8,399/9,825 (85.49%) | 8,392/8,399 (99.92%) | 8,229/8,229 (100.00%) |
| holdout-b | 29 | 9212 | 7,558/9,212 (82.05%) | 7,556/7,558 (99.97%) | 7,374/7,374 (100.00%) |
| holdout-c | 31 | 9698 | 6,948/9,698 (71.64%) | 6,944/6,948 (99.94%) | 6,986/6,986 (100.00%) |
| holdout-d | 36 | 10585 | 7,586/10,585 (71.67%) | 7,582/7,586 (99.95%) | 7,612/7,612 (100.00%) |
| holdout-e | 24 | 8609 | 7,038/8,609 (81.75%) | 7,038/7,038 (100.00%) | 6,964/6,964 (100.00%) |

<details>
<summary>Agreement by SDK operation (169 recorded)</summary>

Coverage counts predictions against every recorded attempt for that operation. Agreement counts matches among comparable results. A dash means there was no comparison.

| Operation | Rows | HTTP coverage | Exact HTTP | Support or restriction | Fetch coverage | Exact fetch HTTP | Response fields |
|---|---:|---:|---:|---:|---:|---:|---:|
| `approvals.list` | 960 | 960/960 (100.00%) | 960/960 (100.00%) | 960/960 (100.00%) | 434/960 (45.21%) | 434/434 (100.00%) | — |
| `approvals.resubmit` | 12 | 8/12 (66.67%) | 8/8 (100.00%) | 8/8 (100.00%) | 0/12 (0.00%) | — | — |
| `approvals.resubmitForUser` | 8 | 4/8 (50.00%) | 4/4 (100.00%) | 4/4 (100.00%) | 0/8 (0.00%) | — | — |
| `approvals.submit` | 7 | 7/7 (100.00%) | 7/7 (100.00%) | 7/7 (100.00%) | 0/7 (0.00%) | — | — |
| `approvals.submitForUser` | 4 | 4/4 (100.00%) | 4/4 (100.00%) | 4/4 (100.00%) | 0/4 (0.00%) | — | — |
| `approvals.submitForUserWithType` | 4 | 4/4 (100.00%) | 4/4 (100.00%) | 4/4 (100.00%) | 0/4 (0.00%) | — | — |
| `approvals.submitWithType` | 4 | 4/4 (100.00%) | 4/4 (100.00%) | 4/4 (100.00%) | 0/4 (0.00%) | — | — |
| `approvals.updateStatus` | 26 | 24/26 (92.31%) | 24/24 (100.00%) | 24/24 (100.00%) | 0/26 (0.00%) | — | — |
| `auditLogReport.search` | 25 | 0/25 (0.00%) | — | 20/20 (100.00%) | 0/25 (0.00%) | — | — |
| `balanceAssignment.createBalanceAssignment` | 4 | 4/4 (100.00%) | 4/4 (100.00%) | 4/4 (100.00%) | 0/4 (0.00%) | — | — |
| `balanceAssignment.deleteBalanceAssignment` | 4 | 4/4 (100.00%) | 4/4 (100.00%) | 4/4 (100.00%) | 0/4 (0.00%) | — | — |
| `balanceAssignment.getBalanceAssignmentsForUserAndPolicy` | 452 | 426/452 (94.25%) | 426/426 (100.00%) | 426/426 (100.00%) | 411/452 (90.93%) | 411/411 (100.00%) | 312/312 (100.00%) |
| `balanceAssignment.updateBalanceAssignment` | 4 | 4/4 (100.00%) | 4/4 (100.00%) | 4/4 (100.00%) | 0/4 (0.00%) | — | — |
| `balances.getForUser` | 528 | 528/528 (100.00%) | 528/528 (100.00%) | 528/528 (100.00%) | 134/528 (25.38%) | 134/134 (100.00%) | — |
| `balances.listForPolicy` | 226 | 213/226 (94.25%) | 213/213 (100.00%) | 213/213 (100.00%) | 202/226 (89.38%) | 202/202 (100.00%) | 48/48 (100.00%) |
| `balances.update` | 4 | 4/4 (100.00%) | 4/4 (100.00%) | 4/4 (100.00%) | 0/4 (0.00%) | — | — |
| `clients.create` | 756 | 706/756 (93.39%) | 706/706 (100.00%) | 744/744 (100.00%) | 699/756 (92.46%) | 699/699 (100.00%) | 683/683 (100.00%) |
| `clients.delete` | 995 | 995/995 (100.00%) | 994/995 (99.90%) | 984/984 (100.00%) | 983/995 (98.79%) | 982/983 (99.90%) | — |
| `clients.get` | 724 | 718/724 (99.17%) | 718/718 (100.00%) | 718/718 (100.00%) | 691/724 (95.44%) | 691/691 (100.00%) | — |
| `clients.list` | 635 | 635/635 (100.00%) | 635/635 (100.00%) | 635/635 (100.00%) | 574/635 (90.39%) | 574/574 (100.00%) | — |
| `clients.update` | 1,072 | 1,072/1,072 (100.00%) | 1,070/1,072 (99.81%) | 1,070/1,070 (100.00%) | 1,059/1,072 (98.79%) | 1,057/1,059 (99.81%) | 808/808 (100.00%) |
| `customFields.createForWorkspace` | 1,119 | 969/1,119 (86.60%) | 969/969 (100.00%) | 972/972 (100.00%) | 969/1,119 (86.60%) | 969/969 (100.00%) | 823/823 (100.00%) |
| `customFields.deleteForWorkspace` | 1,119 | 960/1,119 (85.79%) | 960/960 (100.00%) | 963/963 (100.00%) | 956/1,119 (85.43%) | 956/956 (100.00%) | — |
| `customFields.listForProject` | 2,467 | 1,651/2,467 (66.92%) | 1,651/1,651 (100.00%) | 1,647/1,647 (100.00%) | 1,508/2,467 (61.13%) | 1,508/1,508 (100.00%) | 948/949 (99.89%) |
| `customFields.listForWorkspace` | 6,172 | 5,115/6,172 (82.87%) | 5,115/5,115 (100.00%) | 5,115/5,115 (100.00%) | 4,938/6,172 (80.01%) | 4,938/4,938 (100.00%) | 3,882/3,884 (99.95%) |
| `customFields.removeFromProject` | 653 | 577/653 (88.36%) | 577/577 (100.00%) | 525/525 (100.00%) | 417/653 (63.86%) | 417/417 (100.00%) | 52/52 (100.00%) |
| `customFields.updateForProject` | 971 | 892/971 (91.86%) | 892/892 (100.00%) | 891/891 (100.00%) | 788/971 (81.15%) | 788/788 (100.00%) | 584/584 (100.00%) |
| `customFields.updateForWorkspace` | 309 | 205/309 (66.34%) | 205/205 (100.00%) | 208/208 (100.00%) | 205/309 (66.34%) | 205/205 (100.00%) | 59/59 (100.00%) |
| `entityChangesExperimental.listCreated` | 869 | 869/869 (100.00%) | 869/869 (100.00%) | 869/869 (100.00%) | 543/869 (62.49%) | 543/543 (100.00%) | — |
| `entityChangesExperimental.listDeleted` | 870 | 870/870 (100.00%) | 870/870 (100.00%) | 869/869 (100.00%) | 543/870 (62.41%) | 543/543 (100.00%) | — |
| `entityChangesExperimental.listUpdated` | 873 | 873/873 (100.00%) | 873/873 (100.00%) | 873/873 (100.00%) | 543/873 (62.20%) | 543/543 (100.00%) | — |
| `expenseCategories.archive` | 554 | 517/554 (93.32%) | 517/517 (100.00%) | 517/517 (100.00%) | 507/554 (91.52%) | 507/507 (100.00%) | 333/334 (99.70%) |
| `expenseCategories.create` | 554 | 517/554 (93.32%) | 517/517 (100.00%) | 517/517 (100.00%) | 513/554 (92.60%) | 513/513 (100.00%) | 340/340 (100.00%) |
| `expenseCategories.delete` | 556 | 519/556 (93.35%) | 517/519 (99.61%) | 517/517 (100.00%) | 504/556 (90.65%) | 502/504 (99.60%) | — |
| `expenseCategories.list` | 341 | 341/341 (100.00%) | 341/341 (100.00%) | 341/341 (100.00%) | 312/341 (91.50%) | 312/312 (100.00%) | 20/20 (100.00%) |
| `expenseCategories.update` | 239 | 228/239 (95.40%) | 228/228 (100.00%) | 228/228 (100.00%) | 224/239 (93.72%) | 224/224 (100.00%) | 51/51 (100.00%) |
| `expenseReport.generateDetailedReportV1` | 256 | 256/256 (100.00%) | 256/256 (100.00%) | 256/256 (100.00%) | 0/256 (0.00%) | — | — |
| `expenses.create` | 952 | 822/952 (86.34%) | 822/822 (100.00%) | 822/822 (100.00%) | 0/952 (0.00%) | — | — |
| `expenses.delete` | 774 | 650/774 (83.98%) | 650/650 (100.00%) | 650/650 (100.00%) | 634/774 (81.91%) | 634/634 (100.00%) | — |
| `expenses.downloadReceipt` | 224 | 215/224 (95.98%) | 215/215 (100.00%) | 211/211 (100.00%) | 113/224 (50.45%) | 113/113 (100.00%) | — |
| `expenses.get` | 909 | 750/909 (82.51%) | 748/750 (99.73%) | 748/748 (100.00%) | 738/909 (81.19%) | 736/738 (99.73%) | 710/710 (100.00%) |
| `expenses.list` | 595 | 564/595 (94.79%) | 564/564 (100.00%) | 564/564 (100.00%) | 12/595 (2.02%) | 12/12 (100.00%) | — |
| `expenses.update` | 497 | 463/497 (93.16%) | 463/463 (100.00%) | 463/463 (100.00%) | 0/497 (0.00%) | — | — |
| `holidays.create` | 596 | 508/596 (85.23%) | 508/508 (100.00%) | 520/520 (100.00%) | 508/596 (85.23%) | 508/508 (100.00%) | 193/193 (100.00%) |
| `holidays.delete` | 372 | 344/372 (92.47%) | 344/344 (100.00%) | 350/350 (100.00%) | 344/372 (92.47%) | 344/344 (100.00%) | 192/192 (100.00%) |
| `holidays.list` | 2,050 | 2,050/2,050 (100.00%) | 2,050/2,050 (100.00%) | 2,049/2,049 (100.00%) | 2,039/2,050 (99.46%) | 2,039/2,039 (100.00%) | — |
| `holidays.listInPeriod` | 570 | 570/570 (100.00%) | 570/570 (100.00%) | 570/570 (100.00%) | 0/570 (0.00%) | — | — |
| `holidays.update` | 212 | 200/212 (94.34%) | 200/200 (100.00%) | 206/206 (100.00%) | 200/212 (94.34%) | 200/200 (100.00%) | 48/48 (100.00%) |
| `invoiceItems.create` | 399 | 218/399 (54.64%) | 218/218 (100.00%) | 224/224 (100.00%) | 0/399 (0.00%) | — | — |
| `invoiceItems.delete` | 394 | 214/394 (54.31%) | 214/214 (100.00%) | 220/220 (100.00%) | 0/394 (0.00%) | — | — |
| `invoiceItems.import` | 215 | 206/215 (95.81%) | 206/206 (100.00%) | 210/210 (100.00%) | 0/215 (0.00%) | — | — |
| `invoicePayments.create` | 1 | 1/1 (100.00%) | 1/1 (100.00%) | 1/1 (100.00%) | 0/1 (0.00%) | — | — |
| `invoicePayments.delete` | 1 | 1/1 (100.00%) | 1/1 (100.00%) | 1/1 (100.00%) | 0/1 (0.00%) | — | — |
| `invoicePayments.list` | 946 | 581/946 (61.42%) | 581/581 (100.00%) | 587/587 (100.00%) | 367/946 (38.79%) | 367/367 (100.00%) | 359/359 (100.00%) |
| `invoiceSettings.get` | 256 | 256/256 (100.00%) | 256/256 (100.00%) | 256/256 (100.00%) | 194/256 (75.78%) | 194/194 (100.00%) | — |
| `invoices.create` | 641 | 219/641 (34.17%) | 219/219 (100.00%) | 225/225 (100.00%) | 0/641 (0.00%) | — | — |
| `invoices.delete` | 691 | 445/691 (64.40%) | 445/445 (100.00%) | 451/451 (100.00%) | 235/691 (34.01%) | 235/235 (100.00%) | — |
| `invoices.duplicate` | 226 | 215/226 (95.13%) | 215/215 (100.00%) | 221/221 (100.00%) | 0/226 (0.00%) | — | — |
| `invoices.export` | 225 | 214/225 (95.11%) | 214/214 (100.00%) | 220/220 (100.00%) | 0/225 (0.00%) | — | — |
| `invoices.filter` | 530 | 516/530 (97.36%) | 516/516 (100.00%) | 516/516 (100.00%) | 445/530 (83.96%) | 445/445 (100.00%) | 253/253 (100.00%) |
| `invoices.get` | 2,041 | 583/2,041 (28.56%) | 583/583 (100.00%) | 589/589 (100.00%) | 367/2,041 (17.98%) | 367/367 (100.00%) | 359/359 (100.00%) |
| `invoices.list` | 272 | 260/272 (95.59%) | 260/260 (100.00%) | 260/260 (100.00%) | 194/272 (71.32%) | 194/194 (100.00%) | — |
| `invoices.update` | 226 | 215/226 (95.13%) | 215/215 (100.00%) | 221/221 (100.00%) | 0/226 (0.00%) | — | — |
| `invoices.updateStatus` | 217 | 207/217 (95.39%) | 207/207 (100.00%) | 211/211 (100.00%) | 202/217 (93.09%) | 202/202 (100.00%) | — |
| `memberProfiles.get` | 2,369 | 2,369/2,369 (100.00%) | 2,369/2,369 (100.00%) | 2,369/2,369 (100.00%) | 2,356/2,369 (99.45%) | 2,356/2,356 (100.00%) | 1,733/1,733 (100.00%) |
| `memberProfiles.update` | 440 | 420/440 (95.45%) | 420/420 (100.00%) | 420/420 (100.00%) | 412/440 (93.64%) | 412/412 (100.00%) | 100/100 (100.00%) |
| `projects.create` | 3,101 | 2,705/3,101 (87.23%) | 2,705/2,705 (100.00%) | 2,919/2,919 (100.00%) | 2,695/3,101 (86.91%) | 2,695/2,695 (100.00%) | 2,680/2,680 (100.00%) |
| `projects.createFromTemplate` | 251 | 240/251 (95.62%) | 240/240 (100.00%) | 240/240 (100.00%) | 0/251 (0.00%) | — | — |
| `projects.delete` | 3,616 | 3,488/3,616 (96.46%) | 3,484/3,488 (99.89%) | 3,464/3,464 (100.00%) | 2,549/3,616 (70.49%) | 2,545/2,549 (99.84%) | — |
| `projects.get` | 8,409 | 8,366/8,409 (99.49%) | 8,357/8,366 (99.89%) | 8,357/8,357 (100.00%) | 8,140/8,409 (96.80%) | 8,131/8,140 (99.89%) | 7,227/7,783 (92.86%) |
| `projects.list` | 1,797 | 1,797/1,797 (100.00%) | 1,797/1,797 (100.00%) | 1,797/1,797 (100.00%) | 1,464/1,797 (81.47%) | 1,464/1,464 (100.00%) | — |
| `projects.setMembers` | 261 | 261/261 (100.00%) | 261/261 (100.00%) | 260/260 (100.00%) | 188/261 (72.03%) | 188/188 (100.00%) | 65/65 (100.00%) |
| `projects.update` | 3,717 | 3,650/3,717 (98.20%) | 3,649/3,650 (99.97%) | 3,649/3,649 (100.00%) | 3,446/3,717 (92.71%) | 3,445/3,446 (99.97%) | 3,233/3,260 (99.17%) |
| `projects.updateEstimate` | 383 | 383/383 (100.00%) | 383/383 (100.00%) | 383/383 (100.00%) | 179/383 (46.74%) | 179/179 (100.00%) | — |
| `projects.updateMemberships` | 250 | 250/250 (100.00%) | 249/250 (99.60%) | 249/249 (100.00%) | 186/250 (74.40%) | 185/186 (99.46%) | 63/63 (100.00%) |
| `projects.updateTemplate` | 568 | 539/568 (94.89%) | 539/539 (100.00%) | 539/539 (100.00%) | 463/568 (81.51%) | 463/463 (100.00%) | 457/457 (100.00%) |
| `projects.updateUserCostRate` | 274 | 274/274 (100.00%) | 274/274 (100.00%) | 274/274 (100.00%) | 135/274 (49.27%) | 135/135 (100.00%) | — |
| `projects.updateUserHourlyRate` | 274 | 274/274 (100.00%) | 274/274 (100.00%) | 274/274 (100.00%) | 134/274 (48.91%) | 134/134 (100.00%) | — |
| `reports.attendance` | 296 | 296/296 (100.00%) | 296/296 (100.00%) | 296/296 (100.00%) | 3/296 (1.01%) | 3/3 (100.00%) | — |
| `reports.detailed` | 5,066 | 4,826/5,066 (95.26%) | 4,826/4,826 (100.00%) | 4,762/4,762 (100.00%) | 4,511/5,066 (89.04%) | 4,511/4,511 (100.00%) | 1,893/1,893 (100.00%) |
| `reports.summary` | 4,910 | 4,830/4,910 (98.37%) | 4,830/4,830 (100.00%) | 4,766/4,766 (100.00%) | 4,511/4,910 (91.87%) | 4,511/4,511 (100.00%) | 1,893/1,893 (100.00%) |
| `reports.weekly` | 4,885 | 4,792/4,885 (98.10%) | 4,792/4,792 (100.00%) | 4,740/4,740 (100.00%) | 4,511/4,885 (92.34%) | 4,511/4,511 (100.00%) | 1,893/1,893 (100.00%) |
| `scheduling.changeRecurringPeriod` | 192 | 185/192 (96.35%) | 185/185 (100.00%) | 185/185 (100.00%) | 0/192 (0.00%) | — | — |
| `scheduling.copy` | 192 | 185/192 (96.35%) | 185/185 (100.00%) | 185/185 (100.00%) | 0/192 (0.00%) | — | — |
| `scheduling.createRecurring` | 363 | 186/363 (51.24%) | 186/186 (100.00%) | 185/185 (100.00%) | 0/363 (0.00%) | — | — |
| `scheduling.deleteRecurring` | 409 | 183/409 (44.74%) | 183/183 (100.00%) | 183/183 (100.00%) | 0/409 (0.00%) | — | — |
| `scheduling.getUserCapacity` | 573 | 573/573 (100.00%) | 573/573 (100.00%) | 573/573 (100.00%) | 163/573 (28.45%) | 163/163 (100.00%) | — |
| `scheduling.getUsersCapacityFiltered` | 268 | 268/268 (100.00%) | 268/268 (100.00%) | 268/268 (100.00%) | 8/268 (2.99%) | 8/8 (100.00%) | — |
| `scheduling.list` | 2,246 | 2,246/2,246 (100.00%) | 2,246/2,246 (100.00%) | 2,246/2,246 (100.00%) | 2,038/2,246 (90.74%) | 2,038/2,038 (100.00%) | 1,900/1,901 (99.95%) |
| `scheduling.listOnProject` | 791 | 763/791 (96.46%) | 763/763 (100.00%) | 763/763 (100.00%) | 384/791 (48.55%) | 384/384 (100.00%) | — |
| `scheduling.listPerProject` | 268 | 268/268 (100.00%) | 268/268 (100.00%) | 268/268 (100.00%) | 136/268 (50.75%) | 136/136 (100.00%) | — |
| `scheduling.publish` | 188 | 181/188 (96.28%) | 181/181 (100.00%) | 181/181 (100.00%) | 0/188 (0.00%) | — | — |
| `scheduling.updateRecurring` | 192 | 183/192 (95.31%) | 183/183 (100.00%) | 183/183 (100.00%) | 0/192 (0.00%) | — | — |
| `schedulingDeprecated.getProjectTotals` | 268 | 268/268 (100.00%) | 268/268 (100.00%) | 268/268 (100.00%) | 136/268 (50.75%) | 136/136 (100.00%) | — |
| `sharedReports.create` | 371 | 348/371 (93.80%) | 348/348 (100.00%) | 347/347 (100.00%) | 344/371 (92.72%) | 344/344 (100.00%) | 197/197 (100.00%) |
| `sharedReports.delete` | 371 | 344/371 (92.72%) | 344/344 (100.00%) | 344/344 (100.00%) | 343/371 (92.45%) | 343/343 (100.00%) | — |
| `sharedReports.list` | 1,589 | 1,589/1,589 (100.00%) | 1,589/1,589 (100.00%) | 1,587/1,587 (100.00%) | 1,578/1,589 (99.31%) | 1,578/1,578 (100.00%) | — |
| `sharedReports.update` | 216 | 206/216 (95.37%) | 206/206 (100.00%) | 206/206 (100.00%) | 202/216 (93.52%) | 202/202 (100.00%) | 55/55 (100.00%) |
| `sharedReports.view` | 4 | 1/4 (25.00%) | 1/1 (100.00%) | 1/1 (100.00%) | 0/4 (0.00%) | — | — |
| `tags.create` | 1,038 | 1,029/1,038 (99.13%) | 1,029/1,029 (100.00%) | 1,036/1,036 (100.00%) | 1,013/1,038 (97.59%) | 1,013/1,013 (100.00%) | 1,004/1,004 (100.00%) |
| `tags.delete` | 1,271 | 1,271/1,271 (100.00%) | 1,269/1,271 (99.84%) | 1,269/1,269 (100.00%) | 1,253/1,271 (98.58%) | 1,251/1,253 (99.84%) | — |
| `tags.get` | 502 | 496/502 (98.80%) | 495/496 (99.80%) | 495/495 (100.00%) | 484/502 (96.41%) | 483/484 (99.79%) | — |
| `tags.list` | 507 | 507/507 (100.00%) | 507/507 (100.00%) | 507/507 (100.00%) | 446/507 (87.97%) | 446/446 (100.00%) | — |
| `tags.update` | 369 | 369/369 (100.00%) | 368/369 (99.73%) | 368/368 (100.00%) | 365/369 (98.92%) | 364/365 (99.73%) | 119/119 (100.00%) |
| `tasks.create` | 1,482 | 1,316/1,482 (88.80%) | 1,315/1,316 (99.92%) | 1,400/1,400 (100.00%) | 1,181/1,482 (79.69%) | 1,180/1,181 (99.92%) | 1,142/1,142 (100.00%) |
| `tasks.delete` | 556 | 556/556 (100.00%) | 556/556 (100.00%) | 514/514 (100.00%) | 410/556 (73.74%) | 410/410 (100.00%) | — |
| `tasks.get` | 827 | 812/827 (98.19%) | 810/812 (99.75%) | 810/810 (100.00%) | 660/827 (79.81%) | 658/660 (99.70%) | 593/595 (99.66%) |
| `tasks.list` | 790 | 782/790 (98.99%) | 782/782 (100.00%) | 782/782 (100.00%) | 548/790 (69.37%) | 548/548 (100.00%) | — |
| `tasks.update` | 779 | 756/779 (97.05%) | 756/756 (100.00%) | 756/756 (100.00%) | 629/779 (80.74%) | 629/629 (100.00%) | 541/570 (94.91%) |
| `tasks.updateBillableRate` | 461 | 386/461 (83.73%) | 386/386 (100.00%) | 461/461 (100.00%) | 184/461 (39.91%) | 184/184 (100.00%) | — |
| `tasks.updateCostRate` | 461 | 386/461 (83.73%) | 386/386 (100.00%) | 461/461 (100.00%) | 185/461 (40.13%) | 185/185 (100.00%) | — |
| `templateDeprecated.createMany` | 207 | 195/207 (94.20%) | 195/195 (100.00%) | 189/189 (100.00%) | 0/207 (0.00%) | — | — |
| `templateDeprecated.delete1` | 203 | 194/203 (95.57%) | 194/194 (100.00%) | 189/189 (100.00%) | 0/203 (0.00%) | — | — |
| `templateDeprecated.getTemplate` | 205 | 195/205 (95.12%) | 194/195 (99.49%) | 189/189 (100.00%) | 0/205 (0.00%) | — | — |
| `templateDeprecated.getTemplates` | 706 | 664/706 (94.05%) | 664/664 (100.00%) | 664/664 (100.00%) | 0/706 (0.00%) | — | — |
| `templateDeprecated.update` | 202 | 194/202 (96.04%) | 194/194 (100.00%) | 189/189 (100.00%) | 0/202 (0.00%) | — | — |
| `timeEntries.create` | 13,086 | 11,680/13,086 (89.26%) | 11,679/11,680 (99.99%) | 11,240/11,240 (100.00%) | 10,381/13,086 (79.33%) | 10,380/10,381 (99.99%) | 9,334/9,358 (99.74%) |
| `timeEntries.createForUser` | 3,117 | 2,407/3,117 (77.22%) | 2,407/2,407 (100.00%) | 2,222/2,222 (100.00%) | 2,127/3,117 (68.24%) | 2,127/2,127 (100.00%) | 1,570/1,571 (99.94%) |
| `timeEntries.delete` | 14,116 | 4,898/14,116 (34.70%) | 4,895/4,898 (99.94%) | 4,895/4,895 (100.00%) | 4,886/14,116 (34.61%) | 4,883/4,886 (99.94%) | — |
| `timeEntries.deleteMany` | 387 | 381/387 (98.45%) | 381/381 (100.00%) | 381/381 (100.00%) | 373/387 (96.38%) | 373/373 (100.00%) | 342/342 (100.00%) |
| `timeEntries.duplicate` | 627 | 597/627 (95.22%) | 597/597 (100.00%) | 545/545 (100.00%) | 578/627 (92.19%) | 578/578 (100.00%) | 519/520 (99.81%) |
| `timeEntries.get` | 6,538 | 5,059/6,538 (77.38%) | 5,052/5,059 (99.86%) | 5,052/5,052 (100.00%) | 5,048/6,538 (77.21%) | 5,041/5,048 (99.86%) | — |
| `timeEntries.getMultipleTimeEntries` | 1,172 | 1,160/1,172 (98.98%) | 1,160/1,160 (100.00%) | 1,160/1,160 (100.00%) | 1,155/1,172 (98.55%) | 1,155/1,155 (100.00%) | — |
| `timeEntries.listForUser` | 15,841 | 14,957/15,841 (94.42%) | 14,957/14,957 (100.00%) | 14,956/14,956 (100.00%) | 14,930/15,841 (94.25%) | 14,930/14,930 (100.00%) | — |
| `timeEntries.listInProgress` | 2,162 | 2,162/2,162 (100.00%) | 2,162/2,162 (100.00%) | 2,162/2,162 (100.00%) | 1,998/2,162 (92.41%) | 1,998/1,998 (100.00%) | — |
| `timeEntries.markInvoiced` | 479 | 467/479 (97.49%) | 467/467 (100.00%) | 467/467 (100.00%) | 467/479 (97.49%) | 467/467 (100.00%) | — |
| `timeEntries.startTimer` | 1,182 | 1,176/1,182 (99.49%) | 1,176/1,176 (100.00%) | 1,175/1,175 (100.00%) | 1,156/1,182 (97.80%) | 1,156/1,156 (100.00%) | 1,046/1,046 (100.00%) |
| `timeEntries.update` | 2,170 | 1,972/2,170 (90.88%) | 1,972/1,972 (100.00%) | 1,992/1,992 (100.00%) | 1,909/2,170 (87.97%) | 1,909/1,909 (100.00%) | 1,547/1,547 (100.00%) |
| `timeEntries.updateForUser` | 2,364 | 2,272/2,364 (96.11%) | 2,271/2,272 (99.96%) | 1,875/1,875 (100.00%) | 2,166/2,364 (91.62%) | 2,166/2,166 (100.00%) | 1,705/1,705 (100.00%) |
| `timeOff.changeTimeOffRequestStatus` | 4 | 4/4 (100.00%) | 4/4 (100.00%) | 4/4 (100.00%) | 0/4 (0.00%) | — | — |
| `timeOff.list` | 268 | 268/268 (100.00%) | 268/268 (100.00%) | 268/268 (100.00%) | 4/268 (1.49%) | 4/4 (100.00%) | — |
| `timeOff.submit` | 4 | 4/4 (100.00%) | 4/4 (100.00%) | 4/4 (100.00%) | 0/4 (0.00%) | — | — |
| `timeOff.submitForUser` | 4 | 4/4 (100.00%) | 4/4 (100.00%) | 4/4 (100.00%) | 0/4 (0.00%) | — | — |
| `timeOff.withdraw` | 4 | 4/4 (100.00%) | 4/4 (100.00%) | 4/4 (100.00%) | 0/4 (0.00%) | — | — |
| `timeOffPolicies.create` | 625 | 371/625 (59.36%) | 371/371 (100.00%) | 386/386 (100.00%) | 0/625 (0.00%) | — | — |
| `timeOffPolicies.delete` | 404 | 374/404 (92.57%) | 374/374 (100.00%) | 381/381 (100.00%) | 363/404 (89.85%) | 363/363 (100.00%) | — |
| `timeOffPolicies.get` | 473 | 425/473 (89.85%) | 425/425 (100.00%) | 425/425 (100.00%) | 414/473 (87.53%) | 414/414 (100.00%) | 261/261 (100.00%) |
| `timeOffPolicies.list` | 283 | 283/283 (100.00%) | 283/283 (100.00%) | 283/283 (100.00%) | 272/283 (96.11%) | 272/272 (100.00%) | — |
| `timeOffPolicies.update` | 226 | 213/226 (94.25%) | 213/213 (100.00%) | 220/220 (100.00%) | 0/226 (0.00%) | — | — |
| `timeOffPolicies.updateStatus` | 404 | 374/404 (92.57%) | 374/374 (100.00%) | 381/381 (100.00%) | 363/404 (89.85%) | 363/363 (100.00%) | 210/210 (100.00%) |
| `userGroups.addMembers` | 4 | 4/4 (100.00%) | 4/4 (100.00%) | 4/4 (100.00%) | 0/4 (0.00%) | — | — |
| `userGroups.create` | 579 | 523/579 (90.33%) | 523/523 (100.00%) | 529/529 (100.00%) | 519/579 (89.64%) | 519/519 (100.00%) | 359/359 (100.00%) |
| `userGroups.delete` | 579 | 521/579 (89.98%) | 521/521 (100.00%) | 527/527 (100.00%) | 517/579 (89.29%) | 517/517 (100.00%) | — |
| `userGroups.list` | 4,519 | 4,519/4,519 (100.00%) | 4,519/4,519 (100.00%) | 4,519/4,519 (100.00%) | 4,497/4,519 (99.51%) | 4,497/4,497 (100.00%) | — |
| `userGroups.removeMember` | 4 | 4/4 (100.00%) | 4/4 (100.00%) | 4/4 (100.00%) | 0/4 (0.00%) | — | — |
| `userGroups.update` | 228 | 213/228 (93.42%) | 213/213 (100.00%) | 219/219 (100.00%) | 210/228 (92.11%) | 210/210 (100.00%) | 50/50 (100.00%) |
| `users.filterWorkspaceUsers` | 296 | 296/296 (100.00%) | 296/296 (100.00%) | 296/296 (100.00%) | 3/296 (1.01%) | 3/3 (100.00%) | — |
| `users.findUserTeamManagers` | 759 | 750/759 (98.81%) | 750/750 (100.00%) | 750/750 (100.00%) | 470/759 (61.92%) | 470/470 (100.00%) | — |
| `users.getCurrentUser` | 16 | 16/16 (100.00%) | 16/16 (100.00%) | 16/16 (100.00%) | 0/16 (0.00%) | — | — |
| `users.giveRole` | 4 | 4/4 (100.00%) | 4/4 (100.00%) | 4/4 (100.00%) | 0/4 (0.00%) | — | — |
| `users.list` | 1,678 | 1,670/1,678 (99.52%) | 1,670/1,670 (100.00%) | 1,670/1,670 (100.00%) | 826/1,678 (49.23%) | 826/826 (100.00%) | — |
| `users.removeRole` | 4 | 4/4 (100.00%) | 4/4 (100.00%) | 4/4 (100.00%) | 0/4 (0.00%) | — | — |
| `users.updateUserCustomFieldValue` | 433 | 412/433 (95.15%) | 412/412 (100.00%) | 424/424 (100.00%) | 412/433 (95.15%) | 412/412 (100.00%) | 100/100 (100.00%) |
| `webhooks.create` | 357 | 317/357 (88.80%) | 317/317 (100.00%) | 324/324 (100.00%) | 85/357 (23.81%) | 85/85 (100.00%) | — |
| `webhooks.delete` | 357 | 314/357 (87.96%) | 314/314 (100.00%) | 321/321 (100.00%) | 310/357 (86.83%) | 310/310 (100.00%) | — |
| `webhooks.get` | 521 | 460/521 (88.29%) | 460/460 (100.00%) | 467/467 (100.00%) | 453/521 (86.95%) | 453/453 (100.00%) | — |
| `webhooks.getWebhookEventStatusesWithLatestLog` | 391 | 343/391 (87.72%) | 343/343 (100.00%) | 350/350 (100.00%) | 339/391 (86.70%) | 339/339 (100.00%) | — |
| `webhooks.list` | 2,429 | 2,102/2,429 (86.54%) | 2,100/2,102 (99.90%) | 2,104/2,104 (100.00%) | 1,773/2,429 (72.99%) | 1,771/1,773 (99.89%) | — |
| `webhooks.listForAddon` | 144 | 118/144 (81.94%) | 118/118 (100.00%) | 118/118 (100.00%) | 0/144 (0.00%) | — | — |
| `webhooks.searchLogs` | 390 | 346/390 (88.72%) | 346/346 (100.00%) | 353/353 (100.00%) | 342/390 (87.69%) | 342/342 (100.00%) | — |
| `webhooks.update` | 129 | 117/129 (90.70%) | 117/117 (100.00%) | 124/124 (100.00%) | 85/129 (65.89%) | 85/85 (100.00%) | — |
| `webhooks.updateToken` | 129 | 118/129 (91.47%) | 118/118 (100.00%) | 123/123 (100.00%) | 112/129 (86.82%) | 112/112 (100.00%) | 29/29 (100.00%) |
| `workspaces.get` | 2,651 | 1,841/2,651 (69.45%) | 1,841/1,841 (100.00%) | 1,841/1,841 (100.00%) | 1,367/2,651 (51.57%) | 1,367/1,367 (100.00%) | — |
| `workspaces.list` | 16 | 16/16 (100.00%) | 16/16 (100.00%) | 16/16 (100.00%) | 0/16 (0.00%) | — | — |
| `workspaces.updateBillableRate` | 5 | 4/5 (80.00%) | 4/4 (100.00%) | 4/4 (100.00%) | 0/5 (0.00%) | — | — |
| `workspaces.updateCostRate` | 5 | 4/5 (80.00%) | 4/4 (100.00%) | 4/4 (100.00%) | 0/5 (0.00%) | — | — |
| `workspaces.updateUserCostRate` | 4 | 3/4 (75.00%) | 3/3 (100.00%) | 3/3 (100.00%) | 0/4 (0.00%) | — | — |
| `workspaces.updateUserHourlyRate` | 8 | 6/8 (75.00%) | 6/6 (100.00%) | 6/6 (100.00%) | 0/8 (0.00%) | — | — |
| `workspaces.updateUserStatus` | 4 | 3/4 (75.00%) | 3/3 (100.00%) | 3/3 (100.00%) | 0/4 (0.00%) | — | — |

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

The separate [NEW_TAG delivery](../wrapper/tests/fixtures/webhook-events/new-tag.json) matched **1/1** recorded deliveries. The local receiver checks the header names, event, content type, action URL, token relationship, presence of an idempotency key and the new tag’s fields. It excludes the four constructed examples and does not add deliveries to the HTTP denominator.

The older manifest lists 134 successful operations. Its campaign receipt summarizes the same work and counts 2 deferred probe failures. The differential receipt lists 18 checked and 26 skipped operations. The repository also contains 5 golden fixtures and 3 replay examples.

<!-- emulator-agreement:end -->

Coverage divides comparable rows by **all rows**. Agreement divides exact matches by comparable rows. A dash means there was no comparison. Skipped prerequisites, connection failures and unmodeled requests all remain in the row count. An unknown answer never earns a match.

The historical matrix and training pool measure consistency with known examples. Interrupted training runs remain outside the training pool. Other recordings cover workflows such as sync and planning.

The held-out row includes every validation attempt, including interrupted or superseded runs, setup requests and report-subject verification. A labeled sweep profile tests a new settings combination across the primary run, supplements, manager settings and audit checks. The benchmark rejects held-out files in the emulator's declared evidence, compiled settings comparisons or an answer's source.

Workspace settings come from an earlier owner read. When the same caller previously read a complete settings response on this profile, the benchmark uses that response for their own requests. Rate visibility can vary by actor. Changing workspace, plan or profile clears all caller overrides.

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
- Where the model includes [one-minute report controls](./testkit.md#one-minute-time-reports), the response metric also checks the complete retained totals, details, nested groups, daily values and visibility of monetary fields. It checks `Last-Page` when recorded. Only earlier workspace and roster reads can establish the single USD currency, active users and role assignments. Each comparable report counts once, regardless of its number of fields.

## Evidence limits

Each recording starts with an empty history. The first workspace read establishes the plan and settings for later calls. Prior successful reads and writes supply local targets, including the owner identified by the roster and the users identified by their own entries. A stale list cannot restore a deleted record. When the recorder masks an empty timer description as `Example`, a matching earlier POST with a confirmed omission preserves the blank. The model receives no current response, expected status, outcome annotation or source pointer. Each fetch starts from the preceding recorded state. This measures one request at a time and cannot guarantee a full workflow.

The benchmark checks each established caller against any earlier roster entry. A user filter or manager lookup that omits roles can preserve an earlier verified assignment. Missing roles alone never establish membership. When a manager's grant concerns another user, the benchmark binds it to the target in the request or a previously confirmed record.

Field setup controls use only verified training files that supply SDK evidence. Additional owner operations require the exact earlier trial settings, field state and request shape. A conflicting HTTP outcome or field definition vetoes that control for the profile. In one profile, a project list omitted a newly assigned field. The subsequent read with an explicit `VISIBLE` filter found it. The benchmark keeps the original miss. The transport abstains when a project manager's assignment list is missing.

The recorder omits dropdown choices and project defaults. The emulator uses the [guarded choice shape](../scripts/live/elevation-entry-field.mjs) and remembers the caller's default after a successful [project patch](../scripts/live/elevation-crud.mjs). A redacted request without the required choices cannot run as a dropdown write. The benchmark never compares the omitted values.

The [completed entry controls](./testkit.md#completed-entries) use only registered training recordings that supply SDK evidence. For a manual POST the build checks the saved user against the preceding roster, verifies the earlier project, task and tag, and retains separate controls for the submitted and stored billing flags. The request predictor can answer a self POST before the caller's ID is known. Fetch still requires an established identity. For an extra owner DELETE the model requires a matching snapshot from that owner's successful earlier read or edit. Another caller's read cannot supply it. A successful edit by any user invalidates the previous snapshot. The benchmark validates both training references and their order. A conflicting outcome disqualifies that extra control. Interrupted and held-out recordings remain comparison inputs only.

For the [Force timer comparison](./testkit.md#force-timer), the client recorded `observed.startOffsetMs` just before sending the POST. Adding it to the requested start reconstructs the local dispatch instant. The benchmark checks it against the run start, the request fields and the control label. Only the current UTC second and exactly 65 seconds earlier qualify. A missing or conflicting measurement leaves the comparison unanswered. The emulator receives the reconstructed clock, with no response timestamp or raw observation. This tests the two recorded starts and cannot establish Clockify's server clock or its tolerance for other offsets.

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
