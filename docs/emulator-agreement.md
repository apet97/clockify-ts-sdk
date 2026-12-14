# Clockify emulator agreement

The [offline benchmark](../scripts/emulator-agreement.mjs) scores the [testkit emulator](../testkit/README.md) against every row in the [historical role matrix](../spec/evidence/role-access-matrix.json) and every registered [workspace recording](../spec/evidence/live-probe-ledger.json). Each row counts once in each metric. The [machine-readable results](../spec/evidence/emulator-agreement.json) include a line for every recording, per-role counts, reasons for abstention and row pointers for every disagreement. The disagreement table shows a model or fetch status only when it differs from the recorded one.

<!-- emulator-agreement:start -->

| Recording pool | Rows | HTTP coverage | Exact HTTP | Support or restriction | Numeric error code |
|---|---:|---:|---:|---:|---:|
| Historical role matrix | 1,211 | 1,125/1,211 (92.90%) | 1,125/1,125 (100.00%) | 1,125/1,125 (100.00%) | 365/365 (100.00%) |
| Training pool | 100,065 | 90,754/100,065 (90.70%) | 90,747/90,754 (99.99%) | 90,404/90,404 (100.00%) | 18,539/18,539 (100.00%) |
| Interrupted training runs | 27,931 | 24,766/27,931 (88.67%) | 24,748/24,766 (99.93%) | 24,773/24,773 (100.00%) | 5,551/5,551 (100.00%) |
| Held-out recordings | 42,625 | 32,554/42,625 (76.37%) | 32,537/32,554 (99.95%) | 32,260/32,260 (100.00%) | 4,856/4,856 (100.00%) |
| Timing experiments | 783 | 780/783 (99.62%) | 778/780 (99.74%) | 778/778 (100.00%) | — |
| Other recordings | 545 | 509/545 (93.39%) | 509/509 (100.00%) | 509/509 (100.00%) | — |
| **All rows** | 173,160 | 150,488/173,160 (86.91%) | 150,444/150,488 (99.97%) | 149,849/149,849 (100.00%) | 29,311/29,311 (100.00%) |

Across all rows, the model matched HTTP on **150,444/173,160 (86.88%)**. Support was comparable on 149,849/173,160 (86.54%).

Of 173,126 recorded HTTP replies, 22,638 had no HTTP prediction. A further 34 rows had no reply or a missing prerequisite.

The table includes every unscored HTTP row. It identifies one gap per request. More evidence may still be needed after that gap is filled.

| Missing evidence or response | Rows | Example |
|---|---:|---|
| Request or target outside the model | 8,299 | [Row 3](../spec/evidence/cassettes/elevation/capabilities-approved-20261213051250912.json) |
| Owner deletion without a current owner read or edit of the entry | 6,548 | [Row 15](../spec/evidence/cassettes/elevation/capabilities-baseline-20261213022250935.json) |
| No matching role, settings and target | 6,225 | [Row 44](../spec/evidence/cassettes/elevation/capabilities-access-20261213082625980.json) |
| No earlier workspace read | 765 | [Row 0](../spec/evidence/cassettes/elevation/capabilities-access-20261213044014330.json) |
| No established HTTP status | 722 | [Row 179](../spec/evidence/role-access-matrix.json) |
| Historical case without a measured outcome | 58 | [Row 18](../spec/evidence/role-access-matrix.json) |
| Missing prerequisite | 27 | [Row 107](../spec/evidence/role-access-matrix.json) |
| Weekly report without a verified caller | 12 | [Row 26](../spec/evidence/cassettes/elevation/reports-measures-20261213050121455.json) |
| Unmeasured weekly report request | 8 | [Row 87](../spec/evidence/cassettes/elevation/capabilities-sweep-baseline-20261213213822215.json) |
| No HTTP reply | 7 | [Row 28](../spec/evidence/cassettes/elevation/capabilities-hook-rotate-20261213063519676.json) |
| Missing or contradictory request facts | 1 | [Row 8](../spec/evidence/cassettes/elevation/capabilities-sweep-timer-only-20261214062743891.json) |

