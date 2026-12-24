# Emulator decisions

A request that no rule or recording covers stays unknown, and the emulator abstains (HTTP 501).

To find where the code uses a recorded row, search `testkit/` for the file name of the recording, and then for the constant that holds it. Many citations add the row to a constant: in `emulator-approvals.mjs`, `waiting` is `live-submitted-unchanged.json#/rows/`, so `waiting + 104` is row 104.

## Response rules

### Lists

- **Filter a list.** A missing field, or a match that depends on letter case, leaves the result unknown: OpenAPI gives no rule for case folding. Users sort by email in ascending order. A masked or partial address cannot determine a page.
- **Shared reports.** The sparse list returned empty arrays for both unassigned audiences. Writes returned null.
- **Timer list size.** The timer schema defaults to 10 and the corrected description says 50, so require an explicit size above 10 timers.

### Time-entry list bounds

Every list reads its `start` and `end` as the wall-clock time of each bound's UTC instant in the **caller's** zone, whoever the listed user is.

| Recording | What it showed |
| --- | --- |
| lists-readonly-20261218021147869 | The owner's own bounds, sent with `Z`, `+02:00` or the owner's offset in January and July, were read that way in the owner's zone. A bound without a zone answered 400. |
| time-entry-list-caller-zone-2026-12-21 (72 lists by five role keys and an add-on installation token; owner in Europe/Belgrade, others in UTC) | The zone is the caller's: the owner and the add-on token got the same shifted window for the owner's entries and the admin's. Callers in UTC got the plain UTC window for both. |
| time-entry-list-bound-edges-2026-12-21 (36 lists by the owner around both 2032 clock changes of Europe/Belgrade and on a plain day) | A bound in a skipped or repeated hour uses the UTC offset in force before the change. `start` includes an entry that starts exactly on it, `end` does not. |

- A caller with no recorded zone gets an answer only if no entry starts within 14 hours of a bound.
- The mock server filters with the same function (`entriesInListWindow` in `report-rows.mjs`). Its caller is its one user, and a window without a reading answers 500 `mock_error`.
- A seeded project without `public` takes the visibility that projects created without `isPublic` showed under the same `isProjectPublicByDefault`.

### Records and writes

- **Read a record.** A plain read establishes no rule for hydration, embedded pages or other duration formats.
- **Member durations.** The member controls hid durations on project reads, lists and creates, and on task reads, creates and updates. The hidden task list was empty. Check the status flag apart from permission, and keep the stored totals. An untimed task has `PT0S` on create and detail, and null in a list. A task whose entries are all gone has `PT0S` in a list too, until an update of its project counts it anew (`developer-walk-001-20261221210901542.json`).
- **Running totals.** Clockify keeps the total of a project and of a task beside the entries. When another person than its owner changed an entry in that walk, the totals stayed as they were for a while (rows 39 and 97, 880 and 885), and an update of the project corrected them (rows 954 and 955). The twin adds up the entries on each read, so it shows the right total where Clockify can show a wrong one.
- **Delete a parent.** Refuse a delete that leaves a broken reference. Permission alone gives no rule for deleting children.
- **Billable status.** Tasks inherit the verified project flag. Project creation can depend on the workspace default even when permission does not. Replacement has its own recorded rule.
- **Mark entries invoiced.** Later reads of the entry omit the mark, and the reports show it. So the state holds the mark, and only a report reads it. An import writes no mark: the line of the invoice names its entries, and the reports look there. After `invoiced: false` the line still names the entry, because no recording reads the invoice at that point. So the twin keeps the entry apart, and answers 501 when it would be imported again.
- **A malformed ID.** A person's ID was recorded in seven wrong forms, and the text depends on the form alone. Other requests that quote such an ID were recorded with 24 times `z` only. They got the same text for it, so the twin uses one rule for all of them.
- **Omit tags or a custom field.** On PUT the owner saw an empty tag array, other roles saw null. A missing custom value produced a field reference without a value. A webhook needs an array for tags and an explicit value for each custom field.

