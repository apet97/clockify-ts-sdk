# Workspace capabilities

Use `await client.workspace(workspaceId).withSettings("member")` to read one workspace and bind a known role. Use `ws.withContext({ role, plan, settings })` for a saved workspace response. Pass the raw `workspaceSettings` field. The optional factory methods return new workspaces. Refresh the context when settings or permissions change.

```ts
const ws = await client.workspace(workspaceId).withSettings("member");
const invoices = ws.can("invoices.list");
const entry = ws.can("timeEntries.create", {
    entity: { subject: "self", mode: "manual", approved: false, locked: false, project: false },
});
console.log(invoices.status, entry.status, entry.recovery);
```

Supply a single known role. The four measured roles are `owner`, `team_manager`, `project_manager` and `member`. If the user combines roles or has extra grants such as invoice management, omit `role` and use only the plan checks. Clockify [combines permissions](https://clockify.me/help/administration/user-roles-and-permissions/edit-role-permissions) across roles. The SDK uses the credential type and region of a bound client. It never scans other workspaces or sends a trial write to decide a permission.

`ws.can(action, context?)` and `ws.capabilities(context?)` are synchronous. A snapshot covers all 175 catalog actions, including those with no observations. For a hypothetical lookup, import `canPerform`, `capabilityActions` or `capabilitySnapshot` from `@apet97/clockify115-sdk/capabilities`. The `Action` type is the generated operation name union.

## Reading a decision

- An `observed` result identifies a recorded request. A successful request establishes access for the recorded entity and settings. It cannot guarantee that a different payload is valid, that a report shows all rows or that a future write will succeed.
- A `documented` restriction means the action needs a feature outside the plan. Check `reason === "plan_feature_unavailable"`, `requiredPlan`, `requiredFeatures`, `source` and `recovery`. The plan boundary applies even when the role is unavailable. An included feature alone never produces `supported`.
- An `inferred` answer uses a [published role rule](../spec/evidence/capability-roles.json) when no direct observation matches. A role restriction cites the rule in `source` and a refusal in `match.corroboratingCase`. Settings preventing an observed match remain in `match.blockedSettings`. The only inferred grants are creation requests with matching settings and two agreeing controls, described below.
- An `unknown` result has `evidence: "none"`. Inspect `reason` first. If settings prevent a match, `match.blockedSettings` names the missing or different settings in the nearest case for that role and entity. An empty list means that changing a setting alone cannot resolve the current lookup.

Every answer includes `match.plan`. It reports the supplied and normalized tier, the recorded tier when applicable, and source references for each equivalence. `match.recordedCase` points to the selected row or named historical case. For a plan-only restriction there is no recorded case and the settings lists are empty.

Use these fields to understand a settings comparison.

- `match.blockedSettings` also names switches the recorder has never seen. This includes new fields on a nested group or lock schedule. They prevent an observed match. A documented plan exclusion can still apply.
- `match.omittedMetadata` lists the [identifying and display data](./workspace-evidence.md#workspace-settings-recorded) outside the permission comparison when present. It contains paths only.
- `match.matchedSettings` lists the names checked for equality.
- `match.relevantSettings` links each setting that changed an outcome to the recorded pair. The difference can be specific to another role or entity.
- `match.ignoredSettings` links each setting excluded from matching to its four-role proof.
- A name in `match.blockedSettings` without a corresponding entry in `match.relevantSettings` usually indicates a gap in the comparisons. Check the reason for conflicting facts such as a Kiosk-off entry context in a Kiosk-enabled workspace.

```ts
import { canPerform } from "@apet97/clockify115-sdk/capabilities";

const decision = canPerform("invoices.create", { plan: "BASIC" });
if (decision.evidence === "documented") {
    console.log(decision.requiredPlan, decision.recovery); // STANDARD
}
```

## Plans and regions

The [plan table](../spec/evidence/capability-plans.md) lists the feature minimums and any entity conditions for every action. [Clockify's trial](https://clockify.me/learn/resources/discovering-clockifys-extra-features/) includes Pro. [Higher plans retain lower-tier features](https://clockify.me/learn/resources/paid-features-explained/), so trial observations apply to Pro and to the same features on Enterprise. Free, Basic and Standard get documented exclusions only. Unrecognized plan names stay unknown. For example, the [workspace API example](../spec/corrected/clockify.corrected.openapi.yaml#L24384) contains `STANDARD_2021`. The plan pages do not establish that this legacy identifier includes the current Standard features. The [Enterprise audit log](https://clockify.me/help/administration/audit-log) is restricted on Pro. On Enterprise its role permissions remain unknown.

The [subscription overview](https://clockify.me/help/administration/subscription-plans) lists webhooks under Basic. The [Free plan guide](https://clockify.me/help/administration/updates-to-clockify-free-plan) and [API limits](https://docs.clockify.me/) specify up to three active webhooks on Free. The SDK therefore has no paid minimum for webhooks. A Free lookup stays `unknown`. The plan alone cannot tell whether the caller has access or whether the workspace has reached that quota.

[Data regions](https://clockify.me/help/getting-started/data-regions) select service URLs. A direct lookup does not require a region. A bound client rejects conflicting transport claims. The routing names `eu`, `us`, `uk` and `au` match the data center prefixes `euc1`, `use2`, `euw2` and `apse2` respectively. Only `tokenType: "apiKey"` has current role observations.

Some requests use features from several tiers. A direct lookup takes these facts in `entity`.
The highest applicable minimum determines `requiredPlan`. Omit a flag when the request does
not use that feature. Additional facts can narrow the request beyond the observed cases.

- Use `visibility: "private"` for a new private project. On `projects.update`, `visibility` describes the current project and `requestedVisibility` describes a change. For a project or task write, distinguish `timeEstimate: true` from `budget: true` for a monetary budget. Use `hourlyRate`, `costRate` and `taskRate` when setting rates. Setting a rate to zero still requests that feature.
- On `users.giveRole`, set `assignedRole` to the role being granted, such as `"TEAM_MANAGER"`. The outer `role` describes the caller. Use `clientCurrency: true` to assign a currency to a client.
- Use `userGroups: true` for explicit group selections, including a list of group IDs to filter projects or users. Omit the flag for an empty filter.
- Use `entryType: "BREAK"` for breaks and `importExpenses: true` to import expenses into a draft invoice. For expense approvals set `approvalType: "EXPENSE"` on `submitWithType`, `submitForUserWithType` or the resubmission operations. The [untyped submission body](../spec/corrected/clockify.corrected.openapi.yaml#L20979) supplies only a period and start date.
- For reports, `measure`, `exportType`, `rounding`, `timeAudit`, `fieldTarget` and `userGroups` describe options in the request. Set `filterByApproval` or `filterByInvoice` for a [status filter](https://clockify.me/help/reports/filtering-reports) when the corresponding `approvalState` or `invoicingState` in the report is present and differs from `ALL`. `over31Days` refers to the span of a single report in local calendar days. A short report from last year can still be within the Free limit. Use `reportType` when creating or changing a shared report.

`ws.plan()` derives supported write options from the proposed request and its changed fields.
An update that preserves an existing rate does not request a new one. See the
[feature table](../spec/evidence/capability-plans.json) for the individual conditions and sources.

## Which settings matter

Open [`projects.create` in the behavior reference](https://apet97.github.io/clockify-ts-sdk/behavior/projects.create/)
and expand **Settings**, then `forceDescription`. Each role has two links to the recorded requests with
the setting off and on. Both member requests returned HTTP 201. Expand `onlyAdminsCreateProject`
to see a pair where the result changed. The timer comparisons also show saved seconds when the
same HTTP status concealed a different duration.

The [generated table](../spec/evidence/capability-settings.json) covers every catalog action and every setting in the recorder's workspace projection. A controlled difference in outcome makes a setting relevant. Agreement for all four roles on the same controlled pair makes it irrelevant, unless another case contradicts it. All other settings are untested. Both relevant and untested settings must match the same recorded profile. A missing setting differs from an explicit `false` or `null`. The order of approval roles and admin-only pages does not matter.

The current [workspace recording](../spec/evidence/cassettes/elevation/capabilities-sweep-reference-start-20261214001644316.json)
contains 64 top-level fields and 82 comparison paths. The SDK accepts the nested object directly.
For example, a match on `approvalSettings.approvalPeriod` says nothing about
`approvalSettings.approvalRoles`. Dotted names appear only in diagnostics and evidence.
Working days, approval roles and admin-only pages can arrive in any order. The
[page permission list](../spec/corrected/clockify.corrected.openapi.yaml#L24461) has independent
controls for `PROJECT`, `REPORTS` and `TEAM`. The diagnostics distinguish those three switches.

Earlier recordings contain 30 fields and 36 comparison paths. The evidence command includes
`recordedSettings: "0.11"` in the context for those cases. Keep that marker only for replay of
a saved recording. For example, a cassette test can use
`(await ws.withSettings("member")).withContext({ recordedSettings: "0.11" })`.
Its decisions list the other paths in `match.unrecordedSettings`. A later `withSettings()`
refresh drops the replay marker and any named historical case. Any newer setting selects the wider recordings.

Leave the marker out of workspace lookups. A partial response can look exactly like the old
format even when a missing switch would reverse the decision. For example, an owner could
list policies in the old recording. When time off was disabled the same request failed.
A current lookup without `timeOff.active` cannot use that older success.

For example, the member can create a project when the workspace requires descriptions or disables expenses under the other recorded conditions. The description requirement still matters when saving a completed entry or stopping a timer. The expense setting matters for category and receipt operations. Use the [offline example](../examples/capabilities.mjs) to inspect these comparisons without credentials.

The [required-tag comparison](../spec/evidence/cassettes/elevation/capabilities-sweep-force-tags-20261213230024574.json)
shows why the exact operation matters. Members could start a running timer without a tag using
`timeEntries.create` but could not stop it with `timeEntries.updateForUser`. The catalog method
`timeEntries.startTimer` is a bulk replacement PUT. Its [request schema](../spec/corrected/clockify.corrected.openapi.yaml#L15697)
has no tag field. All 16 tested replacements were refused. A tagged individual update worked.
The [repeat comparison](../spec/evidence/cassettes/elevation/capabilities-sweep-targets-forcetags-20261214055000131.json) also checks writes to entries created before the requirement changed.

The original entry matters for `timeEntries.duplicate`. For example, a member could copy a
completed entry without a tag until the workspace started requiring tags. These are the source
facts for that [comparison](../spec/evidence/cassettes/elevation/capabilities-sweep-targets-forcetags-20261213234340151.json).

```ts
const copy = ws.can("timeEntries.duplicate", {
    entity: {
        subject: "self", approved: false, locked: false,
        project: false, task: false, tag: false, description: true,
    },
});
```

Supply the actual field presence on the original entry. A missing fact cannot establish that the
field was empty. The compiler checks the source creation receipt, the same actor's successful copy,
removal of that copy and the unchanged source on both sides of the switch. An HTTP 400 by itself
cannot prove a setting restriction.

Task and workspace rates have separate controls. For an owner on an active task of a managed public
project, turning off `taskRateEnabled` prevented both rate updates. Turning off `isCostRateActive`
prevented the task cost update and the project user cost update. The task billable rate remained
editable. When both switches are off, the task cost update is untested for that combination.

A member or team manager without project management rights can see rates without being
able to change them. [Clockify's task rate rules](https://clockify.me/help/reports/task-rates)
and the recorded refusals support an inferred restriction on both rate writes.
When that caller also manages the project, supply the full context or omit the role.

On the same workspace with cost rates off, the owner's summary, detailed and weekly reports still
returned the seeded time for `HIDE_AMOUNT` and `EARNED`. For `COST` and `PROFIT` the SDK returns
`restricted` with a suggestion to change the measure or enable cost rates.

## Choosing an entity

- For the workspace-wide probes of project creation and invoice, invoice settings and webhook reads, omit `entity`.
- For task creation on the observed public project, supply `{ archived: false, visibility: "public", managed: false }` for the three non-owner roles. The owner managed the project. For task updates and deletes include `taskStatus: "ACTIVE"` or `"DONE"`. Private projects also need the observed `projectMember` flag.
- For completed entries, supply the subject, mode, approval and lock state, and whether a project was supplied. For an entry with a project, include `archived` and `visibility`. A timer uses the same route but has a different mode.
- For entries with a task, include `task: true` and the actual `taskStatus`. The [public project](../spec/evidence/cassettes/elevation/capabilities-entities-public-entries-20261213055206598.json) and [private project](../spec/evidence/cassettes/elevation/capabilities-entities-private-entries-20261213055548751.json) controls compared taskless, active and completed cases. The three non-owner roles were outside the private project. A 400 with code 501 alone does not establish a rule. The compiler requires both a successful owner control and a successful request by that role on the active public project for these otherwise unexplained refusals.
- On the measured reports, use `{ subject: "self", visibility: "public", measure: "EARNED" }` or select the actual subject and measure. A successful hidden-amount request does not establish permission to see costs.
- On the project text-field removal cases, include `fieldTarget: "TIMEENTRY"`, `fieldType: "TXT"`, `requiredCustomField: false`, `fieldOverride: true` and `fieldStatus` with the project facts. The owner succeeded with an [inactive workspace field](../spec/evidence/cassettes/elevation/capabilities-crud-scoped-project-field-20261213061528933.json) enabled on the project. The [workspace-visible control](../spec/evidence/cassettes/elevation/capabilities-crud-project-override-20261213053422496.json) was refused.
- When the plan includes the feature, an unmeasured entity state, role, credential or combination of required settings yields `unknown`. Treat that result as a lack of evidence. Never infer approval from a false `isLocked` flag.

With [project information hidden](../spec/evidence/cassettes/elevation/capabilities-sweep-member-project-info-off-20261214041339747.json),
the member could still create, fetch and edit an active task on the owner's public project.
Only listing its tasks returned 403. Check each operation separately.

With [team information hidden](../spec/evidence/cassettes/elevation/capabilities-sweep-member-team-off-20261214043658590.json),
the member could still create projects but could no longer list or filter workspace users or list user
groups. Both managers retained access to all three directories.

## Timer duration

Read the saved `timeInterval` after stopping a timer. On all four roles, 20 stops requested
65 or 66 seconds under [Full](../spec/evidence/cassettes/elevation/capabilities-sweep-full-baseline-20261214001756817.json)
and another 20 under [Compact](../spec/evidence/cassettes/elevation/capabilities-sweep-compact-duration-core-20261214073807902.json).
All returned HTTP 200. Full kept every requested end. Compact saved two minutes each time.
[Decimal](../spec/evidence/cassettes/elevation/capabilities-sweep-decimal-duration-core-20261214075442982.json)
also preserved all 20 requested intervals. A stop with a changed end proves that the
format matters, but cannot establish an exact write. The capability result stays
`unknown` for these Compact stops.

The interval for rounding reports is a separate setting. With
[six-minute report rounding](../spec/evidence/cassettes/elevation/capabilities-sweep-round-six-minutes-core-20261214081636230.json)
and Full duration, all 20 stops kept the requested interval. In a separate comparison,
[rounding up at 15 minutes](../spec/evidence/cassettes/elevation/capabilities-sweep-round-up-core-20261214085525309.json)
also left the measured permissions unchanged. Each rounding setting has four-role comparisons
for 132 actions. Seven webhook actions remain untested. The paired summary,
detailed and weekly report requests set `rounding: false`. A successful permission
check does not predict totals for a report that requests rounding.

## Force timer

[Clockify describes Force timer](https://clockify.me/help/track-time-and-expenses/force-timer)
as a restriction on manual tracking. The [API comparison](../spec/evidence/cassettes/elevation/capabilities-sweep-targets-timer-mode-20261214070656640.json)
found that the operation, caller and requested start all matter. With `timeTrackingMode` set
to `STOPWATCH_ONLY`, all four roles could start a timer at the current second and stop it.
A start about 65 seconds earlier returned 403 with Clockify code 4030. Both starts worked
under `DEFAULT`.

```ts
// Use the actual project, task, entry and caller facts.
const entry = {
    subject: "self", approved: false, locked: false, project: true, visibility: "public",
    archived: false, task: true, taskStatus: "ACTIVE", tag: true,
} as const;
const now = ws.can("timeEntries.create", {
    entity: { ...entry, mode: "timer", timerStart: "current" },
});
const earlier = ws.can("timeEntries.create", {
    entity: { ...entry, mode: "timer", timerStart: "backdated" },
});
```

These two labels describe the tested inputs. The client used the current UTC second or
subtracted 65 seconds from it. No threshold was measured. Omit `timerStart` for other
offsets. Without that fact both observations are ineligible. The SDK cannot classify an
arbitrary timestamp by looking at its age during planning.

The ordinary manual POST and duplication returned 4030 for all four roles. An owner creating
the same kind of completed entry for themselves via `timeEntries.createForUser` received
201. The two managers and the member each received 4030 for their own entries on that route.
The owner also succeeded on the tested individual and bulk replacements. A timer start uses
`timeEntries.create` with no end. The SDK's `timeEntries.startTimer` operation is a bulk PUT.

## Rates and shared reports

The report page and the API can expose different options. In [held-out profile E](./workspace-evidence.md#profile-e)
the member could still request summary, detailed and weekly time with `HIDE_AMOUNT` while
**Access reports** was off. All three priced measures returned 403. Supply the subject and
measure before relying on the result.

Use the settings returned to the key requesting the report. With rate visibility enabled only for
the [team manager](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-rates-team-proof-20261214050250467.json)
or only for the [project manager](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-rates-project-proof-20261214050409536.json),
only that manager saw `onlyAdminsSeeBillableRates: false`. The owner saw `true` in both runs.
The enabled manager could request earnings, cost and profit and create a private shared report.
The other manager received 403 on those amount requests but could still see time with `HIDE_AMOUNT`.
Reading the workspace as the owner and changing only `role` would have missed this distinction.

## Creation switches

Use the workspace response from the same credential as the write. With
[member project creation disabled](../spec/evidence/cassettes/elevation/capabilities-sweep-member-projects-off-20261214031244350.json),
the owner saw `ADMINS_AND_PROJECT_MANAGERS`, both managers saw `EVERYONE` and the member saw
`ADMINS`. The member could still list clients, but fetching the owner's active client, creating a
client or project, marking the project as a template and creating from a template all returned 403.

With [member task creation disabled](../spec/evidence/cassettes/elevation/capabilities-sweep-member-tasks-off-20261214031741139.json),
the project manager saw `onlyAdminsCreateTask: false` and `whoCanCreateTasks: "ADMINS_AND_PROJECT_MANAGERS"`.
On the owner's public project the manager could edit an active task but could not create a new task.
The member could do neither. When a lookup uses a different view of the settings from the owner,
`match.callerSettingsSource` links to that role's workspace read in the same run.
`match.ownerCreationPolicy` identifies the policy used to select the controlled pair.

When you switch roles on a workspace returned by `withSettings` or replace a known caller
ID, pass the new caller's own settings. Either change drops the previous settings, user ID and caller-specific
entity facts from `can`, `capabilities` and `withContext`. The target ID stays in place.
Pass the new caller's `userId` to compare it again. Supply any known manager switches,
project membership and management assignments for that caller. A plan exclusion or a role rule can still apply.
A local context with both a known user ID and role also drops the previous caller's
facts when either identity changes. To compare hypothetical
roles under the same policy, start with a fresh workspace and bind that policy explicitly.

Comparing callers leaves the original credential in place. After `withSettings`, the first
known `userId` identifies that caller. A different user ID or role makes `withSettings`,
`plan` and `apply` reject with code `scope`. Work and ensure intents reject with `IntentRefusedError`. These checks run before a
refresh could attach a manager's settings to a member. To act as someone else, use a client
for that person and call `withSettings` with their role. The SDK relies on the role you supply.
A conflicting token type or route also prevents plans and intents from dispatching.
See [plan scope](./plan.md#review-and-execution) and [intent scope](./intents.md) for historical replay.

Clockify limits [adding](https://clockify.me/help/track-time-and-expenses/add-time-for-others) and
[editing](https://clockify.me/help/track-time-and-expenses/editing-time-entries) another person's time.
A member or project manager with no extra grants can get an inferred restriction on
`timeEntries.createForUser`, `timeEntries.update` and the bulk PUT named `timeEntries.startTimer`.
Pass `entity.subject: "other"` or both the caller and target user IDs. A missing subject cannot
establish that restriction. A team manager's `managedUser` describes one employee. Pass it
on the change or bind `entity.userId` to that same employee in the workspace context.

For a direct `projects.create` lookup, the original empty entity and `visibility: "public"`
both select an explicit `isPublic: true` request. Use `visibility: "private"` for an explicit
`false`. When the request sends only a name, use `usesProjectDefault: true`. Both `ws.plan`
and `ws.projects.ensure` select the corresponding case from the outgoing request.

All four roles created public projects from a name alone under the
[public default](../spec/evidence/cassettes/elevation/capabilities-sweep-visibility-default-20261214045730389.json)
and private projects under the
[private default](../spec/evidence/cassettes/elevation/capabilities-sweep-visibility-private-20261214045839327.json).
Explicit private requests created private projects in both runs. The permission was the same
but a reader of the result must still check the returned project's visibility.

Clockify returned `ADMINS` both with [all three non-owner roles disabled](../spec/evidence/cassettes/elevation/capabilities-creation-20261213063218389.json) and with [team managers enabled](../spec/evidence/cassettes/elevation/capabilities-creation-20261213063328538.json). Yet the team manager's project, client, tag and task creates changed from HTTP 403 to 201. The same difference occurred with `ADMINS_AND_PROJECT_MANAGERS` when team-manager creation was [off](../spec/evidence/cassettes/elevation/capabilities-creation-20261213063057786.json) or [on](../spec/evidence/cassettes/elevation/capabilities-creation-20261213062936918.json). In both of the latter runs, the project manager created projects, clients and tags and received HTTP 403 for a task on the owner's unmanaged public project.

For a team manager under a restricted creation policy, supply the switch for that action. Check projects and clients together, tags separately, and tasks separately. When the caller's own `withSettings` response reports `EVERYONE`, try the lookup without the flag. A manager can see `EVERYONE` even when the owner sees a restricted policy.

Use a manager's own workspace read when possible. If `onlyAdminsSeeAllTimeEntries` is
false on that read, omit `managerEntryVisibility`. If `onlyAdminsCanChangeBillableStatus`
is false, omit `managerBillableEdit`. Add the separate role choices when the corresponding
switch is true. A manager's assignments to particular people or projects still matter.

The flag also matters when [fetching a client or marking a project as a template](../spec/evidence/cassettes/elevation/capabilities-sweep-team-projects-off-20261214045958237.json)
and [editing an existing task](../spec/evidence/cassettes/elevation/capabilities-sweep-team-tasks-off-20261214050108837.json).
Under the same owner settings, the team manager received 200 with the corresponding switch on
and 403 with it off. Without the flag these lookups return `unknown`.

For the other three roles, the team manager's switch made no difference in the paired controls above.
You can omit it for the measured creation requests when the other settings and target match.
The SDK returns `evidence: "inferred"` and links both rows in `match.creationControls`.
For example, a member denied under either value still gets a restriction when that flag is missing.
Task creation on an unmanaged public project does not establish access to tasks on other projects.

```ts
// In this example the owner sees a restricted policy. The role editor
// allows this manager to create projects but disables task creation.
const team = client.workspace(workspaceId).withContext({
    role: "team_manager", plan: "PRO", settings: ownerWorkspace.workspaceSettings,
});
const project = team.can("projects.create", { entity: { teamManagerCreation: true } });
const task = team.can("tasks.create", {
    entity: { teamManagerCreation: false, visibility: "public", managed: false, archived: false },
});
console.log(project.status, task.status);
```

## Visibility of another person's entries

The member could read another person's public entry and a projectless expense under
**Public projects only**, with the team dashboard both [on](../spec/evidence/cassettes/elevation/capabilities-sweep-wide-members-public-20261214063717645.json)
and [off](../spec/evidence/cassettes/elevation/capabilities-sweep-wide-members-dashboard-20261214065611929.json).
Under [Their own only](../spec/evidence/cassettes/elevation/capabilities-sweep-wide-members-own-20261214064710658.json),
both returned 403. A direct read of the member's own expense still worked. This makes
`onlyAdminsSeePublicProjectsEntries` relevant to `expenses.get` even for this projectless example.

The workspace timer list can include other people's entries even without a target user.
When `onlyAdminsSeeAllTimeEntries` is true, a manager calling `timeEntries.listInProgress`
needs an explicit `managerEntryVisibility`. Use the value from Roles & permissions.

Look up the exact operation. With all three non-admin roles set to **Public projects only**, the [project manager and member](../spec/evidence/cassettes/elevation/capabilities-access-public-entry-20261213083236370.json) could get the owner's public entry individually and in a batch. Listing the owner's entries with a project filter returned HTTP 403 for both. In the [projectless comparison](../spec/evidence/cassettes/elevation/capabilities-access-20261213082800631.json) the team manager saw the minute in the user list and three reports, but received HTTP 403 for the individual and batch lookups.

After [restricting the member to their own entries](../spec/evidence/cassettes/elevation/capabilities-access-public-entry-20261213083515960.json), all three entry reads returned 403 for that member. Their reports still returned 200 without confirming the entry. Those visibility decisions stay `unknown`.

With **Their own only** selected for all three roles, the [projectless](../spec/evidence/cassettes/elevation/capabilities-access-20261213083641849.json) and [public project](../spec/evidence/cassettes/elevation/capabilities-access-public-entry-20261213083742170.json) checks still found the owner’s minute in the team manager’s list and reports. Direct and batch reads for that manager returned 403. The role editor cleared **Access team dashboard** when moving to **Their own only**. Check that box separately when restoring visibility.

When `onlyAdminsSeeAllTimeEntries` is true, pass the manager's actual **Whose time and expenses can this role see** setting from Roles & permissions. Use `"all"`, `"public"` or `"own"`. The [two manager settings](../spec/evidence/cassettes/elevation/capabilities-access-20261213082625980.json) can differ from the member setting. Do not add the manager fact for an owner or member.

The same-setting comparisons keep each manager's choice fixed. Without a separate manager choice,
the SDK needs the workspace switch to determine whether that choice is required. A partial settings
response that omits the switch can therefore block an observation for another person's records
or a manager's billable edits. An independent role rule can still establish a restriction. For
example, a manager cannot manage another user's webhook, regardless of time visibility.

With members set to **All users**, both managers returned the same outcomes in 68 reads under each of
[All users](../spec/evidence/cassettes/elevation/capabilities-sweep-manager-all-20261213223418320.json),
[Public projects only](../spec/evidence/cassettes/elevation/capabilities-sweep-manager-public-20261213223554033.json)
and [Their own only](../spec/evidence/cassettes/elevation/capabilities-sweep-manager-own-20261213223638107.json).
Keeping the managers at **Their own only** and [limiting members to public projects](../spec/evidence/cassettes/elevation/capabilities-sweep-manager-own-member-public-20261213223704042.json)
changed six reads from 200 to 403. Three project-manager reports returned 200 but no longer contained
the seeded minute. The SDK leaves those three cases unknown.

Visibility can affect expenses as well. A member could read another user's nonbillable, unlocked,
projectless expense under [Public projects only](../spec/evidence/cassettes/elevation/capabilities-sweep-members-public-20261213223835994.json).
Under [Their own only](../spec/evidence/cassettes/elevation/capabilities-sweep-members-own-20261213224901749.json)
the same request returned 403. Reading the member's own expense succeeded in both runs.

```ts
const viewer = (await client.workspace(workspaceId).withSettings("project_manager"))
    .withContext({ userId: actorId });
const scope = { userId: otherUserId, managerEntryVisibility: "public",
    project: true, visibility: "public", archived: false } as const;
const byId = viewer.can("timeEntries.get", { entity: { ...scope, approved: false, locked: false } });
const list = viewer.can("timeEntries.listForUser", { entity: scope });
const report = viewer.can("reports.detailed", { entity: { ...scope, measure: "HIDE_AMOUNT" } });
```

With the managers back on **All users**, member reads on the public project differed across [Their own only](../spec/evidence/cassettes/elevation/capabilities-access-public-entry-20261213084210917.json), [Public projects only](../spec/evidence/cassettes/elevation/capabilities-access-public-entry-20261213084324997.json) and [All users](../spec/evidence/cassettes/elevation/capabilities-access-public-entry-20261213085512784.json). The first setting yielded three refusals and three empty reports. With the second, only the user list request was refused. With the third all six reads confirmed the entry.

The [replay tests](../wrapper/tests/testkit-other-visibility.test.ts) check 384 reads in 12 recordings. They confirmed 258 reads and 90 refusals. The other 36 were empty reports with HTTP 200, which leave visibility unknown. Each entry check uses a matching one-minute entry, a different user ID and an exact description. For the public sample, list and report queries also include the project. The projectless list and report controls omit the project filter and the three project facts. The projectless single and batch lookups use `project: false`.

## Team manager writes

When `canManagerEditUsersTime` is true, include `managedUser` for a team manager writing another
person's time or expenses. Set it to `true` only for a known assignment to that user. A project
manager's `managed` flag describes a separate project relationship. A missing assignment fact
or an unmeasured operation and target combination leaves the result `unknown`.

## Billable status on an existing entry

Check the initial value separately from an edit. The
[paired creation requests](../spec/evidence/cassettes/elevation/capabilities-sweep-member-billable-off-20261214032900249.json)
used the same completed minute and description. With billable changes disabled for members,
the member's nonbillable entry succeeded. Setting `billable: true` returned 400 and left no entry.
The owner and both managers could still set the initial value. When
`onlyAdminsCanChangeBillableStatus` is true, supply `managerBillableEdit` for a manager's
billable create as well as for an update. A disabled manager switch is untested for creation.

The [baseline](../spec/evidence/cassettes/elevation/capabilities-billable-everyone-20261213080916569.json) used one completed, nonbillable, projectless entry for each role. Everyone could change the description, then mark the entry billable. After [disabling member edits](../spec/evidence/cassettes/elevation/capabilities-billable-managers-20261213081736751.json), the workspace returned `onlyAdminsCanChangeBillableStatus: true` while both managers could still make both changes. With [both manager switches off](../spec/evidence/cassettes/elevation/capabilities-billable-admins-only-20261213081922076.json), only the owner could change the flag. Description edits still succeeded. The compiler checks the unchanged entry, the role's successful alternate setting and the owner's successful edit before using the refusal.

For `timeEntries.update` supply `subject: "self"`, `approved: false`, `locked: false`, `project: false`, the **current** `billable` value and `changesBillable`. Set the last value to `true` to toggle the flag in either direction. When the workspace flag is true and the actor is a manager, also supply `managerBillableEdit` matching the individual role checkbox in Roles & permissions. Omitting it leaves the result unknown.

With everyone's edit permissions restored, all four roles [logged a billable minute](../spec/evidence/cassettes/elevation/capabilities-billable-from-true-20261213091252300.json), edited its description and switched it to nonbillable. The owner read back the entry after each step. For `timeEntries.create` use the same self, project, approval and lock state with `mode: "manual", billable: true` and omit `changesBillable`. The reverse transition with member or manager edits disabled remains unknown.

## Change history

For `entityChangesExperimental.listCreated`, `listUpdated` or `listDeleted`, pass `entity: { changes: "PROJECTS" }` or another measured single document type. The [project queries](../spec/evidence/cassettes/elevation/capabilities-access-20261213044300889.json) and [other 16 types](../spec/evidence/cassettes/elevation/capabilities-changes-20261213065414871.json) cover 204 reads. The owner received 200 and each other role received 403 on the measured windows.

For repeated query keys, pass the ordered array of values in `changes`. Both [orders of PROJECTS and TAGS](../spec/evidence/cassettes/elevation/capabilities-changes-combined-20261213080835622.json) were tested across the three routes and four roles. Other combinations stay unknown. A successful query can be empty. A [separate owner check](../spec/evidence/cassettes/elevation/capabilities-changes-combined-deleted-20261213081648410.json) confirmed both test records in the deleted results. These observations make no completeness or retention guarantee.

## Coverage and live validation

<!-- capability-coverage:start -->

The original 2,520 questions use each recording’s own settings. The wider panel asks 3,351 distinct action, role and target questions on every profile. It includes a question for every operation and role, even where the SDK has no observation.

The recorded column covers 75 settings profiles (251,325 questions). The held-out column covers 5 new profiles (16,755 questions). Each cell shows the number and share of answers other than `unknown`. Before uses SDK 0.11.0 and after uses SDK 0.12.0.

| Region | Plan | Original before | Original after | Recorded before | Recorded after | Held out before | Held out after |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| global | TRIAL | 2,520 (100.00%) | 2,520 (100.00%) | 17,873 (7.11%) | 144,677 (57.57%) | 0 (0.00%) | 10,309 (61.53%) |
| global | PRO | 0 (0.00%) | 2,520 (100.00%) | 0 (0.00%) | 144,677 (57.57%) | 0 (0.00%) | 10,309 (61.53%) |
| global | ENTERPRISE | 0 (0.00%) | 2,520 (100.00%) | 0 (0.00%) | 144,377 (57.45%) | 0 (0.00%) | 10,289 (61.41%) |
| euc1 | TRIAL | 0 (0.00%) | 2,520 (100.00%) | 0 (0.00%) | 144,677 (57.57%) | 0 (0.00%) | 10,309 (61.53%) |
| euc1 | PRO | 0 (0.00%) | 2,520 (100.00%) | 0 (0.00%) | 144,677 (57.57%) | 0 (0.00%) | 10,309 (61.53%) |
| euc1 | ENTERPRISE | 0 (0.00%) | 2,520 (100.00%) | 0 (0.00%) | 144,377 (57.45%) | 0 (0.00%) | 10,289 (61.41%) |
| use2 | TRIAL | 0 (0.00%) | 2,520 (100.00%) | 0 (0.00%) | 144,677 (57.57%) | 0 (0.00%) | 10,309 (61.53%) |
| use2 | PRO | 0 (0.00%) | 2,520 (100.00%) | 0 (0.00%) | 144,677 (57.57%) | 0 (0.00%) | 10,309 (61.53%) |
| use2 | ENTERPRISE | 0 (0.00%) | 2,520 (100.00%) | 0 (0.00%) | 144,377 (57.45%) | 0 (0.00%) | 10,289 (61.41%) |
| euw2 | TRIAL | 0 (0.00%) | 2,520 (100.00%) | 0 (0.00%) | 144,677 (57.57%) | 0 (0.00%) | 10,309 (61.53%) |
| euw2 | PRO | 0 (0.00%) | 2,520 (100.00%) | 0 (0.00%) | 144,677 (57.57%) | 0 (0.00%) | 10,309 (61.53%) |
| euw2 | ENTERPRISE | 0 (0.00%) | 2,520 (100.00%) | 0 (0.00%) | 144,377 (57.45%) | 0 (0.00%) | 10,289 (61.41%) |
| apse2 | TRIAL | 0 (0.00%) | 2,520 (100.00%) | 0 (0.00%) | 144,677 (57.57%) | 0 (0.00%) | 10,309 (61.53%) |
| apse2 | PRO | 0 (0.00%) | 2,520 (100.00%) | 0 (0.00%) | 144,677 (57.57%) | 0 (0.00%) | 10,309 (61.53%) |
| apse2 | ENTERPRISE | 0 (0.00%) | 2,520 (100.00%) | 0 (0.00%) | 144,377 (57.45%) | 0 (0.00%) | 10,289 (61.41%) |
| developer | TRIAL | 0 (0.00%) | 2,520 (100.00%) | 0 (0.00%) | 144,677 (57.57%) | 0 (0.00%) | 10,309 (61.53%) |
| developer | PRO | 0 (0.00%) | 2,520 (100.00%) | 0 (0.00%) | 144,677 (57.57%) | 0 (0.00%) | 10,309 (61.53%) |
| developer | ENTERPRISE | 0 (0.00%) | 2,520 (100.00%) | 0 (0.00%) | 144,377 (57.45%) | 0 (0.00%) | 10,289 (61.41%) |

The live checks used the global Trial workspace. Other plans and regions in the table are offline comparisons of the same inputs. Enterprise loses the documented audit exclusion and has no observed audit permission.

| Profile | Nearest training profile¹ | API requests | Predicted requests | Supported | Restricted | Mismatches |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| [A](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-a-20261214095111442.json) | 3 | 7,648 | 2,229 | 1,196 | 1,033 | 0 |
| [B](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-b-20261214111559352.json) | 3 | 7,712 | 2,048 | 1,074 | 974 | 0 |
| [C](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-c-20261214124834877.json) | 3 | 7,792 | 1,888 | 953 | 935 | 0 |
| [D](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-d-20261214144137548.json) | 3 | 8,187 | 1,814 | 931 | 883 | 0 |
| [E](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-e-20261214170320320.json) | 4 | 8,183 | 2,020 | 1,057 | 963 | 0 |
| Total | — | 39,522 | 9,999 | 5,211 | 4,788 | 0 |

¹ The minimum number of independent settings changes from any training profile, including the settings returned to each caller. Fields controlled by one switch count once, including the two flags for entry visibility.

The completed runs checked 10,309 distinct predictions using the owner’s settings across all four roles. Each caller also used their own settings. This added 208 questions. Every predicted request counts once even when it also checks a role-only answer or a different caller view. API requests include controls, setup, cleanup and calls where the SDK abstained. An additional 8,156 requests in earlier attempts are excluded from the table. Each interrupted section required a fresh comparison. See the [full results](../spec/evidence/capability-coverage.json) and [reproduction steps](./workspace-evidence.md#reproduce-the-coverage-comparison).

The four role columns use the owner’s workspace settings. **Caller only** counts additional questions answered using the settings returned to the individual caller. The changes use the owner’s [reference settings](../spec/evidence/cassettes/elevation/capabilities-sweep-reference-start-20261214001644316.json) and the owner’s response for each profile. A single switch can change multiple fields.

| Profile | Changes from the reference | Owner | Team manager | Project manager | Member | Caller only |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| A | `isProjectPublicByDefault=false`, `taskBillableEnabled=true`, `taskRateEnabled=false`, `weekStart="MONDAY"` | 530 | 622 | 595 | 588 | 0 |
| B | `canManagerEditUsersTime=true`, `isProjectPublicByDefault=false`, `onlyAdminsSeeProjectStatus=true`, `taskBillableEnabled=true`, `weekStart="MONDAY"` | 489 | 555 | 562 | 542 | 0 |
| C | `canManagerEditUsersTime=true`, `entityCreationPermissions.whoCanCreateProjectsAndClients="ADMINS_AND_PROJECT_MANAGERS"`, `isProjectPublicByDefault=false`, `onlyAdminsCreateProject=true`, `taskRateEnabled=false`, `weekStart="MONDAY"` | 396 | 495 | 486 | 491 | 135 |
| D | `canManagerEditUsersTime=true`, `entityCreationPermissions.whoCanCreateTasks="ADMINS_AND_PROJECT_MANAGERS"`, `onlyAdminsCreateTask=true`, `taskBillableEnabled=true`, `taskRateEnabled=false`, `weekStart="MONDAY"` | 389 | 486 | 479 | 484 | 73 |
| E | `adminOnlyPages.REPORTS=true`, `canManagerEditUsersTime=true`, `isProjectPublicByDefault=false`, `taskBillableEnabled=true`, `taskRateEnabled=false` | 475 | 555 | 548 | 542 | 0 |

### Settings comparisons

Each row counts actions among the 139 with current role observations. The other 36 catalog actions lack a controlled settings comparison. The [action table](../spec/evidence/capability-settings.json) links each classification to its evidence.

| Setting | Relevant | Irrelevant | Untested |
| --- | ---: | ---: | ---: |
| `adminOnlyPages.PROJECT` | 1 | 131 | 7 |
| `adminOnlyPages.REPORTS` | 1 | 131 | 7 |
| `adminOnlyPages.TEAM` | 3 | 129 | 7 |
| `automaticLock` | 0 | 1 | 138 |
| `canManagerEditUsersTime` | 4 | 135 | 0 |
| `canSeeTimeSheet` | 0 | 132 | 7 |
| `decimalFormat` | 0 | 139 | 0 |
| `defaultBillableProjects` | 0 | 127 | 12 |
| `durationFormat` | 1 | 138 | 0 |
| `entityCreationPermissions.whoCanCreateProjectsAndClients` | 5 | 69 | 65 |
| `entityCreationPermissions.whoCanCreateTags` | 1 | 73 | 65 |
| `entityCreationPermissions.whoCanCreateTasks` | 2 | 72 | 65 |
| `expensesEnabled` | 11 | 128 | 0 |
| `forceDescription` | 6 | 132 | 1 |
| `forceProjects` | 6 | 133 | 0 |
| `forceTags` | 6 | 132 | 1 |
| `forceTasks` | 6 | 132 | 1 |
| `invoicingEnabled` | 15 | 124 | 0 |
| `isCostRateActive` | 5 | 134 | 0 |
| `isProjectPublicByDefault` | 0 | 138 | 1 |
| `kioskEnabled` | 0 | 139 | 0 |
| `lockTimeEntries` | 1 | 0 | 138 |
| `lockTimeZone` | 0 | 15 | 124 |
| `onlyAdminsCanChangeBillableStatus` | 2 | 130 | 7 |
| `onlyAdminsCreateProject` | 5 | 69 | 65 |
| `onlyAdminsCreateTag` | 1 | 73 | 65 |
| `onlyAdminsCreateTask` | 2 | 72 | 65 |
| `onlyAdminsSeeAllTimeEntries` | 4 | 132 | 3 |
| `onlyAdminsSeeBillableRates` | 4 | 126 | 9 |
| `onlyAdminsSeeDashboard` | 0 | 132 | 7 |
| `onlyAdminsSeeProjectStatus` | 0 | 132 | 7 |
| `onlyAdminsSeePublicProjectsEntries` | 3 | 133 | 3 |
| `round.minutes` | 0 | 132 | 7 |
| `round.round` | 0 | 132 | 7 |
| `schedulingEnabled` | 11 | 127 | 1 |
| `schedulingSettings.enabled` | 11 | 127 | 1 |
| `taskBillableEnabled` | 0 | 139 | 0 |
| `taskRateEnabled` | 2 | 137 | 0 |
| `timeOff.active` | 11 | 126 | 2 |
| `timeTrackingMode` | 5 | 69 | 65 |
| `trackTimeDownToSecond` | 1 | 138 | 0 |
| `weekStart` | 0 | 138 | 1 |

The following 40 paths remain untested for every action. See [limits of the comparisons](./workspace-evidence.md#limits-of-the-settings-comparisons) for the reasons.

`activeBillableHours`, `approvalSettings.approvalEnabled`, `approvalSettings.approvalPeriod`, `approvalSettings.approvalRoles`, `auditLogSettings.auditEnabled`, `auditLogSettings.clientAuditing`, `auditLogSettings.expensesAuditing`, `auditLogSettings.projectAuditing`, `auditLogSettings.tagAuditing`, `auditLogSettings.timeEntryAuditing`, `breakSettings.breaksEnabled`, `canManagerLaunchKiosk`, `canSeeTracker`, `currencyFormat`, `expenseApprovalSettings.approvalEnabled`, `expenseApprovalSettings.approvalPeriod`, `expenseApprovalSettings.approvalRoles`, `favoriteEntriesEnabled`, `highResolutionScreenshots`, `kioskAuthType`, `kioskAutologinEnabled`, `kioskPhotoCaptureEnabled`, `kioskProjectsAndTasksEnabled`, `locationsEnabled`, `multiFactorEnabled`, `numberFormat`, `overtimeCalculationPeriod`, `projectFavorites`, `projectPickerSpecialFilter`, `schedulingSettings.canSeeBillableAndCostAmount`, `schedulingSettings.everyoneCanSeeAllAssignments`, `schedulingSettings.whoCanCreateAssignments`, `screenshotsEnabled`, `timeApprovalEnabled`, `timeOff.regularUserCanSeeOtherUsersTimeOff`, `timeRoundingInReports`, `timeViewMode`, `whitelistedForAggregateView`, `workCapacity`, `workingDays`.

<!-- capability-coverage:end -->

## Evidence and reproduction

Use the [offline evidence lookup](./workspace-evidence.md) to list the recorded contexts and source rows for one action or role. Pass the returned context to `canPerform` to reproduce a decision.

The [ledger](../spec/evidence/live-probe-ledger.json) indexes the redacted [captures](../spec/evidence/cassettes/elevation/). The two role measurement runs covered different unlocked settings. After a fixed lock was removed, the workspace kept its lock timezone. Each action requires a match on relevant and untested switches, including false and null values. Lists of role names and admin-only pages compare without regard to order. A conflicting observation excludes that combination. The compiler excludes all validation runs.

Requiring a project changed a completed entry with no project from HTTP 201 to 400 for all four roles. Across the original [required-field runs](../scripts/live/elevation-required.mjs), 244 attempts covered all 12 combinations the UI exposed. Clockify accepted 116, named a missing field in 112 refusals and returned 16 other errors on task IDs without a project. The [same-role controls](../scripts/lib/required-control.mjs) pair each of those 16 refusals with a successful request using the same task and its public project, plus named refusals for the other missing fields. The prediction applies to that particular combination. The error code alone identifies no cause. The UI selected Project whenever Task was required. Kiosk was off for required tags and descriptions. Include `kiosk: false` and the presence flags for the fields under test, such as `tag: true` and `description: false`.

The [fixed](../spec/evidence/cassettes/elevation/capabilities-fields-locked-20261213060628963.json), [weekly](../spec/evidence/cassettes/elevation/capabilities-fields-automatic-20261213060811925.json), [monthly](../spec/evidence/cassettes/elevation/capabilities-fields-automatic-20261213060919425.json) and three rolling lock controls used a public project with and without an active task. All four roles succeeded at and after the recorded cutoffs. Before them, the owner succeeded and each other role received HTTP 403 with code 1003. The SDK uses the explicit instant from Clockify. A new cutoff is a different profile. See [the six offline fixtures](./testkit.md).

The earlier [baseline](../spec/evidence/cassettes/elevation/capabilities-baseline-20261213022250935.json) created a public project but the archive update also changed visibility to private. The compiler uses the most recent project response and excludes those archived entries because project membership was unconfirmed. The later project runs checked both facts.

The [earlier matrix](../spec/evidence/role-access-matrix.json) records named cases in a separate workspace. To reproduce one, use a context with `role`, `plan: "TRIAL"`, `region: "global"`, `tokenType: "apiKey"` and `historical: { profile: "a", case: "entry.update_in_approved_week" }` on `timeEntries.update`. Supplying modern settings or entity state alongside a historical case yields `unknown`.

Some named requests identify a paid feature even on a plan with no recorded permissions.
The [probe](../scripts/live/role-access-probe.mjs) explicitly requests expense approval,
a private project, an hourly rate, a report spanning more than 31 days, a task estimate,
entry writes for another user or a project manager grant in those cases. A documented
denial based on one of these facts includes the named case in `match.recordedCase`.
The action, profile, case and role must match the recording. For example,
`approval.submit_own_expense` on `approvals.submitWithType` needs Pro, including for
the owner. A historical permission result still requires Pro, Trial or Enterprise.

Run `node examples/capabilities.mjs` after building to count covered actions offline. `node scripts/generate-capabilities.mjs` compiles registered observations and `npm run build -w wrapper` checks the generated table. The workspace-only live lane reads the ignored root environment file, checks both pins, takes the live lock, and spaces calls with a shared SDK request pacer. Run `node scripts/live/elevation-capabilities.mjs` for measurements or append `--verify` for a fresh comparison. For the UI-controlled cases run `node scripts/live/elevation-settings.mjs baseline`, `required`, or `locked` under the corresponding settings. Restore the original settings afterwards. Register new captures with `node scripts/live/elevation-evidence.mjs --register`. The original campaign approval continues to cover its original manifest and receipt.

## Visible time entry fields

The [field probe](../scripts/live/elevation-entry-field.mjs) checked one visible workspace field at a time with Kiosk disabled, no task and a nonblank description. The field allowed members to edit it. The controls covered the caller’s own entries without a project and on an active public project. The current workspace response includes `kioskEnabled`. Older recordings omit it. For this variant, confirm that Kiosk is off and that the field policy allows the edit before supplying those facts.

The [text](../spec/evidence/cassettes/elevation/capabilities-entry-field-measure-20261213070151779.json), [number](../spec/evidence/cassettes/elevation/capabilities-entry-field-measure-20261213070846568.json), [link](../spec/evidence/cassettes/elevation/capabilities-entry-field-measure-20261213071643023.json), [single](../spec/evidence/cassettes/elevation/capabilities-entry-field-measure-20261213072049986.json) and [multiple choice](../spec/evidence/cassettes/elevation/capabilities-entry-field-measure-20261213072504402.json) runs found that all four roles could start a timer without a required value. Clockify refused completed entries missing that value. The compiler uses a named refusal or a matched optional-field control with a successful supplied-value readback. An unrelated HTTP 400 with code 501 does not establish this restriction.

```ts
const field = {
    kiosk: false, requiredCustomField: true, fieldTarget: "TIMEENTRY", fieldType: "NUMBER",
} as const;
const current = ws.withContext({ entity: field });
const own = { ...field, subject: "self", locked: false, approved: false, task: false, project: false } as const;
console.log(current.can("timeEntries.create", { entity: { ...own, mode: "manual" } }).status);
console.log(current.can("timeEntries.createForUser", {
    entity: { ...own, customFieldSupplied: true },
}).status);
```

For `timeEntries.create`, use `mode: "timer"` for a start. Retain the original [text-field context](../spec/evidence/cassettes/elevation/testkit-custom-fields-20261213032246937.json) by omitting `fieldTarget` and `fieldType` on this route for text. For public projects use `project: true, visibility: "public", archived: false`. The work and plan APIs derive `task` from the request when given `requiredCustomField`. Their ordinary create operation has no custom value input.

For a supplied value use `timeEntries.createForUser` with the caller's `userId` and `customFields: [{ customFieldId, sourceType: "WORKSPACE", value }]`. Include the actual field type, including `"TXT"`, and `customFieldSupplied` in the capability query. The controls used a string, number, HTTPS link, first choice or both choices in configured order. They establish access for these shapes. The harness checks the saved value with a second request and removes field values and option labels from recordings.

The [checkbox creation](../spec/evidence/cassettes/elevation/capabilities-checkbox-default-20261213072928172.json) returned an optional field with an implicit false default. A [required-field update](../spec/evidence/cassettes/elevation/capabilities-checkbox-default-20261213073015614.json) left no default. Supply `checkboxDefault: null` for this required case. For `fieldType: "CHECKBOX"` on the per-user route also supply `customFieldChecked` when sending a value. Both [true](../spec/evidence/cassettes/elevation/capabilities-entry-field-measure-20261213073118620.json) and [false](../spec/evidence/cassettes/elevation/capabilities-entry-field-measure-unchecked-20261213073214829.json) survived a readback. Omission uses `customFieldSupplied: false` with no `customFieldChecked`.

For a stop with a missing field, call `current.can("timeEntries.updateForUser", { entity: { ...own, running: true } })`. Use the same field facts as for a timer start and omit `mode`. For example, in the [required checkbox case](../spec/evidence/cassettes/elevation/capabilities-entry-field-measure-stop-20261213073428615.json) each stop returned HTTP 400 and the timer was still running. In the [matched optional case](../spec/evidence/cassettes/elevation/capabilities-entry-field-measure-optional-stop-20261213073818206.json) each stop returned HTTP 200 and the same entry ID had an end time. Both cases had no checkbox default. The compiler requires the matching control when the refusal does not identify the missing value unambiguously.

`work.start` returns a warning when the matching stop would be refused. `work.stop` checks the current timer before deciding whether to withhold the write. A saved value, even an unchecked box, puts that timer outside this missing-value case.

Different defaults, project overrides, combinations of required fields, and interactions with locks need their own evidence. Untested combinations return `unknown`.
