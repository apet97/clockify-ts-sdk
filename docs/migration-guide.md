# Migration Guide

This project intentionally uses package names with `115` suffixes for trademark distance from Clockify.

## CLI 8.0.0 and MCP 9.0.0

Install either with SDK `^7.0.0`. SDK 7.0.1 is a patch release.

| Before | After |
|---|---|
| `import { globalFlags, resolveFlags } from "@apet97/clockify-cli-115"` | Both are gone from the package root, with no replacement. The command still takes the same 11 global flags. |
| `MissingCredentialsError` from `@apet97/clockify-mcp-115/client` has a `missing` array | The property is gone. The error message still names each missing variable. |

## SDK 7.0.0

Install SDK 7.0.0 together with CLI 7.0.0 or MCP 8.0.0.

| If your SDK 6 code… | In SDK 7… |
|---|---|
| Uses `CLOCKIFY_SIGNATURE_HEADER` | Its value and literal type are `"Clockify-Signature"`, the header Clockify sends. `Clockify-Signature-Token` is still accepted. |
| Names the event `TIME_ENTRY_BATCH_DELETED` | Remove it. Clockify does not offer the event. |
| Writes to `CLOCKIFY_WEBHOOK_EVENT_NAMES` | It is a readonly list. |
| Reads `expectedToken` as a string | It is `string \| readonly string[]`, for a rotation. |
| Treats a request timeout as unclassified | `classifyClockifyError` returns `connection_error`. |

## CLI 7.0.0

Install with SDK `^7.0.0`. For scripts upgrading from CLI 6.0.0:

| Before | After |
|---|---|
| A bad region, a subdomain without a region, or a region with a base URL exits 1 | Exits 2, like every invalid value. |
| `CLOCKIFY_REGION=eu` keeps the rc file's subdomain | A base URL or region from a flag or variable replaces the whole route of the rc file. |
| `tags update` and the other replacing updates send a record whose read lacks a field | Refused before anything is sent. |
| A request timeout has the code `error` | `connection_error`. |

## MCP 8.0.0

Install with SDK `^7.0.0`. For hosts upgrading from MCP 7.0.0:

| Before | After |
|---|---|
| `clockify_time_off_policies_update` refuses every policy | `hasExpiration` is a required argument. |
| An update sent from an incomplete record resets the missing fields | The tool refuses it. `clockify_invoices_update` needs `taxPercent` when an item would lose or gain a tax. |
| Exact operations refuse an integer above 32 bits | The argument is sent and Clockify refuses it. |
| A request timeout has the code `error` | `connection_error`. |

## SDK 6.0.0

Upgrade SDK 5.x callers and rebuild TypeScript consumers against the new declarations.
If an integration must retain the former behavior while migrating, pin SDK 5.2.0
and the matching consumer versions listed below. These corrections have no legacy switch.

| If your SDK 5 code… | In SDK 6… |
|---|---|
| Wraps a raw DELETE/PUT response in `ClockifyApiError` | Pass it as `rawResponse` so `classifyWriteOutcome` can detect an earlier ambiguous retry. Reconcile before replaying. |
| Handles an ISO date in `Retry-After` | Both schedulers use the time remaining until that date, subject to the configured delay cap. |
| Generates report periods for years 0000–0099 | Use the corrected bounds in the literal UTC year. |
| Reads credential query parameters from SDK debug logs | Those values appear as `REDACTED`. |
| Uses the archive-then-delete receipt | A fetched `archived: true` skips the PUT and returns `archived: false` (this call performed only the deletion). |
| Collects a list whose terminal page repeats the preceding page | Catch `RepeatedPageError` from `clockify-sdk-ts-115/iter` and inspect `page` and `itemCount`. The duplicate page is excluded from both yields and page callbacks. |
| Runs the bulk archive example with `CLOCKIFY_BASE_URL` | Reads and writes use that destination. |
| Retries a write on `toOperationErrorReceipt(...).retryable` | Pass `{ write: true }` as the fourth argument and check `replaySafe`. Read back when it is `false`. |
| Adds up `listExpensesFiltered` results | Catch `RepeatedPageError` from `clockify-sdk-ts-115/iter`. A repeated page ends the scan without returning rows. |
| Treats `readiness: "ready_for_health"` as independent of `routing` | Follow `next` when `checks.effectiveRegularRoute.source` is `unavailable`. Readiness is then `configuration_incomplete`. |
| Reads `user` whenever `health().ok` is true | Check `userState`. A 2xx that names no user is `unavailable`. |
| Supplies a transport that may answer after an abort or timeout | Expect the late response's body to be cancelled. The call still rejects first, with the same reason. |
| Opts in to `jsonDecoding: "strict"` | Expect parsed JSON or `ClockifyResponseDecodeError` whatever the media type, including for an empty or interrupted body. A 204 resolves to `undefined`. |
| Parses relative or malformed URLs out of spans or debug logs | Credentials in relative URLs appear as `REDACTED`. An unparseable URL appears as `[invalid URL]`. |
| Relies on a date or a malformed number in `X-RateLimit-Reset` being skipped or read as a prefix | A date is honored like epoch seconds. A number followed by other text is ignored and the normal backoff applies. |
| Passes `logging` to see requests | Use `hooks`, or `debug` during development. `logging` receives no request events. |
| Sends `resolveServiceBaseUrl` results to `client.fetch()` | Only the regular service's origin is accepted. Call `client.reports` on `global` and `subdomain` profiles. |
| Inspects `error.cause` on a wrapped redirect | Catch `error instanceof RedirectNotAllowedError` directly and inspect `error.status` and `error.location`. Treat the redirect as terminal. |
| Passes strings, null or arbitrary units to money helpers | Validate a finite number and pass `"major"` or `"minor"`. `toMinor(1.005, "major")` now returns 101 and `toMinor(-2.5, "minor")` returns −3. Audit persisted amounts before recomputing them. |
| Uses `resolveRelativeDay(now, { date: "2026-06-01/2026-06-30" })` to pick a day | Pass the intended day explicitly. Reject fractional offsets and impossible times or UTC offsets. Both day and instant resolvers can return `undefined` on malformed input. |
| Assumes an `ok` composition means every best-effort create failed cleanly or succeeded | Inspect `warnings` for `possibly_committed` even on success. Read back before retry or cleanup. A final 4xx after an ambiguous write attempt can still mean the write landed. |
| Calls `ws.projects.create()` or indexes a now-optional request field | Supply `ws.projects.create({ name })` and use `NonNullable<Body["changeFields"]>[number]` when extracting an element type. |