### Read one entry

- 302 owner reads of a running entry in the training captures returned 200 with a null `end` and `duration`, for the owner's entries and other roles' entries. A member, a team manager and an administrator read their own running entry too, and by its ID the one of another person on a public project (`live-settings-lock.json` rows 43, 74 and 109, `live-settings-entries.json` rows 34, 67 and 100). A project manager is recorded only with finished ones, so its read of a running one is marked as inferred. `onlyAdminsSeeAllTimeEntries` hides only the lists. A project manager gets the same answers, which no recording shows for a running entry.
- The add-on scope recording (`spec/evidence/recordings/addon-scopes.json`) read the absent ID `64b7f0c0000000000000dead` with an installation token and got 400 with code 501. It kept no message, so the emulator sends the generic text of a read-lag miss.
- No capture reads a deleted entry, or a missing ID with an API key, so both stay unknown.

### Stored entry rates

- Recorded write replies never carried `hourlyRate` or `costRate`, and reads did.
- With no workspace, member, project or task rate, the owner read `{ amount: 0, currency: "USD" }` for both, and other roles read null while `onlyAdminsSeeBillableRates` was on.
- With only a project rate, reports-measures and reports-rates read the project's hourly rate on billable entries and 0 on others, and the project's cost rate, or 0, on all of them.
- A created entry stores these rates in the workspace default currency.
- A workspace rate that no other rate replaces, a client in another currency, or a project cost rate while cost rates are off leaves the rates out, so a priced report names them.
- A new rate also reaches entries that exist. `newRate()` in `emulator-people-rules.mjs` has the rule with its rows in live-rates-on-entries.json, live-rates-after-updates.json and live-rates-while-pending.json. The twin notes where each rate of an entry came from, because a new rate of the project leaves the member's own rate alone, also one that the member no longer has. A seeded rate counts as that of the first level with the same amount.
- An approved entry keeps its rates when the project or its member gets another one, with `includeApproved` false and true (`live-open-approved-week.json`). The billing rate of a person in the workspace reaches entries as a project rate does (`live-open-person-rate.json`).
- No recording gives an approved entry a new rate of its task or of the person, an entry that joined an approved week later any new rate, or any entry a cost rate of the person or a rate of the whole workspace, because that could change every entry there. Such an entry loses the rate, so a priced report names it.

### Reports

- The one-minute controls in capability-core and capability-manager establish each report shape and rate visibility for that request only. Visible rates were explicit zero USD rates.
- A report prices only the stored rates of an entry. It never falls back to user, project or workspace defaults.
- In the visible weekly result, the project child kept the minute while the parent and top-level days showed zero.
- Outside those controls, a detailed report is computed from local entries by the rules of the owner captures reports-measures-20261213050121455, reports-measures-rounded-20261213091208931 and the reports-rounding files: rows newest first, hours times the entry's USD rate, a whole `amount` beside unrounded cost, profit and totals, and `Last-Page` once page times size reaches the count.
- reports-verify-20261213035909229 read the range as wall-clock time in the request zone. Held-out owner reports without a users filter matched the rows of all users.
- Row readonly-detailed-empty-week of reports-measures-amounts-readonly-20261218002059863 answered an empty `EARNED` week with `totals: [null]`. That run kept only totals, so the empty `timeentries` comes from the empty `HIDE_AMOUNT` captures.
- No capture shows a running or crossing entry, two entries with one start, several tags, a nonzero cost rate with cost rates off, an empty `COST` or `PROFIT` report or a page past the end, so each stays unknown.
- A computed summary groups the same rows by project, or by project and user, with the group shapes of reports-measures and reports-verify.
- reports-measures-summary-order-readonly-20261218002137166 grouped four projects and four users of a one-currency workspace, without a sort column, in descending name order at both levels. Descending ID also fits its project level, and only descending name fits its user level, so both levels sort by name. The recorder ranked names by UTF-16 code units and did not keep them: letter case and accents are unverified, and two groups with one name stay unknown.
- Each capture chose its measure with `amountShown`, where `totalBillableTime` was zero for COST and PROFIT.
- reports-measures-amounts-readonly-20261218002059863 sent the `amounts` field and kept only totals: billable seconds only with `EARNED` requested, `amounts` over `amountShown`, `totals.amounts` as `EARNED`, `COST`, `PROFIT`, and `totalAmount` from the first requested measure. Its rows, groups and per-currency amounts are unrecorded, so every request with `amounts` stays unknown.

