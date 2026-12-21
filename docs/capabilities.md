# Workspace capabilities

Use `ws.can(action, context?)` for one decision or `ws.capabilities(context?)` for all 175 actions. Both lookups run locally. Use the caller’s own workspace response. Two people can see different settings in the same workspace.

```ts
import { loadWorkspaceCaller } from "@apet97/clockify115-sdk/workspace-access";

const { context } = await loadWorkspaceCaller(client, workspaceId);
const ws = client.workspace(workspaceId).withContext(context);
const decision = ws.can("timeEntries.create", {
    entity: { subject: "self", mode: "manual", approved: false, locked: false, project: false },
});
if (decision.status !== "supported") {
    console.log(decision.reason, decision.recovery, decision.match.blockedSettings);
}
```

- **Known single role** — `await client.workspace(workspaceId).withSettings("member")` reads the workspace once. Refresh after settings or grants change.
- **Saved response** — pass `{ plan: featureSubscriptionType, settings: workspaceSettings, role }` to `withContext`. Keep the raw nested settings. Defaults from `readWorkspaceAccess` are for diagnostics.
- **Offline** — import `canPerform(action, context)`, `capabilitySnapshot(context)`, `capabilityActions` and the `Action` type from `@apet97/clockify115-sdk/capabilities`. Supply `tokenType: "apiKey"` for role checks. Validate JSON with `parseCapabilityEntity`.

