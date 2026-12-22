# Clockify emulator agreement

The [offline benchmark](../scripts/emulator-agreement.mjs) scores the [testkit emulator](../testkit/README.md) against every row in the [historical role matrix](../spec/evidence/role-access-matrix.json) and every registered [workspace recording](../spec/evidence/live-probe-ledger.json). Each row counts once in each metric. The [machine-readable results](../spec/evidence/emulator-agreement.json) include a line for every recording, per-role counts, reasons for abstention and row pointers for every disagreement. The disagreement table shows a model or fetch status only when it differs from the recorded one.

<!-- emulator-agreement:start -->

| Recording pool | Rows | HTTP coverage | Exact HTTP | Support or restriction | Numeric error code |
|---|---:|---:|---:|---:|---:|
| Historical role matrix | 1,211 | 1,127/1,211 (93.06%) | 1,125/1,127 (99.82%) | 1,125/1,125 (100.00%) | 367/367 (100.00%) |
| Training pool | 115,325 | 114,360/115,325 (99.16%) | 113,889/114,360 (99.59%) | 113,308/113,748 (99.61%) | 20,859/20,859 (100.00%) |
| Interrupted training runs | 28,064 | 27,991/28,064 (99.74%) | 27,867/27,991 (99.56%) | 27,670/27,766 (99.65%) | 5,719/5,719 (100.00%) |
| Held-out recordings | 61,984 | 59,854/61,984 (96.56%) | 59,634/59,854 (99.63%) | 58,424/58,604 (99.69%) | 6,913/6,913 (100.00%) |
| Timing experiments | 783 | 780/783 (99.62%) | 778/780 (99.74%) | 778/778 (100.00%) | — |
| Other recordings | 2,068 | 1,936/2,068 (93.62%) | 1,907/1,936 (98.50%) | 1,919/1,935 (99.17%) | 182/183 (99.45%) |
| **All rows** | 209,435 | 206,048/209,435 (98.38%) | 205,200/206,048 (99.59%) | 203,224/203,956 (99.64%) | 34,040/34,041 (100.00%) |

Across all rows, the model matched HTTP on **205,200/209,435 (97.98%)**. Support was comparable on 203,956/209,435 (97.38%).

Of 209,401 recorded HTTP replies, 3,353 had no HTTP prediction. A further 34 rows had no reply or a missing prerequisite.

| What decided the HTTP status | Exact HTTP |
|---|---:|
| A recorded decision covers the request, its settings and its target | 187,691/187,793 (99.95%) |
| The behaviour model decides from the replayed state (`decisions: "model"`) | 17,509/18,255 (95.91%) |

The table includes every unscored HTTP row. It identifies one gap per request. More evidence may still be needed after that gap is filled.

| Missing evidence or response | Rows | Example |
|---|---:|---|
| Caller that no row identifies | 1,710 | [Row 1](../spec/evidence/cassettes/elevation/capabilities-assignments-20261213022022951.json) |
| No earlier workspace read | 918 | [Row 0](../spec/evidence/cassettes/elevation/capabilities-access-20261213044014330.json) |
| The emulator gives no answer | 254 | [Row 44](../spec/evidence/cassettes/elevation/capabilities-access-20261213082625980.json) |
| Request body that the recorder withheld | 221 | [Row 162](../spec/evidence/cassettes/elevation/capabilities-spot-check-sweep-checks-20261216010821390.json) |
| Currency, roster, client, expense or template that no earlier row shows | 152 | [Row 54](../spec/evidence/cassettes/elevation/capabilities-finance-20261213053150397.json) |
| Historical case without a measured outcome | 57 | [Row 18](../spec/evidence/role-access-matrix.json) |
| Missing prerequisite | 27 | [Row 107](../spec/evidence/role-access-matrix.json) |
| Expense form that the recorder redacted | 20 | [Row 62](../spec/evidence/cassettes/elevation/capabilities-spot-check-sweep-checks-20261216010821390.json) |
| Missing or contradictory request facts | 17 | [Row 8](../spec/evidence/cassettes/elevation/capabilities-spot-check-sweep-checks-20261216011029460.json) |
| No HTTP reply | 7 | [Row 28](../spec/evidence/cassettes/elevation/capabilities-hook-rotate-20261213063519676.json) |
| The emulator's answer is inferred, not recorded | 4 | [Row 3](../spec/evidence/cassettes/elevation/capabilities-access-20261213044148188.json) |

Disagreements affected 848 HTTP predictions, 732 support outcomes, 1 numeric code, 935 in-memory fetches and 1,047 response projections. A row can differ in more than one comparison.

Of the 848 HTTP differences, 463 had a proven retry: the same caller sent the identical request again in the same recording, received a 2xx reply, and no other write reached the object in between. These rows still count as differences above.

| HTTP difference | Rows | Example |
|---|---:|---|
| 400/501 or 404 on an object created earlier in the run | 15 | [Row 4](../spec/evidence/cassettes/elevation/capabilities-sweep-kiosk-on-hooks-20261214094156693.json) |
| Server error, or 404 from a collection | 1 | [Row 90](../spec/evidence/cassettes/elevation/capabilities-sweep-kiosk-on-hooks-20261214094156693.json) |
| Other refusal that the same request later passed | 447 | [Row 3](../spec/evidence/cassettes/elevation/capabilities-approved-20261213051250912.json) |
| No proven retry | 385 | [Row 314](../spec/evidence/role-access-matrix.json) |

Each line groups requests that differed in the same way. The example links to the recording and gives its zero-based row number.

