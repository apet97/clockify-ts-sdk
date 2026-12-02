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

## Older versions

The `CHANGELOG.md` of each package ([SDK](../wrapper/CHANGELOG.md), [CLI](../cli/CHANGELOG.md),
[MCP](../mcp/CHANGELOG.md)) describes the earlier majors.

## Breaking changes

Replacement first: add the new SDK export, CLI command, MCP tool, package path, or
OpenAPI-generated method before removing the old one. The changelog entry and the migration
note land in the same change as the breakage. `make release-proof` (breaking-typecheck plus
the published-surface diff) is the narrow gate before the broader package gates.