### Add-on calls

Calls recorded in the developer environment on 2026-12-17 (names and value forms only) set the headers.

| Call | Headers |
| --- | --- |
| Webhook | `action-url`, `clockify-signature`, `clockify-webhook-event-type`, `content-type`, `idempotency-key`, `traceparent`, `user-agent` |
| Lifecycle | `content-type`, `traceparent`, `user-agent`, `x-addon-lifecycle-token`; no `clockify-signature` |

- The action URL was recorded on time-entry events, the lifecycle agent on the deletion call only.
- The trace context comes from the idempotency key or the lifecycle token, so a replay with the same key repeats every header.
- Recorded keys had 48 characters and were neither UUIDs nor lowercase hex. The emulator keeps the attempt ID or the caller's key, which replays and `local.events` need.

## Emulator code

| Part | Decision and evidence |
| --- | --- |
| `emulator-admission.mjs` `neutralSettings` | The older recordings come from one workspace and the `live-*.json` recordings from a second one, which has another value for seven settings. Requests of the same kind got the same status in both. No recording changes one of the seven alone. In the seven recordings of the test in `recorded-projects.test.mjs` each of them kept 227 requests from an answer (`lockTimeZone` 144 of these), and each request now gets its recorded status, for example live-outside-projects.json rows 11 (a new task, 201), 17 (a project, 200) and 20 (a list of tasks, 200) and live-other-entries.json row 8 (a list of entries, 200). Without a decision for the settings as they are, the default mode therefore asks again with the older values, and the evidence of the answer is `inferred`. Another value of these settings, for example `locationsEnabled: false` with a second change, still gets a 501, because no recording has it. |
| `emulator-categories.mjs` `categoryFacts` | The category controls wrote categories that no expense used, so a write on a used category abstains. Only the no-unit-price controls of `scripts/live/elevation-finance.mjs` support writes. A missing fixture or an untested restoration abstains. The captured name filters are prefixes, and the count fits on the first page, so a list that needs case folding, an infix match or a second page abstains. `expenseCategory`, which answers the twin's own requests, follows `spec/evidence/recordings/money-expense-lists.json` (rows 42 to 46 and 63 to 66), which records all three. |
| `emulator-entry-controls.mjs` `completeManualPost` | The presence of `billable` is captured apart from the other entry facts: the wire controls sent no flag or an explicit false. Both kept one task and one tag. |
| `emulator-fields.mjs` | The status of a field belongs to the workspace. A project assignment does not change it, also when it makes an inactive field visible. The SDK has direct permission cases for the optional visible TXT operations; other shapes need their own full-profile owner receipts. Shape keys hold no text, choices, field values, workspace IDs or project IDs. The entry-field transport guard checks exactly two different choices and reads them back. Recordings omit that array, only the build adapter can use the redacted projection, and a real dropdown POST or PUT must supply its choices. The probes did not show the effect on existing values or on edits while a timer runs, so a field request abstains while an entry runs or holds a value for the field (`fieldRequest`). |
| `emulator-records.mjs` | A batch read, a bulk edit and a bulk delete of several entries answer in the order of the request, and members that one request adds to a project stand in its order. Clockify has no such order: with two entries its replies have the order of the request 4, 4 and 340 times and the other one 8, 6 and 56 times (`live-timers.json` rows 134 and 148 are the same kind of request with both orders). An add-on must find each entry by its ID. |
| `emulator-time.mjs` `limiter` | The default request counts are the documented ones. The rolling window, the charging point and the synthetic 429 body are local choices: the sandbox recordings hold no 429. |
| `emulator-time.mjs` `totalProjection`, `replica` | Entry visibility and totals are separate reads, so the two total projections stay independent, and a delayed write is never published after a later edit or deletion of the same entry. Only creation was timed, so a later change to a pending record cannot show it early or bring back a deleted row. |
| `emulator-timing.mjs` `parseReadAfterWrite`, `checkActorRun` | The transport stamped the dispatch and the completed response relative to the start of one serial run. Poll intervals and sleeps alone cannot show when a resource became readable. The four-writer run is kept apart from the earlier owner-only run on purpose. The sandbox checked the roster in memory and discarded names and IDs, so the redacted entry receipts must prove four consistent, different writers. |
| `emulator-totals.mjs` `parseTotalExperiment` | The experiment measures when completed entry minutes show in the totals, apart from entry GETs: one project, one task, two rounds. The third minute of each round belongs to the project alone and must leave the task at two minutes. Only the first write has a known zero baseline, so only it can stop early at `totals-window-tasks`. That stop needs exactly 12 zero reads of each pending resource, the last one sent at least 100 seconds after the write. A read of the unchanged task checks isolation but cannot time propagation. A zero after deletion cannot time it if the resource never showed the saved minute. |
| `emulator-reports.mjs`, group colours | Clockify gives a group without its own colour one of a fixed palette, and the recordings show no rule. The twin picks from the recorded palette by the group's ID, so a group keeps its colour. `test/report-surface.test.mjs` does not compare these colours. |
| `emulator-shared-reports.mjs`, links | A shared report link has no workspace in its path, so the workspace check of the live probes (`checkTarget`) rejects it. The rules come from recordings of whole replies: `live-shared-reports.json` and `reads-uncalled-*.json`. The twin answers 501 for links they do not cover: a type other than `SUMMARY`, `DETAILED` and `WEEKLY`, a private report of another person that does not name the project manager who opens it, and a report whose author is no administrator. It also answers 501 for the link and the lists while a seeded report names a user group that the twin does not hold, and for the deletion of a user group that a public report names, or a report with other viewers: one recording shows a deleted group, of a private report without other viewers. `filters.workspace` is a copy of the workspace. A setting with the same name there has the workspace's value. Only the overtime period is recorded before and after a change. With another value of one of the others the reply has the header `X-Clockify-Emulator-Evidence: inferred`. Kiosks, public entries only for administrators, tracking without seconds, the rounding and the lock date have other names there, and every recorded link shows them in one state: for another state the twin answers 501. `onlyAdminsCanChangeBillableStatus` is false in a link also while the workspace has it on (`live-settings-billable-expense.json` rows 28 and 29). |
| `emulator-report-rules.mjs`, project managers | The key labelled `project_manager` in the developer workspace has no role, so its rows in `spec/evidence/recordings/report-surface-*.json` name a second member. The answers to a project manager rest on `spec/evidence/cassettes/elevation/`, where the roster of each recording shows the role. |
| `cassettes.mjs` `projectEvidence`, `checkedPath`, `expenseForm` | The field lists keep the projection of `scripts/live/elevation.mjs` independent of an SDK build. The projector never serializes a generic body, header map, error, URL or free-form label. Of a custom field of an entry it keeps only the reference and source, because the value can hold personal text, nested records or other private data. A path holds only literal workspace route segments of the operation catalog or entity IDs; another component is refused. The recorder copies the no-file expense forms of the live finance lane and records no other multipart body, raw boundary, file, free-form note or unexpected field. |
| `cassettes.mjs` `legacyRow`, `replayBody` | The three original single-operation fixtures are older than the current operation IDs. Older elevation captures left out expense notes and the two static invoice line labels (`applyTaxes`, `itemType`). Replay matches each recorded field and accepts only these omissions on these operations. |
| `scenarios.mjs` profiles, sample values and lock schedules | Only the rounding combinations that `scripts/live/elevation-rounding.mjs` observed are accepted. Custom field sample values are synthetic: raw values of live entries are never recorded, and LINK values are strings that are never fetched. The lock cutoffs are snapshots from capabilities-fields-{locked,automatic}, and `test/lock-schedules.test.mjs` checks the exact cassettes and all role outcomes. Never roll a cutoff forward from the seed clock or assume a fixed UTC offset. |
| `scenarios.mjs` `approveOwnWeek`, `addCurrencies`, `appendSeed` | The approved-week fixture is synthetic. It uses the approval range check of the role mock (owner and instant) and gives the measured code 4005 on member and owner updates and on a member delete. The billable hours of the currency scenario are synthetic, with rates in minor units as in `OpenapiRateDto`; it assumes no exchange rate or report amount. Appended records are independent wire-shaped fixtures, and their generated IDs use a namespace apart from role-mode writes. An appended entry with an `end` takes the stored read form (ISO 8601 `duration`, or null when `end` is null). An entry without `end` stays as supplied, because older fixtures use that form for finished entries. |
| `scenarios.mjs` `seedWorkspace` | Only the standalone required-custom-fields scenario models the four-role entry-field captures; composed fixtures keep their historical behavior. Unlike historical profile a, both elevation settings probes of December 13 allowed a completed own entry without a project. That replacement stays local to the locked and archived scenarios and to the selected role and profile. The scenarios replay the exact recorded settings projection: a lock or archive control merged into historical role defaults would add settings that the experiment never recorded. Both elapsed DST intervals were checked across four roles in intent-dst-20261213080659368. |