| Action | Rows | Live HTTP | Model HTTP | Fetch HTTP | Differences | Example |
|---|---:|---:|---:|---:|---|---|
| `approvals.resubmitForUser` | 2 | 400 | 403 | — | http | [Row 314](../spec/evidence/role-access-matrix.json) |
| `scheduling.getUsersCapacityFiltered` | 4 | 200 | — | — | `length` | [Row 30](../spec/evidence/cassettes/elevation/capabilities-access-20261213044014330.json) |
| `reports.detailed` | 23 | 200 | 403 | 403 | http, transport | [Row 45](../spec/evidence/cassettes/elevation/capabilities-access-20261213082625980.json) |
| `timeEntries.get` | 8 | 200 | 400 | 400 | http, support, transport | [Row 3](../spec/evidence/cassettes/elevation/capabilities-approved-20261213051250912.json) |
| `tasks.delete` | 2 | 400 | — | 200 | transport | [Row 21](../spec/evidence/cassettes/elevation/capabilities-entities-private-active-20261213051829832.json) |
| `customFields.listForWorkspace` | 66 | 200 | — | — | `length` | [Row 1](../spec/evidence/cassettes/elevation/capabilities-entry-field-measure-20261213070151779.json) |
| `sharedReports.delete` | 1 | 204 | 404 | 404 | http, support, transport | [Row 3](../spec/evidence/cassettes/elevation/capabilities-private-check-20261213054322222.json) |
| `timeEntries.create` | 2 | 201 | — | — | `billable` | [Row 16](../spec/evidence/cassettes/elevation/capabilities-spot-check-sweep-checks-20261216010821390.json) |
| `invoices.get` | 631 | 200 | 400 | 400 | http, support, transport | [Row 69](../spec/evidence/cassettes/elevation/capabilities-spot-check-sweep-checks-20261216010821390.json) |
| `customFields.updateForProject` | 1 | 200 | — | — | `name`, `id` | [Row 34](../spec/evidence/cassettes/elevation/capabilities-spot-check-sweep-checks-20261216011056865.json) |
| `balanceAssignment.getBalanceAssignmentsForUserAndPolicy` | 1 | 403 | 200 | 200 | http, transport | [Row 56](../spec/evidence/cassettes/elevation/capabilities-spot-check-sweep-checks-20261216011301508.json) |
| `balances.getForUser` | 1 | 403 | 200 | 200 | http, transport | [Row 57](../spec/evidence/cassettes/elevation/capabilities-spot-check-sweep-checks-20261216011301508.json) |
| `timeOff.list` | 1 | 403 | 200 | 200 | http, transport | [Row 71](../spec/evidence/cassettes/elevation/capabilities-spot-check-sweep-checks-20261216011301508.json) |
| `expenseCategories.delete` | 1 | 403 | 204 | 204 | http, transport | [Row 74](../spec/evidence/cassettes/elevation/capabilities-spot-check-sweep-checks-20261216011301508.json) |
| `scheduling.copy` | 1 | 403 | 200 | 200 | http, transport | [Row 78](../spec/evidence/cassettes/elevation/capabilities-spot-check-sweep-checks-20261216011301508.json) |
| `projects.updateUserCostRate` | 1 | 403 | 200 | 200 | http, transport | [Row 91](../spec/evidence/cassettes/elevation/capabilities-spot-check-sweep-checks-20261216080727443.json) |
| `timeEntries.duplicate` | 2 | 403 | 201 | 201 | http, transport | [Row 117](../spec/evidence/cassettes/elevation/capabilities-spot-check-sweep-checks-20261216080727443.json) |
| `timeEntries.update` | 1 | 403 | — | — | code | [Row 119](../spec/evidence/cassettes/elevation/capabilities-spot-check-sweep-checks-20261216080727443.json) |
| `timeEntries.updateForUser` | 11 | 200 | 400 | 400 | http, support, transport, `userId`, `description`, `type`, `billable`, `projectId`, `taskId`, `tagIds`, `isLocked`, `timeInterval.start`, `timeInterval.end`, `timeInterval.duration`, `customFieldValues`, `id` | [Row 40](../spec/evidence/cassettes/elevation/capabilities-spot-check-sweep-checks-20261216081730910.json) |
| `timeEntries.startTimer` | 3 | 400 | 200 | 200 | http, transport | [Row 33](../spec/evidence/cassettes/elevation/capabilities-spot-check-sweep-checks-20261216082018285.json) |
| `timeEntries.startTimer` | 1 | 200 | — | — | `tagIds` | [Row 34](../spec/evidence/cassettes/elevation/capabilities-spot-check-sweep-checks-20261216082018285.json) |
| `timeEntries.update` | 2 | 400 | 200 | 200 | http, transport | [Row 46](../spec/evidence/cassettes/elevation/capabilities-spot-check-sweep-checks-20261216082018285.json) |
| `projects.update` | 38 | 200 | — | — | `duration` | [Row 20](../spec/evidence/cassettes/elevation/capabilities-spot-check-sweep-checks-20261216082405326.json) |
| `timeEntries.startTimer` | 1 | 403 | 200 | 200 | http, transport | [Row 34](../spec/evidence/cassettes/elevation/capabilities-spot-check-sweep-checks-20261216082635429.json) |
| `reports.weekly` | 2 | 400 | 200 | 200 | http, transport | [Row 87](../spec/evidence/cassettes/elevation/capabilities-sweep-baseline-20261213213822215.json) |
| `projects.get` | 559 | 200 | — | — | `duration` | [Row 83](../spec/evidence/cassettes/elevation/capabilities-sweep-combined-managed-manager-edit-20261216045216439.json) |
| `timeEntries.updateForUser` | 48 | 200 | — | — | `timeInterval.end`, `timeInterval.duration` | [Row 427](../spec/evidence/cassettes/elevation/capabilities-sweep-compact-duration-20261214071439097.json) |
| `tags.delete` | 2 | 404 | 200 | 200 | http, transport | [Row 748](../spec/evidence/cassettes/elevation/capabilities-sweep-compact-duration-20261214072344371.json) |
| `expenses.get` | 1 | 400 | 200 | 200 | http, transport | [Row 1236](../spec/evidence/cassettes/elevation/capabilities-sweep-compact-duration-20261214072858001.json) |
| `customFields.listForProject` | 2 | 200 | — | — | `length` | [Row 37](../spec/evidence/cassettes/elevation/capabilities-sweep-default-billability-off-fields-20261214091130893.json) |
| `timeEntries.delete` | 1 | 404 | 204 | 204 | http, transport | [Row 13](../spec/evidence/cassettes/elevation/capabilities-sweep-full-baseline-20261214001659088.json) |
| `templateDeprecated.getTemplate` | 1 | 500 | 200 | 200 | http, transport | [Row 1642](../spec/evidence/cassettes/elevation/capabilities-sweep-full-task-billability-20261214012438751.json) |
| `timeEntries.delete` | 1 | 404 | 400 | 400 | http, transport | [Row 516](../spec/evidence/cassettes/elevation/capabilities-sweep-full-task-billability-20261214013304091.json) |
| `timeEntries.updateForUser` | 1 | 404 | 200 | 200 | http, transport | [Row 701](../spec/evidence/cassettes/elevation/capabilities-sweep-kiosk-on-core-20261214091329148.json) |
| `scheduling.list` | 2 | 200 | — | — | `length` | [Row 640](../spec/evidence/cassettes/elevation/capabilities-sweep-kiosk-on-domains-20261214091821609.json) |
| `projects.get` | 8 | 400 | 200 | 200 | http, transport | [Row 4](../spec/evidence/cassettes/elevation/capabilities-sweep-kiosk-on-hooks-20261214094156693.json) |
| `webhooks.list` | 2 | 404 | 200 | 200 | http, transport | [Row 90](../spec/evidence/cassettes/elevation/capabilities-sweep-kiosk-on-hooks-20261214094156693.json) |
| `timeEntries.createForUser` | 66 | 201 | — | — | `isLocked` | [Row 27](../spec/evidence/cassettes/elevation/capabilities-sweep-locks-automatic-20261215210538862.json) |
| `timeEntries.startTimer` | 3 | 200 | — | — | `isLocked` | [Row 36](../spec/evidence/cassettes/elevation/capabilities-sweep-locks-automatic-20261215210538862.json) |
| `timeEntries.createForUser` | 9 | 403 | — | 201 | transport | [Row 97](../spec/evidence/cassettes/elevation/capabilities-sweep-locks-automatic-20261215210538862.json) |
| `timeEntries.createForUser` | 16 | 201 | 403 | 403 | http, support, transport, `userId`, `description`, `type`, `billable`, `projectId`, `taskId`, `tagIds`, `isLocked`, `timeInterval.start`, `timeInterval.end`, `timeInterval.duration`, `customFieldValues` | [Row 400](../spec/evidence/cassettes/elevation/capabilities-sweep-manager-edit-20261214023458281.json) |
| `timeEntries.update` | 12 | 200 | 403 | 403 | http, support, transport, `userId`, `description`, `type`, `billable`, `projectId`, `taskId`, `tagIds`, `isLocked`, `timeInterval.start`, `timeInterval.end`, `timeInterval.duration`, `customFieldValues`, `id` | [Row 402](../spec/evidence/cassettes/elevation/capabilities-sweep-manager-edit-20261214023458281.json) |
| `expenses.delete` | 6 | 200 | 403 | 403 | http, support, transport | [Row 1232](../spec/evidence/cassettes/elevation/capabilities-sweep-manager-edit-20261214023458281.json) |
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
| `reports.weekly` | 75 | 200 | — | — | `groupOne`, `totalsByDay` | [Row 39](../spec/evidence/cassettes/elevation/capabilities-sweep-reference-reports-20261214002911512.json) |
| `tags.get` | 1 | 500 | 200 | 200 | http, transport | [Row 263](../spec/evidence/cassettes/elevation/capabilities-sweep-round-up-core-20261214082906271.json) |
| `projects.updateMemberships` | 1 | 500 | 200 | 200 | http, transport | [Row 869](../spec/evidence/cassettes/elevation/capabilities-sweep-round-up-core-20261214084419020.json) |
| `projects.get` | 3 | 404 | 200 | 200 | http, transport | [Row 901](../spec/evidence/cassettes/elevation/capabilities-sweep-round-up-core-20261214084858367.json) |
| `timeOffPolicies.create` | 23 | 201 | — | — | `userIds` | [Row 129](../spec/evidence/cassettes/elevation/capabilities-sweep-targeted-admin-pages-project-core8-hooks-20261216062159960.json) |
| `timeOff.submitForUser` | 42 | 403 | — | 400 | transport | [Row 174](../spec/evidence/cassettes/elevation/capabilities-sweep-targeted-admin-pages-project-core8-hooks-20261216062159960.json) |
| `timeOff.changeTimeOffRequestStatus` | 1 | 200 | — | 403 | transport | [Row 164](../spec/evidence/cassettes/elevation/capabilities-sweep-targeted-project-creation-core8-hooks-20261216050751250.json) |
| `timeEntries.duplicate` | 8 | 400 | — | 201 | transport | [Row 85](../spec/evidence/cassettes/elevation/capabilities-sweep-targets-forcedescription-20261213234252937.json) |
| `invoices.filter` | 2 | 200 | — | — | `Last-Page` | [Row 27](../spec/evidence/cassettes/elevation/capabilities-sweep-targets-invoicing-20261213235709808.json) |
| `invoices.filter` | 2 | 200 | — | — | `invoices`, `Last-Page` | [Row 100](../spec/evidence/cassettes/elevation/capabilities-sweep-targets-invoicing-20261213235709808.json) |
| `scheduling.listOnProject` | 8 | 403 | — | 200 | transport | [Row 1729](../spec/evidence/cassettes/elevation/capabilities-sweep-targets-scheduling-20261214052131329.json) |
| `scheduling.createRecurring` | 1 | 403 | — | 201 | transport | [Row 2015](../spec/evidence/cassettes/elevation/capabilities-sweep-targets-scheduling-20261214053235720.json) |
| `scheduling.updateRecurring` | 1 | 403 | — | 200 | transport | [Row 2020](../spec/evidence/cassettes/elevation/capabilities-sweep-targets-scheduling-20261214053235720.json) |
| `scheduling.copy` | 1 | 403 | — | 200 | transport | [Row 2025](../spec/evidence/cassettes/elevation/capabilities-sweep-targets-scheduling-20261214053235720.json) |
| `scheduling.changeRecurringPeriod` | 1 | 403 | — | 200 | transport | [Row 2030](../spec/evidence/cassettes/elevation/capabilities-sweep-targets-scheduling-20261214053235720.json) |
| `scheduling.deleteRecurring` | 1 | 403 | — | 200 | transport | [Row 2035](../spec/evidence/cassettes/elevation/capabilities-sweep-targets-scheduling-20261214053235720.json) |
| `timeOffPolicies.get` | 4 | 403 | — | 200 | transport | [Row 2003](../spec/evidence/cassettes/elevation/capabilities-sweep-targets-time-off-20261214050522978.json) |
| `balances.listForPolicy` | 4 | 403 | — | 200 | transport | [Row 2004](../spec/evidence/cassettes/elevation/capabilities-sweep-targets-time-off-20261214050522978.json) |
| `balanceAssignment.getBalanceAssignmentsForUserAndPolicy` | 4 | 403 | — | 200 | transport | [Row 2005](../spec/evidence/cassettes/elevation/capabilities-sweep-targets-time-off-20261214050522978.json) |
| `timeOffPolicies.update` | 1 | 403 | — | 200 | transport | [Row 2008](../spec/evidence/cassettes/elevation/capabilities-sweep-targets-time-off-20261214050522978.json) |
| `timeOffPolicies.updateStatus` | 1 | 403 | — | 200 | transport | [Row 2010](../spec/evidence/cassettes/elevation/capabilities-sweep-targets-time-off-20261214050522978.json) |
| `timeOffPolicies.delete` | 1 | 403 | — | 200 | transport | [Row 2012](../spec/evidence/cassettes/elevation/capabilities-sweep-targets-time-off-20261214050522978.json) |
| `timeOffPolicies.get` | 12 | 200 | — | — | `userGroupIds` | [Row 2053](../spec/evidence/cassettes/elevation/capabilities-sweep-targets-time-off-20261214050522978.json) |
| `clients.get` | 1 | 403 | 200 | 200 | http, support, transport | [Row 25](../spec/evidence/cassettes/elevation/capabilities-sweep-team-projects-off-20261214045958237.json) |
| `timeOff.withdraw` | 2 | 400 | 200 | 200 | http, transport | [Row 39](../spec/evidence/cassettes/elevation/capabilities-sweep-time-off-20261215205531714.json) |
| `reports.detailed` | 12 | 200 | 403 | 403 | http, support, transport | [Row 152](../spec/evidence/cassettes/elevation/capabilities-sweep-wide-members-dashboard-20261214065611929.json) |
| `expenseCategories.archive` | 1 | 200 | — | — | `name` | [Row 1190](../spec/evidence/cassettes/elevation/capabilities-sweep-wide-members-dashboard-20261214065611929.json) |
| `tasks.updateBillableRate` | 5 | 403 | 200 | 200 | http, transport | [Row 419](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-admin-heldout-a-20261215231929980.json) |
| `tasks.updateCostRate` | 5 | 403 | 200 | 200 | http, transport | [Row 420](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-admin-heldout-a-20261215231929980.json) |
| `tasks.updateBillableRate` | 2 | 200 | 403 | — | http, support | [Row 419](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-admin-heldout-b-20261215233045451.json) |
| `tasks.updateCostRate` | 2 | 200 | 403 | — | http, support | [Row 420](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-admin-heldout-b-20261215233045451.json) |
| `projects.setMembers` | 1 | 200 | — | — | `memberships` | [Row 469](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-admin-heldout-e-20261216001645965.json) |
| `tasks.update` | 28 | 200 | — | — | `billable` | [Row 132](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-a-entities-20261214101933105.json) |
| `tasks.get` | 2 | 200 | — | — | `duration` | [Row 494](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-a-entries-20261214102219905.json) |
| `timeEntries.get` | 3 | 404 | 200 | 200 | http, transport | [Row 17](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-a-entries-20261214102927930.json) |
| `tasks.get` | 2 | 400 | 200 | 200 | http, transport | [Row 297](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-a-entries-20261214103200666.json) |
| `tags.update` | 1 | 400 | 200 | 200 | http, transport | [Row 472](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-b-entities-20261214114554526.json) |
| `timeEntries.deleteMany` | 6 | 200 | 403 | 403 | http, support, transport, `id` | [Row 266](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-b-entries-20261214120223081.json) |
| `timeEntries.startTimer` | 6 | 200 | 403 | 403 | http, support, transport, `id` | [Row 391](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-b-entries-20261214120223081.json) |
| `timeEntries.duplicate` | 6 | 201 | 403 | 403 | http, support, transport, `userId`, `description`, `type`, `billable`, `projectId`, `taskId`, `tagIds`, `isLocked`, `timeInterval.start`, `timeInterval.end`, `timeInterval.duration`, `customFieldValues` | [Row 394](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-b-entries-20261214120223081.json) |
| `timeEntries.delete` | 6 | 204 | 403 | 403 | http, support, transport | [Row 398](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-b-entries-20261214120223081.json) |
| `timeEntries.updateForUser` | 6 | 200 | 403 | 403 | http, support, transport, `userId`, `description`, `type`, `billable`, `projectId`, `taskId`, `tagIds`, `isLocked`, `timeInterval.start`, `timeInterval.end`, `timeInterval.duration`, `customFieldValues`, `id` | [Row 402](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-b-entries-20261214120223081.json) |
| `timeEntries.update` | 1 | 404 | 200 | 200 | http, transport | [Row 407](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-b-entries-20261214120223081.json) |
| `timeOffPolicies.get` | 1 | 404 | 200 | 200 | http, transport | [Row 165](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-c-administration-20261214130050577.json) |
| `tasks.update` | 1 | 200 | — | — | `duration` | [Row 589](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-c-entries-20261214134131614.json) |
| `clients.update` | 2 | 400 | 200 | 200 | http, transport | [Row 515](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-d-entities-20261214154159073.json) |
| `timeEntries.duplicate` | 1 | 201 | — | — | `description`, `tagIds` | [Row 483](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-d-entries-20261214155411108.json) |

