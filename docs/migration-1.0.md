# Migrating to 1.0

Each breaking change of the next release (`@apet97/clockify115-sdk` 1.0.0, with the CLI and the testkit) and what to change. The reason of each change is in the package changelog under "Breaking changes": [SDK](../wrapper/CHANGELOG.md), [CLI](../cli/CHANGELOG.md), [testkit](../testkit/CHANGELOG.md).

## SDK

| Change | What to do |
|---|---|
| The payload types of time-entry deliveries have no `tagIds` and no `taskId`, except `TIME_ENTRY_SPLIT`: no recorded delivery of another event has them. | Read the IDs from `entry.tags` and `entry.task`. |
| `modifiedEntity` of a rate delivery is a membership or a project, and an invoice item of a delivery has an optional `entityIds` in place of `timeEntryIds`. | Check `"userId" in modifiedEntity` before you read the membership. |
| `@apet97/clockify115-sdk/lag` no longer exports its ten timing constants. | Read `policy.lag` from `@apet97/clockify115-sdk/behavior`, for example `policy.lag.uncertainCreate` for `UNCERTAIN_CREATE_SETTLE_MS`. The changelog maps all ten names. |
| A write is never sent again after it was answered, including after a 429, except that `runWrite` (and the plan, CLI, MCP and add-on writers through `resendRefusedWrite`) resends a write Clockify refused with its own `Too many requests` 429, which applies nothing. `classifyWriteOutcome` calls an answered 4xx or 429 `possibly-committed`, not `definitely-failed`. | Read the record back (or use `runWrite` with `readBack`) before you send the write again, and branch on `runWrite`'s `cause` instead of the removed `proxy-rate-limit`. Plan items in this state go to reconcile. |
| `retryMutationMethods` repeats a PUT or DELETE only with observed evidence that repeating it is harmless (`behavior(op).repeatSafe` measured `safe`); every other PUT or DELETE is sent once, and a 429 is never repeated by the transport. | Check `behavior(op).repeatSafe` for the operations you write. Remove the option if you set it only for 429 replays. |
| Reads repeat by the operation's declared effect, and one retry budget covers the typed client and a composed retry policy. | Set `maxRetries` per call if you relied on the two loops spending separate budgets. |
| A required query list (`time-entry-ids`, the entity-change `type`) must hold a non-blank string; an empty list throws `TypeError` before sending. | Check the list before the call, or catch the `TypeError`. |
| `TimeEntry.description` is `string \| null`, `DateTimeInterval.start` is required, and generated response types say `\| null` wherever recordings show `null`, for example `taskName` of a detailed report row. | Handle `null` like a missing value before string or date calls. A default in a destructuring (`{ taskName = "" }`) does not replace `null`: write `row.taskName ?? ""`. A test double of a time entry must set `timeInterval.start`. |
| `page` of `timeOffPolicies.list`, and `page` and `limit` of the three `entityChangesExperimental` lists, are numbers, as in every other list. The text sent to Clockify is the same. | Send `page: 1` instead of `page: "1"`, and delete the cast in a paging helper. `callOperation` refuses the text form. |
| Every time entry type has `type: TimeEntryType`: `REGULAR`, `BREAK`, `HOLIDAY` or `TIME_OFF`, as Clockify documents it. `TimeEntry.type` had `TIMEOFF` and `OVERTIME`, which neither the document nor a recording holds. | Compare with `TIME_OFF`. Delete a branch for `OVERTIME`. |
| `UserDtoV1.roles` is `UserRoleDtoV1[]`: `role` is one of the four recorded codes, and any other field is `unknown`. `RoleAssignmentDtoV1.role`, the reply of `users.giveRole`, is an object `{ id, name, source }`, as recorded, not a string. | Compare `role.role` with `WORKSPACE_OWN`, not `OWNER`. Read `assignment.role?.name` for the code. |
| `isConnectionError` is also true for `ClockifyApiTimeoutError` and for a failed call that `promoteApiError` has not promoted. | Move a separate timeout branch before the `isConnectionError` branch. If that branch repeats the call, let it repeat only a read: after a write ask `classifyWriteOutcome` and read the record back. Check `isClockifyApiError` before you read `body` or `rawResponse`. |
| `clockifyErrorDetail` returns Clockify's sentence alone, without the class name and the status line. | Read `err.name` and `err.statusCode` if you need them. |
| `MAX_WALK_PAGES`, `LAST_PAGE`, `DEFAULT_REPORT_PAGE_SIZE` and `MAX_REPORT_PAGE_SIZE` are typed `number`, not literal types. | Compare at run time or widen your own type to `number`. The values are unchanged. |

