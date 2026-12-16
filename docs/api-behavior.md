# How the Clockify API behaves

What the live API does that its documentation does not say, and the helper that deals with it. Every statement was
observed on a real workspace by this project, except those that start with **Seen elsewhere**: those were reported
from a production migration on a Trial-plan workspace (2026-11-18) and are not in this repository's evidence.
Clockify can change any of this without notice.

- [Authentication and hosts](#authentication-and-hosts)
- [Add-on token access](#add-on-token-access)
- [Errors and limits](#errors-and-limits)
- [Lists](#lists)
- [Updates that replace the record](#updates-that-replace-the-record)
- [Deletes](#deletes)
- [Time entries and the timer](#time-entries-and-the-timer)
- [Dates and time zones](#dates-and-time-zones)
- [Reports](#reports)
- [Money](#money)
- [Invoices](#invoices)
- [Expenses](#expenses)
- [Time off](#time-off)
- [Holidays](#holidays)
- [Approvals](#approvals)
- [Scheduling](#scheduling)
- [People and roles](#people-and-roles)
- [Webhooks](#webhooks)
- [Routes that do not work](#routes-that-do-not-work)

## Authentication and hosts

- A request carries exactly one of `X-Api-Key` and `X-Addon-Token`. Both, neither, or `Authorization: Bearer` answer 401
  with code 1000. An unknown API key is 401 with code 4003, an invalid add-on token 401 with code 4017. `createClockifyClient` takes exactly one credential.
- Some operations refuse every add-on token, and each other operation needs one scope: see
  [Add-on token access](#add-on-token-access). An add-on was also reported creating a webhook, which the recording does not
  show. `mapAddonTokenRestriction` tells a refused operation from a bad token.
- Reports and the audit log have their own hosts. The SDK routes each operation. Only the global routing
  profile was tested live. Acknowledge unconfirmed routing when using a regional client. The
  [permission lookup](./capabilities.md) uses the same role evidence across hosting regions.
- No endpoint answers with a redirect, so the SDK follows none.
- A base URL with `?` or `#` is refused, because every path appended to it would end up behind that character.

## Add-on token access

Each fact here comes from one recording of the developer environment (`developer.clockify.me`), made on 2026-12-16 with
add-on installation tokens: [`addon-scopes.json`](../spec/evidence/recordings/addon-scopes.json). The production and
regional hosts were not recorded.

A 401 for an add-on token has three meanings. Read the message to tell them apart.

| Meaning | Answer | What to do |
| --- | --- | --- |
| The token is not valid | Code 4017 | Use the token of a current installation. |
| The manifest does not declare the scope | `Addon with id <id> does not have permission <SCOPE>.` | Add the scope that the message names to the manifest. |
| No add-on token can use the operation | `API is not accessible.` | Do not call the operation with an add-on token. No scope opens it. |

- The Clockify documentation gives 403 for a missing scope. The API answers 401.
- Each operation that named a scope named exactly one. Tokens with all READ scopes or all WRITE scopes got no second
  scope refusal. Twelve writes were not repeated with a token that has the scope.
- A scope does not replace a permission. `sharedReports.create` passes the scope check and then answers 403.
- `@apet97/clockify115-sdk/addon-scopes` has one row for each operation. `scopesForOperations` names the scopes that a
  manifest must declare. It also names the operations in the two lists below, because no scope is known for them.
  `operationsForScopes` gives the operations that a set of scopes opens.

These 22 operations are `unreachable`. They answered `API is not accessible.`:

- `workspaces`: `list`, `create`, `addLimitedUsersWithInfo`
- `webhooks`: `list`, `listForAddon`, `create`, `get`, `update`, `delete`, `searchLogs`, `updateToken`
- `customFields`: `createForWorkspace`, `deleteForWorkspace`
- `entityChangesExperimental`: `listCreated`, `listDeleted`, `listUpdated`
- `templateDeprecated`: `getTemplates`, `createMany`, `getTemplate`
- `balanceAssignment`: `createBalanceAssignment`, `updateBalanceAssignment`, `deleteBalanceAssignment`

These 5 operations are `unverified`. Their answers did not show if a scope is necessary:

| Operation | Answer without a scope |
| --- | --- |
| `sharedReports.view` | 404 `NOT FOUND` |
| `auditLogReport.search` | 405 without a message |
| `templateDeprecated.update` | 500 `Internal server error.` |
| `templateDeprecated.delete1` | 500 `Internal server error.` |
| `webhooks.getWebhookEventStatusesWithLatestLog` | 400 `Webhook doesn't belong to Workspace` |

## Errors and limits

- The code in the body is a JSON number and says little: 501 is any failed validation, 3000 any malformed request,
  including a route that does not exist. Read the status and the message too.
- A wrong id, a deleted record and a record of another workspace all answer 400 with code 501 and "doesn't belong to
  Workspace", not 404. `classifyClockifyError` says `not_found`.
- An endpoint that the plan does not include can answer 401 or 403 with `Wrong subscription plan` instead of 402.
  `classifyClockifyError` says `feature_unavailable`, and only when that text is a line of its own.
- HTTP 403 can also indicate a workspace setting. Code 4030 means [Force timer](./capabilities.md#force-timer)
  blocked that request. Current timers could still be stopped. Code 1003 indicates a locked time entry and 1006
  a locked expense. Code 4005 indicates an approved period (see [Approvals](#approvals)). Code 501 can occur
  with disabled rates and with other refusals.
- 400 can be a quota: code 4000 seats, 4033 custom fields, 40999 workspaces.
- There is no idempotency key; the header is accepted and ignored.
  A write that times out may have been applied, so the SDK does not repeat one by itself. So may a write whose
  connection drops after it was sent, even while a 2xx body is read. `classifyWriteOutcome` says which failures are
  ambiguous; a connection that was refused or never resolved sent nothing.
- Rate limits: Clockify documents, per workspace and API key, 30 requests an hour on FREE, 20 a second on TRIAL,
  BASIC, STANDARD and PRO, and 50 a second on ENTERPRISE; an add-on gets 50 a second on one workspace. It documents
  no header. This project's recorded evidence holds no 429. **Seen elsewhere:** a 429 with the body
  `{"message":"Too many requests!","code":429}` and a message that names the limit of 20 requests a second of the
  Trial plan, without `Retry-After` or any `X-RateLimit-` header; none of 170 POSTs answered 429 had been applied.
  The SDK waits for `Retry-After` or `X-RateLimit-Reset` when a 429 has one, and otherwise backs off exponentially
  (1 s, doubling, at most 60 s, with jitter). By default it retries reads only. To stay under a limit,
  `createRequestPacer` (`@apet97/clockify115-sdk/rate-limit`) spaces requests and halves the rate after a 429.
- `X-Request-Id` is not echoed; `x-amz-cf-id` identifies a response.
- **Seen elsewhere:** a record read right after its create can briefly read as missing, as 404 or as 400 "doesn't
  belong to Workspace" (17 of about 6,600 reads; for a client, 0 to 1 s after the create). For a record you have just
  created, and only then, read it again after 1, 2, 4 and 8 s while `classifyClockifyError(err)?.code` is
  `not_found`.
- Error texts repeat submitted values. `err.message` leaves the body out; `clockifyErrorDetail` includes it.
- A name is taken while its project, client or tag exists, archived or not, and a create with it answers 400. It is free
  again after the delete.

## Lists

- `page-size` is clamped to 200 without an error. Most lists answer `Last-Page: true` or `false`, and that header
  decides: a full last page and a short middle page both occur.
  `iterAll` follows it.
- Page numbers start at 1, with two exceptions that start at 0: the entity changes and a webhook's delivery log. The
  page size has other names too: `limit` for the entity changes, `size` for the delivery log, `pageSize` for shared
  reports. The web app reads the first rows of the log as page 0. `undeliveredWebhookEvents` and
  `clk115 api --all` allow for all of it, and the first refuses a `pageSize` above 200.
- The holidays and the custom fields come as one list, whatever `page-size` says, without `Last-Page`.
- Without `archived`, a list returns archived and active rows. Only `archived=false` leaves the archived ones out.
- Some lists come in an envelope: time-off requests `{count, requests}`, webhooks `{workspaceWebhookCount, webhooks}`,
  expenses `{expenses: {expenses, count}}`. The three entity-change lists are plain arrays.
- The approval list ignores a user and a date window, and the expense
  list ignores `start` and `end`. `listExpensesFiltered` filters the
  rows and says when it could not read them all.
- A row can hold `null` where a value is expected: an expense's `category`, a time-off request's `status`, a member's
  `settings`.
- `timeEntries.getMultipleTimeEntries` is a POST that only reads. It leaves unknown ids out without an error.

## Updates that replace the record

A PUT replaces the record. A field that the body leaves out is cleared, reset, kept or refused, depending on the field.
`@apet97/clockify115-sdk/updates` reads the record, carries over every field that the read returns, in the form that the
PUT accepts, and applies only your change. A record without a field that the live read always has is refused.

| Record | A PUT without the field |
|---|---|
| Time entry | clears task, tags, description and custom fields. Where the workspace requires a project, a PUT without `projectId` answers 400; that it clears the project elsewhere was not measured |
| Tag | resets `archived` to false, so a rename restores an archived tag |
| Client | clears `ccEmails`. Two observations of the currency contradict each other, so it is carried |
| Project | resets `isPublic` and `billable` to false and keeps the rates. Color, note, client and the archived flag are unconfirmed, so they are carried |
| Invoice | clears note, subject and addresses, sets tax and discount to zero |
| Holiday | refuses a missing name, period or recurrence ("must not be null") and a holiday that applies to nobody. Whether a missing color is cleared is not known |
| Time-off policy | accepts it without `hasExpiration`, `archived` and people. What it sets them to is not known |
| Expense | changes only the fields named in `changeFields` |

- A project's `public` is written as `isPublic`.
- A policy's `hasExpiration` is returned by no read. Know it before you update a
  policy: `timeOffPolicyUpdate` and `clockify_time_off_policies_update` ask for it.
- A holiday's color is returned by no read either. Pass it with the update if the holiday has one.
- A holiday that creates time entries is written back only when the read has both `projectId` and `taskId`, even as null.
  Whether the list of holidays always returns them, and the flag itself, is not known. Otherwise set
  `automaticTimeEntryCreation` in the update.
- An update of a client can archive its projects and finish their tasks (`archive-projects`, `mark-tasks-as-done`).
- `projects.updateMemberships` replaces the whole list. A member you leave out loses access.
- When the owner created a time entry field with `required: true`, both the POST response and the next
  workspace list showed `required: false`. The owner then sent a PUT with `required: true` and the next
  list confirmed the change. Check both steps before assuming the field is mandatory.
  This held for [text](../spec/evidence/cassettes/elevation/capabilities-sweep-reference-field-txt-20261214003755291.json#L18-L21),
  [number](../spec/evidence/cassettes/elevation/capabilities-sweep-reference-field-number-20261214004549933.json#L18-L21),
  [link](../spec/evidence/cassettes/elevation/capabilities-sweep-reference-field-link-20261214004744347.json#L18-L21),
  [single choice](../spec/evidence/cassettes/elevation/capabilities-sweep-reference-field-single-20261214005050537.json#L18-L21),
  [multiple choice](../spec/evidence/cassettes/elevation/capabilities-sweep-reference-field-multiple-20261214005246888.json#L18-L21)
  and [checkbox](../spec/evidence/cassettes/elevation/capabilities-sweep-reference-field-checkbox-20261214005736608.json#L18-L21).
- The PATCH of a project's custom field takes only `defaultValue` and `status`. The allowed values belong to the
  workspace's field.

## Deletes

- An active project, client or task cannot be deleted (400). Archive the project or client, or set the task to DONE,
  first. A time-off policy and an expense category are archived first as well.
  `archiveThenDeleteProject` and `archiveThenDeleteClient` do both steps. When the archive succeeds and the delete
  fails, they throw a `PartialOperationError`: `operation.applied` is `["archive"]`, `operation.failedOutcome` says
  whether the delete was refused (`not-applied`) or may have been applied (`unknown`), and `cause` is the delete's
  error. The error still matches every `instanceof` check that matched the delete's error, and keeps its `statusCode`.
- Only a PENDING time-off request can be deleted, through its policy. An approved or rejected one stays.

## Time entries and the timer

- Custom fields are read as `customFieldValues` and written as `customFields`. A write under the read name succeeds and
  stores nothing.
- A create without `start` starts a timer at the server's time.
- An entry can be created on an archived project.
- A project total can disagree with its entries. In a [duplicate comparison](./workspace-evidence.md#visibility-after-a-write)
  all 16 deletions returned 204, but the project went from four minutes to minus four minutes.
  A [second duplicate comparison](../spec/evidence/cassettes/elevation/capabilities-validation-c-duplicate-task-inventory-20261214135147242.json)
  found no matching entries for any of nine users while the project showed minus five minutes.
  In a [separate report comparison](../spec/evidence/cassettes/elevation/capabilities-validation-c-measure-project-restored-20261214132232726.json)
  four one-hour entries were removed and the project later reported minus four hours.
  In [profile D](./workspace-evidence.md#profile-d), even waiting for the expected total after
  each write left a project showing minus one hour after the fourth deletion. The owner checked
  all ten users and found no entries for the project. The [later report check](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-d-reports-20261214165827872.json)
  saw zero on every project read, even while the owner’s detailed reports showed four hours.
  Check the individual entries and the project total before declaring cleanup complete.
- Milliseconds of `start` and `end` are cut off.
- Check the end time in a successful stop response. With [Compact duration](./capabilities.md#timer-duration),
  Clockify returned a two-minute interval for 65- and 66-second requests.
- `timeEntries.updateForUser` with an `end` stops the running timer. `findRunningEntry` and `stopRunningEntry` look only
  at one user, because the workspace-wide list answers 403 to members where only admins see all time entries.
- `timeViewMode=AGGREGATED_TIME_VIEW` and the type BREAK need their workspace settings, otherwise 400 with code 501.

## Dates and time zones

- The time-entry list, `GET /workspaces/{workspaceId}/user/{userId}/time-entries`, reads `start` and `end` as wall
  clock in the user's own time zone and ignores the `Z`. The rule is inferred from seven `Z`-suffixed windows
  measured on 2026-12-10 for one user in America/Los_Angeles: `00:00Z` to `23:59:59Z` listed an entry at 10:00Z and
  not one at 03:00Z, and a start of 10:30Z left out the 10:00Z entry. Other users, other zones and bounds with a
  numeric offset such as `+02:00` were not measured. A report from elsewhere, rows missing from a window that starts
  at `00:00Z`, fits the same rule. The recipe: zones run from UTC-12 to UTC+14, so `entryListBounds`
  (`@apet97/clockify115-sdk/dates`) asks for 14 hours more on each side and `entryStartsIn` keeps the entries that
  start in the window, whichever way Clockify reads the bounds; `startOfDayIn` gives the instant a day starts in a
  zone. `clockify_review_day`, `clockify_review_week` and `clockify_fix_entry` work this way: a day review reads up
  to 52 hours of entries to keep 24, a week 196 to keep 168. The page tools, `clockify_entries_list` and
  `clk115 entries list`, send the bounds as given.
- The reports host reads `dateRangeStart` and `dateRangeEnd` as wall clock in the request's `timeZone` and answers in it.
  With `timeZone: "UTC"`, `Z` means what it says.
- Invoices and expenses refuse a date without a time. Send midnight UTC.
- JavaScript turns `2026-02-30` into 2 March. `resolveRelativeDay` and `resolveInstant` refuse it.

## Reports

- A weekly report takes exactly seven days, as an inclusive or an exclusive interval. Its bounds need `HH:MM:SS`, and a `Z` only in upper case.
- An attendance report needs `attendanceFilter`; an empty object is enough. It needs whole weeks when the overtime period
  is weekly.
- A detailed report names its rows `timeEntries` or `timeentries`. `detailedEntries` reads both.
- A summary report takes one to three groups.
- Detailed reports and exports can run for minutes, so the SDK sets no timeout unless you do.
- The audit log takes at most 31 days and needs both `actions` and `authors`.
- The attendance report takes a range from the first millisecond of a day to the last of a day, such as
  `2026-02-02T00:00:00.000Z` to `2026-02-05T23:59:59.999Z`. Any other range answers 400.
- `GET` of a shared report returns the rendered report.

## Money

| Field | Unit |
|---|---|
| Invoice and payment amounts, hourly and cost rates | minor units (cents) |
| Invoice item `unitPrice` | minor units (cents) |
| Invoice item `quantity` | hundredths of a unit or hour (100 is 1), so `amount = quantity × unitPrice / 100` |
| Expense `amount`, written | major units (dollars) |
| Expense `total`, read | minor units (cents) |

`@apet97/clockify115-sdk/money` converts each of them and refuses an amount that is not exact.

- A rate is written as `{amount}`. Reading a rate route answers 405; the project or the membership holds the value.

## Invoices

- `tax`, `tax2` and `discount` are read as percent × 100 and written as `taxPercent`, `tax2Percent` and
  `discountPercent` in percent. Writing the read names sets them to zero. `invoiceUpdate` converts them.
- A create ignores `note` and `subject`. Set them with an update.
- An update with a `taxPercent` above 0 sets `applyTaxes` of every item to `TAX1`, and the tax amount is 0 unless
  `visibleZeroFields` contains `TAX` (measured again 2026-12-10: an item went from `NONE` to `TAX1`, and `tax` read
  back 1000 for 10 %). `clockify_invoices_update` warns with `invoice_items_taxed` when the invoice has items.
  `invoiceUpdate` adds `TAX`, and refuses an invoice with an item that would lose or gain a tax, for example the second
  one, unless you set `taxPercent`.
- `invoiceUpdate.apply` reads the invoice back after the update. When Clockify acknowledged the update and the read
  failed, it throws a `PartialOperationError` with `operation.applied` `["update"]` and `operation.failed`
  `"read-back"`: the update was applied and only its verification is missing. Any other error means the update's
  outcome is the one `classifyWriteOutcome` gives.
- The status has its own PATCH. A PATCH to `PAID` answers 400 code 501 "Not explicitly possible to change to this status.
  Add payments to invoice to change its status to paid or partially paid." `PAID` and `PARTIALLY_PAID` follow the
  payments: a payment below the balance made the invoice `PARTIALLY_PAID`, and deleting it made it `UNSENT` again
  (measured 2026-12-10).
- A `SENT` invoice deletes with 200; it does not need `VOID` first (measured 2026-12-10).
- An item is written as `{quantity, unitPrice}` with the quantity ×100 and the unit price in minor units:
  `{quantity: 100, unitPrice: 5000}` prints QUANTITY 1.00, UNIT PRICE 50.00 and AMOUNT 50.00 on the invoice, and
  `{quantity: 150, unitPrice: 123456}` has amount 185184 (measured 2026-12-10). `invoiceItemToWire` and
  `invoiceItemFromWire` of `@apet97/clockify115-sdk/money` convert them. The deprecated `invoiceItemUnitPriceToWire`
  multiplies the unit price instead: the amount is right, but 3 × 50.00 prints as 0.03 × 5,000.00.
- An item whose type does not exist answers 404 "Invoice item type with name X not found".
- Recording a payment answers with the invoice, not the payment.
- The invoice settings `GET` body cannot be sent back to `PUT` unchanged: it holds `labels.totalAmount`,
  `defaults.tax`, `defaults.tax2`, `defaults.defaultImportExpenseItemTypeId` and
  `defaults.defaultImportTimeItemTypeId`, which the `PUT` schema does not have. A read-modify-write must keep only the
  `PUT` fields. No SDK, CLI or MCP path rewrites the settings today.

## Expenses

- Create and update are multipart. The receipt file is optional in both.
- `expenseChangeFields` derives `changeFields` from the fields you pass.

## Time off

- The period depends on the policy's unit. A policy in DAYS takes `{start, days}`, a policy in HOURS `{start, end}`.
- The request search takes PENDING, APPROVED, REJECTED and ALL. WITHDRAWN, which a request can have, answers 400.
- A request is set to APPROVED or REJECTED through its policy; the field is `status`.
- A balance assignment adds. Create adds to what is there, update applies a difference, delete needs a note, and create
  answers 201 with an empty body. `balances.update` replaces.
- Measured on 2026-12-10: a grant of 1 updated with `balanceChange: 2` read 3 (204, then the user's balance was 3).
  Update and delete of a grant are for owners and admins: a member, a project manager and a team manager were each
  answered 403 "Access Denied" (code 501) on both.
- A policy's people are read as flat `userIds` and `userGroupIds` and written as `{contains, ids, status: "ACTIVE"}`.
  `approve` is required.

## Holidays

- The people are read flat and written as `{contains, ids, status: "ALL"}`.
- An update takes a name of at most 50 characters. A create took 53.

## Approvals

- `approvals.submitWithType` carries the request type in the path position that the API names `approvalRequestId`.
  `typedApprovalRequest` builds that request.
- The list takes PENDING, APPROVED and WITHDRAWN_APPROVAL, so rejected requests cannot be listed.
- A submission has the period WEEKLY, SEMI_MONTHLY or MONTHLY.
- Adding entries or expenses to a submitted period needs `type`, `TIMESHEET` or `EXPENSE`, in the body. Without it
  every role is answered 400 with code 501 and "type is null but nullable is false". The submission itself needs no
  `type`.
- An entry in an APPROVED period cannot be edited or deleted, by the owner either: measured on 2026-12-10, the member's
  PUT and DELETE and the owner's PUT were answered 403 with code 4005 and "Can't edit approved time entry.".
  `classifyClockifyError` says `entry_approved`. Withdraw the approval first (state `WITHDRAWN_APPROVAL`, by
  whoever approves the timesheet), then edit. A pending (submitted) entry can still be edited (200).
- Nothing on the entry tells: its GET says `isLocked: false`, and `approvalStatus`, `detailedApprovalStatus` and
  the approval level (currentApprovalLevel, not in the spec) read null on GET whether the entry is new, submitted, approved or withdrawn. Handle the 403
  instead of checking these fields first.
- A member can still add a new entry to an approved period (201, measured), and that entry has no approval status.
  An approval that is withdrawn does not go back to PENDING.

## Scheduling

- An assignment is created with the recurring route, which answers an array with one element per occurrence. Without
  `recurringAssignment` it happens once.
- An assignment is changed with a PATCH on the recurring route.
- Publishing works on a window: it publishes every draft in it. Narrow it to users.
- The totals of all projects need `start` and `end` and read `pageSize`; `page-size` and a project id are ignored. The
  totals of one project have their own GET, which needs `start` and `end` too.
- Recurring writes stay with owners, admins and the managing project manager, whatever the scheduling setting says.

## People and roles

- Two keys on one workspace can receive different creation permissions from `GET /workspaces/{workspaceId}`.
  On the [task comparison](./capabilities.md#creation-switches), a Project manager saw
  `onlyAdminsCreateTask: false` and still received 403 creating a task on an unmanaged public project.
  Call `await client.workspace(workspaceId).withSettings(role)` with the acting key and include the actual project relationship.
- The members of a group come from `POST /users/info` with a `userGroups` filter. `listGroupMembers` reads every page.
- `PUT /workspaces/{workspaceId}/users/{userId}` with the status the member already has answers the owner 400 with
  code 501 and "Membership status already ACTIVE". `clockify_users_set_status` reports it as unchanged.
- The user and group lists answer 403 to Members, Project managers and Team managers while `adminOnlyPages` contains
  `TEAM`. `PROJECT` leaves both lists open and closes the task list of a project to Members and Team managers.
- What each role is answered, setting by setting, is in [What each role can do](./roles-and-permissions.md).

## Webhooks

- A delivery carries the webhook's secret in `Clockify-Signature`: a shared secret to compare, not a signature of the
  body. The event's name is in `Clockify-Webhook-Event-Type`, and the body is the record itself, without an envelope.
  Seen with a webhook made in the web app; add-on webhooks were not observed.
- A delivery that is not accepted is sent again, 34 to 58 seconds later in the three cases seen. The second attempt has a
  new `Idempotency-Key`, so the header identifies the attempt. The log has one row per event, with the body that was sent,
  and keeps seven days; `undeliveredWebhookEvents` reads what never arrived.
- The app's "Send test" button delivers a made-up record under the webhook's own event name, signed like any other.
- Create, get and list return the secret. Keep it out of logs.
- `name` is required when an API key creates the webhook, and optional for an add-on.
- Node drops one trailing dot of an IPv4 host, not two. `assertSafeWebhookUrl` drops all of them, so `127.0.0.1..` does
  not get past it.

## Routes that do not work

These answer 404 or 405, so the SDK has no method for them.

| Route | Instead |
|---|---|
| Stop the timer | `stopRunningEntry` |
| Archive a project or client | `projectUpdate`, `clientUpdate` with `archived: true` |
| Get one time-off request | `findTimeOffRequest` |
| Get one holiday | `findHoliday` |
| Get one custom field | `findCustomField` |
| Get one user group or its users | `findUserGroup`, `listGroupMembers` |
| Create or change a single scheduling assignment | `scheduling.createRecurring`, `scheduling.updateRecurring` |
| Update a workspace or its settings | the web app |