Disagreements affected 44 HTTP predictions, 0 support outcomes, 0 numeric codes, 42 in-memory fetches and 459 response projections. A row can differ in more than one comparison.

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
| `projects.get` | 379 | 200 | — | — | `duration` | [Row 741](../spec/evidence/cassettes/elevation/capabilities-sweep-member-project-info-off-20261214041339747.json) |
| `clients.delete` | 1 | 400 | 200 | 200 | http, transport | [Row 1321](../spec/evidence/cassettes/elevation/capabilities-sweep-member-projects-off-20261214025524981.json) |
| `expenses.get` | 1 | 404 | 200 | 200 | http, transport | [Row 1246](../spec/evidence/cassettes/elevation/capabilities-sweep-member-rates-on-20261214044552030.json) |
| `timeEntries.create` | 1 | 400 | 201 | 201 | http, transport | [Row 271](../spec/evidence/cassettes/elevation/capabilities-sweep-member-reports-off-20261214034751591.json) |
| `expenseCategories.delete` | 2 | 400 | 204 | 204 | http, transport | [Row 1205](../spec/evidence/cassettes/elevation/capabilities-sweep-member-team-off-20261214043038309.json) |
| `projects.delete` | 4 | 400 | 200 | 200 | http, transport | [Row 1845](../spec/evidence/cassettes/elevation/capabilities-sweep-private-default-20261213232424529.json) |
| `tasks.create` | 1 | 400 | 201 | 201 | http, transport | [Row 4](../spec/evidence/cassettes/elevation/capabilities-sweep-reference-entries-20261214003500496.json) |
| `projects.update` | 1 | 400 | 200 | 200 | http, transport | [Row 5](../spec/evidence/cassettes/elevation/capabilities-sweep-reference-entries-20261214003500496.json) |
| `timeEntries.create` | 22 | 201 | — | — | `customFieldValues` | [Row 125](../spec/evidence/cassettes/elevation/capabilities-sweep-reference-field-checkbox-20261214005442032.json) |
| `timeEntries.createForUser` | 1 | 201 | — | — | `customFieldValues` | [Row 370](../spec/evidence/cassettes/elevation/capabilities-sweep-reference-field-checkbox-20261214005442032.json) |
| `timeEntries.delete` | 3 | 400 | 204 | 204 | http, transport | [Row 371](../spec/evidence/cassettes/elevation/capabilities-sweep-reference-field-checkbox-20261214005442032.json) |
| `customFields.listForWorkspace` | 2 | 200 | — | — | `length` | [Row 375](../spec/evidence/cassettes/elevation/capabilities-sweep-reference-field-checkbox-20261214005442032.json) |
| `timeEntries.get` | 6 | 400 | 200 | 200 | http, transport | [Row 11](../spec/evidence/cassettes/elevation/capabilities-sweep-round-six-minutes-domains-20261214082109225.json) |
| `tags.get` | 1 | 500 | 200 | 200 | http, transport | [Row 263](../spec/evidence/cassettes/elevation/capabilities-sweep-round-up-core-20261214082906271.json) |
| `projects.updateMemberships` | 1 | 500 | 200 | 200 | http, transport | [Row 869](../spec/evidence/cassettes/elevation/capabilities-sweep-round-up-core-20261214084419020.json) |
| `projects.get` | 2 | 404 | 200 | 200 | http, transport | [Row 901](../spec/evidence/cassettes/elevation/capabilities-sweep-round-up-core-20261214084858367.json) |
| `expenseCategories.archive` | 1 | 200 | — | — | `name` | [Row 1190](../spec/evidence/cassettes/elevation/capabilities-sweep-wide-members-dashboard-20261214065611929.json) |
| `tasks.update` | 21 | 200 | — | — | `billable` | [Row 132](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-a-entities-20261214101933105.json) |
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
| Held-out recordings | 28,234/42,625 (66.24%) | 28,217/28,234 (99.94%) | 9,194/9,628 (95.49%) |
| Timing experiments | 710/783 (90.68%) | 708/710 (99.72%) | 274/274 (100.00%) |
| Other recordings | 383/545 (70.28%) | 383/383 (100.00%) | 80/80 (100.00%) |
| **All rows** | 128,400/173,160 (74.15%) | 128,358/128,400 (99.97%) | 52,835/53,294 (99.14%) |

The response comparisons above include these one-minute report checks.

| Report response fields | Summary | Detailed | Weekly |
|---|---:|---:|---:|
| Training pool | 1,145/1,145 (100.00%) | 1,145/1,145 (100.00%) | 1,145/1,145 (100.00%) |
| Interrupted training runs | 560/560 (100.00%) | 560/560 (100.00%) | 560/560 (100.00%) |
| Held-out recordings | 160/160 (100.00%) | 160/160 (100.00%) | 160/160 (100.00%) |

| Validation profile | Files | Rows | HTTP coverage | Exact HTTP | Support or restriction |
|---|---:|---:|---:|---:|---:|
| holdout-a | 31 | 9825 | 8,399/9,825 (85.49%) | 8,392/8,399 (99.92%) | 8,229/8,229 (100.00%) |
| holdout-b | 29 | 9212 | 7,558/9,212 (82.05%) | 7,556/7,558 (99.97%) | 7,374/7,374 (100.00%) |
| holdout-c | 31 | 9698 | 6,948/9,698 (71.64%) | 6,944/6,948 (99.94%) | 6,986/6,986 (100.00%) |
| holdout-d | 36 | 10585 | 7,586/10,585 (71.67%) | 7,582/7,586 (99.95%) | 7,612/7,612 (100.00%) |

<details>
<summary>Agreement by SDK operation (169 recorded)</summary>

Coverage counts predictions against every recorded attempt for that operation. Agreement counts matches among comparable results. A dash means there was no comparison.

