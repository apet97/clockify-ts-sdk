# How the Clockify API behaves

What the live API does that its documentation does not say, and the helper that deals with it. Every statement was
observed on a real workspace. [The evidence ledger](../spec/evidence/discrepancies.md) has the probes, the dates and the
open questions; the names in parentheses are its entries. Clockify can change any of this without notice.

- [Authentication and hosts](#authentication-and-hosts)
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
  with code 1000. An unknown API key is 401 with code 4003, an invalid add-on token 401 with code 4017
  (`auth.401-code-taxonomy`). `createClockifyClient` takes exactly one credential.
- Some endpoint families refuse every add-on token, whatever its scopes, with a 401 that says the endpoint is not
  accessible to add-ons. Which families is an observation, not a contract: webhooks, custom-field changes and
  `GET /workspaces` were refused, and an add-on was also reported creating a webhook. `mapAddonTokenRestriction` tells
  this apart from a bad token.
- Reports and the audit log have their own hosts. The SDK routes each operation. Only the global profile is confirmed
  live; a regional one must be acknowledged as unconfirmed.
- No endpoint answers with a redirect, so the SDK follows none.
- A base URL with `?` or `#` is refused, because every path appended to it would end up behind that character.

## Errors and limits

- The code in the body is a JSON number and says little: 501 is any failed validation, 3000 any malformed request,
  including a route that does not exist. Read the status and the message too (`errors.body-code.is-numeric-not-string`).
- A wrong id, a deleted record and a record of another workspace all answer 400 with code 501 and "doesn't belong to
  Workspace", not 404 (`projects.get.deleted-returns-400-not-404`). `classifyClockifyError` says `not_found`.
- An endpoint that the plan does not include can answer 401 or 403 with `Wrong subscription plan` instead of 402.
  `classifyClockifyError` says `feature_unavailable`, and only when that text is a line of its own.
- 403 is not always a missing role. Code 4030: the workspace forces the timer, so no write may set `end` or edit
  `start`. Code 1003: the time entry is in a locked period. Code 1006: the expense is. Code 501: rates are switched off.
- 400 can be a quota: code 4000 seats, 4033 custom fields, 40999 workspaces.
- There is no idempotency key; the header is accepted and ignored (`clockify.api.idempotency-key.unsupported-noop`).
  A write that times out may have been applied, so the SDK does not repeat one by itself. `classifyWriteOutcome` says
  which failures are ambiguous.
- 429 carries `Retry-After` or `X-RateLimit-Reset`. `X-Request-Id` is not echoed; `x-amz-cf-id` identifies a response.
- Error texts repeat submitted values. `err.message` leaves the body out; `clockifyErrorDetail` includes it.
- A name is taken while its project, client or tag exists, archived or not, and a create with it answers 400. It is free
  again after the delete.

## Lists

- `page-size` is clamped to 200 without an error. Most lists answer `Last-Page: true` or `false`, and that header
  decides: a full last page and a short middle page both occur (`pagination.last-page-header.live-audit-2026-05-25`).
  `iterAll` follows it.
- Page numbers start at 1, with two exceptions that start at 0: the entity changes and a webhook's delivery log. The
  page size has other names too: `limit` for the entity changes, `size` for the delivery log, `pageSize` for shared
  reports. On 2026-12-01 the web app read the first rows of the log as page 0. `undeliveredWebhookEvents` and
  `clk115 api --all` allow for all of it, and the first refuses a `pageSize` above 200.
- The holidays and the custom fields come as one list, whatever `page-size` says, without `Last-Page`.
- Without `archived`, a list returns archived and active rows. Only `archived=false` leaves the archived ones out
  (`list.archived-default-returns-both`).
- Some lists come in an envelope: time-off requests `{count, requests}`, webhooks `{workspaceWebhookCount, webhooks}`,
  expenses `{expenses: {expenses, count}}`. The three entity-change lists are plain arrays.
- The approval list ignores a user and a date window (`approvals.list.userid-and-date-params-ignored`), and the expense
  list ignores `start` and `end` (`expenses.list.start-end-ignored-client-filtered`). `listExpensesFiltered` filters the
  rows and says when it could not read them all.
- A row can hold `null` where a value is expected: an expense's `category`, a time-off request's `status`, a member's
  `settings`.
- `timeEntries.getMultipleTimeEntries` is a POST that only reads. It leaves unknown ids out without an error.

## Updates that replace the record

A PUT replaces the record. A field that the body leaves out is cleared, reset, kept or refused, depending on the field.
`clockify-sdk-ts-115/updates` reads the record, carries over every field that the read returns, in the form that the
PUT accepts, and applies only your change. A record without a field that the live read always has is refused.

| Record | A PUT without the field |
|---|---|
| Time entry | clears project, task, tags, description and custom fields |
| Tag | resets `archived` to false, so a rename restores an archived tag |
| Client | clears `ccEmails`. Two observations of the currency contradict each other, so it is carried |
| Project | resets `isPublic` and `billable` to false and keeps the rates. Color, note, client and the archived flag are unconfirmed, so they are carried (`project.update.omitted-field-semantics-unconfirmed`) |
| Invoice | clears note, subject and addresses, sets tax and discount to zero |
| Holiday | refuses a missing name, period or recurrence ("must not be null") and a holiday that applies to nobody (`holidays.update.replace-and-scope-filter`). Whether a missing color is cleared is not known |
| Time-off policy | accepts it without `hasExpiration`, `archived` and people. What it sets them to is not known |
| Expense | changes only the fields named in `changeFields` |

- A project's `public` is written as `isPublic`.
- A policy's `hasExpiration` is returned by no read (`schemas.minor-wire-mismatches`). Know it before you update a
  policy: `timeOffPolicyUpdate` and `clockify_time_off_policies_update` ask for it.
- A holiday's color is returned by no read either. Pass it with the update if the holiday has one.
- A holiday that creates time entries is written back only when the read has both `projectId` and `taskId`, even as null.
  Whether the list of holidays always returns them, and the flag itself, is not known. Otherwise set
  `automaticTimeEntryCreation` in the update.
- An update of a client can archive its projects and finish their tasks (`archive-projects`, `mark-tasks-as-done`).
- `projects.updateMemberships` replaces the whole list. A member you leave out loses access.
- The PATCH of a project's custom field takes only `defaultValue` and `status`. The allowed values belong to the
  workspace's field.

## Deletes

- An active project, client or task cannot be deleted (400). Archive the project or client, or set the task to DONE,
  first. A time-off policy and an expense category are archived first as well (`deletes.archive-first`).
  `archiveThenDeleteProject` and `archiveThenDeleteClient` do both steps, and report it when only the first succeeded.
- Only a PENDING time-off request can be deleted, through its policy. An approved or rejected one stays
  (`time-off.requests.delete.policy-scoped-only-pending`).

## Time entries and the timer

- Custom fields are read as `customFieldValues` and written as `customFields`. A write under the read name succeeds and
  stores nothing (`time-entries.create.custom-field-write-key`).
- A create without `start` starts a timer at the server's time.
- An entry can be created on an archived project (`time-entries.create.archived-project-accepted`).
- Milliseconds of `start` and `end` are cut off.
- `timeEntries.updateForUser` with an `end` stops the running timer. `findRunningEntry` and `stopRunningEntry` look only
  at one user, because the workspace-wide list answers 403 to members where only admins see all time entries.
- `timeViewMode=AGGREGATED_TIME_VIEW` and the type BREAK need their workspace settings, otherwise 400 with code 501.

## Dates and time zones

- The time-entry list reads `start` and `end` as wall clock in the account's time zone and ignores `Z` or an offset
  (`time-entries.list.window-evaluated-as-wall-clock-in-account-timezone`).
- The reports host reads `dateRangeStart` and `dateRangeEnd` as wall clock in the request's `timeZone` and answers in it.
  With `timeZone: "UTC"`, `Z` means what it says
  (`reports.date-range.evaluated-as-wall-clock-in-request-timezone`).
- Invoices and expenses refuse a date without a time. Send midnight UTC.
- JavaScript turns `2026-02-30` into 2 March. `resolveRelativeDay` and `resolveInstant` refuse it.

## Reports

- A weekly report takes exactly seven days, as an inclusive or an exclusive interval
  (`reports.weekly.exact-seven-day-window`). Its bounds need `HH:MM:SS`, and a `Z` only in upper case.
- An attendance report needs `attendanceFilter`; an empty object is enough. It needs whole weeks when the overtime period
  is weekly.
- A detailed report names its rows `timeEntries` or `timeentries`. `detailedEntries` reads both.
- A summary report takes one to three groups.
- Detailed reports and exports can run for minutes, so the SDK sets no timeout unless you do.
- The audit log takes at most 31 days and needs both `actions` and `authors`.
- `GET` of a shared report returns the rendered report.

## Money

| Field | Unit |
|---|---|
| Invoice and payment amounts, hourly and cost rates | minor units (cents) |
| Invoice item `unitPrice` | minor units × 100, because `amount = unitPrice × quantity / 100` |
| Expense `amount`, written | major units (dollars) |
| Expense `total`, read | minor units (cents) |

`clockify-sdk-ts-115/money` converts each of them and refuses an amount that is not exact
(`invoices.items-unit-price-scale`, `money.amount-units.expenses-major-invoices-minor`).

- A rate is written as `{amount}`. Reading a rate route answers 405; the project or the membership holds the value.

## Invoices

- `tax`, `tax2` and `discount` are read as percent × 100 and written as `taxPercent`, `tax2Percent` and
  `discountPercent` in percent. Writing the read names sets them to zero. `invoiceUpdate` converts them.
- A create ignores `note` and `subject`. Set them with an update (`invoices.create.note-subject-dropped`).
- An update with a `taxPercent` sets `applyTaxes` of every item to `TAX1`, and the tax amount is 0 unless
  `visibleZeroFields` contains `TAX`. This was seen on 2026-11-18 in another workspace and is not in the ledger.
  `invoiceUpdate` adds `TAX`, and refuses an invoice with an item that would lose or gain a tax, for example the second
  one, unless you set `taxPercent`.
- The status has its own PATCH.
- An item whose type does not exist answers 404 "Invoice item type with name X not found".
- Recording a payment answers with the invoice, not the payment (`invoices.payments.post-returns-invoice`).

## Expenses

- Create and update are multipart. The receipt file is optional in both.
- `expenseChangeFields` derives `changeFields` from the fields you pass.

## Time off

- The period depends on the policy's unit. A policy in DAYS takes `{start, days}`, a policy in HOURS `{start, end}`
  (`time-off.submit.period-shape-is-policy-type-dependent`).
- The request search takes PENDING, APPROVED, REJECTED and ALL. WITHDRAWN, which a request can have, answers 400.
- A request is set to APPROVED or REJECTED through its policy; the field is `status`
  (`time-off.change-status.union-and-note`).
- A balance assignment adds. Create adds to what is there, update applies a difference, delete needs a note, and create
  answers 201 with an empty body (`time-off.balance-assignment.create-is-additive`). `balances.update` replaces.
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

## Scheduling

- An assignment is created with the recurring route, which answers an array with one element per occurrence. Without
  `recurringAssignment` it happens once (`scheduling.createRecurring.returns-array-and-publish-is-range-scoped`).
- An assignment is changed with a PATCH on the recurring route.
- Publishing works on a window: it publishes every draft in it. Narrow it to users.
- The totals of all projects need `start` and `end` and read `pageSize`; `page-size` and a project id are ignored. The
  totals of one project have their own GET, which needs `start` and `end` too
  (`scheduling.list-per-project.start-end-required-camel-pagesize`).
- Recurring writes stay with owners, admins and the managing project manager, whatever the scheduling setting says.

## People and roles

- The members of a group come from `POST /users/info` with a `userGroups` filter. `listGroupMembers` reads every page.
- When admin-only pages include projects, team or reports, the user and group lists answer 403 to everybody else.

## Webhooks

- A delivery carries the webhook's secret in `Clockify-Signature`: a shared secret to compare, not a signature of the
  body. The event's name is in `Clockify-Webhook-Event-Type`, and the body is the record itself, without an envelope.
  Seen on 2026-12-01 with a webhook made in the web app; add-on webhooks were not observed
  (`webhook.signature-scheme.shared-secret-not-hmac-doc-only`).
- A delivery that is not accepted is sent again, 34 to 58 seconds later in the three cases seen. The second attempt has a
  new `Idempotency-Key`, so the header identifies the attempt. The log has one row per event, with the body that was sent,
  and keeps seven days; `undeliveredWebhookEvents` reads what never arrived.
- The app's "Send test" button delivers a made-up record under the webhook's own event name, signed like any other.
- Create, get and list return the secret. Keep it out of logs.
- `name` is required when an API key creates the webhook, and optional for an add-on
  (`webhook.create.name-required-on-api-key-not-addon`).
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