The invoice money helpers (`invoiceItemToWire`, `invoiceItemFromWire`, `invoiceUpdate`) behave as before. Their scales are the policies `money.invoiceQuantity`, `money.invoiceUnitPrice` and `money.invoicePercent` of the behavior model, recorded in `spec/evidence/recordings/invoice-units.json`.

## CLI

| Change | What to do |
|---|---|
| `batch --on-error continue` stops at a write answered with an error, and that row's outcome is `unknown`. Only Clockify's own `Too many requests` 429 is different: it applies nothing, so the batch sends the write again. | Read the record back before sending the row again. Expect a batch to stop at the first other error. |
| `shared-reports update` refuses a `--type` or a `--filter` that is not the stored one. Clockify answered 200 and ignored it. | Leave out both. For another filter, create a new shared report with `clk115 shared-reports create`. |
| `rejected` in `batch` output means that the write was not applied. A 4xx answer, `rejected` before, is now `unknown`. | Send only `rejected` rows again. If the row starts or stops a timer or deletes an invoice line, read the timer or the invoice first: the row can now change another record. |

## Testkit

| Change | What to do |
|---|---|
| Time-entry deliveries of `emulateAddon` have no `tagIds` and no `taskId`, except `TIME_ENTRY_SPLIT`. A rate change also raises `PROJECT_UPDATED`, a split raises three events and an undo two, as recorded. | Read `tags` and `task` in the handler. Expect the events that `ADDON_EMULATOR_EVENTS` names. |
| The start of a timer stops the caller's running entry. | Assert one running entry and `TIMER_STOPPED`. Start timers at the time of the twin's clock: `local.now()`, or set `now`. |
| An add-on token's 429 reads `Too many requests`, an API key's `Too many requests!`. | Match the message per token type, or the status 429 alone. |
| A webhook create or update no longer needs `url` and `triggerSource`; a missing URL is stored as `null`. | Assert the stored `null` instead of a refusal. |
| Deleting an archived project also deletes its tasks and assignments. | Expect them gone after the delete. |
| In `decisions: "model"`, scheduling assignments are answered from local state. | Seed the assignments a model-mode test reads. |
| Non-admin workspace reads show member `costRate` (and, with `onlyAdminsSeeBillableRates`, `hourlyRate`) as `null`. | Read rates as an admin, or handle `null`. |
| `GET /users?include-roles=true` gives the default owner the recorded code `WORKSPACE_OWN` instead of `OWNER`. | Compare with `WORKSPACE_OWN`, as against Clockify. |
| New records carry the recorded extra fields: entry `timeInterval.timeZone`, project and task null rates, client `currencyId` and `currencyCode`. | Compare only the fields a test asserts. |
| Replay reports say `body-not-retained` and `request-withheld` instead of `status-only` and `no-request`. | Rename the two labels in report consumers. |
| Lifecycle calls no longer carry `clockify-signature`, and webhook deliveries no longer carry `clockify-webhook-signature`. | Verify a lifecycle call by `x-addon-lifecycle-token` and a delivery by `clockify-signature`. |
| An entry list reads `start` and `end` as wall-clock times in the caller's time zone, for the caller's own entries and for another user's. Before, another user's list outside UTC answered 501 near a bound, and the listed user's zone decided. | Send a local window's bounds with `entryListBounds`, or widen the window and filter by `timeInterval.start`. Set the caller's `settings.timeZone` in a test that checks a window. |
| The default users each hold one active `WORKSPACE` membership, so `GET /users?status=ACTIVE` and `?memberships=WORKSPACE` answer 200 on the default seed instead of 501. The mock server filters `status` by that membership. | Seed a user without `memberships` to test the 501. Give a user that a mock test adds a `WORKSPACE` membership when the test filters by `status`. |
| The mock server (`createMockClockifyServer` in role mode, `seedWorkspace`) reads an entry list's `start` and `end` as the twin does: in the caller's time zone, with an exclusive `end`. The option `entryListWindow` is removed. | Delete `entryListWindow`. Set `userTimeZone` for a caller outside UTC. Send an `end` after the last entry's start. |