Error handlers in **all three packages** should update their dispatch tables:

| Response | Previous code | Current code and recovery |
|---|---|---|
| 401/403 with exact message `Wrong subscription plan`, or 403/501 with rates disabled | `auth_or_permission` | `feature_unavailable`. Check the plan or enable rates. |
| 400/501 for Original time view, Breaks or an off-plan export type, or 400 with body code 4000, 4033 or 40999 | `invalid_request` | `feature_unavailable`. Omit the option, enable the feature or free quota. |
| Force-timer 403/4030 or locked-period 403 | `auth_or_permission` | `manual_time_tracking_disabled` or `entry_locked`. Start a timer or choose an unlocked period. |
| 400 deleting an active time-off policy or expense category | `invalid_request` | `active_resource_delete_blocked`. Archive first. |

## CLI 6.0.0

Install with SDK `^6.0.0`. For scripts upgrading from CLI 5.0.4:

| Before | After |
|---|---|
| Treat `entries list --to YYYY-MM-DD` as ending at 23:59:59 | A calendar date now includes its final second by sending next midnight. An explicit RFC3339 instant is still passed through and excluded. |
| Treat exit 1 as bad input | Handle exit 2 for local validation and usage errors. Reserve 1 for runtime, credential and API failures. |
| `clk115 --output table --select id projects list` | For IDs run `clk115 --select id projects list`. For the old table, drop `--select`. Both `--select` and `--compact` imply JSON and conflict with explicit table output. |
| Process terminal escapes in table fields or parse human-readable errors | Use `--output json` or `--output ndjson` for machine values. Table fields, errors and warnings strip control sequences. Machine error envelopes may include `status` and `serverCode`. Apply the SDK error-code mappings above. |
| `clk115 --json expenses list` for expense rows | Keep that command for the array, even on a partial scan. Read stderr for a continuation. To obtain metadata run `clk115 --json expenses list --with-meta` and read `items` and `meta`. In NDJSON the switch appends a final metadata line. |
| Expect `clk115 status` or `clk115 stop` to fail when only admins see all entries | Keep the commands. They now query the signed-in user's in-progress entry. |
| Replay a mutation on a transient error code | Check `retryable` and `replaySafe`. Read back on `dispatched_unknown`, `partially_applied` or `applied_render_failed`. A failed prerequisite read is `before_dispatch` for the write. A definitive HTTP rejection is `dispatched_rejected`. |
| Correct raw API output flags and replay after exit 2 | A binary response discovered after dispatch exits 1 with its HTTP status, including successful writes. An explicitly binary-only Accept header conflicting with the output flags exits 2 before dispatch. |
| Share a doctor receipt containing the configured URL, or use its readiness to check routing | Diagnostic URLs hide credentials, queries, fragments and malformed values. Invalid labels and base URLs yield `configuration_incomplete`. |
| Expect missing credentials to take precedence over an output flag conflict | An explicit table plus `--compact` or `--select` exits 2 even with no credentials. |
| Treat `scheduling create --publish` as publishing one assignment | Inspect `publishScope.userId`, `start` and `end`. Publication covers all drafts for that user in the window. The change list identifies only the created assignment. |
| Sum `expenses list` rows using `amount` | Sum known `totalMinor` values in the same currency. A missing total gives `null` and `amountSource: "unavailable"`. The legacy numeric field can fall back to a unit amount, quantity or zero. |
| Infer absence or uniqueness from an unfinished name search | Check `lookupState` on failure. A capped search requires a direct ID even with one match. Two distinct exact matches establish ambiguity immediately. |
| Interpret every configured status response as a timer lookup | Check `timerState` for `idle`, `timer_running` or `unavailable`. A missing user ID leaves the command at exit 0 and reports the skipped lookup in `runningEntry`. `timerStateReason` says why a state is unavailable, including a lookup response the CLI does not recognize. |
| Read an assignment ID from every `scheduling create` receipt | Handle exit 1. A response that identifies no assignment publishes nothing and has `replaySafe: false`. Run the listed command before creating again. |
| Attribute `completedStage: "archived"` to the delete command | Check `archiveAction`. `already_archived` means an earlier change archived the client or project. |
| Dispatch on the error of a raw call whose failure body was interrupted | The error now carries the HTTP status, its code and, with `--all`, the page. A refused write is `dispatched_rejected`. |
| Send an expense `--amount` above 9007199254740991 | It exits 2 before any request. |
| Sum `invoices list` rows using `amount` | Sum known `totalMinor` values in the same currency. A missing amount gives `null` and `amountSource: "unavailable"`. |
| Sum an `expenses list` that Clockify answered with a repeated page | Handle exit 1. No rows are printed. |

