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

The role is supplied by the caller. The SDK does not look up the account, scan other workspaces, or test a write. Supported roles are `owner`, `team_manager`, `project_manager`, and `member`. The client supplies its credential type and routing region. A custom host needs an explicit region to compare against a fixture. Conflicting routing or token claims yield `unknown`.

`ws.can(action, context?)` and `ws.capabilities(context?)` are synchronous. The snapshot covers all 175 action names, including actions with no evidence. Results include a status and evidence grade. Observed results carry a repository path and row or case. Restrictions include a reason and recovery suggestion. An allowed HTTP response does not prove what data will be visible, that a new payload is valid, or that the write will succeed now.

For a hypothetical lookup, import `canPerform`, `capabilityActions` or `capabilitySnapshot` from `@apet97/clockify115-sdk/capabilities` and pass the full context, including `tokenType` and `region`. The `Action` type aliases the generated operation name union.

## Choosing an entity

- For the workspace-wide probes of project creation and invoice, invoice settings and webhook reads, omit `entity`.
- For task creation on the observed public project, supply `{ archived: false, visibility: "public", managed: false }` for the three non-owner roles. The owner managed the project. For task updates and deletes include `taskStatus: "ACTIVE"` or `"DONE"`. Private projects also need the observed `projectMember` flag.
- For completed entries, supply the subject, mode, approval and lock state, and whether a project was supplied. For an entry with a project, include `archived` and `visibility`. A timer uses the same route but has a different mode.
- For entries with a task, include `task: true` and the actual `taskStatus`. The [public project](../spec/evidence/cassettes/elevation/capabilities-entities-public-entries-20261213055206598.json) and [private project](../spec/evidence/cassettes/elevation/capabilities-entities-private-entries-20261213055548751.json) controls compared taskless, active and completed cases. The three non-owner roles were outside the private project. A 400 with code 501 alone does not establish a rule. The compiler requires both a successful owner control and a successful request by that role on the active public project for these otherwise unexplained refusals.
- On the measured reports, use `{ subject: "self", visibility: "public", measure: "EARNED" }` or select the actual subject and measure. A successful hidden-amount request does not establish permission to see costs.
- On the project text-field removal cases, include `fieldTarget: "TIMEENTRY"`, `fieldType: "TXT"`, `requiredCustomField: false`, `fieldOverride: true` and `fieldStatus` with the project facts. The owner succeeded with an [inactive workspace field](../spec/evidence/cassettes/elevation/capabilities-crud-scoped-project-field-20261213061528933.json) enabled on the project. The [workspace-visible control](../spec/evidence/cassettes/elevation/capabilities-crud-project-override-20261213053422496.json) was refused.
- An unobserved state, role combination, plan, settings profile, credential type or region yields `unknown`. Treat that result as a lack of evidence. Never infer approval from a false `isLocked` flag.

## Creation switches

Clockify returned `ADMINS` both with [all three non-owner roles disabled](../spec/evidence/cassettes/elevation/capabilities-creation-20261213063218389.json) and with [team managers enabled](../spec/evidence/cassettes/elevation/capabilities-creation-20261213063328538.json). Yet the team manager's project, client, tag and task creates changed from HTTP 403 to 201. The same difference occurred with `ADMINS_AND_PROJECT_MANAGERS` when team-manager creation was [off](../spec/evidence/cassettes/elevation/capabilities-creation-20261213063057786.json) or [on](../spec/evidence/cassettes/elevation/capabilities-creation-20261213062936918.json). In both of the latter runs, the project manager created projects, clients and tags and received HTTP 403 for a task on the owner's unmanaged public project.

For these profiles, supply the observed team-manager switch explicitly. All three creation switches had the same value in each measured profile. Omit the flag in the original `EVERYONE` profile. Do not infer an unobserved setting from a role name.