[Read a decision](#reading-a-decision) · [Pick entity facts](#choosing-an-entity) · [See coverage](#coverage-and-live-validation) · [Trace a recording](./workspace-evidence.md#find-a-reproducible-case)

## Reading a decision

Branch on `status` first. A supported request can still have invalid input, return an empty report or fail after a permission change. For `unknown`, check the missing facts before deciding whether to proceed.

| `evidence` | What it establishes | Where to look |
|---|---|---|
| `observed` | A matching recorded request succeeded or was refused | `match.recordedCase` and `source` |
| `derived` | A recorded refusal extends to this case. Always `restricted` | `rule` and `derivedFrom` |
| `documented` | The plan lacks a feature, even if the role is hidden | `requiredPlan`, `requiredFeatures`, `recovery` |
| `inferred` | A role rule, paired creation controls, admin inheritance or a combination of roles answers the question | `source` and `match.corroboratingCase` |
| `none` | The answer is `unknown` | `reason` and `match.blockedSettings` |

For a **derived** answer, `source` is the first anchor. Follow every `derivedFrom` path to its zero-based `#rows/N`. A recording of the same case always takes precedence over a derived rule. No rule derives success.

### Derived refusals

| Rule | When it applies | Safeguard |
|---|---|---|
| `disabled-module` (Rule A) | The same owner action and entity succeeded with the feature on and failed with it off. | Only that switch and its matching mirror may change. A success with the feature off disqualifies the rule for the affected role. |
| `refused-role` (Rule B) | The same role and entity were refused under equal or more permissive settings. | Every relevant difference must have a [reviewed order](../spec/evidence/capability-settings.json#/derived/monotonicity). |
| `required-field` (Rule C) | The same request still lacks a required field under equal or stricter settings. | A matched control establishes the cause. Supplying the field changes the question. |
| `entry-policy` | A lock (1003) or Force timer (4030) blocked the same time entry operation under equal or more permissive settings. | A grant from another role cannot override the policy. A conflicting grant leaves the combined answer `unknown`. |

The compiler excludes `expenses.delete` and `projects.updateTemplate` for the member and both managers. Those operations can succeed while nearby edits fail. All [154 planned spot checks](./workspace-evidence.md#derived-refusals-checked-live) confirmed the predicted refusals. The sample covers part of the rule set.

```ts
if (decision.evidence === "derived") {
    console.log(decision.rule, decision.derivedFrom);
}
```

### Admins and combined roles

Use `role` for one of `owner`, `admin`, `team_manager`, `project_manager` or `member`. Use `roles` for a combination. Supplying both leaves the role unresolved. `measuredRole` returns a single role. `measuredRoles` translates the entire Clockify list and folds the owner’s admin code into `owner`. An empty list means member. Hidden, incomplete or unrecognized grants leave only independent plan checks.

```ts
import { canPerform } from "@apet97/clockify115-sdk/capabilities";

const facts = { plan, settings, tokenType: "apiKey" } as const;
const approval = canPerform("approvals.list", {
    ...facts, roles: ["team_manager", "project_manager"], entity: { approvalState: "PENDING" },
});
const deactivate = canPerform("workspaces.updateUserStatus", {
    ...facts, role: "admin", entity: { targetRole: "owner" },
});
```

- **Admin** — an admin’s own recording wins. Otherwise the [admin model](../spec/evidence/capability-roles.json#/admin) can inherit an owner decision as `inferred`. An inherited derived refusal keeps its rule and anchors.
- **Admin exceptions** — supply `entity.targetRole` (`admin`, `owner` or `other`) for `users.removeRole` and `workspaces.updateUserStatus`. An admin could neither demote another admin nor deactivate an admin or the owner. `assignedRole` identifies the grant being added or removed. See [the three requests](./workspace-evidence.md#admin-compared-with-the-owner).
- **Combined roles** — a recorded combination wins. Otherwise every role needs an answer. A grant suffices when the other roles are denied only for their role. A grant conflicting with a missing field, a lock or another non-role refusal yields `unknown`. `match.combinedRoles` lists citations and `match.combinedEvidence` preserves each role’s proof. A common derived rule retains all distinct anchors.

## Plans and regions

`match.plan` records supplied, normalized and applicable recorded tiers with sources. The [plan table](../spec/model/plans.md) gives each operation’s minimum. The highest applicable feature minimum wins. A plan alone can establish `plan_feature_unavailable`, never access.

Trial maps to Pro. Pro observations can cover the same Enterprise features. Enterprise audit access is still unmeasured. On Free, Basic and Standard a feature that the plan lacks gets its documented exclusion first. Otherwise the measured Pro answer applies, with `match.plan.inheritanceSource` pointing at the [role table](../spec/model/plans.md#roles-by-plan): Clockify documents owner, admin and member on Free, the project manager from Basic and the team manager from Standard, and describes the API as following each role's web app permissions. A role that the plan lacks stays unknown with a reason that names its first tier. See [What each role can do](./roles-and-permissions.md#measured-answers). A FeaturePlan name such as `STANDARD_2021` or `ENTERPRISE_YEAR_2021` (what the developer workspace returns) maps to its leading tier word; any other name stays unknown. `planGuard(client, workspaceId)` reads the plan, the `features` list and the settings once and throws `PlanUnavailableError` or `SettingsConflictError` before sending a call the workspace cannot do; the [plan matrix](../spec/model/plans.md) lists every Feature flag and workspace setting by tier with its source. Free allows up to three active webhooks, so the SDK sets no paid minimum and makes no quota prediction.

A local lookup can omit `region`. Bound clients use their actual transport and reject conflicting claims. Only global API-key requests were measured. The routing aliases `eu`, `us`, `uk` and `au` map to `euc1`, `use2`, `euw2` and `apse2` respectively.

## Which settings matter

The [settings index](../spec/evidence/capability-settings.json) compares 82 paths across 64 top-level fields. Supply the nested workspace response. Missing, `false` and `null` are distinct. Working days, approval roles and admin-only pages are unordered. `PROJECT`, `REPORTS` and `TEAM` have independent controls.

Use `null` for no lock or an ISO timestamp with seconds and a time zone for `lockTimeEntries`. An invalid cutoff returns `unknown`. If the top-level and nested switches for scheduling or approvals disagree, `match.blockedSettings` identifies the conflicting pair.

| Inside `match` | How to use it |
|---|---|
| `matchedSettings` | Paths checked for equality in one profile |
| `relevantSettings` | A controlled pair changed an outcome for at least one role |
| `ignoredSettings` | All four roles agreed in a control, or this role has its own agreeing comparisons. A path can still matter to another role. |
| `mediatedSettings` | Known `entity.locked` explains a cutoff difference on the measured operation |
| `blockedSettings` | Missing, different or new paths preventing a match. An empty list can mean the role or entity lacks evidence. |
| `omittedMetadata` | Display and identity paths omitted from matching. Values stay private. |

Untested settings must match. For a worked example, open [projects.create](https://apet97.github.io/clockify-ts-sdk/behavior/projects.create/) and compare `forceDescription` with `onlyAdminsCreateProject` under **Settings**. A description can matter when saving time even though it does not affect project creation.

Use `recordedSettings: "0.11"` only for older saved responses with 30 fields and 36 paths. `match.unrecordedSettings` names the remaining paths. A newer field selects the wider comparison. A fresh `withSettings` drops the replay marker and any named historical case. A partial workspace response cannot safely stand in for a legacy recording.

## Choosing an entity

Supply facts about this request. A missing fact does not mean `false`. Extra facts can put the request outside a recorded case. Use [the offline viewer](./workspace-evidence.md#find-a-reproducible-case) to get a complete example for an action and role.

| Request | Facts that distinguish cases |
|---|---|
| Workspace-wide reads | Omit `entity` for the ordinary invoice, invoice settings and webhook lists. `webhooks.listForAddon` has an `addonFilter: "zero-id"` control. |
| Project creation | `visibility: "public"` or `{}` for explicit public, `"private"` for explicit private, `usesProjectDefault: true` for name only. Verify the resulting visibility. |
| Project or task edit | `visibility` and `archived` describe the current project. Use `requestedVisibility` for a change. Include `managed`, private `projectMember` and `taskStatus` (`ACTIVE` or `DONE`) where measured. |
| Time entry | `subject`, `mode`, `approved`, `locked` and `project`. Add project facts, `task`, `taskStatus`, `tag`, `description` and `kiosk` as applicable. An unlocked entry can still be approved. |
| Duplication | Give the original entry’s field presence. A new requirement can block copying an older entry. |
| Report | Give the actual `subject`, `visibility` and `measure`. A response with hidden amounts establishes no right to see costs. |
| Field removal | Include the project facts, `fieldTarget: "TIMEENTRY"`, `fieldType: "TXT"`, `requiredCustomField: false`, `fieldOverride: true` and `fieldStatus`. The owner could remove the inactive field enabled for the project, but the workspace-visible field was refused. |

For plan checks, `ws.plan()` derives options from proposed changes. Setting a rate to zero still uses that feature. Preserving a rate does not request a new one. Direct lookups can include these [feature conditions](../spec/model/plans.json).

- **Projects and billing** — `timeEstimate`, monetary `budget`, `hourlyRate`, `costRate`, `taskRate`, `clientCurrency` and `userGroups` for explicit nonempty group selections.
- **Time and invoices** — `entryType: "BREAK"`, `importExpenses` and `approvalType: "EXPENSE"` on typed submissions or resubmissions.
- **Reports** — `reportType`, `exportType`, `rounding`, `timeAudit`, `fieldTarget` and `over31Days` for a single report’s local calendar span. Set `filterByApproval` or `filterByInvoice` for the corresponding status filter other than `ALL`.

## Creation switches

Read settings as the **caller**. With member project creation disabled, the owner saw `ADMINS_AND_PROJECT_MANAGERS`, both managers saw `EVERYONE` and the member saw `ADMINS`. The member could list clients but could neither fetch the owner’s active client nor create a client or project.

- For restricted team managers, set `teamManagerCreation` from Roles & permissions. Projects and clients share a switch. Tasks and tags each have their own. The switch can also affect `clients.get`, `projects.updateTemplate` and `tasks.update`. Omit it when the caller’s view allows everyone.
- For other roles, two agreeing controls can support an inference without that flag. `match.creationControls` links both requests. `callerSettingsSource` and `ownerCreationPolicy` explain differences in the caller’s view.
- A project manager could edit an existing task yet fail to create one on the owner’s public project. Hiding project information blocked the member’s task list while creation, fetch and edit still worked. Hiding team information blocked the member’s user and group lists while both managers retained access.

Changing a bound role or known caller ID clears caller-specific settings and facts. Supply the new caller’s settings and ID to compare against the same target. The credential stays bound. After `withSettings`, a conflicting caller causes refresh, [planning or execution](./plan.md#review-and-execution) to reject with `scope` and [intents](./intents.md) to raise `IntentRefusedError`. Use the intended caller’s client for writes.

## Visibility of another person's entries

Give `subject: "other"` or both IDs (caller `userId` and target `entity.userId`). When `onlyAdminsSeeAllTimeEntries` is true, supply a manager’s `managerEntryVisibility` (`all`, `public` or `own`), including for `timeEntries.listInProgress`. Omit it when the manager sees the switch as false. Managers can have different grants.

| Member visibility | Public entry by ID and in batch | User list | Three reports |
|---|---|---|---|
| All users | Visible | Visible | Entry present |
| Public projects only | Visible | Refused | Entry present |
| Their own only | Refused | Refused | Empty, visibility unknown |

These controls kept managers on **All users**. Switching the member from **Public projects only** to **Their own only** also blocked another person’s projectless expense. A team manager could see a minute in lists and reports even when direct and batch reads failed. The [384-read replay](../wrapper/tests/testkit-other-visibility.test.ts) found 258 confirmed reads, 90 refusals and 36 empty reports with HTTP 200.

## Team manager writes

For another person’s time or expenses, set `managedUser` only from a verified assignment to that person. It matters when `canManagerEditUsersTime` is true. `managed` describes a project instead. Members and project managers without extra grants can receive role refusals for `timeEntries.createForUser`, `timeEntries.update` and the bulk PUT `timeEntries.startTimer`.

## Billable status on an existing entry

For `timeEntries.update`, give the current `billable` value and `changesBillable`. For a manual create give the desired value and omit `changesBillable`. When `onlyAdminsCanChangeBillableStatus` is true, supply `managerBillableEdit` for manager updates and billable creates.

With member edits disabled, a member could save nonbillable time. A billable create returned 400 and saved nothing. With both managers’ switches off, only the owner could toggle an existing entry. Description edits still worked. The reverse transition under restricted edits and manager creation with that grant off remain unmeasured.

## Force timer

A timer starts with `timeEntries.create` and no end. The catalog operation `timeEntries.startTimer` is a **bulk replacement PUT**. It has no tag field. With tags required, all 16 tested replacements failed. An individual tagged update worked. A timer started without a required tag could still fail to stop.

Under `timeTrackingMode: "STOPWATCH_ONLY"`, all four base roles could start at the current UTC second (`timerStart: "current"`) and stop. Starting about 65 seconds earlier (`"backdated"`) returned 403 with code 4030. Both worked under `DEFAULT`. No threshold was measured. Omit `timerStart` for other offsets.

Manual POST and duplication returned 4030 for all four roles. The owner alone succeeded on the measured self-write through `timeEntries.createForUser` and could also replace entries individually and in bulk.

**Check the cutoff before starting.** A timer started before a lock cutoff can show `isLocked: false` while running. The non-owner roles could start it but could not stop it. `markInvoiced` returned the same 403 on both sides of the cutoff. [Lock controls](./workspace-evidence.md#fixed-and-automatic-locks)

## Timer duration

Check `timeInterval` after stopping. For 20 stops per format, Full and Decimal preserved the requested 65 or 66 seconds. Compact saved two minutes despite HTTP 200. Exact Compact stops stay `unknown`. Six-minute report rounding with Full preserved all 20 stops. The paired report requests used `rounding: false` and say nothing about rounded totals.

## Rates and shared reports

- Use settings returned to the reporting key. Where one manager saw `onlyAdminsSeeBillableRates: false`, the owner saw `true`. Only the enabled manager could request priced measures and create a private shared report. The other could still see `HIDE_AMOUNT` time.
- In [profile E](./workspace-evidence.md#profile-e), a member could request time with **Access reports** off. Earnings, cost and profit returned 403. With cost rates off, the owner could still request `EARNED` and `HIDE_AMOUNT`.
- Disabling `taskRateEnabled` blocked both task rate writes. Disabling `isCostRateActive` blocked task and project-user cost writes while leaving task billable rates editable. Check the returned currency after updates. [Rate controls](./workspace-evidence.md#workspace-and-user-rates)

## Visible time entry fields

With Kiosk off, the measured fields were visible, member-editable and required one at a time. The four base roles could start timers without a required value. Completed entries missing the value failed.

| Operation | Facts for the recorded case |
|---|---|
| `timeEntries.create` | Own unlocked, unapproved entry with `kiosk: false`, `task: false`, a description and `requiredCustomField: true`. Specify `mode` and project facts. For the original text case omit target and type. |
| `timeEntries.createForUser` | Give the caller’s ID, `fieldTarget: "TIMEENTRY"`, actual `fieldType` (including `TXT`) and `customFieldSupplied`. Send values as `customFields: [{ customFieldId, sourceType: "WORKSPACE", value }]`. |
| `timeEntries.updateForUser` | For a stop, give `running: true` and omit `mode`. The matched required checkbox refusal left the timer running. |

Text, number, HTTPS link, single-choice and ordered multiple-choice values survived readback. For required checkboxes use `checkboxDefault: null` and supply `customFieldChecked` only for a supplied value. Both `true` and `false` persisted. A saved unchecked box counts as supplied.

`work.start` warns when a matching stop would fail. `work.stop` checks the running timer before withholding a write. Other defaults, project overrides, multiple required fields and lock interactions need their own evidence.

## Change history

For `entityChangesExperimental.listCreated`, `listUpdated` or `listDeleted`, use `entity: { changes: "PROJECTS" }` or another measured type. Across 204 single-type reads, the owner received 200 and the other base roles received 403. Repeated keys preserve order. Both orders of `PROJECTS` and `TAGS` were measured. A successful query can be empty and carries no retention guarantee.

## Coverage and live validation

<!-- capability-coverage:start -->

The original 2,520 questions use their recorded settings. The panel asks 3,443 questions per profile across all actions and the four base roles. Admins and combined roles have separate checks below.

| Set | Profiles | Questions |
| --- | ---: | ---: |
| Recorded | 79 | 271,997 |
| Held out | 5 | 17,215 |

**Before** counts all known answers in SDK 0.11.0. For current coverage, read **Observed** through **Unknown**. Each question counts once. Only **Observed** matches a recording. The **Derived** columns count refusals by rule.

**Unknown** splits into impossible inputs (conflicting Kiosk state or a locked entry without a lock) and addressable gaps. Clockify measurements used global Trial. Other plans and regions replay the same inputs offline.

| Questions | Plan | Region | Before | Observed | Derived: disabled feature | Derived: refused role | Derived: required field | Derived: entry policy | Documented | Inferred | Unknown | Unknown: not applicable | Unknown: addressable |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Original | TRIAL | global | 2,520 (100.00%) | 2,520 (100.00%) | 0 (0.00%) | 0 (0.00%) | 0 (0.00%) | 0 (0.00%) | 0 (0.00%) | 0 (0.00%) | 0 (0.00%) | 0 (0.00%) | 0 (0.00%) |
| Original | TRIAL | euc1, use2, euw2, apse2, developer | 0 (0.00%) | 2,520 (100.00%) | 0 (0.00%) | 0 (0.00%) | 0 (0.00%) | 0 (0.00%) | 0 (0.00%) | 0 (0.00%) | 0 (0.00%) | 0 (0.00%) | 0 (0.00%) |
| Original | PRO | global, euc1, use2, euw2, apse2, developer | 0 (0.00%) | 2,520 (100.00%) | 0 (0.00%) | 0 (0.00%) | 0 (0.00%) | 0 (0.00%) | 0 (0.00%) | 0 (0.00%) | 0 (0.00%) | 0 (0.00%) | 0 (0.00%) |
| Original | ENTERPRISE | global, euc1, use2, euw2, apse2, developer | 0 (0.00%) | 2,520 (100.00%) | 0 (0.00%) | 0 (0.00%) | 0 (0.00%) | 0 (0.00%) | 0 (0.00%) | 0 (0.00%) | 0 (0.00%) | 0 (0.00%) | 0 (0.00%) |
| Recorded | TRIAL | global | 19,742 (7.26%) | 142,000 (52.21%) | 297 (0.11%) | 10,876 (4.00%) | 5,836 (2.15%) | 0 (0.00%) | 316 (0.12%) | 9,688 (3.56%) | 102,984 (37.86%) | 9,478 (3.48%) | 93,506 (34.38%) |
| Recorded | TRIAL | euc1, use2, euw2, apse2, developer | 0 (0.00%) | 142,000 (52.21%) | 297 (0.11%) | 10,876 (4.00%) | 5,836 (2.15%) | 0 (0.00%) | 316 (0.12%) | 9,688 (3.56%) | 102,984 (37.86%) | 9,478 (3.48%) | 93,506 (34.38%) |
| Recorded | PRO | global, euc1, use2, euw2, apse2, developer | 0 (0.00%) | 142,000 (52.21%) | 297 (0.11%) | 10,876 (4.00%) | 5,836 (2.15%) | 0 (0.00%) | 316 (0.12%) | 9,688 (3.56%) | 102,984 (37.86%) | 9,478 (3.48%) | 93,506 (34.38%) |
| Recorded | ENTERPRISE | global, euc1, use2, euw2, apse2, developer | 0 (0.00%) | 142,000 (52.21%) | 297 (0.11%) | 10,876 (4.00%) | 5,836 (2.15%) | 0 (0.00%) | 0 (0.00%) | 9,688 (3.56%) | 103,300 (37.98%) | 9,478 (3.48%) | 93,822 (34.49%) |
| Held out | TRIAL | global, euc1, use2, euw2, apse2, developer | 0 (0.00%) | 10,764 (62.53%) | 144 (0.84%) | 12 (0.07%) | 0 (0.00%) | 0 (0.00%) | 20 (0.12%) | 629 (3.65%) | 5,646 (32.80%) | 800 (4.65%) | 4,846 (28.15%) |
| Held out | PRO | global, euc1, use2, euw2, apse2, developer | 0 (0.00%) | 10,764 (62.53%) | 144 (0.84%) | 12 (0.07%) | 0 (0.00%) | 0 (0.00%) | 20 (0.12%) | 629 (3.65%) | 5,646 (32.80%) | 800 (4.65%) | 4,846 (28.15%) |
| Held out | ENTERPRISE | global, euc1, use2, euw2, apse2, developer | 0 (0.00%) | 10,764 (62.53%) | 144 (0.84%) | 12 (0.07%) | 0 (0.00%) | 0 (0.00%) | 0 (0.00%) | 629 (3.65%) | 5,666 (32.91%) | 800 (4.65%) | 4,866 (28.27%) |

### Held-out requests

| Profile | Changes from nearest profile¹ | API requests | Predicted requests | Supported | Restricted | Mismatches |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| [A](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-a-20261214095111442.json) | 3 | 7,880 | 2,269 | 1,215 | 1,054 | 0 |
| [B](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-b-20261214111559352.json) | 3 | 7,943 | 2,189 | 1,169 | 1,020 | 0 |
| [C](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-c-20261214124834877.json) | 3 | 8,095 | 2,171 | 1,145 | 1,026 | 0 |
| [D](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-d-20261214144137548.json) | 3 | 8,491 | 2,149 | 1,138 | 1,011 | 0 |
| [E](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-e-20261214170320320.json) | 4 | 8,416 | 2,161 | 1,152 | 1,009 | 0 |
| Total | — | 40,825 | 10,939 | 5,819 | 5,120 | 0 |

¹ Count independent settings changes from the closest training profile, including caller views. The two entry visibility flags count as one switch.

The runs checked 11,445 distinct predictions using the owner’s settings across four roles. Each caller also used their own settings. This added 24 questions.

One request can check several predictions. API totals include setup, controls, unknowns and cleanup. The table excludes 8,156 requests in earlier attempts. [Full results](../spec/evidence/capability-coverage.json) · [Reproduce offline](./workspace-evidence.md#reproduce-the-coverage-comparison)

Each row counts distinct questions. **Unmeasured refusals** are derived answers outside the original checks. **Impossible matches** are observations that would require a locked entry in an unlocked workspace.

| Profile | Observed | Derived: disabled feature | Derived: refused role | Derived: required field | Derived: entry policy | Documented | Inferred | Unmeasured refusals | Impossible matches | Mismatches |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| A | 2,251 | 8 | 0 | 0 | 0 | 4 | 120 | 28 | 0 | 0 |
| B | 2,161 | 0 | 0 | 0 | 0 | 4 | 128 | 0 | 0 | 0 |
| C | 2,124 | 8 | 0 | 0 | 0 | 4 | 130 | 28 | 0 | 0 |
| D | 2,095 | 8 | 0 | 0 | 0 | 4 | 127 | 40 | 0 | 0 |
| E | 2,133 | 8 | 0 | 0 | 0 | 4 | 124 | 28 | 0 | 0 |
| Total | 10,764 | 32 | 0 | 0 | 0 | 20 | 629 | 124 | 0 | 0 |

### Admin and combined-role validation

The admin matched the owner’s HTTP status on all 1,464 paired requests across 6 runs. Each run checks the caller’s reference questions. Unknown answers make no prediction.

| Caller | Profile | Changes from nearest profile | API requests | Measured requests | Observed | Derived | Documented | Inferred | Unknown | Mismatches |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Admin | [reference](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-admin-reference-20261215230322364.json) | 0 | 1,049 | 244 | 0 | 0 | 0 | 207 | 37 | 0 |
| Admin | [heldout-a](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-admin-heldout-a-20261215231929980.json) | 3 | 1,049 | 244 | 0 | 2 | 0 | 207 | 35 | 0 |
| Admin | [heldout-b](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-admin-heldout-b-20261215233045451.json) | 4 | 1,049 | 244 | 0 | 0 | 0 | 207 | 37 | 0 |
| Admin | [heldout-c](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-admin-heldout-c-20261215234134238.json) | 4 | 1,049 | 244 | 0 | 2 | 0 | 207 | 35 | 0 |
| Admin | [heldout-d](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-admin-heldout-d-20261216000350637.json) | 4 | 1,049 | 244 | 0 | 2 | 0 | 207 | 35 | 0 |
| Admin | [heldout-e](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-admin-heldout-e-20261216001645965.json) | 4 | 1,049 | 244 | 0 | 2 | 0 | 207 | 35 | 0 |
| Team manager and project manager | [heldout-a](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-team-manager-project-manager-heldout-a-20261216004308698.json) | 3 | 1,086 | 244 | 242 | 0 | 0 | 2 | 0 | 0 |

### Held-out questions by role

The four roles use the owner’s settings. **Caller only** counts additional answers from each caller’s view. Changes compare the owner’s view with the [reference settings](../spec/evidence/cassettes/elevation/capabilities-sweep-reference-start-20261214001644316.json).

| Profile | Changes from the reference | Owner | Team manager | Project manager | Member | Caller only |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| A | `isProjectPublicByDefault=false`, `taskBillableEnabled=true`, `taskRateEnabled=false`, `weekStart="MONDAY"` | 542 | 635 | 608 | 598 | 0 |
| B | `canManagerEditUsersTime=true`, `isProjectPublicByDefault=false`, `onlyAdminsSeeProjectStatus=true`, `taskBillableEnabled=true`, `weekStart="MONDAY"` | 554 | 568 | 573 | 598 | 0 |
| C | `canManagerEditUsersTime=true`, `entityCreationPermissions.whoCanCreateProjectsAndClients="ADMINS_AND_PROJECT_MANAGERS"`, `isProjectPublicByDefault=false`, `onlyAdminsCreateProject=true`, `taskRateEnabled=false`, `weekStart="MONDAY"` | 540 | 569 | 561 | 596 | 12 |
| D | `canManagerEditUsersTime=true`, `entityCreationPermissions.whoCanCreateTasks="ADMINS_AND_PROJECT_MANAGERS"`, `onlyAdminsCreateTask=true`, `taskBillableEnabled=true`, `taskRateEnabled=false`, `weekStart="MONDAY"` | 533 | 560 | 552 | 589 | 12 |
| E | `adminOnlyPages.REPORTS=true`, `canManagerEditUsersTime=true`, `isProjectPublicByDefault=false`, `taskBillableEnabled=true`, `taskRateEnabled=false` | 542 | 568 | 561 | 598 | 0 |

### Settings comparisons

Each row counts actions among the 159 with current role observations. The other 16 catalog actions lack a controlled settings comparison. The [action table](../spec/evidence/capability-settings.json) links each classification to its evidence.

| Setting | Relevant | Irrelevant | Untested |
| --- | ---: | ---: | ---: |
| `adminOnlyPages.PROJECT` | 1 | 146 | 12 |
| `adminOnlyPages.REPORTS` | 1 | 146 | 12 |
| `adminOnlyPages.TEAM` | 3 | 144 | 12 |
| `automaticLock` | 8 | 0 | 151 |
| `canManagerEditUsersTime` | 4 | 143 | 12 |
| `canSeeTimeSheet` | 0 | 147 | 12 |
| `decimalFormat` | 0 | 139 | 20 |
| `defaultBillableProjects` | 0 | 139 | 20 |
| `durationFormat` | 1 | 138 | 20 |
| `entityCreationPermissions.whoCanCreateProjectsAndClients` | 5 | 142 | 12 |
| `entityCreationPermissions.whoCanCreateTags` | 1 | 146 | 12 |
| `entityCreationPermissions.whoCanCreateTasks` | 2 | 145 | 12 |
| `expensesEnabled` | 11 | 128 | 20 |
| `forceDescription` | 6 | 132 | 21 |
| `forceProjects` | 6 | 141 | 12 |
| `forceTags` | 6 | 132 | 21 |
| `forceTasks` | 6 | 132 | 21 |
| `invoicingEnabled` | 15 | 124 | 20 |
| `isCostRateActive` | 5 | 134 | 20 |
| `isProjectPublicByDefault` | 0 | 147 | 12 |
| `kioskEnabled` | 0 | 139 | 20 |
| `lockTimeEntries` | 8 | 0 | 151 |
| `lockTimeZone` | 0 | 15 | 144 |
| `onlyAdminsCanChangeBillableStatus` | 2 | 130 | 27 |
| `onlyAdminsCreateProject` | 5 | 142 | 12 |
| `onlyAdminsCreateTag` | 1 | 146 | 12 |
| `onlyAdminsCreateTask` | 2 | 145 | 12 |
| `onlyAdminsSeeAllTimeEntries` | 4 | 132 | 23 |
| `onlyAdminsSeeBillableRates` | 4 | 126 | 29 |
| `onlyAdminsSeeDashboard` | 0 | 147 | 12 |
| `onlyAdminsSeeProjectStatus` | 0 | 147 | 12 |
| `onlyAdminsSeePublicProjectsEntries` | 3 | 133 | 23 |
| `round.minutes` | 0 | 139 | 20 |
| `round.round` | 0 | 139 | 20 |
| `schedulingEnabled` | 11 | 127 | 21 |
| `schedulingSettings.enabled` | 11 | 127 | 21 |
| `taskBillableEnabled` | 0 | 147 | 12 |
| `taskRateEnabled` | 2 | 145 | 12 |
| `timeOff.active` | 11 | 126 | 22 |
| `timeTrackingMode` | 5 | 69 | 85 |
| `trackTimeDownToSecond` | 1 | 138 | 20 |
| `weekStart` | 0 | 147 | 12 |

The following 40 paths remain untested for every action. See [limits of the comparisons](./workspace-evidence.md#limits-of-the-settings-comparisons) for the reasons.

`activeBillableHours`, `approvalSettings.approvalEnabled`, `approvalSettings.approvalPeriod`, `approvalSettings.approvalRoles`, `auditLogSettings.auditEnabled`, `auditLogSettings.clientAuditing`, `auditLogSettings.expensesAuditing`, `auditLogSettings.projectAuditing`, `auditLogSettings.tagAuditing`, `auditLogSettings.timeEntryAuditing`, `breakSettings.breaksEnabled`, `canManagerLaunchKiosk`, `canSeeTracker`, `currencyFormat`, `expenseApprovalSettings.approvalEnabled`, `expenseApprovalSettings.approvalPeriod`, `expenseApprovalSettings.approvalRoles`, `favoriteEntriesEnabled`, `highResolutionScreenshots`, `kioskAuthType`, `kioskAutologinEnabled`, `kioskPhotoCaptureEnabled`, `kioskProjectsAndTasksEnabled`, `locationsEnabled`, `multiFactorEnabled`, `numberFormat`, `overtimeCalculationPeriod`, `projectFavorites`, `projectPickerSpecialFilter`, `schedulingSettings.canSeeBillableAndCostAmount`, `schedulingSettings.everyoneCanSeeAllAssignments`, `schedulingSettings.whoCanCreateAssignments`, `screenshotsEnabled`, `timeApprovalEnabled`, `timeOff.regularUserCanSeeOtherUsersTimeOff`, `timeRoundingInReports`, `timeViewMode`, `whitelistedForAggregateView`, `workCapacity`, `workingDays`.

<!-- capability-coverage:end -->

## Evidence and reproduction

Run `node scripts/capability-evidence.mjs projects.create member` for replayable JSON. The [evidence guide](./workspace-evidence.md) explains controls, exclusions, restoration and [offline verification](./workspace-evidence.md#reproduce-the-coverage-comparison).

For the [historical matrix](../spec/evidence/role-access-matrix.json), supply an exact action, role, plan and API key **type** with `historical: { profile: "a", case: "entry.update_in_approved_week" }` on `timeEntries.update`. Leave out current settings and entity facts. Named cases can identify paid features even where the plan itself excludes them. Historical access requires Pro, Trial or Enterprise.
