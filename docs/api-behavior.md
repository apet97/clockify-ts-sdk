# How the Clockify API behaves

This guide describes the behavior observed on test workspaces and the SDK rules that handle it.
**Seen elsewhere** marks observations from a production migration or a separate probe. Those results
are outside this repository's recordings. Clockify can change this behavior without notice.

- [Authentication and hosts](#authentication-and-hosts)
- [Add-on token access](#add-on-token-access)
- [Errors and limits](#errors-and-limits)
- [Write outcomes](#write-outcomes)
- [Lag after a write](#lag-after-a-write)
- [Lists](#lists)
- [Page integrity](#page-integrity)
- [Workspace profile](#workspace-profile)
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
- [Add-on token access](#add-on-token-access) lists required scopes and operations that refused an installation token.
  `mapAddonTokenRestriction` distinguishes an inaccessible operation from an invalid token. A separate report of an
  add-on creating a webhook remains unconfirmed by this recording.
- Reports and the audit log have their own hosts. The SDK routes each operation. Only the global routing
  profile was tested live. Acknowledge unconfirmed routing when using a regional client. The
  [permission lookup](./capabilities.md) uses the same role evidence across hosting regions.
- No endpoint answers with a redirect, so the SDK follows none.
- A base URL with `?` or `#` is refused, because every path appended to it would end up behind that character.

## Add-on token access

The [scope recording](../spec/evidence/recordings/addon-scopes.json) covers 175 operations on
`developer.clockify.me` on 2026-12-16. It used installation tokens. Production and regional hosts remain untested.

A 401 for an add-on token has three meanings. Read the message to tell them apart.

| Meaning | Answer | What to do |
| --- | --- | --- |
| The token is not valid | Code 4017 | Use the token of a current installation. |
| The manifest does not declare the scope | `Addon with id <id> does not have permission <SCOPE>.` | Add the scope that the message names to the manifest. |
| The developer API refused add-on access | `API is not accessible.` | Treat the operation as unreachable with an installation token. |

Token facts measured on `developer.clockify.me` on 2026-12-20 with an add-on the owner installed by link
([recording](../spec/evidence/recordings/addon-token.json)):

- A call outside the manifest's scopes answers 401 `Addon with id <id> does not have permission TAG_READ.`, not 403.
- Uninstall revokes the installation token at once (401, code 4017). A reinstall issues a new token with a new
  `addonId` and the same `user`. Store the token from each `INSTALLED`, and do not key data by `addonId`.

### Who an add-on token acts as

Measured on `developer.clockify.me` on 2026-12-22 with an add-on that holds every scope
([recording](../spec/evidence/recordings/addon-user-tokens.json),
[expenses](../spec/evidence/recordings/addon-user-tokens-expenses.json)). Each compared request went out with a person's
API key and directly after it with that person's user token.

| Token | Who acts | With which rights | How long | Label |
| --- | --- | --- | --- | --- |
| Installation token, from `INSTALLED` | The workspace owner. `GET /user` answers the owner's profile, and an entry or a timer without a user belongs to the owner. The token's `user` claim names the add-on's own user, who is no member and holds no entries. | The owner's, within the scopes of the manifest. Shared reports are refused with 403. | 100 years, until uninstall | Measured. The owner had also installed the add-on, so the recording does not tell the owner from the person who installs. |
| User token, from a page's `auth_token` or from the exchange | The person whom `user` names | That person's. 52 of 54 compared pairs that did not list expenses had the same status and body. The other two are `webhooks.list`, below. | 30 minutes | Measured for an owner, an admin, a team manager and a member. Inferred for a project manager. |
| Webhook and lifecycle signature | Nobody | None. It proves who sent a request. | | Documented by Clockify |

- A missing rights check is open to every viewer when the add-on uses the installation token. With the user token,
  Clockify refuses what the person may not do: a member's change or delete of another person's entry answers 403.
- `workspaceRole` is `OWNER`, `ADMIN` or `REGULAR_USER`. A team manager's token says `REGULAR_USER`, like a member's.
  Read a manager's role from `GET /workspaces/{workspaceId}/users?include-roles=true`.
- `expenses.list` without `user-id` answers a user token in another way than an API key. An API key lists the caller's
  own expenses. A user token lists everybody's to an owner or an admin, and a team manager and a member get 403
  `Access Denied`. With `user-id` both credentials give the same list, also to a member who asks for their own.
- `webhooks.list` answers an owner's and an admin's user token with 401 `API is not accessible.`, and a member's with
  403 `Access Denied`.
- To log time for a person from a job, name the person: `timeEntries.createForUser` with the installation token
  answered 201 for a member. To stop a timer that the installation token started, use the owner's user ID. The add-on's
  own user ID answers 404.

`POST {backendUrl}/addon/user/{userId}/token` turns the installation token into the user token of one person. Clockify
documents this route in the add-on guide. The OpenAPI document does not hold it, so the SDK has no operation for it.
`backendUrl` is the claim of the token: with `/v1` in front of `/addon` the route answers 404. The answer is the token as
plain text.

| Request | Answer |
| --- | --- |
| The installation token, or the user token of an owner or an admin | 200. An admin also gets the owner's token. |
| The user token of a team manager or a member, or an API key | 403, code 501, `Access Denied` |
| An ID that no user of the workspace has | 400, code 501, `User doesn't belong to Workspace` |
| A user's ID in upper case | 400, code 501, `User doesn't belong to Workspace` |
| 24 characters that are not hexadecimal (24 times `z`) | 400, code 501, `invalid hexadecimal character: [z]` |
| An ID of another length than 24 characters | 400, code 501, `state should be: hexString has 24 characters` |
| A token that Clockify did not sign | 401, code 4017 |
| No credential, or an add-on token and an API key together | 401, code 1000, `Multiple or none auth tokens present` |

Not measured: whether the exchange needs a scope, what a user token still allows after its person's role changes or the
person leaves, a user token without the scope of an operation, a user token on the operations other than `webhooks.list`
that Clockify closes to add-ons, and the user token of a project manager.

### Scope refusals

Clockify documents 403 for a missing scope. The probe received 401. In 148 cases, that response named
a required scope. Each follow-up token carried 15 scopes together, either all read scopes or all write scopes.
There was no second scope refusal with those tokens. This cannot establish that one scope alone suffices or
exclude another required scope in the same group. Twelve writes had no follow-up with a granted token.

A workspace role, plan or setting can still block a request. These four operations returned HTTP 403 even
with the named scope present. The original refusal still establishes the scope requirement.

| Operation | Required scope | With the scope |
| --- | --- | --- |
| `holidays.listInPeriod` | `TIME_OFF_READ` | 403 |
| `scheduling.changeRecurringPeriod` | `SCHEDULING_WRITE` | 403 |
| `sharedReports.list` | `REPORTS_READ` | 403 |
| `sharedReports.create` | `REPORTS_WRITE` | 403 |

Use `scopesForOperations` from `@apet97/clockify115-sdk/addon-scopes` to plan a manifest. Inspect its
`unreachable` and `unverified` lists too. `operationsForScopes` matches an array of scope names to operations
with those requirements. Neither lookup grants access. The `OperationPolicy` type maps each operation to its
scope evidence and read or write effect at compile time.

The probe classified 22 calls as `unreachable`. Each returned `API is not accessible.`

- `workspaces`: `list`, `create`, `addLimitedUsersWithInfo`
- `webhooks`: `list`, `listForAddon`, `create`, `get`, `update`, `delete`, `searchLogs`, `updateToken`
- `customFields`: `createForWorkspace`, `deleteForWorkspace`
- `entityChangesExperimental`: `listCreated`, `listDeleted`, `listUpdated`
- `templateDeprecated.getTemplates`, `templateDeprecated.createMany`, `templateDeprecated.getTemplate`
- `balanceAssignment.createBalanceAssignment`, `balanceAssignment.updateBalanceAssignment`, `balanceAssignment.deleteBalanceAssignment`

Five operations are `unverified`. Their answers left the scope requirement open.

| Operation | Answer without a scope |
| --- | --- |
| `sharedReports.view` | 404 `NOT FOUND` |
| `auditLogReport.search` | 405 without a message |
| `templateDeprecated.update` | 500 `Internal server error.` |
| `templateDeprecated.delete1` | 500 `Internal server error.` |
| `webhooks.getWebhookEventStatusesWithLatestLog` | 400 `Webhook doesn't belong to Workspace` |

## Errors and limits

- The code in the body is a JSON number and says little. Code 501 comes with failed validations, unknown records and
  [refused roles](../spec/evidence/cassettes/elevation/capabilities-policy-20261213053538541.json#L243), and the
  owner's time-off policy create [in the same run](../spec/evidence/cassettes/elevation/capabilities-policy-20261213053538541.json#L215)
  answered 400 with code 400. Read the status and the message too.
- A wrong id, a deleted record and a record of another workspace all answer 400 with code 501 and "doesn't belong to
  Workspace", not 404. `classifyClockifyError` says `not_found`.
- An endpoint that the plan does not include can answer 401 or 403 with `Wrong subscription plan` instead of 402.
  `classifyClockifyError` says `feature_unavailable`, and only when that text is a line of its own.
- A `FREE` workspace refused with other answers (recorded 2026-12-22, `spec/evidence/plan-free-20261222.json`). Each group
  of operations has its own status, code and sentence: 400 with code 400 and
  `This feature (BILLABLE_HOURS) is not available on your current plan. …` for a new billable project, 400 with code 402
  for shared reports, 400 with code 501 for a CSV export and for a detailed or summary report over 40 days
  (`Your workspace's subscription plan doesn't support the selected date range.`; that the limit is 31 days is documented,
  not measured), 403 with code 501 and `Access Denied` for
  invoices, expenses, time off, holidays, scheduling and custom fields, 403 for project settings and rates. The 403
  answers speak of a permission, not of the plan, so read the workspace's `features` to tell the two apart.
  The [plan table](../spec/model/plans.md#recorded-on-the-free-plan) has every recorded refusal.
- HTTP 403 can also indicate a workspace setting. Code 4030 means [Force timer](./capabilities.md#force-timer)
  blocked that request. Current timers could still be stopped. Code 1003 indicates a locked time entry and 1006
  a locked expense. Code 4005 indicates an approved period (see [Approvals](#approvals)). Code 501 can occur
  with disabled rates and with other refusals.
- 400 can be a quota: code 4000 seats, 4033 custom fields, 40999 workspaces.
- Clockify accepts and ignores the idempotency header. A timeout may follow a successful write.
  See [Write outcomes](#write-outcomes) before sending another request.
- Rate limits: Clockify documents, per workspace and API key, 30 requests an hour on FREE, 20 a second on TRIAL,
  BASIC, STANDARD and PRO, and 50 a second on ENTERPRISE; an add-on gets 50 a second on one workspace. It documents
  no header. **Seen elsewhere** on the Trial plan, a 429 response had no `Retry-After` or `X-RateLimit-*` header.
  The SDK uses `Retry-After` or `X-RateLimit-Reset` when present. Otherwise it backs off from 1 s up to 60 s with
  jitter. `createRequestPacer` from `@apet97/clockify115-sdk/rate-limit` spaces requests and halves the rate after a 429.
- An ID that names no record is answered 400 with code 501 and `<Record> doesn't belong to Workspace` (project,
  client, tag, time entry, webhook, invoice; `Task doesn't belong to Project`), also for an update or delete and for an
  entry naming an unknown `projectId`. Measured on 2026-12-19 with the owner's API key
  ([recording](../spec/evidence/recordings/unknown-ids.json)); a Member, Project manager or
  Team manager asking for a private project of others gets 403 with code 501 instead. A malformed ID (`not-an-id`, or
  24 characters that are not hexadecimal) gets the same 400 and message for a single project, task, client, tag or
  time entry (2026-12-20, [recording](../spec/evidence/recordings/malformed-ids.json)). The task list of an unknown
  project answered either 400 `Project doesn't belong to Workspace` or 404 `PROJECT with ID '<id>' not found`, both
  with code 501, varying between identical requests: map both to "not found".
- The detailed report showed a new, changed or deleted entry on the first read, within 0.5 s, in nine of nine writes
  ([recording](../spec/evidence/recordings/unknown-ids.json), `reportLag`).
- `X-Request-Id` is not echoed. `x-amz-cf-id` identifies a response.
- **Seen elsewhere** a new record can briefly appear to be missing. See [Lag after a write](#lag-after-a-write).
- Error texts repeat submitted values. `err.message` leaves the body out; `clockifyErrorDetail` includes it.
- A name is taken while its project, client or tag exists, archived or not, and a create with it answers 400. It is free
  again after the delete.
- Input limits, measured on 2026-12-20 with the owner's API key ([recording](../spec/evidence/recordings/input-limits.json),
  [more](../spec/evidence/recordings/input-limits-more.json)); refusals are 400 with code 501 and the message is exact.
  Names: tag and client 100 (`Tag name cannot be longer than 100.`), project 2 to 250, task 1 to 1000, custom field 2
  to 250, expense category 250, time-off policy 2 to 100, holiday 2 to 100 on create but 2 to 50 on update (`length
  must be between 2 and 50`). Names are trimmed; a blank one is `... is required`. A name with `<`, other characters and then
  `>`, such as `a<b>`, is refused with 400 in every one of these records and in a user group, on create and update. `a<b`,
  `a>b` and `a<>b` are stored (`live-renamed-tags.json`).
  A duplicate (padded or archived too) of a tag, client, project, task, custom field, category or policy is refused,
  another case is accepted, and invoice numbers may repeat. Text: client note and address 3000, project note 16384,
  entry description 3000 (kept untrimmed), expense notes 3000, payment note 1000. Numbers: rates and budgets at least
  0 (`Amount has to be a positive value.`), whole numbers below 2^31 (12.345 is stored as 12; larger is a 3002 JSON
  parse error); expense amounts may be negative and are stored in cents, half up; payments at least 1; tax -100 to
  100; balances at most 10000. Dates: entry, expense and invoice dates need seconds and a zone (a date, no zone or no
  seconds is refused); milliseconds are cut and offsets stored in UTC; an end before the start is refused, as is an
  entry over 999 hours; zero length, over 24 hours, across midnight, overlapping and future entries are accepted.
  Bulk: an empty ID list is refused, 1000 unknown IDs are checked one by one, and 500 IDs in a bulk delete's query get
  an HTML 400. `@apet97/clockify115-sdk/input-limits` checks these before sending. With the admin, team manager,
  project manager and member keys (`input-limits-<role>.json`) the same limit answers come first, before any role
  check: a member gets `Tag name cannot be longer than 100.` even where it may not create the record. A valid request
  the role may not make answers 403 `Access Denied` (a duplicate client or project create, an invoice duplicate, item
  or import, a project's custom field or members for team and project managers and members). An empty invoice number
  was answered `Invoice number is required` or `Invoice ID has to be between 1 and 3000 characters long`.
- A request with several invalid fields gets one refusal, and which one varies between identical sends. Sending
  each refused write many times (16 sends each) showed more than one message for many of them: an empty holiday
  update answered `must not be null` or `must not be blank`. Such an error claim lists every answer seen under
  `oneOf`, with the number of `samples`. Match any of them, and fix every field you know is wrong, not only the one named.
- A call the workspace plan does not include is refused before it is sent by `planGuard(client, workspaceId)`: it
  reads the plan, `features` and `workspaceSettings` once (`workspaces.get`), then `check(action, input)` or
  `call(action, input)` throws `PlanUnavailableError` (`code: "plan_feature_unavailable"`, `requiredPlan`,
  `features`, and `answer`, what Clockify would reply). A call a workspace setting refuses throws
  `SettingsConflictError` (`code: "settings_conflict"`): a switched-off feature (403 code 501 `Access Denied`), an end
  time on a new entry of the caller under Force timer, or a finished entry without a field the workspace requires.
  The plan matrix is [`spec/model/plans.json`](../spec/model/plans.json) ([summary](../spec/model/plans.md)).

## Write outcomes

Save a unique marker before you create a record. A response can be lost after Clockify stores a change.
`runWrite` from `@apet97/clockify115-sdk/write-outcome` calls the supplied write function. It calls it again only
after Clockify's own rate-limit refusal (see below), so the function must send one write and nothing after it.

| Status | Meaning | Next step |
| --- | --- | --- |
| `created` | Clockify acknowledged the write and the response passed the ID check. | Keep the result. |
| `refused` | The write was not applied. It never left the SDK (reason `not-sent`, status code 0), or Clockify's own rate limit refused every send (reason `rate-limited`). | Fix the cause, or wait, and send it. |
| `possibly-committed` | Clockify may have applied the change. | Search for the marker. Do not resend the write. |

The generated client marks operations that return a newly created record with `Operation.expectsId`.
For these operations, `runWrite`, `toOperationReceipt` and CLI batch require a nonblank string `id`.
A receipt with a missing ID throws `ClockifyResponseDecodeError`. For a custom promise, set
`expectsId: true` on the receipt or supply `WriteOptions.extractId` for a different response shape.
Use `extractId: false` for a write that returns no ID. A missing ID, a timeout after dispatch, a lost
connection, a 3xx or 5xx response, an oversized or unreadable body, a 429 without Clockify's own message and any
other 4xx all leave the result uncertain (AM-4): `runWrite` reports such a 429 as `possibly-committed` with cause
`rate-limited`, and another 4xx with cause `error-reply`.

`isClockifyRateLimitBody` recognizes Clockify's own 429: a complete UTF-8 JSON body within 64 KiB whose `message` is
exactly `Too many requests!` or `Too many requests`. Clockify's own rate limit refuses a write before applying it
(`rate.apiKey.applied` and `rate.addon.applied` are owner-stated `no`, decided 2026-12-20). The owner measured it in
production on app.clockify.me in a Trial workspace with an API key: on 2026-11-18, 300 creates at 50 a
second drew 182 answers of 429 with `{"message":"Too many requests!","code":429,"rateLimitCode":null,"customMessage":"You have reached limit of 20 requests per second allowed on Trial plan."}`
and no `Retry-After`, and a listing 20 s later held none of them; on 2026-11-19 a complete list 15 s after 300 more
creates held all 130 accepted entries and none of the 170 refused ones. Clockify documents the spelling without the
exclamation mark for add-ons; the add-on response body remains unmeasured and is taken as the same refusal.
So `runWrite` sends a write that Clockify refused this way again after a pause, at most
10 retries: the refusal's `Retry-After` (at most 60 s), or else 1 s
doubled per resend up to ten times that pause, plus a random jitter of up to half that pause, so writers
refused together do not resend at once (pass `random` to fix it in tests). `beforeResend` runs before each resend: check a job's fence
there, and check that the record that the body was built from has not changed. A whole-record body from before the pauses would
undo what another client changed since. Every other writer uses the same loop, `resendRefusedWrite`: plan `apply` and `reconcile` (within the write deadline, and
checking again before each resend that a create's matching records, or the record of an update or a delete, are still as the plan saw them), the CLI commands, the MCP server's write tools and the add-on SDK's client.
An update of the CLI or of the MCP server that sends a whole record reads it again before each resend. When every send was refused, the outcome is `refused` with reason `rate-limited`. A 429 with any other body
may come from something in front of Clockify after the write was applied, so it is never resent; nor is a timeout or
a 5xx. A call whose earlier attempt was ambiguous stays uncertain whatever the later 429 says.

The SDK retries reads by default. Its transports never send a write again after an answer, a 429 included: a PUT or DELETE
opt-in on the client or in its retry policy repeats only an operation with observed evidence
that a repeat is harmless: a repeatSafe claim measured by sending the write twice in the developer workspace
(47 PUT and DELETE operations have one; `behavior(operation).repeatSafe` names them). A custom list of statuses cannot override this rule.
The SDK never retries POST or PATCH. Pass `{ write: true }` to `toOperationErrorReceipt` for a write.
An uncertain write sets both `receipt.replaySafe` and `receipt.retryable` to false.
The CLI batch command retries only reads after a 429, and resends a write only after Clockify's own refusal, as above; a
write refused every time is `rejected` and stops the batch. A write answered with another 429 or another 4xx is `unknown`;
the batch never resends it and stops.

An empty 404 from `workspaces.addLimitedUsersWithInfo` is uncertain. On 2026-10-26, a production
probe received that response after Clockify added the member. Check the workspace membership before taking action.

Supply `WriteOptions.readBack` to `runWrite` or call `resolveUncertainWrite` separately. Search for the original marker.
Return `found` with the record, `absent` after a complete empty search or `unreadable` for a failed or incomplete
search. The SDK repeats an empty search once. Even two empty searches never trigger another write.

For a time entry created in the current run, pass
`settlement: { kind: "current-run-time-entry", writtenAt, writeDeadlineMs }`.
Use the time of the uncertain answer for `settlement.writtenAt`. The first search waits until twice the write deadline
has elapsed. Earlier runs and structure creates use the default 5 s wait. The second search waits another 30 s.

The default deadline covers headers and body for typed responses. It is 180 s for a read and 30 s for a write.
The SDK limits decoded response bodies to 32 MiB and applies the smaller 64 KiB limit to 429 bodies.
For raw streams use `boundedFetch` from `@apet97/clockify115-sdk/bounded-fetch` to bound headers and body
with one deadline. It cancels an oversized response and raises `ResponseTooLargeError`. `parseRetryAfterMs`
accepts a delay in seconds or a future HTTP date.

## Lag after a write

A successful write can take time to appear in a read. `createClockifyLag` from `@apet97/clockify115-sdk/lag`
bounds the waits. Here `lag` is the object it returns. The default scale is 1. The SDK accepts any finite nonnegative scale and caps each wait at 2,147,483,647 ms. Use `scale: 0` in tests to skip delays and keep every read.
An abort signal stops the sequence.

**Seen elsewhere** during production imports, the following observations informed the defaults.
Clockify gives no guarantee of visibility at these times.

| Read | Wait and limit | Observation or policy |
| --- | --- | --- |
| `lag.retryNotFound` | After a 404, wait 1, 2, 4 and 8 s. Make at most five reads. | On 2026-11-18, 17 of about 6,600 immediate entry reads returned 404 after a 201. |
| `lag.readJustCreated` | Use the same waits for 404 or a 400 containing `doesn't belong to Workspace`. Use this only for a record just created. | Ten imports across six workspaces saw that 400 within 1 s of creating a client, from 2026-11-20 to 2026-12-08. |
| `lag.readCreatedEntry` | Wait 1 s before reading by ID, then use `lag.retryNotFound`. | Two initial runs on 2026-11-19 read 2,008 entries without a 404. |
| `lag.readAgainUnless` | If the first value differs from the expected value, wait 1 s and read again with 404 handling. | The 2026-11-18 probe found three entries with an earlier cost rate. |
| `lag.confirmProjectMemberRates` | Wait 1 s before each read. Count failures toward the five-read limit. Return false if the rates never match. | The same probe found a lost hourly rate after a cost-rate write. Both writes returned 200. |
| Uncertain create | For a current-run time entry wait twice the write deadline since the uncertain answer. Otherwise wait 5 s before the marker search. After an empty search, wait 30 s and search again. | The 2026-11-18 probe listed all 100 entries at 5, 30, 90 and 180 s. It did not test immediate visibility. |
| Final check | Use `lag.pauseSince` with `policy.lag.final` from `@apet97/clockify115-sdk/behavior` to allow 30 s after the last write. | Policy: writes settle before the final list is checked. |
| Deleted entry | Allow 10 s between checks with `policy.lag.deletion`. | A 2026-10-02 probe got 400 with code 501 for a deleted or nonexistent entry. |

On 2026-11-19, six runs created 5,608 entries without a wrong rate or failed request. Those runs combined
waits, readbacks and selective rate corrections. `lag.confirmProjectMemberRates` only reads and compares rates.

## Lists

- `page-size` is not clamped to 200. In a [read-only check](../spec/evidence/cassettes/elevation/lists-readonly-20261218021147869.json),
  `timeEntries.listForUser`, `projects.list`, `clients.list` and `tags.list`, with 205 to 207 rows each, returned 201
  rows for `page-size=201` and every row with `Last-Page: true` for `page-size=1000`. The limit of 200 in `iterAll`
  and `iterPages` is the SDK's own. Most lists answer `Last-Page: true` or `false`, and that header decides, not
  the number of rows.
- Observed: a full page can be the last one. In a
  [recorded walk](../spec/evidence/cassettes/elevation/developer-reports-a-20261219171554010.json) of the time entries,
  page 2 of `page-size=2` held two rows and `Last-Page: true`. In the recordings that keep the
  rows, every list page with `Last-Page: false` is full.
- Unknown: No recording shows a short page before the last one, so nothing says whether such a page lost rows. `iterAll`,
  `iterPages` and `paginatedList` follow the header, read the next page and call `onPartialPage`. Throw there when you
  need the whole list. `collect()` sets `partial`. Do not report that list as complete.
- Page numbers start at 1. For the entity changes and a webhook's delivery log the official document gives 0 as the default,
  but page 0 answers the same as page 1 (`live-entity-changes.json` rows 19 to 30, `live-webhooks.json` rows 47, 48, 58 and
  59): a walk that starts at 0 reads the first page twice. The page size has other names too: `limit` for the entity changes,
  `size` for the delivery log, `pageSize` for shared reports. `clk115 api --all` allows for all of it, and
  `undeliveredWebhookEvents` refuses a `pageSize` above 200.
- The holidays and the custom fields, also those of a project, come as one list, whatever `page` and `page-size` say, without
  `Last-Page` (holidays: `reads-holidays-paging.json`; a project: `live-list-pages.json` rows 15 to 19). Every page holds all
  of them, so a loop that waits for an empty page never ends.
- Without `archived`, a list returns archived and active rows. Only `archived=false` leaves the archived ones out.
- Some lists come in an envelope: time-off requests `{count, requests}`, webhooks `{workspaceWebhookCount, webhooks}`,
  expenses `{expenses: {expenses, count}}`. The three entity-change lists are plain arrays.
- In an unrecorded live run on 2026-12-18, `GET /entities/updated?type=APPROVAL_REQUESTS` answered 500 for six
  windows that held approvals, withdrawn approvals or a withdrawn submission, and 200 with no rows for the two
  windows around a rejection. It listed no rejected request and no withdrawn submission.
- The approval list ignores a user and a date window, and the expense
  list ignores `start` and `end`. `listExpensesFiltered` filters the
  rows and says when it could not read them all.
- A row can hold `null` where a value is expected: an expense's `category`, a time-off request's `status`, a member's
  `settings`.
- `timeEntries.getMultipleTimeEntries` is a POST that only reads. It leaves unknown ids out without an error.

## Page integrity

`iterPages`, `iterAll` and `paginatedList` check pages before yielding their rows. A valid `Last-Page`
header takes priority. With no valid marker, a full page triggers another request.

An empty page with `Last-Page: false` or an invalid or conflicting page number stops the walk.
The SDK checks each supplied page number, including the envelope's `page` field through `mapPage`.
A JSON position must be a safe integer equal to the requested page. `X-Page` and `X-Page-Number` accept
decimal digits. Empty headers, whitespace and `unknown` supply no position. Most lists return plain
arrays. Without a position, `Last-Page` alone cannot reveal a missing nonempty page.

The iterator keeps at most 5,000 fingerprints. Each holds the row count, hashes of the first and last
row keys and a digest of the keys in order. The key is `id` or `approvalRequest.id`. A repeated fingerprint
stops the walk, even on a short final page. Rows with no IDs cannot establish a repeat on their own.
The walk never drops fingerprints to make space for another page.

`IncompletePagesError.reason.kind` identifies `repeated-page`, `skipped-page` or `page-limit`.
A repeat also matches the `RepeatedPageError` subclass. With `IterOptions.maxPages` omitted or above 5,000,
a walk that still needs another page after 5,000 requests fails without calling `IterOptions.onTruncated`.
A limit of at most 5,000 permits intentional truncation and calls `IterOptions.onTruncated` if more pages remain.
Publish a complete result only after the walk finishes successfully. Earlier pages may already have reached the caller.

## Workspace profile

`workspaceProfile(client, workspaceId, options?)` from `@apet97/clockify115-sdk/workspace-profile` reads
the current user and the requested workspace. It rejects incomplete responses, a missing user ID, a different
workspace ID or a missing `timeZone`, `dateFormat` or `timeFormat` preference. The current user depends on
the credential. An installation token alone cannot establish another viewer's preferences.

The user's week start takes priority over the workspace setting. The default is `MONDAY`.
An invalid selected weekday is an error. The locale uses the user's language with the first underscore
changed to a hyphen. It defaults to `en`.

The display currency comes from the workspace's default currency, then its hourly rate, then its cost rate.
Only a missing or null code falls through. A blank code makes the currency unknown. Use the currency on each monetary amount.
The currency format defaults to `CURRENCY_SPACE_VALUE`. Use the locale when the number format is unknown.

Settings with a fallback identify their source. The workspace name, features, access settings, default currency
and number format report `kind: "known"` or `kind: "unknown"`. An empty feature list gives no evidence about
available features. Access settings alone cannot establish permission.

## Updates that replace the record

A PUT replaces the record. A field that the body leaves out is cleared, reset, kept or refused, depending on the field.
`@apet97/clockify115-sdk/updates` reads the record, carries over every field that the read returns, in the form that the
PUT accepts, and applies only your change. A record without a field that the live read always has is refused.

| Record | A PUT without the field |
|---|---|
| Time entry | clears task, tags and description. A member's PUT also sets each custom field back to its default, and the owner's kept the values; no recording shows another role. Where the workspace requires a project, a PUT without `projectId` answers 400; that it clears the project elsewhere was not measured |
| Tag | resets `archived` to false, so a rename restores an archived tag |
| Client | clears `ccEmails`. Two observations of the currency contradict each other, so it is carried |
| Project | resets `isPublic` and `billable` to false and keeps the rates. Color, note, client and the archived flag are unconfirmed, so they are carried |
| Invoice | clears note, subject and addresses, sets tax and discount to zero |
| Holiday | refuses a missing name, period or recurrence ("must not be null") and a holiday that applies to nobody. Whether a missing color is cleared is not known |
| Time-off policy | accepts it without `hasExpiration`, `archived` and people. What it sets them to is not known |
| Expense | resets `billable` to false and clears notes and task; refuses an update without amount, date, project, user or category. `changeFields` names the fields sent |
| Recurring assignment (PATCH) | resets `hoursPerDay` to 0 and `billable` to true, and clears note, task and start time |
| Shared report | resets `isPublic` and `fixedDate` to false and clears the users and groups it is visible to |
| Project memberships (PATCH) | removes every member the list leaves out, and clears a listed member's project rate sent without it |
| Project estimate (PATCH) | turns off an estimate left out, clears its reset option and resets `includeExpenses` to false |

- A project's `public` is written as `isPublic`.
- A policy's `hasExpiration` is returned by no read. Know it before you update a
  policy: `timeOffPolicyUpdate` and `clockify_time_off_policies_update` ask for it.
- A holiday's color is returned by no read either. Pass it with the update if the holiday has one.
- A holiday that creates time entries is written back only when the read has both `projectId` and `taskId`, even as null.
  Whether the list of holidays always returns them, and the flag itself, is not known. Otherwise set
  `automaticTimeEntryCreation` in the update.
- An update of a client can archive its projects and finish their tasks (`archive-projects`, `mark-tasks-as-done`).
- `projects.updateMemberships` replaces the whole list. A member you leave out loses access.
  `projectMembershipsBody(project, body)` keeps every current member and each member's stored rates; pass
  `{ replace: true }` to send the list as the whole member set. `projectEstimateBody(project, patch)` keeps the
  estimates the patch does not name.
- The update builders cover time entries, tags, clients, tasks, projects, custom fields, expense categories,
  expenses, time-off policies, holidays, invoices, webhooks, recurring assignments (`recurringAssignmentUpdate`),
  shared reports (`sharedReportUpdate`) and a custom field's default on a project (`projectCustomFieldUpdate`). Each carries the fields a PUT or PATCH would reset when left out.
- On the Free plan a project PUT must send `isPublic: true`, because Free has no private projects (claim
  `updateProject.free-plan-public`; without it Clockify answers 403 with code 403). Pass the plan:
  `projectUpdate.body(project, patch, { plan: "FREE" })` sends `isPublic: true`, and an explicit `isPublic: false`
  throws `FreePlanProjectError` before anything is sent.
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
  fails, they throw a `PartialOperationError`: `operation.applied` is `["archive"]`, and `cause` is the delete's error.
  `operation.failedOutcome` is `not-applied` when the delete was never sent or Clockify's own rate limit refused it, and
  `unknown` after every other answer or failure. The error still matches every `instanceof` check that matched the
  delete's error, and keeps its `statusCode`. The archive stays, so `isClockifyRateLimitRefusal` is false for this error,
  and `runWrite` calls the whole `possibly-committed` and does not repeat it.
- Only a PENDING time-off request can be deleted, through its policy. An approved or rejected one stays.

## Time entries and the timer

- Custom fields are read as `customFieldValues` and written as `customFields`. A write under the read name succeeds and
  stores nothing.
- A create without `start` starts a timer at the server's time.
- An entry created without a description has `description: null` in the
  [create response](../spec/evidence/cassettes/elevation/capabilities-sweep-reference-duplicates-20261214003724148.json#L32)
  and a string in a [later read](../spec/evidence/cassettes/elevation/capabilities-sweep-reference-duplicates-20261214003724148.json#L50).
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
- With a lock date (`lockTimeEntries`), also one that an automatic lock sets, the start of an entry decides. A member, a project manager
  or a team manager gets 403 with code 1003, "Can't edit locked time entry.", for a write that touches an own entry before the date or
  that gives an entry such a start: create, update, copy, stop and delete. A bulk update or deletion with one such entry changes none of
  its entries. An entry after the date passes. A new timer passes too, whatever its start, while no other timer runs. Its stop is refused
  when it started before the date. Owner and admin may do all of this, and an entry that they move out of the locked time is no longer
  locked ([lock date](../spec/evidence/recordings/live-settings-lock.json),
  [every role](../spec/evidence/cassettes/elevation/capabilities-sweep-locks-fixed-20261215210326909.json)).
- `timeViewMode=AGGREGATED_TIME_VIEW` and the type BREAK need their workspace settings, otherwise 400 with code 501.
- A required description applies to API updates: updating an entry that has none answers 400 with code 501 and
  "Description is required field". Entries saved before the requirement keep their empty description.
- A timer started without a project, task, tag, description or custom field that the workspace requires runs, but
  Clockify refuses to stop it (400 code 501) until the field is set. An update of the running timer sets it, and then the
  stop succeeds ([recorded for a project and a custom field](../spec/evidence/cassettes/elevation/capabilities-spot-check-sweep-checks-20261216110759524.json),
  rows 63 to 66 and 33 to 36). So the SDK sends the start and warns: `planGuard(...).check("timeEntries.create", { body })`
  returns the missing fields, and `writeGuard` gives the same warning to `onWarning`. A finished entry without such a
  field throws `SettingsConflictError` before it is sent (reason `required-project`, `required-task`, `required-tags`,
  `required-description` or `required-custom-field`).

## Dates and time zones

- The time-entry list, `GET /workspaces/{workspaceId}/user/{userId}/time-entries`, reads `start` and `end` as wall
  clock in the **caller's** time zone and ignores the `Z`. The behaviour model states the measured rule for each
  bound, with the callers it was measured for (claims `timeEntries.listForUser` `.filter.start` and `.filter.end`;
  for any other caller time zone the rule is inferred):
  - `start`: The list keeps the entries that start at or after `start`; an entry that starts exactly on `start` is listed. Clockify turns the bound into UTC and reads the digits as wall-clock time in the caller's time zone, not the listed user's. Digits in an hour that a clock change skips or repeats take the UTC offset in force before the change. Measured in 90 lists in the developer environment, with callers in Etc/UTC and Europe/Belgrade: API keys of 5 roles and an add-on token installed by the owner. 18 of them put the bound on an entry's start or in the hour of a clock change, with a caller in Europe/Belgrade: the API key of the owner.
  - `end`: The list keeps the entries that start before `end`; an entry that starts exactly on `end` is not listed. Clockify turns the bound into UTC and reads the digits as wall-clock time in the caller's time zone, not the listed user's. Digits in an hour that a clock change skips or repeats take the UTC offset in force before the change. Measured in 90 lists in the developer environment, with callers in Etc/UTC and Europe/Belgrade: API keys of 5 roles and an add-on token installed by the owner. 18 of them put the bound on an entry's start or in the hour of a clock change, with a caller in Europe/Belgrade: the API key of the owner.

  The listed user's time zone has no effect. An add-on's installation token is read in the time zone of the user who
  installed the add-on, for every listed user. A bound with a numeric offset follows the same rule after it is turned
  into UTC: `00:00+02:00` is read as 22:00 the day before on the caller's clock. On 2026-12-21, with the owner in
  Europe/Belgrade and four other roles in UTC,
  [72 lists](../spec/evidence/drift/time-entry-list-caller-zone-2026-12-21.json) of the owner's and the admin's
  entries showed it: for a window of `00:00Z` to `23:59:59Z` the owner's key and the add-on token got the entries of
  23:00Z the day before to 22:59:59Z in January and of 22:00Z to 21:59:59Z in July, for both listed users, and the
  four keys in UTC got the plain UTC day. Earlier measurements fit the rule: seven `Z`-suffixed windows on 2026-12-10
  for one user in America/Los_Angeles, and the owner's own
  [lists](../spec/evidence/cassettes/elevation/lists-readonly-20261218021147869.json) with `+02:00` and with the
  owner's own offset, `-08:00` in January and `-07:00` in July. Bounds without a zone answered 400. The lists at a
  clock change and on an entry's own start are
  [36 lists](../spec/evidence/drift/time-entry-list-bound-edges-2026-12-21.json) by the owner, 2026-12-21. So an add-on
  that sends a UTC week misses or adds hours at the edges for every user, by the installing user's UTC offset.
  The recipe: zones run from UTC-12 to UTC+14, so
  `entryListBounds` (`@apet97/clockify115-sdk/dates`) asks for 14 hours more on each side and `entryStartsIn` keeps
  the entries that start in the window, whichever way Clockify reads the bounds; `startOfDayIn` gives the instant a
  day starts in a zone. `localPeriod` gives a user's local day, week (from their `weekStart`) or month as both a report
  range and an entry window, and `entriesStartingIn` lists a user's entries in such a window this way. For several
  users, `workspace.entries.inPeriod({ users, period })` (`entriesInPeriod`) does the same and yields each entry once. `clockify_review_day`, `clockify_review_week` and `clockify_fix_entry` work this way: a day
  review reads up to 52 hours of entries to keep 24, a week 196 to keep 168. The page tools, `clockify_entries_list`
  and `clk115 entries list`, send the bounds as given.
- The reports host reads `dateRangeStart` and `dateRangeEnd` as wall clock in the request's `timeZone` and answers in it.
  With `timeZone: "UTC"`, `Z` means what it says.
- Invoices and expenses refuse a date without a time. Send midnight UTC.
- JavaScript turns `2026-02-30` into 2 March. `resolveRelativeDay` and `resolveInstant` refuse it.

## Reports

- A weekly report takes seven days. Clockify took an end from 23:59:00 of the seventh day to 00:00:01 of the eighth, and refused
  six days, seven and a half, and more ([recording](../spec/evidence/recordings/live-report-ranges.json) of 2026-12-22). Its bounds need
  `HH:MM:SS`, and a `Z` only in upper case. The end belongs to the range: an entry at midnight of the eighth day counts in the totals
  and in its group, and only `totalsByDay` has an eighth day for it.
- The detailed, summary, expense and attendance reports have no longest range: 130 years answered 200 in the same recording.
- An attendance report needs `attendanceFilter`; an empty object is enough. It needs whole weeks when the overtime period
  is weekly (400 with code 501 otherwise). It then counts overtime above the capacity of the week, not of the day
  ([overtime by the week](../spec/evidence/recordings/live-settings-overtime.json)). A week starts with the range, on any weekday.
  Without groups such a report has one row for each week, which adds up all people. The group `WEEK` answers 400 while overtime is
  counted by the day ([by the week](../spec/evidence/recordings/live-settings-overtime-groups.json),
  [by the day](../spec/evidence/recordings/live-attendance-groups.json)).
- A detailed report names its rows `timeEntries` or `timeentries`. `detailedEntries` reads both.
- A summary report takes one to three groups.
- Detailed reports and exports can run for minutes, so the SDK sets no timeout unless you do.
- The audit log takes at most 31 days and needs both `actions` and `authors`.
- The attendance report takes a range from the first millisecond of a day to the last of a day, such as
  `2026-02-02T00:00:00.000Z` to `2026-02-05T23:59:59.999Z`. Any other range answers 400.
- Attendance takes approved time off and holidays from the `capacity` of the day and shows them as `timeOff`: a whole day off
  and a holiday take all of it, half a day takes half, hours take their length, and work on such a day is overtime. The time off
  of a day adds up, so `capacity` can be negative; two holidays on one day count once
  ([rare days](../spec/evidence/recordings/live-rare-days.json)). A whole day off stands on the date of the person who is off. Hours off stand
  on the day that their start has in the time zone of the person who asks, not in the `timeZone` of the report. A pending
  request changes nothing. The entry that Clockify writes for a day off (`TIME_OFF`, `HOLIDAY`) is no work in attendance, but
  the detailed, summary and weekly reports count it like any entry
  ([days off](../spec/evidence/recordings/live-attendance-days.json), [more days off](../spec/evidence/recordings/live-attendance-more.json),
  [entries](../spec/evidence/recordings/live-time-off-entries.json)).
- `isLocked` in a detailed report and in an expense report says whether the record starts before the lock date of the workspace,
  for every role ([lock date](../spec/evidence/recordings/live-settings-lock.json)).
- The expense report shows a member and a team manager the expenses of everybody, also while only administrators see all time entries
  ([entries of others](../spec/evidence/recordings/live-settings-entries.json)).
- `GET /shared-reports/{id}` returns the rendered report with its author's rights. A public report opens for everybody in the
  workspace. A private one opens for its author, for the people in `visibleToUsers` and for those who are in one of its
  `visibleToUserGroups` at that moment, and for nobody else: the owner of the workspace gets 403 too. When the only group of a
  report is deleted, `visibleToUsers` names all administrators, and they open it
  ([a report for a group](../spec/evidence/recordings/live-group-shared-report.json)). `dateRangeStart` and `dateRangeEnd` in the query show another range, unless the report has
  `fixedDate` (400, "Can't edit range when dates are locked."); `page`, `pageSize`, `sortColumn` and `sortOrder` work for a
  detailed report ([shared reports](../spec/evidence/recordings/live-shared-reports.json)).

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
  `discountPercent` in percent. Writing the read names sets them to zero. `invoiceUpdate` converts them with the policy
  `money.invoicePercent`, which equals the observed claims `updateInvoice.scale.tax`, `.tax2` and `.discount`
  (2026-12-19: `taxPercent: 10` read back `tax: 1000`, and `discountPercent: 5` took 750 off a 15000 subtotal).
- A create ignores `note` and `subject`. Set them with an update.
- An update with a `taxPercent` above 0 sets `applyTaxes` of every item to `TAX1`, and the tax amount is 0 unless
  `visibleZeroFields` contains `TAX` (measured again 2026-12-10: an item went from `NONE` to `TAX1`, and `tax` read
  back 1000 for 10 %). `clockify_invoices_update` warns with `invoice_items_taxed` when the invoice has items.
  `invoiceUpdate` adds `TAX`, and refuses an invoice with an item that would lose or gain a tax, for example the second
  one, unless you set `taxPercent`.
- `invoiceUpdate.apply` reads the invoice back after the update. When Clockify acknowledged the update and the read
  failed, it throws a `PartialOperationError` with `operation.applied` `["update"]` and `operation.failed`
  `"read-back"`: the update was applied and only its verification is missing. Any other error means the update's
  outcome is the one `classifyWriteOutcome` gives. `projectCustomFieldUpdate.apply` and
  `recurringAssignmentUpdate.apply` do the same.
- The status has its own PATCH. A PATCH to `PAID` answers 400 code 501 "Not explicitly possible to change to this status.
  Add payments to invoice to change its status to paid or partially paid." `PAID` and `PARTIALLY_PAID` follow the
  payments: a payment below the balance made the invoice `PARTIALLY_PAID`, and deleting it made it `UNSENT` again
  (measured 2026-12-10).
- A `SENT` invoice deletes with 200; it does not need `VOID` first (measured 2026-12-10).
- An item is written as `{quantity, unitPrice}` with the quantity ×100 and the unit price in minor units:
  `{quantity: 100, unitPrice: 5000}` prints QUANTITY 1.00, UNIT PRICE 50.00 and AMOUNT 50.00 on the invoice, and
  `{quantity: 150, unitPrice: 123456}` has amount 185184 (measured 2026-12-10). `invoiceItemToWire` and
  `invoiceItemFromWire` of `@apet97/clockify115-sdk/money` convert them, with the scales of the policies
  `money.invoiceQuantity` and `money.invoiceUnitPrice`. Those equal the observed claims `addInvoiceItem.scale.quantity`
  and `addInvoiceItem.scale.unitPrice`, recorded again on 2026-12-19 (`spec/evidence/recordings/invoice-units.json`):
  a 1.5-hour entry at hourly rate 5000 imported as quantity 150 and unit price 5000, and an item sent as
  `{quantity: 150, unitPrice: 5000}` had the same amount, 7500. The deprecated `invoiceItemUnitPriceToWire`
  multiplies the unit price instead: the amount is right, but 3 × 50.00 prints as 0.03 × 5,000.00.
- An item whose type does not exist answers 404 "Invoice item type with name X not found".
- Recording a payment answers with the invoice, not the payment.
- No write to a time entry changes the invoice that holds it. `timeEntries.markInvoiced` with `invoiced: false` does not
  take the entry off its invoice either, but the next import bills it again: the same entry stood on two lines, and the
  amount had doubled (`live-invoice-entry-writes.json` rows 15 to 47, the import in rows 30 to 34).
- Clockify accepts the invoice settings `GET` body in a `PUT` (`spec/evidence/recordings/repeats-finance.json#/rows/74`).
  It holds `labels.totalAmount`, `defaults.tax`, `defaults.tax2`, `defaults.defaultImportExpenseItemTypeId` and
  `defaults.defaultImportTimeItemTypeId`, which the `PUT` schema does not have. The recordings show it only without a
  changed value in these fields. To change the label of the total amount, send it as `labels.totalAmountDue`. No SDK, CLI
  or MCP path rewrites the settings today.

## Expenses

- Create and update are multipart. The receipt file is optional in both.
- `expenseChangeFields` derives `changeFields` from the fields you pass.
- `expenseCategories.archive` with `archived: false` or an empty body restores an archived category, and archiving it
  twice answers 200 both times (`live-expense-writes.json` rows 25 to 33).
- With a lock date, a read and the list say `locked: true` for an expense before it, for every role. Only the answer to a create says
  false. A member or a team manager gets 403 with code 1006 there: "Can't edit locked expense." for a create and a deletion, "Can't set
  expense to locked date." for an update ([lock date](../spec/evidence/recordings/live-settings-lock.json)).

## Time off

- The period depends on the policy's unit (`live-time-off.json` rows 7 to 34). A policy in DAYS takes `{start, days}`:
  `start` is a date without a time (`2027-06-18`), and a time there answers 400. `days` counts each day from the first
  to the last, also a weekend between them. The reply has the period from midnight to 23:59:59 in the person's time
  zone, and its `balanceDiff` counts the days that are neither at a weekend nor a holiday of the person (4 days from a
  Friday are 2). A first or last day at the weekend answers 400, and so do holidays alone.
- A policy in HOURS takes `{start, end}` as times (`2027-06-10T08:00:00Z`). Over several days Clockify counts the hours
  between the two times of the day, on each working day: from Tuesday 09:00 to Thursday 13:30 are 13.5 hours. The times
  count in the person's time zone, and an end that is not later in the day than the start answers 400, also on the next
  day (`live-time-off-details.json` rows 41 to 50). Only half and full hours are taken.
- Half a day is `isHalfDay: true` with `halfDayPeriod` FIRST_HALF or SECOND_HALF. The day starts at 09:00 in the person's
  time zone and is as long as the person's `workCapacity` (`live-time-off-details.json` rows 32 to 40).
- The request search takes PENDING, APPROVED, REJECTED and ALL. WITHDRAWN answers 400. A member, or a team manager who
  does not manage the person, gets 401 when it names another person in `users` (`live-time-off-details.json` rows 97 to
  106); without `users` it gets its own requests.
- A new policy needs `timeUnit`, DAYS or HOURS: without it Clockify answers 400. An update never changes the unit. It answers
  200 and keeps the old one, whatever it sends (`live-policy-writes.json` rows 10 to 36).
- The list of policies leaves archived ones out unless `status` asks for them. The active ones stand by name, then the
  archived ones by name (`capabilities-sweep-targets-time-off-20261214050522978.json` row 67). For a caller who does not
  administer, an archived policy says `archived: false` there (`live-time-off-details.json` rows 8 to 19).
- A withdrawal (DELETE) of a PENDING request answers 200 with the request and deletes it: no list has it any more
  (`live-time-off.json` rows 116 to 142). In an unrecorded live run on 2026-12-18 it then appeared in
  `GET /entities/deleted?type=TIME_OFF_REQUEST` as a record with its own `id`, a `deletedAt` and a `document` that
  holds the request's `_id` and `userId`. For an APPROVED or a REJECTED request the member and the owner get 400
  ("Approved time off requests cannot be withdrawn"). Once the days of an approved request have passed, the member gets
  403 instead (`live-time-off-more.json` rows 64 to 75). An ID that names no request answers 403, also for the owner.
- A request is set to APPROVED or REJECTED through its policy; the field is `status`. An approved request can still be
  rejected, a rejected one cannot be approved (rows 95 to 114). The reply keeps the note of a rejection only. A person
  that the policy names in `approve.userIds` decides too, also a plain member (`live-other-roles.json` rows 46 to 61).
- When the policy has `automaticTimeEntryCreation`, Clockify writes a time entry of type `TIME_OFF` for each working day of
  an approved request (`live-automatic-days.json` rows 13 to 54). It has the name of the policy as its description and starts
  at 09:00 in the person's time zone, for as long as the person works on a day. Half a day and a request in hours give an
  entry of these hours. It is there at once, also beside another entry at the same time. A day whose entry would start later
  than now has none yet. Hours that begin later today got it at the full hour: hours from 09:57 had none at 09:59:54 and one at
  10:00:01, hours from 10:00 had one at 10:00:02 (`live-automatic-now.json` rows 16 to 22). A rejection of the approved request deletes the entries (`live-time-off-entries.json` rows 95 to 99).
- A balance assignment adds. Create adds to what is there, update applies a difference, delete needs a note, and create
  answers 201 with an empty body. `balances.update` adds too: with a balance of 3, `value: 7` read back 10
  (`effects-m-gap2b.json` row 12), and the same request sent twice changed the balance twice (`repeats-timeoff.json`
  rows 8 to 11). A negative `value` lowers the balance, but never below 0, also when the policy allows a negative balance:
  5 and `value: -2` read back 3, and 3 and `value: -10` read back 0. At 0 the person's assignment is gone
  (`live-balance-changes.json` rows 14 to 22). It may take time that a request uses, and the request stays: with `total` 4
  and `used` 1, `value: -10` read back `total` 0, `used` 1, `balance` 0 and `negativeBalanceUsed` 1
  (`live-used-balances.json` rows 18 to 21). A negative `balanceChange` of an assignment lowers it too: 8.5 became 7.5
  (`live-balances.json` rows 133 to 135). A new assignment takes only an amount above 0: 0 and -1 are refused with 400
  "Balance has to be a positive value" (rows 112 and 113).
- Measured on 2026-12-10: a grant of 1 updated with `balanceChange: 2` read 3 (204, then the user's balance was 3).
  Update and delete of a grant are for owners and admins: a member, a project manager and a team manager were each
  answered 403 "Access Denied" (code 501) on both.
- A policy's people are read as flat `userIds` and `userGroupIds` and written as `{contains, ids, status: "ACTIVE"}`.
  `approve` is required. The people of a policy and of a holiday come back in the order of a Java HashSet of their IDs
  and not as you sent them (`live-rare-days.json` rows 10 to 14), so compare them as a set.

## Holidays

- The people are read flat and written as `{contains, ids, status: "ALL"}`.
- An update takes a name of at most 50 characters. A create took 53.
- A new holiday that ends before it starts is refused with 400. An update with the same two dates is stored, and the list
  shows it so (`live-holidays.json` rows 27, 91 and 100). Check the order of the dates before you send an update.
- `GET /holidays/in-period` reads `start` and `end` as calendar days in the time zone of the caller, not in that of the
  person in `assigned-to` (`live-holiday-days.json`). An owner in Belgrade gets the holiday of 6 October for a period
  until 2027-10-05T23:59:59Z, which is 6 October there; a member in UTC does not. Every role may name every person.
- A yearly holiday has one row there for each year of the period, with the date of that year; 29 February becomes
  28 February in another year (`live-holidays.json` rows 64, 70 and 71). The list of holidays keeps the stored date, and
  the reply to a create shows the date in the current year.
- The list of holidays comes whole, whatever the page, the latest date first. A yearly holiday counts with its next date.
- A holiday with `automaticTimeEntryCreation` gives each of its people an entry of type `HOLIDAY` at once when it is today,
  and none when it is another day. Deleting the holiday keeps the entries (`live-time-off-entries.json` rows 3 to 43).

## Approvals

- `approvals.submitWithType` carries the request type in the path position that the API names `approvalRequestId`.
  `typedApprovalRequest` builds that request.
- `approvals.submit` and `approvals.submitForUser` submit the time and the expenses together, and their types in this SDK have
  no field for one of the two. Use `approvals.submitWithType` or `approvals.submitForUserWithType` for that. Only the second
  one also takes `TIMESHEET_AND_EXPENSE`. A request without the SDK can name `TIMESHEET` or `EXPENSE` as the `type` in the
  body of the first two; `TIMESHEET_AND_EXPENSE` gets 400 `must match "TIMESHEET|EXPENSE"` there
  (`live-type-in-body.json` rows 12 to 25).
- The list takes PENDING, APPROVED and WITHDRAWN_APPROVAL, so rejected requests and withdrawn submissions cannot be listed.
  Without `status` it has the pending requests. The request itself is one level down in each item, in `approvalRequest`,
  beside its `entries` and `expenses`.
- Without `types` the list leaves out every request of the type EXPENSE, also when nothing else is pending
  (`live-approval-details.json` rows 23 and 85). `types=TIMESHEET,EXPENSE,TIMESHEET_AND_EXPENSE` gives all requests.
- `WITHDRAWN_APPROVAL` is not only for an approved request. Sent for a PENDING one it answers 200 as well
  (`addon-tokens-approvals.json` row 16), and the request then stays in the list of withdrawn approvals for good: no
  operation deletes it, and the state cannot change again (400 with code 4006, row 31). To take a pending request back, send
  `WITHDRAWN_SUBMISSION`.
- A submission has the period WEEKLY, SEMI_MONTHLY or MONTHLY. A week begins on the person's own `weekStart` and runs from
  midnight to midnight in the person's time zone. The workspace's week start does not count. Clockify takes the date of
  `periodStart` in UTC, goes back to the Sunday on or before it, and takes the seven days from the next `weekStart` on.
  All 60 recorded weeks fit (`live-approval-weeks.json`, `live-approval-week-edges.json`). So for a week from WEDNESDAY,
  a Sunday, a Monday and a Tuesday name the week that begins after them.
- Send the first day of the period at 00:00 UTC, such as `2026-03-04T00:00:00Z`. Midnight in the person's time zone can be
  the day before in UTC. `approvalPeriod(day, { timeZone, weekStart }, period)` from `@apet97/clockify115-sdk/dates` gives
  this `periodStart` and the two instants between which the request covers the entries. For SEMI_MONTHLY and MONTHLY it
  takes the days 1 to 15, 16 to the last, and the whole month. That is inferred: no recording has these periods, and
  Clockify's settings page contradicts it for one day. It says that the semi-monthly period repeats "on the 1st and 15th
  day of every month", which speaks for a second period from the 15th. So compare a semi-monthly request with your
  workspace before you rely on the period of the 15th.
- Read a person's week start from `GET /user` or `GET /workspaces/{workspaceId}/member-profile/{userId}`. The two lists of
  people, `GET /workspaces/{workspaceId}/users` and `POST /workspaces/{workspaceId}/users/info`, showed MONDAY for a person
  whose week starts on WEDNESDAY, to every role and with every credential (`live-addon-week-starts.json` rows 0 to 44).
  Owners, admins and an installation token with the scope USER_READ can read a profile. A team manager and a member get
  403 for every profile, their own included (`live-member-profiles.json` rows 11 to 20). A profile can say null: for those
  two people `GET /user` said MONDAY (rows 2 and 3, and `live-addon-week-starts.json` rows 19 and 29).
- A request holds the records that the week had when it was submitted. An entry or an expense that is made later is not in it
  until the week is sent again: with a resubmission, or with a second submission, which answers 201 with the same request
  (`live-moved-records.json` rows 38 to 48). What a second submission takes depends on who sends it
  (`live-submitted-again.json`, `live-submitted-unchanged.json`, `live-pending-one-type.json`):
  - The person's own one takes all new records, also when it names one type. Without a type it turns a request for one type
    into a request for both.
  - The person's own one with the type of the pending request, in the path or in the body, answers 400 with code 501 and
    "Period already submitted.", also when the week has a new entry or expense. A resubmission takes the new record.
  - One for another person takes the new records of the type that it names, or of both types when it names none. It is not
    refused, and the type of the request stays. So a request for `EXPENSE` can hold a time entry, and one for `TIMESHEET` an
    expense. A report shows such a record as one that was never submitted (`live-submitted-unchanged.json` rows 17 to 19 and
    28 to 31).
- A request holds no running timer. A week with nothing but a timer can be submitted, and the request is then empty (rows 12
  and 13 there). The stopped entry joins with a resubmission (rows 18 to 21).
- A resubmission needs `type`, `TIMESHEET` or `EXPENSE`, in the body. Without it every role is answered 400 with code 501
  and "type is null but nullable is false". The submission itself needs no `type`.
- A resubmission works only while the request is PENDING, and it finds no request for the other type alone. After a rejection,
  a withdrawn submission or a withdrawn approval it answers 400 with code 501 and
  `Cannot resubmit entries for user <userId>, workspace <workspaceId>, period <start> - <end>` (`live-approval-requests.json`
  rows 127 to 130, `live-pending-records.json` rows 98 and 104, `live-submitted-unchanged.json` rows 64 and 82). An APPROVED
  period got the same answer in an unrecorded live run on 2026-12-18. After a rejection, submit again: that makes a new
  request with a new ID.
- When the last record of a pending request is deleted or moves to another week, Clockify withdraws the request by itself. It
  is gone from the list, and a withdrawal answers 400 with code 4006 (`live-moved-records.json` rows 13 to 34,
  `live-pending-records.json` rows 42 to 51).
- An entry in an APPROVED period cannot be edited or deleted, by the owner either: measured on 2026-12-10, the member's
  PUT and DELETE and the owner's PUT were answered 403 with code 4005 and "Can't edit approved time entry.".
  `classifyClockifyError` says `entry_approved`. Withdraw the approval first (state `WITHDRAWN_APPROVAL`, by
  whoever approves the timesheet), then edit. A pending (submitted) entry can still be edited (200).
- A GET of the entry does not tell: it says `isLocked: false`, and `approvalStatus`, `detailedApprovalStatus` and
  the approval level (currentApprovalLevel, not in the spec) read null whether the entry is new, submitted, approved
  or withdrawn. Handle the 403 instead of checking these fields first. In an unrecorded live run on 2026-12-18, plain
  GETs read the same after a rejection and after a withdrawn submission, and a hydrated GET left the three keys out.
  The response of an accepted PUT did carry them: `PENDING` with level 1 while the period was submitted, and
  `detailedApprovalStatus` `REJECTED` or `WITHDRAWN_APPROVAL` with level 1 after those changes. `PENDING` and `REJECTED` are
  recorded too (`live-pending-changes.json` rows 20 and 32).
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
- What each role is answered, setting by setting, is in [What each role can do](./roles-and-permissions.md),
  generated from [`spec/model/roles.json`](../spec/model/roles.json). Owner and admin behave the same, except that an
  admin cannot deactivate other admins or the owner (owner-stated). `checkRole(operation, role, settings)` returns the
  measured answer (`allow`, `deny`, `varies` or `unknown`) without a request; an `unknown` cell carries a `warning`
  and does not block. Run the plan check first: a plan refusal comes before a role answer.

## Webhooks

- Use `decodeWebhookPayload` from `@apet97/clockify115-sdk/webhook-codecs` after verifying the delivery.
  `WEBHOOK_PAYLOAD_EVIDENCE` says for each event whether a delivery was recorded. 43 of the 51 events have a recorded
  body: in [`webhook-deliveries`](../spec/evidence/webhook-deliveries/), in
  [`webhook-log`](../spec/evidence/webhook-log/) and in the SDK's
  [fixtures](../wrapper/tests/fixtures/webhook-events/). The other 8 shapes are unverified: the start and the change of a
  time-off request, and six events about users.
- In a time-entry delivery the tags and the task are records: `tags` is a list, empty for an entry without tags, and
  `task` is null for an entry without a task. Only `TIME_ENTRY_SPLIT` also has `tagIds` and `taskId`, null for an entry
  without them. `entryLacks` and `timeEntryUpdate` of the SDK read both forms. `customFieldValues` has one item for each
  time-entry field of the workspace. Where the entry has no value, the item has the default of the field, or null.
  `TIME_ENTRY_RESTORED` lists only the visible fields. `hourlyRate` is 0 for an entry that is not billable, and a
  deletion sends null for both rates.
- One change can raise several events. Measured on 2026-12-22 with
  [`webhook-events-probe`](../scripts/live/webhook-events-probe.mjs):
  - A timer that starts while another one runs raises `TIMER_STOPPED` and `NEW_TIMER_STARTED`. The first timer ends at
    the time of the request, also when the new one starts earlier. A `PUT` that gives a running timer an end raises
    `TIMER_STOPPED`, not `TIME_ENTRY_UPDATED`.
  - A member's rate raises `PROJECT_UPDATED` and the rate event. A project update that changes a rate raises both for
    each changed rate, and `PROJECT_UPDATED` once more. A project update with the same project rate again raises only
    `PROJECT_UPDATED`. What a repeated rate of a member raises is not measured, and neither is the rate of a task.
  - `modifiedEntity` of a rate event is the membership for `PROJECT_MEMBER` and the whole project for `PROJECT`.
  - The deletion of a project raises `TASK_DELETED` for each of its tasks, and nothing for its entries. The deletion or
    rename of a tag, a task or a project raises no event for the entries that use it.
  - The invoiced mark of an entry, a new invoice item and the deletion of an invoice raise no event.
- Only Clockify's page can split an entry or undo a deletion. A person made
  [these changes](../spec/evidence/webhook-log/page.json) on 2026-12-22:

  | Change on the page | Events in order |
  |---|---|
  | Split a finished entry or a break | `TIME_ENTRY_UPDATED` (the old ID, with the new end), `TIME_ENTRY_SPLIT` (the old ID), `NEW_TIME_ENTRY` (a new ID, with the rest) |
  | Split a running timer | `TIME_ENTRY_UPDATED` (the old ID, now with an end), `NEW_TIME_ENTRY` (a new ID that still runs, `end` is null), `TIME_ENTRY_SPLIT` (the old ID) |
  | Undo the deletion of an entry | `TIME_ENTRY_RESTORED`, `NEW_TIME_ENTRY` (both with the old ID) |
  | Undo the deletion of an expense | `EXPENSE_RESTORED` (the old ID) |

  The last two events of a split came 2 to 19 ms apart, so do not rely on their order. The split of a timer raises no
  `TIMER_STOPPED` and no `NEW_TIMER_STARTED`. For an add-on this means:
  - `NEW_TIME_ENTRY` together with `TIME_ENTRY_UPDATED` covers both parts of a split, and an entry that is back after an
    undo. `TIME_ENTRY_SPLIT` alone never tells of the second part.
  - `NEW_TIME_ENTRY` can name an entry that still runs, and an ID that the add-on already knows.
  - Only `EXPENSE_RESTORED` tells that an expense is back.
- An entry without a project sends `project: null`, and one created through the API without a description sends
  `description: null`. An add-on delivery in the developer environment had the same body as a workspace webhook.
- A delivery carries the webhook's secret in `Clockify-Signature`: a shared secret to compare, not a signature of the
  body. The event's name is in `Clockify-Webhook-Event-Type`, and the body is the record itself, without an envelope.
  Seen with a webhook made in the web app.
- Add-on calls in the developer environment on 2026-12-17 sent these headers; only names and value forms were kept, and
  transport headers are left out. The `NEW_TIME_ENTRY`, `TIME_ENTRY_UPDATED` and `TIME_ENTRY_DELETED` webhooks sent
  `action-url` (`https://developer.clockify.me/tracker`), `clockify-signature`, `clockify-webhook-event-type`,
  `content-type` (`application/json`), `idempotency-key` (48 characters, neither a UUID nor lowercase hex), `traceparent`
  (W3C form) and `user-agent` (`Vert.x-WebClient/4.5.28`). The `installed` and `deleted` lifecycle calls sent
  `content-type`, `traceparent`, `user-agent` and `x-addon-lifecycle-token`, with no `clockify-signature`; the deletion
  call's agent was `Apache-HttpClient/5.6.2 (Java/21.0.13.1)`. No call sent `clockify-webhook-signature`.
- A delivery that is not accepted is sent again. [Measured](../spec/evidence/recordings/webhook-redelivery.json) on
  2026-12-19 in the developer workspace: 500, 429, 404 and no answer are all redelivered; a 4xx does not stop it.
  Clockify waits about 8 seconds for an answer (the log shows `statusCode` 0). Redeliveries are sent by a sweep that runs
  about once a minute: the second attempt came 18 to 61 seconds after the first, the third 11 minutes and the fourth 31 minutes after the one
  before (52 events over 42 minutes, claim `delivery.redelivery`).
  The owner states (2026-12-19, not measured) that Clockify redelivers a failed delivery for up to 24 hours and then
  stops, and that how often it redelivers inside that window is unknown. The model keeps that as
  `delivery.redelivery-window`, labelled owner-stated: nothing arrives more than 24 hours after the first attempt, and
  only the early gaps above are measured. Each attempt has a new `Idempotency-Key`, so the header
  identifies the attempt, not the event: deduplicate on the record and event type. The log has one row per event, with the body that was sent,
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
