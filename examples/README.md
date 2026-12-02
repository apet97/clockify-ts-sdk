# Examples

Runnable, copy-paste examples for all three surfaces of this repo. Pick your surface:

- **SDK** (`clockify-sdk-ts-115`) — runnable TypeScript scripts in
  [`wrapper/examples/`](../wrapper/examples/README.md).
- **CLI** (`@apet97/clockify-cli-115`) — runnable shell scripts in
  [`cli/examples/`](../cli/examples/) (status, log time, list projects,
  daily timesheet, JSON export, mock run).
- **MCP** (`@apet97/clockify-mcp-115`) — agent tool-call recipes plus
  `claude-desktop.json`, a compact `agent-mode.md`, and `workflow-transcripts/`
  in [`mcp/examples/`](../mcp/examples/README.md).

All examples are safe to read offline and never contain secrets. Live runs use a
**sacrificial** sandbox workspace only (set `CLOCKIFY_API_KEY` +
`CLOCKIFY_WORKSPACE_ID`). The SDK examples `quickstart.ts`, `first-health-check.ts`,
`list-all-projects.ts` and `bulk-archive.ts` accept `CLOCKIFY_BASE_URL` for a mock server.

New here? Start with
[`wrapper/examples/quickstart.ts`](https://github.com/apet97/clockify-ts-sdk/blob/main/wrapper/examples/quickstart.ts)
— the [quickstart receipt](../docs/quickstart-receipt.md)'s three steps (local
diagnostics, client construction, a health probe) as one runnable script. It is
mock-safe: point `CLOCKIFY_BASE_URL` at a mock or sandbox endpoint to run it
with no live Clockify account. `make examples-run` proves it (and every other
mock-safe example) against a real mock server on every `perfect-full` run.

## Job → surface map

SDK scripts are in `wrapper/examples/`. [`docs/recipes.md`](../docs/recipes.md) walks through
webhooks, exports, bulk imports and agent setup step by step.

| Job | SDK | CLI | MCP | Safety |
|---|---|---|---|---|
| **First run**: diagnose the setup | `quickstart.ts`, `first-health-check.ts` | `clk115 doctor`, `make repo-doctor` | `clockify://mcp/doctor` | No network for diagnostics. |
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

The CLI and MCP use the SDK's `clockify-sdk-ts-115/resolve` and
`clockify-sdk-ts-115/dates` helpers. Use `clk115 start --project "Acme"` to
resolve a project by name. For an expense, pass `--date "2026-06-10"`.
For a relative report range, use `clk115 reports summary --from yesterday --to today`. See
`wrapper/examples/auth.ts` for the client setup every example shares.

## Adding an example

An SDK script imports `clockify-sdk-ts-115`, never a local source path, and is listed in
`wrapper/examples/README.md` (`make examples-contract`). Use placeholders, never secrets or
customer data. Say whether it runs against a mock, reads live, or writes live and cleans up.
`make examples-run` runs the mock-safe ones that `scripts/run-mock-examples.mjs` lists and
checks their output.