| Operation | Rows | HTTP coverage | Exact HTTP | Support or restriction | Fetch coverage | Exact fetch HTTP | Response fields |
|---|---:|---:|---:|---:|---:|---:|---:|
| `approvals.list` | 934 | 934/934 (100.00%) | 934/934 (100.00%) | 934/934 (100.00%) | 428/934 (45.82%) | 428/428 (100.00%) | — |
| `approvals.resubmit` | 12 | 8/12 (66.67%) | 8/8 (100.00%) | 8/8 (100.00%) | 0/12 (0.00%) | — | — |
| `approvals.resubmitForUser` | 8 | 4/8 (50.00%) | 4/4 (100.00%) | 4/4 (100.00%) | 0/8 (0.00%) | — | — |
| `approvals.submit` | 7 | 7/7 (100.00%) | 7/7 (100.00%) | 7/7 (100.00%) | 0/7 (0.00%) | — | — |
| `approvals.submitForUser` | 4 | 4/4 (100.00%) | 4/4 (100.00%) | 4/4 (100.00%) | 0/4 (0.00%) | — | — |
| `approvals.submitForUserWithType` | 4 | 4/4 (100.00%) | 4/4 (100.00%) | 4/4 (100.00%) | 0/4 (0.00%) | — | — |
| `approvals.submitWithType` | 4 | 4/4 (100.00%) | 4/4 (100.00%) | 4/4 (100.00%) | 0/4 (0.00%) | — | — |
| `approvals.updateStatus` | 26 | 24/26 (92.31%) | 24/24 (100.00%) | 24/24 (100.00%) | 0/26 (0.00%) | — | — |
| `auditLogReport.search` | 21 | 0/21 (0.00%) | — | 16/16 (100.00%) | 0/21 (0.00%) | — | — |
| `balanceAssignment.createBalanceAssignment` | 4 | 4/4 (100.00%) | 4/4 (100.00%) | 4/4 (100.00%) | 0/4 (0.00%) | — | — |
| `balanceAssignment.deleteBalanceAssignment` | 4 | 4/4 (100.00%) | 4/4 (100.00%) | 4/4 (100.00%) | 0/4 (0.00%) | — | — |
| `balanceAssignment.getBalanceAssignmentsForUserAndPolicy` | 444 | 418/444 (94.14%) | 418/418 (100.00%) | 418/418 (100.00%) | 403/444 (90.77%) | 403/403 (100.00%) | 306/306 (100.00%) |
| `balanceAssignment.updateBalanceAssignment` | 4 | 4/4 (100.00%) | 4/4 (100.00%) | 4/4 (100.00%) | 0/4 (0.00%) | — | — |
| `balances.getForUser` | 520 | 520/520 (100.00%) | 520/520 (100.00%) | 520/520 (100.00%) | 132/520 (25.38%) | 132/132 (100.00%) | — |
| `balances.listForPolicy` | 222 | 209/222 (94.14%) | 209/209 (100.00%) | 209/209 (100.00%) | 198/222 (89.19%) | 198/198 (100.00%) | 47/47 (100.00%) |
| `balances.update` | 4 | 4/4 (100.00%) | 4/4 (100.00%) | 4/4 (100.00%) | 0/4 (0.00%) | — | — |
| `clients.create` | 742 | 692/742 (93.26%) | 692/692 (100.00%) | 730/730 (100.00%) | 685/742 (92.32%) | 685/685 (100.00%) | 669/669 (100.00%) |
| `clients.delete` | 974 | 974/974 (100.00%) | 973/974 (99.90%) | 964/964 (100.00%) | 962/974 (98.77%) | 961/962 (99.90%) | — |
| `clients.get` | 706 | 700/706 (99.15%) | 700/700 (100.00%) | 700/700 (100.00%) | 673/706 (95.33%) | 673/673 (100.00%) | — |
| `clients.list` | 623 | 623/623 (100.00%) | 623/623 (100.00%) | 623/623 (100.00%) | 566/623 (90.85%) | 566/566 (100.00%) | — |
| `clients.update` | 1,050 | 1,050/1,050 (100.00%) | 1,048/1,050 (99.81%) | 1,048/1,048 (100.00%) | 1,037/1,050 (98.76%) | 1,035/1,037 (99.81%) | 792/792 (100.00%) |
| `customFields.createForWorkspace` | 1,091 | 954/1,091 (87.44%) | 954/954 (100.00%) | 957/957 (100.00%) | 954/1,091 (87.44%) | 954/954 (100.00%) | 811/811 (100.00%) |
| `customFields.deleteForWorkspace` | 1,091 | 948/1,091 (86.89%) | 948/948 (100.00%) | 951/951 (100.00%) | 944/1,091 (86.53%) | 944/944 (100.00%) | — |
| `customFields.listForProject` | 2,296 | 1,617/2,296 (70.43%) | 1,617/1,617 (100.00%) | 1,613/1,613 (100.00%) | 1,480/2,296 (64.46%) | 1,480/1,480 (100.00%) | 932/933 (99.89%) |
| `customFields.listForWorkspace` | 5,664 | 4,607/5,664 (81.34%) | 4,607/4,607 (100.00%) | 4,607/4,607 (100.00%) | 4,441/5,664 (78.41%) | 4,441/4,441 (100.00%) | 3,422/3,424 (99.94%) |
| `customFields.removeFromProject` | 641 | 566/641 (88.30%) | 566/566 (100.00%) | 515/515 (100.00%) | 409/641 (63.81%) | 409/409 (100.00%) | 51/51 (100.00%) |
| `customFields.updateForProject` | 953 | 878/953 (92.13%) | 878/878 (100.00%) | 877/877 (100.00%) | 776/953 (81.43%) | 776/776 (100.00%) | 576/576 (100.00%) |
| `customFields.updateForWorkspace` | 292 | 201/292 (68.84%) | 201/201 (100.00%) | 204/204 (100.00%) | 201/292 (68.84%) | 201/201 (100.00%) | 58/58 (100.00%) |
| `entityChangesExperimental.listCreated` | 793 | 793/793 (100.00%) | 793/793 (100.00%) | 793/793 (100.00%) | 486/793 (61.29%) | 486/486 (100.00%) | — |
| `entityChangesExperimental.listDeleted` | 794 | 794/794 (100.00%) | 794/794 (100.00%) | 793/793 (100.00%) | 486/794 (61.21%) | 486/486 (100.00%) | — |
| `entityChangesExperimental.listUpdated` | 797 | 797/797 (100.00%) | 797/797 (100.00%) | 797/797 (100.00%) | 486/797 (60.98%) | 486/486 (100.00%) | — |
| `expenseCategories.archive` | 544 | 507/544 (93.20%) | 507/507 (100.00%) | 507/507 (100.00%) | 497/544 (91.36%) | 497/497 (100.00%) | 326/327 (99.69%) |
| `expenseCategories.create` | 544 | 507/544 (93.20%) | 507/507 (100.00%) | 507/507 (100.00%) | 503/544 (92.46%) | 503/503 (100.00%) | 333/333 (100.00%) |
| `expenseCategories.delete` | 546 | 509/546 (93.22%) | 507/509 (99.61%) | 507/507 (100.00%) | 494/546 (90.48%) | 492/494 (99.60%) | — |
| `expenseCategories.list` | 328 | 328/328 (100.00%) | 328/328 (100.00%) | 328/328 (100.00%) | 303/328 (92.38%) | 303/303 (100.00%) | 20/20 (100.00%) |
| `expenseCategories.update` | 235 | 224/235 (95.32%) | 224/224 (100.00%) | 224/224 (100.00%) | 220/235 (93.62%) | 220/220 (100.00%) | 50/50 (100.00%) |
| `expenseReport.generateDetailedReportV1` | 252 | 252/252 (100.00%) | 252/252 (100.00%) | 252/252 (100.00%) | 0/252 (0.00%) | — | — |
| `expenses.create` | 927 | 799/927 (86.19%) | 799/799 (100.00%) | 799/799 (100.00%) | 0/927 (0.00%) | — | — |
| `expenses.delete` | 754 | 632/754 (83.82%) | 632/632 (100.00%) | 632/632 (100.00%) | 616/754 (81.70%) | 616/616 (100.00%) | — |
| `expenses.downloadReceipt` | 220 | 211/220 (95.91%) | 211/211 (100.00%) | 207/207 (100.00%) | 111/220 (50.45%) | 111/111 (100.00%) | — |
| `expenses.get` | 875 | 717/875 (81.94%) | 715/717 (99.72%) | 715/715 (100.00%) | 705/875 (80.57%) | 703/705 (99.72%) | 677/677 (100.00%) |
| `expenses.list` | 552 | 522/552 (94.57%) | 522/522 (100.00%) | 522/522 (100.00%) | 12/552 (2.17%) | 12/12 (100.00%) | — |
| `expenses.update` | 484 | 451/484 (93.18%) | 451/451 (100.00%) | 451/451 (100.00%) | 0/484 (0.00%) | — | — |
| `holidays.create` | 585 | 498/585 (85.13%) | 498/498 (100.00%) | 510/510 (100.00%) | 498/585 (85.13%) | 498/498 (100.00%) | 189/189 (100.00%) |
| `holidays.delete` | 365 | 337/365 (92.33%) | 337/337 (100.00%) | 343/343 (100.00%) | 337/365 (92.33%) | 337/337 (100.00%) | 188/188 (100.00%) |
| `holidays.list` | 2,011 | 2,011/2,011 (100.00%) | 2,011/2,011 (100.00%) | 2,010/2,010 (100.00%) | 2,002/2,011 (99.55%) | 2,002/2,002 (100.00%) | — |
| `holidays.listInPeriod` | 562 | 562/562 (100.00%) | 562/562 (100.00%) | 562/562 (100.00%) | 0/562 (0.00%) | — | — |
| `holidays.update` | 208 | 196/208 (94.23%) | 196/196 (100.00%) | 202/202 (100.00%) | 196/208 (94.23%) | 196/196 (100.00%) | 47/47 (100.00%) |
| `invoiceItems.create` | 392 | 214/392 (54.59%) | 214/214 (100.00%) | 220/220 (100.00%) | 0/392 (0.00%) | — | — |
| `invoiceItems.delete` | 387 | 210/387 (54.26%) | 210/210 (100.00%) | 216/216 (100.00%) | 0/387 (0.00%) | — | — |
| `invoiceItems.import` | 211 | 202/211 (95.73%) | 202/202 (100.00%) | 206/206 (100.00%) | 0/211 (0.00%) | — | — |
| `invoicePayments.create` | 1 | 1/1 (100.00%) | 1/1 (100.00%) | 1/1 (100.00%) | 0/1 (0.00%) | — | — |
| `invoicePayments.delete` | 1 | 1/1 (100.00%) | 1/1 (100.00%) | 1/1 (100.00%) | 0/1 (0.00%) | — | — |
| `invoicePayments.list` | 930 | 570/930 (61.29%) | 570/570 (100.00%) | 576/576 (100.00%) | 360/930 (38.71%) | 360/360 (100.00%) | 352/352 (100.00%) |
| `invoiceSettings.get` | 252 | 252/252 (100.00%) | 252/252 (100.00%) | 252/252 (100.00%) | 191/252 (75.79%) | 191/191 (100.00%) | — |
| `invoices.create` | 630 | 215/630 (34.13%) | 215/215 (100.00%) | 221/221 (100.00%) | 0/630 (0.00%) | — | — |
| `invoices.delete` | 679 | 437/679 (64.36%) | 437/437 (100.00%) | 443/443 (100.00%) | 231/679 (34.02%) | 231/231 (100.00%) | — |
| `invoices.duplicate` | 222 | 211/222 (95.05%) | 211/211 (100.00%) | 217/217 (100.00%) | 0/222 (0.00%) | — | — |
| `invoices.export` | 221 | 210/221 (95.02%) | 210/210 (100.00%) | 216/216 (100.00%) | 0/221 (0.00%) | — | — |
| `invoices.filter` | 521 | 507/521 (97.31%) | 507/507 (100.00%) | 507/507 (100.00%) | 437/521 (83.88%) | 437/437 (100.00%) | 248/248 (100.00%) |
| `invoices.get` | 2,005 | 572/2,005 (28.53%) | 572/572 (100.00%) | 578/578 (100.00%) | 360/2,005 (17.96%) | 360/360 (100.00%) | 352/352 (100.00%) |
| `invoices.list` | 267 | 256/267 (95.88%) | 256/256 (100.00%) | 256/256 (100.00%) | 191/267 (71.54%) | 191/191 (100.00%) | — |
| `invoices.update` | 222 | 211/222 (95.05%) | 211/211 (100.00%) | 217/217 (100.00%) | 0/222 (0.00%) | — | — |
| `invoices.updateStatus` | 213 | 203/213 (95.31%) | 203/203 (100.00%) | 207/207 (100.00%) | 198/213 (92.96%) | 198/198 (100.00%) | — |
| `memberProfiles.get` | 2,297 | 2,297/2,297 (100.00%) | 2,297/2,297 (100.00%) | 2,297/2,297 (100.00%) | 2,284/2,297 (99.43%) | 2,284/2,284 (100.00%) | 1,669/1,669 (100.00%) |
| `memberProfiles.update` | 424 | 404/424 (95.28%) | 404/404 (100.00%) | 404/404 (100.00%) | 396/424 (93.40%) | 396/396 (100.00%) | 96/96 (100.00%) |
| `projects.create` | 2,984 | 2,591/2,984 (86.83%) | 2,591/2,591 (100.00%) | 2,805/2,805 (100.00%) | 2,581/2,984 (86.49%) | 2,581/2,581 (100.00%) | 2,566/2,566 (100.00%) |
| `projects.createFromTemplate` | 247 | 236/247 (95.55%) | 236/236 (100.00%) | 236/236 (100.00%) | 0/247 (0.00%) | — | — |
| `projects.delete` | 3,481 | 3,359/3,481 (96.50%) | 3,355/3,359 (99.88%) | 3,337/3,337 (100.00%) | 2,462/3,481 (70.73%) | 2,458/2,462 (99.84%) | — |
| `projects.get` | 7,913 | 7,876/7,913 (99.53%) | 7,867/7,876 (99.89%) | 7,867/7,867 (100.00%) | 7,656/7,913 (96.75%) | 7,647/7,656 (99.88%) | 6,928/7,307 (94.81%) |
| `projects.list` | 1,723 | 1,723/1,723 (100.00%) | 1,723/1,723 (100.00%) | 1,723/1,723 (100.00%) | 1,397/1,723 (81.08%) | 1,397/1,397 (100.00%) | — |
| `projects.setMembers` | 257 | 257/257 (100.00%) | 257/257 (100.00%) | 256/256 (100.00%) | 185/257 (71.98%) | 185/185 (100.00%) | 64/64 (100.00%) |
| `projects.update` | 3,580 | 3,519/3,580 (98.30%) | 3,518/3,519 (99.97%) | 3,518/3,518 (100.00%) | 3,320/3,580 (92.74%) | 3,319/3,320 (99.97%) | 3,115/3,142 (99.14%) |
| `projects.updateEstimate` | 367 | 367/367 (100.00%) | 367/367 (100.00%) | 367/367 (100.00%) | 171/367 (46.59%) | 171/171 (100.00%) | — |
| `projects.updateMemberships` | 246 | 246/246 (100.00%) | 245/246 (99.59%) | 245/245 (100.00%) | 183/246 (74.39%) | 182/183 (99.45%) | 62/62 (100.00%) |
| `projects.updateTemplate` | 552 | 523/552 (94.75%) | 523/523 (100.00%) | 523/523 (100.00%) | 449/552 (81.34%) | 449/449 (100.00%) | 443/443 (100.00%) |
| `projects.updateUserCostRate` | 270 | 270/270 (100.00%) | 270/270 (100.00%) | 270/270 (100.00%) | 133/270 (49.26%) | 133/133 (100.00%) | — |
| `projects.updateUserHourlyRate` | 270 | 270/270 (100.00%) | 270/270 (100.00%) | 270/270 (100.00%) | 132/270 (48.89%) | 132/132 (100.00%) | — |
| `reports.attendance` | 292 | 292/292 (100.00%) | 292/292 (100.00%) | 292/292 (100.00%) | 2/292 (0.68%) | 2/2 (100.00%) | — |
| `reports.detailed` | 4,850 | 4,698/4,850 (96.87%) | 4,698/4,698 (100.00%) | 4,648/4,648 (100.00%) | 4,411/4,850 (90.95%) | 4,411/4,411 (100.00%) | 1,865/1,865 (100.00%) |
| `reports.summary` | 4,782 | 4,702/4,782 (98.33%) | 4,702/4,702 (100.00%) | 4,652/4,652 (100.00%) | 4,411/4,782 (92.24%) | 4,411/4,411 (100.00%) | 1,865/1,865 (100.00%) |
| `reports.weekly` | 4,757 | 4,664/4,757 (98.04%) | 4,664/4,664 (100.00%) | 4,626/4,626 (100.00%) | 4,411/4,757 (92.73%) | 4,411/4,411 (100.00%) | 1,865/1,865 (100.00%) |
| `scheduling.changeRecurringPeriod` | 188 | 181/188 (96.28%) | 181/181 (100.00%) | 181/181 (100.00%) | 0/188 (0.00%) | — | — |
| `scheduling.copy` | 188 | 181/188 (96.28%) | 181/181 (100.00%) | 181/181 (100.00%) | 0/188 (0.00%) | — | — |
| `scheduling.createRecurring` | 356 | 182/356 (51.12%) | 182/182 (100.00%) | 181/181 (100.00%) | 0/356 (0.00%) | — | — |
| `scheduling.deleteRecurring` | 401 | 179/401 (44.64%) | 179/179 (100.00%) | 179/179 (100.00%) | 0/401 (0.00%) | — | — |
| `scheduling.getUserCapacity` | 565 | 565/565 (100.00%) | 565/565 (100.00%) | 565/565 (100.00%) | 161/565 (28.50%) | 161/161 (100.00%) | — |
| `scheduling.getUsersCapacityFiltered` | 264 | 264/264 (100.00%) | 264/264 (100.00%) | 264/264 (100.00%) | 8/264 (3.03%) | 8/8 (100.00%) | — |
| `scheduling.list` | 2,200 | 2,200/2,200 (100.00%) | 2,200/2,200 (100.00%) | 2,200/2,200 (100.00%) | 1,995/2,200 (90.68%) | 1,995/1,995 (100.00%) | 1,859/1,860 (99.95%) |
| `scheduling.listOnProject` | 775 | 747/775 (96.39%) | 747/747 (100.00%) | 747/747 (100.00%) | 376/775 (48.52%) | 376/376 (100.00%) | — |
| `scheduling.listPerProject` | 264 | 264/264 (100.00%) | 264/264 (100.00%) | 264/264 (100.00%) | 134/264 (50.76%) | 134/134 (100.00%) | — |
| `scheduling.publish` | 184 | 177/184 (96.20%) | 177/177 (100.00%) | 177/177 (100.00%) | 0/184 (0.00%) | — | — |
| `scheduling.updateRecurring` | 188 | 179/188 (95.21%) | 179/179 (100.00%) | 179/179 (100.00%) | 0/188 (0.00%) | — | — |
| `schedulingDeprecated.getProjectTotals` | 264 | 264/264 (100.00%) | 264/264 (100.00%) | 264/264 (100.00%) | 134/264 (50.76%) | 134/134 (100.00%) | — |
| `sharedReports.create` | 364 | 341/364 (93.68%) | 341/341 (100.00%) | 340/340 (100.00%) | 337/364 (92.58%) | 337/337 (100.00%) | 193/193 (100.00%) |
| `sharedReports.delete` | 364 | 337/364 (92.58%) | 337/337 (100.00%) | 337/337 (100.00%) | 336/364 (92.31%) | 336/336 (100.00%) | — |
| `sharedReports.list` | 1,558 | 1,558/1,558 (100.00%) | 1,558/1,558 (100.00%) | 1,556/1,556 (100.00%) | 1,549/1,558 (99.42%) | 1,549/1,549 (100.00%) | — |
| `sharedReports.update` | 212 | 202/212 (95.28%) | 202/202 (100.00%) | 202/202 (100.00%) | 198/212 (93.40%) | 198/198 (100.00%) | 54/54 (100.00%) |
| `sharedReports.view` | 4 | 1/4 (25.00%) | 1/1 (100.00%) | 1/1 (100.00%) | 0/4 (0.00%) | — | — |
| `tags.create` | 1,010 | 1,001/1,010 (99.11%) | 1,001/1,001 (100.00%) | 1,008/1,008 (100.00%) | 985/1,010 (97.52%) | 985/985 (100.00%) | 976/976 (100.00%) |
| `tags.delete` | 1,237 | 1,237/1,237 (100.00%) | 1,235/1,237 (99.84%) | 1,235/1,235 (100.00%) | 1,219/1,237 (98.54%) | 1,217/1,219 (99.84%) | — |
| `tags.get` | 482 | 476/482 (98.76%) | 475/476 (99.79%) | 475/475 (100.00%) | 464/482 (96.27%) | 463/464 (99.78%) | — |
| `tags.list` | 491 | 491/491 (100.00%) | 491/491 (100.00%) | 491/491 (100.00%) | 434/491 (88.39%) | 434/434 (100.00%) | — |
| `tags.update` | 357 | 357/357 (100.00%) | 356/357 (99.72%) | 356/356 (100.00%) | 353/357 (98.88%) | 352/353 (99.72%) | 113/113 (100.00%) |
| `tasks.create` | 1,407 | 1,241/1,407 (88.20%) | 1,240/1,241 (99.92%) | 1,325/1,325 (100.00%) | 1,110/1,407 (78.89%) | 1,109/1,110 (99.91%) | 1,075/1,075 (100.00%) |
| `tasks.delete` | 522 | 522/522 (100.00%) | 522/522 (100.00%) | 484/484 (100.00%) | 384/522 (73.56%) | 384/384 (100.00%) | — |
| `tasks.get` | 768 | 753/768 (98.05%) | 751/753 (99.73%) | 751/751 (100.00%) | 609/768 (79.30%) | 607/609 (99.67%) | 550/552 (99.64%) |
| `tasks.list` | 768 | 760/768 (98.96%) | 760/760 (100.00%) | 760/760 (100.00%) | 530/768 (69.01%) | 530/530 (100.00%) | — |
| `tasks.update` | 742 | 719/742 (96.90%) | 719/719 (100.00%) | 719/719 (100.00%) | 600/742 (80.86%) | 600/600 (100.00%) | 527/549 (95.99%) |
| `tasks.updateBillableRate` | 443 | 382/443 (86.23%) | 382/382 (100.00%) | 443/443 (100.00%) | 181/443 (40.86%) | 181/181 (100.00%) | — |
| `tasks.updateCostRate` | 443 | 382/443 (86.23%) | 382/382 (100.00%) | 443/443 (100.00%) | 182/443 (41.08%) | 182/182 (100.00%) | — |
| `templateDeprecated.createMany` | 203 | 191/203 (94.09%) | 191/191 (100.00%) | 185/185 (100.00%) | 0/203 (0.00%) | — | — |
| `templateDeprecated.delete1` | 199 | 190/199 (95.48%) | 190/190 (100.00%) | 185/185 (100.00%) | 0/199 (0.00%) | — | — |
| `templateDeprecated.getTemplate` | 201 | 191/201 (95.02%) | 190/191 (99.48%) | 185/185 (100.00%) | 0/201 (0.00%) | — | — |
| `templateDeprecated.getTemplates` | 693 | 652/693 (94.08%) | 652/652 (100.00%) | 652/652 (100.00%) | 0/693 (0.00%) | — | — |
| `templateDeprecated.update` | 198 | 190/198 (95.96%) | 190/190 (100.00%) | 185/185 (100.00%) | 0/198 (0.00%) | — | — |
| `timeEntries.create` | 12,458 | 11,203/12,458 (89.93%) | 11,202/11,203 (99.99%) | 10,797/10,797 (100.00%) | 9,945/12,458 (79.83%) | 9,944/9,945 (99.99%) | 8,986/9,008 (99.76%) |
| `timeEntries.createForUser` | 2,899 | 2,369/2,899 (81.72%) | 2,369/2,369 (100.00%) | 2,180/2,180 (100.00%) | 2,087/2,899 (71.99%) | 2,087/2,087 (100.00%) | 1,542/1,543 (99.94%) |
| `timeEntries.delete` | 13,414 | 4,698/13,414 (35.02%) | 4,695/4,698 (99.94%) | 4,695/4,695 (100.00%) | 4,686/13,414 (34.93%) | 4,683/4,686 (99.94%) | — |
| `timeEntries.deleteMany` | 375 | 370/375 (98.67%) | 370/370 (100.00%) | 370/370 (100.00%) | 362/375 (96.53%) | 362/362 (100.00%) | 333/333 (100.00%) |
| `timeEntries.duplicate` | 599 | 570/599 (95.16%) | 570/570 (100.00%) | 518/518 (100.00%) | 554/599 (92.49%) | 554/554 (100.00%) | 497/498 (99.80%) |
| `timeEntries.get` | 5,866 | 4,602/5,866 (78.45%) | 4,595/4,602 (99.85%) | 4,595/4,595 (100.00%) | 4,591/5,866 (78.26%) | 4,584/4,591 (99.85%) | — |
| `timeEntries.getMultipleTimeEntries` | 1,156 | 1,144/1,156 (98.96%) | 1,144/1,144 (100.00%) | 1,144/1,144 (100.00%) | 1,139/1,156 (98.53%) | 1,139/1,139 (100.00%) | — |
| `timeEntries.listForUser` | 14,255 | 13,459/14,255 (94.42%) | 13,459/13,459 (100.00%) | 13,458/13,458 (100.00%) | 13,432/14,255 (94.23%) | 13,432/13,432 (100.00%) | — |
| `timeEntries.listInProgress` | 1,912 | 1,912/1,912 (100.00%) | 1,912/1,912 (100.00%) | 1,912/1,912 (100.00%) | 1,758/1,912 (91.95%) | 1,758/1,758 (100.00%) | — |
| `timeEntries.markInvoiced` | 459 | 449/459 (97.82%) | 449/449 (100.00%) | 449/449 (100.00%) | 449/459 (97.82%) | 449/449 (100.00%) | — |
| `timeEntries.startTimer` | 1,158 | 1,153/1,158 (99.57%) | 1,153/1,153 (100.00%) | 1,152/1,152 (100.00%) | 1,133/1,158 (97.84%) | 1,133/1,133 (100.00%) | 1,025/1,025 (100.00%) |
| `timeEntries.update` | 2,101 | 1,936/2,101 (92.15%) | 1,936/1,936 (100.00%) | 1,951/1,951 (100.00%) | 1,870/2,101 (89.01%) | 1,870/1,870 (100.00%) | 1,521/1,521 (100.00%) |
| `timeEntries.updateForUser` | 2,216 | 2,125/2,216 (95.89%) | 2,124/2,125 (99.95%) | 1,780/1,780 (100.00%) | 2,019/2,216 (91.11%) | 2,019/2,019 (100.00%) | 1,612/1,612 (100.00%) |
| `timeOff.changeTimeOffRequestStatus` | 4 | 4/4 (100.00%) | 4/4 (100.00%) | 4/4 (100.00%) | 0/4 (0.00%) | — | — |
| `timeOff.list` | 264 | 264/264 (100.00%) | 264/264 (100.00%) | 264/264 (100.00%) | 4/264 (1.52%) | 4/4 (100.00%) | — |
| `timeOff.submit` | 4 | 4/4 (100.00%) | 4/4 (100.00%) | 4/4 (100.00%) | 0/4 (0.00%) | — | — |
| `timeOff.submitForUser` | 4 | 4/4 (100.00%) | 4/4 (100.00%) | 4/4 (100.00%) | 0/4 (0.00%) | — | — |
| `timeOff.withdraw` | 4 | 4/4 (100.00%) | 4/4 (100.00%) | 4/4 (100.00%) | 0/4 (0.00%) | — | — |
| `timeOffPolicies.create` | 614 | 364/614 (59.28%) | 364/364 (100.00%) | 379/379 (100.00%) | 0/614 (0.00%) | — | — |
| `timeOffPolicies.delete` | 397 | 367/397 (92.44%) | 367/367 (100.00%) | 374/374 (100.00%) | 356/397 (89.67%) | 356/356 (100.00%) | — |
| `timeOffPolicies.get` | 465 | 417/465 (89.68%) | 417/417 (100.00%) | 417/417 (100.00%) | 406/465 (87.31%) | 406/406 (100.00%) | 256/256 (100.00%) |
| `timeOffPolicies.list` | 277 | 277/277 (100.00%) | 277/277 (100.00%) | 277/277 (100.00%) | 268/277 (96.75%) | 268/268 (100.00%) | — |
| `timeOffPolicies.update` | 222 | 209/222 (94.14%) | 209/209 (100.00%) | 216/216 (100.00%) | 0/222 (0.00%) | — | — |
| `timeOffPolicies.updateStatus` | 397 | 367/397 (92.44%) | 367/367 (100.00%) | 374/374 (100.00%) | 356/397 (89.67%) | 356/356 (100.00%) | 206/206 (100.00%) |
| `userGroups.addMembers` | 4 | 4/4 (100.00%) | 4/4 (100.00%) | 4/4 (100.00%) | 0/4 (0.00%) | — | — |
| `userGroups.create` | 569 | 513/569 (90.16%) | 513/513 (100.00%) | 519/519 (100.00%) | 509/569 (89.46%) | 509/509 (100.00%) | 352/352 (100.00%) |
| `userGroups.delete` | 569 | 511/569 (89.81%) | 511/511 (100.00%) | 517/517 (100.00%) | 507/569 (89.10%) | 507/507 (100.00%) | — |
| `userGroups.list` | 4,440 | 4,440/4,440 (100.00%) | 4,440/4,440 (100.00%) | 4,440/4,440 (100.00%) | 4,420/4,440 (99.55%) | 4,420/4,420 (100.00%) | — |
| `userGroups.removeMember` | 4 | 4/4 (100.00%) | 4/4 (100.00%) | 4/4 (100.00%) | 0/4 (0.00%) | — | — |
| `userGroups.update` | 224 | 209/224 (93.30%) | 209/209 (100.00%) | 215/215 (100.00%) | 206/224 (91.96%) | 206/206 (100.00%) | 49/49 (100.00%) |
| `users.filterWorkspaceUsers` | 292 | 292/292 (100.00%) | 292/292 (100.00%) | 292/292 (100.00%) | 3/292 (1.03%) | 3/3 (100.00%) | — |
| `users.findUserTeamManagers` | 730 | 721/730 (98.77%) | 721/721 (100.00%) | 721/721 (100.00%) | 464/730 (63.56%) | 464/464 (100.00%) | — |
| `users.getCurrentUser` | 16 | 16/16 (100.00%) | 16/16 (100.00%) | 16/16 (100.00%) | 0/16 (0.00%) | — | — |
| `users.giveRole` | 4 | 4/4 (100.00%) | 4/4 (100.00%) | 4/4 (100.00%) | 0/4 (0.00%) | — | — |
| `users.list` | 1,556 | 1,548/1,556 (99.49%) | 1,548/1,548 (100.00%) | 1,548/1,548 (100.00%) | 732/1,556 (47.04%) | 732/732 (100.00%) | — |
| `users.removeRole` | 4 | 4/4 (100.00%) | 4/4 (100.00%) | 4/4 (100.00%) | 0/4 (0.00%) | — | — |
| `users.updateUserCustomFieldValue` | 417 | 396/417 (94.96%) | 396/396 (100.00%) | 408/408 (100.00%) | 396/417 (94.96%) | 396/396 (100.00%) | 96/96 (100.00%) |
| `webhooks.create` | 346 | 317/346 (91.62%) | 317/317 (100.00%) | 321/321 (100.00%) | 85/346 (24.57%) | 85/85 (100.00%) | — |
| `webhooks.delete` | 346 | 314/346 (90.75%) | 314/314 (100.00%) | 318/318 (100.00%) | 310/346 (89.60%) | 310/310 (100.00%) | — |
| `webhooks.get` | 505 | 460/505 (91.09%) | 460/460 (100.00%) | 464/464 (100.00%) | 453/505 (89.70%) | 453/453 (100.00%) | — |
| `webhooks.getWebhookEventStatusesWithLatestLog` | 379 | 343/379 (90.50%) | 343/343 (100.00%) | 347/347 (100.00%) | 339/379 (89.45%) | 339/339 (100.00%) | — |
| `webhooks.list` | 2,309 | 1,982/2,309 (85.84%) | 1,980/1,982 (99.90%) | 1,984/1,984 (100.00%) | 1,685/2,309 (72.98%) | 1,683/1,685 (99.88%) | — |
| `webhooks.listForAddon` | 140 | 118/140 (84.29%) | 118/118 (100.00%) | 118/118 (100.00%) | 0/140 (0.00%) | — | — |
| `webhooks.searchLogs` | 378 | 346/378 (91.53%) | 346/346 (100.00%) | 350/350 (100.00%) | 342/378 (90.48%) | 342/342 (100.00%) | — |
| `webhooks.update` | 125 | 117/125 (93.60%) | 117/117 (100.00%) | 121/121 (100.00%) | 85/125 (68.00%) | 85/85 (100.00%) | — |
| `webhooks.updateToken` | 125 | 118/125 (94.40%) | 118/118 (100.00%) | 120/120 (100.00%) | 112/125 (89.60%) | 112/112 (100.00%) | 29/29 (100.00%) |
| `workspaces.get` | 2,446 | 1,672/2,446 (68.36%) | 1,672/1,672 (100.00%) | 1,672/1,672 (100.00%) | 1,265/2,446 (51.72%) | 1,265/1,265 (100.00%) | — |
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