| In-memory fetch | HTTP coverage | Exact HTTP | Response fields |
|---|---:|---:|---:|
| Historical role matrix | 0/1,211 (0.00%) | — | — |
| Training pool | 111,706/115,325 (96.86%) | 111,161/111,706 (99.51%) | 41,780/41,977 (99.53%) |
| Interrupted training runs | 27,627/28,064 (98.44%) | 27,499/27,627 (99.54%) | 10,730/10,780 (99.54%) |
| Held-out recordings | 58,031/61,984 (93.62%) | 57,800/58,031 (99.60%) | 20,500/21,282 (96.33%) |
| Timing experiments | 780/783 (99.62%) | 778/780 (99.74%) | 296/296 (100.00%) |
| Other recordings | 1,916/2,068 (92.65%) | 1,887/1,916 (98.49%) | 583/601 (97.00%) |
| **All rows** | 200,060/209,435 (95.52%) | 199,125/200,060 (99.53%) | 73,889/74,936 (98.60%) |

The response comparisons above include these report checks. Weekly reports come from the one-minute controls. Summary and detailed reports also include reports computed from local entries.

| Report response fields | Summary | Detailed | Weekly |
|---|---:|---:|---:|
| Training pool | 1,268/1,268 (100.00%) | 1,249/1,249 (100.00%) | 1,257/1,268 (99.13%) |
| Interrupted training runs | 560/560 (100.00%) | 560/560 (100.00%) | 560/560 (100.00%) |
| Held-out recordings | 548/548 (100.00%) | 606/606 (100.00%) | 484/548 (88.32%) |