## Mock server (`mock-clockify-server.mjs`)

| Part | Decision and evidence |
| --- | --- |
| `readBody` | The mock reads a request body once and keeps it on the request. A role-mode route that is not measured hands the request to the default route, which reads the body again. |
| Invoices (measured 2026-12-10) | Item add (`POST /invoices/{id}/items`): the wire quantity is ×100 and `unitPrice` is plain minor units, so amount = quantity × unitPrice / 100. The answer is the invoice, and the mock does not total taxes. Status (`PATCH /invoices/{id}/status`): PAID follows payments, a manual PAID is refused, and SENT answers 200 with no body. Update (`PUT /invoices/{id}`): the percents are stored and read back ×100 under their read names (`taxPercent` as `tax`, `tax2Percent` as `tax2`, `discountPercent` as `discount`), and a `taxPercent` above 0 sets `applyTaxes` of each item to TAX1. |
| `mockWorkspaceSettings`, `entryFieldInput` | The approval settings are as read in the role workspace: team managers and admins approve timesheets and expenses each week. The entry-field controls use synthetic times, descriptions and field values. Only an explicit WORKSPACE value on the per-user route was measured. |
| `report-rows.mjs`, `fixtureEarnings`, `fixtureMeasure` | The detailed report of the emulator and the owner fixture of the mock share the rounding, pricing and totals of `report-rows.mjs`. Hours are seconds divided by 3600, then times the rate: reports-rounding-nearest-15-20261213044720622 returned 450.25000000000006 for 1801 seconds at 900. That capture keeps a fractional global total and rounds EARNED by currency, so the rate-seconds are summed before a measure is rounded. The other earned amounts of pricing fixtures are synthetic; the wire shapes come from reports-shape-20261213035458398 and reports-rates-20261213035604129. The scalar total of several currencies is their plain sum, not converted, beside the amount of each, as rows 18 to 24 of reports-shape-20261213035458398 have it (37000 for USD 21000 and EUR 16000); until 2026-12-23 the mock gave null. A group with several currencies is not recorded and has no scalar. Never use the current project rate for an unknown entry rate. In reports-measures-20261213050121455 and reports-measures-rounded-20261213091208931, only EARNED returned positive billable seconds. These observations stay local to the two measured owner fixtures, with separate days and one USD project. The mock keeps the observed scalar, also the fractional residue on unrounded PROFIT, while the itemized amount and each detail row are whole. PROFIT rows carry a cost rate but no rate field. In both owner-only weekly captures, HIDE_AMOUNT cleared the totals but kept day and group amounts, and the EARNED user days left out nonbillable entries while their project children and total durations kept them. Each finished row is rounded before grouping or paging, also a row that rounds to zero. The rounder accepts only the four recorded workspace rules, and the enabled flag of the workspace was false in the captures. |
| Scenario and starting-state reads | In a seeded scenario, a GET of a project or time entry that the state no longer holds answers `not_found`, and a removed fixture never answers a measured read or falls through to a generic list route. Each role was measured once, in the starting state, on: the weekly, attendance and detailed expense reports, holidays in a period, scheduling totals, an unknown invoice or webhook, a client, project custom fields, updated entities, invoice info, a tag, a time-off policy and its balances, user info and a batch of own entries. The routes of the last round answer as their case was measured: entries deleted in one request, the workspace rates, an invoice, a project from a template, and the others next to their own resource. The invoice create and item add of the owner go to the default route, which keeps the invoice. A hydrated project read carries the tasks of the project, also for a role that cannot list tasks. |