```ts
const team = await client.workspace(workspaceId).withSettings("team_manager");
const project = team.can("projects.create", { entity: { teamManagerCreation: true } });
const task = team.can("tasks.create", {
    entity: { teamManagerCreation: true, visibility: "public", managed: false, archived: false },
});
console.log(project.status, task.status);
```

## Visibility of another person's entries

Look up the exact operation. With all three non-admin roles set to **Public projects only**, the [project manager and member](../spec/evidence/cassettes/elevation/capabilities-access-public-entry-20261213083236370.json) could get the owner's public entry individually and in a batch. Listing the owner's entries with a project filter returned HTTP 403 for both. In the [projectless comparison](../spec/evidence/cassettes/elevation/capabilities-access-20261213082800631.json) the team manager saw the minute in the user list and three reports, but received HTTP 403 for the individual and batch lookups.

After [restricting the member to their own entries](../spec/evidence/cassettes/elevation/capabilities-access-public-entry-20261213083515960.json), all three entry reads returned 403 for that member. Their reports still returned 200 without confirming the entry. Those visibility decisions stay `unknown`.

With **Their own only** selected for all three roles, the [projectless](../spec/evidence/cassettes/elevation/capabilities-access-20261213083641849.json) and [public project](../spec/evidence/cassettes/elevation/capabilities-access-public-entry-20261213083742170.json) checks still found the owner’s minute in the team manager’s list and reports. Direct and batch reads for that manager returned 403. The role editor cleared **Access team dashboard** when moving to **Their own only**. Check that box separately when restoring visibility.

When `onlyAdminsSeeAllTimeEntries` is true, pass the manager's actual **Whose time and expenses can this role see** setting from Roles & permissions. Use `"all"`, `"public"` or `"own"`. The [two manager settings](../spec/evidence/cassettes/elevation/capabilities-access-20261213082625980.json) can differ from the member setting. Do not add the manager fact for an owner or member.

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

## Billable status on an existing entry

The [baseline](../spec/evidence/cassettes/elevation/capabilities-billable-everyone-20261213080916569.json) used one completed, nonbillable, projectless entry for each role. Everyone could change the description, then mark the entry billable. After [disabling member edits](../spec/evidence/cassettes/elevation/capabilities-billable-managers-20261213081736751.json), the workspace returned `onlyAdminsCanChangeBillableStatus: true` while both managers could still make both changes. With [both manager switches off](../spec/evidence/cassettes/elevation/capabilities-billable-admins-only-20261213081922076.json), only the owner could change the flag. Description edits still succeeded. The compiler checks the unchanged entry, the role's successful alternate setting and the owner's successful edit before using the refusal.

For `timeEntries.update` supply `subject: "self"`, `approved: false`, `locked: false`, `project: false`, the **current** `billable` value and `changesBillable`. Set the last value to `true` to toggle the flag in either direction. When the workspace flag is true and the actor is a manager, also supply `managerBillableEdit` matching the individual role checkbox in Roles & permissions. Omitting it leaves the result unknown.

With everyone's edit permissions restored, all four roles [logged a billable minute](../spec/evidence/cassettes/elevation/capabilities-billable-from-true-20261213091252300.json), edited its description and switched it to nonbillable. The owner read back the entry after each step. For `timeEntries.create` use the same self, project, approval and lock state with `mode: "manual", billable: true` and omit `changesBillable`. The reverse transition with member or manager edits disabled remains unknown.

## Change history

For `entityChangesExperimental.listCreated`, `listUpdated` or `listDeleted`, pass `entity: { changes: "PROJECTS" }` or another measured single document type. The [project queries](../spec/evidence/cassettes/elevation/capabilities-access-20261213044300889.json) and [other 16 types](../spec/evidence/cassettes/elevation/capabilities-changes-20261213065414871.json) cover 204 reads. The owner received 200 and each other role received 403 on the measured windows.