| Validation profile | Files | Rows | HTTP coverage | Exact HTTP | Support or restriction |
|---|---:|---:|---:|---:|---:|
| holdout-a | 32 | 10057 | 9,997/10,057 (99.40%) | 9,980/9,997 (99.83%) | 9,781/9,791 (99.90%) |
| holdout-b | 30 | 9443 | 9,374/9,443 (99.27%) | 9,345/9,374 (99.69%) | 9,088/9,109 (99.77%) |
| holdout-c | 32 | 10001 | 9,929/10,001 (99.28%) | 9,895/9,929 (99.66%) | 9,663/9,691 (99.71%) |
| holdout-d | 37 | 10889 | 10,794/10,889 (99.13%) | 10,761/10,794 (99.69%) | 10,497/10,525 (99.73%) |
| holdout-e | 25 | 8842 | 8,783/8,842 (99.33%) | 8,762/8,783 (99.76%) | 8,568/8,589 (99.76%) |

<details>
<summary>Agreement by SDK operation (170 recorded)</summary>

Coverage counts predictions against every recorded attempt for that operation. Agreement counts matches among comparable results. A dash means there was no comparison.

| Operation | Rows | HTTP coverage | Exact HTTP | Support or restriction | Fetch coverage | Exact fetch HTTP | Response fields |
|---|---:|---:|---:|---:|---:|---:|---:|
| `approvals.list` | 1,183 | 1,183/1,183 (100.00%) | 1,183/1,183 (100.00%) | 1,183/1,183 (100.00%) | 1,147/1,183 (96.96%) | 1,147/1,147 (100.00%) | — |
| `approvals.resubmit` | 12 | 8/12 (66.67%) | 8/8 (100.00%) | 8/8 (100.00%) | 0/12 (0.00%) | — | — |
| `approvals.resubmitForUser` | 8 | 6/8 (75.00%) | 4/6 (66.67%) | 4/4 (100.00%) | 0/8 (0.00%) | — | — |
| `approvals.submit` | 7 | 7/7 (100.00%) | 7/7 (100.00%) | 7/7 (100.00%) | 0/7 (0.00%) | — | — |
| `approvals.submitForUser` | 4 | 4/4 (100.00%) | 4/4 (100.00%) | 4/4 (100.00%) | 0/4 (0.00%) | — | — |
| `approvals.submitForUserWithType` | 4 | 4/4 (100.00%) | 4/4 (100.00%) | 4/4 (100.00%) | 0/4 (0.00%) | — | — |
| `approvals.submitWithType` | 4 | 4/4 (100.00%) | 4/4 (100.00%) | 4/4 (100.00%) | 0/4 (0.00%) | — | — |
| `approvals.updateStatus` | 26 | 24/26 (92.31%) | 24/24 (100.00%) | 24/24 (100.00%) | 0/26 (0.00%) | — | — |
| `auditLogReport.search` | 25 | 0/25 (0.00%) | — | 20/20 (100.00%) | 0/25 (0.00%) | — | — |
| `balanceAssignment.createBalanceAssignment` | 19 | 19/19 (100.00%) | 19/19 (100.00%) | 19/19 (100.00%) | 15/19 (78.95%) | 15/15 (100.00%) | — |
| `balanceAssignment.deleteBalanceAssignment` | 17 | 14/17 (82.35%) | 14/14 (100.00%) | 14/14 (100.00%) | 9/17 (52.94%) | 9/9 (100.00%) | — |
| `balanceAssignment.getBalanceAssignmentsForUserAndPolicy` | 543 | 543/543 (100.00%) | 542/543 (99.82%) | 543/543 (100.00%) | 536/543 (98.71%) | 531/536 (99.07%) | 391/391 (100.00%) |
| `balanceAssignment.updateBalanceAssignment` | 11 | 11/11 (100.00%) | 11/11 (100.00%) | 11/11 (100.00%) | 6/11 (54.55%) | 6/6 (100.00%) | — |
| `balances.getForUser` | 602 | 598/602 (99.34%) | 597/598 (99.83%) | 598/598 (100.00%) | 591/602 (98.17%) | 590/591 (99.83%) | — |
| `balances.listForPolicy` | 275 | 269/275 (97.82%) | 269/269 (100.00%) | 269/269 (100.00%) | 262/275 (95.27%) | 258/262 (98.47%) | 74/74 (100.00%) |
| `balances.update` | 13 | 9/13 (69.23%) | 9/9 (100.00%) | 9/9 (100.00%) | 5/13 (38.46%) | 5/5 (100.00%) | — |
| `clients.create` | 831 | 831/831 (100.00%) | 831/831 (100.00%) | 831/831 (100.00%) | 820/831 (98.68%) | 820/820 (100.00%) | 804/804 (100.00%) |
| `clients.delete` | 1,075 | 1,075/1,075 (100.00%) | 1,074/1,075 (99.91%) | 1,064/1,064 (100.00%) | 1,065/1,075 (99.07%) | 1,064/1,065 (99.91%) | — |
| `clients.get` | 806 | 804/806 (99.75%) | 803/804 (99.88%) | 803/804 (99.88%) | 788/806 (97.77%) | 787/788 (99.87%) | — |
| `clients.list` | 945 | 943/945 (99.79%) | 943/943 (100.00%) | 943/943 (100.00%) | 878/945 (92.91%) | 878/878 (100.00%) | — |
| `clients.update` | 1,171 | 1,171/1,171 (100.00%) | 1,169/1,171 (99.83%) | 1,169/1,169 (100.00%) | 1,160/1,171 (99.06%) | 1,158/1,160 (99.83%) | 902/902 (100.00%) |
| `customFields.createForWorkspace` | 1,307 | 1,303/1,307 (99.69%) | 1,303/1,303 (100.00%) | 1,302/1,302 (100.00%) | 1,303/1,307 (99.69%) | 1,303/1,303 (100.00%) | 1,139/1,139 (100.00%) |
| `customFields.deleteForWorkspace` | 1,307 | 1,293/1,307 (98.93%) | 1,293/1,293 (100.00%) | 1,292/1,292 (100.00%) | 1,289/1,307 (98.62%) | 1,289/1,289 (100.00%) | — |
| `customFields.listForProject` | 2,746 | 2,746/2,746 (100.00%) | 2,746/2,746 (100.00%) | 2,742/2,742 (100.00%) | 2,741/2,746 (99.82%) | 2,741/2,741 (100.00%) | 1,902/1,904 (99.89%) |
| `customFields.listForWorkspace` | 6,788 | 6,788/6,788 (100.00%) | 6,788/6,788 (100.00%) | 6,788/6,788 (100.00%) | 6,715/6,788 (98.92%) | 6,715/6,715 (100.00%) | 5,101/5,167 (98.72%) |
| `customFields.removeFromProject` | 769 | 769/769 (100.00%) | 769/769 (100.00%) | 622/622 (100.00%) | 769/769 (100.00%) | 769/769 (100.00%) | 79/79 (100.00%) |
| `customFields.updateForProject` | 1,123 | 1,123/1,123 (100.00%) | 1,123/1,123 (100.00%) | 1,122/1,122 (100.00%) | 1,123/1,123 (100.00%) | 1,123/1,123 (100.00%) | 767/768 (99.87%) |
| `customFields.updateForWorkspace` | 353 | 351/353 (99.43%) | 351/351 (100.00%) | 350/350 (100.00%) | 351/353 (99.43%) | 351/351 (100.00%) | 186/186 (100.00%) |
| `entityChangesExperimental.listCreated` | 895 | 894/895 (99.89%) | 894/894 (100.00%) | 895/895 (100.00%) | 749/895 (83.69%) | 749/749 (100.00%) | — |
| `entityChangesExperimental.listDeleted` | 900 | 900/900 (100.00%) | 900/900 (100.00%) | 899/899 (100.00%) | 754/900 (83.78%) | 754/754 (100.00%) | — |
| `entityChangesExperimental.listUpdated` | 900 | 900/900 (100.00%) | 900/900 (100.00%) | 900/900 (100.00%) | 751/900 (83.44%) | 751/751 (100.00%) | — |
| `expenseCategories.archive` | 637 | 637/637 (100.00%) | 637/637 (100.00%) | 637/637 (100.00%) | 627/637 (98.43%) | 627/627 (100.00%) | 433/434 (99.77%) |
| `expenseCategories.create` | 637 | 637/637 (100.00%) | 637/637 (100.00%) | 637/637 (100.00%) | 633/637 (99.37%) | 633/633 (100.00%) | 440/440 (100.00%) |
| `expenseCategories.delete` | 643 | 643/643 (100.00%) | 640/643 (99.53%) | 641/641 (100.00%) | 628/643 (97.67%) | 625/628 (99.52%) | — |
| `expenseCategories.list` | 408 | 408/408 (100.00%) | 408/408 (100.00%) | 408/408 (100.00%) | 361/408 (88.48%) | 361/361 (100.00%) | 20/20 (100.00%) |
| `expenseCategories.update` | 273 | 273/273 (100.00%) | 273/273 (100.00%) | 273/273 (100.00%) | 269/273 (98.53%) | 269/269 (100.00%) | 76/76 (100.00%) |
| `expenseReport.generateDetailedReportV1` | 294 | 294/294 (100.00%) | 294/294 (100.00%) | 294/294 (100.00%) | 290/294 (98.64%) | 290/290 (100.00%) | — |
| `expenses.create` | 1,083 | 1,071/1,083 (98.89%) | 1,071/1,071 (100.00%) | 1,075/1,075 (100.00%) | 0/1,083 (0.00%) | — | — |
| `expenses.delete` | 884 | 864/884 (97.74%) | 858/864 (99.31%) | 858/864 (99.31%) | 846/884 (95.70%) | 840/846 (99.29%) | — |
| `expenses.downloadReceipt` | 258 | 251/258 (97.29%) | 251/251 (100.00%) | 247/247 (100.00%) | 126/258 (48.84%) | 126/126 (100.00%) | — |
| `expenses.get` | 1,085 | 1,052/1,085 (96.96%) | 1,050/1,052 (99.81%) | 1,050/1,050 (100.00%) | 1,040/1,085 (95.85%) | 1,038/1,040 (99.81%) | 1,012/1,012 (100.00%) |
| `expenses.list` | 694 | 655/694 (94.38%) | 655/655 (100.00%) | 655/655 (100.00%) | 648/694 (93.37%) | 648/648 (100.00%) | — |
| `expenses.update` | 575 | 565/575 (98.26%) | 565/565 (100.00%) | 567/567 (100.00%) | 0/575 (0.00%) | — | — |
| `holidays.create` | 689 | 681/689 (98.84%) | 681/681 (100.00%) | 605/605 (100.00%) | 681/689 (98.84%) | 681/681 (100.00%) | 247/247 (100.00%) |
| `holidays.delete` | 426 | 419/426 (98.36%) | 419/419 (100.00%) | 418/418 (100.00%) | 419/426 (98.36%) | 419/419 (100.00%) | 246/246 (100.00%) |
| `holidays.list` | 2,339 | 2,339/2,339 (100.00%) | 2,339/2,339 (100.00%) | 2,338/2,338 (100.00%) | 2,319/2,339 (99.14%) | 2,319/2,319 (100.00%) | — |
| `holidays.listInPeriod` | 648 | 638/648 (98.46%) | 638/638 (100.00%) | 638/638 (100.00%) | 634/648 (97.84%) | 634/634 (100.00%) | — |
| `holidays.update` | 252 | 246/252 (97.62%) | 246/246 (100.00%) | 245/245 (100.00%) | 246/252 (97.62%) | 246/246 (100.00%) | 73/73 (100.00%) |
| `invoiceItems.create` | 451 | 450/451 (99.78%) | 450/450 (100.00%) | 450/450 (100.00%) | 446/451 (98.89%) | 446/446 (100.00%) | — |
| `invoiceItems.delete` | 445 | 445/445 (100.00%) | 445/445 (100.00%) | 445/445 (100.00%) | 444/445 (99.78%) | 444/444 (100.00%) | — |
| `invoiceItems.import` | 249 | 249/249 (100.00%) | 249/249 (100.00%) | 248/248 (100.00%) | 178/249 (71.49%) | 178/178 (100.00%) | — |
| `invoicePayments.create` | 9 | 6/9 (66.67%) | 6/6 (100.00%) | 6/6 (100.00%) | 4/9 (44.44%) | 4/4 (100.00%) | — |
| `invoicePayments.delete` | 8 | 5/8 (62.50%) | 5/5 (100.00%) | 5/5 (100.00%) | 3/8 (37.50%) | 3/3 (100.00%) | — |
| `invoicePayments.list` | 1,095 | 1,079/1,095 (98.54%) | 1,079/1,079 (100.00%) | 1,079/1,079 (100.00%) | 1,066/1,095 (97.35%) | 1,066/1,066 (100.00%) | 881/881 (100.00%) |
| `invoiceSettings.get` | 295 | 295/295 (100.00%) | 295/295 (100.00%) | 295/295 (100.00%) | 295/295 (100.00%) | 295/295 (100.00%) | — |
| `invoiceSettings.update` | 3 | 3/3 (100.00%) | 3/3 (100.00%) | 3/3 (100.00%) | 3/3 (100.00%) | 3/3 (100.00%) | — |
| `invoices.create` | 727 | 719/727 (98.90%) | 719/719 (100.00%) | 719/719 (100.00%) | 711/727 (97.80%) | 711/711 (100.00%) | 529/529 (100.00%) |
| `invoices.delete` | 798 | 791/798 (99.12%) | 791/791 (100.00%) | 791/791 (100.00%) | 783/798 (98.12%) | 783/783 (100.00%) | — |
| `invoices.duplicate` | 260 | 260/260 (100.00%) | 260/260 (100.00%) | 260/260 (100.00%) | 185/260 (71.15%) | 185/185 (100.00%) | — |
| `invoices.export` | 259 | 259/259 (100.00%) | 259/259 (100.00%) | 259/259 (100.00%) | 185/259 (71.43%) | 185/185 (100.00%) | — |
| `invoices.filter` | 611 | 601/611 (98.36%) | 601/601 (100.00%) | 601/601 (100.00%) | 591/611 (96.73%) | 591/591 (100.00%) | 300/304 (98.68%) |
| `invoices.get` | 2,362 | 2,332/2,362 (98.73%) | 1,701/2,332 (72.94%) | 1,697/2,328 (72.90%) | 2,317/2,362 (98.09%) | 1,686/2,317 (72.77%) | 1,499/1,499 (100.00%) |
| `invoices.list` | 316 | 296/316 (93.67%) | 296/296 (100.00%) | 296/296 (100.00%) | 292/316 (92.41%) | 292/292 (100.00%) | — |
| `invoices.update` | 260 | 260/260 (100.00%) | 260/260 (100.00%) | 260/260 (100.00%) | 255/260 (98.08%) | 255/255 (100.00%) | 74/74 (100.00%) |
| `invoices.updateStatus` | 251 | 250/251 (99.60%) | 250/250 (100.00%) | 249/249 (100.00%) | 238/251 (94.82%) | 238/238 (100.00%) | — |
| `memberProfiles.get` | 2,669 | 2,669/2,669 (100.00%) | 2,669/2,669 (100.00%) | 2,669/2,669 (100.00%) | 2,652/2,669 (99.36%) | 2,652/2,652 (100.00%) | 1,989/1,989 (100.00%) |
| `memberProfiles.update` | 505 | 505/505 (100.00%) | 505/505 (100.00%) | 505/505 (100.00%) | 483/505 (95.64%) | 483/483 (100.00%) | 130/130 (100.00%) |
| `projects.create` | 3,571 | 3,562/3,571 (99.75%) | 3,562/3,562 (100.00%) | 3,562/3,562 (100.00%) | 3,544/3,571 (99.24%) | 3,544/3,544 (100.00%) | 3,527/3,527 (100.00%) |
| `projects.createFromTemplate` | 279 | 273/279 (97.85%) | 273/273 (100.00%) | 273/273 (100.00%) | 258/279 (92.47%) | 258/258 (100.00%) | — |
| `projects.delete` | 4,117 | 4,099/4,117 (99.56%) | 4,095/4,099 (99.90%) | 4,075/4,075 (100.00%) | 4,063/4,117 (98.69%) | 4,059/4,063 (99.90%) | — |
| `projects.get` | 9,446 | 9,433/9,446 (99.86%) | 9,422/9,433 (99.88%) | 9,422/9,422 (100.00%) | 9,320/9,446 (98.67%) | 9,309/9,320 (99.88%) | 8,356/8,915 (93.73%) |
| `projects.list` | 2,259 | 2,251/2,259 (99.65%) | 2,251/2,251 (100.00%) | 2,251/2,251 (100.00%) | 1,996/2,259 (88.36%) | 1,996/1,996 (100.00%) | — |
| `projects.setMembers` | 283 | 283/283 (100.00%) | 283/283 (100.00%) | 282/282 (100.00%) | 269/283 (95.05%) | 269/269 (100.00%) | 81/82 (98.78%) |
| `projects.update` | 4,236 | 4,228/4,236 (99.81%) | 4,227/4,228 (99.98%) | 4,227/4,227 (100.00%) | 4,177/4,236 (98.61%) | 4,176/4,177 (99.98%) | 3,848/3,886 (99.02%) |
| `projects.updateEstimate` | 407 | 407/407 (100.00%) | 407/407 (100.00%) | 407/407 (100.00%) | 391/407 (96.07%) | 391/391 (100.00%) | — |
| `projects.updateMemberships` | 272 | 272/272 (100.00%) | 271/272 (99.63%) | 271/271 (100.00%) | 267/272 (98.16%) | 266/267 (99.63%) | 80/80 (100.00%) |
| `projects.updateTemplate` | 618 | 612/618 (99.03%) | 612/612 (100.00%) | 612/612 (100.00%) | 599/618 (96.93%) | 599/599 (100.00%) | 592/592 (100.00%) |
| `projects.updateUserCostRate` | 301 | 301/301 (100.00%) | 300/301 (99.67%) | 301/301 (100.00%) | 288/301 (95.68%) | 287/288 (99.65%) | — |
| `projects.updateUserHourlyRate` | 299 | 299/299 (100.00%) | 299/299 (100.00%) | 299/299 (100.00%) | 286/299 (95.65%) | 286/286 (100.00%) | — |
| `reports.attendance` | 324 | 324/324 (100.00%) | 324/324 (100.00%) | 318/318 (100.00%) | 320/324 (98.77%) | 320/320 (100.00%) | — |
| `reports.detailed` | 5,456 | 5,436/5,456 (99.63%) | 5,401/5,436 (99.36%) | 5,337/5,349 (99.78%) | 5,171/5,456 (94.78%) | 5,136/5,171 (99.32%) | 2,415/2,415 (100.00%) |
| `reports.summary` | 5,307 | 5,269/5,307 (99.28%) | 5,269/5,269 (100.00%) | 5,196/5,196 (100.00%) | 5,102/5,307 (96.14%) | 5,102/5,102 (100.00%) | 2,376/2,376 (100.00%) |
| `reports.weekly` | 5,262 | 5,215/5,262 (99.11%) | 5,213/5,215 (99.96%) | 5,152/5,152 (100.00%) | 5,106/5,262 (97.04%) | 5,104/5,106 (99.96%) | 2,301/2,376 (96.84%) |
| `scheduling.changeRecurringPeriod` | 231 | 229/231 (99.13%) | 229/229 (100.00%) | 228/228 (100.00%) | 225/231 (97.40%) | 224/225 (99.56%) | 66/66 (100.00%) |
| `scheduling.copy` | 233 | 231/233 (99.14%) | 230/231 (99.57%) | 230/230 (100.00%) | 227/233 (97.42%) | 225/227 (99.12%) | 66/66 (100.00%) |
| `scheduling.createRecurring` | 430 | 422/430 (98.14%) | 422/422 (100.00%) | 420/420 (100.00%) | 418/430 (97.21%) | 417/418 (99.76%) | 259/259 (100.00%) |
| `scheduling.deleteRecurring` | 501 | 488/501 (97.41%) | 488/488 (100.00%) | 487/487 (100.00%) | 486/501 (97.01%) | 485/486 (99.79%) | 324/324 (100.00%) |
| `scheduling.getUserCapacity` | 643 | 641/643 (99.69%) | 641/641 (100.00%) | 641/641 (100.00%) | 634/643 (98.60%) | 634/634 (100.00%) | — |
| `scheduling.getUsersCapacityFiltered` | 304 | 302/304 (99.34%) | 302/302 (100.00%) | 302/302 (100.00%) | 298/304 (98.03%) | 298/298 (100.00%) | 0/4 (0.00%) |
| `scheduling.list` | 2,665 | 2,657/2,665 (99.70%) | 2,657/2,657 (100.00%) | 2,657/2,657 (100.00%) | 2,629/2,665 (98.65%) | 2,629/2,629 (100.00%) | 2,330/2,332 (99.91%) |
| `scheduling.listOnProject` | 941 | 939/941 (99.79%) | 939/939 (100.00%) | 939/939 (100.00%) | 932/941 (99.04%) | 924/932 (99.14%) | — |
| `scheduling.listPerProject` | 305 | 303/305 (99.34%) | 303/303 (100.00%) | 303/303 (100.00%) | 299/305 (98.03%) | 299/299 (100.00%) | 4/4 (100.00%) |
| `scheduling.publish` | 223 | 221/223 (99.10%) | 221/221 (100.00%) | 221/221 (100.00%) | 217/223 (97.31%) | 217/217 (100.00%) | — |
| `scheduling.updateRecurring` | 234 | 228/234 (97.44%) | 228/228 (100.00%) | 227/227 (100.00%) | 226/234 (96.58%) | 225/226 (99.56%) | 66/66 (100.00%) |
| `schedulingDeprecated.getProjectTotals` | 304 | 304/304 (100.00%) | 304/304 (100.00%) | 304/304 (100.00%) | 300/304 (98.68%) | 300/300 (100.00%) | — |
| `sharedReports.create` | 421 | 421/421 (100.00%) | 421/421 (100.00%) | 419/419 (100.00%) | 417/421 (99.05%) | 417/417 (100.00%) | 249/249 (100.00%) |
| `sharedReports.delete` | 420 | 416/420 (99.05%) | 415/416 (99.76%) | 415/416 (99.76%) | 415/420 (98.81%) | 414/415 (99.76%) | — |
| `sharedReports.list` | 1,810 | 1,810/1,810 (100.00%) | 1,810/1,810 (100.00%) | 1,808/1,808 (100.00%) | 1,790/1,810 (98.90%) | 1,790/1,790 (100.00%) | — |
| `sharedReports.update` | 251 | 250/251 (99.60%) | 250/250 (100.00%) | 251/251 (100.00%) | 246/251 (98.01%) | 246/246 (100.00%) | 79/79 (100.00%) |
| `sharedReports.view` | 4 | 1/4 (25.00%) | 1/1 (100.00%) | 1/1 (100.00%) | 0/4 (0.00%) | — | — |
| `tags.create` | 1,236 | 1,236/1,236 (100.00%) | 1,236/1,236 (100.00%) | 1,236/1,236 (100.00%) | 1,224/1,236 (99.03%) | 1,224/1,224 (100.00%) | 1,215/1,215 (100.00%) |
| `tags.delete` | 1,474 | 1,474/1,474 (100.00%) | 1,472/1,474 (99.86%) | 1,472/1,472 (100.00%) | 1,457/1,474 (98.85%) | 1,455/1,457 (99.86%) | — |
| `tags.get` | 549 | 543/549 (98.91%) | 542/543 (99.82%) | 542/542 (100.00%) | 533/549 (97.09%) | 532/533 (99.81%) | — |
| `tags.list` | 777 | 775/777 (99.74%) | 775/775 (100.00%) | 775/775 (100.00%) | 712/777 (91.63%) | 712/712 (100.00%) | — |
| `tags.update` | 392 | 392/392 (100.00%) | 391/392 (99.74%) | 391/391 (100.00%) | 388/392 (98.98%) | 387/388 (99.74%) | 136/136 (100.00%) |
| `tasks.create` | 1,721 | 1,692/1,721 (98.31%) | 1,691/1,692 (99.94%) | 1,692/1,692 (100.00%) | 1,642/1,721 (95.41%) | 1,638/1,642 (99.76%) | 1,581/1,581 (100.00%) |
| `tasks.delete` | 582 | 582/582 (100.00%) | 582/582 (100.00%) | 540/540 (100.00%) | 573/582 (98.45%) | 571/573 (99.65%) | — |
| `tasks.get` | 906 | 903/906 (99.67%) | 901/903 (99.78%) | 897/897 (100.00%) | 886/906 (97.79%) | 884/886 (99.77%) | 772/774 (99.74%) |
| `tasks.list` | 870 | 860/870 (98.85%) | 860/860 (100.00%) | 860/860 (100.00%) | 770/870 (88.51%) | 770/770 (100.00%) | — |
| `tasks.update` | 857 | 857/857 (100.00%) | 857/857 (100.00%) | 857/857 (100.00%) | 839/857 (97.90%) | 839/839 (100.00%) | 711/740 (96.08%) |
| `tasks.updateBillableRate` | 489 | 489/489 (100.00%) | 482/489 (98.57%) | 487/489 (99.59%) | 479/489 (97.96%) | 474/479 (98.96%) | — |
| `tasks.updateCostRate` | 490 | 490/490 (100.00%) | 483/490 (98.57%) | 488/490 (99.59%) | 480/490 (97.96%) | 475/480 (98.96%) | — |
| `templateDeprecated.createMany` | 241 | 237/241 (98.34%) | 237/237 (100.00%) | 230/230 (100.00%) | 234/241 (97.10%) | 234/234 (100.00%) | — |
| `templateDeprecated.delete1` | 237 | 236/237 (99.58%) | 236/236 (100.00%) | 230/230 (100.00%) | 233/237 (98.31%) | 233/233 (100.00%) | — |
| `templateDeprecated.getTemplate` | 239 | 237/239 (99.16%) | 236/237 (99.58%) | 230/230 (100.00%) | 234/239 (97.91%) | 233/234 (99.57%) | — |
| `templateDeprecated.getTemplates` | 816 | 766/816 (93.87%) | 766/766 (100.00%) | 766/766 (100.00%) | 766/816 (93.87%) | 766/766 (100.00%) | — |
| `templateDeprecated.update` | 236 | 236/236 (100.00%) | 236/236 (100.00%) | 230/230 (100.00%) | 233/236 (98.73%) | 233/233 (100.00%) | — |
| `timeEntries.create` | 14,197 | 14,043/14,197 (98.92%) | 14,041/14,043 (99.99%) | 13,598/13,598 (100.00%) | 13,596/14,197 (95.77%) | 13,594/13,596 (99.99%) | 12,433/12,471 (99.70%) |
| `timeEntries.createForUser` | 3,419 | 3,419/3,419 (100.00%) | 3,403/3,419 (99.53%) | 2,988/3,004 (99.47%) | 3,392/3,419 (99.21%) | 3,367/3,392 (99.26%) | 2,498/2,588 (96.52%) |
| `timeEntries.delete` | 15,471 | 15,452/15,471 (99.88%) | 15,432/15,452 (99.87%) | 15,431/15,437 (99.96%) | 15,438/15,471 (99.79%) | 15,418/15,438 (99.87%) | — |
| `timeEntries.deleteMany` | 435 | 435/435 (100.00%) | 429/435 (98.62%) | 429/435 (98.62%) | 418/435 (96.09%) | 412/418 (98.56%) | 379/385 (98.44%) |
| `timeEntries.duplicate` | 677 | 677/677 (100.00%) | 669/677 (98.82%) | 603/609 (99.01%) | 673/677 (99.41%) | 657/673 (97.62%) | 587/594 (98.82%) |
| `timeEntries.get` | 7,255 | 7,213/7,255 (99.42%) | 7,195/7,213 (99.75%) | 7,193/7,201 (99.89%) | 7,200/7,255 (99.24%) | 7,182/7,200 (99.75%) | — |
| `timeEntries.getMultipleTimeEntries` | 1,260 | 1,260/1,260 (100.00%) | 1,260/1,260 (100.00%) | 1,260/1,260 (100.00%) | 1,255/1,260 (99.60%) | 1,255/1,255 (100.00%) | — |
| `timeEntries.listForUser` | 17,131 | 15,998/17,131 (93.39%) | 15,998/15,998 (100.00%) | 15,997/15,997 (100.00%) | 15,971/17,131 (93.23%) | 15,971/15,971 (100.00%) | — |
| `timeEntries.listInProgress` | 2,196 | 2,196/2,196 (100.00%) | 2,196/2,196 (100.00%) | 2,196/2,196 (100.00%) | 2,147/2,196 (97.77%) | 2,147/2,147 (100.00%) | — |
| `timeEntries.markInvoiced` | 526 | 526/526 (100.00%) | 526/526 (100.00%) | 526/526 (100.00%) | 526/526 (100.00%) | 526/526 (100.00%) | — |
| `timeEntries.startTimer` | 1,303 | 1,299/1,303 (99.69%) | 1,289/1,299 (99.23%) | 1,291/1,297 (99.54%) | 1,274/1,303 (97.77%) | 1,264/1,274 (99.22%) | 1,150/1,160 (99.14%) |
| `timeEntries.update` | 2,364 | 2,336/2,364 (98.82%) | 2,321/2,336 (99.36%) | 2,319/2,331 (99.49%) | 2,289/2,364 (96.83%) | 2,274/2,289 (99.34%) | 1,886/1,898 (99.37%) |
| `timeEntries.updateForUser` | 2,532 | 2,486/2,532 (98.18%) | 2,468/2,486 (99.28%) | 2,016/2,033 (99.16%) | 2,461/2,532 (97.20%) | 2,443/2,461 (99.27%) | 1,907/1,972 (96.70%) |
| `timeOff.changeTimeOffRequestStatus` | 120 | 118/120 (98.33%) | 118/118 (100.00%) | 118/118 (100.00%) | 114/120 (95.00%) | 113/114 (99.12%) | — |
| `timeOff.list` | 1,122 | 1,114/1,122 (99.29%) | 1,113/1,114 (99.91%) | 1,114/1,114 (100.00%) | 1,109/1,122 (98.84%) | 1,108/1,109 (99.91%) | — |
| `timeOff.submit` | 95 | 88/95 (92.63%) | 88/88 (100.00%) | 88/88 (100.00%) | 0/95 (0.00%) | — | — |
| `timeOff.submitForUser` | 310 | 88/310 (28.39%) | 88/88 (100.00%) | 88/88 (100.00%) | 42/310 (13.55%) | 0/42 (0.00%) | — |
| `timeOff.withdraw` | 328 | 326/328 (99.39%) | 324/326 (99.39%) | 324/324 (100.00%) | 322/328 (98.17%) | 320/322 (99.38%) | — |
| `timeOffPolicies.create` | 745 | 741/745 (99.46%) | 741/741 (100.00%) | 666/666 (100.00%) | 731/745 (98.12%) | 731/731 (100.00%) | 278/301 (92.36%) |
| `timeOffPolicies.delete` | 489 | 485/489 (99.18%) | 485/485 (100.00%) | 485/485 (100.00%) | 478/489 (97.75%) | 477/478 (99.79%) | — |
| `timeOffPolicies.get` | 551 | 543/551 (98.55%) | 542/543 (99.82%) | 542/542 (100.00%) | 536/551 (97.28%) | 531/536 (99.07%) | 343/355 (96.62%) |
| `timeOffPolicies.list` | 490 | 486/490 (99.18%) | 486/486 (100.00%) | 486/486 (100.00%) | 465/490 (94.90%) | 465/465 (100.00%) | — |
| `timeOffPolicies.update` | 266 | 262/266 (98.50%) | 262/262 (100.00%) | 262/262 (100.00%) | 255/266 (95.86%) | 254/255 (99.61%) | 75/75 (100.00%) |
| `timeOffPolicies.updateStatus` | 493 | 485/493 (98.38%) | 485/485 (100.00%) | 485/485 (100.00%) | 478/493 (96.96%) | 477/478 (99.79%) | 300/300 (100.00%) |
| `userGroups.addMembers` | 18 | 15/18 (83.33%) | 15/15 (100.00%) | 15/15 (100.00%) | 10/18 (55.56%) | 10/10 (100.00%) | — |
| `userGroups.create` | 704 | 704/704 (100.00%) | 704/704 (100.00%) | 704/704 (100.00%) | 700/704 (99.43%) | 700/700 (100.00%) | 518/518 (100.00%) |
| `userGroups.delete` | 705 | 705/705 (100.00%) | 705/705 (100.00%) | 705/705 (100.00%) | 701/705 (99.43%) | 701/701 (100.00%) | — |
| `userGroups.list` | 5,367 | 5,367/5,367 (100.00%) | 5,367/5,367 (100.00%) | 5,367/5,367 (100.00%) | 5,336/5,367 (99.42%) | 5,336/5,336 (100.00%) | — |
| `userGroups.removeMember` | 11 | 8/11 (72.73%) | 8/8 (100.00%) | 8/8 (100.00%) | 3/11 (27.27%) | 3/3 (100.00%) | — |
| `userGroups.update` | 262 | 261/262 (99.62%) | 261/261 (100.00%) | 261/261 (100.00%) | 258/262 (98.47%) | 258/258 (100.00%) | 76/76 (100.00%) |
| `users.filterWorkspaceUsers` | 318 | 318/318 (100.00%) | 318/318 (100.00%) | 318/318 (100.00%) | 314/318 (98.74%) | 314/314 (100.00%) | — |
| `users.findUserTeamManagers` | 822 | 813/822 (98.91%) | 813/813 (100.00%) | 813/813 (100.00%) | 800/822 (97.32%) | 800/800 (100.00%) | — |
| `users.getCurrentUser` | 16 | 16/16 (100.00%) | 16/16 (100.00%) | 16/16 (100.00%) | 0/16 (0.00%) | — | — |
| `users.giveRole` | 17 | 8/17 (47.06%) | 8/8 (100.00%) | 8/8 (100.00%) | 3/17 (17.65%) | 3/3 (100.00%) | — |
| `users.list` | 2,419 | 2,417/2,419 (99.92%) | 2,417/2,417 (100.00%) | 2,417/2,417 (100.00%) | 2,287/2,419 (94.54%) | 2,287/2,287 (100.00%) | — |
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
| `webhooks.updateToken` | 231 | 225/231 (97.40%) | 225/225 (100.00%) | 222/222 (100.00%) | 219/231 (94.81%) | 219/219 (100.00%) | 67/67 (100.00%) |
| `workspaces.get` | 3,448 | 2,527/3,448 (73.29%) | 2,527/2,527 (100.00%) | 2,527/2,527 (100.00%) | 2,438/3,448 (70.71%) | 2,438/2,438 (100.00%) | — |
| `workspaces.list` | 16 | 16/16 (100.00%) | 16/16 (100.00%) | 16/16 (100.00%) | 0/16 (0.00%) | — | — |
| `workspaces.updateBillableRate` | 114 | 113/114 (99.12%) | 113/113 (100.00%) | 113/113 (100.00%) | 109/114 (95.61%) | 109/109 (100.00%) | — |
| `workspaces.updateCostRate` | 114 | 113/114 (99.12%) | 113/113 (100.00%) | 113/113 (100.00%) | 109/114 (95.61%) | 109/109 (100.00%) | — |
| `workspaces.updateUserCostRate` | 113 | 89/113 (78.76%) | 89/89 (100.00%) | 89/89 (100.00%) | 63/113 (55.75%) | 63/63 (100.00%) | — |
| `workspaces.updateUserHourlyRate` | 118 | 93/118 (78.81%) | 93/93 (100.00%) | 93/93 (100.00%) | 64/118 (54.24%) | 64/64 (100.00%) | — |
| `workspaces.updateUserStatus` | 12 | 10/12 (83.33%) | 10/10 (100.00%) | 10/10 (100.00%) | 5/12 (41.67%) | 5/5 (100.00%) | — |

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