### Role mode (`roleProfile: { matrix, role, profile }`)

- Each request gets the status that Clockify gave that role under that settings profile in `spec/evidence/role-access-matrix.json`.
- A profile that did not measure a case uses the profile-a row of the role.
- A request that no case covers keeps the default behavior for the owner and is a 404 for other roles. The request log marks it `case: null`, and marks an answer derived from a measured case "derived".

| Derived answer | Rule |
| --- | --- |
| `hidden_project` | A by-ID call on the hidden project or its task answers 403 if GET of that project is 403. An entry on it answers like `entry.create_on_hidden_project`. |
| `public_as_joined` | GET of the task on the public project answers like the task on the joined one. |
| `owner_any_target` | An owner call on the hidden or public fixture answers like the same call on the joined one. |
| `created_project` | A project created at run time reads like the joined one. |
| `not_managed` | A member or a team manager answers on any project as on the public one where it was measured. |
| `no_project` | A timer without a project starts like one without a task and cannot be stopped. |
| `other_entry` | GET and DELETE of the entry of another user answer like its list and update. |
| `assignment_write` | A role refused the creation of an assignment is refused its change and deletion. |
| `refused_first` | A role refused a single invoice or webhook is refused before the ID lookup. |
| `timesheet_type` | A submission that names the TIMESHEET type answers like one that names no type. |
| `new_name` | A role told that the own name of a group exists renames the group to a name that no group has. |
| `refused_like_approval` | A role refused an approval under profile i is also refused its withdrawal. |