Restore the older CLI validation and exit semantics by pinning CLI 5.0.4 with SDK 5.2.0.

## MCP 7.0.0

Install with SDK `^6.0.0`. Hosts upgrading from MCP 6.0.1 can cache the initial
25-tool listing. Call a listed workflow directly. For hidden tools, call
`clockify_tools_search` and pass `{tool, arguments}` to its `entryPoint`
(`clockify_tools_read` or `clockify_tools_write`). Put `dry_run` and
`confirm_token` inside the target arguments.

| Before | After or compatibility setting |
|---|---|
| Retry every rejected confirmation with a fresh preview | Inspect `error.confirmation` on `invalid_request`. Renew an expired preview, verify the intended call on a scope mismatch, and read back first for an unavailable token because a write may already have applied. |
| Infer exact-list continuation from row count | Use `meta.lastPageHeader` when present. Both true and false are authoritative header values. |
| Interpret every exact null result the same way | Inspect `meta.bodyKind`. Only an empty 200 on the user-capacity operation carries the no-capacity interpretation. |
| A lookup question could rank a matching write first | Read questions rank matching reads first. One that also names a write shows that write within the default three results. Direct tool, operation ID, route, and affirmative write lookups keep their precedence. |
| Call hidden tool names from a delegated receipt or pagination snippet | Follow the returned tool and arguments on the same surface. Listed targets retain direct names and hidden targets use the read or write executor. |
| Read upstream headers to time an MCP retry | Use `recovery.retryAfterSeconds` when present. An ambiguous write still requires verification. |
| Change local server credentials after an HTTP status failure | Check the request key and workspace access for API-key HTTP, or the service-linked credential and grant for OAuth. |
| Treat a response-processing error as an unknown write outcome | If `error.stage` is `applied_render_failed`, Clockify acknowledged the exact write with `error.status`. Read back the record before repeating it. |
| Read a webhook signing token through an exact tool | Exact webhook results replace `authToken` with the sentinel the curated tools use. Delivery logs are returned as the API sends them. |
| Treat scheduling create-and-publish as applying only to the new assignment | Inspect `publishScope` in the preview and receipt. All drafts for that user in the window are covered. |
| Retry a category deletion from its DELETE error alone | Check `changed.updated` for an acknowledged archive and read the category before another delete. |
| Infer approval or payment pagination from page length | Read `meta.hasMore` and, when supplied, `meta.lastPageHeader` on collection pages. |
| Treat a successful empty payment result as proof of zero payments | Check `meta.bodyKind`. Only `array` denotes an observed list. Other values are `empty_body`, `json_null` and `unexpected`. |
| Treat an unresolved identity as an idle timer | Timer reads fail for an empty user ID. A later identity lookup can recover. |
| Consume a repeated final page from a full collection scan | Handle the repeated-page error. The collector refuses duplicate pages even when the second page is terminal. |
| Treat an empty review issue list as a clean review | Compare `meta.review.totalIssues` with `returnedIssues` and `rowLimit` before interpreting a limited list. |
| Use demo cleanup to plan ordinary deletions or a time review for domain lookups | Use the discovery steps for unrelated domains. Only explicit demo cleanup goals select the demo cleanup workflow. |
| Treat every review total as complete | Read `meta.review.scan`. Narrow the window when it is `page_limit`. A drained scan reports `complete`. |
| Use the expense category chart across currencies | The Reports App displays category bars only with one known currency. Rows and per-currency totals remain available. |
| Resolve names before creating a fresh work package | With `upsert:false`, supplied names go directly to creation. Supplied ID references are retained. |
| Create a client-only work package | Supply `project` or `project_id` before any package lookup or write. |
| Require the current identity to read another user's holidays | A supplied user ID is used directly. Only `me` needs a self lookup. |
| Attribute a unique new payment ID regardless of its contents | Read `data.paymentId` only when the new row also matches the sent payment. An uncertain ID is null with `payment_id_unrecovered`. Equal-valued concurrent rows remain indistinguishable. |
| Switch a running timer to a backdated start | The old timer stops at the supplied start. A start before the running timer is refused before writing. For a future start the old timer stops now. An explicit start requires a successful running-timer lookup. |
| Correct the only visible entry using just replacement fields | Supply `entry_id`, `exact_description`, `description_contains`, `start_after` or `start_before`. A selector-free correction returns `invalid_request` before a read. |
| Interpret expense totals in the write input's major units | Read `meta.totalUnit` for numeric expense totals. Its value is `minor`. |
| Infer a review's window from its returned entries | Read the account-wall-clock bounds `meta.review.start` and `end`. Its `source` is `utc_default`, `date`, `week_start` or `range`. |
| Treat the entries-list end as inclusive | Time-entry lists start inclusively and end exclusively at whole-second precision in the account's wall clock. |
| Match `error` for an audit-log or weekly-report date range the server refuses locally | Those refusals are `invalid_request`. No request was sent. |
| Assume the implicit correction search ends at the server's UTC clock | Omitting `start_before` includes entries already started through UTC+14. Pass the bound to select an exact window. |
| Direct calls to every domain tool with no selector | Set `CLOCKIFY_MCP_TOOLS=full` for the old direct catalog. Use `lean,group:reports` for the desktop preset. The deprecated `CLOCKIFY_MCP_DISCOVERY=1` now selects static lean discovery. The category alias and request header only add groups. |
| Default OAuth HTTP deployment in `deploy/mcp-remote/` | For the same issuer, grants and shared confirmations, set `CLOCKIFY_MCP_AUTH_MODE=oauth` and use `deploy/mcp-remote/oauth/compose.yaml` with the existing project name, database volume and secrets. The new default accepts a per-request API key and workspace. Admission verifies only the key via `GET /user`. Clockify authorizes workspace access on each data call. |
| Wait for a list-changed notification from stateless HTTP | List once per selection. HTTP advertises `listChanged: false` and refuses subscriptions. Search returns schemas without changing the list. |
| Embedders call Zod methods on `registeredToolsFor(server)` handles | Use `schema["~standard"].validate(value)` on the Standard Schema wrapper. |
| Auto-approve membership replacement or role revocation by previous risk | Review `clockify_projects_memberships_update` and `clockify_users_revoke_role` as destructive, with `destructiveHint:true`. Both require preview and confirmation. |
| Assume a successful `clockify_create_work_package` has no uncertain writes | Inspect successful receipts for `possibly_committed` warnings and read back before retrying. |
| Route tool failures solely by HTTP status | Apply the SDK error-code mappings above and accept optional `error.status` and `error.serverCode`. |
| Depend on the workspace-wide timer read in status, timer stop, stop work or switch work | Keep the same tool names. All four now use the caller's self-scoped in-progress read under restricted visibility. |