For repeated query keys, pass the ordered array of values in `changes`. Both [orders of PROJECTS and TAGS](../spec/evidence/cassettes/elevation/capabilities-changes-combined-20261213080835622.json) were tested across the three routes and four roles. Other combinations stay unknown. A successful query can be empty. A [separate owner check](../spec/evidence/cassettes/elevation/capabilities-changes-combined-deleted-20261213081648410.json) confirmed both test records in the deleted results. These observations make no completeness or retention guarantee.

## Evidence and reproduction

Use the [offline evidence lookup](./workspace-evidence.md) to list the recorded contexts and source rows for one action or role. Pass the returned context to `canPerform` to reproduce a decision.

The [ledger](../spec/evidence/live-probe-ledger.json) indexes the redacted [captures](../spec/evidence/cassettes/elevation/). The two role measurement runs covered different unlocked settings. After a fixed lock was removed, the workspace kept its lock timezone. All observed switches must match, including false and null values. Lists of role names and admin-only pages compare without regard to order. A conflicting observation excludes that combination. The separate validation run is held out of compilation.

Requiring a project changed a completed entry with no project from HTTP 201 to 400 for all four roles. Across the [required-field runs](../scripts/live/elevation-required.mjs), 244 attempts covered all 12 combinations the UI exposed. Clockify accepted 116, named a missing field in 112 refusals and returned 16 other errors on task IDs without a project. The [same-role controls](../scripts/lib/required-control.mjs) pair each of those 16 refusals with a successful request using the same task and its public project, plus named refusals for the other missing fields. The prediction applies to that particular combination. The error code alone identifies no cause. The UI selected Project whenever Task was required. Kiosk was off for required tags and descriptions. Include `kiosk: false` and the presence flags for the fields under test, such as `tag: true` and `description: false`.

The [fixed](../spec/evidence/cassettes/elevation/capabilities-fields-locked-20261213060628963.json), [weekly](../spec/evidence/cassettes/elevation/capabilities-fields-automatic-20261213060811925.json), [monthly](../spec/evidence/cassettes/elevation/capabilities-fields-automatic-20261213060919425.json) and three rolling lock controls used a public project with and without an active task. All four roles succeeded at and after the recorded cutoffs. Before them, the owner succeeded and each other role received HTTP 403 with code 1003. The SDK uses the explicit instant from Clockify. A new cutoff is a different profile. See [the six offline fixtures](./testkit.md).

The earlier [baseline](../spec/evidence/cassettes/elevation/capabilities-baseline-20261213022250935.json) created a public project but the archive update also changed visibility to private. The compiler uses the most recent project response and excludes those archived entries because project membership was unconfirmed. The later project runs checked both facts.

The [earlier matrix](../spec/evidence/role-access-matrix.json) records named cases in a separate workspace. To reproduce one, use a context with `role`, `plan: "TRIAL"`, `region: "global"`, `tokenType: "apiKey"` and `historical: { profile: "a", case: "entry.update_in_approved_week" }` on `timeEntries.update`. Supplying modern settings or entity state alongside a historical case yields `unknown`.

Run `node examples/capabilities.mjs` after building to count covered actions offline. `node scripts/generate-capabilities.mjs` compiles registered observations and `npm run build -w wrapper` checks the generated table. The workspace-only live lane reads the ignored root environment file, checks both pins, takes the live lock, and spaces calls with a shared SDK request pacer. Run `node scripts/live/elevation-capabilities.mjs` for measurements or append `--verify` for a fresh comparison. For the UI-controlled cases run `node scripts/live/elevation-settings.mjs baseline`, `required`, or `locked` under the corresponding settings. Restore the original settings afterwards. Register new captures with `node scripts/live/elevation-evidence.mjs --register`. The original campaign approval continues to cover its original manifest and receipt.

## Visible time entry fields

The [field probe](../scripts/live/elevation-entry-field.mjs) checked one visible workspace field at a time with Kiosk disabled, no task and a nonblank description. The field allowed members to edit it. The controls covered the caller’s own entries without a project and on an active public project. The workspace settings response alone cannot establish the Kiosk switch or the field policy. Supply them only after confirming both.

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
