# Workspace evidence

The [ledger](../spec/evidence/live-probe-ledger.json) records **904 runs and 207,859 API calls** in the pinned global Trial workspace. That includes setup, checks, interruptions and cleanup. A permission answer concerns one action, caller, target and settings profile. A successful write alone cannot establish the saved state.

[Look up a case](#find-a-reproducible-case) · [Trace a refusal](#derived-refusals-checked-live) · [Check limits](#limits-of-the-measurements) · [Reproduce offline](#reproduce-the-coverage-comparison)

## Find a reproducible case

From the repository root with development dependencies installed, run any of these offline queries.

```sh
node scripts/capability-evidence.mjs
node scripts/capability-evidence.mjs projects.create member
node scripts/capability-evidence.mjs workspaces.updateUserStatus admin
node scripts/capability-evidence.mjs tasks.update team_manager+project_manager
```

Copy a result’s `context` into `canPerform(action, context)`. Follow `source` to the redacted recording and read the zero-based `rows` index. The viewer keeps `cases`, `derived` rules and `historical` scenarios separate. [How to interpret an answer](./capabilities.md#reading-a-decision)

| Evidence in the current build | Scope |
|---|---|
| 44,516 single-role observations | 79 recorded profiles. Of 175 actions, 158 have all four base roles. Only `invoiceSettings.update` has partial coverage. |
| 283 combined-role observations | A team manager who also manages projects. Separate from the single-role count. |
| 351 [historical cases](../spec/evidence/role-access-matrix.json) | Ten actions have only historical observations. Six have none. |
| 3,066 refusal rules | 312 disabled-module, 2,019 refused-role, 664 required-field and 71 entry-policy rules. A rule can answer many questions. |

### Counting coverage

The [published tables](./capabilities.md#coverage-and-live-validation) repeat a panel of 3,443 distinct questions per profile. Repeating the same request adds no weight. Here is the global Trial slice of [the JSON report](../spec/evidence/capability-coverage.json).

| Set | Questions | Observed | Derived, disabled module | Derived, refused role | Derived, required field | Documented | Inferred | Unknown |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| 79 recorded profiles | 271,997 | 142,000 | 297 | 10,876 | 5,836 | 316 | 9,688 | 102,984 |
| Five held-out profiles | 17,215 | 10,764 | 144 | 12 | 0 | 20 | 629 | 5,646 |

Of the unknowns, 9,478 recorded and 800 held-out questions conflict with Kiosk or lock state. The remaining 93,506 and 4,846 are addressable gaps. Separate tables cover the admin and combined manager.

## Inspect a settings comparison

1. Open `actions["projects.create"]` in the [settings index](../spec/evidence/capability-settings.json). Compare `irrelevant.forceDescription` with `relevant.onlyAdminsCreateProject`.
2. Resolve each `[source, row]` through the index’s `sources` array and the recording’s `rows`. Compare the same operation, role, request shape and target conditions. A later controlled pair can supply proof while the earliest exact observation keeps its citation.
3. Check `scoped` for the caller and `mediated` for lock controls. An action-wide difference can coexist with agreement for one role. The SDK exposes those proofs in `match.ignoredSettings` and `match.mediatedSettings`.

**Relevance** needs a controlled change in outcome. **Irrelevance** needs agreement by the owner, team manager, project manager and member on a comparable pair. A counterexample wins. **Role-scoped irrelevance** applies only to the agreeing role. Interactions that change an outcome cancel a proposed exemption. Comparisons awaiting held-out checks remain in [`SCOPED_PENDING`](../scripts/lib/capability-settings.mjs).

The [behavior reference](https://apet97.github.io/clockify-ts-sdk/behavior/projects.create/) links each pair. Equal HTTP statuses can conceal a changed result, such as a timer stop saved at a different second.

## Workspace settings recorded

The [expanded baseline](../spec/evidence/cassettes/elevation/capabilities-sweep-full-baseline-20261214001756817.json) retains 64 of 69 top-level fields and compares 82 paths. The recorder omits company address, custom labels, three free-text labels, identifying lists, break project and task IDs, and audit start dates. It validates typed switches, durations and known choices. Nested fields and page flags are compared separately.

Older receipts have 30 fields and 36 paths. The 46 newer paths appear in `additional`. A pair needs the same projection on both sides. Only saved 0.11 cases take `recordedSettings: "0.11"`. Missing `timeOff.active` in a current response cannot establish the older permission to list policies.

| Check | What the controls establish |
|---|---|
| Required fields | Across 244 attempts covering the 12 UI combinations, 116 succeeded, 112 named a missing field and 16 failed on a task without its project. Paired requests confirm those 16 cases. Requiring a task also required a project. |
| Expanded field checks | Of 144 manual writes with combined requirements, 48 succeeded, 84 named a missing field and 12 failed on task/project combinations. A duplicate relies on an unchanged source entry, a previous successful copy and confirmed removal of that copy. |
| Custom fields | Required text, number, link, choice and checkbox cases need matching settings, field state and supplied-value readback. A new LINK field can be optional until updated. The measured policy allowed members to edit (`onlyAdminCanEdit: false`). [Input shapes](./capabilities.md#visible-time-entry-fields) |
| Reports | The first one-day weekly queries all returned 400. The [seven-day control](../spec/evidence/cassettes/elevation/capabilities-sweep-weekly-control-20261213214753712.json) establishes the comparison. Amount visibility depends on the caller’s own settings. |
| Mirrored switches | The scheduling parent and nested enable flag move together. Creation policies can change both a boolean and the nested permission. A change in one pair establishes no effect for unrelated siblings. |
| Visibility | Public-project restriction was recorded only with `onlyAdminsSeeAllTimeEntries` enabled. The compiler changes both flags together and keeps the most specific matching change on replay. A manager may still need `managerEntryVisibility`. |
| Delivery | [The zero-ID filter](../spec/evidence/cassettes/elevation/capabilities-sweep-reference-addon-20261214005727289.json) returned an empty list for the owner and 403 for the other roles. It used no installed add-on. A webhook status read cannot establish delivery. |

### Plan and role sources

Follow the [plan table](../spec/model/plans.md) to a feature’s minimum tier and its [cited sources](../spec/model/plans.json). A role restriction also needs a concrete refusal for that action and role. The [role model](../spec/evidence/capability-roles.json) excludes unsupported ownership, SSO and invitation operations.

Two counterexamples matter. A member could set and clear a template on the owner’s project despite editing restrictions. A member could delete an own expense despite creation and edit refusals. The [compiler exclusions](../scripts/lib/capability-inference.mjs) protect all affected roles.

## Admins, combined roles and derived refusals

### Admin compared with the owner

The reference run and profiles A–E each paired 244 admin requests with owner requests. **All 1,464 HTTP status pairs agreed.** Four pairs per run were ambiguous 400s. The SDK made 1,250 predictions (1,242 inferred and eight derived from disabled modules), with zero mismatches and 214 unknowns. The paired runs are validation data.

The [exception recording](../spec/evidence/cassettes/elevation/capabilities-sweep-admin-exceptions-20261215230002632.json) includes an owner read after each attempt confirming the target was unchanged.

| Admin request | `targetRole` | Response | Evidence |
|---|---|---|---|
| Deactivate another admin | `admin` | 403, code 501 | Observed at row 20 |
| Deactivate the owner | `owner` | 403, code 501 | Observed at row 23 |
| Remove `WORKSPACE_ADMIN` from another admin | `admin` | 400, code 501 | Inferred from the [admin rule](../spec/evidence/capability-roles.json#/admin/exceptions/0), corroborated by row 17 |

A 400 alone cannot establish lack of permission. The demotion case does not cover removing a different grant from the same user. For a regular target, supply `targetRole: "other"` and the actual `assignedRole` for a role change.

### Team manager and project manager combined

One caller held both grants. The [reference run](../spec/evidence/cassettes/elevation/capabilities-sweep-team-manager-project-manager-reference-20261216003331358.json) supplied 244 direct cases. All 244 [profile A checks](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-team-manager-project-manager-heldout-a-20261216004308698.json) agreed, with 242 observed and two inferred answers. Neither the validation run nor its settings enter training.

The [managed project](../spec/evidence/cassettes/elevation/capabilities-sweep-combined-managed-reference-20261216045328837.json) and [manager-edit comparison](../spec/evidence/cassettes/elevation/capabilities-sweep-combined-managed-manager-edit-20261216045216439.json) added 39 distinct combined cases. The caller could edit the project, its estimate and its tasks. Task and project-user rate writes returned 403. For a managed person, enabling manager edits allowed the five tested time writes and expense deletion. Expense creation and editing still returned 403.

For a team manager alone, all eight writes failed with edits off. With edits on, the same six operations succeeded for an assigned person and none succeeded for an unassigned person. The runner verified manager lists before and after, and matched each existing record to its creation receipt. Project management alone cannot establish a team assignment.

### Eleven newly observed actions

All four base roles tried these operations. The owner succeeded and each other base role received 403 in the measured cases. The recordings cover disposable resources and a designated test account.

| Actions | Recorded control |
|---|---|
| `userGroups.addMembers`, `userGroups.removeMember` | [Temporary group](../spec/evidence/cassettes/elevation/capabilities-sweep-new-actions-groups-20261216034817349.json) with membership checked after each change |
| `balanceAssignment.createBalanceAssignment`, `.updateBalanceAssignment`, `.deleteBalanceAssignment`, `balances.update` | [Temporary leave policy](../spec/evidence/cassettes/elevation/capabilities-sweep-new-actions-balances-20261216034932601.json). Changes are deltas. The runner checked the original balance after reversal. |
| `users.giveRole`, `users.removeRole` | [Project manager grant](../spec/evidence/cassettes/elevation/capabilities-sweep-new-actions-roles-20261216035004688.json) on one disposable project. The roster confirmed grant and removal. |
| `invoicePayments.create`, `invoicePayments.delete` | [Unsent invoice](../spec/evidence/cassettes/elevation/capabilities-sweep-new-actions-payments-20261216035024394.json). The payment list supplied the payment ID for deletion, which can contain letters. |
| `workspaces.updateUserStatus` | [Deactivate and reactivate](../spec/evidence/cassettes/elevation/capabilities-sweep-new-actions-user-status-20261216035329273.json) the test account. The owner restored `ACTIVE`. |

**Partial coverage** — [`invoiceSettings.update`](../spec/evidence/cassettes/elevation/capabilities-sweep-new-actions-invoice-settings-refusals-20261216040200938.json) returned 403 for both managers and the member. Owner and admin writes could change shared defaults, so the runner skipped them. The SDK makes no success claim.

### Workspace and user rates

[Four base roles](../spec/evidence/cassettes/elevation/capabilities-sweep-rates-20261215205455766.json) and [the admin beside the owner](../spec/evidence/cassettes/elevation/capabilities-sweep-rates-20261215230208580.json) tried workspace billable and cost rates, then a user’s hourly and cost rates. Owner and admin could change all four. The two managers and member received 403, code 501.

Preserve currency explicitly on the workspace billable rate. Omitting currency can reset it to USD. The runner compared amount and currency after restoring each original. It skipped unset user rates because no API operation clears a first rate.

### Fixed and automatic locks

[Fixed](../spec/evidence/cassettes/elevation/capabilities-sweep-locks-fixed-20261215210326909.json) and [weekly automatic](../spec/evidence/cassettes/elevation/capabilities-sweep-locks-automatic-20261215210538862.json) cutoffs gave the same pattern. The owner could write before and after. Other base roles received 403, code 1003 before the cutoff on ordinary completed-entry writes and succeeded afterwards. [A separate cutoff](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-locks-heldout-20261216072151550.json) supplied 80 validation probes.

- **Mediated locks** — for eight operations the known `entity.locked` value can explain differences between two known cutoffs. A lock-free workspace requires separate agreeing controls for an explicitly unlocked entry. Missing schedules and missing entity facts give no exemption.
- **Timer before the cutoff** — a start can return 201 and `isLocked: false` while running. The three non-owner roles then received 403/1003 when stopping. A successful stop applies the saved entry’s lock state.
- **`timeEntries.markInvoiced`** — non-owners received 403/501 on both sides. This is a role refusal independent of that cutoff. A successful request alone did not confirm a changed invoicing flag.

### Leave requests and approvals

The [24 leave probes](../spec/evidence/cassettes/elevation/capabilities-sweep-time-off-20261215205856671.json) used a temporary policy. Each base role could submit and withdraw its own request. Owner and team manager could submit, approve, reject or withdraw for another user. Project manager and member received 403. Decided requests could no longer be withdrawn. Archiving and deleting the temporary policy removed them, and the existing lists matched afterwards.

The [timesheet approval comparison](../spec/evidence/cassettes/elevation/capabilities-sweep-approvals-20261215205957453.json) was read-only. Owner and team manager could list pending, approved and withdrawn requests. Project manager and member received 403. Approval reads establish no write permission.

### Derived refusals checked live

**154 of 154 confirmed, zero pending, zero contradictions.** The [sample](../spec/evidence/capability-settings.json#/derived/spotChecks) spans 46 combinations of rule and action family. The 17 completed spot-check recordings contain 212 tagged attempts including repeats. None supplies a training row.

| Rule | Confirmed / planned | Evidence required |
|---|---:|---|
| `disabled-module` | 22 / 22 | A controlled owner refusal with the feature off, extended to the tested role. |
| `refused-role` | 115 / 115 | A 403 for the planned role, operation, entity and selected changes. |
| `required-field` | 12 / 12 | The expected 400 and API code plus a successful control for the same check, target and missing field. |
| `entry-policy` | 5 / 5 | A 403 with the same lock or Force timer code. Existing check IDs keep their original prefix. |

Six earlier attempts used entries that differed from the planned cases. The [five timer checks](../spec/evidence/cassettes/elevation/capabilities-spot-check-sweep-checks-20261216110759524.json) now pair each refusal with a successful correction on the same timer. The [Force timer check](../spec/evidence/cassettes/elevation/capabilities-spot-check-sweep-checks-20261216110835602.json) uses the project manager’s own linked entry. The verifier checks the setup request and saved entry against the actor and declared facts. New field controls carry the probe’s check ID. Older controls must match the entry and correction in the recorded requests and responses.

A check confirms the **refusal**. It does not always isolate its cause. In [one run](../spec/evidence/cassettes/elevation/capabilities-spot-check-sweep-checks-20261216080727443.json), five full-profile lookups select a disabled module before the planned role rule. One `tasks.update` lookup needs the team manager’s creation choice. Those six requests still returned 403. Two older module cases had no extra setting to tighten. They were checked with the module disabled.

The [compiler](../scripts/lib/capability-inference.mjs) prefers the most specific measured change, keeps a stable choice across recording order, and checks each tag against the actual plan, region, credential type, request and settings. A contradictory check disables that rule for its action family and fails generation. Two separate training conflicts on `timeEntries.createForUser` and `timeEntries.update` for a team manager exclude the conflicting anchors.

## Limits of the settings comparisons

Across 159 actions with current observations, [13,038 action–setting comparisons](./capabilities.md#settings-comparisons) classify 151 as relevant, 5,351 as irrelevant and 7,536 as untested. The 16 other actions have no current settings comparison. Each untested path must match. One switch varying elsewhere cannot prove it harmless here.

**Forty paths lack an isolated comparison for every action.** The table below lists why. A spot check can exercise a setting without establishing its independent effect.

| Area | Setting paths | Why they remain untested |
|---|---|---|
| Audit | `auditLogSettings.auditEnabled`, `auditLogSettings.clientAuditing`, `auditLogSettings.expensesAuditing`, `auditLogSettings.projectAuditing`, `auditLogSettings.tagAuditing`, `auditLogSettings.timeEntryAuditing` | The trial lacks the Enterprise audit log. |
| Approval policy | `approvalSettings.approvalEnabled`, `approvalSettings.approvalPeriod`, `approvalSettings.approvalRoles`, `expenseApprovalSettings.approvalEnabled`, `expenseApprovalSettings.approvalPeriod`, `expenseApprovalSettings.approvalRoles`, `timeApprovalEnabled` | The workspace already had submitted requests. The campaign left the workflow and approval roles intact. |
| Sign-in and personal data | `highResolutionScreenshots`, `kioskAuthType`, `kioskAutologinEnabled`, `kioskPhotoCaptureEnabled`, `locationsEnabled`, `multiFactorEnabled`, `screenshotsEnabled` | No changes to authentication, location tracking, screenshots or photo capture. |
| Kiosk permissions | `canManagerLaunchKiosk`, `kioskProjectsAndTasksEnabled` | The kiosk module was varied. The two additional permissions were not varied separately. |
| Scheduling and leave visibility | `schedulingSettings.canSeeBillableAndCostAmount`, `schedulingSettings.everyoneCanSeeAllAssignments`, `schedulingSettings.whoCanCreateAssignments`, `timeOff.regularUserCanSeeOtherUsersTimeOff` | Targeted probes covered assignment and leave actions without isolating these audience and amount controls. |
| Work schedules and breaks | `breakSettings.breaksEnabled`, `overtimeCalculationPeriod`, `workCapacity`, `workingDays` | The campaign did not vary these policies independently. Changing the start of the week does not test the working days. |
| Display and defaults | `canSeeTracker`, `currencyFormat`, `favoriteEntriesEnabled`, `numberFormat`, `projectFavorites`, `projectPickerSpecialFilter`, `timeViewMode` | These preferences were outside the targeted comparisons. A name that suggests a display preference is insufficient evidence. |
| Billing and report options | `activeBillableHours`, `timeRoundingInReports`, `whitelistedForAggregateView` | No isolated comparison was recorded for these fields. A request that uses a rounding option does not test the workspace default. |

## Visibility after a write

A success response sometimes preceded a readable record. A deleted fixture could briefly reappear. The runner rechecks only the expected state, identity and complete lists. A missing, changed or ambiguous target stops the comparison. It never repeats a measured write to turn an error into a success.

Each completed profile differed from every training profile by at least three independent settings, including each caller’s view. [The coverage report](../spec/evidence/capability-coverage.json) lists the inputs, completed sections, interrupted attempts, recoveries and extra checks. The observations below explain why the runner checks saved state separately.

### Profile A

A [deleted timer](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-a-entries-20261214102219905.json) left zero project time while the task still showed time. Lists could return entries after a confirmed deletion. The runner verifies the same targets and repeats interrupted sections with fresh fixtures. A second empty list by the owner alone cannot establish what a different caller sees.

### Profile B

An [entry linked to a project](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-b-entities-20261214114236058.json) and blank entries required independent inventory checks after cleanup returned 400. Blank controls use the original POST and recorded start time. A later read can replace an empty description with the same placeholder used for private text. A [fresh duplicate comparison](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-b-duplicates-20261214121256835.json) ended with zero totals.

### Profile C

After [successful deletes](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-c-duplicates-20261214134843391.json), one project counter moved from five minutes to minus five. Other attempts showed a different total on consecutive reads with no intervening write. Reconciliation checked entry inventories and the exact project independently. The runner keeps the zero-duration check before archiving.

### Profile D

Two unassigned members were available. The validation runner pinned one from the sorted roster and checked both candidates again before writing and after cleanup. A current assignment cannot establish identity across recordings.

[All 122 project reads](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-d-duplicates-20261214164842302.json) showed zero while 60 detailed reports agreed with the entry lists. All 12 duplicate predictions matched. In the [report comparison](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-d-reports-20261214165827872.json), 31 project reads also showed zero despite four one-hour entries. The owner verified entry IDs and billable seconds separately. All 96 report predictions matched. Cleanup required two zero reads 15 seconds apart and empty inventories.

### Profile E

With **Access reports** off, the member still saw the entry on six `HIDE_AMOUNT` requests. All 18 priced requests and the attendance query returned 403. See [rows 78, 196–207 and 211–222](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-e-20261214170320320.json). The [completed report comparison](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-e-reports-20261214173549837.json) separately confirmed 42 successes and 54 refusals. All 32 project totals read zero while entry reads and reports tracked the actual time.

### Timing experiments

In the [first](../spec/evidence/cassettes/elevation/testkit-timing-read-after-write-20261214045524081.json) and [second](../spec/evidence/cassettes/elevation/testkit-timing-read-after-write-20261214082619079.json) owner runs, all 120 first reads succeeded 73–187 ms after the creation responses. In the [four-writer run](../spec/evidence/cassettes/elevation/testkit-timing-read-after-write-20261214090046077.json), 79 of 80 entries were visible on the owner’s first read. For one member write, two GETs returned 400/501. The second went out at 186 ms and the confirming response arrived by 720 ms. These timings include pacing and network time. They establish no universal retry interval.

### Task billing and time totals

A task rename that omits `billable` needs a separate saved-task and list check under each `taskBillableEnabled` setting. A project total can lag, move backwards or stay at zero. When it never reaches the expected value the timing has no upper bound. The optional task billing and total experiments supplied no permission rules. See the [emulator report](./emulator-agreement.md) for replay coverage and exact HTTP differences.

## Limits of the measurements

| Outside the evidence | Why |
|---|---|
| Other credentials, plans and regions | Measurements used API keys on global Trial. Other tiers use [documented feature rules](./capabilities.md#plans-and-regions). All four audit HTTP 401 responses support the Enterprise plan boundary. They reveal no Enterprise role permission. |
| Account discovery, workspace creation, image upload and public report links | The workspace pin excludes these routes. The zero-ID webhook filter cannot establish access to an installed add-on. |
| Invitations, limited users and permanent membership changes | Invitations can notify people. The deprecated removal route cannot reliably undo a limited-user creation. The new group, role, status and balance checks used a test account. |
| Timesheet approval writes | The workspace had three pending and one approved request, plus an active webhook. Withdrawal would retain history and a write could trigger delivery. Only [historical cases](../spec/evidence/role-access-matrix.json) cover those writes. |
| Other lock zones and delegated cutoff cases | `lockTimeZone` could not be changed independently. Cutoff probes used the caller’s own timesheet. |
| Other combined roles and grants | Only team manager plus project manager was measured directly, including a managed project and a managed person. Other combinations depend on the single-role evidence. |
| Unset rates, invoice defaults and billing | No clear operation restores an unset rate. Payment tests used unsent invoices. No subscription changes or owner/admin invoice-settings writes were attempted. |
| Untested settings and targets | On A–E, 32 of 156 derived answers had matching measurements. The remaining 124 comprise 112 disabled-module and 12 refused-role answers. Zero observed answers were impossible. The 154 spot checks use a separate sample. |

## Reproduce the coverage comparison

All commands below read local files. No API key, workspace login or live probe is needed.

```sh
node scripts/live/elevation-evidence.mjs
node scripts/generate-capabilities.mjs --check
node scripts/capability-coverage.mjs --check
node scripts/emulator-agreement.mjs --check
node scripts/generate-behavior-site.mjs   # writes the local site to docs/api/behavior/ (ignored by Git)
```

The [compiler](../scripts/generate-capabilities.mjs) checks the ledger and recording digests. It excludes validation, spot checks and interrupted runs from training. [Coverage](../scripts/capability-coverage.mjs) compares the public SDK against every eligible measurement. A retry cannot erase a contradiction. Use `--refresh` on the coverage command to rebuild the JSON and marked tables while retaining SDK 0.11.0 counts. To replace those counts, `--write` needs the ESM capabilities module built from commit `33073a41b7123125456f1452f39ba6deb1790b12`.

Across A–E, 10,939 predicted requests matched (5,819 supported and 5,120 restricted). The checks covered 11,445 distinct predictions in the owner’s view and 24 additional caller-view questions. All five profiles have zero errors, zero unverified predictions and zero unverified caller predictions. Derived gaps are counted separately. Admin and combined-role checks compare each run with that actor’s reference questions, including the caller’s own settings when they differ from the owner’s.

## Checking cleanup after the settings campaign

The original 261 recordings covered 11,200 calls. The wider settings campaign added 539 recordings and 169,514 calls. The latest 104 recordings cover 27,145 calls, including eight interrupted runs. The ledger preserves all attempts.

The [final workspace inventory](../spec/evidence/cassettes/elevation/capabilities-validation-restored-20261216110959622.json) matched the starting settings and currencies. Only the pre-existing listener remained. The [record inventory](../spec/evidence/cassettes/elevation/capabilities-validation-restored-records-20261216111032016.json) checked the roster, entries including blank descriptions, templates, draft assignments, expenses and invoices. It found no matching fixtures. Searches include the days around recorded writes and verify exact start instants locally. These inventories are read-only.
