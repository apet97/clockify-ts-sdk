# Examples

| Surface | Examples |
|---|---|
| SDK (`@apet97/clockify115-sdk`) | TypeScript scripts in [`wrapper/examples/`](../wrapper/examples/README.md). Start with [`quickstart.ts`](https://github.com/apet97/clockify-ts-sdk/blob/main/wrapper/examples/quickstart.ts): local diagnostics, client construction and a health probe. |
| CLI (`@apet97/clockify115-cli`) | Shell scripts in [`cli/examples/`](../cli/examples/): status, log time, list projects, daily timesheet, JSON export, mock run. |
| MCP (`@apet97/clockify115-mcp`) | Tool-call recipes and `claude-desktop.json` in [`mcp/examples/`](../mcp/examples/README.md). |

No example holds a secret. For a live run, set `CLOCKIFY_API_KEY` and `CLOCKIFY_WORKSPACE_ID` of a **sacrificial**
workspace. `quickstart.ts`, `first-health-check.ts`, `list-all-projects.ts` and `bulk-archive.ts` also take
`CLOCKIFY_BASE_URL` for a mock server, so they run without a live Clockify account.

## Offline workspace examples

These scripts use local fixtures and redacted recordings, and need no API key. From a clean checkout, run these commands
at the repository root first (Node 22.13 or later):

```sh
npm ci
make sdk-codegen
npm run build -w wrapper
npm run build -w testkit
```

| Command | What it shows |
|---|---|
| `node examples/capabilities.mjs` | Counts the known actions of the owner and a member in a redacted workspace. It sends no request. A plain lookup accepts the data center that the workspace returns. One known role can establish a restriction without a settings read. |
| `node examples/lock-schedules.mjs` | Checks six recorded lock cutoffs in the local testkit: it counts the requests of refused writes and logs one minute at each cutoff. It also runs with the installed SDK and testkit. |
| `node examples/entry-fields.mjs` | Counts local refusals and timer warnings, and checks for four roles that an explicit false checkbox survives a separate read. |
| `node examples/intents.mjs` | Measures a two-hour shift across a DST change and counts project creates offline. |
| `node examples/plan.mjs` | Opens a saved plan again and counts skipped, remaining and total creates. |
| `node examples/testkit.mjs` | Counts seeded records and replays a request after the server closes. |
| [`node examples/twin.mjs`](./twin.mjs) | Points the SDK quickstart at the twin, the testkit's in-memory emulator: it lists projects and creates an entry. |
| [`node examples/serve.mjs`](./serve.mjs) | Serves the twin over HTTP on this machine and prints the variables with which `clk115` and `clockify115-mcp` use it. |
| [`node examples/emulator.mjs`](./emulator.mjs) | Delivers a tag event to the SDK's local webhook receiver, checks a delayed read and a required description, all in one process. The last check waits for the upper bound of the first recorded tag sample: a conservative POST-to-GET bound that includes pacing and network time. The first captured GET already found the new tag. |
| `node examples/sync.mjs` | Keeps a SQLite copy of the tags: it counts the writes of a repeated webhook and repairs a deletion that no webhook reported. |
| [`node examples/changes.mjs`](./changes.mjs) | Checkpoints a tag count, restarts in the middle of a change log and recovers a missed removal. One SQL statement moves the count and the consumer's checkpoint together, and every event moves the checkpoint, also events of other collections. The create hint arrives three times: once, as a retry for the unchanged tag, and as a late copy after the rename, when the API returns the new name. The first replay stops after the create. The tag is then deleted while the consumer is offline, so no webhook reports it. |
| [`node examples/emulator-changes.mjs`](./emulator-changes.mjs) | Delivers a local tag webhook, reconciles a rename and a deletion, and replays the events from SQLite, all in memory. `NEW_TAG` covers the creation, and a scan finds each later change. Each scan uses most of the Trial request budget, so the example moves the virtual clock between phases and dispatches the create hint at once. |
| `node examples/report-query.mjs` | Replays three pages and compares all three report types with five recorded entries. No keys, no network. The cassette has synthetic IDs. The global totals repeat on each page, so only the rows are added up. |
| `node examples/report-measures.mjs` | Compares earned, cost, profit and rounded totals with the recorded entries, by replay only. In a separate project, give the checkout's `spec/evidence/cassettes/elevation` directory as the first argument. The same two entries, one of them a nonbillable hour, serve all three measures. The original time discrepancy stays visible when EARNED agrees with the entries. Each measure is compared per currency, because the raw `totalAmount` can span several. When a rounded report differs from the entries, an unrounded control is read. |
| `node examples/domain.mjs` | Checks a local work receipt and a fractional USD quote with checked IDs and elapsed seconds. The price of USD 12.34 per hour is illustrative. You choose when to round. |

## Job → surface map

SDK scripts are in `wrapper/examples/`. For webhooks, exports, bulk imports and agent setup step by step, see
[`docs/recipes.md`](../docs/recipes.md).

| Job | SDK | CLI | MCP | Safety |
|---|---|---|---|---|
| **First run**: diagnose the setup | `quickstart.ts`, `first-health-check.ts` | `clk115 doctor` | `clockify://mcp/doctor` | No network for diagnostics. |
| **Credentials**: confirm key and workspace | `auth.ts` | `clk115 status` | `clockify_status` | Keys come from the environment or the keychain. |
| **Pagination**: walk every page | `paginate-all.ts`, `paginated-list-basic.ts` | `clk115 projects list --json` (one page), `clk115 api GET … --all` (all pages) | `clockify_*` list tools | Read-only. |
| **Time**: start, stop, switch, log, review, fix | `log-time-entry.ts`, `start-stop-timer.ts` | `clk115 start`, `stop`, `log`, `entries list`, `entries delete <id>` | `clockify_start_work`, `clockify_stop_work`, `clockify_switch_work`, `clockify_log_work`, `clockify_review_day`, `clockify_review_week`, `clockify_fix_entry` | Change and delete by the returned id. |
| **Everybody's time entries** | `nightly-export.ts` | `clk115 reports detailed` | `clockify_reports_detailed` | An entry list holds one person. This report holds everybody whose time the key may see. |
| **Who has a timer running** | `client.timeEntries.listInProgress({ workspaceId })` | `clk115 operations call timeEntries.listInProgress` | `clockify_api_time_entries_list_in_progress` | Everybody whose time the key may see. A role that may not see everybody's time gets a 403. |
| **Work package**: client, project, task and tags | `create-project.ts` | `clk115 clients create`, `projects create`, `tags create` | `clockify_create_work_package` | Existing objects are reused and named in the receipt. |
| **Business and admin**: invoices, expenses, time off, scheduling | `invoice-client.ts`, `generate-report.ts` | `clk115 invoices create`, `expenses list`, `timeoff submit`, `scheduling create`, `audit-log search` | `clockify_invoice_client_work`, `clockify_record_expense`, `clockify_request_time_off`, `clockify_schedule_work` | MCP needs `dry_run:true`, then the returned `confirm_token`. The CLI does not ask before these. |
| **Webhooks**: receive and verify | `webhook-express.ts`, `verify-webhook.ts` | `clk115 webhooks list/create/delete/listen/trigger/recover` | `clockify_setup_webhook` | Never print a signing secret. |
| **Any operation**: find it and call it | `operation-catalog.ts` | `clk115 operations list/show/call` | `clockify_operation_guide` | Read the schema and the effect first. |
| **Safe update**: change one field | `safe-update.ts` | `clk115 projects update <id>` | `clockify_projects_update` | An incomplete read sends nothing. |
| **Bulk**: import and export | `bulk-import.ts`, `nightly-export.ts` | `clk115 batch`, `clk115 reports detailed --output csv` | `clockify_reports_detailed` | Every row is checked before the first request. An unknown outcome stops the batch. |
| **Retries, and a second run without duplicates** | `retry-custom.ts`; `bulk-import.ts` reads the existing entries and skips them | check the receipt, then retry in the shell | recovery hints | Creates are never retried on their own. Clockify ignores `Idempotency-Key`. |
| **Observability** | `structured-logging.ts`, `middleware-datadog.ts` | `--output ndjson`, exit codes | `structuredContent`, `changed`, `warnings`, `next`, `recovery` | Keep the request id and the stable error code. |
| **Errors** | `typed-errors.ts`, `handle-rate-limit.ts`, `handle-abort.ts` | `--json` errors with `code`, `recovery` and `retryable` | error envelopes with `error.code` and `recovery` | Use the recovery hint before you try anything else. |
| **Demo**: seed, then clean up | `bulk-archive.ts` | create and delete commands | `clockify_demo_seed`, `clockify_demo_cleanup` | Sandbox only. The cleanup receipt is the proof. |

## Automation and shared helpers

- `bulk-archive.ts --apply --fail-on-error` exits nonzero if an archive fails.
- The CLI and the MCP server use `@apet97/clockify115-sdk/resolve` and `@apet97/clockify115-sdk/dates`. So
  `clk115 start --project "Acme"` resolves a project by name, and `clk115 reports summary --from yesterday --to today`
  takes relative dates. An expense takes a date such as `--date "2026-06-10"`.
- [`wrapper/examples/auth.ts`](../wrapper/examples/auth.ts) has the client setup that every SDK example uses.