For older embedder behavior pin MCP 6.0.1 and SDK 5.2.0. See the
[remote operations guide](./mcp-remote-operations.md) for upgrade and rollback details.

## Package names

| Old or generic expectation | Current package |
|---|---|
| `clockify-sdk-ts` | `clockify-sdk-ts-115` |
| `clockify` CLI | `@apet97/clockify-cli-115`, binaries `clockify115` and `clk115` |
| Clockify MCP server | `@apet97/clockify-mcp-115`; version `8.0.0` provides `clockify115-mcp`, `clockify115-mcp-http`, and `clockify115-mcp-admin` |

## Version alignment

The coordinated package set is SDK `7.0.0`, CLI `7.0.0`, and MCP `8.0.0`. All three require Node.js `>=22.13.0`. Install SDK `^7.0.0` alongside either consumer.

### Migrating to SDK 5.2.0, CLI 5.0.4, and MCP 6.0.1

SDK 5.2.0 adds `parseWeeklyDateTime` and `isExactWeeklyRange` to the root and
`clockify-sdk-ts-115/dates` exports. They are additive and have no breaking
call-site changes. CLI 5.0.4 and MCP 6.0.1 use those validators for exact
seven-calendar-day weekly report windows. Date-only bounds are promoted to
valid full-second report timestamps; explicit bounds use the reports host's
`YYYY-MM-DDTHH:MM:SS[.fffffffff][Z]` grammar (with `T` or `t`). Install SDK
5.2.0 or newer before either consumer.

### Migrating to MCP 6.0.0

MCP 6.0.0 uses MCP `2026-07-28` through the v2
`@modelcontextprotocol/server` and `@modelcontextprotocol/node` packages while
retaining legacy client support through the SDK's dual-era handlers.