Profiles f to i hold only their own cases; other requests answer as in profile a.

| Profile | Setting | Cases |
| --- | --- | --- |
| f | Tag and Description required | Entry cases. Clockify names the description first when both are missing. |
| g | View everyone's assignments, and Edit time and expenses for others, on | The assignment list, and the entry and expense of another user. |
| h | View hourly rates and amounts on for the Project manager | Member, task, billable and cost rates of a project. The workspace settings were not read in that state. |
| i | Approve timesheets on for the Project manager, off for the Team manager | Approvals: the project manager lists and decides; the team manager and the member are refused. |

Writes:

- **Shared reports.** The owner makes, reads and deletes one; other roles are refused when they make one.
- **Projects.** Writes on one project were measured once per role: the project manager on a project it manages and on a public project of the owner, a member and a team manager on a public project, and the owner on either. On the public project of the owner, the template mark and task edit of the project manager pass, and each other write is refused.
- **Admin writes.** Writes on an expense category, a time off policy, the grants of a balance and the rate of an existing user are refused to the three roles. A team manager reads the grants of a user it manages. The owner was measured on the manager and admin writes in the starting state: each succeeds, except a rename of a group to its own name and the rate of a user that does not exist (400 each).
- **Approved period.** An entry in an APPROVED period is refused with 4005 on edit and delete, while its GET still says `isLocked` false: measured for the member and owner, derived for other roles.
- **Entry PUT** replaces the entry: a task left out, blank or null is removed, no project is refused while the workspace requires one, and a task of another project is refused.
- **Time off.** The writes on one policy and on the grants of a balance were measured on a policy of the owner: a change adds to the grant (1, then +2, reads 3), and only the owner changes or removes one.
- **Expenses.** An expense of the member was read: the member read its own, and both manager roles read it too. An update for another user was measured for a team manager with "Edit time and expenses for others" on, on an expense of a team member.
- **Users and groups.** A grant of manager rights by the owner answers as measured on a project that the user can see. The owner was measured with the status that the user already had and with an ID that names no user, so its status change and its rate for an existing user go to the default route. A role that can rename groups is told that the own name of a group exists (400).
- The entry-field controls come from capabilities-entry-field-measure[-project][-optional] in `spec/evidence/cassettes/elevation` (`roleProfile.entryField`, `roleProfile.lockSnapshot` and the elevation scenarios). The lock controls cover only described one-minute own entries on an active public project.
- Unmeasured requests, also changed or seeded running entries, never fall through to the permissive owner mock or to the historical role matrix.
- The locked and archived scenarios are opt-in and apply only to finished, unassigned own entries (capabilities-locked-20261213022453367, capabilities-entities-public-entries-20261213055206598). The required-custom-fields scenario covers only an omission on a completed own entry (testkit-custom-fields-20261213032246937).

