# Workspace capabilities

Use `ws.can(action, context?)` for one decision, or `ws.capabilities(context?)` for all 175 actions. Both run locally. Give them the caller’s own workspace response, because two people can see different settings in one workspace.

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

- **One known role:** `await client.workspace(workspaceId).withSettings("member")` reads the workspace one time. Do it again after settings or grants change.
- **Saved response:** pass `{ plan: featureSubscriptionType, settings: workspaceSettings, role }` to `withContext`. Keep the raw nested settings. The defaults of `readWorkspaceAccess` are for diagnostics only.
- **Offline:** import `canPerform(action, context)`, `capabilitySnapshot(context)`, `capabilityActions` and the `Action` type from `@apet97/clockify115-sdk/capabilities`. For a role check, supply `tokenType: "apiKey"`. Validate JSON with `parseCapabilityEntity`.

[Read a decision](#reading-a-decision) · [Choose entity facts](#choosing-an-entity) · [See coverage](#coverage-and-live-validation) · [Find a recording](./workspace-evidence.md#find-a-reproducible-case)

## Reading a decision

Branch on `status` first. A supported request can still have invalid input, return an empty report or fail after a permission change. If the status is `unknown`, check the missing facts before you continue.

| `evidence` | What it shows | Where to look |
|---|---|---|
| `observed` | A matching recorded request succeeded or was refused | `match.recordedCase`, `source` |
| `derived` | A recorded refusal extends to this case. The status is always `restricted` | `rule`, `derivedFrom` |
| `documented` | The plan lacks a feature, even if the role is hidden | `requiredPlan`, `requiredFeatures`, `recovery` |
| `inferred` | A role rule, paired creation controls, admin inheritance or a combination of roles answers | `source`, `match.corroboratingCase` |
| `none` | The answer is `unknown` | `reason`, `match.blockedSettings` |

### Derived refusals

A recording of the same case wins over a derived rule. No rule derives a success. For a derived answer, `source` is the first anchor, and each `derivedFrom` path ends in a zero-based `#rows/N`.

| Rule | When it applies | Safeguard |
|---|---|---|
| `disabled-module` (Rule A) | The same owner action and entity succeeded with the feature on and failed with it off. | Only that switch and its mirror can differ. A success with the feature off removes the rule for that role. |
| `refused-role` (Rule B) | The same role and entity were refused under equal or more permissive settings. | Each relevant difference has a [reviewed order](../spec/evidence/capability-settings.json#/derived/monotonicity). |
| `required-field` (Rule C) | The same request still lacks a required field under equal or stricter settings. | A matched control shows the cause. If you supply the field, the question changes. |
| `entry-policy` | A lock (1003) or Force timer (4030) blocked the same time entry operation under equal or more permissive settings. | A grant from another role cannot override the policy. A conflicting grant leaves the combined answer `unknown`. |

`expenses.delete` and `projects.updateTemplate` have no derived refusals for the member and the two managers: they can succeed while nearby edits fail. All [154 planned spot checks](./workspace-evidence.md#derived-refusals-checked-live) confirmed the predicted refusals. They cover a part of the rules.

```ts
if (decision.evidence === "derived") {
    console.log(decision.rule, decision.derivedFrom);
}
```

### Admins and combined roles

For one role, use `role`: `owner`, `admin`, `team_manager`, `project_manager` or `member`. For a combination, use `roles`. If you supply both, the role stays unresolved. `measuredRole` returns a single role. `measuredRoles` translates the whole Clockify list: it folds the owner’s admin code into `owner`, and an empty list means member. With hidden, incomplete or unknown grants, only the plan checks apply.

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

- **Admin:** an admin’s own recording wins. Otherwise the [admin model](../spec/evidence/capability-roles.json#/admin) can take the owner’s decision as `inferred`. An inherited derived refusal keeps its rule and anchors.
- **Admin exceptions:** for `users.removeRole` and `workspaces.updateUserStatus`, supply `entity.targetRole` (`admin`, `owner` or `other`). An admin could not demote another admin, and could not deactivate an admin or the owner ([the three requests](./workspace-evidence.md#admin-compared-with-the-owner)). `assignedRole` names the grant that you add or remove.
- **Combined roles:** a recorded combination wins. Otherwise each role needs an answer. One grant is enough if the other roles are refused only for their role. A grant with a lock, a missing field or another refusal that is not about the role gives `unknown`. `match.combinedRoles` lists the citations, `match.combinedEvidence` keeps the proof of each role, and a common derived rule keeps all distinct anchors.

## Plans and regions

`match.plan` records the supplied, normalized and applicable tiers with their sources. The [plan table](../spec/model/plans.md) gives the minimum tier of each operation; the highest minimum of the features applies. A plan can show `plan_feature_unavailable`, never access.

- Trial counts as Pro. Pro observations can cover the same Enterprise features. Enterprise audit access is unmeasured.
- On Free, Basic and Standard, a feature that the plan lacks gives its documented exclusion. Otherwise the measured Pro answer applies, and `match.plan.inheritanceSource` names the [role table](../spec/model/plans.md#roles-by-plan). Clockify documents owner, admin and member on Free, the project manager from Basic and the team manager from Standard. It describes the API as following the web app permissions of each role.
- A role that the plan lacks stays `unknown`, with a reason that names its first tier. See [What each role can do](./roles-and-permissions.md#measured-answers).
- A FeaturePlan name such as `STANDARD_2021` or `ENTERPRISE_YEAR_2021` (the developer workspace returns it) maps to its first tier word. Any other name stays unknown.
- `planGuard(client, workspaceId)` reads the plan, the `features` list and the settings one time. It throws `PlanUnavailableError` or `SettingsConflictError` before it sends a call that the workspace cannot do. The [plan matrix](../spec/model/plans.md) lists each feature flag and setting by tier.
- Free allows three active webhooks. The SDK sets no paid minimum for webhooks and predicts no quota.

A local lookup can omit `region`. A bound client uses its own transport and rejects a different region. Only global API-key requests were measured. `eu`, `us`, `uk` and `au` mean `euc1`, `use2`, `euw2` and `apse2`.

## Which settings matter

Supply the nested workspace response. The [settings index](../spec/evidence/capability-settings.json) compares 82 paths in 64 top-level fields. Missing, `false` and `null` are different. Working days, approval roles and admin-only pages have no order. `PROJECT`, `REPORTS` and `TEAM` are separate controls.

For `lockTimeEntries`, use `null` for no lock, or an ISO timestamp with seconds and a time zone. An invalid cutoff gives `unknown`. If the top-level and nested switches of scheduling or approvals disagree, `match.blockedSettings` names the pair.

| Inside `match` | Meaning |
|---|---|
| `matchedSettings` | Paths that are equal in one profile |
| `relevantSettings` | A controlled pair changed the outcome for at least one role |
| `ignoredSettings` | All four roles agreed in a control, or this role has its own agreeing comparisons. The path can still matter to another role. |
| `mediatedSettings` | The known `entity.locked` explains a difference of cutoff on the measured operation |
| `blockedSettings` | Missing, different or new paths that prevent a match. It can be empty when the role or entity lacks evidence. |
| `omittedMetadata` | Display and identity paths that matching leaves out. Their values stay private. |

A setting that was not tested must match. For an example, open [projects.create](https://apet97.github.io/clockify-ts-sdk/behavior/projects.create/) and compare `forceDescription` with `onlyAdminsCreateProject` under **Settings**. A description can matter when you save time, but it has no effect on project creation.

Use `recordedSettings: "0.11"` only for an old saved response with 30 fields and 36 paths. `match.unrecordedSettings` names the other paths. A newer field selects the wider comparison. A fresh `withSettings` removes this marker and any named historical case. A part of a workspace response cannot replace an old recording.

## Choosing an entity

Supply the facts of this request. A missing fact does not mean `false`, and an extra fact can put the request outside a recorded case. To get a complete example for an action and role, use [the offline viewer](./workspace-evidence.md#find-a-reproducible-case).

| Request | Facts that distinguish cases |
|---|---|
| Workspace-wide reads | Omit `entity` for the ordinary invoice, invoice settings and webhook lists. `webhooks.listForAddon` has an `addonFilter: "zero-id"` control. |
| Project creation | `visibility: "public"` or `{}` for explicit public, `"private"` for explicit private, `usesProjectDefault: true` for name only. Verify the resulting visibility. |
| Project or task edit | `visibility` and `archived` describe the current project. Use `requestedVisibility` for a change. Include `managed`, private `projectMember` and `taskStatus` (`ACTIVE` or `DONE`) where measured. |
| Time entry | `subject`, `mode`, `approved`, `locked` and `project`. Add project facts, `task`, `taskStatus`, `tag`, `description` and `kiosk` as applicable. An unlocked entry can still be approved. |
| Duplication | Give the original entry’s field presence. A new requirement can block copying an older entry. |
| Report | Give the actual `subject`, `visibility` and `measure`. A response with hidden amounts gives no right to see costs. |
| Field removal | Include the project facts, `fieldTarget: "TIMEENTRY"`, `fieldType: "TXT"`, `requiredCustomField: false`, `fieldOverride: true` and `fieldStatus`. The owner could remove the inactive field enabled for the project, but the workspace-visible field was refused. |

For plan checks, `ws.plan()` gets the options from the proposed changes. A rate of zero still uses the rate feature. A rate that you keep unchanged does not. A direct lookup can include these [feature conditions](../spec/model/plans.json):

- **Projects and billing:** `timeEstimate`, a monetary `budget`, `hourlyRate`, `costRate`, `taskRate`, `clientCurrency`, and `userGroups` for a selection that names groups.
- **Time and invoices:** `entryType: "BREAK"`, `importExpenses`, and `approvalType: "EXPENSE"` on a typed submission or resubmission.
- **Reports:** `reportType`, `exportType`, `rounding`, `timeAudit`, `fieldTarget`, and `over31Days` for the local calendar span of one report. For a status filter other than `ALL`, set `filterByApproval` or `filterByInvoice`.

## Creation switches

Read the settings as the **caller**. With project creation by members off, the owner saw `ADMINS_AND_PROJECT_MANAGERS`, the two managers saw `EVERYONE` and the member saw `ADMINS`. The member could list clients, but could not get the owner’s active client or create a client or project.

- For a restricted team manager, set `teamManagerCreation` from Roles & permissions. Projects and clients share one switch; tasks and tags each have their own. The switch can also affect `clients.get`, `projects.updateTemplate` and `tasks.update`. Omit the fact if the caller sees "everyone".
- For another role, two agreeing controls can support an inference without that flag. `match.creationControls` links the two requests. `callerSettingsSource` and `ownerCreationPolicy` explain a difference in the caller’s view.
- A project manager could edit an existing task but could not create one on the owner’s public project. With project information hidden, the member could not list tasks, but could still create, get and edit them. With team information hidden, the member could not list users or groups; the two managers could.

A change of the bound role or caller ID removes the settings and facts of the old caller. To compare against the same target, supply those of the new caller. The credential does not change. After `withSettings`, a different caller makes a refresh, [planning or execution](./plan.md#review-and-execution) reject with `scope`, and makes [intents](./intents.md) throw `IntentRefusedError`. For writes, use the client of the intended caller.

## Visibility of another person's entries

Give `subject: "other"`, or the caller `userId` and the `entity.userId` of the target. If `onlyAdminsSeeAllTimeEntries` is true, supply `managerEntryVisibility` (`all`, `public` or `own`) for a manager, also for `timeEntries.listInProgress`. Omit it if the manager sees the switch as false. Managers can have different grants.

| Member visibility | Public entry by ID and in batch | User list | Three reports |
|---|---|---|---|
| All users | Visible | Visible | Entry present |
| Public projects only | Visible | Refused | Entry present |
| Their own only | Refused | Refused | Empty, visibility unknown |

In these controls the managers stayed on **All users**. A change of the member from **Public projects only** to **Their own only** also blocked the projectless expense of another person. A team manager could see a minute in lists and reports when direct and batch reads failed. The [384-read replay](../wrapper/tests/testkit-other-visibility.test.ts) has 258 confirmed reads, 90 refusals and 36 empty reports with HTTP 200.

## Team manager writes

For the time or expenses of another person, set `managedUser` only from a verified assignment to that person. It matters when `canManagerEditUsersTime` is true. `managed` describes a project instead. Without extra grants, members and project managers can get a role refusal for `timeEntries.createForUser`, `timeEntries.update` and the bulk PUT `timeEntries.startTimer`.

## Billable status on an existing entry

For `timeEntries.update`, give the current `billable` value and `changesBillable`. For a manual create, give the value you want and omit `changesBillable`. If `onlyAdminsCanChangeBillableStatus` is true, supply `managerBillableEdit` for a manager’s update or billable create.

With member edits off, a member could save nonbillable time. A billable create returned 400 and saved nothing. With the switches of both managers off, only the owner could toggle an existing entry; description edits still worked. The reverse change under restricted edits, and a manager’s create with that grant off, are unmeasured.

## Force timer

A timer starts with `timeEntries.create` and no end. `timeEntries.startTimer` is a **bulk replacement PUT**, and it clears the tags of an entry that is sent without `tagIds`. With tags required, all 16 tested replacements had no tag and failed, and an individual update with a tag worked. A timer that started without a required tag could still fail to stop.

Under `timeTrackingMode: "STOPWATCH_ONLY"`:

- All four base roles could start at the current UTC second (`timerStart: "current"`) and stop.
- A start about 65 seconds earlier (`"backdated"`) returned 403 with code 4030. Both starts worked under `DEFAULT`. No threshold was measured: omit `timerStart` for another offset.
- Manual POST and duplication returned 4030 for all four roles. Only the owner succeeded with the measured write of their own time through `timeEntries.createForUser`, and could replace entries one by one and in bulk.

**Check the lock cutoff before you start a timer.** A timer that started before the cutoff can show `isLocked: false` while it runs. The roles other than the owner could start it but could not stop it. `markInvoiced` returned the same 403 on both sides of the cutoff ([lock controls](./workspace-evidence.md#fixed-and-automatic-locks)).

## Timer duration

After a stop, check `timeInterval`. In 20 stops for each format, Full and Decimal kept the requested 65 or 66 seconds. Compact saved two minutes although it returned HTTP 200, so an exact Compact stop stays `unknown`. Report rounding of six minutes with Full kept all 20 stops; those paired report requests used `rounding: false` and say nothing about rounded totals.

## Rates and shared reports

- Use the settings that the reporting key receives. One manager saw `onlyAdminsSeeBillableRates: false` where the owner saw `true`. Only that manager could request priced measures and create a private shared report. The other could still see `HIDE_AMOUNT` time.
- In [profile E](./workspace-evidence.md#profile-e) (**Access reports** off), a member could request time. Earnings, cost and profit returned 403. With cost rates off, the owner could still request `EARNED` and `HIDE_AMOUNT`.
- With `taskRateEnabled` off, both task rate writes failed. With `isCostRateActive` off, the task and project-user cost writes failed, and task billable rates stayed editable. After an update, check the returned currency ([rate controls](./workspace-evidence.md#workspace-and-user-rates)).

## Visible time entry fields

These results are for Kiosk off, with one field visible, editable by members and required at a time. The four base roles could start a timer without the required value. A completed entry without it failed.

| Operation | Facts of the recorded case |
|---|---|
| `timeEntries.create` | Own unlocked, unapproved entry with `kiosk: false`, `task: false`, a description and `requiredCustomField: true`. Give `mode` and the project facts. For the original text case, omit target and type. |
| `timeEntries.createForUser` | Give the caller’s ID, `fieldTarget: "TIMEENTRY"`, the actual `fieldType` (also for `TXT`) and `customFieldSupplied`. Send values as `customFields: [{ customFieldId, sourceType: "WORKSPACE", value }]`. |
| `timeEntries.updateForUser` | For a stop, give `running: true` and omit `mode`. The matched refusal for a required checkbox left the timer running. |

Text, number, HTTPS link, single-choice and ordered multiple-choice values survived a readback. For a required checkbox, use `checkboxDefault: null` and supply `customFieldChecked` only for a supplied value. `true` and `false` were both saved, and a saved unchecked box counts as supplied.

`work.start` warns if a matching stop would fail. `work.stop` checks the running timer before it holds back a write. Other defaults, project overrides, several required fields and lock interactions have no evidence yet.

## Change history

For `entityChangesExperimental.listCreated`, `listUpdated` or `listDeleted`, use `entity: { changes: "PROJECTS" }` or another measured type. In 204 reads of one type, the owner got 200 and the other base roles got 403. Repeated keys keep their order; both orders of `PROJECTS` and `TAGS` were measured. A successful query can be empty and gives no retention guarantee.

## Coverage and live validation

<!-- capability-coverage:start -->

The original 2,520 questions use their recorded settings. The panel asks 3,443 questions per profile, across all actions and the four base roles. Admins and combined roles have separate checks below.

| Set | Profiles | Questions |
| --- | ---: | ---: |
| Recorded | 79 | 271,997 |
| Held out | 5 | 17,215 |

Each question counts once. Only **Observed** matches a recording. The **Derived** rows count refusals by rule. **Unknown: not applicable** is a locked entry without a lock, or a Kiosk state that contradicts the settings. Clockify was measured on the global region with a Trial plan. Other plans and regions replay the same inputs offline. A column without a region list holds for every region.

| Evidence | Original: TRIAL, PRO, ENTERPRISE | Recorded: TRIAL, PRO | Recorded: ENTERPRISE | Held out: TRIAL, PRO | Held out: ENTERPRISE |
| --- | ---: | ---: | ---: | ---: | ---: |
| Observed | 2,520 (100.00%) | 142,000 (52.21%) | 142,000 (52.21%) | 10,764 (62.53%) | 10,764 (62.53%) |
| Derived: disabled feature | 0 (0.00%) | 297 (0.11%) | 297 (0.11%) | 144 (0.84%) | 144 (0.84%) |
| Derived: refused role | 0 (0.00%) | 10,876 (4.00%) | 10,876 (4.00%) | 12 (0.07%) | 12 (0.07%) |
| Derived: required field | 0 (0.00%) | 5,836 (2.15%) | 5,836 (2.15%) | 0 (0.00%) | 0 (0.00%) |
| Derived: entry policy | 0 (0.00%) | 0 (0.00%) | 0 (0.00%) | 0 (0.00%) | 0 (0.00%) |
| Documented | 0 (0.00%) | 316 (0.12%) | 0 (0.00%) | 20 (0.12%) | 0 (0.00%) |
| Inferred | 0 (0.00%) | 9,688 (3.56%) | 9,688 (3.56%) | 629 (3.65%) | 629 (3.65%) |
| Unknown | 0 (0.00%) | 102,984 (37.86%) | 103,300 (37.98%) | 5,646 (32.80%) | 5,666 (32.91%) |
| Unknown: not applicable | 0 (0.00%) | 9,478 (3.48%) | 9,478 (3.48%) | 800 (4.65%) | 800 (4.65%) |
| Unknown: addressable | 0 (0.00%) | 93,506 (34.38%) | 93,822 (34.49%) | 4,846 (28.15%) | 4,866 (28.27%) |

### Held-out requests

| Profile | Changes from nearest profile¹ | API requests | Predicted requests | Supported | Restricted | Mismatches |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| [A](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-a-20261214095111442.json) | 3 | 7,880 | 2,269 | 1,215 | 1,054 | 0 |
| [B](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-b-20261214111559352.json) | 3 | 7,943 | 2,189 | 1,169 | 1,020 | 0 |
| [C](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-c-20261214124834877.json) | 3 | 8,095 | 2,171 | 1,145 | 1,026 | 0 |
| [D](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-d-20261214144137548.json) | 3 | 8,491 | 2,149 | 1,138 | 1,011 | 0 |
| [E](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-e-20261214170320320.json) | 4 | 8,416 | 2,161 | 1,152 | 1,009 | 0 |
| Total | — | 40,825 | 10,939 | 5,819 | 5,120 | 0 |

¹ The number of independent settings changes from the closest training profile, caller views included. The two entry visibility flags count as one switch.

The runs checked 11,445 distinct predictions with the owner’s settings across four roles. Each caller’s own settings added 24 questions. One request can check several predictions. API requests include setup, controls, unknowns and cleanup. The table excludes 8,156 requests of earlier attempts. [Full results](../spec/evidence/capability-coverage.json) · [Reproduce offline](./workspace-evidence.md#reproduce-the-coverage-comparison)

Each row below counts distinct questions. **Unmeasured refusals** are derived answers outside the original checks. **Impossible matches** are observations that need a locked entry in an unlocked workspace.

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

The four roles use the owner’s settings. **Caller only** counts the extra answers from each caller’s view. Changes compare the owner’s view with the [reference settings](../spec/evidence/cassettes/elevation/capabilities-sweep-reference-start-20261214001644316.json).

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

40 other paths have no comparison here for any action. [The paths and the reasons](./workspace-evidence.md#limits-of-the-settings-comparisons).

<!-- capability-coverage:end -->

## Evidence and reproduction

`node scripts/capability-evidence.mjs projects.create member` prints replayable JSON. The [evidence guide](./workspace-evidence.md) explains controls, exclusions, restoration and [offline verification](./workspace-evidence.md#reproduce-the-coverage-comparison).

For the [historical matrix](../spec/evidence/role-access-matrix.json), supply an exact action, role, plan and API key **type**, for example `historical: { profile: "a", case: "entry.update_in_approved_week" }` on `timeEntries.update`. Omit current settings and entity facts. A named case can identify paid features where the plan excludes them. Historical access needs Pro, Trial or Enterprise.
