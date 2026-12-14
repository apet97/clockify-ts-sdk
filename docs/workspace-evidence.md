# Workspace evidence

An observed result describes one request under recorded conditions. It can answer a narrower question than “may a team manager call this endpoint?” Changing the project, actor, required fields, lock cutoff or requested measure can change the answer. Use [the capability guide](./capabilities.md) when deciding which facts to pass to the SDK.

Start with [coverage and live validation](./capabilities.md#coverage-and-live-validation).
To check a decision, find the action in the [plan table](../spec/evidence/capability-plans.md),
the [role rules](../spec/evidence/capability-roles.json) or the [settings comparisons](../spec/evidence/capability-settings.json).
For the limits of a comparison, see [untested settings](#limits-of-the-settings-comparisons)
and [visibility after a write](#visibility-after-a-write). The [cleanup checks](#checking-cleanup-after-the-settings-campaign)
describe how the runner verifies restoration.

## Find a reproducible case

Run these from a checkout with its development dependencies installed. They use the [ledger](../spec/evidence/live-probe-ledger.json) and the same [compiler](../scripts/generate-capabilities.mjs) as the SDK. They do not read API keys or send requests.

```sh
node scripts/capability-evidence.mjs
node scripts/capability-evidence.mjs projects.create member
node scripts/capability-evidence.mjs timeEntries.updateForUser member
```

The first command counts distinct action, role, settings and entity combinations. The other two return the plan requirement, settings classifications, and observed cases as JSON. Each entry in `cases` contains a `context` you can pass to `canPerform(action, context)`, its observed `status` and a `source` pointing to a zero-based row of a redacted recording. `historical` contains separately addressable cases from the [earlier role matrix](../spec/evidence/role-access-matrix.json). A match in that array cannot establish the current workspace’s permissions.

The SDK 0.11.0 snapshot contains 2,520 decisions across 25 settings profiles for 138 actions,
plus 351 separate historical cases. The 0.12.0 sweep covers 139 of the 175 catalog actions for
all four roles. Of the remaining 36 actions, 29 have a historical case. The other seven lack
a usable role observation. A documented plan exclusion can still apply to them.

The added [webhook filter control](../spec/evidence/cassettes/elevation/capabilities-sweep-reference-addon-20261214005727289.json)
used the same all-zero add-on ID as the live evidence manifest. The owner received an empty
collection and the three other roles received 403. Use `entity: { addonFilter: "zero-id" }`
to replay that exact filter. No installed add-on was involved.

## Inspect a settings comparison

Open the action in the [settings table](../spec/evidence/capability-settings.json). Each pair refers to two
recorded requests. For example, in `actions["projects.create"].irrelevant.forceDescription.member`, take
each `[source, row]` and open `sources[source]` at `rows[row]`. Both indices start at zero. Compare
`run.settings[row.settings]`, the role, the target facts and the request options. A relevant setting
needs one counterexample. An irrelevant setting needs an agreeing pair for each role on the same two
profiles. A conflict or an unconfirmed result can prevent the compiler from ignoring a setting.

The SDK keeps the earliest source for an exact replay. The compiler compares every admitted
request for that case. For example, the [first public project](../spec/evidence/cassettes/elevation/capabilities-measure-20261213022107426.json)
and the [second public project](../spec/evidence/cassettes/elevation/capabilities-verify-20261213022655692.json)
used the same inputs with different lock time zones. Both were already in the 0.11.0 training
ledger. A later run with a different name pattern cannot replace that comparison.

The [sweep](../scripts/live/capability-sweep.mjs) reads the pinned workspace and verifies the expected
settings changes before it creates fixtures. It checks the four credentials against the workspace roster,
serializes requests across roles, checks for existing webhook listeners and reads the settings again
after cleanup. The [module controls](../scripts/live/capability-disabled.mjs) cover actions that require
a target the owner cannot create with a module disabled. They keep the synthetic target IDs in memory
while the setting changes, confirm the new workspace response, then verify restoration before disposal.

### Required fields and duplicate entries

The [duplicate controls](../scripts/live/capability-required-duplicates.mjs) also replay the same
request on a pre-existing entry. All four actors could copy a source missing a field before it
became required. All four received HTTP 400 on the same source after the switch. Each of the
four comparisons changes one requirement, for [projects](../spec/evidence/cassettes/elevation/capabilities-sweep-targets-forceprojects-20261213234615970.json),
[tasks with projects already required](../spec/evidence/cassettes/elevation/capabilities-sweep-targets-forcetasks-20261213234654219.json),
[tags](../spec/evidence/cassettes/elevation/capabilities-sweep-targets-forcetags-20261213234340151.json)
and [descriptions](../spec/evidence/cassettes/elevation/capabilities-sweep-targets-forcedescription-20261213234252937.json).
The original POST detects blank descriptions because the recorder replaces an empty string on a
subsequent read with the same placeholder used for private text.

The expanded runs repeat entry writes with all 64 recorded settings, including controls with
an entry created before the workspace requires [descriptions](../spec/evidence/cassettes/elevation/capabilities-sweep-targets-forcedescription-20261214054656045.json),
[tags](../spec/evidence/cassettes/elevation/capabilities-sweep-targets-forcetags-20261214055000131.json),
[projects](../spec/evidence/cassettes/elevation/capabilities-sweep-targets-forceprojects-20261214055248734.json)
or [tasks](../spec/evidence/cassettes/elevation/capabilities-sweep-targets-forcetasks-20261214055640914.json).
Each run confirms the original settings after restoration. Project remains required on both
sides of the task comparison.

The same harness captured 144 manual entries with combined requirements. Clockify accepted 48,
named a missing field in 84 refusals and returned 12 other errors when the request supplied a task
without its project. The recordings cover [project and description](../spec/evidence/cassettes/elevation/capabilities-fields-project-description-20261214055947593.json),
[project and tag](../spec/evidence/cassettes/elevation/capabilities-fields-project-tag-20261214060242142.json),
[tag and description](../spec/evidence/cassettes/elevation/capabilities-fields-tag-description-20261214060411463.json),
[project, tag and description](../spec/evidence/cassettes/elevation/capabilities-fields-project-tag-description-20261214060325087.json),
[project, task and description](../spec/evidence/cassettes/elevation/capabilities-fields-project-task-description-20261214060028415.json),
[project, task and tag](../spec/evidence/cassettes/elevation/capabilities-fields-project-task-tag-20261214060159047.json)
and [all four requirements](../spec/evidence/cassettes/elevation/capabilities-fields-all-20261214060112316.json).

### Baseline, rates and task billability

The [initial batch](../spec/evidence/cassettes/elevation/capabilities-sweep-baseline-20261213213822215.json)
sent a single day to the weekly report endpoint. All eight responses were HTTP 400. The
[corrected control](../spec/evidence/cassettes/elevation/capabilities-sweep-weekly-control-20261213214753712.json)
used seven days. Only the latter window qualifies as a weekly permission comparison.

The [task rate comparison](../spec/evidence/cassettes/elevation/capabilities-sweep-task-rates-off-20261214010011932.json)
changed two task rate writes. The [cost rate comparison](../spec/evidence/cassettes/elevation/capabilities-sweep-cost-rates-off-20261214011217437.json)
changed the task and project user cost writes and three report operations. Across summary, detailed
and weekly reports the owner received 24 HTTP 400 responses for cost and profit. For each refusal,
both hidden amounts and earnings had to return the expected entries and durations under identical
filters. The identical cost or profit query also had to succeed with cost rates on in the
[control](../spec/evidence/cassettes/elevation/capabilities-sweep-full-baseline-20261214001756817.json).
A missing control leaves the generic validation error inconclusive.

Interrupted batches count toward the request total. They supply no comparisons. For example, the
[first private-default run](../spec/evidence/cassettes/elevation/capabilities-sweep-private-default-20261213232424529.json)
stopped when a synthetic project's cleanup returned HTTP 400. The
[disposal check](../spec/evidence/cassettes/elevation/capabilities-validation-project-restored-20261213233155921.json)
confirmed the archived fixture was empty before removal and both inventories were empty afterwards.
The replacement batch preserves project visibility explicitly during archival.

In the [first task billability run](../spec/evidence/cassettes/elevation/capabilities-sweep-task-billability-20261213235835280.json),
the owner's first list omitted two freshly created entries and both cleanup requests returned 400.
The [nine-user inventory](../spec/evidence/cassettes/elevation/capabilities-validation-pair-inventory-20261214000050965.json)
located both. The [disposal check](../spec/evidence/cassettes/elevation/capabilities-validation-pair-restored-20261214000127234.json)
verified their labels, owner, creation time and intervals before removal and confirmed the empty list.
The sweep now allows two more setup reads for an incomplete pair. It never repeats the bulk write.

During the expanded task billability comparison, a
[template read](../spec/evidence/cassettes/elevation/capabilities-sweep-full-task-billability-20261214012438751.json)
returned HTTP 500 immediately after creation. A [later inventory](../spec/evidence/cassettes/elevation/capabilities-validation-template-inventory-20261214013149129.json)
and [cleanup](../spec/evidence/cassettes/elevation/capabilities-validation-template-restored-20261214013235152.json)
confirmed the empty template, its only project and their removal. In a
[second run](../spec/evidence/cassettes/elevation/capabilities-sweep-full-task-billability-20261214013304091.json)
an owner list returned both entries immediately after the bulk delete returned both IDs.
[All nine users](../spec/evidence/cassettes/elevation/capabilities-validation-pair-inventory-20261214013515235.json)
had zero matching entries on recheck. The harness now waits before reading a new template and
confirms bulk deletion with bounded, read-only checks.

### Expenses, invoicing, time off and scheduling

The [first expanded expense comparison](../spec/evidence/cassettes/elevation/capabilities-sweep-targets-expenses-20261214014829798.json)
ended before the owner read confirmed restoration. After [checking the original settings](../spec/evidence/cassettes/elevation/capabilities-validation-settings-check-20261214020312628.json),
a [fresh inventory](../spec/evidence/cassettes/elevation/capabilities-validation-expense-control-inventory-20261214020418433.json)
identified all nine test expenses and ten categories. The
[cleanup](../spec/evidence/cassettes/elevation/capabilities-validation-expense-control-restored-20261214020447844.json)
verified the records again before removal, checked all nine users for remaining expenses and
confirmed both active and archived category inventories. The interrupted comparison stays excluded.
The [completed comparison](../spec/evidence/cassettes/elevation/capabilities-sweep-targets-expenses-20261214020659164.json)
covers 139 actions across four roles. Disabling expense tracking changed the outcome on 11 actions.
For example, even the owner received HTTP 403 on the expense and category lists.

[Turning off invoicing](../spec/evidence/cassettes/elevation/capabilities-sweep-targets-invoicing-20261214022016698.json)
changed the decision for 15 actions. This includes marking time entries as invoiced. The owner
received 403 on that request at row 517, on the invoice list at 1191 and on the existing
invoice and its payments at 2003 and 2004. A plan that includes invoicing can still have it disabled.

[Disabling time off](../spec/evidence/cassettes/elevation/capabilities-sweep-targets-time-off-20261214050522978.json)
changed 11 actions across policies, leave, balances and holidays. The harness created policies
for a verified empty group, checked reads and updates while the feature was disabled and
[confirmed restoration](../spec/evidence/cassettes/elevation/capabilities-validation-settings-check-20261214052122411.json)
after removing those policies. Holiday changes and deletion lack a matching target with time off
disabled. These probes did not request leave, adjust balances or submit approvals.

The [first scheduling comparison](../spec/evidence/cassettes/elevation/capabilities-sweep-targets-scheduling-20261214052131329.json)
stopped on HTTP 404 with code 501 when listing webhooks immediately after a successful deletion.
The next inventory was empty. The harness removed the draft assignments and projects and
[confirmed the original settings](../spec/evidence/cassettes/elevation/capabilities-validation-settings-check-20261214053119601.json).
The incomplete attempt supplies no training evidence. After that exact cleanup error the harness
now makes one more read. It still requires a complete listing and never repeats the deletion.

The [completed scheduling comparison](../spec/evidence/cassettes/elevation/capabilities-sweep-targets-scheduling-20261214053235720.json)
tested 138 actions with four roles. The UI switch changed `schedulingEnabled` and
`schedulingSettings.enabled` together. Both fields affected the same 11 actions, including
filtered capacity, project schedules and changes to existing drafts. A 403 on the assignment
list prevents verifying that a publication window is empty. The harness left `scheduling.publish`
untested for this switch. It removed the draft targets after re-enabling scheduling and
[checked the original settings](../spec/evidence/cassettes/elevation/capabilities-validation-settings-check-20261214054631367.json).

### Who a team manager can edit

The team manager's [assigned target](../spec/evidence/cassettes/elevation/capabilities-sweep-reference-managed-20261214020604807.json)
and [unassigned target](../spec/evidence/cassettes/elevation/capabilities-sweep-reference-unmanaged-20261214021942758.json)
both yielded HTTP 403 on eight writes with manager edits off. Each run checked the target's managers
before and after the writes. A write to an existing record also needs a creation receipt tying
the record to the same target. For the unassigned target, two complete owner rosters had to show
the same active regular member and both manager lists had to be empty.

With [manager edits enabled](../spec/evidence/cassettes/elevation/capabilities-sweep-manager-edit-20261214023458281.json),
the team manager succeeded on all five time entry writes for the assigned member. The manager
could delete that member's expense but received 403 on expense creation and editing. All eight
writes still returned 403 for the unassigned member. Pass `managedUser` for that manager and
target. A project assignment alone cannot establish the team relationship.

### Member creation permissions and billable status

The first two attempts to compare member project permissions ended before completion. A
[profile read](../spec/evidence/cassettes/elevation/capabilities-sweep-member-projects-off-20261214024724146.json)
did not confirm the new field value. The owner removed the field and checked the inventory.
A [later client deletion](../spec/evidence/cassettes/elevation/capabilities-sweep-member-projects-off-20261214025524981.json)
returned HTTP 400 immediately after a successful archive. The
[inventory](../spec/evidence/cassettes/elevation/capabilities-validation-client-inventory-20261214030203831.json)
and [cleanup](../spec/evidence/cassettes/elevation/capabilities-validation-client-restored-20261214030405984.json)
found the exact archived test client, verified there were no linked projects or invoices and
confirmed removal from both inventories. The harness waits for profile writes and client archives
to propagate and checks the archive response before deleting the client.

The [third attempt](../spec/evidence/cassettes/elevation/capabilities-sweep-member-projects-off-20261214030447839.json)
stopped after the creator's first list omitted a newly created private report. Two
[subsequent reads](../spec/evidence/cassettes/elevation/capabilities-validation-private-report-restored-20261214031207355.json)
confirmed the exact test report and empty recipient lists. Deletion returned 204 and the inventory
was empty afterwards. The runner now waits before checking a private report after a write.
For member creation switches, `--permissions` exercises the core operations and reads across
other modules. Other module writes remain untested for these switches. Validation disallows
the targeted mode.

The completed [project comparison](../spec/evidence/cassettes/elevation/capabilities-sweep-member-projects-off-20261214031244350.json)
and [task comparison](../spec/evidence/cassettes/elevation/capabilities-sweep-member-tasks-off-20261214031741139.json)
each contain 648 measurements on 74 actions. Rows 23, 37, 51 and 65 show the settings returned to the
four different credentials. The owner response describes the controlled setting change.
A different creation policy returned to a caller in that same run supplies an additional replay
context for that caller. It never supplies a second experiment or a comparison between settings.

The [tag comparison](../spec/evidence/cassettes/elevation/capabilities-sweep-member-tags-off-20261214032245349.json)
changed only `tags.create` among the same 74 actions. The member could still fetch the owner's
tag. The corresponding project and client switch changed five actions and the task switch
changed two. The 65 current actions outside these comparisons remain untested on each switch.

The [billable comparison](../spec/evidence/cassettes/elevation/capabilities-sweep-member-billable-off-20261214032900249.json)
tested 132 actions. Two changed for the member. For the initial billable value the compiler
requires the member's nonbillable control, owner readbacks and cleanup, a named refusal,
an empty search afterwards and successful billable requests by the owner and by the member
with [the switch enabled](../spec/evidence/cassettes/elevation/capabilities-sweep-reference-billable-20261214003704051.json).
It checks the later update separately against a successful description edit and the unchanged entry.

### Page visibility, reports and hourly rates

Disabling [member access to reports](../spec/evidence/cassettes/elevation/capabilities-sweep-member-reports-off-20261214040456452.json)
changed the attendance response from 200 to 403. Summary, detailed and weekly reports still returned
the member's and another user's seeded entries with `HIDE_AMOUNT`. Requests for earnings, cost or
profit returned 403 on both sides of this comparison. Listing shared reports still succeeded.
The [member project status switch](../spec/evidence/cassettes/elevation/capabilities-sweep-member-status-off-20261214033822007.json)
changed no permission outcome across the same 132 actions. It did change the response body.
For example, project and task fetches returned a duration for the member in the
[control](../spec/evidence/cassettes/elevation/capabilities-sweep-full-baseline-20261214001756817.json)
and `duration: null` with status hidden. The owner and both managers still received durations.
A supported operation does not imply visibility of every field. Neither comparison tested the
seven operations that need a live webhook target.

With [project information hidden](../spec/evidence/cassettes/elevation/capabilities-sweep-member-project-info-off-20261214041339747.json),
the member received 403 when listing tasks on the owner's public project. Rows 826, 827, 829
and 832 show the list refusal, creation, individual read and edit. Only the list changed across
the 132 actions. The same setting did not prevent project creation.

Hiding [team information](../spec/evidence/cassettes/elevation/capabilities-sweep-member-team-off-20261214043658590.json)
changed three member permissions. Rows 66 and 67 returned 403 for listing and filtering users.
Rows 1166 and 1443 returned 403 when listing groups. Both managers and the owner could still use
all three operations. The other 129 actions in this comparison kept the same permission outcomes.

With [hourly rates and amounts visible to members](../spec/evidence/cassettes/elevation/capabilities-sweep-member-rates-on-20261214044552030.json),
all four roles received the seeded minute on all 36 earnings, cost and profit requests per role.
The member and both managers had received 403 for those requests in the
[control](../spec/evidence/cassettes/elevation/capabilities-sweep-full-baseline-20261214001756817.json).
These requests establish access to the report. They do not check nonzero financial totals.
The switch also allowed all three roles to create a private shared report. On the member's own
report, creation, update and deletion succeeded at rows 1612, 1614 and 1616. The earlier refusals
for update and deletion involved a report created by the owner, so those are different targets.
The [workspace settings guide](https://clockify.me/help/getting-started/workspace-settings)
describes the visibility control and the [sharing guide](https://clockify.me/help/reports/sharing-reports)
explains how creator permissions affect access.

Row 1246 of the rate visibility comparison returned 404 on a member read immediately after
the owner created the expense. It cannot establish a permission. In the
[fresh control](../spec/evidence/cassettes/elevation/capabilities-sweep-rates-expenses-20261214045438427.json),
the owner first confirmed each expense by ID. The member's read then returned 200 at row 62.
The control used new expenses for all four roles and tested each actor's read once.

Two more controls granted rate visibility to one manager at a time. The
[team manager](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-rates-team-proof-20261214050250467.json)
and [project manager](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-rates-project-proof-20261214050409536.json)
each received a different rate setting from the owner when the grant applied to them. The
[replay](../scripts/live/capability-validation.test.mjs) uses each actor's own read. It checks
74 predictions per run, including requests for the owner's time. These two runs are separate
from both training and the five multi-setting profiles.

### Default project visibility and manager creation grants

With a [public default](../spec/evidence/cassettes/elevation/capabilities-sweep-visibility-default-20261214045730389.json)
and a [private default](../spec/evidence/cassettes/elevation/capabilities-sweep-visibility-private-20261214045839327.json),
the four roles could create projects both by name alone and with explicit private visibility.
Compare rows 51 and 55 for the member. Both returned 201 in each run. The name-only request
followed the workspace default, while `isPublic: false` always produced a private project.
Pass `entity.usesProjectDefault: true` for the former and `entity.visibility: "private"` for the
latter. A permission match alone does not determine the resulting visibility.

The team manager's creation switches also affect related operations. With the member switch
already off, changing the [project and client switch](../spec/evidence/cassettes/elevation/capabilities-sweep-team-projects-off-20261214045958237.json)
changed the team manager's client read, project template update and three creation requests.
Changing the [task switch](../spec/evidence/cassettes/elevation/capabilities-sweep-team-tasks-off-20261214050108837.json)
changed both task creation and editing. The owner saw the same policy on either side. The
team manager's own response changed from `EVERYONE` to `ADMINS` in the affected field.

### Force timer and duration formats

The [Force timer comparison](../spec/evidence/cassettes/elevation/capabilities-sweep-targets-timer-mode-20261214070656640.json)
seeded completed entries before changing the mode. Reads and copies reused their source.
Writes used separately verified twins with the same links and interval. Rows 949–980
include two start probes for each role and a stop after each accepted start. The
[recorder](../scripts/live/capability-timer-mode.mjs) measured the interval from the
requested start to its local request check. The four current-second inputs were 106–200 ms
old. The four earlier inputs were 65,598–65,691 ms old. The compiler checks this metadata
against the request and the start of the run. The interval includes no measurement of server
clock skew. The run restored `DEFAULT`, removed its fixtures and checked for running timers.

The duration control has three positions. [Full](../spec/evidence/cassettes/elevation/capabilities-sweep-full-baseline-20261214001756817.json)
and [Decimal](../spec/evidence/cassettes/elevation/capabilities-sweep-decimal-duration-core-20261214075442982.json)
keep `trackTimeDownToSecond` on. Only Decimal enables `decimalFormat`.
[Compact](../spec/evidence/cassettes/elevation/capabilities-sweep-compact-duration-core-20261214073807902.json)
turns both off. The compiler compares each alternative with Full. It checks the same
requested interval and the running entry immediately before PATCH. The Compact response
saved two minutes for 65- or 66-second requests. A 200 with that altered end can establish
a [difference](./capabilities.md#timer-duration), never a permission grant.

### Kiosk

A [member stop with Kiosk enabled](../spec/evidence/cassettes/elevation/capabilities-sweep-kiosk-on-core-20261214091329148.json)
returned 404 at row 701, despite one matching timer in the preceding list. Cleanup succeeded.
The 404 supplies no grant or refusal. A [fresh comparison](../spec/evidence/cassettes/elevation/capabilities-sweep-kiosk-on-timers-20261214092345526.json)
allowed more time after each start. All 16 stops including that projectless, tagged
case returned 200 for the expected entry and interval.

In the [first Kiosk scheduling batch](../spec/evidence/cassettes/elevation/capabilities-sweep-kiosk-on-domains-20261214091821609.json),
a new draft was absent on the owner's first read. A
[second inventory](../spec/evidence/cassettes/elevation/capabilities-validation-assignment-check-20261214092219454.json)
found the one expected draft and project. The owner
[removed the draft and archived its project](../spec/evidence/cassettes/elevation/capabilities-validation-assignment-restored-20261214092247828.json).
The archive PUT omitted `billable`. It returned false for the previously billable
project. After a [fresh project check](../spec/evidence/cassettes/elevation/capabilities-validation-assignment-final-20261214092325927.json),
the owner deleted the project and confirmed the draft window and project inventories
were empty. Only a complete list missing exactly the newly created or copied draft can
trigger another setup read.

In the [second batch](../spec/evidence/cassettes/elevation/capabilities-sweep-kiosk-on-domains-20261214092448714.json),
a temporary holiday was absent on the first owner list. Cleanup removed the empty group.
A [fresh list](../spec/evidence/cassettes/elevation/capabilities-validation-holiday-inventory-20261214092755301.json)
confirmed the synthetic name, creation time, future date, empty assignment lists and
disabled time creation. The owner [removed the holiday](../spec/evidence/cassettes/elevation/capabilities-validation-holiday-restored-20261214092808941.json)
and verified the empty list.

In the [third batch](../spec/evidence/cassettes/elevation/capabilities-sweep-kiosk-on-domains-20261214092854954.json),
deleting an unsent draft returned 200. The immediate list did not confirm zero drafts.
The [next inventory](../spec/evidence/cassettes/elevation/capabilities-validation-empty-draft-inventory-20261214093110442.json)
confirmed zero invoices for the synthetic client. After rechecking the two records,
their creation times and the empty project, the owner [archived and deleted them](../spec/evidence/cassettes/elevation/capabilities-validation-empty-draft-clean-20261214093328707.json).
Both active and archived lists were empty for each name. The sweep now waits 1.5 seconds
before checking the invoice list. The [finance run](../spec/evidence/cassettes/elevation/capabilities-sweep-kiosk-on-finance-20261214093400522.json)
completed with 124 probes across 27 operations.

### Calendar and report rounding

In a [separate calendar run](../spec/evidence/cassettes/elevation/capabilities-sweep-kiosk-on-administration-20261214093529490.json)
the list still contained one empty group after a successful deletion. The
[fresh lists](../spec/evidence/cassettes/elevation/capabilities-validation-group-absence-20261214093731990.json)
for the exact name and the entire run prefix both returned zero groups. The sweep
now waits before checking group writes. All interrupted batches remain outside training.

The [first round-up run](../spec/evidence/cassettes/elevation/capabilities-sweep-round-up-core-20261214082906271.json)
stopped on a member's tag read with HTTP 500. The owner deleted the new tag.
The [second](../spec/evidence/cassettes/elevation/capabilities-sweep-round-up-core-20261214083034995.json)
returned 400 on cleanup of a stopped timer with no description.
[Name](../spec/evidence/cassettes/elevation/capabilities-validation-round-up-inventory-20261214083328000.json),
[interval](../spec/evidence/cassettes/elevation/capabilities-validation-round-window-20261214083409535.json)
and [wider time window](../spec/evidence/cassettes/elevation/capabilities-validation-round-expanded-20261214083438275.json)
checks found no match across nine users at the time. The
[final inventory](../spec/evidence/cassettes/elevation/capabilities-validation-restored-records-20261214182646705.json)
later detected a blank entry at precisely the start in row 568. A
[search across the surrounding days](../spec/evidence/cassettes/elevation/capabilities-validation-blank-source-inventory-20261214182759576.json)
found one candidate. The [owner](../spec/evidence/cassettes/elevation/capabilities-validation-round-up-final-20261214182925388.json)
confirmed the specific team manager with a fresh identity entry. Both the
list and the individual entry matched the original start, end, 65-second
duration and billing flag. The ID's creation second matched the timer POST.
There were no remaining links to the deleted project, task or tag. The owner
deleted the entry and verified that the search was empty. This is why the
inventory checks blank descriptions against exact start times over several
days, including after a previously empty search.

In the [third run](../spec/evidence/cassettes/elevation/capabilities-sweep-round-up-core-20261214083501755.json),
a successful timer POST was followed by an empty list and a 400 on owner cleanup. A
[fresh check](../spec/evidence/cassettes/elevation/capabilities-validation-round-member-20261214083906798.json)
found exactly one running entry. After confirming the member, synthetic description,
creation time and start, the owner deleted it and confirmed both searches were empty.
The runner now waits after timer stops and allows up to two more reads of the same
empty in-progress list after starting a timer. It cannot stop a different timer.

In the [fourth run](../spec/evidence/cassettes/elevation/capabilities-sweep-round-up-core-20261214084419020.json),
the owner received HTTP 500 while updating memberships on a new project. The owner
archived and deleted the project, removed the empty group and checked the group list.
A [fifth run](../spec/evidence/cassettes/elevation/capabilities-sweep-round-up-core-20261214084858367.json)
received 201 when creating a project and then 400 and 404 on owner GETs. The project
[appeared in inventory](../spec/evidence/cassettes/elevation/capabilities-validation-round-project-check-20261214085411413.json)
later. The owner checked creation time, name, rates, membership and the empty task list,
[removed the fixture](../spec/evidence/cassettes/elevation/capabilities-validation-round-project-remove-20261214085429659.json)
and confirmed both inventories were empty. The first lookup of a newly created project now
allows up to two more owner reads after 404 or 400/501. All five incomplete runs remain
outside the compiler.

### Compact and Decimal duration checks

The [first Compact duration run](../spec/evidence/cassettes/elevation/capabilities-sweep-compact-duration-20261214071439097.json)
stopped after a temporary project DELETE returned 200 but the archived search still listed
that project. [Fresh searches](../spec/evidence/cassettes/elevation/capabilities-validation-compact-project-recheck-20261214072248933.json)
found neither an active nor an archived match. Template cleanup can recheck a complete page
containing just the same archived project ID, workspace and name after deletion. A different
target or a second nonempty response still stops the run. No permission comparisons use the
interrupted recording.

The [second Compact run](../spec/evidence/cassettes/elevation/capabilities-sweep-compact-duration-20261214072344371.json)
received 404 on cleanup immediately after a successful tag creation. The
[owner readback and cleanup](../spec/evidence/cassettes/elevation/capabilities-validation-compact-tag-restored-20261214072753916.json)
confirmed the original tag, deleted it and checked active and archived inventories.
The owner now reads back newly created tags before cleanup. A 404 on this confirmation
allows one more read. A changed tag stops cleanup without deleting the renamed target.

The [third Compact run](../spec/evidence/cassettes/elevation/capabilities-sweep-compact-duration-20261214072858001.json)
received HTTP 400 with code 501 on an owner's read immediately after creating an expense.
The owner deleted the expense and archived and deleted its category. The setup read can
now retry code 501 with HTTP 400 or 404 after 0.5 and 1.5 seconds. The measured request
and the write still run once. Each subsequent training batch checks the workspace and
every caller independently. None of these three interrupted runs supplies observations.

The [first separate domain batch](../spec/evidence/cassettes/elevation/capabilities-sweep-compact-duration-domains-20261214074243736.json)
ended after identity verification and cleanup. The runner did not pass the workspace read
to the dispatcher. The corrected runner supplies the request for each role. The incomplete
attempt contributes no comparisons.

The [Decimal comparison](../spec/evidence/cassettes/elevation/capabilities-sweep-decimal-duration-domains-20261214075912712.json)
missed one member delete. A draft read after a successful zero-price line POST showed no
lines. The [new draft controls](../spec/evidence/cassettes/elevation/capabilities-sweep-decimal-duration-drafts-20261214080610180.json)
checked all four roles on fresh unsent drafts. Only an owner setup read may repeat after
a confirmed line creation and an empty item list. The line's positive order and zero price
must be confirmed before deletion.
An [interrupted webhook control](../spec/evidence/cassettes/elevation/capabilities-sweep-decimal-duration-extras-20261214080236205.json)
received no reply on the first status GET. The owner deleted the temporary registration
and checked the empty inventory. This GET now allows up to 180 seconds for a response.

### Timesheet and page access

The [first Timesheet run](../spec/evidence/cassettes/elevation/capabilities-sweep-timesheet-on-20261214060555723.json)
received a successful response clearing a project template, followed by two reads that still
showed a template. Fixture setup now allows one additional owner read after confirming the same
project. It stops before any membership change if the flag is still set. The [second run](../spec/evidence/cassettes/elevation/capabilities-sweep-timesheet-on-20261214061029304.json)
lost the response to an update and one cleanup request. The [inventory](../spec/evidence/cassettes/elevation/capabilities-validation-timesheet-inventory-20261214061748074.json)
found one entry across nine users. [Cleanup](../spec/evidence/cassettes/elevation/capabilities-validation-timesheet-restored-20261214061820627.json)
confirmed the synthetic entry, removed it and confirmed an empty search. Neither run supplies
permission observations.

The [completed Timesheet run](../spec/evidence/cassettes/elevation/capabilities-sweep-timesheet-on-20261214061842088.json)
and the [project requirement by itself](../spec/evidence/cassettes/elevation/capabilities-sweep-wide-project-required-20261214062822571.json)
isolate the Timesheet switch. Row 341 in the first recording gave no verified reason for a
400. The [fresh bulk replacement](../spec/evidence/cassettes/elevation/capabilities-sweep-timesheet-project-edit-20261214070600822.json)
confirmed the target before both requests. The owner received 200 with the project and a
named required-field refusal without it. The evidence supports ignoring the Timesheet switch
for that action while still checking the project requirement.

With [public projects visible and the dashboard disabled](../spec/evidence/cassettes/elevation/capabilities-sweep-wide-members-dashboard-20261214065611929.json),
the [PUT](../spec/evidence/cassettes/elevation/capabilities-sweep-wide-members-dashboard-20261214065611929.json#L1191-L1194)
returned the new category name. The archive response showed the earlier name with
`archived: true` and the owner's immediate deletion returned 400 at row 1191. Cleanup received
204. The [separate comparison](../spec/evidence/cassettes/elevation/capabilities-sweep-dashboard-categories-20261214070505055.json)
used fresh categories and paused after the archive response confirmed the flag. The owner
received 204 and all three other roles received 403. The original 400 remains inconclusive.

In the [interrupted team-information comparison](../spec/evidence/cassettes/elevation/capabilities-sweep-member-team-off-20261214042306841.json),
two owner reads returned 400 just after a successful invoice creation. A
[later read](../spec/evidence/cassettes/elevation/capabilities-validation-stale-draft-check-20261214042913426.json)
found the empty unsent draft. [Cleanup](../spec/evidence/cassettes/elevation/capabilities-validation-stale-draft-restored-20261214042953513.json)
confirmed the owner, number, issue and due dates, zero balance and empty payment list before
deletion. The invoice and both client inventories had no remaining matches. Only the owner's
first setup read of a freshly created draft can be retried. A failed confirmation preserves
the draft and its client. The interrupted comparison supplies no permission evidence.

The [first report-access run](../spec/evidence/cassettes/elevation/capabilities-sweep-member-reports-off-20261214034751591.json)
stopped on HTTP 400 when creating an entry with a fresh task and tag. The tag still appeared
in the inventory after a 200 delete response. The [owner check](../spec/evidence/cassettes/elevation/capabilities-validation-reports-tag-restored-20261214035341242.json)
verified the exact test tag and its creation time, removed it and checked both active and archived
inventories. The harness now pauses after creating tags. The interrupted attempt contributes no
permission evidence.

The [next attempt](../spec/evidence/cassettes/elevation/capabilities-sweep-member-team-off-20261214043038309.json)
stopped after the expense category archive returned 200 and the following cleanup returned 400.
After confirming the exact archived category and an empty expense inventory, the
[owner cleanup](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-clean-category-20261214043640976.json)
returned 204. No matching categories remained in either inventory. The runner now pauses
after a successful archive before testing deletion.

### Project, timer and custom field controls

The [first expanded run](../spec/evidence/cassettes/elevation/capabilities-sweep-full-baseline-20261214001659088.json)
stopped when the owner received HTTP 404 deleting a freshly created member entry. A
[scoped search](../spec/evidence/cassettes/elevation/capabilities-validation-identity-inventory-20261214001717388.json)
located just that entry. The [cleanup](../spec/evidence/cassettes/elevation/capabilities-validation-identity-restored-20261214001738641.json)
verified the test marker and interval, removed the entry and confirmed an empty result. The sweep
now requires an owner read of each identity entry before deletion.

Two owner reads returned HTTP 400 immediately after a [new public project](../spec/evidence/cassettes/elevation/capabilities-sweep-reference-entities-20261214002934832.json)
was created. The [inventory](../spec/evidence/cassettes/elevation/capabilities-validation-entities-inventory-20261214003022892.json)
found the empty project. The [archive receipt](../spec/evidence/cassettes/elevation/capabilities-validation-entities-restored-20261214003042020.json)
shows that the billable flag changed from true to false on the archive PUT that omitted it.
The [cleanup check](../spec/evidence/cassettes/elevation/capabilities-validation-entities-removed-20261214003102352.json)
verified the returned state and empty task list before deletion. Setup now allows limited additional
reads of the same ID. It never retries an actor measurement.

The [project timer control](../spec/evidence/cassettes/elevation/capabilities-sweep-reference-entries-20261214003318425.json)
stopped when a project still reported time after entry cleanup. Its task, tag and project
inventories were clear. The [next attempt](../spec/evidence/cassettes/elevation/capabilities-sweep-reference-entries-20261214003500496.json)
received HTTP 400 adding a task to a new project. The [owner check](../spec/evidence/cassettes/elevation/capabilities-validation-identify-restored-20261214003523307.json)
confirmed zero duration and an empty task list, then archived and removed the project.
The [completed run](../spec/evidence/cassettes/elevation/capabilities-sweep-reference-entries-20261214003541452.json)
checked the workspace again after all fixtures were gone.

An [interrupted field control](../spec/evidence/cassettes/elevation/capabilities-sweep-reference-field-number-20261214003925224.json)
returned HTTP 400 on the first owner read and cleanup of a newly started timer.
The [timer receipt](../spec/evidence/cassettes/elevation/capabilities-validation-number-timer-restored-20261214004320858.json)
confirms the matching entry, deletion and empty running and completed searches.
The [field receipt](../spec/evidence/cassettes/elevation/capabilities-validation-number-field-restored-20261214004333945.json)
confirms removal of the number field. On the [next run](../spec/evidence/cassettes/elevation/capabilities-sweep-reference-field-number-20261214004402854.json)
the archived test project needed [separate cleanup](../spec/evidence/cassettes/elevation/capabilities-validation-number-project-removed-20261214004535368.json).
Sweeps now pause after creating projects or entries and after archiving projects. Only the first
owner read of a fresh timer may retry before the actor's stop request.

One [single-choice control](../spec/evidence/cassettes/elevation/capabilities-sweep-reference-field-single-20261214004940392.json)
returned the same timer on a list immediately after its DELETE returned HTTP 204. A later
[owner read](../spec/evidence/cassettes/elevation/capabilities-validation-single-field-restored-20261214005024980.json)
found no running timer and confirmed field removal. The [checkbox control](../spec/evidence/cassettes/elevation/capabilities-sweep-reference-field-checkbox-20261214005442032.json)
needed [separate removal of one completed entry](../spec/evidence/cassettes/elevation/capabilities-validation-checkbox-restored-20261214005702920.json).
Field controls now read each accepted entry as the owner before deletion and check a stale
inventory again only if it still contains the same fixture.

## Workspace settings recorded

The [expanded baseline](../spec/evidence/cassettes/elevation/capabilities-sweep-reference-start-20261214001644316.json)
captures 64 of the 69 top-level fields returned in this workspace. The
[recorder](../scripts/live/capability-workspace.mjs) omits the company address, custom labels and
the three free-text label fields. It also omits nested lists of user IDs, break project and task IDs
and audit start dates. These values are outside the comparison table. The recorder keeps typed
switches, durations, days and allowlisted choices. Unexpected values prevent a sweep from starting.

The `additional` array in the [settings table](../spec/evidence/capability-settings.json) lists the
46 comparison paths absent from earlier receipts. A controlled pair must record the same paths on
both sides. The [reference probes](../scripts/live/capability-reference.mjs) measure additional
entity and payload variants at the wider baseline. They use fresh targets or verified readbacks
and stay separate from held-out runs.

### Wider comparisons

For a duration, rounding, default billability or Kiosk comparison, the
[sweep runner](../scripts/live/capability-sweep.mjs) can record three independent training
batches. Give each label its matching suffix and pass one of `--train-core`,
`--train-domains` or `--train-extras`. The first covers the directory, reports, time
entries, projects, tasks, clients and tags. The second covers finance, time off, calendars,
scheduling and templates. The last covers custom fields, profile attributes and webhooks.
For shorter runs, split `--train-domains` into `--train-finance` (expenses, receipts and
invoices) and `--train-administration` (groups, time off, calendars, shared reports,
templates and scheduling). Each checks its own inventories. Retry just the interrupted
batch with the same label and settings.
The last batch can be split into `--train-fields` and `--train-hooks` when the status
service is slow. Pass `--quick-relay` only with `--train-extras` or `--train-hooks`.
A draft-only repeat uses `--train-drafts` for the four roles. With `--train-timers`,
the four roles start and stop timers that omit a project, task, tag or description.
Use fresh targets for each control. The runner never retries a measured stop on the
same timer.
Each batch repeats the identity, settings and listener checks. Validation rejects these flags.
Only completed recordings are eligible for comparison.

With Kiosk enabled, all 139 actions that have current observations had agreeing
four-role comparisons against the [baseline](../spec/evidence/cassettes/elevation/capabilities-sweep-full-baseline-20261214001756817.json).
The [core](../spec/evidence/cassettes/elevation/capabilities-sweep-kiosk-on-core-20261214091329148.json),
[finance](../spec/evidence/cassettes/elevation/capabilities-sweep-kiosk-on-finance-20261214093400522.json),
[administration](../spec/evidence/cassettes/elevation/capabilities-sweep-kiosk-on-administration-20261214093750193.json),
[field](../spec/evidence/cassettes/elevation/capabilities-sweep-kiosk-on-fields-20261214094030193.json)
and [webhook](../spec/evidence/cassettes/elevation/capabilities-sweep-kiosk-on-hooks-20261214094156693.json)
runs support ignoring `settings.kioskEnabled` for those actions. A recorded entry
variant can still require the original Kiosk state in its entity facts. A conflict
between the two inputs blocks the lookup.

Disabling default project billability left 127 actions unchanged, including
the [core project controls](../spec/evidence/cassettes/elevation/capabilities-sweep-default-billability-off-core-20261214090310707.json).
The [scheduling](../spec/evidence/cassettes/elevation/capabilities-sweep-default-billability-off-domains-20261214090806242.json)
and [project field](../spec/evidence/cassettes/elevation/capabilities-sweep-default-billability-off-fields-20261214091130893.json)
runs used new projects that inherited `billable: false`. The
[baseline](../spec/evidence/cassettes/elevation/capabilities-sweep-full-baseline-20261214001756817.json)
projects were billable. Although all four roles ran, the targets differed for three
project field actions, `scheduling.listOnProject` and `scheduling.createRecurring`.
These five and seven webhook operations remain untested for that switch.

### Plan and role sources

The [plan review](../spec/evidence/capability-plans.md) lists the feature minimums in the [plan table](../spec/evidence/capability-plans.json). Start with the action, follow its
features to the first tier in `introduced`, then find each source ID in `sources`. A documented minimum
can exclude a request even when there is no role observation. A plan that meets the minimum still needs
matching permission evidence.

The [role rules](../spec/evidence/capability-roles.json) cover a single effective role. Clockify
[applies the app's permission model to API keys](https://clockify.me/help/getting-started/clockify-api-overview).
The compiler requires a concrete 403 for every role limit. A successful request anywhere in
the registered training captures or the role matrix rejects a contradictory rule. For creation,
the two requests must also match on inputs and settings while the team manager's switch differs.
Each held-out role prediction made without target facts is checked on the live targets as well.
For [adding](https://clockify.me/help/track-time-and-expenses/add-time-for-others) or
[editing](https://clockify.me/help/track-time-and-expenses/editing-time-entries) another
user's time, the compiler checks each refusal against the target relationship. The same
role's own entry is a separate question. Validation includes the other-user lookup
without entry details as well as explicit descriptions and the project manager's
billable edit setting.

The [template guide](https://clockify.me/help/projects/project-templates) alone would exclude
ordinary members. In the [template comparison](../spec/evidence/cassettes/elevation/capabilities-crud-templates-20261213053048123.json)
the member set and cleared a template on the owner's project. The owner verified both states.
For expenses, an [ordinary member's own expense](../spec/evidence/cassettes/elevation/capabilities-sweep-full-baseline-20261214001756817.json)
could be deleted in the measured case even though creation and editing returned 403.
These actions have no unconditional role limit.

## Earlier comparisons and cleanup

The ten SDK 0.11.0 comparison runs below checked 556 predictions using fresh records and reads. All matched. The runs are excluded from the compiled table.

| What was compared | Predictions |
| --- | ---: |
| [Public project reads](../spec/evidence/cassettes/elevation/capabilities-validation-access-public-entry-20261213085718980.json) and [other-user reads](../spec/evidence/cassettes/elevation/capabilities-validation-access-20261213085816278.json) | 64 |
| [Workspace operations](../spec/evidence/cassettes/elevation/capabilities-validation-access-20261213085916640.json) | 148 |
| [Report access](../spec/evidence/cassettes/elevation/reports-measures-subjects-verify-20261213090156438.json) | 60 |
| [Policy and approval reads](../spec/evidence/cassettes/elevation/capabilities-validation-counterparts-20261213090328873.json) and [receipts](../spec/evidence/cassettes/elevation/capabilities-validation-receipt-20261213090410940.json) | 16 |
| [Project timers and logs](../spec/evidence/cassettes/elevation/capabilities-validation-project-timers-20261213090430908.json) | 40 |
| Change history with [single](../spec/evidence/cassettes/elevation/capabilities-validation-changes-20261213090712466.json) and [repeated](../spec/evidence/cassettes/elevation/capabilities-validation-changes-combined-20261213091027180.json) type filters | 216 |
| [Initially billable entries](../spec/evidence/cassettes/elevation/capabilities-validation-billable-from-true-20261213091401505.json) | 12 |

Through this snapshot, 261 recordings contain 11,200 requests. The expansion after SDK 0.10.0 accounts for 226 recordings and 10,313 requests. Three webhook status reads ended without a response. They count as attempts and provide no permission evidence.

The [final inventory](../spec/evidence/cassettes/elevation/capabilities-validation-restored-20261213091450912.json) checked the recorded workspace settings and currencies, searched 11 collections for remaining fixtures and found no active webhook. The [record checks](../spec/evidence/cassettes/elevation/capabilities-validation-restored-records-20261213091509378.json) scanned entries for eight users, templates, draft assignments in the test window, expenses and invoices. They found no matching fixtures. Neither inventory stored the contents of the records it searched.

## Limits of the settings comparisons

The [settings summary](./capabilities.md#settings-comparisons) distinguishes switches measured
for some actions from those without any controlled pair. An untested path must match the
recorded value, even when its name suggests that it affects only presentation.

- Audit settings require [Enterprise](https://clockify.me/help/administration/audit-log).
  The trial could not supply the enabled side of those comparisons.
- The campaign left account security, kiosk authentication and automatic sign-in, location,
  screenshot and photo capture settings unchanged. They can change how staff sign in or
  what personal information the workspace collects.
- The [initial approval inventory](../spec/evidence/cassettes/elevation/capabilities-validation-approval-inventory-20261214002753263.json)
  contained three pending requests and one approved request. The probes measured approval
  reads and entries in an approved period. They left the existing workflow in place because
  restoring a switch does not establish that those submitted requests would be restored.
- The targeted runs did not vary every display preference, scheduling or approval option,
  working calendar, break policy or kiosk option. Some controls have coupled settings or
  prerequisites. A change to the parent module does not establish independence of the
  nested choices.
- A switch tested only on a subset of operations supplies no comparison for the remaining
  operations. For example, the member page permissions did not test the seven webhook
  operations that require a live target. A role rule can still establish a documented
  restriction with a corroborating refusal.

These 40 paths have no controlled comparison for any action.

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

The figures in [live validation](./capabilities.md#coverage-and-live-validation)
come from completed comparisons. The notes below document attempts that stopped,
their cleanup and what the next run checked. Use the [timing experiments](#timing-experiments)
for measured intervals. The order of calls alone cannot establish latency.

### Profile A

The first [profile A entry check](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-a-entries-20261214102219905.json)
stopped after a timer deletion. At zero-based rows 493–494 the project total was zero
while its task still showed 67 seconds. Rows 496–502 confirmed no remaining entries
or running timers, then both totals returned zero. Cleanup removed the task, tag and
project and confirmed their absence. The runner now waits two seconds between
these sets of timer checks. It still requires both totals to reach zero and repeats
the full interrupted section with fresh records.

On the [next attempt](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-a-entries-20261214102629196.json),
rows 237–239 show two individual cleanup deletions returning 204, followed by a list
that still included the pair. A [new inventory](../spec/evidence/cassettes/elevation/capabilities-validation-batch-inventory-20261214102824534.json)
found no matching entries across nine users. After acknowledged cleanup the harness
now allows up to three additional reads of the same pair. A different ID, an
incomplete page or a nonempty final list still fails the check. The harness does
not repeat a deletion.

The [billable entry check](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-a-entries-20261214102927930.json)
also retained the just-deleted entry on its first list. The [follow-up scan](../spec/evidence/cassettes/elevation/capabilities-validation-billable-inventory-20261214103038906.json)
confirmed absence across the same nine users. A delayed billable entry must still
match the original ID, user, timestamp, description and projectless state for the
harness to wait and check again.

In the [timer setup](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-a-entries-20261214103200666.json),
the initial GET for a new task returned 400 with code 501. The same ID was readable
during cleanup. Only the first owner GET for a new timer project, task or tag may
repeat on 400 or 404 with code 501. The held-out runner also gives new entries
400 ms more time before a dependent operation. These pauses are test pacing. The
separate timing runs below exclude them.

The first [duplicate comparison](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-a-duplicates-20261214103856001.json)
could not confirm a copy in its list. All 16 issued entry IDs have a 204 deletion.
An [inventory](../spec/evidence/cassettes/elevation/capabilities-validation-duplicate-project-scan-20261214104006748.json)
still showed the synthetic project. A [recovery check](../spec/evidence/cassettes/elevation/capabilities-validation-duplicate-project-restored-20261214104059480.json)
confirmed the project and description filters were empty for all nine users before
deleting that project. The [repeat](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-a-duplicates-20261214104246501.json)
verified all 12 duplicate predictions. The inventory can wait for the returned
copy to appear or a confirmed deletion to disappear. The source must remain
visible and unchanged until the runner deletes it. Other IDs or partial pages
stop the check.

The [link field setup](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-a-field-link-20261214104928138.json)
received 400 with code 501 deleting a temporary identity entry. The [cleanup](../spec/evidence/cassettes/elevation/capabilities-validation-link-identity-reconcile-20261214105157762.json)
verified that owner's exact entry, removed it and confirmed the empty result.
On the [next attempt](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-a-field-link-20261214105233202.json)
the team manager stopped a timer at row 364. The immediate owner read at row 365
still had a null end. The runner removed the entry and field. Later runs wait
longer before deleting identity entries and before the single read after a
successful field stop. A stale read does not count as confirmation.

The [single-select comparison](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-a-field-single-20261214105844549.json)
returned a deleted timer to its team manager at row 178, after the owner's
empty result at row 177. The check can re-read the caller's complete list only
while the sole timer still has the deleted ID, user and description. A different
timer halts the run. Cleanup never repeats the deletion.

The [multi-select run](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-a-field-multiple-20261214110407461.json)
removed all 28 entries but received 400 with code 501 deleting an archived project.
The [inventory](../spec/evidence/cassettes/elevation/capabilities-validation-field-project-scan-20261214110606634.json)
found one archived project with the exact run name. A [separate cleanup](../spec/evidence/cassettes/elevation/capabilities-validation-field-project-restored-20261214110628052.json)
confirmed empty project and description searches for all nine users, no remaining
tasks, and the matching project and rates before removal. Both active and archived
lists were empty afterwards. The field checks now wait longer after archiving.

### Profile B

On [profile B](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-b-fields-20261214112900750.json),
the last field list at row 195 retained the field from row 191 despite the 204 at
row 194. A [new inventory](../spec/evidence/cassettes/elevation/capabilities-validation-field-inventory-20261214113044996.json)
found no visible or inactive field with the run prefix. The runner waits after
owner cleanup before checking the list. The original interruption remains in the ledger.

On the [linked entry run](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-b-entities-20261214114236058.json),
a team manager created a one-minute entry at row 37. The owner received 400 with
code 501 on deletion. Removing the parent project left the entry in place.
The [initial roster check](../spec/evidence/cassettes/elevation/capabilities-validation-b-entities-entry-reconcile-20261214114459646.json)
found two team managers. A [targeted search](../spec/evidence/cassettes/elevation/capabilities-validation-b-entities-entry-reconcile-20261214114514140.json)
verified the unique marker, author and time interval, removed the entry and found
no matching entries for either manager. The runner now waits longer before the
owner removes linked entries.

In the [next entity run](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-b-entities-20261214114554526.json)
the owner created a tag at row 471. The archive and cleanup requests failed
with 400 and 404 respectively. A [fresh inventory](../spec/evidence/cassettes/elevation/capabilities-validation-b-entity-tag-restored-20261214114936267.json)
found the active tag. The owner verified the exact record, removed it and confirmed
empty active and archived searches. The runner now allows 2.5 seconds between
creating a tag for this comparison and requesting the archive.

The [blank entry comparison](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-b-entries-20261214115402150.json)
created a one-minute member entry with no description. Cleanup returned 400
at row 90. The [exact window](../spec/evidence/cassettes/elevation/capabilities-validation-b-empty-description-inventory-20261214115559882.json)
and [five-minute search](../spec/evidence/cassettes/elevation/capabilities-validation-b-empty-description-window-20261214115618717.json)
did not locate the entry. A [three-day search](../spec/evidence/cassettes/elevation/capabilities-validation-b-empty-description-day-20261214115701932.json)
found it. The [recovery](../spec/evidence/cassettes/elevation/capabilities-validation-b-empty-description-restored-20261214115733511.json)
checked the role, creation second, interval and record state before deleting the
unique match. It confirmed the deletion across all nine users. The recorder
redacts description strings. These inventories establish neither a visibility
delay nor the cause of the difference between the searches. The runner now
waits longer after manual entry creation, especially for blank controls.

A [second blank entry](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-b-entries-20261214115825527.json)
had both a task and a tag. The 400 recurred after a 2.5-second delay. A
[broad inventory](../spec/evidence/cassettes/elevation/capabilities-validation-b-blank-tagged-inventory-20261214120031643.json)
and [cleanup](../spec/evidence/cassettes/elevation/capabilities-validation-b-blank-tagged-restored-20261214120058707.json)
confirmed one matching member entry without the deleted project, task or tag.
The owner removed it and checked all nine users. For held-out required-field
checks the owner now reads the exact ID and checks its author, interval, links
and state before removal. Only a missing-record response can lead to another
read. A different record stops the run.

The [profile B duplicate run](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-b-duplicates-20261214120851119.json)
has a 204 deletion for each of the 16 issued entry IDs. Row 112 still showed
four minutes on the project. A [project search](../spec/evidence/cassettes/elevation/capabilities-validation-b-duplicate-project-scan-20261214121016907.json)
and [first check](../spec/evidence/cassettes/elevation/capabilities-validation-b-duplicate-project-inventory-20261214121037772.json)
found a nonzero total. The [independent inventory](../spec/evidence/cassettes/elevation/capabilities-validation-b-duplicate-records-20261214121058017.json)
found no active or completed tasks and no matching entries for any of the nine users.
The [recovery](../spec/evidence/cassettes/elevation/capabilities-validation-b-duplicate-project-restored-20261214121146537.json)
also checked a three-day window. The owner received **minus four minutes** on both
the active and archived project. The recorder masks negative durations and retains
the verified observation as `negative-project-total-four-minutes`. After checking
the precise project, membership, time window and all issued IDs, the owner removed
the project and confirmed both searches were empty. The runner now spaces linked
copies and cleanup farther apart. A fresh comparison must still reach zero. This
records an accounting discrepancy without establishing its cause. A
[fresh comparison](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-b-duplicates-20261214121256835.json)
verified all 12 predictions and both project totals returned to zero.

The [text field run](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-b-field-txt-20261214121452634.json)
returned a 404 without a numeric code on the first owner read of a team manager's
timer. Deletion returned 400, and the timer remained visible at row 490. The
[recovery](../spec/evidence/cassettes/elevation/capabilities-validation-b-txt-timer-restored-20261214121858465.json)
verified the role, start time, marker, field and target, removed the timer
and confirmed both the running list and the entry search were empty.
The owner then [removed the temporary field](../spec/evidence/cassettes/elevation/capabilities-validation-b-txt-field-restored-20261214121914124.json).
The field runner now also retries that 404 on the first read of the same
new ID. It never repeats a start, stop or removal.

### Profile C

In the [first profile C run](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-c-20261214124419811.json), rows 411–413 show an empty template source with the template flag cleared, a confirmed archive, then HTTP 400 with code 501 on deletion. The empty group was removed. The [project inventory](../spec/evidence/cassettes/elevation/capabilities-validation-archive-check-20261214124701508.json) found the archived source. An [owner check](../spec/evidence/cassettes/elevation/capabilities-validation-archive-restored-20261214124723019.json) verified the creation time, membership, both task lists, no entries under either the project or the run prefix for all nine users, and unchanged rates. The owner then removed the source and confirmed that both project inventories were empty. The runner now waits 2.5 seconds between the archive and the single cleanup request for these projects.

The first [administration section of profile C](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-c-administration-20261214130050577.json) stopped during setup. At rows 164–167 the owner created an empty-group time-off policy, got HTTP 404 with code 501 on the first GET, then archived and deleted the same policy successfully. A separate [inventory](../spec/evidence/cassettes/elevation/capabilities-validation-policy-inventory-20261214130257632.json) found none of the three temporary policies or the empty group. The runner now pauses before its single owner readback. This setup failure supplies no role evidence.

The [first C report comparison](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-c-reports-20261214132048580.json)
removed four one-hour entries. Each returned 204. The next project GET still
showed four hours. A [later scan](../spec/evidence/cassettes/elevation/capabilities-validation-measure-project-scan-20261214132152301.json)
found the same public project. The owner confirmed **minus four hours** both
before and after archiving. The recorder masks negative durations and retains
`negative-project-total-four-hours` in the [recovery run](../spec/evidence/cassettes/elevation/capabilities-validation-c-measure-project-restored-20261214132232726.json).
For all nine users the project, marker and date-range checks found no matching
entries. Both task lists were empty. The recovery checked the project name,
creation time, owner, membership, visibility and both rates before removing
it. Neither project inventory contained it afterwards. The next comparison
spaced out the four deletes and kept the zero-duration check.

In the [first C entity run](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-c-entities-20261214132428673.json)
the owner created an active and a done task and archived their private project.
After one second the project GET succeeded, but the owner's setup GET of the
active task returned 400/501. This was a control read before the team manager's
test. All 16 created project IDs had successful deletions. The next run allowed
more time after archiving and retained the owner check.

During [profile C’s entry checks](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-c-entries-20261214133204774.json), a newly created one-minute entry returned 400 (code 501) on the member’s edit and on immediate owner cleanup. The [recovery](../spec/evidence/cassettes/elevation/capabilities-validation-c-entry-targets-restored-20261214133835413.json) checked the exact entry and its links, removed the fixture and verified the task, project and tag inventories. Validation waits longer after setup and repeats the full entry section.

During a [second duplicate comparison on C](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-c-duplicates-20261214134843391.json),
the first project was already [absent](../spec/evidence/cassettes/elevation/capabilities-validation-c-duplicate-project-scan-20261214135056276.json).
All four source entries and their four copies for the [next project](../spec/evidence/cassettes/elevation/capabilities-validation-c-duplicate-task-scan-20261214135115248.json)
had 204 receipts, yet its total went from five minutes to minus five minutes.
The [independent inventory](../spec/evidence/cassettes/elevation/capabilities-validation-c-duplicate-task-inventory-20261214135147242.json) checked the project, description and three-day window for all nine users and both task states.
The [recovery](../spec/evidence/cassettes/elevation/capabilities-validation-c-duplicate-task-restored-20261214135238243.json) verified the same facts again, then archived and deleted only that project and confirmed its absence.
The runner waits longer between sources, copies and deletions. It still requires a zero total.

With more time between writes, the [next run](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-c-duplicates-20261214135349985.json)
ended at one minute, despite 204s for all 16 issued entries. The [project](../spec/evidence/cassettes/elevation/capabilities-validation-c-duplicate-project-scan-20261214135617893.json)
then showed minus one minute in both an [independent inventory](../spec/evidence/cassettes/elevation/capabilities-validation-c-duplicate-description-inventory-20261214135638255.json)
and the [recovery](../spec/evidence/cassettes/elevation/capabilities-validation-c-duplicate-description-restored-20261214135725006.json).
Both searches were empty after removal. Subsequent comparisons read the project total after each linked write, separately from permission measurements and entry inventories.

In the [first comparison with per-write reads](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-c-duplicates-20261214135838805.json),
rows 45–49 first showed two minutes, then three with no intervening write. Rows 155–161 still showed one minute after the last 204, even though the inventory was empty.
The [later search](../spec/evidence/cassettes/elevation/capabilities-validation-c-duplicate-project-scan-20261214140304398.json) and [recovery](../spec/evidence/cassettes/elevation/capabilities-validation-c-duplicate-project-restored-20261214140325968.json)
both confirmed zero. The runner allows up to one minute of backoff while reading the counter.

### Profile D

In [profile D](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-d-20261214143718439.json), the team manager's template
update returned `template: true` at row 402. The next two owner reads of the same project
returned false at rows 403 and 405. The run stopped before cloning. Cleanup archived
and deleted the project, removed the empty group and confirmed the group was gone.
The runner now checks the update response and allows two more owner reads of that
verified project. It never repeats the update and requires true before using the template.

The [first D administration run](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-d-administration-20261214145439494.json)
created the team manager’s personal template at row 327. The PATCH at row 329
returned the new name. The DELETE at row 330 returned the same template ID
with its original name. The runner stopped with the empty source project still
present. Subsequent validation spaces those two requests and still checks
the requested name, ID and absence.

The [first inventory](../spec/evidence/cassettes/elevation/capabilities-validation-d-template-inventory-20261214145738412.json) found
neither name for any of the four roles. The [next](../spec/evidence/cassettes/elevation/capabilities-validation-d-template-restored-20261214145828664.json)
[two](../spec/evidence/cassettes/elevation/capabilities-validation-d-template-restored-20261214145904014.json) reads stopped before
cleanup because the earlier nine-user count no longer matched. The
[full roster check](../spec/evidence/cassettes/elevation/capabilities-validation-d-roster-count-20261214145934646.json) counted ten
users. The [profile C roster](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-c-20261214124834877.json)
and [profile D roster](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-d-20261214144137548.json) differ by
one regular member. An [inventory check](../spec/evidence/cassettes/elevation/capabilities-validation-d-template-restored-20261214145957315.json)
stopped on the webhook response envelope before any writes. The
[successful cleanup](../spec/evidence/cassettes/elevation/capabilities-validation-d-template-restored-20261214150019652.json) used
the shared webhook inventory check, searched all four callers’ templates and
all ten users’ entries on the project, and checked both task states. The owner
removed the verified empty source project and confirmed it appeared in neither
the active nor archived list.

In [D’s project-field section](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-d-fields-20261214150425287.json)
the newly created project at row 48 returned 404 on a setup GET and then
400 with code 501 during cleanup. The temporary field was deleted at row 54.
The [inventory](../spec/evidence/cassettes/elevation/capabilities-validation-d-field-source-scan-20261214150537419.json) found the
exact empty project and no fields matching the run prefix. The [owner](../spec/evidence/cassettes/elevation/capabilities-validation-d-field-source-restored-20261214150615989.json)
checked both field lists, all ten users’ entries and both task states,
removed the project and verified both project lists. For freshly created
project fixtures only, setup and cleanup can now retry the same GET twice
after those two errors. Measured calls and writes are never retried by that check.

The [first D status request](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-d-hooks-20261214150933284.json)
had no HTTP response at the three-minute deadline (row 33). The next three rows
show the owner finding and removing the synthetic webhook and confirming the
original empty inventory. The runner now allows up to 285 seconds for the
webhook status GET. A timeout supplies no permission evidence.

The [next D webhook attempt](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-d-hooks-20261214151354789.json)
stopped because the callback relay could not start. The setup records were
removed. No webhook was registered in that attempt.

D's [first manager comparison](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-d-managed-20261214152246697.json)
found two unassigned regular members after the roster grew. The three other credentialed
actors all reported to the test manager. Discovery stopped before any manager test write.
The [ten-person roster check](../spec/evidence/cassettes/elevation/capabilities-validation-d-roster-dates-20261214152419885.json)
did not identify a unique earlier member. No role or manager assignment was changed.

In [D's first report comparison](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-d-reports-20261214152506735.json)
the owner deleted all four one-hour entries. Row 126 still showed two hours. A separate
[scan](../spec/evidence/cassettes/elevation/capabilities-validation-d-report-scan-20261214152628460.json) found the public project by name.
The [recovery](../spec/evidence/cassettes/elevation/capabilities-validation-d-report-restored-20261214152650109.json) confirmed **minus two
hours** both before and after archiving. The owner checked the creation time, rates,
membership, both task lists and every user's entries by project, run prefix and date
range. All entry and task checks were empty. Both project inventories were empty after
removal. The report runner now waits for the expected total after each setup and cleanup
write, retrying only a read that still shows the previous total on the same project.

In [D's next report setup](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-d-reports-20261214152822228.json)
the first three totals needed five or six reads. The fourth still showed three hours
at row 44. During cleanup it reached four hours despite two acknowledged deletes.
After the remaining deletes a [fresh scan](../spec/evidence/cassettes/elevation/capabilities-validation-d-report-scan-second-20261214153017661.json)
showed zero. All ten users' entry checks and both task inventories were empty in
the [recovery](../spec/evidence/cassettes/elevation/capabilities-validation-d-report-restored-second-20261214153034677.json). The owner
removed that project and confirmed its absence. The report and timing experiments
now allow more than a minute for a delayed total before stopping.

In [D's third report run](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-d-reports-20261214153146046.json)
the first hour took eight GETs to appear. Each of the next three took nine.
After all 96 report requests, the owner removed the four entries one at a time.
The total fell to three, two and one hour. After the last delete it went from one
hour to **minus one hour**. Row 190 masks the unexpected value. A separate
[inventory](../spec/evidence/cassettes/elevation/capabilities-validation-d-report-scan-third-20261214154022335.json)
and [recovery](../spec/evidence/cassettes/elevation/capabilities-validation-d-report-restored-third-20261214154047486.json) confirmed
the negative total with no entries for any of the ten users. The owner checked
the project identity and both empty task lists and removed it. Both project
inventories were empty. Validation now reads each expected total again after
15 seconds, with the same identity, visibility and rate checks on both reads.

In [D's first entity run](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-d-entities-20261214154159073.json)
the member received 403 while attempting to delete the active client at row 514.
The owner then received two 400 responses on the archive PUT. The
[inventory](../spec/evidence/cassettes/elevation/capabilities-validation-d-entity-client-inventory-20261214154703308.json) found one exact
active match with no projects or invoices. A later
[owner archive](../spec/evidence/cassettes/elevation/capabilities-validation-d-entity-client-restored-20261214154727882.json) succeeded, but
its response did not pass the same field checks as a client GET. A
[fresh list and detail](../spec/evidence/cassettes/elevation/capabilities-validation-d-entity-client-confirm-20261214154800373.json)
confirmed an archived USD client with no contact details. The owner rechecked the
ID, creation time, name and links before [removal](../spec/evidence/cassettes/elevation/capabilities-validation-d-entity-client-removed-20261214154821037.json)
and confirmed its absence from both lists. New client controls wait for a matching
GET before the first role check. A failed archive no longer causes a second PUT.

The [linked entry run](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-d-entries-20261214155411108.json)
returned the edited description in row 482. The duplicate in row 483 still had
the old description. The runner stopped before accepting the copy. The two
204 responses were for the other entry and the original. The
[owner inventory](../spec/evidence/cassettes/elevation/capabilities-validation-d-entry-linked-inventory-20261214160128341.json)
found exactly one matching copy, although the project showed zero time.
The [second inventory](../spec/evidence/cassettes/elevation/capabilities-validation-d-entry-linked-restored-20261214160245465.json)
confirmed the same creation time, owner, project and one-minute interval,
removed the copy and checked all ten users for remaining links. It also verified
that the project and task showed zero time and removed the fixtures. The
runner now confirms the edit with a separate read, checks the copy before
cleanup and retains the exact ID for cleanup even if a duplicate is stale.

The first [D duplicate setup](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-d-duplicates-20261214161327347.json)
stopped before attempting a copy. Ten project GETs over 150 seconds did not
confirm the linked minute. The owner rechecked and deleted both originals,
found empty entry lists and a zero total, then archived and removed the
project and confirmed its absence on the active and archived lists.

The [second duplicate check](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-d-duplicates-20261214164216090.json) still read a zero project total for the first saved minute after five minutes. It verified and removed both sources, confirmed the empty project and removed it. Subsequent runs compare the owner’s entry lists against two complete detailed reports when a nonzero total lags. Archiving still requires a zero project total.

The [completed comparison](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-d-duplicates-20261214164842302.json) returned zero on all 122 reads of the project totals. Sixty independent detailed reports agreed with the owner’s lists, including the saved minutes. All 12 duplicate predictions matched. The owner removed all 28 entries and both projects and verified the empty inventories.

In the [completed report run](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-d-reports-20261214165827872.json)
all 31 project checks showed zero, even after adding four one-hour entries.
The owner verified the expected entries by ID and compared their billable seconds
with two detailed `EARNED` reports at each nonzero step. These 32 detail reads
and 14 report checks are fixture controls. All 96 separate report predictions
matched. The project still needed two zero reads, 15 seconds apart, and empty
inventories after removal.

### Profile E

With the member's **Access reports** switch off, `adminOnlyPages` contained
`REPORTS`. In [profile E](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-e-20261214170320320.json),
the member requested summary, detailed and weekly reports for the member
(rows 196–207, zero-based) and for a different user (rows 211–222).
With `HIDE_AMOUNT` all six responses contained one entry. All 18 requests
for `EARNED`, `COST` or `PROFIT` returned 403, as did the attendance request
at row 78. A page visibility switch alone cannot establish the response to a
particular API request. This profile was used only to check predictions.

In the [first report comparison](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-e-reports-20261214173229407.json),
all four entry deletions returned 204. The project deletion returned 200 at
row 204. The archived list at row 206 still included the exact ID and name
of that zero-duration project. A [fresh owner inventory](../spec/evidence/cassettes/elevation/capabilities-validation-e-report-scan-first-20261214173444386.json)
found the name on neither list. The runner now waits two seconds after a
held-out report project deletion before checking both lists. It still requires
both to be empty. The first comparison supplied no validation score.

In the [completed E report comparison](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-e-reports-20261214173549837.json),
all 32 project reads showed zero. The 32 entry reads and 14 detailed
reports confirmed the actual billable hours as entries were added and
removed. All 96 predictions matched, including 42 successful requests
and 54 refusals. The final active and archived lists were both empty.

In the [first E number-field run](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-e-field-number-20261214180339238.json),
a timer created at row 201 was removed at row 203. The same ID appeared
in the in-progress list at row 209 after two empty reads. The run stopped
and the owner confirmed an empty in-progress list at row 216, removed the
field and found an empty field list. The project had been removed at row 213.
The comparison uses a fresh run.

### Timing experiments

The [first](../spec/evidence/cassettes/elevation/testkit-timing-read-after-write-20261214045524081.json)
and [second](../spec/evidence/cassettes/elevation/testkit-timing-read-after-write-20261214082619079.json)
timed runs each verified twelve fresh clients, tags, projects, tasks and time entries.
On the owner key all 120 first GETs succeeded. The GET responses arrived 73 to 187 ms
after their POST responses, including client pacing and network time. These are upper
bounds for the samples. They do not establish a maximum wait for other writes.

A [third run](../spec/evidence/cassettes/elevation/testkit-timing-read-after-write-20261214090046077.json)
rotated through the four writers 20 times with the owner reading. All 80 entries were
confirmed and removed. The first GET succeeded for 79. On one member creation (rows
36–39, zero-based), GET returned 400 with code 501 twice. The second GET was dispatched
186 ms after POST returned. The confirming GET returned by 720 ms. This interval is
evidence of delayed visibility in this run. A single event cannot establish how often
it happens to a particular role. Run `node scripts/live/elevation-visibility.mjs --actor-entries`
with a pinned test workspace to repeat that comparison.

The [runner](../scripts/live/elevation-visibility.mjs) stamps each request with relative
dispatch and receipt times. It would retain unsuccessful reads as well. Separate
[identity checks](../spec/evidence/cassettes/elevation/capabilities-sweep-round-six-minutes-domains-20261214082109225.json)
did see two 400 responses and then 200 for the same entry. Those reads used a different
actor from the writer and did not have timestamps. None of the timing runs supplies
permission evidence.

### Task billing and time totals

These optional controls were not run during this campaign. They use the same reference workspace as the settings comparison. Run
them separately with the same sandbox guard. None supplies a permission rule.

- With only `taskBillableEnabled` changed from the reference, run
  `node scripts/live/elevation-visibility.mjs --task-billable-on`. Restore the
  reference and use `--task-billable-off` for the other half of the comparison.
  Each role renames active and completed tasks on billable and nonbillable
  projects. The PUT omits `billable`. The owner checks the response against the
  saved task and the list before cleaning up.
- At the reference, use `--task-totals` to time the owner’s project and task
  reads after adding and deleting completed minutes. A GET that returns the
  expected total gives an upper bound that includes network time. If a total
  stays at zero for twelve reads of the first saved minute, the runner checks
  the entry and task lists, deletes that minute and stops the experiment.
  That window has no upper bound. The owner checks both totals and the
  entry inventory again before archiving the project.


## Limits of the measurements

- The workspace pin rules out account-wide user and workspace discovery, workspace creation, image uploads outside a workspace path and access by a public report link. The [catalog](../spec/surface/operation-parity.json) records those paths.
- Measurements cover the trial plan, API keys and the global endpoint. The [documented plan rules](../spec/evidence/capability-plans.json) explain when the trial evidence transfers. Regional URLs select a data center. Add-on token permissions remain unmeasured.
- The audit-log service returned HTTP 401 for the [owner](../spec/evidence/cassettes/elevation/capabilities-access-20261213044148188.json), [team manager](../spec/evidence/cassettes/elevation/capabilities-audit-team-manager-20261213085634869.json), [project manager](../spec/evidence/cassettes/elevation/capabilities-audit-project-manager-20261213085650581.json) and [member](../spec/evidence/cassettes/elevation/capabilities-audit-member-20261213085618556.json). Each request ended its run. Those keys worked on the workspace API. The [plan evidence](../spec/evidence/capability-settings.json#/excluded) classifies these four responses as a missing Enterprise feature. They cannot determine a role permission on Enterprise.
- No membership invitations, account access changes, approval transitions, leave requests, balance assignments or changes to real users’ group memberships were needed for the measured cases. These actions can affect people or send notifications. The probes instead used [empty groups](../scripts/live/elevation-empty-group.mjs), controlled synthetic records and [approval reads](../scripts/live/elevation-policy.mjs).
- The [limited-user request](../spec/corrected/clockify.corrected.openapi.yaml#L19461) accepts a name, but the [workspace removal operation](../spec/corrected/clockify.corrected.openapi.yaml#L12575) is deprecated and documented as nonfunctional. Cleanup would require an account page outside the sandbox. Both [balance assignment](../spec/corrected/clockify.corrected.openapi.yaml#L16237) and [balance updates](../spec/corrected/clockify.corrected.openapi.yaml#L22673) require user IDs, so an empty group cannot serve as a control.
- The [invoice controls](../scripts/live/elevation-finance.mjs) used unsent invoices. They did not record payments, change invoice defaults or edit workspace-wide or individual member rates. Disposable projects with their own rates supplied the [report controls](./report-query.md). No billing or subscription changes were required.

## Check the recordings

```sh
node scripts/live/elevation-evidence.mjs
node scripts/generate-capabilities.mjs --check
make cassettes-run
```

The first command checks the pins, recorded metadata, scoped request paths, redaction and file digests. The second detects a stale generated table. The last runs the offline probe tests, including the [cross-check of every context against its recorded source](../scripts/generate-capabilities.test.mjs).

The ledger counts requests, including fixture setup, cleanup, unsuccessful responses and interrupted attempts. The table counts distinct decisions. The [held-out checks](../scripts/live/capability-validation.mjs) compare predictions with fresh requests. The compiler excludes those validation runs. Some successful responses were empty, and some validation errors named no cause. The [custom field controls](./capabilities.md#visible-time-entry-fields) show how a paired readback or a second configuration can narrow that uncertainty.

## Reproduce the coverage comparison

`make cassettes-run` also checks the [coverage report](../spec/evidence/capability-coverage.json)
against the working SDK and the ledger. To recompute the earlier counts, build the SDK from
`33073a41b7123125456f1452f39ba6deb1790b12` in a separate checkout. From the current checkout,
point the comparison at that build’s ESM module.

```sh
node scripts/capability-coverage.mjs --write ../sdk-0.11/wrapper/dist/esm/capabilities.js
node scripts/capability-coverage.mjs --check
```

The [panel](../scripts/lib/capability-panel.mjs) groups requests by action, role and entity.
Running the same request twice adds no weight. Each held-out profile must differ in at least three
independent settings from every training profile, counting a duplicated workspace switch once.
The initial workspace reads check that distance for every caller before the first test write.
The checks also replay the settings each caller received, which can differ from the owner's
response. The live prediction count includes a request if any tested view, including the
role alone, supplies an answer. Each request counts once and every answer must agree.

The comparison updates both the machine-readable report and the
[published table](./capabilities.md#coverage-and-live-validation). The check fails if either has changed.

The [held-out runner](../scripts/live/capability-holdout.mjs) uses one main run per profile and
separate sections for cases that need their own fixtures. Interrupted sections can resume against
the same main run only after checking its workspace and settings. The [audit check](../scripts/live/capability-audit.mjs)
first confirms the key on the workspace service. Each audit response ends that actor's run.
A disagreement requires a fresh comparison with the same settings, role and target facts. The
report checks earlier responses against the final SDK. A successful retry cannot erase a
contradictory response. Held-out requests, including
interrupted and failed comparisons, never supply training evidence.

Before starting or retrying the main run or any of its six parts in the pinned sandbox,
check **Whose time and expenses can
this role see** in **Roles & permissions** for both the team manager and the project manager.
Confirm that the project manager can edit billable status.
Use `--managers-see-all` only when both can see everyone's entries and manager permissions
outside the named profile are unchanged. For example, profile A changes the week start to Monday, makes projects
private by default, enables task billability and disables task rates.

```sh
node scripts/live/capability-sweep.mjs holdout-a --verify --kiosk-off --quick-relay \
  --managers-unchanged --managers-see-all weekStart isProjectPublicByDefault taskBillableEnabled taskRateEnabled
```

The runner checks the workspace through each manager's key and verifies each identity against
the active roster. For matching panel questions it checks both the omitted visibility and
`managerEntryVisibility: "all"` on the same request, under both owner and caller settings.
All predictions must agree. The command runs the main controls, audit checks and six
independently recorded parts before the remaining supplements. Each part checks the roles
and settings again. After an interruption, register the recordings and repeat the command
with one flag for each unfinished part in order, choosing from `--section-core-entries`,
`--section-finance`, `--section-administration`, `--section-fields`, `--section-hooks`
and `--section-managed`. If a scheduling request fails after finance completed, resume
with `--section-administration` and the remaining flags. Finance keeps its own receipt.
Repeat the manager confirmations and include `--quick-relay` only when retrying hooks.
Run the remaining supplements separately without `--managers-see-all`. A failed attempt
never supplies a successful measurement.

By default, discovery of an unassigned member requires exactly one active regular
member outside the four callers with a complete, empty manager list. On D and E the
roster had two such members. Add `--two-unmanaged` to a validation run that includes
the managed section only when this is the known sandbox configuration. A preliminary
owner scan checks both members and pins the first ID in sorted order in memory.
The runner verifies both candidates again before the writes and after cleanup.
It stops if either is missing, if another candidate appears or if the chosen member
acquires a manager. The target is a current example of an unassigned member.
The recordings cannot establish continuity with the person measured in an earlier run.
Training rejects this option.

## Checking cleanup after the settings campaign

This campaign added 539 recordings covering 169,514 API requests. That count includes setup, comparison runs, interrupted attempts, read timing and cleanup. It excludes background traffic in Chrome. The [workspace inventory](../spec/evidence/cassettes/elevation/capabilities-validation-restored-20261214182952713.json) and [record inventory](../spec/evidence/cassettes/elevation/capabilities-validation-restored-records-20261214183026982.json) passed after restoration. The [approval inventory](../spec/evidence/cassettes/elevation/capabilities-validation-approval-inventory-20261214182554876.json) and [approved entry](../spec/evidence/cassettes/elevation/capabilities-validation-approval-control-20261214182605018.json) matched their pre-run checks.

After restoring the switches and registering all attempts, run the two existing
inventories in sequence. The additional `--include-unmarked` option also checks
the entries whose descriptions cannot carry the test prefix.

```sh
node scripts/live/elevation-restored.mjs
node scripts/live/elevation-evidence.mjs --register
node scripts/live/elevation-restored-records.mjs --include-unmarked
node scripts/live/elevation-evidence.mjs --register
```

The second inventory derives search windows from the start times in registered
entry writes since the SDK 0.11.0 inventory. It searches at least the preceding
and following day for each user and checks the precise instants locally. A
matching blank entry requires review. The inventory cannot delete anything.
It records the result of each check and omits the entry bodies.
