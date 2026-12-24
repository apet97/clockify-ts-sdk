# How the Clockify API behaves

The behaviour observed on test workspaces, and the SDK rules that handle it. **Seen elsewhere** marks
observations from a production migration or a separate probe, outside this repository's recordings.
Clockify can change its behaviour without notice.

## Authentication and hosts

- A request carries exactly one of `X-Api-Key` and `X-Addon-Token`. Both, neither or `Authorization: Bearer`
  answer 401 with code 1000. An unknown API key is 401 with code 4003, an invalid add-on token 401 with code 4017.
  `createClockifyClient` takes exactly one credential.
- [Add-on token access](#add-on-token-access) lists the required scopes and the operations that refused an
  installation token. `mapAddonTokenRestriction` tells an inaccessible operation from an invalid token. A separate
  report of an add-on that creates a webhook is unconfirmed.
- Reports and the audit log have their own hosts. The SDK routes each operation. The `global` and `developer`
  routing profiles were tested live. The regional profiles and a workspace subdomain were not. The
  [permission lookup](./capabilities.md) uses the same role evidence for every region.
- No endpoint answers with a redirect, and the SDK follows none.
- The SDK refuses a base URL with `?` or `#`, because each appended path would end up behind that character.

## Add-on token access

The [scope recording](../spec/evidence/recordings/addon-scopes.json) covers 175 operations with installation
tokens on `developer.clockify.me` on 2026-12-16. Production and regional hosts are untested.

A 401 for an add-on token has three meanings. The message tells them apart.

| Meaning | Answer | What to do |
| --- | --- | --- |
| The token is not valid | Code 4017 | Use the token of a current installation. |
| The manifest does not declare the scope | `Addon with id <id> does not have permission <SCOPE>.` | Add the named scope to the manifest. |
| The developer API refused add-on access | `API is not accessible.` | An installation token cannot reach the operation. |

Measured on `developer.clockify.me` on 2026-12-20 with an add-on that the owner installed by link
([recording](../spec/evidence/recordings/addon-token.json)):

- A call outside the manifest's scopes answers 401 `Addon with id <id> does not have permission TAG_READ.`, not 403.
- Uninstall revokes the installation token at once (401, code 4017). A reinstall issues a new token with a new
  `addonId` and the same `user`. Store the token from each `INSTALLED`, and do not key data by `addonId`.

### Who an add-on token acts as

Measured on `developer.clockify.me` on 2026-12-22 with an add-on that holds every scope
([recording](../spec/evidence/recordings/addon-user-tokens.json),
[expenses](../spec/evidence/recordings/addon-user-tokens-expenses.json)). Each compared request went out with a
person's API key and directly after it with that person's user token.

| Token | Who acts | With which rights | How long | Label |
| --- | --- | --- | --- | --- |
| Installation token, from `INSTALLED` | The workspace owner. `GET /user` answers the owner's profile, and an entry or a timer without a user belongs to the owner. The token's `user` claim names the add-on's own user, who is no member and holds no entries. | The owner's, within the manifest's scopes. Shared reports are refused with 403. | 100 years, until uninstall | Measured. The owner had also installed the add-on, so the recording does not tell the owner from the installer. |
| User token, from a page's `auth_token` or from the exchange | The person whom `user` names | That person's. 52 of 54 compared pairs that did not list expenses had the same status and body. The other two are `webhooks.list`, below. | 30 minutes | Measured for an owner, an admin, a team manager and a member. Inferred for a project manager. |
| Webhook and lifecycle signature | Nobody | None. It proves who sent a request. | | Documented by Clockify |

- With the installation token, a missing rights check in the add-on is open to every viewer. With the user token,
  Clockify refuses what the person cannot do: a member's change or delete of another person's entry answers 403.
- `workspaceRole` is `OWNER`, `ADMIN` or `REGULAR_USER`. A team manager's token says `REGULAR_USER`, like a member's.
  Read a manager's role from `GET /workspaces/{workspaceId}/users?include-roles=true`.
- `expenses.list` without `user-id` lists the caller's own expenses with an API key. With a user token it lists
  everybody's to an owner or an admin, and a team manager and a member get 403 `Access Denied`. With `user-id` both
  credentials give the same list, also to a member who asks for their own.
- `webhooks.list` answers an owner's and an admin's user token with 401 `API is not accessible.`, and a member's
  with 403 `Access Denied`.
- To log time for a person from a job, name the person: `timeEntries.createForUser` with the installation token
  answered 201 for a member. To stop a timer that the installation token started, use the owner's user ID. The
  add-on's own user ID answers 404.

`POST {backendUrl}/addon/user/{userId}/token` turns the installation token into the user token of one person.
Clockify documents this route in the add-on guide, not in the OpenAPI document, so the SDK has no operation for it.
`backendUrl` is the claim of the token: with `/v1` in front of `/addon` the route answers 404. The answer is the
token as plain text.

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

Not measured: whether the exchange needs a scope, what a user token allows after its person's role changes or the
person leaves, a user token without the scope of an operation, a user token on the operations other than
`webhooks.list` that Clockify closes to add-ons, and the user token of a project manager.

### Scope refusals

Clockify documents 403 for a missing scope, but the probe received 401. In 148 cases the response named a required
scope. Each follow-up token carried 15 scopes (all read or all write scopes) and got no second scope refusal. So it
is not established that one scope alone suffices, or that no other scope of the group is required. Twelve writes
had no follow-up with a granted token.

A workspace role, plan or setting can still block a request. These four operations returned 403 also with the named
scope, and the first refusal still establishes the requirement.

| Operation | Required scope | With the scope |
| --- | --- | --- |
| `holidays.listInPeriod` | `TIME_OFF_READ` | 403 |
| `scheduling.changeRecurringPeriod` | `SCHEDULING_WRITE` | 403 |
| `sharedReports.list` | `REPORTS_READ` | 403 |
| `sharedReports.create` | `REPORTS_WRITE` | 403 |

Plan a manifest with `scopesForOperations` from `@apet97/clockify115-sdk/addon-scopes`, and inspect its
`unreachable` and `unverified` lists. `operationsForScopes` matches scope names to operations with those
requirements. Neither lookup grants access. The type `OperationPolicy` maps each operation to its scope evidence
and read or write effect at compile time.

22 calls are `unreachable`: each returned `API is not accessible.`

- `workspaces`: `list`, `create`, `addLimitedUsersWithInfo`
- `webhooks`: `list`, `listForAddon`, `create`, `get`, `update`, `delete`, `searchLogs`, `updateToken`
- `customFields`: `createForWorkspace`, `deleteForWorkspace`
- `entityChangesExperimental`: `listCreated`, `listDeleted`, `listUpdated`
- `templateDeprecated.getTemplates`, `templateDeprecated.createMany`, `templateDeprecated.getTemplate`
- `balanceAssignment.createBalanceAssignment`, `balanceAssignment.updateBalanceAssignment`, `balanceAssignment.deleteBalanceAssignment`

Five operations are `unverified`: their answers left the scope requirement open.

| Operation | Answer without a scope |
| --- | --- |
| `sharedReports.view` | 404 `NOT FOUND` |
| `auditLogReport.search` | 405 without a message |
| `templateDeprecated.update` | 500 `Internal server error.` |
| `templateDeprecated.delete1` | 500 `Internal server error.` |
| `webhooks.getWebhookEventStatusesWithLatestLog` | 400 `Webhook doesn't belong to Workspace` |

## Errors and limits

### Refusals

- The code in the body is a JSON number and says little. Code 501 comes with failed validations, unknown records and
  [refused roles](../spec/evidence/cassettes/elevation/capabilities-policy-20261213053538541.json#L243). The owner's
  time-off policy create [in the same run](../spec/evidence/cassettes/elevation/capabilities-policy-20261213053538541.json#L215)
  answered 400 with code 400. Read the status and the message too.
- A wrong ID, a deleted record and a record of another workspace all answer 400 with code 501 and "doesn't belong to
  Workspace", not 404. `classifyClockifyError` says `not_found`.
- An ID that names no record is answered 400 with code 501 and `<Record> doesn't belong to Workspace` (project,
  client, tag, time entry, webhook, invoice; `Task doesn't belong to Project`), also for an update or delete and for
  an entry that names an unknown `projectId`. Measured on 2026-12-19 with the owner's API key
  ([recording](../spec/evidence/recordings/unknown-ids.json)). A member, project manager or team manager who asks
  for a private project of others gets 403 with code 501 instead.
- A malformed ID (`not-an-id`, or 24 characters that are not hexadecimal) gets the same 400 and message for a single
  project, task, client, tag or time entry (2026-12-20, [recording](../spec/evidence/recordings/malformed-ids.json)).
- The task list of an unknown project answered 400 `Project doesn't belong to Workspace` or 404
  `PROJECT with ID '<id>' not found`, both with code 501, varying between identical requests. Map both to "not found".
- An endpoint that the plan does not include can answer 401 or 403 with `Wrong subscription plan` instead of 402.
  `classifyClockifyError` says `feature_unavailable`, and only when that text is a line of its own.
- HTTP 403 can also come from a workspace setting. Code 4030: [Force timer](./capabilities.md#force-timer) blocked
  the request (current timers could still be stopped). Code 1003: locked time entry. Code 1006: locked expense.
  Code 4005: approved period (see [Approvals](#approvals)). Code 501 can occur with disabled rates and other refusals.
- Clockify takes some body values of another JSON type: `"true"` for a flag, `"5"` for a number, and `5` for a text, which
  counts as `"5"`. It refuses another text for a flag or a number, a text for a list or an object, and a list for a filter:
  400 with code 3002 and `JSON parse error: …`, in the reports 400 with code 400 and `Could not parse JSON`
  ([recording](../spec/evidence/recordings/live-other-types.json)). It reads the JSON before the role, so a member gets this
  400 also where a 403 would follow ([recording](../spec/evidence/recordings/input-limits-member.json)).
- 400 can be a quota: code 4000 seats, 4033 custom fields, 40999 workspaces.
- `X-Request-Id` is not echoed. `x-amz-cf-id` identifies a response.
- Error texts repeat submitted values. `err.message` leaves the body out; `clockifyErrorDetail` includes it.

### Plans

A `FREE` workspace refused with other answers (recorded 2026-12-22, `spec/evidence/plan-free-20261222.json`). Each
group of operations has its own status, code and sentence. The [plan table](../spec/model/plans.md#recorded-on-the-free-plan)
has every recorded refusal.

| Refused | Status | Code |
| --- | --- | --- |
| A new billable project: `This feature (BILLABLE_HOURS) is not available on your current plan. …` | 400 | 400 |
| Shared reports | 400 | 402 |
| A CSV export, or a detailed or summary report over 40 days: `Your workspace's subscription plan doesn't support the selected date range.` (the 31-day limit is documented, not measured) | 400 | 501 |
| Invoices, expenses, time off, holidays, scheduling, custom fields: `Access Denied` | 403 | 501 |
| Project settings and rates | 403 | |

Billable rates are not part of Free. A user reported in June 2026 that the rows of the detailed report no longer have a
rate and an amount there ([forum](https://forum.clockify.me/t/breaking-change-to-the-reports-detailed-time-entry/10035)).
This is not measured, and the twin still answers 0. Treat a missing field as unknown, not as 0.

The 403 answers speak of a permission, not of the plan: read the workspace's `features` to tell the two apart.

`planGuard(client, workspaceId)` refuses a call before it is sent. It reads the plan, `features` and
`workspaceSettings` once (`workspaces.get`). Then `check(action, input)` or `call(action, input)` throws:

- `PlanUnavailableError` (`code: "plan_feature_unavailable"`, `requiredPlan`, `features`, and `answer`, what
  Clockify would reply) for a call that the plan does not include.
- `SettingsConflictError` (`code: "settings_conflict"`) for a call that a workspace setting refuses: a switched-off
  feature (403 code 501 `Access Denied`), an end time on a new entry of the caller under Force timer, or a finished
  entry without a required field.

The plan matrix is [`spec/model/plans.json`](../spec/model/plans.json) ([summary](../spec/model/plans.md)).

### Rate limits and lag

- Clockify documents these limits per workspace and API key: 30 requests an hour on FREE, 20 a second on TRIAL,
  BASIC, STANDARD and PRO, 50 a second on ENTERPRISE. An add-on gets 50 a second on one workspace. It documents no
  header.
- **Seen elsewhere**: on the Trial plan, a 429 response had no `Retry-After` or `X-RateLimit-*` header.
- The SDK uses `Retry-After` or `X-RateLimit-Reset` when present, else it backs off from 1 s up to 60 s with jitter.
  `createRequestPacer` from `@apet97/clockify115-sdk/rate-limit` spaces requests and halves the rate after a 429.
- Clockify accepts and ignores the idempotency header. A write can succeed although the request timed out. See
  [Write outcomes](#write-outcomes) before you send it again.
- The detailed report showed a new, changed or deleted entry on the first read, within 0.5 s, in nine of nine writes
  ([recording](../spec/evidence/recordings/unknown-ids.json), `reportLag`).
- **Seen elsewhere**: a new record can briefly appear to be missing. See [Lag after a write](#lag-after-a-write).

### Input limits

Measured on 2026-12-20 with the owner's API key ([recording](../spec/evidence/recordings/input-limits.json),
[more](../spec/evidence/recordings/input-limits-more.json)). Refusals are 400 with code 501, and the message is exact.
`@apet97/clockify115-sdk/input-limits` checks these limits before sending.

| Value | Limit |
| --- | --- |
| Tag and client name | 100 characters (`Tag name cannot be longer than 100.`) |
| Project name, custom field name | 2 to 250 |
| Task name | 1 to 1000 |
| Expense category name | 250 |
| Time-off policy name | 2 to 100 |
| Holiday name | 2 to 100 on create, 2 to 50 on update (`length must be between 2 and 50`) |
| Client note and address, entry description (kept untrimmed), expense notes | 3000 |
| Project note | 16384 |
| Payment note | 1000 |
| Rates and budgets | At least 0 (`Amount has to be a positive value.`), whole numbers below 2^31 (12.345 is stored as 12; larger is a 3002 JSON parse error) |
| Expense amounts | Can be negative; stored in cents, half up |
| Payments | At least 1 |
| Tax | -100 to 100 |
| Balances | At most 10000 |
| Entry, expense and invoice dates | Seconds and a zone are required (a date, no zone or no seconds is refused). Offsets are stored in UTC. An expense, an invoice and a payment keep the milliseconds, an entry only in [some updates](#time-entries-and-the-timer). |
| Entries | An end before the start and an entry over 999 hours are refused. Zero length, over 24 hours, across midnight, overlapping and future entries are accepted. |
| Bulk | An empty ID list is refused. 1000 unknown IDs are checked one by one. 500 IDs in a bulk delete's query get an HTML 400. |

- Names are trimmed. In a tag, a client, a project and a task, a run of white space also becomes one space, and each
  no-break space one more, so a strict search needs the name from the reply (`live-tag-spaces-at-the-end.json`). An
  empty or a blank name is refused with `... is required`, for a holiday with `must not be blank` and for a task with
  the message about its length. For a project, a custom field and the currency of a new invoice, the same request gets
  either of two messages, that it is missing or that it is too short (`live-empty-names.json`).
- A name with `<`, other characters and then `>`, such as `a<b>`, is refused with 400 in each of these records and
  in a user group, on create and update. `a<b`, `a>b` and `a<>b` are stored (`live-renamed-tags.json`).
- A second tag, client, project (of one client), task, custom field, category or policy with the same name is refused.
  For a tag, client or project, also a padded copy and the name of an archived record are refused. A delete frees the name.
  Another letter case is accepted (not measured for a policy). Invoice numbers can repeat.
- With the admin, team manager, project manager and member keys (`input-limits-<role>.json`), the same limit answers
  come before any role check: a member gets `Tag name cannot be longer than 100.` also where it cannot create the
  record.
- A valid request that the role cannot make answers 403 `Access Denied` (a duplicate client or project create; an
  invoice duplicate, item or import; a project's custom field or members for team and project managers and members).
- An empty invoice number was answered `Invoice number is required` or
  `Invoice ID has to be between 1 and 3000 characters long`.
- A request with several invalid fields gets one refusal, and which one varies between identical sends. In 16 sends
  of each refused write, many writes showed more than one message: an empty holiday update answered
  `must not be null` or `must not be blank`. Such an error claim lists every answer under `oneOf`, with the number
  of `samples`. Match any of them, and fix every wrong field, not only the named one.

## Write outcomes

Save a unique marker before you create a record: a response can be lost after Clockify stores a change.
`runWrite` from `@apet97/clockify115-sdk/write-outcome` calls your write function. It calls it again only after
Clockify's own rate-limit refusal, so the function must send one write and nothing after it.

| Status | Meaning | Next step |
| --- | --- | --- |
| `created` | Clockify acknowledged the write and the response passed the ID check. | Keep the result. |
| `refused` | The write was not applied: it never left the SDK (reason `not-sent`, status code 0), or Clockify's own rate limit refused every send (reason `rate-limited`). | Fix the cause, or wait, and send it. |
| `possibly-committed` | Clockify can have applied the change. | Search for the marker. Do not resend the write. |

**ID check.** The generated client marks operations that return a new record with `Operation.expectsId`. For these,
`runWrite`, `toOperationReceipt` and CLI batch require a nonblank string `id`. A receipt with a missing ID throws
`ClockifyResponseDecodeError`. For a custom promise, set `expectsId: true` on the receipt, or supply
`WriteOptions.extractId` for another response shape. Use `extractId: false` for a write that returns no ID.

**Uncertain results** (AM-4): a missing ID, a timeout after dispatch, a lost connection, a 3xx or 5xx response, an
oversized or unreadable body, a 429 without Clockify's own message and any other 4xx. `runWrite` reports such a 429
as `possibly-committed` with cause `rate-limited`, and another 4xx with cause `error-reply`.

### Clockify's own rate-limit refusal

`isClockifyRateLimitBody` recognizes it: a complete UTF-8 JSON body within 64 KiB whose `message` is exactly
`Too many requests!` or `Too many requests`. Clockify refuses such a write before it applies it
(`rate.apiKey.applied` and `rate.addon.applied` are owner-stated `no`, decided 2026-12-20). The owner measured this
in production on app.clockify.me, in a Trial workspace with an API key:

- 2026-11-18: 300 creates at 50 a second drew 182 answers of 429 with
  `{"message":"Too many requests!","code":429,"rateLimitCode":null,"customMessage":"You have reached limit of 20 requests per second allowed on Trial plan."}`
  and no `Retry-After`. A listing 20 s later held none of them.
- 2026-11-19: a complete list 15 s after 300 more creates held all 130 accepted entries and none of the 170 refused.

Clockify documents the spelling without the exclamation mark for add-ons. The add-on response body is unmeasured and
is taken as the same refusal.

`runWrite` sends such a write again after a pause, at most 10 retries. The pause is the
refusal's `Retry-After` (at most 60 s), or else 1 s, doubled per resend
up to ten times that pause. A random jitter of up to half that pause keeps writers that were
refused together apart (pass `random` to fix it in tests). `beforeResend` runs before each resend: check a job's
fence there, and check that the record behind the body has not changed. A whole-record body from before the pauses
undoes what another client changed since.

Every other writer uses the same loop, `resendRefusedWrite`:

- Plan `apply` and `reconcile`, within the write deadline. Before each resend they check that the matching records of
  a create, or the record of an update or delete, are still as the plan saw them.
- The CLI commands, the MCP server's write tools and the add-on SDK's client. A CLI or MCP update that sends a whole
  record reads it again before each resend.
- A start or a stop of a timer and the delete of an invoice line do not name the record that they change
  (`Operation.actsOnCurrent`), and after a pause that can be another one. The timer commands and tools read it again
  before each resend. The general calls (`clockify_api_*`, `clk115 api`, `operations call` and `batch`) send such a
  write once. One of them can repeat: the `clockify_api_*` tool for the line delete compares the line with its preview
  before each send.

When every send was refused, the outcome is `refused` with reason `rate-limited`. A 429 with another body can come
from something in front of Clockify after the write was applied, so it is never resent; nor is a timeout or a 5xx.
A call whose earlier attempt was ambiguous stays uncertain, whatever a later 429 says.

### Retries

- The SDK retries reads by default. Without the opt-in below, its transports never send a write again after an answer, a 429 included.
- A PUT or DELETE opt-in on the client or in its retry policy repeats only an operation with observed evidence that
  a repeat is harmless: a repeatSafe claim, measured by sending the write twice in the developer workspace
  (47 PUT and DELETE operations have one; `behavior(operation).repeatSafe` names them). A custom list of statuses
  cannot override this rule.
- A POST that only reads, such as a report, is a read: it is retried like a GET and has the 180 s limit. The SDK
  retries no other POST or PATCH.
- Pass `{ write: true }` to `toOperationErrorReceipt` for a write. An uncertain write sets `receipt.replaySafe` and
  `receipt.retryable` to false.
- CLI batch retries only reads after a 429, and resends a write only after Clockify's own refusal, as above. A write
  that is still refused after its last resend is `rejected` and stops the batch. A write that is sent once is
  `rejected` at the first refusal, and with `--on-error continue` the other rows go on. A write answered with another
  429 or another 4xx is `unknown`: the batch never resends it and stops. It deletes the lines of one invoice one by
  one. After a delete that was not applied or is `unknown`, it rejects the later ones for that invoice without a
  request.

### Resolve an uncertain write

- An empty 404 from `workspaces.addLimitedUsersWithInfo` is uncertain: on 2026-10-26 a production probe got it after
  Clockify had added the member. Check the workspace membership before you act.
- Supply `WriteOptions.readBack` to `runWrite`, or call `resolveUncertainWrite`. Search for the original marker.
  Return `found` with the record, `absent` after a complete empty search, or `unreadable` for a failed or incomplete
  search. The SDK repeats an empty search once. Two empty searches never trigger another write.
- For a time entry that the current run created, pass
  `settlement: { kind: "current-run-time-entry", writtenAt, writeDeadlineMs }`. Set `settlement.writtenAt` to the
  time of the uncertain answer. The first search waits until twice the write deadline has elapsed. Earlier runs and
  structure creates use the default 5 s wait. The second search waits another 30 s.

### Deadlines and sizes

- The default deadline covers headers and body of typed responses: 180 s for a read, 30 s for a write.
- The SDK limits decoded response bodies to 32 MiB, and 429 bodies to 64 KiB.
- For raw streams, `boundedFetch` from `@apet97/clockify115-sdk/bounded-fetch` bounds headers and body with one
  deadline, cancels an oversized response and raises `ResponseTooLargeError`.
- `parseRetryAfterMs` accepts a delay in seconds or a future HTTP date.

## Lag after a write

A successful write can take time to appear in a read. `createClockifyLag` from `@apet97/clockify115-sdk/lag` bounds
the waits; below, `lag` is the object it returns. The default scale is 1. It accepts any finite nonnegative scale and
caps each wait at 2,147,483,647 ms. In tests, use `scale: 0` to skip delays and keep every read. An abort
signal stops the sequence.

**Seen elsewhere**: the observations from production imports informed the defaults. Clockify guarantees no
visibility at these times.

| Read | Wait and limit | Observation or policy |
| --- | --- | --- |
| `lag.retryNotFound` | After a 404, wait 1, 2, 4 and 8 s. At most five reads. | On 2026-11-18, 17 of about 6,600 immediate entry reads returned 404 after a 201. |
| `lag.readJustCreated` | The same waits for 404, or 400 with `doesn't belong to Workspace`. Only for a record just created. | Ten imports across six workspaces saw that 400 within 1 s of creating a client, 2026-11-20 to 2026-12-08. |
| `lag.readCreatedEntry` | Wait 1 s before a read by ID, then `lag.retryNotFound`. | Two first runs on 2026-11-19 read 2,008 entries without a 404. |
| `lag.readAgainUnless` | If the first value differs from the expected one, wait 1 s and read again, with 404 handling. | The 2026-11-18 probe found three entries with an earlier cost rate. |
| `lag.confirmProjectMemberRates` | Wait 1 s before each read. Failures count toward the five-read limit. False if the rates never match. It only reads and compares. | The same probe found an hourly rate lost after a cost-rate write; both writes returned 200. |
| Uncertain create | For a current-run time entry, wait twice the write deadline since the uncertain answer, else 5 s, then search for the marker. After an empty search, wait 30 s and search again. | The 2026-11-18 probe listed all 100 entries at 5, 30, 90 and 180 s. It did not test immediate visibility. |
| Final check | `lag.pauseSince` with `policy.lag.final` from `@apet97/clockify115-sdk/behavior` allows 30 s after the last write. | Policy: writes settle before the final list is checked. |
| Deleted entry | Allow 10 s between checks (`policy.lag.deletion`). | A 2026-10-02 probe got 400 with code 501 for a deleted or nonexistent entry. |

On 2026-11-19, six runs with waits, readbacks and selective rate corrections created 5,608 entries without a wrong
rate or a failed request.

## Lists

- `page-size` is not clamped to 200. In a [read-only check](../spec/evidence/cassettes/elevation/lists-readonly-20261218021147869.json),
  `timeEntries.listForUser`, `projects.list`, `clients.list` and `tags.list`, with 205 to 207 rows each, returned 201
  rows for `page-size=201` and every row with `Last-Page: true` for `page-size=1000`. The limit of 200 in `iterAll`
  and `iterPages` is the SDK's own.
- Most lists answer `Last-Page: true` or `false`. That header decides, not the number of rows.
- Observed: a full page can be the last one. In a
  [recorded walk](../spec/evidence/cassettes/elevation/developer-reports-a-20261219171554010.json) of time entries,
  page 2 of `page-size=2` held two rows and `Last-Page: true`. In the recordings, every list page with
  `Last-Page: false` is full.
- Unknown: No recording shows a short page before the last one, so it is not known whether such a page lost rows.
  `iterAll`, `iterPages` and `paginatedList` follow the header, read the next page and call `onPartialPage`. Throw
  there when you need the whole list. `collect()` sets `partial`: do not report that list as complete.
- Page numbers start at 1. For the entity changes and a webhook's delivery log the official document gives 0 as the
  default, but page 0 answers the same as page 1 (`live-entity-changes.json` rows 19 to 30, `live-webhooks.json`
  rows 47, 48, 58 and 59), so a walk from 0 reads the first page twice.
- The page size has other names: `limit` for the entity changes, `size` for the delivery log, `pageSize` for shared
  reports. `clk115 api --all` allows for all of them. `undeliveredWebhookEvents` refuses a `pageSize` above 200.
- The holidays and the custom fields (also those of a project) come as one list without `Last-Page`, whatever `page`
  and `page-size` say (holidays: `reads-holidays-paging.json`; a project: `live-list-pages.json` rows 15 to 19). A
  loop that waits for an empty page never ends.
- Without `archived`, a list returns archived and active rows. Only `archived=false` leaves the archived ones out.
- Some lists come in an envelope: time-off requests `{count, requests}`, webhooks `{workspaceWebhookCount, webhooks}`,
  expenses `{expenses: {expenses, count}}`, invoices `{total, invoices}`, expense categories `{count, categories}`,
  shared reports `{count, reports}`, time-off balances `{count, balances}`. The three entity-change lists are plain
  arrays.
- In an unrecorded live run on 2026-12-18, `GET /entities/updated?type=APPROVAL_REQUESTS` answered 500 for six windows
  with approvals, withdrawn approvals or a withdrawn submission, and 200 with no rows for the two windows around a
  rejection. It listed no rejected request and no withdrawn submission.
- The project list ignores `access` (`probe-project-lists.json` rows 15, 27 and 28): filter the rows by `public`.
- The approval list ignores a user and a date window. The expense list ignores `start` and `end`;
  `listExpensesFiltered` filters the rows and says when it could not read them all.
- A row can hold `null` where you expect a value: an expense's `category`, a time-off request's `status`, a member's
  `settings`.
- `timeEntries.getMultipleTimeEntries` is a POST that only reads. One unknown ID refuses the whole call with 400, and the message names it.

## Page integrity

`iterPages`, `iterAll` and `paginatedList` check a page before they yield its rows.

- A valid `Last-Page` header takes priority. Without a valid marker, a full page leads to another request.
- An empty page with `Last-Page: false`, or an invalid or conflicting page number, stops the walk.
- The SDK checks each supplied page number, also the envelope's `page` field through `mapPage`. A JSON position must
  be a safe integer equal to the requested page. `X-Page` and `X-Page-Number` take decimal digits. Empty headers,
  whitespace and `unknown` give no position.
- Most lists return plain arrays. Without a position, `Last-Page` alone cannot reveal a missing nonempty page.
- The iterator keeps at most 5,000 fingerprints (row count, hashes of the first and last row keys, digest of the keys
  in order; the key is `id` or `approvalRequest.id`), and drops none. A repeated fingerprint stops the walk, also on
  a short last page. Rows without IDs cannot establish a repeat on their own.
- `IncompletePagesError.reason.kind` is `repeated-page`, `skipped-page` or `page-limit`. A repeat also matches the
  subclass `RepeatedPageError`.
- With `IterOptions.maxPages` omitted or above 5,000, a walk that needs a page after 5,000 requests fails without a
  call of `IterOptions.onTruncated`. A limit of at most 5,000 permits truncation and calls `IterOptions.onTruncated`
  if more pages remain.
- Publish a complete result only after the walk succeeds. Earlier pages can already have reached the caller.

## Workspace profile

`workspaceProfile(client, workspaceId, options?)` from `@apet97/clockify115-sdk/workspace-profile` reads the current
user and the workspace. It rejects incomplete responses, a missing user ID, another workspace ID, or a missing
`timeZone`, `dateFormat` or `timeFormat` preference. The current user depends on the credential: an installation
token alone cannot establish another viewer's preferences.

| Value | Source and default |
| --- | --- |
| Week start | The user's, before the workspace setting; default `MONDAY`. An invalid weekday is an error. |
| Locale | The user's language, first underscore changed to a hyphen; default `en` |
| Display currency | The workspace's default currency, then its hourly rate, then its cost rate. Only a missing or null code falls through; a blank code makes it unknown. Use the currency on each amount. |
| Currency format | Default `CURRENCY_SPACE_VALUE`. Use the locale when the number format is unknown. |

Settings with a fallback name their source. Workspace name, features, access settings, default currency and number
format report `kind: "known"` or `kind: "unknown"`. An empty feature list is no evidence about features. Access
settings alone cannot establish permission.

## Updates that replace the record

A PUT replaces the record: a field that the body leaves out is cleared, reset, kept or refused.
`@apet97/clockify115-sdk/updates` reads the record, carries over every field that the read returns, in the form that
the PUT accepts, and applies only your change. It refuses a record without a field that the live read always has.

| Record | A PUT without the field |
| --- | --- |
| Time entry | Clears task, tags and description. A member's PUT also sets each custom field back to its default; the owner's kept the values; no recording shows another role. Where the workspace requires a project, a PUT without `projectId` answers 400; that it clears the project elsewhere was not measured. |
| Tag | Resets `archived` to false, so a rename restores an archived tag |
| Client | Resets `archived` to false, so a rename restores an archived client. Clears email, address, note and `ccEmails`. Two observations of the currency contradict each other, so it is carried. |
| Project | Resets `isPublic` and `billable` to false and keeps the rates. Color, note, client and archived flag are unconfirmed, so they are carried. |
| Task | Clears the assignees and keeps the estimate. While `taskBillableEnabled` is false in the workspace, no update changes `billable`, also not one that sends it ([recording](../spec/evidence/recordings/live-other-types.json), row 101). |
| Custom field | Makes the field `INACTIVE` without a `status`, resets `required` and `onlyAdminCanEdit` to false, clears description, placeholder and default value, keeps the type. Refuses a missing name, and missing `allowedValues` of a dropdown. `null` does the same. That is not recorded for a `required` or `onlyAdminCanEdit` that is true, nor for the options of a dropdown. |
| Invoice | Clears note, subject and addresses, sets tax and discount to zero |
| Holiday | Refuses a missing name, period or recurrence ("must not be null") and a holiday that applies to nobody. Whether a missing color is cleared is not known. |
| Time-off policy | Clears people, approvers, color, icon, accrual and negative balance, and resets `allowHalfDay`, `allowNegativeBalance` and `everyoneIncludingNew` to false. Keeps `automaticTimeEntryCreation`. Refuses a missing name or `approve`. No read shows what it does to `hasExpiration`. |
| Expense | Resets `billable` to false, clears notes and task; refuses an update without amount, date, project, user or category. Only the fields that `changeFields` names change, and the values of the others are ignored: name only what you change (`money-expenses.json` rows 43 to 61). In a category with a unit price `amount` is the number of units, and a new category reads the sent `amount` in its own unit. |
| Recurring assignment (PATCH) | Resets `hoursPerDay` to 0, clears note, task and start time. `billable` takes the flag of the project. One recorded update of an administrator, which sent five more fields than `start`, `end` and `hoursPerDay`, kept its own. |
| Shared report | Resets `isPublic` and `fixedDate` to false, clears the users and groups that see it. Keeps `type` and `filter`, whatever it sends. |
| Project memberships (PATCH) | Removes every member that the list leaves out, clears a listed member's project rate sent without it |
| Project estimate (PATCH) | Turns off an estimate left out, clears its reset option, resets `includeExpenses` to false |

- A project's `public` is written as `isPublic`.
- No read returns a policy's `hasExpiration`. Know it before you update a policy: `timeOffPolicyUpdate` and
  `clockify_time_off_policies_update` ask for it.
- No read returns a holiday's color. Pass it with the update if the holiday has one.
- A holiday that creates time entries is written back only when the read has both `projectId` and `taskId`, also as
  null. Whether the holiday list always returns them, and the flag itself, is not known. Otherwise set
  `automaticTimeEntryCreation` in the update.
- An update of a client can archive its projects and finish their tasks (`archive-projects`, `mark-tasks-as-done`).
- `projects.updateMemberships` replaces the whole list: a member you leave out loses access.
  `projectMembershipsBody(project, body)` keeps every current member and each stored rate; pass `{ replace: true }`
  to send the list as the whole member set. `projectEstimateBody(project, patch)` keeps the estimates that the patch
  does not name.
- A project's estimate keeps its amount only with `active: true` and `type: "MANUAL"`. With `AUTO` or without a type,
  Clockify answers 200, drops the amount and takes the estimate from the tasks (`live-estimate-types.json`).
- The update builders cover time entries, tags, clients, tasks, projects, custom fields, expense categories,
  expenses, time-off policies, holidays, invoices, webhooks, recurring assignments (`recurringAssignmentUpdate`),
  shared reports (`sharedReportUpdate`) and a custom field's default on a project (`projectCustomFieldUpdate`). Each
  carries the fields that a PUT or PATCH would reset.
- On the Free plan a project PUT must send `isPublic: true`, because Free has no private projects (claim
  `updateProject.free-plan-public`; without it Clockify answers 403 with code 403). Pass the plan:
  `projectUpdate.body(project, patch, { plan: "FREE" })` sends `isPublic: true`, and an explicit `isPublic: false`
  throws `FreePlanProjectError` before anything is sent.
- When the owner created a time entry field with `required: true`, the POST response and the next workspace list
  showed `required: false`. A PUT with `required: true` changed it, and the next list confirmed that. Check both
  steps. This held for [text](../spec/evidence/cassettes/elevation/capabilities-sweep-reference-field-txt-20261214003755291.json#L18-L21),
  [number](../spec/evidence/cassettes/elevation/capabilities-sweep-reference-field-number-20261214004549933.json#L18-L21),
  [link](../spec/evidence/cassettes/elevation/capabilities-sweep-reference-field-link-20261214004744347.json#L18-L21),
  [single choice](../spec/evidence/cassettes/elevation/capabilities-sweep-reference-field-single-20261214005050537.json#L18-L21),
  [multiple choice](../spec/evidence/cassettes/elevation/capabilities-sweep-reference-field-multiple-20261214005246888.json#L18-L21)
  and [checkbox](../spec/evidence/cassettes/elevation/capabilities-sweep-reference-field-checkbox-20261214005736608.json#L18-L21).
- The PATCH of a project's custom field takes only `defaultValue` and `status`. The allowed values belong to the
  workspace's field.

## Deletes

- An active project, client or task cannot be deleted (400). First archive the project or client, or set the task to
  DONE. Archive a time-off policy or an expense category first too.
- `archiveThenDeleteProject` and `archiveThenDeleteClient` do both steps. When the archive succeeds and the delete
  fails, they throw a `PartialOperationError`: `operation.applied` is `["archive"]`, `cause` is the delete's error.
  `operation.failedOutcome` is `not-applied` when the delete was never sent or Clockify's own rate limit refused it,
  and `unknown` otherwise. The error matches every `instanceof` check of the delete's error and keeps its
  `statusCode`. The archive stays, so `isClockifyRateLimitRefusal` is false for this error, and `runWrite` calls the
  whole `possibly-committed` and does not repeat it.
- Only a PENDING time-off request can be deleted, through its policy. An approved or rejected one stays.

## Time entries and the timer

- Custom fields are read as `customFieldValues` and written as `customFields`. A write under the read name succeeds
  and stores nothing.
- A create without `start` starts a timer at the server's time.
- A create without `billable`, or with null, saves the entry as not billable, also on a billable project
  ([left out](../spec/evidence/recordings/addon-user-tokens.json), [null](../spec/evidence/recordings/live-null-fields.json)).
  One exception is recorded: while only administrators may change the flag, a member's own entry takes the flag of the
  project ([recording](../spec/evidence/recordings/live-settings-billable.json)). `isBillableWork` from `/timer` reads
  the flag for new time.
- An update without `end` starts a finished entry again: it runs, and its `end` and `duration` are null
  ([recording](../spec/evidence/recordings/live-update-part-of-a-second.json)). While another timer of that person runs,
  Clockify answers 400, "Duplicate unique key error". Send the stored `end`, or use `timeEntryUpdate` of the SDK, which
  keeps it.
- An entry created without a description has `description: null` in the
  [create response](../spec/evidence/cassettes/elevation/capabilities-sweep-reference-duplicates-20261214003724148.json#L32)
  and a string in a [later read](../spec/evidence/cassettes/elevation/capabilities-sweep-reference-duplicates-20261214003724148.json#L50).
- An entry can be created on an archived project.
- Clockify cuts the fraction of a second off `start` and `end` when it creates an entry or stops a timer. An update cuts
  the fraction of `end`, and that of `start` only when the sent `end` has one
  ([recording](../spec/evidence/recordings/live-update-part-of-a-second.json)). The bulk edit keeps both
  ([recording](../spec/evidence/recordings/live-same-second.json)). A `start` that is later than its `end` by a fraction
  is refused.
- Check the end time in a successful stop response: with [Compact duration](./capabilities.md#timer-duration),
  Clockify returned a two-minute interval for 65- and 66-second requests.
- `timeEntries.updateForUser` with an `end` stops the running timer. `findRunningEntry` and `stopRunningEntry` look
  at one user only, because the workspace-wide list answers 403 to members where only admins see all time entries.
- With a lock date (`lockTimeEntries`, also set by an automatic lock), the start of an entry decides. A member,
  project manager or team manager gets 403 with code 1003, "Can't edit locked time entry.", for a write that touches
  an own entry before the date or that gives an entry such a start: create, update, copy, stop, delete. A bulk update
  or deletion with one such entry changes none of its entries. An entry after the date passes. A new timer also
  passes, whatever its start, while no other timer runs; its stop is refused when it started before the date. Owner
  and admin can do all of this, and an entry that they move out of the locked time is no longer locked
  ([lock date](../spec/evidence/recordings/live-settings-lock.json),
  [every role](../spec/evidence/cassettes/elevation/capabilities-sweep-locks-fixed-20261215210326909.json)).
- `timeViewMode=AGGREGATED_TIME_VIEW` and the type BREAK need their workspace settings, else 400 with code 501.
- A required description applies to API updates: an update of an entry that has none answers 400 with code 501 and
  "Description is required field". Entries saved before the requirement keep their empty description.
- A timer started without a required project, task, tag, description or custom field runs, but Clockify refuses to
  stop it (400 code 501) until the field is set. Set it with an update of the running timer; then the stop succeeds
  ([recorded for a project and a custom field](../spec/evidence/cassettes/elevation/capabilities-spot-check-sweep-checks-20261216110759524.json),
  rows 63 to 66 and 33 to 36). So the SDK sends the start and warns: `planGuard(...).check("timeEntries.create", { body })`
  returns the missing fields, and `writeGuard` gives the same warning to `onWarning`. A finished entry without such a
  field throws `SettingsConflictError` before it is sent (reason `required-project`, `required-task`,
  `required-tags`, `required-description` or `required-custom-field`).

### Project totals after deletions

A project total can disagree with its entries. Check the entries and the total before you call a cleanup complete.

- [Duplicate comparison](./workspace-evidence.md#visibility-after-a-write): all 16 deletions returned 204, but the
  project went from four minutes to minus four minutes.
- [Second duplicate comparison](../spec/evidence/cassettes/elevation/capabilities-validation-c-duplicate-task-inventory-20261214135147242.json):
  no matching entries for any of nine users while the project showed minus five minutes.
- [Report comparison](../spec/evidence/cassettes/elevation/capabilities-validation-c-measure-project-restored-20261214132232726.json):
  four one-hour entries were removed, and the project later reported minus four hours.
- [Profile D](./workspace-evidence.md#profile-d): a wait for the expected total after each write still left minus one
  hour after the fourth deletion, and the owner found no entries of all ten users for the project. In the
  [later report check](../spec/evidence/cassettes/elevation/capabilities-validation-sweep-holdout-d-reports-20261214165827872.json),
  every project read showed zero, also while the owner's detailed reports showed four hours.

## Dates and time zones

- The time-entry list, `GET /workspaces/{workspaceId}/user/{userId}/time-entries`, reads `start` and `end` as wall
  clock in the **caller's** time zone and ignores the `Z`. The behaviour model states the measured rule for each
  bound and the callers it was measured for (claims `timeEntries.listForUser` `.filter.start` and `.filter.end`; for
  another caller time zone the rule is inferred):
  - `start`: The list keeps the entries that start at or after `start`; an entry that starts exactly on `start` is listed. Clockify turns the bound into UTC and reads the digits as wall-clock time in the caller's time zone, not the listed user's. Digits in an hour that a clock change skips or repeats take the UTC offset in force before the change. Measured in 90 lists in the developer environment, with callers in Etc/UTC and Europe/Belgrade: API keys of 5 roles and an add-on token installed by the owner. 18 of them put the bound on an entry's start or in the hour of a clock change, with a caller in Europe/Belgrade: the API key of the owner.
  - `end`: The list keeps the entries that start before `end`; an entry that starts exactly on `end` is not listed. Clockify turns the bound into UTC and reads the digits as wall-clock time in the caller's time zone, not the listed user's. Digits in an hour that a clock change skips or repeats take the UTC offset in force before the change. Measured in 90 lists in the developer environment, with callers in Etc/UTC and Europe/Belgrade: API keys of 5 roles and an add-on token installed by the owner. 18 of them put the bound on an entry's start or in the hour of a clock change, with a caller in Europe/Belgrade: the API key of the owner.

  The listed user's time zone has no effect. An add-on's installation token is read in the time zone of the user who
  installed the add-on, for every listed user. A bound with a numeric offset follows the same rule after it is turned
  into UTC: `00:00+02:00` is 22:00 the day before on the caller's clock.
- Evidence, 2026-12-21, owner in Europe/Belgrade and four other roles in UTC:
  [72 lists](../spec/evidence/drift/time-entry-list-caller-zone-2026-12-21.json) of the owner's and the admin's
  entries. For a window of `00:00Z` to `23:59:59Z`, the owner's key and the add-on token got the entries of 23:00Z
  the day before to 22:59:59Z in January, and of 22:00Z to 21:59:59Z in July, for both listed users. The four keys
  in UTC got the plain UTC day.
- Earlier measurements fit: seven `Z` windows on 2026-12-10 for a user in America/Los_Angeles, and the owner's
  [lists](../spec/evidence/cassettes/elevation/lists-readonly-20261218021147869.json) with `+02:00` and with the
  owner's own offset (`-08:00` in January, `-07:00` in July). Bounds without a zone answered 400. The owner's
  [36 lists](../spec/evidence/drift/time-entry-list-bound-edges-2026-12-21.json) of 2026-12-21 cover a clock change
  and an entry's own start.
- So an add-on that sends a UTC week misses or adds hours at the edges for every user, by the installing user's UTC
  offset. Zones run from UTC-12 to UTC+14. `entryListBounds` (`@apet97/clockify115-sdk/dates`) asks for 14 hours more
  on each side, and `entryStartsIn` keeps the entries that start in the window, however Clockify reads the bounds.
- `startOfDayIn` gives the instant a day starts in a zone. `localPeriod` gives a user's local day, week (from their
  `weekStart`) or month as a report range and an entry window. `entriesStartingIn` lists a user's entries in such a
  window. For several users, `workspace.entries.inPeriod({ users, period })` (`entriesInPeriod`) yields each entry
  once.
- `clockify_review_day`, `clockify_review_week` and `clockify_fix_entry` work this way: a day review reads up to 52
  hours of entries to keep 24, a week 196 to keep 168. The page tools, `clockify_entries_list` and
  `clk115 entries list`, do the same for instant bounds: they ask for the wider window and keep the entries that start
  in the given one, so a page can hold fewer rows than its size. `clk115` sends a bare date as the caller's own day.
- The reports host reads `dateRangeStart` and `dateRangeEnd` as wall clock in the request's `timeZone` and answers
  in it. With `timeZone: "UTC"`, `Z` means what it says.
- The five reports and a new shared report refuse an offset in these two: to `2015-10-12T10:00:00+02:00`, which
  `formatISO()` of date-fns writes, they answer 400 "Invalid date! ..." (`live-more-time-forms.json` rows 101 to 166).
  Send UTC with `Z`, as `toISOString()` writes it. Time entries, expenses, invoices, rates, planned work, time off in
  hours, the list of approvals, the lists of changes and the start of an opened shared report also take an offset.
- Invoices and expenses refuse a date without a time. Send midnight UTC.
- JavaScript turns `2026-02-30` into 2 March. `resolveRelativeDay` and `resolveInstant` refuse it.

## Reports

- A weekly report takes seven days. Clockify took an end from 23:59:00 of the seventh day to 00:00:01 of the eighth,
  and refused six days, seven and a half, and more ([recording](../spec/evidence/recordings/live-report-ranges.json)
  of 2026-12-22). Its bounds need `HH:MM:SS`, and `Z` only in upper case. The end belongs to the range: an entry at
  midnight of the eighth day counts in the totals and in its group, and only `totalsByDay` has an eighth day for it.
- In a weekly report, `totalsByDay` and the `days` of a group have the duration 0 for a day whose time has no amount. The
  `days` of its `children` have that time, and add up to the duration of the group
  ([`report-surface-summary-weekly.json`](../spec/evidence/recordings/report-surface-summary-weekly.json) rows 125 and 128).
- The detailed, summary, expense and attendance reports have no longest range: 130 years answered 200 in the same
  recording.
- The attendance report needs `attendanceFilter` (an empty object is enough), and a range from the first millisecond
  of a day to the last of a day, such as `2026-02-02T00:00:00.000Z` to `2026-02-05T23:59:59.999Z`; else 400.
- When the overtime period is weekly, an attendance report needs whole weeks (else 400 code 501) and counts overtime
  above the week's capacity, not the day's ([overtime by the week](../spec/evidence/recordings/live-settings-overtime.json)).
  A week starts with the range, on any weekday. Without groups it has one row per week for all people. The group
  `WEEK` answers 400 while overtime is counted by the day
  ([by the week](../spec/evidence/recordings/live-settings-overtime-groups.json),
  [by the day](../spec/evidence/recordings/live-attendance-groups.json)).
- Attendance takes approved time off and holidays from the day's `capacity` and shows them as `timeOff`: a whole day
  off or a holiday takes all of it, half a day half, hours their length; work on such a day is overtime. The time off
  of a day adds up, so `capacity` can be negative; two holidays on one day count once
  ([rare days](../spec/evidence/recordings/live-rare-days.json)). A pending request changes nothing.
- A whole day off stands on the date of the person who is off. Hours off stand on the day of their start in the time
  zone of the person who asks, not in the report's `timeZone`.
- The entry that Clockify writes for a day off (`TIME_OFF`, `HOLIDAY`) is no work in attendance, but the detailed,
  summary and weekly reports count it like any entry
  ([days off](../spec/evidence/recordings/live-attendance-days.json), [more days off](../spec/evidence/recordings/live-attendance-more.json),
  [entries](../spec/evidence/recordings/live-time-off-entries.json)).
- Times in a report are exact unless the request has `rounding: true`. All recordings of it are from a workspace with
  `timeRoundingInReports: false`; what a workspace with `true` answers is not measured.
- A detailed report names its rows `timeEntries` or `timeentries`. `detailedEntries` reads both.
- A summary report takes one to three groups.
- A group of a summary or weekly report has its ID in `_id`, not in `id`. For `TAG` and `USER_GROUP` it is a list of IDs,
  for `TIMEENTRY` below another group an object such as `{"PROJECT": "...", "TIMEENTRY": "..."}`. It is null for time
  without a project, task or tag, an empty text without a client and an empty list without a user group.
- A detailed report or export can run for minutes. Set `timeoutInSeconds` for one that needs more than the 180 s of a
  read.
- The audit log takes at most 31 days and needs both `actions` and `authors`.
- `isLocked` in a detailed or expense report says whether the record starts before the workspace's lock date, for
  every role ([lock date](../spec/evidence/recordings/live-settings-lock.json)).
- The expense report shows a member and a team manager everybody's expenses, also while only administrators see all
  time entries ([entries of others](../spec/evidence/recordings/live-settings-entries.json)).

### Shared reports

- `GET /shared-reports/{id}` returns the report rendered with its author's rights.
- A public report opens for everybody in the workspace. A private one opens only for its author, the people in
  `visibleToUsers` and the present members of its `visibleToUserGroups`; the workspace owner gets 403 too.
- When the only group of a report is deleted, `visibleToUsers` names all administrators, and they open it
  ([a report for a group](../spec/evidence/recordings/live-group-shared-report.json)).
- A new report stores each part of the filter as it was sent, and its own default for `null`. A currency code in
  `currency.ids` selects nothing ([each part](../spec/evidence/recordings/live-everyday-gaps.json)).
- A report keeps its `type` and `filter` for life. An update with others answers 200 and changes neither
  ([the type and 26 parts of the filter](../spec/evidence/recordings/live-link-parts.json)). `sharedReportConflicts`
  names the parts that an update would not change. For another filter, create a new report.
- `dateRangeStart` and `dateRangeEnd` in the query show another range, unless the report has `fixedDate` (400,
  "Can't edit range when dates are locked."). `page`, `pageSize`, `sortColumn` and `sortOrder` work for a detailed
  report ([shared reports](../spec/evidence/recordings/live-shared-reports.json)).

## Money

| Field | Unit |
| --- | --- |
| Invoice and payment amounts, hourly and cost rates | minor units (cents) |
| Invoice item `unitPrice` | minor units (cents) |
| Invoice item `quantity` | hundredths of a unit or hour (100 is 1), so `amount = quantity × unitPrice / 100` |
| Expense `amount`, written | major units: 12.5 is 12.50, and the reply has `total: 1250` in minor units. In a category with a unit price, the number of units |
| Expense `total`, read | minor units (cents) |

`@apet97/clockify115-sdk/money` converts each of them and refuses an inexact amount. A rate is written as
`{amount}`. A read of a rate route answers 405: the project or the membership holds the value.

A new rate of a project, or of a member in a project, also changes entries that exist. With `since` these are all entries
that start at that moment or later, also those marked as invoiced. Without `since` they are the entries from 00:00 UTC of
the current day on, so earlier entries keep the old rate and a report over last month does not change. A `since` in the
future is refused with 400
([`live-rates-on-entries.json`](../spec/evidence/recordings/live-rates-on-entries.json) rows 44 to 119). Not measured: the
rate of a task, and the rate of a member of the workspace.

## Invoices

- `tax`, `tax2` and `discount` are read as percent × 100 and written in percent as `taxPercent`, `tax2Percent` and
  `discountPercent`. A write of the read names sets them to zero. `invoiceUpdate` converts them with the policy
  `money.invoicePercent`, which equals the observed claims `updateInvoice.scale.tax`, `.tax2` and `.discount`
  (2026-12-19: `taxPercent: 10` read back `tax: 1000`, and `discountPercent: 5` took 750 off a 15000 subtotal).
- A create ignores `note` and `subject`. Set them with an update.
- Clockify charges a tax of an invoice only while `visibleZeroFields` names it: `TAX` for `taxPercent`, `TAX_2` for
  `tax2Percent`. An update that starts to show a tax adds it to `applyTaxes` of every line, also of a line with `NONE`.
  An update that leaves the field out sets both tax amounts to 0. Any other update leaves the lines as they are
  ([`live-open-tax-lines.json`](../spec/evidence/recordings/live-open-tax-lines.json) rows 12 to 64). So `invoiceUpdate`
  keeps the field, and adds a tax to it only when you change its percentage. `clockify_invoices_update` then warns with
  `invoice_items_taxed` when the invoice has items.
- `invoiceUpdate.apply` reads the invoice back. When Clockify acknowledged the update and the read failed, it throws
  a `PartialOperationError` with `operation.applied` `["update"]` and `operation.failed` `"read-back"`: only the
  verification is missing. For any other error, `classifyWriteOutcome` gives the outcome.
  `projectCustomFieldUpdate.apply` and `recurringAssignmentUpdate.apply` do the same.
- The status has its own PATCH. A PATCH to `PAID` answers 400 code 501 "Not explicitly possible to change to this
  status. Add payments to invoice to change its status to paid or partially paid." `PAID` and `PARTIALLY_PAID`
  follow the payments: a payment below the balance made the invoice `PARTIALLY_PAID`, and its deletion made it
  `UNSENT` again (measured 2026-12-10).
- A `SENT` invoice deletes with 200 without `VOID` first (measured 2026-12-10).
- Write an item as `{quantity, unitPrice}`, quantity ×100 and unit price in minor units:
  `{quantity: 100, unitPrice: 5000}` prints QUANTITY 1.00, UNIT PRICE 50.00 and AMOUNT 50.00, and
  `{quantity: 150, unitPrice: 123456}` has amount 185184 (measured 2026-12-10).
- `invoiceItemToWire` and `invoiceItemFromWire` of `@apet97/clockify115-sdk/money` convert items with the policies
  `money.invoiceQuantity` and `money.invoiceUnitPrice`. These equal the observed claims `addInvoiceItem.scale.quantity`
  and `addInvoiceItem.scale.unitPrice`, recorded again on 2026-12-19 (`spec/evidence/recordings/invoice-units.json`):
  a 1.5-hour entry at hourly rate 5000 imported as quantity 150 and unit price 5000, and an item sent as
  `{quantity: 150, unitPrice: 5000}` had the same amount, 7500. The deprecated `invoiceItemUnitPriceToWire`
  multiplies the unit price instead: the amount is right, but 3 × 50.00 prints as 0.03 × 5,000.00.
- An item whose type does not exist answers 404 "Invoice item type with name X not found".
- A recorded payment answers with the invoice, not the payment.
- No write to a time entry changes the invoice that holds it. `timeEntries.markInvoiced` with `invoiced: false` does
  not take the entry off its invoice, but the next import bills it again: the same entry stood on two lines, and the
  amount had doubled (`live-invoice-entry-writes.json` rows 15 to 47, the import in rows 30 to 34).
- A `PUT` of the invoice settings accepts the `GET` body (`spec/evidence/recordings/repeats-finance.json#/rows/74`).
  It holds `labels.totalAmount`, `defaults.tax`, `defaults.tax2`, `defaults.defaultImportExpenseItemTypeId` and
  `defaults.defaultImportTimeItemTypeId`, which the `PUT` schema does not have; the recordings show it only without a
  changed value in these fields. To change the label of the total amount, send `labels.totalAmountDue`. No SDK, CLI
  or MCP path rewrites the settings.
- An import reads `from` and `to` as clock times of the calling user: it ignores the `Z`, takes an entry by its start and
  leaves out the moment `to` (`money-import-ranges.json`, callers in Europe/Belgrade and UTC). For all of November send
  `2026-11-01T00:00:00Z` and `2026-12-01T00:00:00Z`, whatever the time zone. The `start` and `end` of `localPeriod` are
  instants for time entry lists: outside UTC an import with them takes hours of the next month and misses some of this one.
- An import rounds the hours of each line to hundredths, and then multiplies. So an invoice differs from a report over the
  same time by some cents, and the grouping can change the amount. 90, 20, 40 and 50 minutes at 50.00, 50.00, 41.00 and
  33.00 earn 146.50, and the invoice had 1.50, 0.33, 0.67 and 0.83 hours and the amount 146.36 (`money-imports.json` row
  17). With `roundTimeEntryDuration: true` each entry was first rounded by the rounding setting, here to the nearest 15
  minutes, and the amount was 143.00 (row 65).
- Without `TAX` in `visibleZeroFields`, the recorded invoices with 10 % and 3 % have `taxAmount` and `tax2Amount` 0, and
  `amount` is the subtotal less the discount (`money-items.json` rows 33 to 54).
  The MCP invoice tools return the warning `tax_not_charged` for such an invoice.

## Expenses

- Create and update are multipart. The receipt file is optional in both.
- `expenseChangeFields` derives `changeFields` from the fields you pass.
- `expenseCategories.archive` with `archived: false` or an empty body restores an archived category. To archive it
  twice answers 200 both times (`live-expense-writes.json` rows 25 to 33).
- With a lock date, a read and the list say `locked: true` for an expense before it, for every role; only the answer
  to a create says false. A member or a team manager gets 403 with code 1006 there: "Can't edit locked expense." for
  a create and a deletion, "Can't set expense to locked date." for an update
  ([lock date](../spec/evidence/recordings/live-settings-lock.json)).

## Time off

### Periods

The period depends on the policy's unit (`live-time-off.json` rows 7 to 34).

- DAYS takes `{start, days}`. `start` is a date without a time (`2027-06-18`); a time there answers 400. `days`
  counts each day from the first to the last, also a weekend between them. The reply has the period from midnight to
  23:59:59 in the person's time zone, and its `balanceDiff` counts the days that are neither a weekend day nor a
  holiday of the person (4 days from a Friday are 2). A first or last day at the weekend answers 400, and so do
  holidays alone.
- HOURS takes `{start, end}` as times (`2027-06-10T08:00:00Z`). Over several days Clockify counts the hours between
  the two times of the day on each working day: Tuesday 09:00 to Thursday 13:30 are 13.5 hours. The times count in
  the person's time zone. An end that is not later in the day than the start answers 400, also on the next day
  (`live-time-off-details.json` rows 41 to 50). Only half and full hours are taken. They may start at any minute, and
  with seconds when the end has the same ones (`live-leave-answers.json` rows 62 and 64).
- Half a day is `isHalfDay: true` with `halfDayPeriod` FIRST_HALF or SECOND_HALF. The day starts at 09:00 in the
  person's time zone and lasts the person's `workCapacity` (`live-time-off-details.json` rows 32 to 40).

### Requests

- The request search takes PENDING, APPROVED, REJECTED and ALL. WITHDRAWN answers 400. A member, or a team manager
  who does not manage the person, gets 401 when `users` names another person (`live-time-off-details.json` rows 97
  to 106); without `users` it gets its own requests.
- `null` in the body of the request search counts as a missing field: `end: null` beside a `start` is refused with 400 and code
  3002, as a missing `end` is (`live-null-fields.json` rows 380 to 387).
- A request for another person needs a `note`: without one, or with an empty or a blank one, Clockify answers 400 "Note is
  mandatory". The request of a person for itself takes all of these (`live-empty-texts.json` rows 251 to 258).
- A withdrawal (DELETE) of a PENDING request answers 200 with the request and deletes it: no list has it any more
  (`live-time-off.json` rows 116 to 142). In an unrecorded live run on 2026-12-18 it then appeared in
  `GET /entities/deleted?type=TIME_OFF_REQUEST` as a record with its own `id`, a `deletedAt` and a `document` with
  the request's `_id` and `userId`.
- For an APPROVED or REJECTED request the member and the owner get 400 ("Approved time off requests cannot be
  withdrawn"). After the days of an approved request have passed, the member gets 403 instead
  (`live-time-off-more.json` rows 64 to 75). An ID that names no request answers 403, also for the owner.
- Set APPROVED or REJECTED through the policy; the field is `status`. An approved request can still be rejected, a
  rejected one cannot be approved (rows 95 to 114). The reply keeps the note of a rejection only. A person that the
  policy names in `approve.userIds` decides too, also a plain member (`live-other-roles.json` rows 46 to 61).
- With `automaticTimeEntryCreation`, Clockify writes a `TIME_OFF` entry for each working day of an approved request
  (`live-automatic-days.json` rows 13 to 54): the description is the policy's name, the start is 09:00 in the
  person's time zone, and the length is the person's work day. Half a day and a request in hours give an entry of
  these hours. It is there at once, also beside another entry at the same time.
- A day whose entry would start later than now has no entry yet. Hours that begin later today got it at the full
  hour: hours from 09:57 had none at 09:59:54 and one at 10:00:01, hours from 10:00 had one at 10:00:02
  (`live-automatic-now.json` rows 16 to 22). A rejection of the approved request deletes the entries
  (`live-time-off-entries.json` rows 95 to 99).

### Balances

- Assignments add. A create adds to what is there, an update applies a difference, a delete needs a note, and a
  create answers 201 with an empty body.
- `balances.update` adds too: with a balance of 3, `value: 7` read back 10 (`effects-m-gap2b.json` row 12), and the
  same request sent twice changed the balance twice (`repeats-timeoff.json` rows 8 to 11).
- A negative `value` lowers the balance, never below 0, also when the policy allows a negative balance: 5 and
  `value: -2` read back 3, and 3 and `value: -10` read back 0. At 0 the person's assignment is gone
  (`live-balance-changes.json` rows 14 to 22).
- It can take time that a request uses, and the request stays: with `total` 4 and `used` 1, `value: -10` read back
  `total` 0, `used` 1, `balance` 0 and `negativeBalanceUsed` 1 (`live-used-balances.json` rows 18 to 21).
- A negative `balanceChange` of an assignment lowers it too: 8.5 became 7.5 (`live-balances.json` rows 133 to 135).
  A new assignment takes only an amount above 0: 0 and -1 are refused with 400 "Balance has to be a positive value"
  (rows 112 and 113).
- When the balances of a policy expire (`hasExpiration: true`), a person has one assignment for each period. A grant
  with the same `dateRange` adds to it, and one with other dates makes a new one. `balances.update` makes one from
  today to the same day of the next year. Both balance lists show the sum, also of periods that have not begun
  (`live-leave-answers.json` rows 44 to 60).
- A request on such a policy takes its days from the assignment whose dates hold them. Where negative balances are not
  allowed and this assignment has too few, it is refused with 400 "Insufficient time off balance", also when another period
  has days left (`live-balances-that-expire.json` rows 38 to 53). Where they are allowed, days outside every period are
  accepted and count as `negativeBalanceUsed`. `balance` in the two lists is then what the assignments have left, and in the
  reply to the request it is all that is granted less all that is used: 2 in the lists and 0 in the reply (rows 16 to 23).
- The balances of a policy and of a person are open to an owner and an admin. Everybody else reads the own balance, and gets 403
  for a policy that does not hold the caller and for another person (`live-balances.json` rows 41 to 50). A team manager gets 200
  for a [person that it manages](../spec/evidence/cassettes/elevation/capabilities-sweep-project-creation-domains-20261216050220303.json#L69).
  In a policy that holds the manager, the list has the balances of these people too (`reads-role-team-manager-nulls.json`
  row 38). No recording has a policy that holds only managed people.
- The lists of balances, policies and holidays sort names without regard to capital letters: alpha, ALPHA, ALPHb, beta
  (`live-leave-answers.json` rows 22 to 31).
- Measured on 2026-12-10: a grant of 1 updated with `balanceChange: 2` read 3 (204, then the user's balance was 3).
  Update and delete of a grant are for owners and admins: a member, a project manager and a team manager were each
  answered 403 "Access Denied" (code 501) on both.

### Policies

- A new policy needs `timeUnit`, DAYS or HOURS, else 400. An update never changes the unit: it answers 200 and keeps
  the old one (`live-policy-writes.json` rows 10 to 36).
- A new policy with a user who is not in the workspace answers 400 "Invalid User IDs", also beside a known user
  (`live-leave-answers.json` rows 66 and 67). An update leaves such a user out.
- The policy list leaves archived policies out unless `status` asks for them. Active ones come by name, then archived
  ones by name (`capabilities-sweep-targets-time-off-20261214050522978.json` row 67). For a caller who is no
  administrator, an archived policy says `archived: false` there (`live-time-off-details.json` rows 8 to 19).
- An archived policy keeps its balances: both balance lists show them with `policyArchived: true`, and a new value and
  a grant still count (`live-leave-answers.json` rows 34 to 43).
- Policy people are read as flat `userIds` and `userGroupIds` and written as `{contains, ids, status: "ACTIVE"}`.
  `approve` is required. The people of a policy and of a holiday come back in the order of a Java HashSet of their
  IDs, not as sent (`live-rare-days.json` rows 10 to 14): compare them as a set.

## Holidays

- People are read flat and written as `{contains, ids, status: "ALL"}`.
- An update takes a name of at most 50 characters; a create took 53.
- A new holiday that ends before it starts is refused with 400. An update with the same two dates is stored, and the
  list shows it so (`live-holidays.json` rows 27, 91 and 100). Check the order of the dates before an update.
- `GET /holidays/in-period` reads `start` and `end` as calendar days in the caller's time zone, not in that of the
  person in `assigned-to` (`live-holiday-days.json`). An owner in Belgrade gets the holiday of 6 October for a period
  until 2027-10-05T23:59:59Z, which is 6 October there; a member in UTC does not. Every role can name every person.
  A bound with an offset counts as its moment: until `2015-10-19T20:00:00-05:00` includes 20 October
  (`live-offset-days.json`).
- A yearly holiday has one row there for each year of the period, with that year's date; 29 February becomes
  28 February in another year (`live-holidays.json` rows 64, 70 and 71). The holiday list keeps the stored date, and
  the reply to a create shows the date in the current year.
- The holiday list comes whole, whatever the page, latest date first. A yearly holiday counts with its next date.
  Holidays of one date stand by name, but only in a list of up to 16. In a longer one they have no order that you can
  use (`live-many-holidays.json`), so sort them yourself. The holidays of one person stand by their IDs.
- A holiday with `automaticTimeEntryCreation` gives each of its people a `HOLIDAY` entry at once when it is today,
  and none on another day. A deletion of the holiday keeps the entries (`live-time-off-entries.json` rows 3 to 43).

## Approvals

### Submit

- `approvals.submitWithType` carries the request type in the path position that the API names `approvalRequestId`.
  `typedApprovalRequest` builds that request.
- `approvals.submit` and `approvals.submitForUser` submit time and expenses together, and their SDK types have no
  field for one of the two. For that, use `approvals.submitWithType` or `approvals.submitForUserWithType`. Only the
  second also takes `TIMESHEET_AND_EXPENSE`.
- A request without the SDK can name `TIMESHEET` or `EXPENSE` as `type` in the body of the first two;
  `TIMESHEET_AND_EXPENSE` gets 400 `must match "TIMESHEET|EXPENSE"` there (`live-type-in-body.json` rows 12 to 25).

### Submission periods

- A submission has the period WEEKLY, SEMI_MONTHLY or MONTHLY. A week begins on the person's own `weekStart`, not the
  workspace's, and runs from midnight to midnight in the person's time zone. Clockify takes the date of `periodStart`
  in UTC, goes back to the Sunday on or before it, and takes the seven days from the next `weekStart` on. All 60
  recorded weeks fit (`live-approval-weeks.json`, `live-approval-week-edges.json`). So for a week from WEDNESDAY, a
  Sunday, a Monday and a Tuesday name the week that begins after them.
- Send the first day of the period at 00:00 UTC, such as `2026-03-04T00:00:00Z`: midnight in the person's time zone
  can be the day before in UTC. `approvalPeriod(day, { timeZone, weekStart }, period)` from
  `@apet97/clockify115-sdk/dates` gives this `periodStart` and the two instants between which the request covers the
  entries. For SEMI_MONTHLY and MONTHLY it takes the days 1 to 15, 16 to the last, and the whole month.
- Both are recorded, for a person in UTC and one in Belgrade (`live-approval-months.json`,
  `live-approval-half-months.json` rows 44 to 95). The date of `periodStart` in UTC decides, and the period runs from
  midnight to midnight in the person's time zone. The 15th belongs to the first half (row 47 of the second recording),
  although Clockify's settings page says that the period repeats "on the 1st and 15th day of every month".
- Time and expenses have a period each: `approvalSettings.approvalPeriod` and
  `expenseApprovalSettings.approvalPeriod`. A request with another period than its own gets 400, code 501,
  `Approval period has changed, please update your app version.`, and a request without a period counts as WEEKLY.
- With the time by the month or the half month and the expenses by the week:
  - `approvals.submit` got this 400 for each of the three periods and for none (rows 39 to 41 and 43 of both
    recordings). So a person submits the time and the expenses apart.
  - `approvals.submitWithType` with `TIMESHEET` took the period of the time (row 44), and with `EXPENSE` the week
    (`live-approval-months-more.json` rows 15 and 18, recorded beside a month). `EXPENSE` with the period of the time
    was refused (row 60).
  - An admin's `approvals.submitForUser` with the period of the time was accepted. It made a request of the type
    `TIMESHEET_AND_EXPENSE` (row 93). A pending request for the time kept its type (row 66).
  - An empty month got `No time or expenses in this period.`, a second request for the time `Period already
    submitted.`, and a resubmission added a new entry to the pending month (`live-approval-months-more.json` rows 20,
    22, 24 and 26). After the withdrawal a resubmission was refused with `Cannot resubmit entries` (row 30).
- With both by the month, each form was accepted with MONTHLY, also `approvals.submit`, and those sent with WEEKLY were
  refused (`live-approval-months-both.json` rows 15 to 31). No recording has expenses without approval beside a month:
  to switch their approval off could change what people have approved already.
- When somebody changes the period of the time in the web app, Clockify first withdraws the pending requests, after a
  typed confirmation (seen on 2026-12-23). A pending request for a week was withdrawn after the change (rows 37, 38 and 42).
- Read a person's week start from `GET /user` or `GET /workspaces/{workspaceId}/member-profile/{userId}`. The lists
  `GET /workspaces/{workspaceId}/users` and `POST /workspaces/{workspaceId}/users/info` showed MONDAY for a person
  whose week starts on WEDNESDAY, to every role and credential (`live-addon-week-starts.json` rows 0 to 44). Owners,
  admins and an installation token with the scope USER_READ can read a profile. A team manager and a member get 403
  for every profile, their own included (`live-member-profiles.json` rows 11 to 20). A profile can say null: for
  those two people `GET /user` said MONDAY (rows 2 and 3, and `live-addon-week-starts.json` rows 19 and 29).

### Contents and states

- The list takes PENDING, APPROVED and WITHDRAWN_APPROVAL, so it cannot list rejected requests or withdrawn
  submissions. Without `status` it has the pending requests. In each item the request is one level down, in
  `approvalRequest`, beside its `entries` and `expenses`. An entry without a project has `"project": null` and
  `"task": null` there (`live-settings-no-project.json` row 17).
- Without `types` the list leaves out every EXPENSE request, also when nothing else is pending
  (`live-approval-details.json` rows 23 and 85). `types=TIMESHEET,EXPENSE,TIMESHEET_AND_EXPENSE` gives all requests.
- `WITHDRAWN_APPROVAL` for a PENDING request answers 200 too (`addon-tokens-approvals.json` row 16). The request then
  stays in the withdrawn approvals for good: no operation deletes it, and the state cannot change again (400 with
  code 4006, row 31). To take a pending request back, send `WITHDRAWN_SUBMISSION`.
- A request holds the records that the week had when it was submitted. A later entry or expense is not in it until
  the week is sent again, with a resubmission or a second submission, which answers 201 with the same request
  (`live-moved-records.json` rows 38 to 48). What a second submission takes (`live-submitted-again.json`,
  `live-submitted-unchanged.json`, `live-pending-one-type.json`):
  - The person's own one takes all new records, whatever type it names. Without a type it turns a request for one type
    into one for both. With the type of the pending request, in the path or in the body, it gets 400 with code 501 and
    "Period already submitted.", also when the week has a new record.
  - One for another person takes the new records of its type, or of both without a type, and the type of the request
    stays. So a request for `EXPENSE` can hold a time entry, and one for `TIMESHEET` an expense. A report shows such a
    record as never submitted (`live-submitted-unchanged.json` rows 17 to 19 and 28 to 31).
- A request holds no running timer. A week with only a timer can be submitted, and the request is then empty (rows 12
  and 13 there). The stopped entry joins with a resubmission (rows 18 to 21).
- A resubmission needs `type`, `TIMESHEET` or `EXPENSE`, in the body; without it every role gets 400 with code 501
  and "type is null but nullable is false". The submission needs no `type`.
- A resubmission works only while the request is PENDING, and finds no request of the other type alone. After a
  rejection, a withdrawn submission or a withdrawn approval it answers 400 with code 501 and
  `Cannot resubmit entries for user <userId>, workspace <workspaceId>, period <start> - <end>`
  (`live-approval-requests.json` rows 127 to 130, `live-pending-records.json` rows 98 and 104,
  `live-submitted-unchanged.json` rows 64 and 82). An APPROVED period got the same answer in an unrecorded live run on
  2026-12-18. After a rejection, submit again: that makes a new request with a new ID.
- When the last record of a pending request is deleted or moves to another week, Clockify withdraws the request. It
  leaves the list, and a withdrawal answers 400 with code 4006 (`live-moved-records.json` rows 13 to 34,
  `live-pending-records.json` rows 42 to 51).

### Entries in a period

- An entry in an APPROVED period cannot be edited, also not by the owner: on 2026-12-10 the member's PUT and DELETE of an
  own entry and the owner's PUT of it were answered 403 with code 4005 and "Can't edit approved time entry.", and on
  2026-12-23 so was the owner's DELETE (`live-open-approved-week.json`). No other write of such an entry was measured, and
  the twin answers those with 501.
  `classifyClockifyError` says `entry_approved`. To edit, the approver of the timesheet first withdraws the approval
  (state `WITHDRAWN_APPROVAL`). A pending (submitted) entry can still be edited (200).
- A GET of the entry does not tell: it says `isLocked: false`, and `approvalStatus`, `detailedApprovalStatus` and the
  approval level (currentApprovalLevel, not in the spec) read null whether the entry is new, submitted, approved or
  withdrawn. Handle the 403 instead of checking these fields first. In an unrecorded live run on 2026-12-18, plain
  GETs read the same after a rejection and after a withdrawn submission, and a hydrated GET left the three keys out.
- The response of an accepted PUT did carry them: `PENDING` with level 1 while the period was submitted, and
  `detailedApprovalStatus` `REJECTED` or `WITHDRAWN_APPROVAL` with level 1 after those changes. `PENDING` and
  `REJECTED` are recorded too (`live-pending-changes.json` rows 20 and 32).
- A member can still add a new entry to an approved period (201, measured), and that entry has no approval status.
  A withdrawn approval does not go back to PENDING.

## Scheduling

- Create an assignment with the recurring route, which answers one array element per occurrence. Without
  `recurringAssignment` it happens once. Change an assignment with a PATCH on the recurring route.
- Publishing works on a window: it publishes every draft in it. Narrow it to people who are there: when the filters find
  nobody, Clockify publishes the drafts of everybody
  ([an unknown or empty group](../spec/evidence/recordings/live-plan-lists.json),
  [an unknown person with an unknown group](../spec/evidence/recordings/live-plan-forms.json)).
- The totals of all projects need `start` and `end` and read `pageSize`; `page-size` and a project ID are ignored.
  The totals of one project have their own GET, which needs `start` and `end` too.
- `scheduling.getUserCapacity` answers with one record, but `totalHoursPerDay` in it is a page: 50 days without
  `page-size`, at most 200 (more answers 400), in no date order. A year with 55 planned days gave 50 days and 321.25
  hours without it, and all 348.75 hours with 200 (`reads-worker-r1-admin.json` rows 26 and 205). Send `page-size: 200`,
  and read the next `page` with the same size while the `Last-Page` header is false (`.withRawResponse()`).
- `schedulingSettings.whoCanCreateAssignments` says who plans work below administrator. While it is `ADMINS`, a member
  and a team manager get 403 for every write, and a project manager plans only in the projects that they manage.
  [What each role can do](./roles-and-permissions.md) has the other values.

## People and roles

- Two keys on one workspace can receive different creation permissions from `GET /workspaces/{workspaceId}`. On the
  [task comparison](./capabilities.md#creation-switches), a project manager saw `onlyAdminsCreateTask: false` and
  still got 403 for a task on an unmanaged public project. Call
  `await client.workspace(workspaceId).withSettings(role)` with the acting key and include the actual project
  relationship.
- Read the members of a group from `POST /users/info` with a `userGroups` filter. `listGroupMembers` reads every page.
- `PUT /workspaces/{workspaceId}/users/{userId}` with the member's present status answers the owner 400 with code 501
  and "Membership status already ACTIVE". `clockify_users_set_status` reports it as unchanged.
- While `adminOnlyPages` contains `TEAM`, the user and group lists answer 403 to members, project managers and team
  managers. `PROJECT` leaves both lists open and closes a project's task list to members and team managers.
- [What each role can do](./roles-and-permissions.md) has each role's answer, setting by setting, generated from
  [`spec/model/roles.json`](../spec/model/roles.json). Owner and admin mostly behave the same: that page names the
  measured cells that differ. An admin cannot remove the admin role of another admin, or deactivate another admin or the owner.
- `checkRole(operation, role, settings)` returns the measured answer (`allow`, `deny`, `varies` or `unknown`)
  without a request. An `unknown` cell carries a `warning` and does not block. Run the plan check first: a plan
  refusal comes before a role answer.

## Webhooks

### Events and payloads

- After you verify a delivery, decode it with `decodeWebhookPayload` from `@apet97/clockify115-sdk/webhook-codecs`.
  `WEBHOOK_PAYLOAD_EVIDENCE` says for each event whether a delivery was recorded. 43 of the 51 events have a recorded
  body, in [`webhook-deliveries`](../spec/evidence/webhook-deliveries/), [`webhook-log`](../spec/evidence/webhook-log/)
  and the SDK's [fixtures](../wrapper/tests/fixtures/webhook-events/). The other 8 shapes are unverified: the start
  and the change of a time-off request, and six events about users.
- In a time-entry delivery, tags and task are records: `tags` is a list, empty without tags, and `task` is null
  without a task. Only `TIME_ENTRY_SPLIT` also has `tagIds` and `taskId`, null without them. `entryLacks` and
  `timeEntryUpdate` of the SDK read both forms.
- `customFieldValues` has one item for each time-entry field of the workspace; without a value it has the field's
  default, or null. `TIME_ENTRY_RESTORED` lists only visible fields. `hourlyRate` is 0 for a non-billable entry, and
  a deletion sends null for both rates.
- An entry without a project sends `project: null`, and one created through the API without a description sends
  `description: null`. An add-on delivery in the developer environment had the same body as a workspace webhook.

One change can raise several events. Measured on 2026-12-22 with
[`webhook-events-probe`](../scripts/live/webhook-events-probe.mjs):

- A timer that starts while another runs raises `TIMER_STOPPED` and `NEW_TIMER_STARTED`. The first timer ends at the
  time of the request, also when the new one starts earlier. A `PUT` that gives a running timer an end raises
  `TIMER_STOPPED`, not `TIME_ENTRY_UPDATED`.
- A member's rate raises `PROJECT_UPDATED` and the rate event. A project update that changes a rate raises both for
  each changed rate, and `PROJECT_UPDATED` once more. An update with the same project rate again raises only
  `PROJECT_UPDATED`. Not measured: a repeated rate of a member, and the rate of a task.
- `modifiedEntity` of a rate event is the membership for `PROJECT_MEMBER` and the whole project for `PROJECT`.
- A project deletion raises `TASK_DELETED` for each of its tasks, and nothing for its entries. A deletion or rename
  of a tag, task or project raises no event for the entries that use it.
- The invoiced mark of an entry, a new invoice item and the deletion of an invoice raise no event.

Only Clockify's page can split an entry or undo a deletion. A person made
[these changes](../spec/evidence/webhook-log/page.json) on 2026-12-22:

| Change on the page | Events in order |
| --- | --- |
| Split a finished entry or a break | `TIME_ENTRY_UPDATED` (old ID, new end), `TIME_ENTRY_SPLIT` (old ID), `NEW_TIME_ENTRY` (new ID, the rest) |
| Split a running timer | `TIME_ENTRY_UPDATED` (old ID, now with an end), `NEW_TIME_ENTRY` (new ID, still running, `end` null), `TIME_ENTRY_SPLIT` (old ID) |
| Undo the deletion of an entry | `TIME_ENTRY_RESTORED`, `NEW_TIME_ENTRY` (both old ID) |
| Undo the deletion of an expense | `EXPENSE_RESTORED` (old ID) |

The last two events of a split came 2 to 19 ms apart, so do not rely on their order. The split of a timer raises no
`TIMER_STOPPED` and no `NEW_TIMER_STARTED`. For an add-on:

- `NEW_TIME_ENTRY` with `TIME_ENTRY_UPDATED` covers both parts of a split, and an entry that is back after an undo.
  `TIME_ENTRY_SPLIT` alone never tells of the second part.
- `NEW_TIME_ENTRY` can name an entry that still runs, and an ID that the add-on already knows.
- Only `EXPENSE_RESTORED` tells that an expense is back.

### Headers and secrets

- A delivery carries the webhook's secret in `Clockify-Signature`: a shared secret to compare, not a signature of the
  body. `Clockify-Webhook-Event-Type` names the event, and the body is the record itself, without an envelope. Seen
  with a webhook made in the web app.
- Add-on calls in the developer environment on 2026-12-17 sent these headers (only names and value forms were kept;
  transport headers are left out):
  - The `NEW_TIME_ENTRY`, `TIME_ENTRY_UPDATED` and `TIME_ENTRY_DELETED` webhooks: `action-url`
    (`https://developer.clockify.me/tracker`), `clockify-signature`, `clockify-webhook-event-type`, `content-type`
    (`application/json`), `idempotency-key` (48 characters, neither a UUID nor lowercase hex), `traceparent` (W3C
    form), `user-agent` (`Vert.x-WebClient/4.5.28`).
  - The `installed` and `deleted` lifecycle calls: `content-type`, `traceparent`, `user-agent`,
    `x-addon-lifecycle-token`, no `clockify-signature`. The deletion call's agent was
    `Apache-HttpClient/5.6.2 (Java/21.0.13.1)`.
  - No call sent `clockify-webhook-signature`.
- The app's "Send test" button delivers a made-up record under the webhook's own event name, signed like any other.
- Create, get and list return the secret. Keep it out of logs.
- `name` is required when an API key creates the webhook, and optional for an add-on.
- Node drops one trailing dot of an IPv4 host, not two. `assertSafeWebhookUrl` drops all of them, so `127.0.0.1..`
  does not get past it.

### Redelivery

- A delivery that is not accepted is sent again. [Measured](../spec/evidence/recordings/webhook-redelivery.json) on
  2026-12-19 in the developer workspace: 500, 429, 404 and no answer are all redelivered; a 4xx does not stop it.
- Clockify waits about 8 seconds for an answer (the log shows `statusCode` 0). A sweep that runs about once a minute
  sends redeliveries: the second attempt came 18 to 61 seconds after the first, the third 11 minutes and the fourth
  31 minutes after the one before (52 events over 42 minutes, claim `delivery.redelivery`).
- [Clockify's help page](https://clockify.me/help/administration/api-webhook-settings) (read 2026-12-24) names four
  retries: 12 seconds after the failure, 10 minutes later, 30 minutes later and 72 hours later. The first three fit the
  measured gaps. The fourth is documented, not measured (claim `delivery.redelivery-window`).
- So an event whose first four attempts all fail, in an outage of more than about 40 minutes, comes again only three days
  later. New events still arrive. After such an outage read the missed deliveries yourself: `undeliveredWebhookEvents` or
  `clk115 webhooks recover`, once with `FAILED` and once with `RETRYING`, within the seven days that the log keeps. To
  drop repeats, remember a delivery for more than 73 hours.
- After many failures Clockify stops a webhook. Then `disabledReasons` has `DELIVERY_FAILURES` and `deliveryEnabled` is
  false, while `enabled` stays true ([recording](../spec/evidence/recordings/webhook-redelivery.json)). The number of
  failures, and how to switch the webhook on again, are not documented.
- Each attempt has a new `Idempotency-Key`, so the header identifies the attempt, not the event. Deduplicate on the
  record and the event type.
- The log has one row per event, with the sent body, and keeps seven days. `undeliveredWebhookEvents` lists
  the rows with the status `FAILED`. Those that Clockify still redelivers are `RETRYING`: pass `status: "RETRYING"`.

## Routes that do not work

These answer 404 or 405, so the SDK has no method for them.

| Route | Instead |
| --- | --- |
| Archive a project or client | `projectUpdate`, `clientUpdate` with `archived: true` |
| Get one time-off request | `findTimeOffRequest` |
| Get one holiday | `findHoliday` |
| Get one custom field | `findCustomField` |
| Get one user group or its users | `findUserGroup`, `listGroupMembers` |
| Create or change a single scheduling assignment | `scheduling.createRecurring`, `scheduling.updateRecurring` |
| Update a workspace or its settings | the web app |
