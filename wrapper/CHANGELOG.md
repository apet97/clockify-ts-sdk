# Changelog

All notable changes to `@apet97/clockify115-sdk` are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/), and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

Next release: 1.0.0, because of the breaking changes below. [`docs/migration-1.0.md`](../docs/migration-1.0.md) collects them with what to change.

### Added

- `sharedReportConflicts(client, report, { type, filter })` in `@apet97/clockify115-sdk/updates` names the parts of a type and a filter that a shared report does not have, such as `["filter.dateRangeStart"]`. Clockify keeps both for the life of a report: an update with other values answers 200 and changes neither (recorded as the owner for the type and 26 parts of the filter, as an administrator for the start: [`live-link-parts.json`](../spec/evidence/recordings/live-link-parts.json), rows 17 to 77). Ask before an update, and create a new shared report for another filter.
- The bodies of `sharedReports.create` and `sharedReports.update` have `fixedDate`, `visibleToUsers` and `visibleToUserGroups`. An update resets each of them that it leaves out ([`omissions-sharedreport-admin.json`](../spec/evidence/recordings/omissions-sharedreport-admin.json), rows 14 to 23), and `sharedReportUpdate` carries them.
- `Operation.actsOnCurrent`, `currentRecord(operation, input)` and `matchOperation(method, path)` in `@apet97/clockify115-sdk/operations`. `actsOnCurrent` marks the four writes that do not name the record that they change: `timeEntries.create` and `timeEntries.createForUser` without an `end`, `timeEntries.updateForUser` (a stop) and `invoiceItems.delete`. After a pause, the running timer or the invoice line at that position can be another one, so read it again before you send such a write once more. `currentRecord` answers for one request. `matchOperation` finds the operation of a raw request.
- `visibleCustomFieldRefusal(body, fields, customFieldId?)` and `VISIBLE_CUSTOM_FIELD_LIMIT` in `@apet97/clockify115-sdk/input-limits`: Clockify refuses a sixth visible custom field for time entries (400, code 4033). Fields for users do not count. `userGroups.create` and `userGroups.update` have their measured name limits: a name is required and has at most 100 characters.
- `paginatedList(...).collect()` sets `partial: true` when a page was partial, short or oversized. `undeliveredWebhookEvents` takes `onPartialPage`. `listExpensesFiltered` adds `EXPENSE_PARTIAL_PAGE_WARNING` to its warnings.
- `classifyWriteOutcome` does not answer `definitely-failed` for a write that was sent. Before, a policy could throw an object that the caller also used as an abort reason, and a sent call that was aborted with it read `definitely-failed`. A call that began a dispatch now removes the "not sent" mark from what it rejects with. A policy that throws a fresh error for each refusal, as `writeGuard` does, is not affected.
- `behavior("timeEntries.listForUser").effect` holds two observed claims, `.filter.start` and `.filter.end`. Clockify turns each bound of the time-entry list into UTC and reads the digits as wall-clock time in the caller's time zone. `start` includes an entry that starts on it and `end` does not. Digits in an hour that a clock change skips or repeats take the UTC offset before the change. Both claims were `unknown`. The model now verifies them against 108 recorded lists (`spec/evidence/drift/time-entry-list-*-2026-12-21.json`, `scripts/model/windows.mjs`). A claim context has a new field, `callerTimeZone`. The `seen` of each claim names the measured callers (Etc/UTC and Europe/Belgrade, the API keys of five roles and one add-on token installed by the owner), and `inContext(claim, { callerTimeZone })` answers `inferred` for any other time zone.
- `workspace.entries.inPeriod({ users, period })` on a scoped client, and `entriesInPeriod(timeEntries, { users, period }, options)` in `@apet97/clockify115-sdk/dates`, give each time entry of the users that starts in a period, once, in every time zone. A period is a `localPeriod(...)` or any `{ start, end }`. Use it instead of a window to `timeEntries.listForUser`, whose `start` and `end` Clockify reads as wall-clock time in the caller's time zone.
- `@apet97/clockify115-sdk/helper-operations.json` names, for each exported helper that takes a scoped resource, the operations that it calls, and the operations that read a time window as wall-clock time with the helpers to use instead. `create-clockify-addon` reads it, so an add-on that reaches `timeEntries.listForUser` only through a helper passes its operation check. `scripts/generate-helper-operations.mjs` generates it.
- A write-policy stage in every client. `createClockifyClient({ writePolicy })` (and `new ClockifyApiClient({ writePolicy })`) takes a `WritePolicy`: a function that the client calls once for each call that is not a read, after the call's own path and query checks and before anything is sent. It gets a `WriteRequest`: `{ kind: "operation", operationId, pathParams, queryParams, body }` for a client method and `{ kind: "raw", method, path, queryParams, body }` for `client.fetch`. What it throws refuses the write: the call rejects with that error, nothing is sent, and `classifyWriteOutcome` answers `definitely-failed`. It does not run again when the SDK repeats the request. `writeGuard(() => client, { onWarning })` is the policy the CLI and the MCP server use: `checkPlan` and `checkSettings`, then `checkRole` for the caller's measured role. It throws `PlanUnavailableError`, `SettingsConflictError` or the new `RoleDeniedError` (`code: "role_access_restricted"`, `denial`, `source`, `recovery`). It reads the plan, the settings, the caller's role and the custom fields once for each workspace and keeps them for 60 seconds, or until the client changes a custom field or a role; a refusal is made only on facts read for that call, so when kept facts refuse, they are read again first. A fact that cannot be read, a hidden or unmeasured role and an unmeasured role cell do not refuse a write; an unmeasured cell is reported once through `onWarning`. A timer that Clockify starts and then refuses to stop is sent, and `onWarning(text, timer)` reports each one: it lacks a field the workspace requires (`timer.missing`), or it starts before a lock date that binds the caller. A raw write is judged as the operation whose method and path it matches (of two templates that fit, the one with the literal segment), and is sent unchecked when it matches none or its body cannot be read. `decideWrite(operation, input, facts)` is the decision alone, a pure function that returns `{ kind: "allow", warnings, timer }` or `{ kind: "refuse", error }`. The measured lock-date refusal (403 code 1003) applies only to an entry that starts before the lock date: the start of a new entry with an end and, for an update or delete, the stored start read with `timeEntries.get`; a start or lock date without a zone warns instead. The Force timer refusal (403 code 4030) applies only to a new entry of the caller that has an `end`.
- `timeEntriesBulkUpdate` in `@apet97/clockify115-sdk/updates` (`body(current, entries)` and `apply(client, ref, entries)`) builds the bulk time-entry PUT (`timeEntries.startTimer`) so that it keeps each entry's description. Measured with the admin, team manager, project manager and member keys: an entry sent without `description` has it reset to `""`. An entry without one carries its stored description (`apply` reads it first); a record without one throws `UnsafeUpdateError` and nothing is sent. `operations show timeEntries.startTimer` names it as the safe update.
- Observed `repeatSafe` claims for 112 operations, measured by sending each write twice in the developer workspace with the owner's API key, and for tag, client, time entry and report operations with the admin, team manager, project manager and member keys too. `behavior(op).repeatSafe` carries the repeat's answer (`{ status, code }`). With `retryMutationMethods` (or `PUT`/`DELETE` in `retryPolicy.retryableMethods`), a PUT or DELETE measured `safe` is now sent again after a retryable answer; one measured `unsafe` is sent once. A repeated write whose later attempt fails classifies as `possibly-committed`.
- `@apet97/clockify115-sdk/input-limits` holds Clockify's measured input limits, with its exact refusal, for the writes that add-ons use most (time entries, projects, tasks, tags, clients, custom fields, expenses, invoices, holidays and time off). `inputLimitRefusal(operation, body)` returns `{ status, code, message, at }` for the first refused value, for example `Tag name cannot be longer than 100.` at `body.name`. `inputLimitProblems` gives it as an input problem line. `operationInputProblems` and `callOperation` now check these after the schema checks, before they send:
  - Trimmed names that are blank or too long, `<` or `>` in a tag name, and empty ID or user lists.
  - Rates below 0 or past int32, budgets below 0, payments below 1, tax outside -100..100, balances above 10000, more than 3 cc emails, and colors that are not `#rrggbb`.
  - Dates without seconds and a zone (of time entries, the stop of a timer, expenses, invoices, and the `since` of a rate on a project or of its member), ends before starts and entries over 999 hours.
  - Duplicate names need the workspace's records, so Clockify refuses them. Measured live (spec/evidence/recordings/input-limits.json, input-limits-more.json).
- Plan awareness. `planGuard(client, workspaceId)` reads the workspace's `featureSubscriptionType`, `features` and `workspaceSettings` once. Then `check(action, input)` and `call(action, input)` refuse before they send:
  - `PlanUnavailableError` (`code: "plan_feature_unavailable"`, `requiredPlan`, `features`, `answer`) for a call that the plan cannot do, including the owner-stated rule that a Free project PUT must send `isPublic: true`. `answer` is what Clockify would reply, labelled `recorded` or `inferred` (another request of a feature whose recorded requests all got the same reply, another plan, or a request that lacks two features, because each recording holds one). It is undefined when no recording shows it.
  - `SettingsConflictError` (`code: "settings_conflict"`) for a call that a switched-off feature refuses (403 code 501 Access Denied), an end time on a new entry of the caller under Force timer, and a finished entry without a project, task, tag or description that the workspace requires. Clockify starts a timer without such a field and refuses to stop it until the field is set, so `check` lets the start pass and returns a `TimerWarning` (`reason`, `missing`, `text`).
  - `checkPlan`, `checkSetting`, `checkSettings`, `featureAvailable`, `planFeatureFlags`, `settingsForPlan`, `normalizePlan` and `workspacePlanFacts` are the same rules without a client. `unavailableAnswer(feature, cause, need?, plan?)` gives the `answer` for a feature that the plan lacks or a switch turned off, and undefined when no recording shows one. `planFeatureFlags` gives the list that a recorded workspace on `FREE` or `ENTERPRISE` carried, and the documented flags for a plan between them.
  - The matrix is now `spec/model/plans.json`, a behaviour-model input. It also lists each of the 90 official Feature flags and 69 `WorkspaceSettingsDtoV1` settings by plan, and the recorded answers for an unavailable feature ([`spec/model/plans.md`](../spec/model/plans.md)).
  - The answers on a plan come from a live `FREE` workspace (`spec/evidence/plan-free-20261222.json`): 400 for a new billable project, report exports, a detailed or summary report over 40 days, shared reports and the attendance report, and 403 for private projects, rates, estimates, templates, invoices, expenses, time off, holidays, scheduling and custom fields. That workspace accepted a user group, a billable task, a task estimate, project members, the detailed expense report and a summary report of earned amounts, so the matrix does not gate them.
  - `planEntity(action, input, current?)` reads the conditions of the matrix from the request, also a report's amounts, status filters, rounding, time audit, groups, custom fields and a range of more than 31 days. It does not read the caller (`subject`), the entries that a bulk update replaces, or the days of a report with a relative `dateRangeType`. With the stored record it tells a change from a kept value, a rate by its amount.
