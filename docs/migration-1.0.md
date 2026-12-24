# Migrating to 1.0

Each breaking change since the versions on npm (SDK 0.14.0, CLI 0.2.0, MCP 0.2.0). The testkit is not on npm: its rows compare with an earlier checkout or release. The changelogs give each reason: [SDK](../wrapper/CHANGELOG.md), [CLI](../cli/CHANGELOG.md), [MCP](../mcp/CHANGELOG.md), [testkit](../testkit/CHANGELOG.md).

## SDK

| What you had | What to write now |
|---|---|
| `logging` in the options of a client, or the export `logging` <!-- `createClockifyClient` and `ClockifyApiClient` have no `logging` --> | Delete it: nothing called that logger. `debug: true` prints each request, answer, error and retry, and `hooks` gives them to your logger. |
| A typed call that resolved with text because the answer was not JSON, or with JSON text under the label `text/plain` <!-- A typed call rejects with `ClockifyResponseDecodeError` --> | The first rejects with `ClockifyResponseDecodeError`, and the second is parsed. Pass `{ jsonDecoding: "tolerant" }` with the call to get the text as before. |
| `promoteApiError(err)` before `instanceof RateLimitError`, or `err.name === "ClockifyApiError"` for a 409, 429, 500, 503 or a lost connection <!-- A client call throws `RateLimitError` (429) --> | `err instanceof RateLimitError` (or `ConflictError`, `InternalServerError`, `ServiceUnavailableError`, `ClockifyConnectionError`) on the caught error. All extend `ClockifyApiError`. `promoteApiError` still works, and is needed only for an error that you made by hand. |
| `group.id` of a summary or weekly report <!-- A group of a summary or weekly report --> | `group._id`: a text, a list for tags and user groups, an object for entries, or null. |
| A plain date, a time without a zone, or a day that is not in the calendar (`2026-04-31T23:59:59Z`) in `entryListBounds` or `entryStartsIn` <!-- `entriesInPeriod`, `workspace.entries.inPeriod`, --> | `localPeriod("2026-12-15", { timeZone, period: "month" })`, or instants with `Z` or an offset. `end` is the first instant after the period. |
| `startOfDayIn` without `timeZone` <!-- `localPeriod`, `startOfDayIn` and `dayIn` throw --> | The user's zone, `settings.timeZone` of `users.getCurrentUser()`. |
| `timeOffPolicies.create` without `timeUnit` <!-- `timeOffPolicies.create` needs `timeUnit` (`Crea --> | `timeUnit: "DAYS"` or `"HOURS"`. |
| A branch for a timeout that is separate from `isConnectionError`, or `body` read after that guard <!-- `isConnectionError` is true for `ClockifyApiTime --> | Put the timeout branch first, repeat only reads, and check `isClockifyApiError` before `body` or `rawResponse`. |
| `UserDtoV1.roles` untyped, `users.giveRole` with a string `role` <!-- The roles of a user have a type. `UserDtoV1.role --> | Read `role.role` (`WORKSPACE_OWN`, not `OWNER`). The role of an assignment is `{ id, name, source }`: read `assignment.role?.name`. |
| `TimeEntry.type` compared with `TIMEOFF` or `OVERTIME` <!-- `TimeEntry.type` is `TimeEntryType` (`REGULAR`, --> | `type: TimeEntryType` on every time entry: compare with `TIME_OFF`, delete the `OVERTIME` branch. |
| `row.id`, `row.get_id` or `row.locked` of a detailed or an expense report <!-- The row of an expense report (`ExpenseReportDtoV1 --> | `row._id` and `row.isLocked`, or `detailedRowId(row)`. The old names were always `undefined`. |
| `totals` of the attendance report as a list <!-- The `totals` of the attendance report are one objec --> | One object: `report.totals?.entriesCount`. |
| `Project.currency` as text <!-- `Project.currency` is `{ id, code }` or `null`, as  --> | `project.currency?.code`, with `hydrated: true`. |
| `type` of a custom field value on a time entry compared with `WORKSPACE`, `PROJECT` or `TIMEENTRY` <!-- The `type` of a custom field value on a time entry  --> | A `CustomFieldType`, for example `TXT` or `CHECKBOX`. Delete the old branch: it never ran. |
| A made-up answer without `id` in a test or a mock <!-- `id` is required in the answer to a create of these records, and  --> | Give it an `id`. Delete the checks for a missing `id` and the `!`. |
| `visibleToUsers` or `visibleToUserGroups` of a created or updated shared report as objects, or `ClockifyApi.SharedReport` for a row of the list <!-- `sharedReports.create` and `sharedReports.update` a --> | IDs: `created.visibleToUsers?.includes(userId)`. The rows of `sharedReports.list` are `ClockifyApi.SharedReportListItem` with `{ id, name }`. |
| A stream or another value in an upload field, in a project without `@types/node` <!-- An upload field takes --> | `await request.blob()`, or a `Uint8Array`. |
| `page` or `limit` as a string in `timeOffPolicies.list` and the entity-change lists <!-- `page` of `timeOffPolicies.list`, and `page` and --> | A number: `page: 1`. |
| `tagIds` and `taskId` in a time-entry delivery payload <!-- The payload types of time-entry deliveries no lo --> | `entry.tags` and `entry.task`. Only `TIME_ENTRY_SPLIT` has the two IDs. |
| `modifiedEntity.userId` of a rate delivery <!-- `modifiedEntity` of `BILLABLE_RATE_UPDATED` and --> | Check `"userId" in modifiedEntity` first: it can be a project. |
| `timeEntryIds` on an invoice item of a delivery <!-- An invoice item of a delivery has an optional `e --> | The optional `entityIds`. |
| `assignmentId` of an assignment delivery, `expenseId` of `EXPENSE_UPDATED` or `EXPENSE_DELETED` | `id`. The old names still compile, as optional fields, but Clockify does not send them. |
| `halfDay` on a time-off delivery | `timeOffPeriod.halfDay`. |
| The rates, `isLocked` and `customFieldValues` of a new entry, or `owner` of an approval, as always present in a delivery | Test for `undefined`. The owner is `approval.owner?.userId ?? approval.ownerId`, and the time zone is `owner.timeZone`, not `timezone`. |
| `tags.update` without `name`, `timeEntries.update` without `start` <!-- `tags.update` requires `body.name` and `timeEntr --> | Build the body with `tagUpdate.body` or `timeEntryUpdate.body` from `/updates`, or send the field. |
| `timeEntries.startTimer` to change entries in bulk | `timeEntriesBulkUpdate` from `/updates`. The call removed the tags and the task of each entry sent without them, and gave no error: check the entries that you changed with it. |
| A resend after `classifyWriteOutcome` gave `definitely-failed` for a 4xx or 429 <!-- A write is never sent again after it was answere --> | Such a write is now `possibly-committed`: read the record back (or use `runWrite` with `readBack`) before you send it again. A plan item is `reconcile` instead of `failed`; `ws.apply` reads it back itself. |
| `retryMutationMethods` with `client.fetch`, an add-on token, or one of the operations that the changelog lists <!-- `retryMutationMethods` now permits repeating a P --> | Read the record back and send it again yourself: these are now sent once. Keep the option for other typed PUT and DELETE calls with an API key: they still repeat after a 429 or 503. |
| Separate retry budgets for the typed client and a composed retry policy <!-- Reads repeat by the operation's declared effect, --> | One budget. Set `maxRetries` per call. |
| An empty `time-entry-ids` or entity-change `type` list <!-- A required query list (`time-entry-ids` of `time --> | At least one non-blank value, or catch the `TypeError`. |
| `description` of a time entry as `string` <!-- `TimeEntry.description` and `TimeEntriesTimeEntr --> | `string \| null`: handle `null`. |
| A test double of `TimeEntry` without a start <!-- `DateTimeInterval.start` is required, because ea --> | Set `timeInterval.start`. |
| `!== undefined` or a default for a response field that Clockify sends as `null` <!-- Generated response types now say ` --> | Test for `null` too, for example `entry.tagIds ?? []` or `entry.timeInterval?.end == null`. |
| An exhaustive `switch` over a status, a type or a feature in a change of `ws.changes()` <!-- The names in a `RecordChange` of the change feed --> | Add a `default` branch: the type is the known names plus `string`. |
| An exhaustive `switch` over `WorkspacesFeature` <!-- Generated response types now say ` --> | Add its 11 new values. |
| `HolidayDto.projectId`, `taskId` and project total `taskId` as `string` <!-- `HolidayDto` `projectId` and `taskId`, `ProjectA --> | `string \| null`, for example `holiday.projectId ?? undefined`. |
| A destructuring default such as `{ taskName = "" }` for one of 92 response fields <!-- 92 more response fields declare the `null` that --> | `row.taskName ?? ""`: a default does not replace `null`. Do not send the `null` back in an update. |
| A field of a webhook payload such as `hourlyRate` of a project, `projectId` of an expense or `clientId` of an invoice, or an item of `excludeDays` as a string only <!-- More fields of a webhook payload can be `null`, as --> | Test for `null` first, for example `expense.projectId ?? undefined`. For `excludeDays`: `typeof day === "string" ? day : day.date`. |
| `clockifyErrorDetail` with the class name and status line <!-- `clockifyErrorDetail` returns Clockify's sentenc --> | `err.statusCode` and `err.name`. |
| Requests without `timeoutInSeconds` | They now stop after 180 s (a read) or 30 s (a write). Set `timeoutInSeconds` for a longer one: your own value still counts. |
| Responses without a size limit | At most 32 MiB for a typed response and 64 KiB for a 429 body. |
| A page walk that went on over repeated or skipped pages | The walk fails. A walk without a finite limit fails after 5,000 requests (`IncompletePagesError`). |
| An exhaustive `switch` over `canPerform` evidence | Add `"derived"`, which is only a refusal. |
| An exhaustive `switch` over `WorkspaceRole` | Add `"admin"`. |
| `whoCanCreateTags` and the two like it as `{ creators, value }` | A string, such as `"EVERYONE"`. |
| A test for the code `invalid_request` after a create with a name that exists | `name_reserved_after_delete`. The CLI and the MCP server give this code too. |
| `ws.work.log` or `ws.work.start` on a billable project without `billable`, or with the `userId` of somebody else in the context <!-- `ws.work.log` and `ws.work.start` make time on a --> | The time is now billable: pass `billable: false` for time that stays off. A `userId` that is not the owner of the credential is refused: use `timeEntries.createForUser`. |
| `invoiceUpdate` with any patch to start charging a tax that the invoice has but does not charge | Patch `visibleZeroFields: ["TAX"]` beside `taxPercent`. Another patch leaves the taxes alone. |
| `runComposition` whose `rolledBack` you take for every earlier create | A create before a step with an unknown outcome now stays, also after a 400, and so does one before a record that stays. Read `rollbackWarnings` (`rollback_skipped`) before you repeat the steps, and reuse what it names. |
| `ws.work.log`, `ws.work.start`, `ws.work.stop` or `resolveIntentRef` with a field that they do not know, such as `projectId` or `startTime` (they ignored it) <!-- `ws.work.log`, `ws.work.start`, `ws.work.stop` and `resolveIntentRef` refuse --> | Pass only their fields: `project: { id }`, `task: { id }`, `tags: [{ id }]`; in `log`, `date` with `time`, or `start`; in a reference, `id` or `name`. An unknown field throws a `TypeError` before any request: `Unknown field "projectId". Use project: { id }.` |

## CLI

| What you had | What to write now |
|---|---|
| `enabled: true` in `webhooks list` for a webhook that Clockify has stopped <!-- `webhooks list` prints `enabled: false` --> | It is `false`; `disabledReasons` has the reason. |
| A `batch` write that was `rejected` after one 429 <!-- `batch` sends a write again when Clockify refuse --> | The CLI now sends it again after Clockify's own rate limit. `rejected` means not applied. |
| `batch --on-error continue` past a 4xx <!-- `batch --on-error continue` no longer continues --> | The batch stops with `unknown`. Read the record back before you send the row again. |
| A script that resends each `rejected` row <!-- `rejected` changed meaning in `batch` output: it --> | Send only `rejected` rows again: a 4xx is now `unknown`. If the row starts or stops a timer or deletes an invoice line, read the timer or the invoice first: the row can now change another record. |
| CLI 0.2.0 with SDK 0.3.0 <!-- This release requires SDK 0.14.x. Install the ne --> | Install the SDK that this CLI needs as its peer. |
| A name that matched an archived or ambiguous record <!-- Names resolve through the SDK’s intent lookup. A --> | Give the ID or the exact active name. |
| `shared-reports update` with another `--type` or `--filter` <!-- `shared-reports update` refuses a `--type` or a --> | Leave out both. For another filter, create a new shared report with `clk115 shared-reports create`. |
| A `grep` for `Status code: 400` or `BadRequestError` in the text of `error` | Read `.status` and `.code` of the JSON: `jq -e '.status == 400'`. The text is Clockify's sentence alone. |
| `--period` of a report, for a user outside UTC | Nothing to write, but totals can change: days, weeks and months are now those of your Clockify profile, and a week starts on your own first day. They were in UTC. |
| `status` or `amount` of `invoices create --json` as `""` or `0` | The fields are missing when Clockify sends none. `invoices list` has them. |
| An option with an empty value, such as `--workspace ""` or `projects list --client ""` <!-- An option with an empty or blank value is a usag --> | Leave the option out. In a shell: `${CLIENT:+--client "$CLIENT"}`. |
| `webhooks create --trigger-source` without `--trigger-source-type` <!-- `webhooks create` refuses `--trigger-source` wit --> | Add the type, such as `PROJECT_ID`. A webhook that you created without it covers the whole workspace: look for `WORKSPACE_ID` in `clk115 webhooks list`, delete it and create it again. |
| CSV columns of `reports summary` and `reports weekly` by number <!-- `reports summary` and `reports weekly` have a `c --> | Read columns by name. A `client` column now stands before `project`. |
| `clk115 log` or `start` without a flag on a billable project <!-- `log` and `start` make time on a billable project --> | The time is now billable. Pass `--no-billable` for time that stays off an invoice. |
| The CSV or `--fields` columns of `reports summary`, `detailed` or `weekly`, such as `_id` or `duration` <!-- `reports summary`, `detailed` and `weekly` print a --> | One row for each group or entry, with names, `hours` and one amount for each currency, such as `amount USD`. An old name in `--fields` gives empty cells and a warning. Read IDs, seconds and minor units from `--json`. |
| An ID or a UTC time in the table of `entries list`, which a pipe gets too <!-- The table of `entries list` shows the name of the --> | The table has names and the time in your Clockify time zone. In a script read `--json` or `--output csv`: they have the IDs and UTC. |
| An amount in cents in the table or the CSV of `invoices list` or `expenses list` <!-- The tables of `invoices list` and `expenses list` --> | It is in major units: `607.86`, not `60786`. In a script read `totalMinor`, in CSV or `--json`. |
| An expense without a flag on a billable project, from `expenses create` <!-- `expenses create --project` makes an expense on a billable --> | The expense is now billable. Pass `--no-billable` for a cost that stays off an invoice. |
| `projects delete`, `clients delete` or `tasks delete` on a terminal <!-- `projects delete`, `clients delete` and `tasks delete` --> | It asks before it deletes an active record. Pass `--yes`. A run without a terminal, or with `--json`, does not ask. |
| `timeoff list` without `--status` <!-- `timeoff list` without `--status` lists the requ --> | Add `--status PENDING`. Without it the list has every status. |

## MCP server

| What you had | What to write now |
|---|---|
| A time without a zone in `clockify_fix_entry`, `clockify_demo_cleanup` or a review, or a plain date in the first two <!-- `clockify_fix_entry` (`start_after`, `start_befor --> | Add `Z` or an offset: `2026-06-01T09:00:00Z`. |
| A `start` or `end` on a day that is not in the calendar in `clockify_entries_list` or `clockify_demo_cleanup`, such as `2026-04-31T23:59:59Z` | The last day of the month: `2026-04-30T23:59:59Z`. |
| A plain `end` date of `clockify_review_day` or `clockify_review_week` <!-- `clockify_review_day` and `clockify_review_week` ta --> | Pass the last day of the range. It counts now: for 1 to 5 December, `"end": "2026-12-05"`, not the 6th. |
| `client` beside a `project_id` in `clockify_create_work_package`, to create the client <!-- `clockify_create_work_package` warns (`project_not --> | `clockify_clients_create`, then `clockify_projects_update` with its `clientId`. |
| `half_day: false` with a `half_day_period`, or `isHalfDay: false` with a `halfDayPeriod` <!-- `clockify_request_time_off` with `half_day_period --> | Leave the half out for a full day. A half alone asks for half a day. |
| Time without `billable` on a billable project, from `clockify_log_work`, `clockify_start_work`, `clockify_switch_work`, `clockify_entries_log` or `clockify_timer_start` <!-- `clockify_log_work`, `clockify_start_work`, `clock --> | The time is now billable. Pass `billable: false` for time that stays off an invoice. |
| `meta.item.quantity` of `clockify_invoices_items_add` <!-- `meta.item` of `clockify_invoices_items_add` has t --> | Divide it by 100. It is the stored quantity now, 150 for 1.5, like the lines in `data.items`. |
| An expense without `billable` on a billable project, from `clockify_record_expense` or `clockify_expenses_create` <!-- `clockify_record_expense` and `clockify_expenses_create` make --> | The expense is now billable. Pass `billable: false` for a cost that stays off an invoice. |
| `data.suggestedActions` of `clockify_review_day` or `clockify_review_week` <!-- `clockify_review_day` and `clockify_review_week` no longer return --> | `next`, which has the same actions. |
| `hourlyRate` or `costRate` in `clockify_projects_memberships_update` <!-- `clockify_projects_memberships_update` no longer takes --> | Add the person, then call `clockify_projects_set_member_rate`. It takes major units: 75 for 75.00, where the old field took 7500. |
| `clockify_time_off_policies_create` without `timeUnit` <!-- `clockify_time_off_policies_create` needs `timeU --> | `DAYS` or `HOURS`. |
| Your own resend after "Too many requests" <!-- Write tools send a write again when Clockify ref --> | Remove it: the server resends what Clockify's own rate limit refused. |
| A retry of a write after a 4xx or 429 reply <!-- A write answered with any Clockify error reply ( --> | Read back first. The recovery is `retryable: false`. |
| An ID list with a blank value <!-- An exact operation tool refuses an empty, blank --> | Send only non-blank IDs: the call is refused before the preview. |
| MCP 0.2.0 with SDK 0.3.0 <!-- This release requires SDK 0.14.x. Install the ne --> | Install the SDK that this server needs as its peer. |
| All access examples from `clockify_status` <!-- `clockify_status` gives a shorter set of access --> | Call `clockify_doctor`. Unknown access is in neither `can` nor `cannot`. |
| A name that selected an archived record or a namesake <!-- Name resolution uses SDK intents. Archived names --> | Give an active ID. An incomplete search selects no write target. |
| An error for a time-off policy name that two policies have, or for a `clockify_fix_entry` search that more than one entry matches | Look for `clarification`: the answer has `ok: true`, `data: null` and the IDs to choose from. Nothing was written. |
| `clockify_shared_reports_update` with another `type` or `filter` <!-- `clockify_shared_reports_update` refuses a `type` --> | Leave out both. For another filter, create a new shared report with `clockify_shared_reports_create`. |
| `clockify_time_off_requests_create_for_user` with both `end` and `days` <!-- `clockify_time_off_requests_create_for_user` ref --> | Send `end` (HOURS policy) or `days` (DAYS policy), not both. |
| `clockify_entries_log` with `start` and `durationSeconds` | Correct now. MCP 0.2.0 ignored the duration and ended the entry at the time of the call: look for entries that are too long. `start` alone is refused. |
| `clockify_invoices_import_time` without `projectFilter.status` | Send `"ACTIVE"` to leave out archived projects. The default takes both. |
| A job without a person that deletes or changes roles through a host with MCP elicitation, or a `ConfirmationStore` of your own <!-- Before a delete or a privileged write (a role, an --> | For the job, set `CLOCKIFY_MCP_UNATTENDED=true`: the server now asks the person before these writes. Add `read(token, scope)` to the store. |
| `null` fields, empty lists, `userId` or `workspaceId` in a row of `clockify_entries_list` <!-- `clockify_entries_list` leaves out the empty field --> | An absent field is empty. Take the two IDs from `meta`. `clockify_entries_get` gives the full record. |
| `clockify_entries_list` read until a page has fewer rows than `pageSize` | Read on while `meta.hasMore` is true. With `start` or `end`, an earlier page can be short. |
| `meta.limit` of `clockify_entity_changes_list` | `meta.pageSize`. Read on while `meta.hasMore` is true. |
| `recommended_tools` in each match of `clockify_operation_guide` | `data.recommended_tools`. The tools of a match are `example_tools`. |
| `dateRangeType` in a report tool <!-- The report tools no longer take `dateRangeType`. --> | Remove it: `dateRangeStart` and `dateRangeEnd` decide the range. |
| A filter for projects, clients, tasks, tags, descriptions, custom fields, billable time, approval or invoicing in `extra` of `clockify_reports_attendance` <!-- `clockify_reports_attendance` refuses `projects` --> | Use `clockify_reports_summary` with these filters. The attendance report always covered everybody and every project, also with them. |
| `file` in `clockify_expenses_create` or `clockify_expenses_update` <!-- `clockify_expenses_create` and `clockify_expenses_update` no longer --> | `clockify_api_expenses_create` or `clockify_api_expenses_update` with the receipt as base64 in `body.file`. |
| `data` of `clockify_users_set_member_rate`, `clockify_projects_set_member_rate`, `clockify_users_set_status` or `clockify_users_invite` as the whole workspace or project; `memberships` in `clockify_workspace_settings`; the rates in `memberships` of a project <!-- The rates of other people are no longer in an answer --> | `clockify_projects_memberships_list` for the rates in a project, `clockify_api_workspaces_get` for those of the workspace. |
| `clockify_start_work` with a `start` in the past while a timer runs <!-- `clockify_start_work` refuses a `start` in the past --> | `clockify_switch_work` with the same input. Earlier calls can have counted hours twice: look for entries that overlap. |

## Testkit

| What you had | What to write now |
|---|---|
| A stopped timer after its project was archived, with `forceProjects` on <!-- A timer whose project was archived after the start --> | Expect 400, or give the timer another project before the stop. |
| A test that expects a late expense on the next day of the `timeZone` <!-- The expense report counts an expense on its day in --> | Expect it on its day in UTC. |
| `taxAmount: 0` for an invoice whose `visibleZeroFields` names a tax <!-- An invoice charges its taxes (`spec/evidence/recor --> | Expect the tax in `taxAmount` and `amount`, or leave it out of `visibleZeroFields`. |
| `amounts: ["HIDE_AMOUNT"]` in the filter of a shared report <!-- A shared report without amounts (`amountShown: "HI --> | Expect `["EARNED"]` after the create and `[]` in the link. |
| 401 or 403 for a wrong body on an operation that is closed to add-ons <!-- A closed operation checks the body before the add- --> | Send a complete body, on a plan that has the operation. |
| A report test that compares a whole row <!-- The detailed, summary and weekly reports of the --> | Compare the fields it needs. Seed entries by their start. |
| 403 for a `HIDE_AMOUNT` report of a role without rates <!-- A role that may not see rates can run a detailed --> | Expect 200. |
| A shared report update that sends part of the visibility <!-- `GET /shared-reports` returns each report as Clo --> | Send every field that must stay. |
| 403 for each entry write below admin with a lock date <!-- With a lock date in the settings, the start of a --> | Only writes before the date are refused; expect 201, 200 or 204 after it. |
| The message "Measured role answer." <!-- A refusal without a recorded text says "unknown: --> | Compare status and code. |
| `locked: false` or 501 for an expense before the lock date <!-- With a lock date, `expenses.get`, `expenses.list --> | Expect `locked: true` and 403 (code 1006) for a member or team manager. |
| `weekStart` of the author in a saved report filter <!-- The saved `filter` of a shared report has `weekS --> | Expect `MONDAY`; another author day answers 501. |
| An add-on token that acted as the owner <!-- A request with an add-on token acts as the token --> | A user token has its viewer's rights. Expect the refusal, or use the installation token after your own check. |
| `sendComponent` with `role` that reused the emulator's user <!-- `sendComponent` and `sendFromComponent` with `ro --> | Expect the person who holds the role. Give seeded viewers `name`, `status: "ACTIVE"` and `roles`. |
| `workspaceRole` `MEMBER` or `TEAM_MANAGER` in a user token <!-- A user token's `workspaceRole` is `OWNER`, `ADMI --> | `OWNER`, `ADMIN` or `REGULAR_USER`; read a manager's role from the API. |
| `backendUrl`, `reportsUrl`, `apiUrl` with `/v1` <!-- All tokens and the `INSTALLED` body name `backen --> | Append `/v1`, or resolve the URL with the add-on SDK. |
| 401 for a user token without the scope <!-- A user token gets 501 when the manifest lacks th --> | The recorded refusal for the owner and a member on nine list reads, else 501 with the scope name. Add the scope, or test 401 with the installation token. |
| Shared reports read with the installation token <!-- `sharedReports.list` answers 403 to the installa --> | Use a user token: the installation token gets 403. |
| `approvals.list` as bare requests of all states <!-- `approvals.list` answers Clockify's items: `{ ap --> | Read `item.approvalRequest`; send `status` for approved requests. |
| Holidays in seed order, oldest first <!-- `holidays.list` and `holidays.listInPeriod` answ --> | Expect Clockify's order; do not assert it above 16 holidays. |
| `GET /user` and weeks that ignored the member profile <!-- A person's first day of the week is the `weekSta --> | Expect `weekStart` of the member profile. |
| Empty `customFields` of a person <!-- The lists of people, a person's managers and the --> | Find a value by `customFieldId`; the order changes. |
| 501 for an approval week outside UTC or another first day <!-- An approval week is the week of the person: `set --> | Send the person's first day, or `approvalPeriod` from `/dates`. |
| Holiday writes that answered 501 or succeeded wrongly <!-- `holidays.create`, `holidays.update` and `holida --> | Expect the recorded replies: 400, 404 or 500 where Clockify refuses. |
| A time-off, holiday or approval write with a partial body <!-- The twin no longer accepts a time-off, holiday o --> | Send a complete body (`timeUnit`, `approve`, `datePeriod`, `days`) and seed managed users. |
| `approvals.submitWithType` that answered 501 <!-- `approvals.submitWithType` answers a submission, --> | Expect success, or 400 `Period already submitted.` |
| A second submission that made or left a request <!-- A second submission of a week takes the pending --> | It takes the pending request; with its type, expect 400 `Period already submitted.` |
| 501 for a week with only time or only expenses <!-- A week with only expenses answers `No time or ex --> | Expect `No time or expenses in this period.` |
| A resubmission of an approved week <!-- A resubmission of an approved week answers 501. --> | Expect 501. |
| Time-off requests with `end` for days, or timestamps <!-- `timeOff.submit`, `timeOff.submitForUser`, `time --> | Send `{start, days}` with a plain date; hours in the recorded date-time form. |
| Time off for a person without Monday to Friday as working days <!-- A time-off request for a user whose member profi --> | Expect 501. |
| The refusal of wrong days or a wrong date in a time-off request for a person who left <!-- A time-off request in days for a person who left --> | Expect 501. |
| `timeOff.list` newest first with the old balance <!-- `timeOff.list` gives the rows, the order and the --> | Expect the latest start first and the current balance. |
| `timeOffPolicies.list` with every policy and archived ones <!-- `timeOffPolicies.list` gives a caller who does n --> | Send `status: "ALL"`; a non-admin sees only its policies. |
| Policies in creation order <!-- `timeOffPolicies.list` has the active policies b --> | Expect them by name, archived ones last. |
| Policy writes that answered 501 or stored what Clockify refuses <!-- `timeOffPolicies.create`, `update`, `updateStatu --> | Expect the recorded 400s; `timeUnit` never changes in an update. |
| `userIds` in request order <!-- The people of a policy and of a holiday (`userId --> | Compare as a set. |
| 501 from `timeOffPolicies.get` for the default policy <!-- The default policy of the twin has `icon`, `auto --> | Expect the policy. |
| 501 for filters of `approvals.list` <!-- `approvals.list` gives the items, the order and --> | Expect items, order and Clockify's refusals. |
| 404 or 501 from `approvals.updateStatus` <!-- `approvals.updateStatus` rejects a request, with --> | Expect Clockify's refusal order; `status.note` is `""` after a withdrawal. |
| 403 for an unknown type in `approvals.list` <!-- `approvals.list` takes several `types`, with com --> | Expect 400; an empty filter counts as none. |
| An item amount with the fraction cut <!-- An item of `approvals.list` rounds the amount of --> | Expect it rounded, half up. |
| 501 for a wrong `period`, type or user in a submission <!-- `approvals.submit`, `submitForUser`, `submitWith --> | Expect Clockify's refusal; `TIMESHEET` and `EXPENSE` are separate requests. |
| 501 for a refused or typed resubmission <!-- `approvals.resubmit` and `resubmitForUser` refus --> | Expect the recorded replies. |
| `approvals.list` that showed a later record at once <!-- An approval request holds the expenses and the e --> | Resubmit the week to add it; a deleted record leaves at once. |
| A negative amount in a balance or assignment update <!-- `balances.update` and `balanceAssignment.updateB --> | Expect 501. |
| A balance assignment deleted through another path <!-- A balance assignment is deleted only through the --> | Use the path of its user and policy. |
| Balances in seed order with a two-ID `id` <!-- `balances.listForPolicy` and `balances.getForUse --> | Expect them by name, with a 24-digit hexadecimal `id`. |
| `balances.update` for an unknown user, or no clamp <!-- `balances.update` leaves out a user that the wor --> | Unknown users are left out; a balance goes to 0 at the least. |
| Balance assignments without `dateRange` or `note` <!-- `balanceAssignment.*` answers each request of th --> | Send `dateRange` for an expiring policy, and a `note` to delete. |
| A team manager seed without `entities` <!-- A team manager whose seeded role lists no `entit --> | Add `roles[].entities`, or expect 501. |
| A date such as `2027-02-30` <!-- A date such as `2027-02-30` answers 501 in the h --> | Use a real date. |
| A holiday with `{"enabled": false}` or `{}` as time entry creation <!-- A holiday whose `automaticTimeEntryCreation` has --> | Leave it out, or give `defaultEntities`. |
| `timeOff.list` with an unrecorded filter, or `start` alone <!-- `timeOff.list` answers 501 for a filter that no --> | Send `end` with `start`; else expect 400 or 501. |
| Another status for an unknown policy <!-- For an unknown policy `timeOff.submit` answers 4 --> | Expect 403 from `submit`, 404 from `submitForUser` for an admin. |
| A team manager withdrawal without a roster <!-- A team manager withdraws the time-off request of --> | List the user in `roles[].entities`. |
| Time-off writes with the module off <!-- With `timeOff.active: false`, every operation on --> | Set `timeOff.active: true`, or expect 403. |
| `tagIds` and `taskId` in an add-on delivery <!-- A time-entry delivery of the add-on emulator has --> | Read `tags` and `task`. |
| One event per change in the add-on emulator <!-- The add-on emulator raises the events that Clock --> | Expect every event that Clockify raised, for example three for a split. |
| A second running timer, or 501 <!-- A timer that starts through `timeEntries.create` --> | The start stops the running entry: assert one, and `TIMER_STOPPED`. |
| A copy of the workspace in `asRole` or `asUser` <!-- A caller of `asRole` or `asUser` sees later chan --> | Expect later changes of `local.workspace`. |
| Deliveries with fewer fields <!-- Deliveries of clients, projects, tasks, invoices --> | Compare the recorded fields; expense `total` is amount times 100. |
| The owner role `OWNER` in `GET /users?include-roles=true` <!-- The default owner holds the role `WORKSPACE_OWN` --> | `WORKSPACE_OWN` (with `WORKSPACE_ADMIN`). |
| Entry list bounds in the listed user's zone <!-- The time-entry list reads `start` and `end` as w --> | Set the caller's `settings.timeZone`; the bounds are the caller's wall-clock time. |
| An entry that starts on `end` <!-- The time-entry list's `end` is exclusive: an ent --> | It is not listed: send a later `end`. |
| 501 from `GET /users?status=ACTIVE` on the default seed <!-- The default seed has workspace members. Each of --> | Seed a user without `memberships` to test the 501; a mock user needs a `WORKSPACE` membership. |
| The mock option `entryListWindow` <!-- The mock server (`createMockClockifyServer` with --> | Delete it; set `userTimeZone`; send a later `end`. |
| An owner write past an input limit or with a taken name, stored <!-- An owner's (API key or add-on installation) writ --> | Expect Clockify's 400. |
| A local 501 for a plan gate <!-- On Free, Basic and Standard the twin answers lik --> | The recorded refusal; pass `planGates: "abstain"` for the old 501. |
| One webhook retry after 34 s <!-- Without `webhookRetryMs`, a refused webhook deli --> | Advance by `MEASURED_RETRY_MS[0]`, or pass `webhookRetryMs`. |
| The installation token's `user` as the workspace user <!-- Add-on tokens follow the claims measured on deve --> | Compare with `addonUserId`; pass `tokenTtlSeconds` for a fixed lifetime. |
| A `timezone` claim in a component token <!-- A component token carries no `timezone` claim un --> | Pass `timezone`; read `addonId` again after a reinstall. |
| An add-on 429 `Too many requests!` <!-- An add-on token's 429 reads `Too many requests` --> | `Too many requests`: match per token type, or the status. |
| A refusal of a webhook without `url` <!-- A webhook create or update no longer needs `url` --> | Assert the stored `null`. |
| Tasks that survive the delete of an archived project <!-- Deleting an archived project also deletes its ta --> | Expect tasks and assignments gone. |
| 501 for model-mode scheduling <!-- In `decisions: "model"`, scheduling assignments --> | Seed the assignments the test reads. |
| Member rates that a role below admin reads <!-- `GET /workspaces/{id}` shows a role below admin --> | Read as an admin, or handle `null`. |
| New records without the recorded extra fields <!-- Entry writes stamp the caller's zone in `timeInt --> | Compare only the fields a test asserts. |
| Replay labels `status-only` and `no-request` <!-- Local replay reports name rows `body-not-retaine --> | `body-not-retained` and `request-withheld`. |
| `clockify-signature` on lifecycle calls, `clockify-webhook-signature` on deliveries <!-- Lifecycle calls send only `content-type`, `trace --> | Verify by `x-addon-lifecycle-token` and `clockify-signature`. |
| A 501 near a bound of an own entry list <!-- A user's own entry list with `start` or `end` ou --> | Send wall-clock bounds (`entryListBounds`) or widen and filter. |
| Answers in a workspace with other working days <!-- In a workspace or for a person that works on oth --> | Give `workingDays` Monday to Friday, send `includeNonWorkingDays`, or expect 501. |
| 403 for a person a manager has through a group <!-- A request of a team manager for a person whom th --> | Give the manager a role for the person, or expect 501. |
| An invoice with a blank currency <!-- A new invoice with a blank currency is refused w --> | Send 1 to 100 characters. |
| `scheduling.list` pages with equal assignments <!-- `scheduling.list` answers 501 to a page before t --> | Send `sort-column=ID`, or one page for the whole list. |
| An inactive member as `status: "INACTIVE"` of the user <!-- A deactivated member is one with an inactive **m --> | `status: "ACTIVE"` with an `INACTIVE` `WORKSPACE` membership. |
| Every custom field on a detailed report row <!-- A row of a detailed report has in `customFields` --> | Give a seeded entry its `customFieldValues`. |
| 501 for user, workspace, webhook and scheduling operations <!-- The twin answers the user, workspace, webhook, s --> | Expect the measured answer. |
| A test that expects 403 from `timeOffPolicies.get` or `balances.listForPolicy` for a team manager, on a policy that holds a person that the manager manages and not the manager <!-- A policy that holds a person whom a team manager --> | Expect 501: no recording shows the answer of Clockify. |
| A test that expects 400 when a project update names its own archived client <!-- An update of a project takes the archived client --> | Expect 200. Another archived client is still refused. |
| Projects by `CLIENT_NAME` with the capital letters first <!-- Projects with `sort-column=CLIENT_NAME` come wit --> | Expect a, b, C, D, after the projects without a client. |
| A project rate with a `since` in the future <!-- A new or an updated project with a rate whose `s --> | Expect 400, or send a `since` that has passed. |
| A project estimate such as `8h` or `08:00`, or a budget as text <!-- An estimate of a project such as `8h` or `08:00` --> | Send `PT8H` or a number; else expect 400, or 501 for a form without a recording. |
| A member who creates a tag or a client while `entityCreationPermissions` keeps it for administrators <!-- `whoCanCreateTags` and `whoCanCreateProjectsAndC --> | Expect 403, or let everybody create it in the settings. |
| An empty list of created records for a seeded record of an unfollowed type, such as `INVOICES` <!-- The list of created records answers 501 for a ty --> | Expect 501. |
| An expense at the edge of an approval period, submitted by a person west of UTC <!-- A submission or a resubmission of expenses answe --> | Expect 501, or put the expense on another day. |
| A new assignment on an archived project, or a copy of one <!-- A new assignment on an archived project is refus --> | Expect 400, or restore the project first. |
| The old number of days after `act("timeOff.update")` with another period <!-- `act("timeOff.update")` with another period coun --> | Expect the working days of the new period. |
| A test that counts `ASSIGNMENT_PUBLISHED` for assignments that were published before <!-- A publication raises `ASSIGNMENT_PUBLISHED` only --> | Expect one event for each draft that the publication published. |
| `asRole` with the emulator's own role and other settings <!-- `asRole` with the emulator's own role throws "Con --> | Give `settings`, `scope` and `recordedSettings` to `createClockifyEmulator`. |
| A seeded time-off request or balance assignment without its policy <!-- Time off abstains where it guessed. A rejection o --> | Seed the policy, or expect 501. |
| `isLocked` of an entry in `local.state.entries` <!-- An entry that was created, changed or stopped bef --> | Read it from a reply. |
| A range on the link of a `WEEKLY` shared report that is not a week <!-- The link of a shared report refuses a range whose --> | Send seven days, or expect 400 with code 501. |
| `totalAmount: null` in a `seedWorkspace` report with several currencies <!-- A report of `seedWorkspace` leaves out an exclude --> | Read `totalAmountByCurrency`; `totalAmount` is a sum without a conversion. |
| A write below owner to an entry before the lock date in `seedWorkspace` <!-- Below owner, `seedWorkspace` with the scenario `l --> | Expect 403 with code 1003, or use an entry after `lockTimeEntries`. |
| A 403 for a project update by `asRole("project_manager")` <!-- A project manager that `asRole("project_manager" --> | Give the person `entities` in `roles`: `[]` for no project. |