Code that imports `buildServer` must update its type expectations. The function
now returns the v2 `McpServer` from `@modelcontextprotocol/server`, not the v1
server type. Local stdio client configuration does not change: continue to run
`clockify115-mcp` with `CLOCKIFY_API_KEY` and `CLOCKIFY_WORKSPACE_ID`.

Version 6.0.0 also adds the `./http` export, `clockify115-mcp-http`,
`clockify115-mcp-admin`, and the
`ui://clockify115/reports-dashboard` MCP App resource. Remote mode requires
OAuth and PostgreSQL provisioning and never uses the local Clockify credential
variables as a fallback. Follow the [MCP README](../mcp/README.md) and
[remote operations guide](./mcp-remote-operations.md) before operating those
self-hosted paths. The package does not provision a hosted service.

The release's exact `make published-surface-diff` result for the prior MCP 6.0.0
release reported no SDK value-export, CLI leaf-command, or MCP tool-name additions or
removals: the SDK package at 5.1.1 and CLI package at 5.0.3 were allowed
patches, while MCP 6.0.0 was an allowed major retaining all 163 tool names.
That checker does not model TypeScript return types, package exports, or
binaries. The MCP major was therefore required by the `buildServer` v1-to-v2
return-type change; the `./http` export and two binaries were additive package
surfaces outside the checker's modeled inventory.

### Upgrading to SDK 5.0.0

Two type-level breaking changes. Runtime behaviour is unchanged, but existing
consumer code can fail to compile.

**`StartTimerTimeEntriesRequest` now requires `body`.** The old flattened arm
declared no `body` at all, so the union type-checked a bulk edit that sent
nothing. The type is now an alias of `StartTimerTimeEntriesRequestBodyEnvelope`.
Code that compiled without `body` was the silent no-op this release fixes —
add the `body` the request always needed.

**29 generated interfaces gained `[key: string]: unknown`.** These are the
schemas that declare `additionalProperties: true` alongside their properties.
The index signature widens `keyof`, disables excess-property checking on
object literals annotated with those types, and makes them assignable to
`Record<string, unknown>`. If you relied on `keyof` narrowing or on the
compiler rejecting extra keys for those types, add your own explicit checks.

### Upgrading to SDK 4.0.0

Two changes. Both remove a promise the API never kept.

**`currencyCode` is gone from the client request bodies.** Clockify ignores it
on create and on update; only `currencyId` sets a client's currency, and only on
update. Delete the field — there is nothing to replace it with, because the
currency survives a replacing `PUT` that omits it. It is unchanged on the
response types, which do return it.

```typescript
// Before: accepted, type-checked, and silently ignored by Clockify.
await client.clients.update({
    workspaceId,
    clientId,
    body: { name: "Acme", currencyCode: "USD" },
});

// After: drop it. The currency is unchanged either way.
await client.clients.update({ workspaceId, clientId, body: { name: "Acme" } });
```

The same schema fix adds `ccEmails` and `currencyId` to the update body. If you
build client replacement bodies yourself, carry `ccEmails` across — the update
is a replacing `PUT`, so omitting it clears the stored list. This is a fix, not
a break: before 4.0.0 the field could not be sent at all, so every client update
destroyed it.

```typescript
const current = await client.clients.get({ workspaceId, clientId });
await client.clients.update({
    workspaceId,
    clientId,
    body: {
        name: current.name,
        ...(current.ccEmails != null ? { ccEmails: current.ccEmails } : {}),
        note: "updated",
    },
});
```

**`ClockifyApiError.message` no longer embeds the response body.** It is now
`"<ErrorName>\nStatus code: <n>"`. Clockify echoes submitted values back in its
error text, so `log(err.message)` could put request data in your logs. The body
was always on `err.body`; the new `clockifyErrorDetail` combines the message with
Clockify's upstream explanation when you want it.

```typescript
import { clockifyErrorDetail, getErrorCode } from "clockify-sdk-ts-115/errors";

catch (err) {
    // Shown to the caller that submitted the values — full detail.
    console.error(clockifyErrorDetail(err));
    // Written to shared logs — body-free.
    logger.warn({ code: getErrorCode(err), message: (err as Error).message });
}
```

