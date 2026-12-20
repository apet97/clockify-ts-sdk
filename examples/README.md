# Examples

Runnable, copy-paste examples for all three surfaces of this repo. Pick your surface:

- **SDK** (`@apet97/clockify115-sdk`) — runnable TypeScript scripts in
  [`wrapper/examples/`](../wrapper/examples/README.md).
- **CLI** (`@apet97/clockify115-cli`) — runnable shell scripts in
  [`cli/examples/`](../cli/examples/) (status, log time, list projects,
  daily timesheet, JSON export, mock run).
- **MCP** (`@apet97/clockify115-mcp`) — agent tool-call recipes plus
  `claude-desktop.json`, a compact `agent-mode.md`, and `workflow-transcripts/`
  in [`mcp/examples/`](../mcp/examples/README.md).

All examples are safe to read offline and never contain secrets. Live runs use a
**sacrificial** sandbox workspace only (set `CLOCKIFY_API_KEY` +
`CLOCKIFY_WORKSPACE_ID`). The SDK examples `quickstart.ts`, `first-health-check.ts`,
`list-all-projects.ts` and `bulk-archive.ts` accept `CLOCKIFY_BASE_URL` for a mock server.

New here? Start with
[`wrapper/examples/quickstart.ts`](https://github.com/apet97/clockify-ts-sdk/blob/main/wrapper/examples/quickstart.ts)
— three steps (local diagnostics, client construction, a health probe) as one
runnable script. Point `CLOCKIFY_BASE_URL` at a mock endpoint to run it
with no live Clockify account.

## Offline workspace examples

From a clean checkout, prepare the SDK and Testkit at the repository root.

```sh
npm ci
make sdk-codegen
npm run build -w wrapper
npm run build -w testkit
```

The following examples use local fixtures and redacted recordings. They need no API key.

Run `node examples/capabilities.mjs` to count observed actions for the owner and a member offline. It reads a redacted workspace and sends no requests. A plain lookup accepts the data center the workspace returns. A single known role can establish a restriction without a settings read.

Run `node examples/lock-schedules.mjs` to check six recorded cutoffs in the local testkit. It counts requests for refused writes and logs one minute at each cutoff. It also runs with the SDK and testkit installed instead of built.

Run `node examples/entry-fields.mjs` to count local refusals and timer warnings, then check that an explicit false checkbox survives a separate read for four roles.

Run `node examples/intents.mjs` after building to measure a two-hour shift across a DST change and count project creates offline.

Run `node examples/plan.mjs` after building to reopen a saved plan and count skipped, remaining and total creates.

Run `node examples/testkit.mjs` after building to count seeded records and replay a request after closing the server.

Run [`node examples/twin.mjs`](./twin.mjs) to point the SDK quickstart at the twin, the testkit's in-memory emulator: it lists projects and creates an entry with no key.

Run [`node examples/emulator.mjs`](./emulator.mjs) to deliver a tag event to the SDK’s local webhook receiver, check a delayed read and exercise a required description. Everything runs in the current process. The last check waits for the upper bound of the first recorded tag sample. That bound is a conservative POST-to-GET receipt bound that includes pacing and network time. The captured first GET already found the new tag.

Run `node examples/sync.mjs` after building to measure duplicate webhook writes and repair a missed deletion in SQLite. It deletes the tag without a delivery to simulate a missing webhook.

Run [`node examples/changes.mjs`](./changes.mjs) to checkpoint a tag count, restart midway through a change log and recover a missed removal. One SQL statement advances the tag count and the consumer's checkpoint together. Every event advances the checkpoint, including events for other collections. The create hint arrives three times: once, again as a retry for the unchanged tag, and once more as a late copy after the rename, when the API already returns the new name. The first replay stops after the create and leaves the rename in the log. The tag is then deleted while the consumer is offline, so no webhook reports it.

Run [`node examples/emulator-changes.mjs`](./emulator-changes.mjs) with the SDK and testkit built to deliver a local tag webhook, reconcile a rename and deletion, and replay the events from SQLite. It needs Node 22.13 or later, and all requests stay in memory. `NEW_TAG` covers the creation, and a scan finds each later change. Each scan uses most of the Trial request budget, so the example advances the virtual clock between phases and dispatches the create hint immediately.

Run `node examples/report-query.mjs` after building to replay three pages and compare all three report types against five recorded entries. The replay transport holds no keys and makes no network calls. The cassette uses synthetic IDs. The global totals repeat on each page, so the example adds up only the individual rows.

Run `node examples/report-measures.mjs` to compare earned, cost, profit and rounded totals with the recorded entries. It uses replay only. In a separate project, pass the checkout's `spec/evidence/cassettes/elevation` directory as the first argument. The recordings use synthetic IDs. The same two recorded entries, one of them a nonbillable hour, serve all three measures. The original time discrepancy stays visible even when EARNED agrees with the entries. The example compares each measure within its currency, because the raw `totalAmount` can span several currencies. When a rounded report differs from the entries, reconciliation reads an unrounded control.

Run `node examples/domain.mjs` after building to check a local work receipt and a fractional USD quote. It uses checked IDs and elapsed seconds in a local workspace. The quote at USD 12.34 per hour is illustrative. Choose explicitly when to round.

## Job → surface map

SDK scripts are in `wrapper/examples/`. [`docs/recipes.md`](../docs/recipes.md) walks through
webhooks, exports, bulk imports and agent setup step by step.

| Job | SDK | CLI | MCP | Safety |
|---|---|---|---|---|
| **First run**: diagnose the setup | `quickstart.ts`, `first-health-check.ts` | `clk115 doctor` | `clockify://mcp/doctor` | No network for diagnostics. |
| **Credentials**: confirm key and workspace | `auth.ts` | `clk115 status` | `clockify_status` | Keys come from the environment or the keychain. |
| **Pagination**: walk every page | `paginate-all.ts`, `paginated-list-basic.ts` | `clk115 projects list --json` (one page), `clk115 api GET … --all` (all pages) | `clockify_*` list tools | Read-only. |
| **Time**: start, stop, switch, log, review, fix | `log-time-entry.ts`, `start-stop-timer.ts` | `clk115 start`, `stop`, `log`, `entries list`, `entries delete <id>` | `clockify_start_work`, `clockify_stop_work`, `clockify_switch_work`, `clockify_log_work`, `clockify_review_day`, `clockify_review_week`, `clockify_fix_entry` | Change and delete by the returned id. |
| **Work package**: client, project, task and tags | `create-project.ts` | `clk115 clients create`, `projects create`, `tags create` | `clockify_create_work_package` | Existing objects are reused and named in the receipt. |
| **Business and admin**: invoices, expenses, time off, scheduling | `invoice-client.ts`, `generate-report.ts` | `clk115 invoices create`, `expenses list`, `timeoff submit`, `scheduling create`, `audit-log search` | `clockify_invoice_client_work`, `clockify_record_expense`, `clockify_request_time_off`, `clockify_schedule_work` | MCP needs `dry_run:true`, then the returned `confirm_token`. The CLI never asks. |
| **Webhooks**: receive and verify | `webhook-express.ts`, `verify-webhook.ts` | `clk115 webhooks list/create/delete/listen/trigger/recover` | `clockify_setup_webhook` | Never print a signing secret. |
| **Any operation**: find it and call it | `operation-catalog.ts` | `clk115 operations list/show/call` | `clockify_operation_guide` | Read the schema and the effect first. |
| **Safe update**: change one field | `safe-update.ts` | `clk115 projects update <id>` | `clockify_projects_update` | An incomplete read sends nothing. |
| **Bulk**: import and export | `bulk-import.ts`, `nightly-export.ts` | `clk115 batch`, `clk115 reports detailed --output csv` | `clockify_reports_detailed` | Every row is checked before the first request. An unknown outcome stops the batch. |
| **Retries and idempotency** | `retry-custom.ts`, `idempotency.ts`, `pass-idempotency-key.ts` | check the receipt, then retry in the shell | recovery hints | Creates are never retried on their own. |
| **Observability** | `structured-logging.ts`, `middleware-datadog.ts` | `--output ndjson`, exit codes | `structuredContent`, `changed`, `warnings`, `next`, `recovery` | Keep the request id and the stable error code. |
| **Errors** | `typed-errors.ts`, `handle-rate-limit.ts`, `handle-abort.ts` | `--json` errors with `code`, `recovery` and `retryable` | error envelopes with `error.code` and `recovery` | Use the recovery hint before you try anything else. |
| **Demo**: seed, then clean up | `bulk-archive.ts` | create and delete commands | `clockify_demo_seed`, `clockify_demo_cleanup` | Sandbox only. The cleanup receipt is the proof. |

For automation, run `bulk-archive.ts --apply --fail-on-error` to return a nonzero
exit status if any archive fails.

## Shared helpers (any surface)

The CLI and MCP use the SDK's `@apet97/clockify115-sdk/resolve` and
`@apet97/clockify115-sdk/dates` helpers. Use `clk115 start --project "Acme"` to
resolve a project by name. For an expense, pass `--date "2026-06-10"`.
For a relative report range, use `clk115 reports summary --from yesterday --to today`. See
`wrapper/examples/auth.ts` for the client setup every example shares.
