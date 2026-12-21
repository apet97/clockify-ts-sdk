# Changelog

All notable changes to `@apet97/clockify115-sdk` are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/), and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

Next release: 1.0.0, because of the breaking changes below. [`docs/migration-1.0.md`](../docs/migration-1.0.md) collects them with what to change.

### Added

- `guardWrite(client, workspaceId, operation, input)` is the one pre-send check the CLI and MCP write paths share: `planGuard(...).check`, then `checkRole` for the caller's measured role (read with `loadWorkspaceCaller`). It throws `PlanUnavailableError`, `SettingsConflictError` or the new `RoleDeniedError` (`code: "role_access_restricted"`, `denial`, `source`, `recovery`); an unknown role cell comes back in `warnings` and does not block; a read the check needs and cannot make lets the write through. The measured lock-date refusal (403 code 1003) applies only to an entry that starts before the lock date: the new start (a timer without one starts now) and, for an update or delete, the stored start read with `timeEntries.get`; a start or lock date without a zone warns instead. The Force timer refusal (403 code 4030) applies only to a write that sends `end`. A write whose path ID the client refuses before sending (empty, `.` or `..`) is not checked and costs no read.
- `timeEntriesBulkUpdate` in `@apet97/clockify115-sdk/updates` (`body(current, entries)` and `apply(client, ref, entries)`) builds the bulk time-entry PUT (`timeEntries.startTimer`) so that it keeps each entry's description. Measured with the admin, team manager, project manager and member keys: an entry sent without `description` has it reset to `""`. An entry without one carries its stored description (`apply` reads it first); a record without one throws `UnsafeUpdateError` and nothing is sent. `operations show timeEntries.startTimer` names it as the safe update.
- Observed `repeatSafe` claims for 110 operations, measured by sending each write twice in the developer workspace with the owner's API key, and for tag, client, time entry and report operations with the admin, team manager, project manager and member keys too. `behavior(op).repeatSafe` carries the repeat's answer (`{ status, code }`). With `retryMutationMethods` (or `PUT`/`DELETE` in `retryPolicy.retryableMethods`), a PUT or DELETE measured `safe` is now sent again after a retryable answer; one measured `unsafe` is sent once. A repeated write whose later attempt fails classifies as `possibly-committed`.
- `@apet97/clockify115-sdk/input-limits` holds Clockify's measured input limits for the writes add-ons use most (time entries, projects, tasks, tags, clients, custom fields, expenses, invoices, holidays and time off), with Clockify's exact refusal. `inputLimitRefusal(operation, body)` returns `{ status, code, message, at }` for the first refused value, for example `Tag name cannot be longer than 100.` at `body.name`; `inputLimitProblems` gives it as an input problem line. `operationInputProblems` and `callOperation` now check them before sending, after the schema checks: trimmed names past their length or blank, `<` or `>` in a tag name, rates below 0 or past int32, budgets below 0, payments below 1, tax outside -100..100, balances above 10000, more than 3 cc emails, empty ID or user lists, colors that are not `#rrggbb`, and time-entry, expense and invoice dates without seconds and a zone, ends before starts and entries over 999 hours. Duplicate names need the workspace's records and stay Clockify's to refuse. Measured live (spec/evidence/recordings/input-limits.json, input-limits-more.json).
- Plan awareness. `planGuard(client, workspaceId)` reads the workspace's `featureSubscriptionType`, `features` and `workspaceSettings` once, then `check(action, input)` and `call(action, input)` refuse before sending: `PlanUnavailableError` (`code: "plan_feature_unavailable"`, `requiredPlan`, `features`, and `answer`, what Clockify would reply, labelled `recorded`, `inferred` or `documented-text`) for a call the plan cannot do, including the owner-stated rule that a Free project PUT must send `isPublic: true`; `SettingsConflictError` (`code: "settings_conflict"`) for a call a switched-off feature refuses (403 code 501 Access Denied), an end time under Force timer, and a timer start without a project, task, tag or description the workspace requires, which Clockify would later refuse to stop. `checkPlan`, `checkSetting`, `checkSettings`, `featureAvailable`, `planFeatureFlags`, `settingsForPlan`, `normalizePlan` and `workspacePlanFacts` are the same rules without a client. The matrix moved to `spec/model/plans.json` (a behaviour-model input) and now also lists each of the 90 official Feature flags and 69 `WorkspaceSettingsDtoV1` settings by plan, and the recorded answers when a feature is unavailable ([`spec/model/plans.md`](../spec/model/plans.md)).
- `canPerform` and `Workspace.withSettings` read a FeaturePlan name by its leading tier word: `ENTERPRISE_YEAR_2021`, which the developer workspace returns, is Enterprise and `STANDARD_2021` is Standard. They were unknown before, so a real workspace got no plan check.
- `@apet97/clockify115-sdk/dates` reads time in a user's own day, week or month. `localPeriod(day, { timeZone, period, weekStart })` returns the local `day`, `week` (starting on `weekStart`, default `MONDAY`; pass the user's own `settings.weekStart`) or `month` that contains `day` as `{ from, through, timeZone, start, end }`: inclusive local days, so it is a `reportQuery` range, and the UTC instants that start the first day and the day after the last (end exclusive), so it is an entry window. `dayIn(instant, timeZone)` is the local day of an instant, such as today in the user's zone. `entriesStartingIn(timeEntries, userId, window, options)` yields every entry of a user that starts in the window, running ones included: it pages `timeEntries.listForUser` with `entryListBounds` and keeps what `entryStartsIn` accepts. It takes a scoped client's `timeEntries` or an add-on handler's `ctx.clockify.timeEntries`. Sending a window's own instants as `start` and `end` misses entries, because Clockify reads them on the user's clock.
- `@apet97/clockify115-sdk/behavior` gives the generated behaviour model at run time: `behavior(operation)` returns the compact view of one operation (`effect`, `clears`, `lag`, `pageSize`, `errors`, `nullability`, `repeatSafe`), each item with its claim ID and evidence label, and no evidence. `policy` holds every SDK choice, deeply frozen. `weakestLabel` orders labels `observed`, `documented`, `owner-stated`, `inferred`, `unknown`. `inContext(claim, context)` returns the claim as it applies to a context: an observation made only on TRIAL is `inferred` for ENTERPRISE, and a claim whose role or setting condition differs returns `undefined`. An unknown operation is a compile error.
- `@apet97/clockify115-sdk/semantic` is one semantic data layer. `SEMANTIC_CATALOG` names the entities, dimensions and metrics (`duration`, `billableDuration`, `earned`, `cost`) with their grain, unit, currency, rounding and time-zone rules. `entryFacts` (API entries and sync mirrors), `reportRowFacts` (detailed report rows) and `feedRowFacts` (data feed rows) extract the same facts, and `measure(metric, facts, { groupBy, timeZone })` aggregates them by day, project or user. Money is `{ currency, amount }`; totals stay per currency and `addMoney` throws `CurrencyMismatchError` across currencies. An unknown rate, currency, billable flag or duration stays unknown: a group with unknown members reports `complete: false`, the unknown count and its reasons, and never a total that counts them as zero: its `seconds` is `null` and its `money` is empty, with the known part in `knownSeconds` and `knownMoney`. Grouping by `day` needs an explicit `timeZone` (the workspace or user zone Clockify's reports use) and throws without one; an unknown `groupBy` throws, and `dayOf` refuses an instant without `Z` or an offset. Sums are exact until `presentMoney` rounds once, half away from zero. `feedRow` and `feedCsv` give flat JSON and CSV rows with empty cells for unknowns. `reportMoney` reads report totals into the same `Money` shape.
- `SEMANTIC_CATALOG` also defines `entries` (a count, running entries included) and `profit` (earned minus cost; a non-billable entry's profit is minus its cost; unknown when either is unknown, and `conflict` when they are in different currencies), a `client` dimension, a `label` for each metric and a `summary` descriptor that says where the summary report carries each metric (`amountShown`, and the field of totals and of groups) and each dimension's `summaryGroup`. So a report-backed feed reads its metrics from the same catalog. `MetricGroup.count` holds the entries count. `UnknownReason` adds `not-reported` (the source left the value out) and `conflict` (sources or currencies disagree).
- Plans explain themselves: `describePlan(plan)` returns approval text such as `This will create 40 projects and change 3 rates.` and one line per item with old and new values. It sends nothing.
- `ws.apply` settles uncertain items by reading Clockify (`readBack`, default on). A create is matched by a complete search on its identity fields (name, client, interval and description for entries); an update by its patch; a delete by a read or a list search. An update or delete found applied: the journal is committed and the item reports `resolution: "read-back"`. A create with one new matching record stays `reconcile` with that record as `candidate` (see Changed). Confirmed not applied (a settled, complete, empty search, or old values still shown): it is sent once more. Ambiguous, unreadable or changed by someone else: it stays `reconcile` with a `reason` and is never resent. A `pending` record may belong to a live worker, so it is read only with `recoverPending: true`, for a restart after a crash, and only once it is older than the write deadline plus the lag wait (see Changed). `lag` sets the waits; they default to the behaviour model's policy.
- `ws.reconcile(plan)` and `ws.apply(plan, { report: true })` return a reconciliation report: for each item the desired fields, the journal state and the observed record, with a verdict of `match`, `drift`, `missing`, `not-applied` or `unknown`, and `converged` when every item matches. It sends reads only.
- `createSQLitePlanJournal(db)` from `@apet97/clockify115-sdk/plan` keeps the plan journal in a caller-owned `node:sqlite` database, so workers in several processes share it and a restarted worker resumes from it.
- `@apet97/clockify115-sdk/behavior-model.json` is the whole model with its evidence, and `@apet97/clockify115-sdk/behavior-model.schema.json` its draft 2020-12 schema. The build checks the bundle against the schema and the digests of the official snapshot and recording registry it names.

### Breaking changes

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
- `MAX_WALK_PAGES`, `LAST_PAGE`, `DEFAULT_REPORT_PAGE_SIZE` and `MAX_REPORT_PAGE_SIZE` are typed `number` instead of their literal values (`5000`, `2147483647`, `50`, `1000`), because they are read from the generated behaviour policy. The values did not change. Code that relied on the literal type, such as a `const x: 5000 = MAX_WALK_PAGES` or a discriminated union keyed on `LAST_PAGE`, no longer type-checks. Migration: compare the value at run time, or widen your own type to `number`.

### Changed

- Tests only: the rate-limit resend tests in `tests/plan-recovery.test.ts` move fake time only between requests. Before, fake time could run out while a request was still in flight on a loaded machine, and the tests timed out.
- `runWrite` sends a write again when Clockify refuses it for its own rate limit: a 429 whose body `message` is "Too many requests!" or "Too many requests". That answer refuses the write before applying it (the model's `rate.apiKey.applied` and `rate.addon.applied` are now owner-stated `no`, from the owner's production measurement on app.clockify.me of 2026-11-18 and 2026-11-19, which no checked-in recording holds; decided 2026-12-20). It waits the refusal's `Retry-After` (at most `retry.cap`, 60 s), or else 1 s doubled per resend up to 10 s (`retry.refusedWritePause`, `retry.refusedWriteCap`), at most 10 times (`retry.refusedWrites`). New `WriteOptions`: `rateLimitRetries` (0 sends once), `beforeResend` (runs before each resend; check a job's fence there, and what it throws ends the write) and `signal` (ends a pause). A write refused on every send returns `refused` with the new reason `{ kind: "rate-limited", sends, retryAfterMs? }` and status code 429. A 429 with any other body, a timeout, a 5xx and a call whose earlier attempt was ambiguous stay `possibly-committed` and are never resent. The transports still repeat only reads after a 429 (`retry.after429`). New `isClockifyRateLimitRefusal(error)` in `@apet97/clockify115-sdk/errors` tells Clockify's own refusal from any other 429. Each pause adds a random jitter of up to half its base (`WriteOptions.random` fixes it in tests). The same loop is exported as `resendRefusedWrite(send, options)` in `@apet97/clockify115-sdk/write-outcome`, which resolves with the write's value or rejects with the last error, with `clockifyRefusal(error)` and `refusalPauseMs(resend, retryAfterMs?, random?)`; plan `apply` and `reconcile` use it within the write deadline, run `beforeSend` again before each resend, and leave an item refused every time `failed` (nothing applied), so a later apply sends it. A plan item answered with another 429 still goes to reconcile. `stopRunningEntry` sends its stop through `resendRefusedWrite` too, honouring the request's `abortSignal`.
- `canPerform` and `ws.can` answer Free, Basic and Standard from the measured roles instead of `unknown` ("No role observations cover this plan."), where the plan has the role and the feature. Clockify documents owner, admin and member on Free, the project manager from Basic and the team manager from Standard (`spec/evidence/capability-plans.json#/roles`, new `ROLE_PLANS`); such an answer carries `match.plan.inheritanceSource`. A missing feature still gets the documented `plan_feature_unavailable`; a missing role stays `unknown`.
- The regional (`eu`, `us`, `uk`, `au`), `subdomain` and `developer` routing profiles no longer need `acknowledgeUnconfirmedRegion: true`: their base URLs are documented in Clockify's [API docs](https://docs.clockify.me/#section/API-URLs) and on [Data regions](https://clockify.me/help/getting-started/data-regions), and `spec/surface/service-routing-matrix.json` labels them `documented`. The flag is still accepted and ignored. `custom` still needs `allowCustomHttpsHosts: true`. `routingFromRegion` no longer adds the flag.
- `timeOffPolicies.update` (`UpdateTimeOffPolicyRequest`) no longer requires `archived`, `hasExpiration`, `users` or `userGroups`; only `allowHalfDay`, `allowNegativeBalance`, `approve`, `everyoneIncludingNew` and `name` stay required, as the corrected contract states. A recorded update without `archived` and `hasExpiration` was accepted. Code that passes them is unaffected.
- The bundled `behavior-model.json` cites each policy caller by content only: a `policies[].source` item is `{ repo, file, hash }` (sha256 of the trimmed line) and no longer carries `line`. `npm run model:explain` derives the line numbers.
- `recoverPending: true` can no longer resend a create whose first worker is still sending it (found by TLA-ts, `mission/runs/TLA-TS-01/REPORT.md` V4). A pending journal record now stores `reservedAt` (epoch milliseconds); `ws.apply` sends a reserved write only within the write deadline (`policy.deadlines.write`, 30 s) of it, with the remaining time as the request timeout, and releases the reservation unsent (`failed`, with a `reason`) if a pre-send check outlasts it. `recoverPending` reads back a `pending` record only when it is older than that deadline plus the lag wait for an uncertain create (`policy.lag.uncertainCreate`, 5 s), 35 s in all; a younger one, or one without `reservedAt`, stays `reconcile` with a `reason`. A durable `PlanJournal` must store the whole record, as the SQLite journals do.
- Plan read-back never marks an uncertain create `applied`. When the answer to a create was lost (a timeout, a 5xx, any 429) and a settled search finds exactly one new matching record, Clockify cannot show whether this create or another client made it: before, the item was committed with that record, so a create that never landed could point at someone else's tag, client, project or entry and the reconciliation report said `match` (found by TLA-ts, `mission/runs/TLA-TS-01/REPORT.md` V1). Now the item stays `reconcile`, its journal record keeps the match as `candidate`, and `PlanProgress.candidate` names the record. If it is yours, adopt it with `resolveMutation(journal, row.journalKey, row.record, { outcome: "applied", entityId: row.candidate })` and apply again; if it is not, reject it with `{ outcome: "not-applied" }`, after which the create may be sent again. Until then every apply, even of a new plan that counts the candidate as an existing record, returns the item `reconcile` with its candidate and never sends it again. A create's pending and reconcile records also keep the IDs that matched it when it was reserved (`JournalRecord.baseline`), and read-back compares with those rather than with a later plan's snapshot, which may include the create's own record. Updates and deletes still settle by read-back.
- The invoice money scales come from the behaviour model: `invoiceItemToWire` and `invoiceItemFromWire` read `policy.money.invoiceQuantity` (100) and `policy.money.invoiceUnitPrice` (1), and `invoiceUpdate` and `invoiceUpdateBodyFromExisting` read `policy.money.invoicePercent` (100). Each policy equals the factor of observed claims (`addInvoiceItem.scale.quantity`, `addInvoiceItem.scale.unitPrice`, `updateInvoice.scale.tax`, `.tax2`, `.discount`) recorded in the developer workspace (`spec/evidence/recordings/invoice-units.json`): a 1.5-hour entry at hourly rate 5000 imports as quantity 150 and unit price 5000, and a replacement with `taxPercent: 10` reads back `tax: 1000`. `npm run model:check` refuses a money policy that differs from its claims. The values are the same.
- The generated client's types now come from the behaviour model. `npm run model:generate` writes `spec/corrected/clockify.corrected.openapi.yaml`, the code generator's only schema input, from the pinned official capture, `spec/model/corrections.json`, `spec/model/sdk-names.json` and the new `spec/model/sdk-refinements.json` (the SDK's typed local refinements). The YAML is no longer edited by hand, and `model:drift` fails when it differs from the model. The `export const` value lists `AUDIT_LOG_ACTIONS`, `CHANGE_TRACKER_DOCUMENT_TYPES` and `CUSTOM_FIELD_TYPES` are named in `sdk-names.json` `constants`, not in the generator. Every generated type and request file is byte-identical to before.
- `npm run model:check` refuses a refinement in `spec/model/sdk-refinements.json` that makes the SDK publish something other than a correction says at a corrected wire place, including by serving the place from another schema, unless the refinement names the correction in `overrides` and gives a `reason` and `evidence` in the `corrections.json` form. One override is kept this way: the `entity-type` filter of the custom field lists stays `CustomFieldEntityType[]` (`TIMEENTRY` or `USER`, the values of the parameter's published example), where the correction leaves the items open.
- Every SDK limit, deadline, page size, retry delay and error matcher is now read at run time from the generated behaviour policy (`policy` in `@apet97/clockify115-sdk/behavior`), not kept as a separate copy: the generated transport (read and write deadlines, response and refusal byte limits, retry statuses, delays and spread, read and opt-in methods, Clockify's two 429 messages, fractional `Retry-After`), `composedFetch` defaults, `createRateLimiter`, `iterPages`, expense, report, delivery, lookup and sync paging, `entryListBounds`, the error classifiers and `errorCodeForMessage`, `findRunningEntry`, `requiredFieldsNamed` and the plan engine. The values are the same. Exported constants such as `MAX_WALK_PAGES` and `LAST_PAGE` now have type `number` rather than a literal type (see Breaking changes). `npm run model:check` reports 169 of 173 policies generated (with the invoice money scales) and names the 4 structural rules that stay in code (`spec/model/hand-kept.json`).
- Add the project currency and task validators to `/domain`, and
  detailed, attendance and expense row readers to the root and `/reports`.
  A browser without Node now reports the runtime type `browser` with version `unknown`.
  Check the type to detect the runtime.

- The README no longer calls 200 Clockify's largest `page-size`: four lists answered `page-size=201` and `page-size=1000` without a clamp. The 200 that `iterAll` and `iterPages` allow is the SDK's limit. The behavior is the same.
- Source comments that restated the code are removed; a few short comments keep a reason the code cannot show. The other reasons are in `DECISIONS.md`, in names and types, and in test names and assertion messages. The behavior is the same.
- Limits, page sizes, timeouts and retry counts are named constants. The values are the same.
- The detailed report walk and the plan tally keep their state in explicit unions. The behavior is the same.
- Generated requests read the empty 404 rule of `workspaces.addLimitedUsersWithInfo` from the spec flag `x-clockify-empty-not-found-is-ambiguous`. The behavior is the same.
- `iterPages` range errors give the numeric limit, for example `maxPages must be a positive integer <= 9007199254740991`.
- The `NEW_TIME_ENTRY` webhook fixture has the seven header names of a recorded add-on delivery. The behavior is the same.
- A test checks that `IncompletePagesError` and `RepeatedPageError` recognize an error from another version of the package by its registry key. The behavior is the same.
- The capability data keeps each observed status as the number 0 (restricted) or 1 (supported). `canPerform` changes the number to the result status. The bundled and gzipped size of the root entry, `./create-client` and `./scoped-client` is approximately 17 kB smaller. `./capabilities` is also smaller. The results are the same.
- `npm run size` checks the bundled and minified size of each public entry against its recorded baseline. It replaces `size-limit`, which measured each file without its imports. The package contents are the same. It runs in `make contract-gates`, so CI checks it on every push.

- The README (feature table, new "Plan and role checks" section, the 429 sections), the root README, `docs/api-behavior.md`, the CLI README and `docs/migration-1.0.md` describe `planGuard`, `checkRole`, the update builders added this release, `FreePlanProjectError`, the oneOf error claims, the add-on token facts and the resend of Clockify's own 429 refusal. No runtime change.

### Fixed

- Two workers applying one plan over a shared `PlanJournal` no longer fail with `PlanJournalError` `conflict` when both read back the same uncertain item. Before, both settled the same journal record (the same create `candidate`, or the same committed update or delete) and the worker whose write lost threw. Now it re-reads the record and takes the other worker's result when it is the one it would have written; a record settled any other way, such as a candidate rejected meanwhile, still throws `conflict`.
- The measured input limits no longer refuse an empty client `email` locally. Only a malformed address was recorded refused, so `""` goes to Clockify. A malformed non-empty address is still refused before sending.
- A PUT or DELETE the model measured as safe to repeat is no longer sent again when Clockify answered it 2xx and the timeout then fired (while the body was read or an `afterResponse` hook ran). It rejects with `ClockifyApiTimeoutError` keeping the 2xx `statusCode`, as every other write does. Since the repeat-evidence gate, such a write was sent a second time.
- `ws.work.log`, `ws.work.start`, `ws.work.stop` and `ws.projects/tags/clients.ensure` send a write again after Clockify's own `Too many requests` 429, through `resendRefusedWrite`, like every other writer. Before, they failed on the first refusal.
- `iterAll` and `iterPages` throw `ClockifyResponseDecodeError` naming the page and the request (its path, or the fetcher's name) when a list answer is not a list. Before, a proxy error page or other object failed with an opaque `TypeError` from `yield*`.
- A `safe` repeat claim now unlocks a resend under `retryMutationMethods` only when its recorded rows prove it: the same request sent twice, the first answered 2xx, the state read after each send is unchanged, and the repeat did not answer 401, 403, 408, 429 or 5xx (a refusal or an unknown, not a result). A repeat answering 404, or 400 code 501 "doesn't belong to Workspace", with the record still gone, still counts. Two DELETE operations lose resend: `scheduling.deleteRecurring` (`deleteRecurringAssignment`; its repeat answered 403) and `templateDeprecated.delete1` (`delete_1`; its repeat answered 500). Each is now sent once.
- `planGuard` and `checkSettings` now refuse a time-entry create that leaves out a required custom field (`SettingsConflictError`, `reason: "required-custom-field"`, `setting: "customFields.<id>.required"`). Measured live (m-settings): with a required time-entry custom field, a completed entry without it answers 400 code 501, and a timer start answers 201 but its stop answers 400 code 501, so the timer could not be stopped. `planGuard` reads the workspace custom fields once, only for `timeEntries.create` and `timeEntries.createForUser` on a plan with custom fields; `checkSettings` takes them as an optional fourth argument. A refused read (401 or 403, such as an add-on token without `CUSTOM_FIELDS_READ`) skips only the custom-field check; an incomplete read still throws. Fields that are inactive, inactive on the entry's project, or have a default value are skipped; the default-value exemption is not measured.
- `projectUpdate.body(current, patch, { plan })` and `projectUpdate.apply(client, ref, patch, { plan })` take the workspace plan. On `FREE` the body sends `isPublic: true` when the caller did not set it, and an explicit `isPublic: false` throws `FreePlanProjectError` before anything is sent. This follows an owner-stated rule (owner, 2026-12-20, claim `updateProject.free-plan-public`), not a measurement: Free has no private projects and refuses a project PUT without `isPublic: true`; the status and text of that refusal are unknown. Plan and apply (`ws.plan`, `ws.apply`) do not pass the plan yet.

- Webhook codecs and payload types follow 38 live deliveries recorded on 2026-12-20 (`spec/evidence/webhook-deliveries/`). `WEBHOOK_PAYLOAD_EVIDENCE` marks 40 events `recorded` and 11 `unverified`. Assignment events carry the whole assignment with `id` (not `assignmentId`); `EXPENSE_UPDATED` and `EXPENSE_DELETED` carry the whole expense with `id` (not `expenseId`); time-off requests put `halfDay` in `timeOffPeriod`; approval owners send `timeZone` and a status `note` may be `null`; a rate change's `modifiedEntity.hourlyRate` or `costRate` may be `null`; invoices may omit `clientName` and `clientAddress`; a project's `hourlyRate` may omit `currency`. The old field names stay as optional, deprecated properties.
- Time entry types declare the fields Clockify returns that they dropped (found by the widened live drift suite, recorded in the developer workspace on 2026-12-19, `spec/evidence/drift/time-entry-approval-fields-2026-12-19.json`): `TimeEntry` (get, list and update replies) and `TimeEntriesTimeEntry` (create replies) gain `approvalStatus`, `detailedApprovalStatus` and `currentApprovalLevel`, each optional and nullable (null until an entry is submitted; an update reply reports `UNSUBMITTED`); `TimeEntriesTimeIntervalDto` gains `timeZone`, `zonedStart` and `zonedEnd`, wall-clock text without an offset. Sync change data accepts the approval fields. The live differential contract no longer lists `timeInterval.timeZone` as known drift.
- Plan read-back no longer takes an identical record as the result of an uncertain create. Before, a create that got a 429, a 5xx or no answer was marked `applied` with an entry or project that already existed, or that another create of the same plan had made, so the write was lost and the reconciliation report said `match`. Now `ws.plan` records, for each create, the IDs that already match its identity (`PlannedChange.existing`); `ws.apply`, once it holds a create's reservation, refuses it as `stale` when a new matching record appeared after review and releases the reservation unsent (another worker applying the same plan is not mistaken for such a record); and read-back counts a match only if it is new since that snapshot and not claimed by another item of the plan. Several new matches leave the item `reconcile`, one new match is offered as a `candidate` (see Changed), and no match lets the create be sent once more. A plan without `existing` (made before this change) never attributes a match. Planning a create now costs one search read.
- The reconciliation report marks two creates that resolved to the same record as `unknown` with a `reason`, and lists in `unverified` the desired create fields Clockify does not echo (`tasks`, `memberships`, `estimate`, `customFields`, `customAttributes`, `type`), so a `match` no longer implies they were checked.
- `feedCsv` no longer prefixes a negative number with `'`. Only text that starts with `=`, `+`, `-`, `@`, a tab or a carriage return is guarded against spreadsheet formulas.
- `inContext` compares a claim's `state`, `settings` and `request` conditions without regard to key order. Before, `{ archived, visibility }` and `{ visibility, archived }` were different states, so a matching claim was dropped.
- The README, `docs/api-behavior.md` and the `rate_limited` and `rate_limited_retry_after` recovery text (`errorCodeEntry`, `docs/error-codes.md`, `docs/troubleshooting.md`) no longer describe the pre-AM-4 rules: a 429 on a write is `possibly-committed`, never `definitely-failed`, and `retryMutationMethods` repeats only a PUT or DELETE measured repeat-safe. The recovery text now says to retry a read and read a write's record back. No runtime change.
- On Node 22.13, an `AbortSignal.timeout` given to a `composedFetch` call with a URL and no retry policy cancels the body read again.
- The TLA+ models under `formal/` check AM-4 instead of the older rules, so `node formal/verify.mjs` passes again. `SdkRequestLifecycle` sends a write of the write class at most once and spends one repeat budget per call across both retry loops; `BatchRun` waits out a 429 for reads only and reports any answered write `unknown`. The new `AmbiguousWrite` model follows one call through the SDK, plan apply, `clk115 batch` and the add-on client: a write is sent once, an ambiguous one ends found, confirmed absent or flagged, plan apply resends only after a settled read-back confirmed absence, and every call terminates. The default suite runs a planted resend-after-429 bug that TLC must catch. No runtime change.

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
- The error code `entry_approved`: Clockify answers 403 code 4005 "Can't edit approved time entry." to the edit or
  delete of an entry in an approved period, for every role, the owner included. `classifyClockifyError` gives it only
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