If you classify errors by matching text, read `clockifyErrorDetail(err)` rather
than `err.message`: the tokens worth matching ("required", "invalid", "not
found") only ever came from the body. `classifyClockifyError` and `getErrorCode`
already read the body directly and are unaffected.

### Upgrading to SDK 3.0.0

Two changes, both corrections to contracts that were wrong.

**`getErrorCode` now returns Clockify's codes.** Clockify sends the error
body's `code` field as a JSON number — `{"message":"...","code":501}` — and the
accessor required a string, so it returned `undefined` for every real Clockify
error. It now converts a finite number to its string form; the return type is
unchanged (`string | undefined`).

This changes behavior for any caller that treated `undefined` as "no code":

```typescript
// Before 3.0.0 this branch was unreachable. It works now.
if (getErrorCode(err) === "501") return existing;

// If you relied on the old always-undefined result, this is the break:
if (getErrorCode(err) === undefined) fallback(); // no longer always true
```

The codes you will see are `501` validation, `1000` missing or duplicated auth
header, `4003` unknown API key, `4017` invalid add-on token, and `3000`
immutable resource. `classifyClockifyError().serverCode` reads through the same
accessor and is populated again for the same reason.

**The entity-change reads return arrays.** `entityChangesExperimental`'s
`listCreated`, `listUpdated`, and `listDeleted` were typed `string`, `string`,
and a paged object wrapper. Live probing on 2026-08-08 showed all three answer
with a bare JSON array, so all three now return `EntityChangeDocument[]`. No
response ever matched the declared types, so no working caller can break —
but a caller written against the old types will not compile.

```typescript
const created = await client.entityChangesExperimental.listCreated({
    workspaceId,
    type: ["TIME_ENTRY"],
});
for (const change of created) console.log(change.documentCode, change.id);
```

Note `documentCode`. Clockify's own published sample calls the same field
`documentType`; the wire says `documentCode`.

### Upgrading to SDK 2.0.0

Four breaking changes. Three are corrections to contracts that were wrong on
the wire, each proven against a live workspace on 2026-08-07; the fourth drops
a long-deprecated alias.

**`deleteInvoiceItem` takes a number.** `DeleteInvoiceItemsRequest.order` was
typed `string`; the path segment binds to an integer with a minimum of 1.

```ts
- await client.invoiceItems.delete({ workspaceId, invoiceId, order: "2" });
+ await client.invoiceItems.delete({ workspaceId, invoiceId, order: 2 });
```

**`createTimeOffPolicy` requires `approve`.** Omitting the object returns 400
"must not be null" whatever the assignee shape, so the field was never really
optional.

```ts
  await client.timeOffPolicies.create({
      workspaceId,
      name: "Sick leave",
+     approve: { requiresApproval: false },
  });
```

**`Policy` no longer declares `hasExpiration`.** The field is accepted on write
and never echoed back, so reading it off a response was always `undefined`.

**`CLOCKIFY_AMOUNT_UNITS.expense` is gone.** Use `expenseAmount` for
create/update writes (major units) or `expenseTotal` for reads (minor units).

```ts
- toMinor(amount, CLOCKIFY_AMOUNT_UNITS.expense);
+ toMinor(amount, CLOCKIFY_AMOUNT_UNITS.expenseTotal);
```

Three additions need no action: `deleteClient` and `deleteTag` are now typed as
returning the deleted entity, the bare `GET /shared-reports/{id}` returns the
new `SharedReportData` rendered report instead of the list-item shape, and
several operations regained query parameters the API honours — `strict-name-search`
and `excluded-ids` on `listTags`, `archive-projects` and `mark-tasks-as-done`
on `updateClient`, `sharedReportsFilter` on the shared-report list, `types` on
`listApprovalRequests`, `from-entry` and `hydrated` on the user time-entry
write paths.

If you consume the CLI or the TypeScript MCP, their SDK peer range moves to the
matching major. Install the SDK first.

### Upgrading to SDK 1.0.0

Nothing to change. 1.0.0 is the 0.15.1 surface placed under semantic
versioning: the same 99 exported symbols across the same 28 subpaths, all
classified `stable`. No symbol, subpath, export or type was added, removed or
renamed.

If you consume the CLI or the TypeScript MCP, note only that their SDK peer
range moved from `>=0.15.1 <1` to the 1.x major line.

### Upgrading to SDK 0.15.1

Three behavior fixes, no API changes. Nothing to change at a call site, but two
of them change results you may have been compensating for.

**`resolveInstant` now honours the RFC 3339 §5.6 space separator.** A value like
`"2026-06-01 10:30:00"` previously failed the `[Tt]` datetime test and fell
through to the day-edge path, which **discarded the time entirely** — and on the
`end` edge widened the bound to `23:59:59.999`. It is now normalized to `T` and
parsed as a datetime. If you were passing space-separated timestamps and
compensating for the widened window, remove the compensation. Bare dates
(`"2026-06-01"`) are unaffected and still resolve to day edges.

**Composition rollback no longer claims a clean workspace when it isn't.** A
step that returns `created` without an `undo` compensator can never be rolled
back; `runComposition` now records those and emits a `no_undo` rollback warning
on failure, where `leftBehindNote` previously reported nothing left behind.
Callers reading `status.rollbackWarnings` will see entries they did not see
before — that is the point.

**A non-`Error` rejection from a custom `fetch` keeps its payload.**
`composed-fetch` attaches the original value as `cause` instead of flattening it
to `"[object Object]"` on the retry path.

### Upgrading to SDK 0.14.0

Additive for response types; nothing to change at a call site.

**Listing expenses no longer needs a second request.** The rows returned by
`expenses.list` (`getWorkspaceExpenses`) always carried expanded `category` and
`project` objects, a `task`, and a `fileName` — the generated type just could
not express them, so 16 field paths were invisible to typed callers. They are
declared now, and code that worked around the gap by re-fetching
`getExpenseCategories` or `getProjectById` per row can drop that call.

Two things to know when you start reading the new fields:

- `category`, `project`, `task`, `fileId`, `fileName` and `notes` are all
  nullable on the wire but are **not** declared `nullable` (this spec never
  combines `nullable` with `$ref`). Null-check them.
- `task` was `null` on all 2845 rows of the sandbox used to verify this, so its
  `TaskInfoDto` shape comes from the upstream source rather than from an
  observed payload. Treat it as the least certain of the four.

**A single expense is a different shape and did not change.**
`expenses.get` (`getExpenseById`), `createExpense`, and `updateExpense` return
the flat `categoryId` / `projectId` / `taskId` and no expanded objects. Do not
expect `expense.category` from those.

**Time-off balances gained `negativeBalanceUsed`** (`number`), so you can tell
whether a negative balance has actually been drawn down rather than only seeing
the configured limit.

## Import paths

Use the package root for common SDK work:

```typescript
import { createClockifyClient, iterAll, RateLimitError } from "clockify-sdk-ts-115";
```

Use subpaths for narrow imports:

```typescript
import { createClockifyClient } from "clockify-sdk-ts-115/create-client";
import { iterAll } from "clockify-sdk-ts-115/iter";
import { verifyClockifyWebhook } from "clockify-sdk-ts-115/webhooks";
```

## Auth

Prefer `createClockifyClient()` over constructing the generated `ClockifyApiClient` directly. The factory enforces Clockify's exactly-one-token behavior and adds env fallback, request IDs, user-agent headers, hooks, and retry configuration.

```typescript
const client = createClockifyClient({ apiKey: process.env.CLOCKIFY_API_KEY! });
```

## Generated surfaces

Do not edit these by hand:

- `output/ts-sdk/**`
- `wrapper/src/**`

Change the API shape in the corrected spec, then run `make sdk-codegen` to refresh local generated output and sync the wrapper.

## From Fern-generated core to local generated core

Older repo guidance described `spec/fern/**`, `fern check`, `fern generate`,
Docker, and a Fern TypeScript generator image as the required SDK generation
path. That is now historical context only.

Use the repo-owned local generator instead:

```bash
npm ci
make sdk-codegen
make sdk-codegen-drift
make sdk-codegen-test
```

The public package surface is intended to stay stable across the migration:
`ClockifyApiClient`, `createClockifyClient`, `withRawResponse()`, typed status
errors, pagination helpers, webhooks, scoped clients, diagnostics, health, rate
limit helpers, OTel hooks, and the documented subpaths remain the supported
entry points. Code that imported from `wrapper/src/**`, `output/ts-sdk/**`, or
Fern-generated internals should migrate to `clockify-sdk-ts-115` package exports.

## Typed request bodies

Build requests against the generated operation type. For replace-style writes,
construct the body-envelope arm explicitly so required fields stay visible to
TypeScript and untouched values can be carried forward safely:

```typescript
import type { ClockifyApi, ClockifyRequestBody } from "clockify-sdk-ts-115/requests";

const current = await client.clients.get({ workspaceId, clientId });
const body: ClockifyRequestBody<ClockifyApi.UpdateClientsRequest> = {
    name: current.name,
    ...(current.address != null ? { address: current.address } : {}),
    ...(current.currencyCode !== undefined ? { currencyCode: current.currencyCode } : {}),
    ...(current.email != null ? { email: current.email } : {}),
    ...(current.note != null ? { note: current.note } : {}),
    archived: true,
};
const request: ClockifyApi.UpdateClientsRequest = { workspaceId, clientId, body };
await client.clients.update(request);
```

For operations whose flattened form already matches the wire contract, bind it
directly instead:

```typescript
const request: ClockifyApi.TaskCreateRequest = {
    workspaceId,
    projectId,
    name: "Review",
    billable: false,
};
await client.tasks.create(request);
```

Validate open JSON input with an operation-specific strict schema before
building either form. Assign protected workspace, entity, date, pagination, and
filter fields after validated extras so callers cannot override scope.

## CLI behavior

CLI exit codes: 0 means success; 1 means runtime/config/API failure; 2 means command-line usage error.

- `0` means success.
- `1` means runtime/config/API failure.
- `2` means command-line usage error.
- `--json` errors include `ok:false`, `error`, `code`, `recovery`, and `retryable`.

## MCP behavior

Every MCP tool returns the shared envelope in `content[0].text` and `structuredContent`. Every advertised tool has an output schema for that envelope.

## Breaking change review

Replacement first: add the new SDK export, CLI command, MCP tool, package path, or OpenAPI-generated method before removing the old one. Changelog and migration notes must land in the same change as public breakage, and `make release-proof` (breaking-typecheck plus the published-surface diff) is the narrow gate before broader package and final proof gates.

### 1.0 SDK closure

| Removed pre-1.0 name | Replacement | Migration |
|---|---|---|
| `allowInsecureBaseUrl` | `allowNonClockifyHttpsHost` | Rename the SDK factory option or MCP `LoadContextOptions` field. The replacement permits only non-Clockify **HTTPS** hosts; non-loopback cleartext remains rejected. |
| `findOrCreateClient` | `ensureClient` | Rename the import and call; inputs, result, matching, ambiguity, and single-flight behavior are unchanged. |
| `ArchiveThenDeleteResource` | `ArchiveThenDeleteAdapter<TCurrent>` | Replace the loose SDK-resource object with typed `getCurrent`, `archive`, and `delete` callbacks. Pass the adapter under `adapter`, not `resource`. |

```typescript
import {
    archiveThenDeleteProject,
    type ArchiveThenDeleteAdapter,
} from "clockify-sdk-ts-115/ensure";
import type { ClockifyApi } from "clockify-sdk-ts-115/requests";

const adapter: ArchiveThenDeleteAdapter<ClockifyApi.Project> = {
    getCurrent: ({ workspaceId, id }) =>
        client.projects.get({ workspaceId, projectId: id }),
    archive: async ({ workspaceId, id, current }) => {
        await client.projects.update({
            workspaceId,
            projectId: id,
            name: current.name,
            archived: true,
        });
    },
    delete: async ({ workspaceId, id }) => {
        await client.projects.delete({ workspaceId, projectId: id });
    },
};

await archiveThenDeleteProject({ workspaceId, id: projectId, adapter });
```

For clients, use the generated replacement-body envelope and carry all current
editable fields through the archive write. The compile-checked example preserves
empty strings and omits only nullable fields that the update body cannot accept:

```typescript sdk-include=archive-then-delete-client-adapter.ts
import type { createClockifyClient } from "clockify-sdk-ts-115";
import {
    archiveThenDeleteClient,
    type ArchiveThenDeleteAdapter,
} from "clockify-sdk-ts-115/ensure";
import type { ClockifyApi, ClockifyRequestBody } from "clockify-sdk-ts-115/requests";

type ClockifyClient = ReturnType<typeof createClockifyClient>;

export function clientArchiveReplacementBody(
    current: ClockifyApi.Client,
): ClockifyRequestBody<ClockifyApi.UpdateClientsRequest> {
    const body: ClockifyRequestBody<ClockifyApi.UpdateClientsRequest> = {
        name: current.name,
        archived: true,
    };
    for (const key of ["address", "currencyCode", "email", "note"] as const) {
        const value = current[key];
        if (typeof value === "string") body[key] = value;
    }
    return body;
}

export function clientArchiveThenDeleteAdapter(
    client: ClockifyClient,
): ArchiveThenDeleteAdapter<ClockifyApi.Client> {
    return {
        getCurrent: ({ workspaceId, id }) =>
            client.clients.get({ workspaceId, clientId: id }),
        archive: async ({ workspaceId, id, current }) => {
            await client.clients.update({
                workspaceId,
                clientId: id,
                body: clientArchiveReplacementBody(current),
            });
        },
        delete: async ({ workspaceId, id }) => {
            await client.clients.delete({ workspaceId, clientId: id });
        },
    };
}
```

The adapter callback results are deliberate: `getCurrent` returns
`Promise<TCurrent>`, while `archive` and `delete` return `Promise<void>` because
the workflow consumes only ordering and completion. The archive callback sees
`TCurrent & { name: string }` after the runtime name guard.

## Additive in this version (no breakage)

These are new public names, not replacements — existing imports are unchanged, so no code migration is required to keep working:

- SDK `clockify-sdk-ts-115/resolve` gained list/filter name→id resolvers `resolveUserRefs`, `resolveGroupRefs`, `resolveTagRefs`, and `resolveUserFilter`, alongside the existing `resolveEntityRef` / `resolveUserRef` / `matchByName`.
- SDK `clockify-sdk-ts-115/errors` gained `mapAddonTokenRestriction` and `AddonTokenRestrictionError` (a pure catch-site helper that names an add-on-token 401 hitting an out-of-reach endpoint; API-key 401s stay raw).
- This grew the SDK root public surface from 75 to 81 names at that release; use `docs/sdk-public-api.json` for the generated current surface.
- MCP behavior (this wiring added no tools): the holidays, time-off (policy/request/balance), scheduling, `groups add_member`, and `users` grant/revoke-role tools now resolve a name passed where a user/group/project id is expected to a real id before any write, returning a grounded `clarification` receipt with no API call on an ambiguous or unknown name. 24-hex ids pass through unchanged, and read-filter slots stay list-free. List fields also accept a bare string and number fields a numeric string; the model-visible JSON Schema is unchanged.