- `canPerform` and `Workspace.withSettings` read a FeaturePlan name by its leading tier word: `ENTERPRISE_YEAR_2021`, which the developer workspace returns, is Enterprise, and `STANDARD_2021` is Standard. Before, they were unknown, so a real workspace got no plan check.
- `@apet97/clockify115-sdk/dates` reads time in a user's own day, week or month.
  - `localPeriod(day, { timeZone, period, weekStart })` returns the local `day`, `week` (from `weekStart`, default `MONDAY`; pass the user's own `settings.weekStart`) or `month` that holds `day`, as `{ from, through, timeZone, start, end }`. `from` and `through` are inclusive local days, so it is a `reportQuery` range. `start` and `end` are the UTC instants that start the first day and the day after the last (end exclusive), so it is an entry window.
  - `dayIn(instant, timeZone)` is the local day of an instant, such as today in the user's zone.
  - `entriesStartingIn(timeEntries, userId, window, options)` yields every entry of a user that starts in the window, running ones included. It pages `timeEntries.listForUser` with `entryListBounds` and keeps what `entryStartsIn` accepts. It takes the `timeEntries` of a scoped client or of an add-on handler (`ctx.clockify.timeEntries`). A window's own instants as `start` and `end` miss entries, because Clockify reads them on the user's clock.
- `approvalPeriod(day, { timeZone, weekStart }, period)` in `@apet97/clockify115-sdk/dates` gives the approval period that holds a day: the `periodStart` to send, and the days and instants that the request covers. A week begins on the person's week start, not the workspace's. `coveredApprovalPeriod(startDay, person, period)` says which period Clockify covers for a `periodStart` on a UTC date. All 60 recorded weeks fit ([`live-approval-weeks.json`](../spec/evidence/recordings/live-approval-weeks.json), [`live-approval-week-edges.json`](../spec/evidence/recordings/live-approval-week-edges.json)). `SEMI_MONTHLY` and `MONTHLY` are inferred. The helper counts the 15th to the first half of the month; the settings page of Clockify names the 1st and the 15th, which suggests the second half.
- `@apet97/clockify115-sdk/behavior` gives the generated behaviour model at run time. `behavior(operation)` returns the compact view of one operation (`effect`, `clears`, `lag`, `pageSize`, `errors`, `nullability`, `repeatSafe`), each item with its claim ID and evidence label, without evidence. `policy` holds every SDK choice, deeply frozen. `weakestLabel` orders the labels `observed`, `documented`, `owner-stated`, `inferred`, `unknown`. `inContext(claim, context)` returns the claim for a context: an observation made only on TRIAL is `inferred` for ENTERPRISE, and a claim whose role or setting condition differs returns `undefined`. An unknown operation is a compile error.
- `@apet97/clockify115-sdk/semantic` is one semantic data layer.
  - `SEMANTIC_CATALOG` names the entities, dimensions and metrics (`duration`, `billableDuration`, `earned`, `cost`) with their grain, unit, currency, rounding and time-zone rules. `entryFacts` (API entries and sync mirrors), `reportRowFacts` (detailed report rows) and `feedRowFacts` (data feed rows) extract the same facts, and `measure(metric, facts, { groupBy, timeZone })` aggregates them by day, project or user.
  - Money is `{ currency, amount }`. Totals stay per currency, and `addMoney` throws `CurrencyMismatchError` across currencies. Sums are exact until `presentMoney` rounds once, half away from zero.
  - An unknown rate, currency, billable flag or duration stays unknown, never zero: a group with unknown members reports `complete: false`, the unknown count and its reasons, `seconds: null` and an empty `money`, with the known part in `knownSeconds` and `knownMoney`.
  - Grouping by `day` needs an explicit `timeZone` (the workspace or user zone of Clockify's reports) and throws without one. An unknown `groupBy` throws, and `dayOf` refuses an instant without `Z` or an offset.
  - `feedRow` and `feedCsv` give flat JSON and CSV rows with empty cells for unknowns. `reportMoney` reads report totals into the same `Money` shape.
- `SEMANTIC_CATALOG` also defines `entries` (a count, running entries included), `profit`, a `client` dimension, a `label` for each metric and a `summary` descriptor. `profit` is earned minus cost: a non-billable entry's profit is minus its cost, it is unknown when either is unknown, and `conflict` when they are in different currencies. `summary` says where the summary report carries each metric (`amountShown`, and the field of totals and of groups) and each dimension's `summaryGroup`, so a report-backed feed reads its metrics from the same catalog. `MetricGroup.count` holds the entries count. `UnknownReason` adds `not-reported` (the source left the value out) and `conflict` (sources or currencies disagree).
- Plans explain themselves: `describePlan(plan)` returns approval text such as `This will create 40 projects and change 3 rates.` and one line per item with old and new values. It sends nothing.
- `ws.apply` settles uncertain items by reading Clockify (`readBack`, default on). A complete search on the identity fields matches a create (name, client, interval and description for entries), its patch matches an update, and a read or a list search matches a delete.
  - An update or delete found applied: the journal is committed and the item reports `resolution: "read-back"`. A create with one new matching record stays `reconcile` with that record as `candidate` (see Changed).
  - Confirmed not applied (a settled, complete, empty search, or old values still shown): it is sent once more.
  - Ambiguous, unreadable or changed by someone else: it stays `reconcile` with a `reason` and is never resent.
  - A `pending` record can belong to a live worker, so it is read only with `recoverPending: true`, for a restart after a crash, and only when it is older than the write deadline plus the lag wait (see Changed). `lag` sets the waits; the default is the behaviour model's policy.
- `ws.reconcile(plan)` and `ws.apply(plan, { report: true })` return a reconciliation report. Each item has the desired fields, the journal state, the observed record and a verdict: `match`, `drift`, `missing`, `not-applied` or `unknown`. `converged` is true when every item matches. It sends reads only.
- `createSQLitePlanJournal(db)` from `@apet97/clockify115-sdk/plan` keeps the plan journal in a caller-owned `node:sqlite` database, so workers in several processes share it and a restarted worker resumes from it.
- `@apet97/clockify115-sdk/behavior-model.json` is the whole model with its evidence, and `@apet97/clockify115-sdk/behavior-model.schema.json` its draft 2020-12 schema. The build checks the bundle against the schema and the digests of the official snapshot and recording registry it names.

### Breaking changes

- `timeOffPolicies.create` needs `timeUnit` (`CreateTimeOffPolicyRequest.timeUnit` is no longer optional), and the input check names it when it is missing. Clockify's document calls it optional, but Clockify refuses a create without it with 400 ([`live-policies.json`](../spec/evidence/recordings/live-policies.json), rows 59 and 60). Migration: send `"DAYS"` or `"HOURS"`.
- `isConnectionError` is true for `ClockifyApiTimeoutError`, and `isConnectionError` and `isAbortError` are true for an error that `promoteApiError` has not promoted yet. Each guard now agrees with `classifyClockifyError`, which calls all of these `connection_error` or `aborted`. Before, a client timeout was neither a connection error nor an API error, so a handler that asked both guards missed it. `isClockifyApiError` stays false for a timeout: no reply came. Migration: `isConnectionError` narrows to `ClockifyConnectionError | ClockifyApiTimeoutError`, so check `isClockifyApiError` before you read `body` or `rawResponse`. A handler that repeats the call on this error may repeat only a read: after a write ask `classifyWriteOutcome` and read the record back.
- The roles of a user have a type. `UserDtoV1.roles` is `UserRoleDtoV1[]`, whose `role` is `WORKSPACE_OWN`, `WORKSPACE_ADMIN`, `TEAM_MANAGER` or `PROJECT_MANAGER`, the four codes in the recordings. The recordings keep no other field of a role, so another field reads as `unknown`. `RoleAssignmentDtoV1.role`, in the reply of `users.giveRole`, is `RoleDtoV1` (`id`, `name`, `source`), as recorded and documented, not a string. Migration: read `assignment.role?.name` where the code used `assignment.role`.
- `TimeEntry.type` is `TimeEntryType` (`REGULAR`, `BREAK`, `HOLIDAY`, `TIME_OFF`), as on every other time entry type. It listed `TIMEOFF` and `OVERTIME`, which neither the official document nor a recording holds, and not `TIME_OFF`. The recordings hold only `REGULAR` and `BREAK`; the type comments say so. The change feed accepts an entry of type `TIME_OFF`, where it stopped with an error before. Migration: compare with `TIME_OFF`.
- `page` of `timeOffPolicies.list`, and `page` and `limit` of `entityChangesExperimental.listCreated`, `listUpdated` and `listDeleted`, are `number`, not `string`, as in every other list. One paging helper now type-checks for all lists. The query text is the same: the recordings hold it as `page=1` and `limit=50`. `operationInputProblems` and `callOperation` check for an integer. Migration: send `page: 1` instead of `page: "1"`.
- The payload types of time-entry deliveries no longer have `tagIds` and `taskId`, except `TIME_ENTRY_SPLIT`. No recorded delivery of another event has them, also when the entry has tags and a task: Clockify sends them as records. Read `entry.tags` and `entry.task`, which each event has. The payload of `TIME_ENTRY_SPLIT` has both fields, null for an entry without a task or without tags, and `decodeWebhookPayload` refuses a split without them. Code that read the two fields got `undefined` for each customer; it now fails its type check.
- `modifiedEntity` of `BILLABLE_RATE_UPDATED` and `COST_RATE_UPDATED` is the membership or the project. Only the membership has a `userId`: check `"userId" in modifiedEntity` first.
- An invoice item of a delivery has an optional `entityIds` in place of the required `timeEntryIds`, which no recorded item has.
- `behavior(operation)` from `@apet97/clockify115-sdk/behavior` lists fewer claims for the admin, team manager, project manager and member roles. It keeps every claim that holds without a role or for the owner's API key, and of the other roles only their verdicts: each role's `repeatSafe` claims and whether its call was answered (`<operationId>.answered.<role>` in `errors`). The other per-role rows (their probe outcomes and messages, nullability, lag, `clears`, page sizes and echoes) are no longer in the entry; read them from `@apet97/clockify115-sdk/behavior-model.json` (`spec/model/behavior-model.json`). So `inContext(claim, { role: "admin" })` no longer finds, for example, an admin's measured nullability. The `Claim` and `ClaimContext` shapes, the owner's claims, `repeatSafe[0]`, the `.effect` claim and the update builders' measured fields are unchanged. The per-role rows had grown the entry from 206356 to 1935623 bytes; it is now about 166 KB.
- `tags.update` requires `body.name` and `timeEntries.update` requires `body.start` in the types. Both are replace-style PUTs that Clockify refuses with 400 without the field, measured live on 2026-12-20 (`spec/evidence/recordings/replace-updates.json`: "Tag name is required", and the `[start]` validation message for an entry). Migration: read the record and build the body with `tagUpdate.body(current, changes)` or `timeEntryUpdate.body(current, changes)` from `@apet97/clockify115-sdk/updates`, or send the current name or start yourself.
- `@apet97/clockify115-sdk/lag` no longer exports its ten timing constants. The values now come from the generated behaviour model: read `policy.lag` from `@apet97/clockify115-sdk/behavior`. Before: `import { UNCERTAIN_CREATE_SETTLE_MS, ABSENCE_CONFIRM_MS } from "@apet97/clockify115-sdk/lag"`. After: `import { policy } from "@apet97/clockify115-sdk/behavior"` and `policy.lag.uncertainCreate`, `policy.lag.absence`. The rest map as `NOT_FOUND_PAUSE_MS` to `notFoundPause`, `NOT_FOUND_REPEATS` to `notFoundRepeats`, `NEW_ENTRY_SETTLE_MS` to `newEntry`, `RATE_RECHECK_MS` to `rateRecheck`, `FINAL_CHECK_SETTLE_MS` to `final`, `DELETED_CONFIRM_MS` to `deletion`, `RATES_SETTLE_MS` to `rates` and `RATE_READS` to `rateReads`. The values and the waits `createClockifyLag` and `resolveUncertainWrite` make are the same.
- A write is never sent again after it was answered, including after a 429 with Clockify's `Too many requests!` or `Too many requests` (AM-4). A later change (under Changed) makes `runWrite` and `resendRefusedWrite` send a write again after Clockify's own refusal, which applies nothing; the transports still never do. Before, an opted-in PUT or DELETE (`retryMutationMethods`) repeated after a matched 429, and `classifyWriteOutcome` called a matched 429 or any other 4xx `definitely-failed`. Now only a failure that provably never left the SDK is `definitely-failed`; every answered write is `possibly-committed`. `runWrite` reports cause `rate-limited` (with `retryAfterMs`) or `error-reply` (with `code` and `serverCode`) and the `refused` reason `not-sent` only; `proxy-rate-limit` is gone. `operationReceipt` gives `replaySafe: false` for these replies, and a plan item answered with 429 or 4xx is left to reconcile instead of `failed`, so applying the plan again does not resend it. Consequence: a caller that resent on `definitely-failed` after a 4xx now reads the record back first. Migration: read back (or use `runWrite` with `readBack`) before deciding to send again; branch on `cause` instead of `proxy-rate-limit`.
- `retryMutationMethods` now permits repeating a PUT or DELETE only when the behaviour model has observed evidence, for that operation and the caller's token type, that repeating it is harmless. The observed `repeatSafe` claims (under Added) supply that evidence; an operation without a `safe` claim is sent once, and raw `client.fetch` writes are never repeated. Migration: none needed; remove the option if you set it only for 429 replays.
- Reads repeat by the operation's declared effect, so an identified report POST is a read: it uses the read deadline and repeats on transient failures. One budget covers the typed client and a composed retry policy: a per-call `maxRetries` fixes it, otherwise it is the larger of the client and policy budgets. Before, the outer and inner loops each spent their own budget.
- A required query list (`time-entry-ids` of `timeEntries.deleteMany`, `type` of the three entity-change lists) must hold at least one non-blank string after request options merge. Before, an empty, blank or erased list (for example `queryParams: { "time-entry-ids": [] }`) was sent. Now the typed client throws a `TypeError` and `operationInputProblems` reports `query.<name> needs at least one value, and none may be blank`, before any request. Migration: send at least one ID.
- `TimeEntry.description` and `TimeEntriesTimeEntry.description` are `string | null`. Clockify returns `null` for an entry without a description, as 1,717 recorded write responses show. Handle `null` before you call a string method.
- `DateTimeInterval.start` is required, because each of the 41,645 recorded time entries has a start. A test double of a `TimeEntry` must set `timeInterval.start`.
- Generated response types now say `| null` wherever the behaviour model records Clockify returning `null`. Before, `spec/model/sdk-refinements.json` dropped 22 of these nulls (and 20 more corrected facets) without evidence, so a running timer's `timeInterval.end` was typed `string` although recordings show `null` on every running entry. Changed fields, now `T | null`: `TimeIntervalDtoV1` `end` and `duration`; `TimeEntriesTimeIntervalDto.duration`; `TimeEntryDtoImplV1` `description`, `projectId`, `taskId`, `tagIds`; `TimeEntryWithRatesDtoV1` `projectId`, `taskId`, `tagIds`; `TimeEntryWithRatesDtoV1` `costRate` and `hourlyRate`; `ExpenseDtoV1` `fileId`, `projectId`, `taskId`; `AssignmentListItem.taskId`; `SchedulingAssignment` `taskId` and `recurring`; `ProjectTaskTupleDto.taskId`; `Project` `duration`, `costRate`, `hourlyRate`; `Task` `duration`, `costRate`, `hourlyRate`; `CustomField.description`; `CustomFieldDtoV1.description`; `HolidayDetailsDto` `users`, `userGroups`, `automaticTimeEntryCreation`; `Policy` `projectId`, `userIds`, `automaticTimeEntryCreation`; `TemplateDtoImpl.weekStart`; `InvoiceDtoFull.paid`; `WorkspaceSettingsDtoV1` `lockTimeEntries`, `lockTimeZone`, `automaticLock`; `Workspace`, `MembershipDtoV1`, `UsersMembershipDtoV1`, `WorkspacesMembershipDtoV1` and `TimeEntryInfoDto` `costRate` and `hourlyRate`; the items of `DetailedReportResponse.totals`, `SummaryReportResponse.totals` and `SharedReportData.totals`; and `CustomFieldValue`-typed fields (`workspaceDefaultValue`, `defaultValue`, `value`) of the custom field types and requests. A reference to a schema the model declares nullable now carries `| null` at every use. Other corrected facets now published: `EntityCreationPermission` is `string` (1,647 recorded replies carry the rule name, not an object); `WorkspacesFeature` lists the 11 values Clockify added on 18 December (`ACTIVITY_MONITORING`, `CUSTOM_ROLES`, `DEFAULT_BILLABLE_PROJECT`, `KIOSK_PHOTO_CAPTURE`, `MONTHLY_OVERTIME_CALCULATION_PERIOD`, `SCHEDULING_BILLABLE_AND_COST_AMOUNT`, `TASK_COST_RATES`, `TASK_HOURLY_RATES`, `TIME_ENTRY_ROUNDING`, `TOIL`, `WEEKLY_OVERTIME_CALCULATION_PERIOD`); `CustomFieldValueDtoV1.value` is `unknown` and `TimeEntriesCustomFieldValueDto.value` is `unknown | null`. Migration: test for `null` as well as `undefined` (`entry.timeInterval?.end == null` means running; `entry.tagIds ?? []`; `entry.projectId ?? undefined` where a `string | undefined` is needed), and don't treat `!== undefined` as "has a value". A `switch` over `WorkspacesFeature` that is checked for exhaustiveness needs the new values. `reportTotals()` keeps its `TimeEntryReportTotals[]` return type and drops null rows.
- `HolidayDto` `projectId` and `taskId`, `ProjectAssignmentsTotal.taskId` and `SchedulingProjectsTotalsDtoV1.taskId` are `string | null`. Developer-workspace recordings of 2026-12-19 show Clockify returning `null` there: a holiday without automatic time entry creation, and project totals without a task. Migration: test for `null` as well as `undefined` (`holiday.projectId ?? undefined`).
- 90 more response fields declare the `null` that Clockify sends. In a project with `strict` or `strictNullChecks`, code that allows only for a missing value no longer type-checks. Before, it compiled and threw: a default replaces only `undefined`, so `const { taskName = "" } = row` and then `taskName.trim()` failed on a row of the detailed report without a task. Each field has a recording that shows the `null`, and a check over all recordings keeps the types so. Migration: handle `null` like a missing value, for example `const taskName = row.taskName ?? ""`, or `row.taskName ?? undefined` where your own type allows only `undefined`.
  - Projects, tasks and custom fields: `estimateReset` (`null` in every recorded project that has the field) and `budgetEstimate` of a project, `resetOption` of its time estimate, `estimate` and `resetOption` of its budget, `assigneeId` and `budgetEstimate` of a task, and `placeholder` of a custom field. Do not send the `null` back in an update.
  - Reports: `approvalRequestId`, `projectId`, `taskId` and `taskName` of a detailed row, `approvalRequestId` and `projectId` of an expense row, `clientName` and `amount` of a summary group (`amount` with `HIDE_AMOUNT`), `_id` of a group in a shared report, and the `name` of a shared report.
  - The filter of a stored shared report is a type of its own, `SharedReportStoredFilter`: the part for another report type is `null`, and so can `auditFilter` be. No recording shows that a request may send `null` there, so take the parts with a value out of it before you send it back.
  - Approvals: the `note` of a status, `approvalRequestId` and `task` of an entry, and `approvalRequestId`, `currency`, `detailedApprovalStatus`, `fileId`, `fileName` and `task` of an expense.
  - Expenses and invoices: `category`, `project`, `task`, `notes`, `fileId` and `fileName` of an expense; `billFrom`, `clientAddress`, `clientId`, `clientName`, `companyId`, `note`, `subject` and `paid` of an invoice; `amount` and `note` of a payment; `invoicingInfo.invoiceId`.
  - Time off: `approve`, `automaticAccrual`, `color`, `icon`, `negativeBalance` and `userGroupIds` of a policy, `note` and `halfDayHours` of a request, `note`, `changedAt` and `changedByUserId` of its status, the default project and task of a policy and a holiday, and the `color` of a holiday.
  - Scheduling: `note`, `startTime`, `hoursPerDay` and `taskName` of an assignment, `clientName` and `taskName` of the project totals, `capacityPerDay` and `workingDays` of a person's capacity.
  - Others: `kioskId` of an entry, `status` of a custom field's project default, `workCapacity` and `weekStart` of a member profile, `name` of a webhook and `responseBody` of its log, `cakeOrganizationId` of a workspace and `name` of its subdomain.
- `MAX_WALK_PAGES`, `LAST_PAGE`, `DEFAULT_REPORT_PAGE_SIZE` and `MAX_REPORT_PAGE_SIZE` are typed `number` instead of their literal values (`5000`, `2147483647`, `50`, `1000`), because they are read from the generated behaviour policy. The values did not change. Code that relied on the literal type, such as a `const x: 5000 = MAX_WALK_PAGES` or a discriminated union keyed on `LAST_PAGE`, no longer type-checks. Migration: compare the value at run time, or widen your own type to `number`.

### Changed

- The operation catalog names the update helper (`replacedBy`) for four `PATCH` operations too. Each of them clears or resets a stored value that its body leaves out: `customFields.updateForProject` (`projectCustomFieldUpdate`), `projects.updateEstimate` (`projectEstimateBody`), `projects.updateMemberships` (`projectMembershipsBody`) and `scheduling.updateRecurring` (`recurringAssignmentUpdate`). Before, only `PUT` operations had one.
- `sharedReports.update` requires `name` alone. `type` and `filter` are optional, because Clockify ignores both, and the documentation of the method says so; it said that an update merges. A call that sends them still compiles.
- The type documentation of `periodStart` names the instant to send, the first day of the period at 00:00 UTC, and that of `users.list` and `users.filterWorkspaceUsers` says that `settings.weekStart` in these lists is MONDAY also for a person whose week starts on another day ([`live-addon-week-starts.json`](../spec/evidence/recordings/live-addon-week-starts.json)). Read it from `users.getCurrentUser` or `memberProfiles.get`.
- The input schemas in `@apet97/clockify115-sdk/operations` leave out a parameter text that only repeats the parameter's name, such as "Page number." for `page` or "User identifier across the system." for `userId`. Every other text is the same.
- `behavior(...)` cites the recordings of the first retired sealed set; in `generated/behavior-data.ts` only the digest of the recording registry changes.
- `checkRole` uses more recordings of 2026-12-22 (expense files, clients, custom fields, projects, assignments and shared reports), so some answers change. `ok` stays `true`, except where the new answer is `deny`.
  - `varies` instead of `allow`: `downloadFile`, `createProjectFromTemplate`, `editRecurring` and `editRecurringPeriod` for the owner, because Clockify answers 403 when the file or the assignment does not exist or the project is not a template. `deleteSharedReportV1` for an admin, because Clockify refused to delete a report of the owner. `getClient` for a team manager and a member, and `getCustomFieldsOfProject` for a member, because Clockify refused a client or a project that the person cannot see.
  - `varies` instead of `deny`: `downloadFile` for a team manager and a member. They get the files of their own expenses.
  - `deny` instead of `allow`: `createClient` for a member, if only admins can create projects and clients.
  - `deny` instead of `varies`: creating, changing or deleting a custom field as a team manager or a member, if only admins can create projects. The answer is the same without settings.
- `checkRole` answers `deny` only when a recording shows the cause of the refusal, and `writeGuard` refuses only then. The cause is the role when the owner or an admin got the same request accepted in the same recording or on the same day. It is a setting when the refusal names it or the request was accepted with another value of it. `spec/model/roles.json` names these requests in the `proof` of each `deny`. Every other refusal gives `varies` (`ok: true`): the guard sends the request, and Clockify answers. These calls of roles below admin now have `varies` instead of `deny`:
  - The recorded refusal is about another person's record, or about a project that the project manager does not manage: a person's webhooks, shared reports and assignments, an approval or time off request for another person, and a project manager's work on a project (delete, members, tasks, custom fields and assignments).
  - No recording says whose record was refused, or none has the same request accepted: `users.giveRole` and `removeRole`, `workspaces.updateUserStatus`, `updateUserHourlyRate` and `updateUserCostRate`, `workspaceDeprecated.removeMember`, and for team managers and project managers `userGroups.removeMember` and `balanceAssignment.updateBalanceAssignment` and `deleteBalanceAssignment`. `auditLogReport.search` too, also for the owner and an admin.
  - A switch in Roles & permissions, which the API does not show, can allow it to a project manager: `approvals.list`, and the rates of a task or of a project member. While `taskRateEnabled` is `false`, the recorded refusal of a task's rate stays `deny`, for everybody.
- `clockifyErrorDetail` returns Clockify's sentence alone, such as `Can't edit locked time entry.`, where the reply's body has one. Before, it put the class name and the status line in front (`ForbiddenError\nStatus code: 403\n…`), and add-ons showed that text to people. A body without a sentence (none, empty, a code alone, an HTML page) still gives the error's message. A `PartialOperationError` keeps its own message before the sentence. Migration: read `err.statusCode` for the status.
- The comment of `entryListBounds` and the behaviour guide say whose time zone Clockify reads the time-entry list's `start` and `end` in: the caller's (for an add-on token, the installing user's), not the listed user's. Measured on 2026-12-21 (`spec/evidence/drift/time-entry-list-caller-zone-2026-12-21.json`). The helpers are unchanged: they widen by 14 hours and filter by instant, which is right for any zone.
- `runWrite` sends a write again when Clockify refuses it for its own rate limit: a 429 whose body `message` is "Too many requests!" or "Too many requests". That answer refuses the write before it applies it: the model's `rate.apiKey.applied` and `rate.addon.applied` are now owner-stated `no`, from the owner's production measurement on app.clockify.me of 2026-11-18 and 2026-11-19, which no checked-in recording holds (decided 2026-12-20).
  - It waits the `Retry-After` of the refusal (at most `retry.cap`, 60 s), or else 1 s, doubled for each resend up to 10 s (`retry.refusedWritePause`, `retry.refusedWriteCap`), at most 10 times (`retry.refusedWrites`). Each pause adds a random jitter of up to half its base (`WriteOptions.random` fixes it in tests).
  - New `WriteOptions`: `rateLimitRetries` (0 sends once), `beforeResend` (runs before each resend; check the fence of a job there, and what it throws ends the write) and `signal` (ends a pause).
  - A write that is refused on every send returns `refused` with the new reason `{ kind: "rate-limited", sends, retryAfterMs? }` and status code 429. A 429 with another body, a timeout, a 5xx and a call with an ambiguous earlier attempt stay `possibly-committed` and are never resent. The transports still repeat only reads after a 429 (`retry.after429`).
  - New `isClockifyRateLimitRefusal(error)` in `@apet97/clockify115-sdk/errors` tells the refusal of Clockify from another 429. `resendRefusedWrite(send, options)` in `@apet97/clockify115-sdk/write-outcome` is the same loop: it resolves with the value of the write or rejects with the last error, with `clockifyRefusal(error)` and `refusalPauseMs(resend, retryAfterMs?, random?)`.
  - Plan `apply` and `reconcile` use it within the write deadline, run `beforeSend` again before each resend, and leave an item that was refused every time `failed` (nothing applied), so a later apply sends it. A plan item answered with another 429 still goes to reconcile. `stopRunningEntry` sends its stop through `resendRefusedWrite` too and obeys the `abortSignal` of the request.
- `canPerform` and `ws.can` answer Free, Basic and Standard from the measured roles where the plan has the role and the feature. Before, they answered `unknown` ("No role observations cover this plan."). Clockify documents owner, admin and member on Free, the project manager from Basic and the team manager from Standard (`spec/evidence/capability-plans.json#/roles`, new `ROLE_PLANS`). Such an answer carries `match.plan.inheritanceSource`. A missing feature still gets the documented `plan_feature_unavailable`; a missing role stays `unknown`.
- The regional (`eu`, `us`, `uk`, `au`), `subdomain` and `developer` routing profiles no longer need `acknowledgeUnconfirmedRegion: true`: their base URLs are documented in Clockify's [API docs](https://docs.clockify.me/#section/API-URLs) and on [Data regions](https://clockify.me/help/getting-started/data-regions), and `spec/surface/service-routing-matrix.json` labels them `documented`. The flag is still accepted and ignored. `custom` still needs `allowCustomHttpsHosts: true`. `routingFromRegion` no longer adds the flag.
- `timeOffPolicies.update` (`UpdateTimeOffPolicyRequest`) no longer requires `archived`, `hasExpiration`, `users` or `userGroups`; only `allowHalfDay`, `allowNegativeBalance`, `approve`, `everyoneIncludingNew` and `name` stay required, as the corrected contract states. A recorded update without `archived` and `hasExpiration` was accepted. Code that passes them is unaffected.
- The bundled `behavior-model.json` cites each policy caller by content only: a `policies[].source` item is `{ repo, file, hash }` (sha256 of the trimmed line) and no longer carries `line`. `npm run model:explain` derives the line numbers.
- `recoverPending: true` can no longer resend a create whose first worker still sends it. A pending journal record now stores `reservedAt` (epoch milliseconds). `ws.apply` sends a reserved write only within the write deadline after it (`policy.deadlines.write`, 30 s), with the remaining time as the request timeout. If a check before the send takes longer, it releases the reservation unsent (`failed`, with a `reason`). `recoverPending` reads back a `pending` record only when it is older than that deadline plus the lag wait for an uncertain create (`policy.lag.uncertainCreate`, 5 s), 35 s in all. A younger record, or one without `reservedAt`, stays `reconcile` with a `reason`. A durable `PlanJournal` must store the whole record, as the SQLite journals do.
- Plan read-back never marks an uncertain create `applied`. After a lost answer (a timeout, a 5xx, any 429), a settled search can find exactly one new matching record, but Clockify cannot show whether this create or another client made it. Before, the item was committed with that record, so a create that never landed could point at the record of someone else and the reconciliation report said `match`.
  - Now the item stays `reconcile`, its journal record keeps the match as `candidate`, and `PlanProgress.candidate` names the record. If it is yours, adopt it with `resolveMutation(journal, row.journalKey, row.record, { outcome: "applied", entityId: row.candidate })` and apply again. If it is not, reject it with `{ outcome: "not-applied" }`; then the create can be sent again.
  - Until then every apply returns the item `reconcile` with its candidate and never sends it again, also an apply of a new plan that counts the candidate as an existing record.
  - The pending and reconcile records of a create also keep the IDs that matched it at the reservation (`JournalRecord.baseline`). Read-back compares with those, not with the snapshot of a later plan, which can include the record of the create. Updates and deletes still settle by read-back.
- The invoice money scales are policies of the behaviour model: `policy.money.invoiceQuantity` (100), `policy.money.invoiceUnitPrice` (1) and `policy.money.invoicePercent` (100). Each equals the factor of observed claims (`addInvoiceItem.scale.quantity`, `addInvoiceItem.scale.unitPrice`, `updateInvoice.scale.tax`, `.tax2`, `.discount`) from `spec/evidence/recordings/invoice-units.json`: a 1.5-hour entry at hourly rate 5000 imports as quantity 150 and unit price 5000, and `taxPercent: 10` reads back `tax: 1000`. The values are the same.
- The generated client's types come from the behaviour model. `npm run model:generate` writes `spec/corrected/clockify.corrected.openapi.yaml`, the only schema input of the code generator, from the pinned official capture, `spec/model/corrections.json`, `spec/model/sdk-names.json` (which names the value lists `AUDIT_LOG_ACTIONS`, `CHANGE_TRACKER_DOCUMENT_TYPES` and `CUSTOM_FIELD_TYPES` in `constants`) and `spec/model/sdk-refinements.json` (the typed local refinements). Do not edit the YAML by hand: `model:drift` fails when it differs from the model. Every generated type and request file is byte-identical to before.
- `npm run model:check` refuses a refinement in `spec/model/sdk-refinements.json` that makes the SDK publish something other than a correction says at a corrected wire place, also through another schema, unless it names the correction in `overrides` and gives a `reason` and `evidence` in the `corrections.json` form. One override is kept: the `entity-type` filter of the custom field lists stays `CustomFieldEntityType[]` (`TIMEENTRY` or `USER`, the values of the published example), where the correction leaves the items open.
- Every SDK limit, deadline, page size, retry delay and error matcher (also in `composedFetch`, `createRateLimiter`, `iterPages`, `errorCodeForMessage` and the plan engine) comes from the generated behaviour policy (`policy` in `@apet97/clockify115-sdk/behavior`). `npm run model:check` reports 169 of 173 policies generated and names the 4 structural rules that stay in code (`spec/model/hand-kept.json`). The values are the same. Exported constants such as `MAX_WALK_PAGES` and `LAST_PAGE` now have the type `number` (see Breaking changes).
- Add the project currency and task validators to `/domain`, and
  detailed, attendance and expense row readers to the root and `/reports`.
  A browser without Node now reports the runtime type `browser` with version `unknown`.
  Check the type to detect the runtime.

- 200 is the page size limit of `iterAll` and `iterPages`, not of Clockify: four lists answered `page-size=201` and `page-size=1000` without a clamp.
- `iterPages` range errors give the numeric limit, for example `maxPages must be a positive integer <= 9007199254740991`.
- The `NEW_TIME_ENTRY` webhook fixture has the seven header names of a recorded add-on delivery.
- `IncompletePagesError` and `RepeatedPageError` recognize an error from another version of the package by its registry key; a test checks this.
- The capability data keeps each observed status as the number 0 (restricted) or 1 (supported). `canPerform` changes the number to the result status. The bundled and gzipped size of the root entry, `./create-client` and `./scoped-client` is approximately 17 kB smaller. `./capabilities` is also smaller. The results are the same.
- `npm run size` checks the bundled and minified size of each public entry against its recorded baseline, in `make contract-gates`. It replaces `size-limit`, which measured each file without its imports.


### Fixed

- `projectEstimateBody` sends an amount for an active estimate as `type: "MANUAL"` unless the patch names the type, and throws a `TypeError` for a new amount that Clockify would drop: in an estimate that is off, or with `type: "AUTO"`. Clockify answers 200 to these and keeps the old amount, and a new project has its estimate off and on `AUTO`. To set an amount there, pass `active: true` with it. A patch that repeats the stored amount works as before.
- `projectEstimateBody` sends an `estimateReset` that the patch gives. Before, it left it out without a message.
- The meaning of the error code `entry_approved` names the writes that Clockify was measured to refuse: a member's edit and delete of an own entry in an approved period, and the owner's edit of it. It said that every role gets this refusal for an edit and a delete, but the owner's delete was not measured.
- `behavior("tasks.update").clears` has one more claim, with the label `unknown`: the claims that an update keeps an omitted `billable` do not cover a workspace with `taskBillableEnabled` true. `taskUpdate` sends `billable`, before and now.
- `behavior("projects.update").clears` says that an update without `isPublic` makes a public project private, for the owner and an admin. It said that the project stays public, because the project of those recordings was private from the start. No recording shows this update by a project manager, so that claim is `unknown` now. `projectUpdate` sends `isPublic`, before and now. `behavior("projects.updateEstimate").clears` has three claims less about `timeEstimate.includeNonBillable`: the value was `false` before the update too, and three other claims show that Clockify keeps `true`.
- `findAssignment` asks for the list in the order of the ID. Without a sort, Clockify's pages can repeat one assignment and leave out another (`live-assignments-order.json` rows 39 to 42), and the function could then answer `undefined` for an assignment that exists. Send `"sort-column": "ID"` in your own walk of `scheduling.list` too.
- 18 request fields take `null`, because Clockify accepted a recorded request with `null` there. Before, the request types, `operationInputProblems`, `callOperation` and the update helpers refused it before they sent.
  - `null` takes the client off a project, removes the address of a client and ends the automatic time entries of a holiday. A project and a member of a project then show no hourly or cost rate, automatic time entries no default project or task, and a scheduled assignment no hours. `projectMembershipsBody` sends the `null` for a rate; before, it put the stored rate there.
  - In the detailed and the expense report, `billable: null` sets no filter. Clockify also accepts `null` for `resetOption` of an estimate, `isTemplate`, the `currencyId` of a client and `archived` of a tag.
  - `clientUpdate` and `tagUpdate` still refuse the last two: the answer for the currency does not show what `null` did, and for a tag it means `false`, so an archived tag would become active.
  - A plan with such a `null` ends as applied when the record shows no value, and a second plan finds nothing to do. For a wrong value in a field that can also be `null`, `operationInputProblems` names what is wrong ("body.clientId must be string"), not "has none of the accepted forms".
- The check before a request names an empty or a blank name as Clockify does (`live-empty-names.json`): "Project name is required", "Name can't be empty" for a custom field, "must not be blank" for a holiday and "Name is required" for a time-off policy. Before, it gave the text for a name that is too short. It also refuses a new invoice with a blank currency, which Clockify answers with 400 "Currency is required".
- A list page with `Last-Page: false` and fewer rows than asked for is a partial page: `iterPages`, `iterAll` and `paginatedList` call `onPartialPage` for it. Before, a walk that lost rows passed as complete.
  - The SDK's reads that need a whole list refuse such a page: sync and the change feed, report reconciliation, name lookups, plan read-back, the required custom fields, and `entriesStartingIn`, `entriesInPeriod` and `workspace.entries.inPeriod` unless you pass `onPartialPage`.
  - The `find...` helpers of `/lookup` say that the result is unknown when the record is not in the rows that they read. `reportQuery(...).pages()` throws when rows follow a short page and the report has no usable entry count.
- `totals.billableSeconds` of `reportQuery` is absent when the report shows `COST`, `PROFIT` or `HIDE_AMOUNT` (also with `amountsHidden: true`) and Clockify gives 0: it gives 0 there whatever the time is. A reconciliation of such a report has `time: "unknown"` and the warning `missing-report-time`, not a false difference of `billableSeconds`. Only when `compareEarned: true` explains the 0 does the result show it, with `earnedBillableSeconds`.
- `classifyClockifyError` calls these recorded plan refusals `feature_unavailable`, not `invalid_request`: "This feature (...) is not available on your current plan" (400, code 400), the refusal of shared reports (400, code 402), "You don't have a permission for attendance reports.", "You don't have permission to update time entry billability." and, for a long report, "Your workspace's subscription plan doesn't support the selected date range." (400, code 501). "Access Denied" (403) names no plan and stays `auth_or_permission`.
- `canPerform` and the plan guard ask for Pro when `timeEntries.create` has a custom field, as they do for `timeEntries.createForUser`.
- The role table does not count a 403 with another cause as a refusal of the role: a lock, the timer-only mode, an approval, a missing plan, a project that the caller cannot see or a module that was off in the recording. So some "varies" answers are now "allow", such as `timeEntries.create` for every role and `invoices.list` for the owner and an admin with the default settings. `checkRole` reads nested settings, such as `timeOff.active` and `schedulingSettings.enabled`, and answers "deny" where a module is off.
- Under a lock date the role table no longer says that a role cannot write time entries. Clockify refuses to add, change or delete an entry from before the date (403, code 1003) and takes later ones (`live-settings-lock.json`), so `checkRole` answers `varies` with that refusal for `timeEntries.create`, `update` and `delete`, not `deny`. `writeGuard` and `decideWrite` compare the date. They send a new timer from before the date with a warning, because Clockify starts it and then refuses to stop it. They also send the writes whose entries they do not know: a timer stop, a duplicate and the bulk writes.
- The role table no longer says that a team manager cannot create a client, a project, a tag or a task where only admins create them. Roles & permissions can grant this right, and no request shows the grant: with the same settings Clockify took and refused these requests. `checkRole` answers `varies`, not `deny`, and `writeGuard` sends the request. The same holds for a project manager's client, project and tag where the workspace lets project managers create them, and for a team manager or a project manager who creates a project from a template or marks a project as a template.
- Where only admins change the billable flag, the role table does not say that a member cannot update an expense, or that a team manager cannot write an entry for another person. The recorded refusals are about the flag and about a person outside the team. `checkRole` answers `varies`.
- `checkRole` and `writeGuard` no longer refuse a team manager or a member who creates, changes, deletes, repeats, copies or publishes an assignment when `schedulingSettings.whoCanCreateAssignments` lets more people than the admins do it, or is not known. Every recording that shows the setting has `ADMINS`, and there both are still refused. With another value, Clockify answers the request. The CLI and the MCP server do the same.
- When the answer to a role is `varies`, `checkRole(...).denial.source` names a request that Clockify refused. Before, it named an accepted one.
- `writeGuard` and `decideWrite` no longer refuse writes that Clockify takes. No published version has this guard. A test gives it every recorded write and fails when it refuses one that Clockify accepted. Before, it refused these, also in the CLI and the MCP server:
  - A team manager's change of their own time entry where `canManagerEditUsersTime` is `false`, and their time off request for another person.
  - A shared report that someone other than the owner or an admin creates, changes or deletes.
  - Under Force timer (`timeTrackingMode: "STOPWATCH_ONLY"`), the owner's entry with an end through `timeEntries.createForUser` or `timeEntries.update`. Clockify refuses the owner only `timeEntries.create`.
  - An entry with a custom field value or a break on a plan without them, which no recording shows refused.
- The descriptions of the attendance report's fields say which date range and page size Clockify takes, and the description of a time off policy's `timeUnit` has Clockify's refusal of a create without it.
- `ws.changes()` takes the empty values that Clockify sends. Every recorded project without a reset date has `estimateReset: null`, a budget can have `estimate: null` and `resetOption: null`, a task `budgetEstimate: null` and a custom field `placeholder: null`. Before, the stream took each for damaged data and stopped, for example with "Invalid projects change data." A test runs every whole record of the recorded lists through the check.
- The input check of `timeOffPolicies.update` names an empty `name` as Clockify does: "Name is required". It said that a name has 2 to 100 characters ([`live-policies.json`](../spec/evidence/recordings/live-policies.json), row 47). For an empty name in `holidays.create` it says "must not be blank" ([`live-holidays.json`](../spec/evidence/recordings/live-holidays.json), row 17).
- `projectCustomFieldUpdate.apply` and `recurringAssignmentUpdate.apply` throw a `PartialOperationError` (`applied: ["update"]`, `failed: "read-back"`), as `invoiceUpdate.apply` does, when the read after the update fails. Before, a read that Clockify's rate limit refused made `runWrite` report the applied update as `refused` and send it again
- The documents and the error texts say when a write is sent again. `runWrite` calls its function again after Clockify's own rate-limit refusal, so `beforeResend` also has to check the record that the body was built from. The `recovery` text of `rate_limited` and `rate_limited_retry_after`, which the CLI and the MCP server show, no longer says "never resend it" for a write that was not applied.
- An error that a `writePolicy` threw for one call and that later aborts another call no longer makes that call look unsent, also when it aborts the pause between two attempts of an opted-in PUT or DELETE. Before, `classifyWriteOutcome` said `definitely-failed` for a write that Clockify could have applied.
- A write that repeats by opt-in (`retryMutationMethods`, or PUT and DELETE in `retryPolicy.retryableMethods`) is no longer reported as refused when an earlier attempt could have applied it. Before, a 503 and then Clockify's own rate-limit refusal gave `runWrite` status `refused`, with nothing to check. The call is now `possibly-committed`, so `runWrite` reads it back and never sends it again blindly. An attempt that never connected, or that Clockify refused, still proves that nothing was applied.
- A write that waits for the rate limit no longer undoes what another client changes during the pause (up to about 112 seconds). `apply` of a plan confirms the record of an update or a delete again before each resend, and before the second send after a read-back that found it not applied: a changed record gives `stale`, and nothing more is sent. It confirms the earlier edit of the plan that a change builds on at the same times, and reads the record of each change again right before its write. `stopRunningEntry`, `work.stop` and `work.start` read the running timer again: a resent stop does not end a timer that the user started meanwhile, and a resent start does not replace one. Before, only the first send had that check.
- `runWrite` and `resendRefusedWrite` no longer repeat `archiveThenDeleteProject` or `archiveThenDeleteClient` when Clockify's rate limit refuses the delete after the archive was applied. `isClockifyRateLimitRefusal` is false for an error that names an applied step (a `PartialOperationError` with a non-empty `operation.applied`), and `classifyWriteOutcome` calls it `possibly-committed`, also for an update whose read-back failed (before: `unknown`). Before, `runWrite` called the half-done change `refused`, and the error of a second attempt did not name the archive. `operation.failedOutcome` is `not-applied` for a delete that the rate limit refused (before: `unknown`).
- `runWrite` answers `refused` with reason `not-sent` when `planGuard(...).call` refuses a write, and when the write policy of the client passes on an error reply to its own read. Before, it answered `possibly-committed`, although nothing was sent.
- A call that is cancelled, or whose `deadline` passes, while `beforeResend` runs sends nothing more, and the refusal stands. Before, the write was sent once more.
- `entityChangesExperimental.listCreated`, `listUpdated` and `listDeleted`: `page` starts at 1 and defaults to 1, in the types, the operation catalog and the resource page. Like Clockify's own document, they said "Zero-based page index (default 0)". Clockify answers page 0 and page 1 with the same first page ([`live-entity-changes.json`](../spec/evidence/recordings/live-entity-changes.json), rows 19 to 30), so a walk from 0 read it twice.
- The delivery log of a webhook counts its pages from 1. `undeliveredWebhookEvents` started at page 0, which Clockify answers with page 1 ([`live-webhooks.json`](../spec/evidence/recordings/live-webhooks.json), rows 47, 48, 58 and 59): it read the first page twice, yielded a row without an `id` twice, and stopped one page before `maxPages`. `page` of `webhooks.searchLogs` and `webhooks.getWebhookEventStatusesWithLatestLog` defaults to 1, not 0, in the types, the operation catalog and the resource page.
- Documents only: no recording shows a short page before the last one (a full last page is recorded). The behaviour guide no longer says that one occurs, and says with the README what the walks do with such a page and how to notice it.
- `SEMANTIC_CATALOG.metrics.entries.summary.group` is `null`, not `"entriesCount"`: no recorded summary report holds a count on a group, only on the totals. Each metric's `summary` has `groupInstead`: where `group` is `null` (`entries`, `billableDuration`), it says that the value per group comes from the entries or the detailed report, through `measure`; elsewhere it is `null`.
- `entryLacks` reads the task and the tags of a webhook delivery. It looked only at `taskId` and `tagIds`, so it reported both missing for each delivered entry. `timeEntryUpdate` builds a full update from a delivery with its task and tags; before, it refused one.
- The type `UpdateBalancesRequest` says that `value` is the change in the balance, as the official specification does. Clockify adds it to the balance (measured). The type said "a new balance value".
- `checkRole` no longer denies the detailed and the summary report to a team manager, project manager or member in a workspace with `forceDescription`. The measured 403 is about the amounts that the report asked for, and the same roles get 200 with `amountShown: "HIDE_AMOUNT"` (`spec/evidence/recordings/report-surface-detailed.json`, and for the project manager `spec/evidence/cassettes/elevation/capabilities-access-20261213044300889.json`). The answer is now `varies`, with a warning that names the setting.
- `decodeWebhookPayload` accepts a changed rate of the project itself, and an `INVOICE_UPDATED` whose invoice has items. It refused both. The test decodes 88 more recorded deliveries (`spec/evidence/webhook-log`).
- `WEBHOOK_PAYLOAD_EVIDENCE` says `recorded` for `TIME_ENTRY_SPLIT`, `TIME_ENTRY_RESTORED` and `EXPENSE_RESTORED`. 43 of the 51 events have a recorded body.
- Documents only: a duplicate name answers 400 with code 501, so the README no longer gives a duplicate tag as an example of 409 `ConflictError`. `examples/README.md` names what `invoice-client.ts` and `start-stop-timer.ts` call (`invoiceUpdate.body`, `stopRunningEntry`).
- The descriptions of the `start` and `end` parameters of `timeEntries.listForUser` give the measured rule: Clockify converts the bound to UTC and reads its digits as wall-clock time in the **caller's** time zone. Before, the resource docs and the operation data said the listed user's zone, inferred from one user in one zone ([72 live lists](../spec/evidence/drift/time-entry-list-caller-zone-2026-12-21.json)).
- Two workers that apply one plan over a shared `PlanJournal` no longer fail with `PlanJournalError` `conflict` when both read back the same uncertain item. Before, the worker whose write lost threw. Now it reads the record again and takes the result of the other worker when it is the one that it would have written; a record that was settled another way, such as a candidate rejected meanwhile, still throws `conflict`.
- The input limits refuse `balanceAssignment.createBalanceAssignment` with a `balance` of 0 or less before sending, as Clockify does with 400 "Balance has to be a positive value" ([`live-balances.json`](../spec/evidence/recordings/live-balances.json), rows 112 and 113). To lower a balance, use `balances.update` or `balanceAssignment.updateBalanceAssignment`.
- The documentation of `sortByNewest` in `webhooks.searchLogs` says that the newest attempt comes first without it, and its `default` is `true`. Both said the opposite, as Clockify's own document does ([`live-webhooks.json`](../spec/evidence/recordings/live-webhooks.json), rows 41, 42 and 45). The documentation of a time entry's `type` says that Clockify writes `HOLIDAY` and `TIME_OFF` entries itself; it said that no recording shows them ([`live-time-off-entries.json`](../spec/evidence/recordings/live-time-off-entries.json)).
- A row of the detailed report and of a shared one has a typed `type` (`TimeEntryDto.type`: `REGULAR`, `BREAK`, `HOLIDAY` or `TIME_OFF`), as every other time entry type. Clockify's own document leaves it out, so the type said only `unknown`; each of the 1,674 recorded rows that keep all fields has it. Filter on it to leave breaks and days off out of a total.
- The input limits refuse a name such as `a<b>` (`<`, other characters, then `>`) for tags, clients, projects, tasks, user groups, expense categories, custom fields, holidays and time-off policies, on create and update, as Clockify does. Before, they refused every `<` or `>` in the name of a new tag, but Clockify stores `a<b`, `a>b` and `a<>b` ([`live-renamed-tags.json`](../spec/evidence/recordings/live-renamed-tags.json)).
- The input limits no longer refuse an update that only a create is known to be refused for. `holidays.update` with an end before the start goes to Clockify, which stores it; only a new holiday is refused ([`live-holidays.json`](../spec/evidence/recordings/live-holidays.json), rows 27 and 91). Every other limit is recorded for its own route, or Clockify's document states it there.
- The measured input limits no longer refuse an empty client `email` locally. Only a malformed address was recorded refused, so `""` goes to Clockify. A malformed non-empty address is still refused before sending.
- A PUT or DELETE that is measured safe to repeat is no longer sent again when Clockify answered it 2xx and the timeout then fired (while the body was read or an `afterResponse` hook ran). It rejects with `ClockifyApiTimeoutError` with the 2xx `statusCode`, as every other write does.
- `ws.work.log`, `ws.work.start`, `ws.work.stop` and `ws.projects/tags/clients.ensure` send a write again after Clockify's own `Too many requests` 429, through `resendRefusedWrite`, like every other writer. Before, they failed on the first refusal.
- `iterAll` and `iterPages` throw `ClockifyResponseDecodeError` naming the page and the request (its path, or the fetcher's name) when a list answer is not a list. Before, a proxy error page or other object failed with an opaque `TypeError` from `yield*`.
- A `safe` repeat claim unlocks a resend under `retryMutationMethods` only when its recorded rows prove it: the same request sent twice, the first answered 2xx, the same state after each send, and a repeat that did not answer 401, 403, 408, 429 or 5xx (a refusal or an unknown, not a result). A repeat that answers 404, or 400 code 501 "doesn't belong to Workspace", with the record still gone, counts. Two DELETE operations are now sent once: `scheduling.deleteRecurring` (`deleteRecurringAssignment`; its repeat answered 403) and `templateDeprecated.delete1` (`delete_1`; its repeat answered 500).
- `planGuard` and `checkSettings` refuse a finished time entry without a required custom field (`SettingsConflictError`, `reason: "required-custom-field"`, `setting: "customFields.<id>.required"`), and return a `TimerWarning` for such a timer. Measured live (m-settings): with a required time-entry custom field, a completed entry without it answers 400 code 501, and a timer start answers 201 but its stop answers 400 code 501 until the field has a value.
  - `planGuard` reads the workspace custom fields once, only for `timeEntries.create` and `timeEntries.createForUser` on a plan with custom fields; `checkSettings` takes them as an optional fourth argument.
  - A refused read (401 or 403, such as an add-on token without `CUSTOM_FIELDS_READ`) skips only this check; an incomplete read still throws.
  - It skips fields that are inactive, inactive on the project of the entry, or have a default value. The default-value exemption is not measured.
- `projectUpdate.body(current, patch, { plan })` and `projectUpdate.apply(client, ref, patch, { plan })` take the workspace plan. On `FREE` the body sends `isPublic: true` when the caller did not set it, and an explicit `isPublic: false` throws `FreePlanProjectError` before anything is sent. Free has no private projects and refuses a project PUT without `isPublic: true` with 403 (claim `updateProject.free-plan-public`, recorded 2026-12-22). Plan and apply (`ws.plan`, `ws.apply`) do not pass the plan yet.

- Webhook codecs and payload types follow 38 live deliveries recorded on 2026-12-20 (`spec/evidence/webhook-deliveries/`). `WEBHOOK_PAYLOAD_EVIDENCE` marks 40 events `recorded` and 11 `unverified`. Assignment events carry the whole assignment with `id` (not `assignmentId`); `EXPENSE_UPDATED` and `EXPENSE_DELETED` carry the whole expense with `id` (not `expenseId`); time-off requests have `halfDay` in `timeOffPeriod`; approval owners send `timeZone` and a status `note` can be `null`; a rate change's `modifiedEntity.hourlyRate` or `costRate` can be `null`; invoices can omit `clientName` and `clientAddress`; a project's `hourlyRate` can omit `currency`. The old field names stay as optional, deprecated properties.
- Time entry types declare the fields that Clockify returns and that they dropped (found by the widened live drift suite, developer workspace, 2026-12-19, `spec/evidence/drift/time-entry-approval-fields-2026-12-19.json`). `TimeEntry` (get, list and update replies) and `TimeEntriesTimeEntry` (create replies) gain `approvalStatus`, `detailedApprovalStatus` and `currentApprovalLevel`, each optional and nullable (null until an entry is submitted; an update reply reports `UNSUBMITTED`). `TimeEntriesTimeIntervalDto` gains `timeZone`, `zonedStart` and `zonedEnd`, wall-clock text without an offset. Sync change data accepts the approval fields. The live differential contract no longer lists `timeInterval.timeZone` as known drift.
- Plan read-back no longer takes an identical record as the result of an uncertain create. Before, a create that got a 429, a 5xx or no answer was marked `applied` with an entry or project that already existed, or that another create of the same plan had made, so the write was lost and the reconciliation report said `match`.
  - `ws.plan` records, for each create, the IDs that already match its identity (`PlannedChange.existing`). Planning a create costs one search read.
  - `ws.apply`, when it holds the reservation of a create, refuses it as `stale` if a new matching record appeared after the review, and releases the reservation unsent (the record of another worker that applies the same plan is not taken for one).
  - Read-back counts a match only if it is new since that snapshot and not claimed by another item of the plan. Several new matches leave the item `reconcile`, one is offered as a `candidate` (see Changed), and no match lets the create be sent once more. A plan without `existing` (made before this change) never attributes a match.
- The reconciliation report marks two creates that resolved to the same record as `unknown` with a `reason`, and lists in `unverified` the desired create fields Clockify does not echo (`tasks`, `memberships`, `estimate`, `customFields`, `customAttributes`, `type`), so a `match` no longer implies they were checked.
- `feedCsv` no longer prefixes a negative number with `'`. Only text that starts with `=`, `+`, `-`, `@`, a tab or a carriage return is guarded against spreadsheet formulas.
- `inContext` compares a claim's `state`, `settings` and `request` conditions without regard to key order. Before, `{ archived, visibility }` and `{ visibility, archived }` were different states, so a matching claim was dropped.
- The README, `docs/api-behavior.md` and the `rate_limited` and `rate_limited_retry_after` recovery text (`errorCodeEntry`, `docs/error-codes.md`, `docs/troubleshooting.md`) no longer describe the older rules: a 429 on a write is `possibly-committed`, never `definitely-failed`, and `retryMutationMethods` repeats only a PUT or DELETE measured repeat-safe. The recovery text says to retry a read, and to read back the record of a write.
- On Node 22.13, an `AbortSignal.timeout` given to a `composedFetch` call with a URL and no retry policy cancels the body read again.
- The TLA+ models under `formal/` check the current resend rules, so `node formal/verify.mjs` passes again. `SdkRequestLifecycle` sends a write of the write class at most once and spends one repeat budget per call across both retry loops; `BatchRun` waits out a 429 for reads only and reports any answered write `unknown`. The new `AmbiguousWrite` model follows one call through the SDK, plan apply, `clk115 batch` and the add-on client: a write is sent once, an ambiguous one ends found, confirmed absent or flagged, plan apply resends only after a settled read-back confirmed absence, and every call terminates. The default suite runs a planted resend-after-429 bug that TLC must catch. No runtime change.

## [0.15.0] — Local candidate

### Added

- Use `/addon-scopes` and its `OperationPolicy` type to find the required scopes and evidence for 175 operations.
- Use `/write-outcome` for a single write and marker search, `/lag` for bounded readbacks, and `/bounded-fetch` to cap a raw response and its deadline.
- Read current user preferences and workspace settings with `/workspace-profile`.
- Validate 51 event shapes with `/webhook-codecs`. The evidence map distinguishes two recorded deliveries, three constructed examples and 46 unverified shapes.
- `canPerform` can return `evidence: "derived"` only for a refusal. Handle the new case in exhaustive switches. `rule` names `disabled-module`, `refused-role`, `required-field` or `entry-policy`. A second role cannot override a lock or Force timer refusal. `derivedFrom` links the recorded anchors. A matching observation takes precedence.
- Use `role: "admin"` with `entity.targetRole` for deactivation and role removal. `assignedRole` identifies the grant. Admin answers distinguish direct observations from owner-based inferences.
- Pass `roles` for a combined caller. `measuredRoles` and `loadWorkspaceCaller` preserve known grants. `match.combinedEvidence` shows each role’s proof when a combination lacks its own recording.
- `match.mediatedSettings` identifies lock differences explained by the entry’s known lock state. `match.ignoredSettings` includes role-specific comparisons, even when a switch matters to another role.
- New observations cover rates, leave, locks, group membership, balance assignments, role grants, user status and invoice payments.

### Changed

- Automatic PUT and DELETE retries require explicit opt-in and a verified Clockify 429. Unverified 429 responses leave the write uncertain. Generated requests have default deadlines of 180 seconds for reads and 30 seconds for writes. Typed responses have a 32 MiB limit and 429 responses have a 64 KiB limit.
- Page walks detect skipped and repeated pages and keep up to 5,000 fingerprints. A walk without a finite limit fails with `IncompletePagesError` if it needs more than 5,000 requests.
- A nested request from `onWait` keeps its place in the request queue. The generated runtime loads without a Node `process` global.
- Webhook types allow missing time-entry rates and lock fields, null project details and approvals with only an owner ID.

## [0.14.0] — 2026-12-14

### Added

- `loadWorkspaceCaller`, `readWorkspaceRoles` and `measuredRole` in `/workspace-access` read the current caller’s settings and identify a single measured role. A hidden, incomplete or mixed assignment leaves the role unknown.
- `parseCapabilityEntity` validates external entity facts. `parseWorkspaceChanges` validates JSON batches in a stable field order. `previousPlanValues` projects changed fields back to their writable names for review.
- `resolveIntentRef` and `readProjectTasks` in `/intents` share scoped name searches across the SDK, CLI and MCP server.
- `readCompleteRecord`, `ReadPage.partial` and `IterOptions.onPartialPage` let callers require complete reads. Ordinary page iteration keeps its existing stopping behavior.

### Breaking changes

- `ws.plan()` now sorts object keys before computing the diff. Multi-field changes may have a new `changed` order and plan ID. Preserve a reviewed plan and its journal together when resuming. Batch and array order stay intact.
- When verifying IDs, a missing 24-character hexadecimal ID no longer falls back to a user or group with that display name. Use an explicit name for a name search.
- `resolveIntentRef` checks equivalent Unicode names locally. A literal search with only archived matches returns a `not-found` error containing those candidates.
- Intent searches reject incomplete or repeated pages. Planning and workspace settings reads reject partial records. Health checks can report HTTP success with `userState: "unavailable"` when the identity response is incomplete.
- A partial task list or historical name alone cannot establish a unique current task. Supply a verified ID to disambiguate.

## [0.13.0] — 2026-12-14

### Added

- Follow ordered, typed changes to eight workspace collections with `ws.changes()`. Verified webhooks trigger fresh reads and reconciliation repairs missed updates. Repeated observations of unchanged records produce no events.
- Resume after an individual change with a durable cursor. `createSQLiteChangeStore` from `/changes` commits the mirror and history together, supports offline replay and lets consumers prune acknowledged history.

### Fixed

- Reject partial workspace and list reads during sync and change-feed refreshes. The scanner also rejects records that contradict an archive or task status filter. A non-200 response or a `Content-Range` header leaves the previous mirror intact.

## [0.12.0] — 2026-12-14

### Breaking changes

- `Capability` requires `match` in every result, including local plan preflight failures. Update mocks and stored results. The match lists compared, ignored and blocking settings and explains the plan used.
- Replacing a known user ID or overriding the role on a workspace bound by `withSettings` drops the previous role's workspace settings, user ID and caller-specific entity facts. Pass a fresh view and identity for the new role. Planning and applying under a different bound user ID or role now reject with `scope`. Refreshing with a different role or known ID also rejects with `scope`. Work and ensure intents, including `ensureProject`, `ensureTag` and `ensureClient`, reject with `IntentRefusedError`. Use the intended caller’s client. Explicit local comparisons that bind both a role and user ID also clear the previous caller's settings and entity facts on a role or ID change. A team manager or member with an additional project manager grant can no longer receive a single-role task deletion refusal.
- For a manager listing workspace timers under restricted visibility, supply `entity.managerEntryVisibility`. Under restricted creation policies, supply `entity.teamManagerCreation` for related team manager client reads, template changes and task edits.
- `Capability` is a discriminated union. Use `evidence` to distinguish documented plan restrictions, recorded outcomes, role inferences and missing evidence. The unused `requiredRole` field has been removed.
- `inferred` can now return `restricted` with reason `role_permission_unavailable`. Supply only a single known role. Users with combined roles or additional grants should omit the role. Inspect `source` for the documented rule and `match.corroboratingCase` for the underlying refusal.
- For roles other than team manager, creation can now return an inferred grant or refusal without `teamManagerCreation`. Both values must have produced the same result in a controlled pair. Inspect `match.creationControls` for both recordings.
- `canPerform`, workspace lookups and snapshots now use trial observations on Pro and eligible Enterprise actions. They ignore regional hosting differences and settings proven irrelevant for that action. A conflicting region or credential on a bound client still yields `unknown`.
- New switches absent from the recording schema block observed matches. `match.blockedSettings` lists them, including unfamiliar fields on a lock schedule. `match.omittedMetadata` names excluded identifying and display data present on a workspace.
- Conflicting region or token overrides prevent planning and applying (`scope`) and work and ensure intents (`IntentRefusedError`). The same applies to historical cases, except a name-only client or tag ensure can still replay an isolated named case. Historical requests with verified paid features can return a documented plan restriction.
- Partial workspace responses can now return `unknown` where 0.11 ignored the missing fields. For replay of the old 30-field recordings, pass `recordedSettings: "0.11"` or copy the context from `scripts/capability-evidence.mjs`. `withSettings()` clears this replay marker and any named historical case. `match.unrecordedSettings` lists the paths absent from these older cases.
- For a team manager writing another person's time or expenses when `canManagerEditUsersTime` is on, supply `entity.managedUser`. Missing workspace switches cannot stand in for a manager's visibility or billable edit choice.
- A plan can reuse `entity.managedUser` from workspace context only for the same confirmed target `entity.userId`. Supply management facts per change for other people.
- A single-role member or project manager can receive an inferred refusal for creating or editing someone else's time. Supply `subject: "other"` or both IDs. The rule does not cover an unspecified target.
- Member billable entry creation can now be refused during preflight. When `onlyAdminsCanChangeBillableStatus` is on, supply `entity.managerBillableEdit` for a manager creating a billable entry as well as for edits.
- Plan exclusions can now return `restricted` with `evidence: "documented"` even without a role or settings. Check `reason === "plan_feature_unavailable"`, `requiredPlan`, `requiredFeatures` and `recovery`. Local preflight can now prevent these writes.
- Plan preflight no longer reuses bare project or unassigned task controls for projects containing tasks or for assigned tasks. Work intents also flag permission for assigned tasks as unknown.
- Entry plan preflight checks linked task status and assignment before relying on an observed task-specific permission. It keeps task and tag replacements and removals distinct from retaining those values. The capability stays unknown when the replacement lacks a matching control. Required-field checks still reject a missing value before a write.
- Project preflight uses explicit visibility changes when checking the plan. An existing public project no longer supplies permission evidence for making it private. Name-only creation and `projects.ensure` use a separate `usesProjectDefault` case. A direct `projects.create` lookup with an empty entity still describes an explicit public request.
- Name-only ensure calls and regular work logs discard unrelated paid feature hints. Plan preflight checks billable changes even on linked entries and project moves. An unconfirmed target still permits documented checks independent of identity.

### Added

- Warn in `ws.work.stop()` when the response omits the end time or saves a different whole second. The receipt retains both the requested and returned intervals.
- Distinguish timer stops that kept the requested interval from Compact duration stops that saved two minutes for 65 or 66 seconds. The latter stay `unknown` despite HTTP 200.
- Correct the `manual_time_tracking_disabled` guidance to allow for current timer stops and role-specific edits.
- Distinguish current-second and 65-second backdated timer starts on a public project with an active task and tag. Under Force timer, use `entity.timerStart` only for those measured cases. A 4030 refusal under that switch has its own explanation.
- Accept data center prefixes alongside the routing names in capability contexts. Link every ignored setting to a controlled comparison and every plan rule to a documented source.
- Link settings that changed an outcome to the measured pair in `match.relevantSettings`. Expose the empty add-on webhook control through `addonFilter: "zero-id"`.
- Use the caller's own recorded creation policy when it differs from the owner's. Inspect `match.callerSettingsSource` for the supporting workspace read. Compare the three `adminOnlyPages` switches independently.
- Generate a settings table for every operation. Keep validation captures and the trial audit service's four HTTP 401 responses out of permission evidence.
- Supply optional request facts such as `requestedVisibility`, `budget`, `assignedRole`, `costRate`, `exportType` and `approvalType` for feature-specific plan checks. Workspace plans derive write requirements from changed fields and nested project requests.

### Documentation

- Add a searchable behavior reference to the SDK site. Compare role outcomes for each operation, inspect the workspace settings and follow links to the redacted recordings.

## [0.11.0] — 2026-12-13

### Added

- Expand `ws.can` and `ws.capabilities` with four-role observations for public and private projects, task state, required fields, lock schedules, creation switches, report measures and workspace operations. Keep actions and settings without direct observations unknown.
- Distinguish the manager’s view of another user’s time from the member’s visibility. Record separate results for direct, batch, list and report reads. Include individual manager switches for billable edits.
- Check group, template, shared report and approval record IDs. Validate the observed dotted expense receipt keys separately with `receiptFileId` and `parseReceiptFileId`.
- Accept both documented payment ID examples with `paymentId` and `parsePaymentId`. The workspace had no paid invoice for a live format check.
- Reconcile explicit `COST` and `PROFIT` reports using entry rates. Pass `{ compareEarned: true }` to check billable time against an additional earnings report. Show separate time and money results, and identify measured effects of time rounding and rounding to whole minor units.
- Add offline examples for lock cutoffs, field values and report measures. Verify live tag delivery, durable PostgreSQL snapshots and repair after a missed deletion.
- Warn at timer start when an observed required custom field would prevent a stop without a value. Check the current timer for values supplied since it started.
- Find exact capability contexts, recordings and named historical cases with `node scripts/capability-evidence.mjs`.

### Fixed

- Use the last confirmed project visibility when evaluating archived entries. Verify a task's parent and status before applying a plan for linked entries. Check the owner of an existing time entry when comparing access.
- Distinguish running entries from completed updates during plan review. Check the actual billable transition and retain separate controls for changes of the flag.
- Preserve fractional amounts through reconciliation, withhold unsafe differences and accept a verified single-currency breakdown after filtering a multi-currency report.

## [0.10.0] — 2026-12-13

### Added

- Add `/domain` constructors and parsers for elapsed seconds, monetary units and 20 kinds of entity ID. Checked inputs catch cross-unit and cross-entity mistakes across the new workspace APIs.
- Preserve fractional reported amounts, round explicitly and explain an observed difference between raw and earned subtotals without concealing the delta.
- Compare actor and target user IDs against known capability cases. Missing or conflicting identity evidence yields `unknown`.

### Fixed

- Keep the task ID in time-entry permission checks. A locked owner example without a task cannot authorize a task-linked intent or plan.
- Avoid false monetary differences for short entries. Withhold totals whose exact rate and seconds cannot be represented reliably.

## [0.9.0] — 2026-12-13

### Added

- Build summary, detailed and weekly reports with `reportQuery(ws, period)` from `/report-query`. Filter, group and stream detailed pages or individual entries.
- Read separate totals for each currency and compare report time and earnings to a fresh scan of matching entries. Diagnose differences with a control read when rounding is enabled.

## [0.8.0] — 2026-12-13

### Added

- Added a workspace sync engine with webhook-driven refreshes, scheduled reconciliation and atomic revisions. Optional SQLite and PostgreSQL adapters use a caller-owned connection or pool.

## [0.7.0] — 2026-12-13

### Added

- Added the standalone Clockify115 Testkit for seeded workspaces and redacted capture replay. The SDK now uses it for capability, intent and mutation plan tests.
- Added observed restrictions for an omitted required time entry text field in the measured four-role scenario.

## [0.6.0] — 2026-12-13

### Added

- Review a workspace diff with `ws.plan` and run it serially with `ws.apply`, a mutation budget, progress callbacks and a resumable journal. Supports creates, safe updates and deletes for time entries, projects, clients, tasks and tags.
- The `plan` subpath exports storage interfaces, an in-memory journal, typed errors and `resolveMutation` for uncertain outcomes.

## [0.5.0] — 2026-12-13

### Added

- Log elapsed time, start and stop timers and ensure projects, clients or tags on a scoped workspace. The new calls return receipts and check known restrictions before a mutation.
- The `intents` subpath exports typed resolution and refusal errors. Local dates use an IANA timezone, with an explicit offset required for a repeated hour.

## [0.4.0] — 2026-12-13

### Added

- Workspace capability checks through `withSettings`, `withContext`, `can` and `capabilities`. Lookups distinguish observed permissions, restrictions and missing evidence across the operation catalog.
- The `capabilities` and `workspace-access` subpaths expose offline lookups, action names and the settings reader shared with MCP.

## [0.3.0] — 2026-12-11

### Added

- `mapBoundedStream` and the `BulkOutcome` and `MapBoundedStreamOptions` types in `@apet97/clockify115-sdk/bulk` and
  the package root. It runs `fn` over an array, an iterable or an async iterable with at most `concurrency` items at
  once, and yields one outcome per started item with its `index` and `item`, in completion order. It reads the input
  only when there is room, so a consumer that pauses pauses the work. `fn` gets an `AbortSignal`. `signal` and
  `stopOnError` stop new work and still yield the items in flight, also when the `fn` that rejects or aborts `signal`
  is the one just started: with `stopOnError` no item starts after an `fn` promise rejected, however many `await`s
  or timers the rejection took (the stream waits one event-loop turn before each start while other items run), and
  an `fn` that aborts `signal` sees its own signal abort. After an abort the stream throws `signal.reason` even if the input's `return()` throws or
  rejects. A loop that exits early aborts the items in flight, waits for them and drops the outcomes it has not read,
  including those of items that had already finished. Then, unless the input's `next()` is still pending, it waits
  for the input's `return()` and throws its error, with `stopOnError` as without it. `mapBounded` is unchanged (a
  `null` `concurrency` still means 4); the README now says that its `ok` array is in completion order.
- `invoiceItemToWire` and `invoiceItemFromWire` (and the `InvoiceItemAmounts` type) in `@apet97/clockify115-sdk/money`
  and the package root. Measured on 2026-12-10, Clockify reads an invoice item's `quantity` ×100 and its `unitPrice` in
  plain minor units: `{quantity: 100, unitPrice: 5000}` prints 1.00 × 50.00 = 50.00 on the invoice.
  `invoiceItemToWire({quantity: 3, unitPrice: 5000})` sends `{quantity: 300, unitPrice: 5000}`; a fractional quantity
  such as 1.5 hours is sent as 150. `invoiceItemFromWire` reads an item back in units and minor units. Both take a
  wire quantity of at most 2^46 × 100 (7036874417766400) in magnitude, where every whole number of hundredths comes
  back unchanged from units, and throw `RangeError` past it: 9007199254740991, for one, would come back as
  9007199254740990. Their return types give the rescaled `quantity` the type `number`, not the input's quantity type
  (such as the literal `3` for an item sent as 300), and keep the type of every other field.
- `@apet97/clockify115-sdk/dates` exports `entryListBounds`, `entryStartsIn` and `startOfDayIn`. Clockify's time-entry
  list read `start` and `end` as wall-clock time in the user's own time zone and ignored the Z in the seven windows
  measured on 2026-12-10 (one user, one zone; the general rule is inferred and numeric offsets were not measured); send
  `entryListBounds(window)`, 14 hours wider on each side, and keep the rows `entryStartsIn(entry, window)` accepts to
  get exactly the entries that start in the window whichever way Clockify reads the bounds. `entryStartsIn` compares an
  entry's start and the bounds at the precision they are written in, past the millisecond too, so an entry 0.5 ms before
  a bound is outside a window that starts there and inside one that ends there; `entryListBounds` moves such an end
  bound out to the next millisecond; a fraction of any length is read in linear time. `startOfDayIn` returns the
  earliest instant whose local date is the day, so the millisecond before it is on the day before: 01:00 local where
  daylight saving skips midnight (America/Santiago on 2023-09-03 and 2024-09-08, America/Havana on 2024-03-10,
  America/Asuncion on 2022-10-02), and the first of two midnights where midnight repeats. A day that a fall-back splits
  in two, such as 2010-03-05 in Antarctica/Casey, is not one interval; there it returns the start of one of its parts.
  Days of the years 0 to 99 are read as those years, not as 1900 to 1999.
- The error code `entry_approved`: Clockify answers 403 code 4005 "Can't edit approved time entry." to a member's edit or
  delete of an own entry in an approved period and to the owner's edit of it. `classifyClockifyError` gives it only
  for HTTP 403 with code 4005, the refusal that was measured; a 403 with those words and no code, or another code, is
  `auth_or_permission`. Its recovery says to withdraw the approval first and who can.
- `createRequestPacer` in `@apet97/clockify115-sdk/rate-limit` and the package root, with the `RequestPacer`,
  `RequestPacerOptions`, `RequestPacerStats` and `RequestPacerWait` types. Its `fetch`, passed as the client's
  `fetch` option, starts every attempt, retries included, at least `1000 / requestsPerSecond` ms after the one
  before, measured between the calls to the upstream `fetch` (a busy turn between a slot and its call does not
  shorten it), with no burst. It halves the rate for `cooldownMs` (default 30000)
  after a 429, and a request waiting when the cooldown ends goes at the full rate. It rejects a request still waiting
  for its slot with its signal's reason. Queue time counts against `timeoutInSeconds`; a request whose timeout runs out
  in the queue was never sent, and `classifyWriteOutcome` says `definitely-failed` for it unless an earlier attempt of
  the call was ambiguous. With `retryPolicy` the pacer sees a copy of each attempt, and such a timeout stays
  `possibly-committed`. `onWait` and `stats()` report the local queue time apart from upstream time. It is opt-in, never retries,
  and changes no retry default. The README section "Staying under the rate limit" gives rates per plan with their
  evidence.

### Changed

- Tests only: `classifyWriteOutcome`'s connect-phase codes, `PartialOperationError`, body-read failure promotion,
  past Retry-After dates and the invoice item helpers' error messages are now pinned by tests. No runtime change.
- Behaviour change for `retryMutationMethods` users and `retryPolicy` users who list `PUT` or `DELETE`: a `PUT` or
  `DELETE` that received a 2xx status is never sent again, by either retry layer, whatever ends the call after the
  status. A body cut off already ended it; a timeout that fires while an `afterResponse` hook runs or while the body
  is read now ends it too. Such a write used to be sent again when its timeout fired: a `DELETE` then got a 404 and
  reported a failure for a delete that had succeeded, and a `PUT` repeated a committed write. The call now rejects
  after one dispatch with the `ClockifyApiTimeoutError`, whose new optional `statusCode` keeps the 2xx;
  `classifyClockifyError` says `connection_error` with that `statusCode`, and `classifyWriteOutcome` says
  `possibly-committed`. A `GET`, `HEAD` or `OPTIONS` whose 2xx body times out is retried as before. The rule holds
  for a `ClockifyApiClient` built directly, without `createClockifyClient`, and a test now covers that client too.

### Deprecated

- `invoiceItemUnitPriceToWire`, `invoiceItemUnitPriceFromWire` and `INVOICE_ITEM_UNIT_PRICE_WIRE_SCALE`. They keep
  their behaviour, so an item built with them still has the right amount, but the invoice prints the wrong line: a
  3 × 50.00 item sent as quantity 3 with `invoiceItemUnitPriceToWire(5000)` prints as 0.03 × 5,000.00, and
  `invoiceItemUnitPriceFromWire` reads a unit price back 100 times too small. Use `invoiceItemToWire` and
  `invoiceItemFromWire`.

### Fixed

- `classifyClockifyError` called that 4005 refusal `auth_or_permission` and told the caller to check the API key, the
  workspace ID and the role. It now says `entry_approved`.
- The invoice item docs state what Clockify measured on 2026-12-10: an item's `quantity` is ×100 on the wire (100 is
  1.00) and `unitPrice` is in plain minor units (5000 is 50.00). The spec notes that said `unitPrice` was ×100 are
  corrected. `invoiceItemUnitPriceToWire` and `invoiceItemUnitPriceFromWire` still follow the old reading.
- The `start` and `end` descriptions of `timeEntries.listForUser`, in the operation catalog and the resource docs, say
  that Clockify reads them as wall-clock time in the user's zone and ignores the `Z`, a reading labelled inferred: it
  fits seven `Z`-suffixed windows measured for one user in one time zone on 2026-12-10. Bounds with a numeric offset
  such as `+02:00` were not measured. They gave only the `yyyy-MM-ddThh:mm:ssZ` format.
- `approvals.resubmit` and `approvals.resubmitForUser` take `type`, `TIMESHEET` or `EXPENSE`, and send it from the flat
  form as well as from `body`. Clockify answers 400 "type is null but nullable is false" without it, so the request
  types now require it; a call without it never succeeded. `ClockifyApi.ResubmitApprovalRequestRequest` describes the body,
  and `callOperation` refuses a body without `type` before sending it. Submitting still needs no `type`.
- The `invalid_request` recovery covers Clockify's refusal of a manual `PAID` invoice status ("Not explicitly possible to
  change to this status"): record a payment of the balance, because Clockify sets `PAID` and `PARTIALLY_PAID` from the
  payments. The error class is unchanged.
- The README no longer suggests reading `X-RateLimit-Remaining`: Clockify documents no rate-limit header, and a 429 seen
  in production had none, so the client backs off exponentially.
- A 2xx whose connection drops while its body is read rejects with an error that `promoteApiError` turns into
  `ClockifyConnectionError`, with `statusCode`, `rawResponse` and the transport error as `cause`.
  `classifyClockifyError` says `connection_error` and `classifyWriteOutcome` says `possibly-committed`. It used to
  escape as a bare `TypeError: terminated` that neither classified, and in strict decoding as
  `ClockifyResponseDecodeError("Invalid JSON response")`, which now means only a body that arrived and is not JSON. A
  `GET`, `HEAD` or `OPTIONS` retries it like a failure before the headers, from the same budget as its status
  retries, with `retryPolicy` too: that loop reads a typed read's 2xx body ahead while a retry remains. A write is
  sent once, opted-in `PUT` and `DELETE` included: its 2xx says the server applied it. A body handed over as a stream,
  from `client.fetch()` or a binary operation, is not read ahead.
- `classifyWriteOutcome` says `definitely-failed` for a connection that was never made: `ECONNREFUSED`, `ENOTFOUND`,
  `EAI_AGAIN`, `UND_ERR_CONNECT_TIMEOUT` or one of the certificate codes Node documents for a refused certificate, such
  as `DEPTH_ZERO_SELF_SIGNED_CERT` or `CERT_HAS_EXPIRED`, on the cause of the fetch error. A reset, a closed socket, a
  code it does not know (a `CERT_` prefix alone is not enough), a timeout and an error with no code stay
  `possibly-committed`. So does a write sent again after a 5xx whose last attempt could not connect: a typed call's
  connection error keeps the mark of the earlier ambiguous attempt.
- A write sent again after a 5xx, by either retry loop, stays `possibly-committed` when an `onError` hook returns a
  frozen error or an `afterResponse` hook a frozen response, after `promoteApiError`, and when the caller builds a
  `ClockifyApiError` from a `client.fetch()` response that a hook froze, such as a 404 to a `DELETE` sent again after
  a 503. The mark of the earlier attempt used to live only on those objects, and a frozen one dropped it silently; it
  now lives in a `WeakSet` shared through the global symbol registry. A first attempt answered 404 stays
  `definitely-failed`.

## [0.2.0] — 2026-12-10

### Added

- `role_access_restricted` in `@apet97/clockify115-sdk/error-codes`. The MCP server raises it when a name cannot be
  looked up because the role may not list that kind of record.
- `runTimeReport` and `HIDE_AMOUNT` in `@apet97/clockify115-sdk/reports` and the package root. `runTimeReport` runs a
  summary, detailed or weekly report once more without amounts when Clockify refuses it with 403 because the role may
  not see amounts, and says so in `amountsHidden`. It takes the filter flat or in a `body`, and keeps an amount
  choice made in either place.
- `requiredEntryFields`, `requiredFieldsNamed`, `refusedEntryFields`, `entryLacks` and the `RequiredEntryField` type
  in `@apet97/clockify115-sdk/timer`: the fields a workspace requires on every time entry, read from its settings or
  from Clockify's refusal, and the ones an entry lacks.
- `PartialOperationError` and the `PartialOperation` type in `@apet97/clockify115-sdk/errors` and the package root.
  `operation` says which steps Clockify acknowledged, which step failed, and whether that step may still have been
  applied.

### Changed

- The operation rows name `clk115 stop` as the CLI command for `workspaces.get` and `timeEntries.update`, which it
  now uses to repair a timer before it stops it.
- The README shows a whole-operation deadline: `timeoutInSeconds` starts when the request is sent, so suppliers of
  headers, credentials and the base URL are bounded with `AbortSignal.timeout`, combined with the caller's signal.
- `invoiceUpdateBodyFromExisting` applies the same tax guard as `invoiceUpdate`: a kept tax stays visible, and a
  record whose items a replacement would re-tax is refused with a `TypeError` unless the patch sets `taxPercent`.
- `PaginatedList.collect()` returns `limited: true` when the caller's `limit` stopped the walk before its last item,
  so a list cut by the caller is told apart from one read to its end (`truncated` stays for a page limit).
- `archiveThenDeleteProject` and `archiveThenDeleteClient` throw a `PartialOperationError` when the archive succeeded
  and the delete failed. It wraps the delete's error: `cause` is that error, and every `instanceof` check and
  `statusCode` that matched it still match. An adapter whose own delete error carries a `cause` finds it one level
  deeper, at `error.cause.cause`. Its message leaves the response body out, as `err.message` does elsewhere. An
  error that cannot serve as a prototype, such as a `DOMException`, is the `cause` of a plain `PartialOperationError`
  that keeps its `name`.
- `invoiceUpdate.apply` throws a `PartialOperationError` (`applied: ["update"]`, `failed: "read-back"`) when the
  update was acknowledged and reading the invoice back failed. The message is unchanged.

### Deprecated

- `invoiceUpdateBodyFromExisting`: use `invoiceUpdate.body` from `@apet97/clockify115-sdk/updates`, which also refuses a
  record without its client or with an invalid field. The cookbook and the invoice example use it now.

## [0.1.0] — 2026-12-02

First release.