## Tests

| Part | Decision and evidence |
| --- | --- |
| `test/emulator-entry-controls.test.mjs` | The compact model measured only the linked GET of another user. The expanded model also covers the self GET of the entry owner: that read answers 200 there and 501 under the compact model. |
| `test/emulator-fields.test.mjs` | In one training profile (capabilities-sweep-default-billability-off-fields-20261214091130893) the field list of the project was empty right after a successful assignment. Other successes cannot erase that miss, so with those settings the emulator answers 501 for that list. |
| `test/emulator-measurements.test.mjs` | Unlike the fresh-engine benchmark, the test keeps one emulator for each `readAfterWrite` mode across all recordings, which proves that each registered delay is used. |
| `test/emulator-settings.test.mjs`, compact settings | The compact (0.11) controls measured neither `onlyAdminsSeeBillableRates` nor `onlyAdminsSeeProjectStatus`, so under either switch a project read or template mark answers 501 with compact recorded settings and 200 with current settings. The current controls show that `expensesEnabled` has no effect on a project create, so a create without it answers 201 with current settings and 501 with compact settings. In a checkout with only 0.11, the compact recording is the native DTO, so unmarked compact settings replay with 200. A current matcher never replays the same partial input: it predicts `unknown` with no HTTP status, and the emulator answers 501. |
| `test/entry-fields.test.mjs` | The TXT controls omit `fieldType` from the probe entity, and each tape records the visible field on the workspace inventory read (case `entry-field-inventory`), so the test takes the field type from that read. Cassettes keep only the field reference, never its value; the test supplies synthetic values in the same position within the dropdown choices. |
| `test/report-cassettes.test.mjs` | The test credentials (`zz-sdk-test-credential`, `-addon`, `-bearer`, `-cookie`, `-nested`) look like allowed test labels, so only credential scrubbing can remove their echoes from a recording. |
| `test/report-rounding.test.mjs` | A measured permission denial comes before the local fixture guard: a member under profile d gets 403, not the 404 `not_found` of the guard. |
| `test/scenarios.types.mts` | The standalone type check (`npm run type-check -w @apet97/clockify115-testkit`) compiles this file without SDK imports, so the file declares its own branded `Id` type. |
