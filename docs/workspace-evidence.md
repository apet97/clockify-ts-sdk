# Workspace evidence

The [ledger](../spec/evidence/live-probe-ledger.json) lists every run and API call in the pinned global Trial workspace, with setup, checks, interruptions and cleanup. A permission answer is about one action, caller, target and settings profile. A successful write alone does not show the saved state.

[Find a case](#find-a-reproducible-case) · [Trace a refusal](#derived-refusals-checked-live) · [Check limits](#limits-of-the-measurements) · [Reproduce offline](#reproduce-the-coverage-comparison)

## Find a reproducible case

Install the development dependencies. Run a query from the repository root. It reads local files only.

```sh
node scripts/capability-evidence.mjs
node scripts/capability-evidence.mjs projects.create member
node scripts/capability-evidence.mjs workspaces.updateUserStatus admin
node scripts/capability-evidence.mjs tasks.update team_manager+project_manager
```

Copy the `context` of a result into `canPerform(action, context)`. `source` names a redacted recording and a zero-based index in its `rows`. The viewer keeps `cases`, `derived` rules and `historical` scenarios apart. See [how to read an answer](./capabilities.md#reading-a-decision).

| Evidence in the current build | Scope |
|---|---|
| 44,516 single-role observations | 79 recorded profiles. Of 175 actions, 158 have all four base roles. Only `invoiceSettings.update` has partial coverage. |
| 283 combined-role observations | A team manager who also manages projects. Separate from the single-role count. |
| 351 [historical cases](../spec/evidence/role-access-matrix.json) | Ten actions have only historical observations. Six have none. |
| 3,066 refusal rules | 312 disabled-module, 2,019 refused-role, 664 required-field and 71 entry-policy rules. A rule can answer many questions. |

The [coverage tables](./capabilities.md#coverage-and-live-validation) count these by question and by kind of evidence.

## Inspect a settings comparison

1. Open `actions["projects.create"]` in the [settings index](../spec/evidence/capability-settings.json). Compare `irrelevant.forceDescription` with `relevant.onlyAdminsCreateProject`.
2. Resolve each `[source, row]` through the `sources` array of the index and the `rows` of the recording. Compare the operation, role, request shape and target conditions. A later controlled pair can give the proof while the earliest exact observation keeps its citation.
3. Check `scoped` for the caller and `mediated` for lock controls. An action can differ for one role and agree for another. The SDK shows these proofs in `match.ignoredSettings` and `match.mediatedSettings`.

- **Relevant:** a controlled change of the setting changed the outcome.
- **Irrelevant:** the owner, team manager, project manager and member agreed on a comparable pair. A counterexample wins.
- **Irrelevant for one role:** applies only to that role.
- An interaction that changes an outcome cancels an exemption. A comparison that waits for a held-out check is in [`SCOPED_PENDING`](../scripts/lib/capability-settings.mjs).

The [behavior reference](https://apet97.github.io/clockify-ts-sdk/behavior/projects.create/) links each pair. Equal HTTP statuses can hide a different result, such as a timer stop saved at another second.

## Workspace settings recorded

The [expanded baseline](../spec/evidence/cassettes/elevation/capabilities-sweep-full-baseline-20261214001756817.json) keeps 64 of 69 top-level fields and compares 82 paths. The recorder leaves out the company address, custom labels, three free-text labels, identifying lists, break project and task IDs, and audit start dates. Nested fields and page flags are compared one by one.

Older recordings have 30 fields and 36 paths. The 46 newer paths are in `additional`. The two sides of a pair need the same projection. Only saved 0.11 cases take `recordedSettings: "0.11"`. A current response without `timeOff.active` cannot show the older permission to list policies.

| Check | What the controls establish |
|---|---|
| Required fields | In 244 attempts for the 12 UI combinations, 116 succeeded, 112 named a missing field and 16 failed on a task without its project. Paired requests confirm those 16. A required task also requires a project. |
| Combined requirements | Of 144 manual writes, 48 succeeded, 84 named a missing field and 12 failed on a combination of task and project. A duplicate result needs an unchanged source entry, an earlier successful copy and a confirmed removal of that copy. |
| Custom fields | A required text, number, link, choice or checkbox case needs matching settings, field state and a readback of the value. A new LINK field can be optional until you update it. Members could edit the field (`onlyAdminCanEdit: false`). [Input shapes](./capabilities.md#visible-time-entry-fields) |
| Reports | A weekly query for one day returned 400. The comparison uses the [seven-day control](../spec/evidence/cassettes/elevation/capabilities-sweep-weekly-control-20261213214753712.json). The visibility of amounts depends on the caller’s own settings. |
| Mirrored switches | The scheduling parent and its nested enable flag change together. A creation policy can change a boolean and the nested permission. A change of one pair shows no effect for other settings. |
| Visibility | The restriction to public projects was recorded only with `onlyAdminsSeeAllTimeEntries` on. The compiler changes both flags together and keeps the most specific matching change. A manager can still need `managerEntryVisibility`. |
| Delivery | The [zero-ID filter](../spec/evidence/cassettes/elevation/capabilities-sweep-reference-addon-20261214005727289.json) returned an empty list for the owner and 403 for the other roles, with no installed add-on. A webhook status read cannot show delivery. |

### Plan and role sources

The [plan table](../spec/model/plans.md) gives the minimum tier of each feature, with its [sources](../spec/model/plans.json). A role restriction also needs a recorded refusal for that action and role. The [role model](../spec/evidence/capability-roles.json) leaves out ownership, SSO and invitation operations.

Two counterexamples matter. A member could set and clear a template on the owner’s project although edits are restricted. A member could delete their own expense although creation and edits are refused. The [compiler exclusions](../scripts/lib/capability-inference.mjs) protect all the roles concerned.

## Admins, combined roles and derived refusals

### Admin compared with the owner

The reference run and profiles A–E each paired 244 admin requests with owner requests. **All 1,464 HTTP status pairs agreed.** Four pairs in each run were ambiguous 400s. The SDK made 1,250 predictions (1,242 inferred and eight derived from disabled modules), with zero mismatches and 214 unknowns. These runs are validation data.

In the [exception recording](../spec/evidence/cassettes/elevation/capabilities-sweep-admin-exceptions-20261215230002632.json), an owner read after each attempt shows an unchanged target.

| Admin request | `targetRole` | Response | Evidence |
|---|---|---|---|
| Deactivate another admin | `admin` | 403, code 501 | Observed at row 20 |
| Deactivate the owner | `owner` | 403, code 501 | Observed at row 23 |
| Remove `WORKSPACE_ADMIN` from another admin | `admin` | 400, code 501 | Inferred from the [admin rule](../spec/evidence/capability-roles.json#/admin/exceptions/0), corroborated by row 17 |

A 400 alone does not show a lack of permission. The demotion case does not cover the removal of another grant from the same user. For a role change of a regular target, supply `targetRole: "other"` and the actual `assignedRole`.

### Team manager and project manager combined

One caller had both grants. The [reference run](../spec/evidence/cassettes/elevation/capabilities-sweep-team-manager-project-manager-reference-20261216003331358.json) gave 244 direct cases. All 244 [profile A checks](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-team-manager-project-manager-heldout-a-20261216004308698.json) agreed, with 242 observed and two inferred answers. The validation run and its settings are not training data.

The [managed project](../spec/evidence/cassettes/elevation/capabilities-sweep-combined-managed-reference-20261216045328837.json) and [manager-edit comparison](../spec/evidence/cassettes/elevation/capabilities-sweep-combined-managed-manager-edit-20261216045216439.json) added 39 combined cases. The caller could edit the project, its estimate and its tasks. Task and project-user rate writes returned 403. For a managed person with manager edits on, the five tested time writes and the deletion of an expense succeeded. Expense creation and edits still returned 403.

For a team manager alone, all eight writes failed with edits off. With edits on, the same six operations succeeded for an assigned person and none for an unassigned person. The role of project manager alone does not show a team assignment.

### Eleven newly observed actions

All four base roles tried these operations on disposable records and a test account. The owner succeeded and the other three received 403.

| Actions | Recorded control |
|---|---|
| `userGroups.addMembers`, `userGroups.removeMember` | [Temporary group](../spec/evidence/cassettes/elevation/capabilities-sweep-new-actions-groups-20261216034817349.json) with membership checked after each change |
| `balanceAssignment.createBalanceAssignment`, `.updateBalanceAssignment`, `.deleteBalanceAssignment`, `balances.update` | [Temporary leave policy](../spec/evidence/cassettes/elevation/capabilities-sweep-new-actions-balances-20261216034932601.json). Changes are deltas. |
| `users.giveRole`, `users.removeRole` | [Project manager grant](../spec/evidence/cassettes/elevation/capabilities-sweep-new-actions-roles-20261216035004688.json) on one disposable project. The roster confirmed the grant and the removal. |
| `invoicePayments.create`, `invoicePayments.delete` | [Unsent invoice](../spec/evidence/cassettes/elevation/capabilities-sweep-new-actions-payments-20261216035024394.json). The payment list gives the payment ID for the deletion. The ID can contain letters. |
| `workspaces.updateUserStatus` | [Deactivate and reactivate](../spec/evidence/cassettes/elevation/capabilities-sweep-new-actions-user-status-20261216035329273.json) the test account. |

**Partial coverage:** [`invoiceSettings.update`](../spec/evidence/cassettes/elevation/capabilities-sweep-new-actions-invoice-settings-refusals-20261216040200938.json) returned 403 for both managers and the member. An owner or admin write can change shared defaults and was not sent, so the SDK claims no success.

### Workspace and user rates

[Four base roles](../spec/evidence/cassettes/elevation/capabilities-sweep-rates-20261215205455766.json) and [the admin beside the owner](../spec/evidence/cassettes/elevation/capabilities-sweep-rates-20261215230208580.json) tried the workspace billable and cost rates and a user’s hourly and cost rates. Owner and admin could change all four. The two managers and the member received 403, code 501.

Send the currency with the workspace billable rate. A request without it can reset the currency to USD. No API operation clears a first user rate, so unset user rates were not tried.

### Fixed and automatic locks

[Fixed](../spec/evidence/cassettes/elevation/capabilities-sweep-locks-fixed-20261215210326909.json) and [weekly automatic](../spec/evidence/cassettes/elevation/capabilities-sweep-locks-automatic-20261215210538862.json) cutoffs gave the same pattern. The owner could write on both sides of the cutoff. On ordinary writes of completed entries, the other base roles received 403, code 1003 before the cutoff and succeeded after it. A [separate cutoff](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-locks-heldout-20261216072151550.json) gave 80 validation probes.

- **Mediated locks:** for eight operations, a known `entity.locked` explains the difference between two known cutoffs. A workspace without a lock needs its own agreeing controls for an explicitly unlocked entry. A missing schedule or entity fact gives no exemption.
- **Timer before the cutoff:** a start can return 201 and `isLocked: false` while it runs. The three roles other than the owner then received 403/1003 when they stopped it. A successful stop applies the lock state of the saved entry.
- **`timeEntries.markInvoiced`:** the roles other than the owner received 403/501 on both sides. It is a role refusal, not a lock refusal. A successful request alone did not confirm a changed invoicing flag.

### Leave requests and approvals

The [24 leave probes](../spec/evidence/cassettes/elevation/capabilities-sweep-time-off-20261215205856671.json) used a temporary policy. Each base role could submit and withdraw its own request. Owner and team manager could submit, approve, reject or withdraw for another user; project manager and member received 403. A decided request cannot be withdrawn.

The [timesheet approval comparison](../spec/evidence/cassettes/elevation/capabilities-sweep-approvals-20261215205957453.json) was read-only. Owner and team manager could list pending, approved and withdrawn requests; project manager and member received 403. A read of approvals shows no write permission.

### Derived refusals checked live

**154 of 154 confirmed, zero pending, zero contradictions.** The [sample](../spec/evidence/capability-settings.json#/derived/spotChecks) covers 46 combinations of rule and action family. The 17 spot-check recordings have 212 tagged attempts, repeats included. None is a training row.

| Rule | Confirmed / planned | Evidence required |
|---|---:|---|
| `disabled-module` | 22 / 22 | A controlled owner refusal with the feature off, extended to the tested role |
| `refused-role` | 115 / 115 | A 403 for the planned role, operation, entity and changes |
| `required-field` | 12 / 12 | The expected 400 and API code, and a successful control for the same check, target and missing field |
| `entry-policy` | 5 / 5 | A 403 with the same lock or Force timer code |

Each refusal of the [five timer checks](../spec/evidence/cassettes/elevation/capabilities-spot-check-sweep-checks-20261216110759524.json) is paired with a successful correction on the same timer. The [Force timer check](../spec/evidence/cassettes/elevation/capabilities-spot-check-sweep-checks-20261216110835602.json) uses the project manager’s own linked entry. The verifier compares the setup request and the saved entry with the actor and the declared facts.

A check confirms the **refusal**. It does not always isolate the cause. In [one run](../spec/evidence/cassettes/elevation/capabilities-spot-check-sweep-checks-20261216080727443.json), five full-profile lookups select a disabled module before the planned role rule, and one `tasks.update` lookup needs the team manager’s creation choice. Those six requests still returned 403. Two older module cases had no extra setting to tighten and were checked with the module off.

The [compiler](../scripts/lib/capability-inference.mjs) prefers the most specific measured change and checks each tag against the plan, region, credential type, request and settings. A contradictory check disables that rule for its action family and fails generation. Two training conflicts of a team manager, on `timeEntries.createForUser` and `timeEntries.update`, exclude their anchors.

## Limits of the settings comparisons

For the 159 actions with current observations, [13,038 comparisons of an action with a setting](./capabilities.md#settings-comparisons) give 151 relevant, 5,351 irrelevant and 7,536 untested. The other 16 actions have none. An untested path must match: a switch that changed for another action proves nothing for this one.

**Forty paths have no isolated comparison in the data behind `canPerform`.** Later recordings vary some of them, such as `timeApprovalEnabled` and `schedulingSettings.whoCanCreateAssignments`: [Roles and permissions](./roles-and-permissions.md) names the setting behind each refusal. A spot check can use a setting without showing its own effect.

| Area | Setting paths | Why they remain untested |
|---|---|---|
| Audit | `auditLogSettings.auditEnabled`, `auditLogSettings.clientAuditing`, `auditLogSettings.expensesAuditing`, `auditLogSettings.projectAuditing`, `auditLogSettings.tagAuditing`, `auditLogSettings.timeEntryAuditing` | The Trial plan lacks the Enterprise audit log. |
| Approval policy | `approvalSettings.approvalEnabled`, `approvalSettings.approvalPeriod`, `approvalSettings.approvalRoles`, `expenseApprovalSettings.approvalEnabled`, `expenseApprovalSettings.approvalPeriod`, `expenseApprovalSettings.approvalRoles`, `timeApprovalEnabled` | The workspace had submitted requests, so the approval workflow and roles stayed as they were. |
| Sign-in and personal data | `highResolutionScreenshots`, `kioskAuthType`, `kioskAutologinEnabled`, `kioskPhotoCaptureEnabled`, `locationsEnabled`, `multiFactorEnabled`, `screenshotsEnabled` | Authentication, location tracking, screenshots and photo capture stayed unchanged. |
| Kiosk permissions | `canManagerLaunchKiosk`, `kioskProjectsAndTasksEnabled` | Only the Kiosk module was varied. |
| Scheduling and leave visibility | `schedulingSettings.canSeeBillableAndCostAmount`, `schedulingSettings.everyoneCanSeeAllAssignments`, `schedulingSettings.whoCanCreateAssignments`, `timeOff.regularUserCanSeeOtherUsersTimeOff` | The probes of assignments and leave did not isolate these controls. |
| Work schedules and breaks | `breakSettings.breaksEnabled`, `overtimeCalculationPeriod`, `workCapacity`, `workingDays` | Not varied alone. A change of the week start does not test the working days. |
| Display and defaults | `canSeeTracker`, `currencyFormat`, `favoriteEntriesEnabled`, `numberFormat`, `projectFavorites`, `projectPickerSpecialFilter`, `timeViewMode` | Not compared. A name that sounds like a display preference is not evidence. |
| Billing and report options | `activeBillableHours`, `timeRoundingInReports`, `whitelistedForAggregateView` | Not compared. A request with a rounding option does not test the workspace default. |

## Visibility after a write

A success response sometimes came before the record was readable, and a deleted record could reappear for a short time. The [coverage report](../spec/evidence/capability-coverage.json) lists the inputs, interrupted runs, recoveries and extra checks of each profile. These observations show why you must check the saved state.

### Profile A

A [deleted timer](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-a-entries-20261214102219905.json) left zero project time while the task still showed time. A list could return an entry after a confirmed deletion. An empty list of the owner does not show what another caller sees.

### Profile B

Cleanup returned 400 for an [entry linked to a project](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-b-entities-20261214114236058.json) and for blank entries, and an inventory check was necessary. A later read can show an empty description as the placeholder of private text. A [fresh duplicate comparison](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-b-duplicates-20261214121256835.json) ended with zero totals.

### Profile C

After [successful deletes](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-c-duplicates-20261214134843391.json), one project counter moved from five minutes to minus five. In other attempts, two reads in a row showed different totals with no write between them.

### Profile D

[All 122 project reads](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-d-duplicates-20261214164842302.json) showed zero while 60 detailed reports agreed with the entry lists. All 12 duplicate predictions matched. In the [report comparison](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-d-reports-20261214165827872.json), 31 project reads also showed zero although there were four one-hour entries. All 96 report predictions matched.

### Profile E

With **Access reports** off, the member still saw the entry on six `HIDE_AMOUNT` requests. All 18 priced requests and the attendance query returned 403 ([rows 78, 196–207 and 211–222](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-e-20261214170320320.json)). The [report comparison](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-e-reports-20261214173549837.json) confirmed 42 successes and 54 refusals. All 32 project totals read zero while entry reads and reports showed the actual time.

### Timing experiments

In the [first](../spec/evidence/cassettes/elevation/testkit-timing-read-after-write-20261214045524081.json) and [second](../spec/evidence/cassettes/elevation/testkit-timing-read-after-write-20261214082619079.json) owner owner runs, all 120 first reads succeeded 73–187 ms after the creation responses. In the [four-writer run](../spec/evidence/cassettes/elevation/testkit-timing-read-after-write-20261214090046077.json), 79 of 80 entries were visible on the owner’s first read. For one member write, two GETs returned 400/501; the second was sent at 186 ms and the confirming response arrived by 720 ms. These times include pacing and network time. They give no general retry interval.

### Task billing and time totals

After a task rename that omits `billable`, check the saved task and the task list, under each `taskBillableEnabled` setting. A project total can lag, move backwards or stay at zero, so there is no upper bound on the delay. The [emulator report](./emulator-agreement.md) has the replay coverage and HTTP differences.

## Limits of the measurements

| Outside the evidence | Why |
|---|---|
| Other credentials, plans and regions | Measurements used API keys on global Trial. Other tiers use [documented feature rules](./capabilities.md#plans-and-regions). The four audit HTTP 401 responses support the Enterprise plan boundary and show no Enterprise role permission. |
| Account discovery, workspace creation, image upload and public report links | The workspace pin excludes these routes. The zero-ID webhook filter shows nothing about access to an installed add-on. |
| Invitations, limited users and permanent membership changes | An invitation can notify people. The deprecated removal route cannot reliably undo the creation of a limited user. |
| Timesheet approval writes | The workspace had three pending requests, one approved request and an active webhook. A withdrawal keeps history, and a write can send a delivery. The settings campaign sent none. Later recordings from a developer workspace cover submissions, rejections and withdrawals: see [Roles and permissions](./roles-and-permissions.md) and [Approvals](./api-behavior.md#approvals). |
| Other lock zones and delegated cutoff cases | `lockTimeZone` could not be changed alone. The cutoff probes used the caller’s own timesheet. |
| Other combined roles and grants | Only team manager with project manager was measured, with a managed project and a managed person. Other combinations use the single-role evidence. |
| Unset rates, invoice defaults and billing | No operation restores an unset rate. Payment tests used unsent invoices. The subscription and the invoice settings of the owner and admin stayed unchanged. |
| Untested settings and targets | On A–E, 32 of 156 derived answers had a matching measurement. The other 124 are 112 disabled-module and 12 refused-role answers. The 154 spot checks are a separate sample. |

## Reproduce the coverage comparison

These commands read local files. They need no API key. In a new checkout, first run `npm ci`, `make sdk-codegen` and `npm run build -w wrapper`.

```sh
node scripts/live/elevation-evidence.mjs
node scripts/generate-capabilities.mjs --check
node scripts/capability-coverage.mjs --check
node scripts/emulator-agreement.mjs --check
node scripts/generate-behavior-site.mjs   # writes the local site to docs/api/behavior/ (ignored by Git)
```

The [compiler](../scripts/generate-capabilities.mjs) checks the ledger and the recording digests. It keeps validation, spot checks and interrupted runs out of training. [Coverage](../scripts/capability-coverage.mjs) compares the public SDK with each eligible measurement, and a retry cannot erase a contradiction. `--refresh` rebuilds the JSON and the marked tables and keeps the SDK 0.11.0 counts. To replace those counts, `--write` needs the ESM capabilities module built from commit `33073a41b7123125456f1452f39ba6deb1790b12`.

Admin and combined-role checks compare each run with the reference questions of that actor, with the caller’s own settings if they differ from the owner’s.

## Final workspace state

The [final inventory](../spec/evidence/cassettes/elevation/capabilities-validation-restored-20261216110959622.json) of the settings campaign matched the start settings and currencies; only the listener that existed before remained. The [record inventory](../spec/evidence/cassettes/elevation/capabilities-validation-restored-records-20261216111032016.json) found no fixtures in the roster, entries (also with a blank description), templates, draft assignments, expenses and invoices.
