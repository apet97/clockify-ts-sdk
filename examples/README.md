# Examples

Runnable, copy-paste examples for all three surfaces of this repo, organized by
the cross-surface jobs in [`docs/examples-matrix.md`](../docs/examples-matrix.md).
Pick your surface:

- **SDK** (`clockify-sdk-ts-115`) — 24 runnable TypeScript scripts in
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

| Job | SDK script | CLI | MCP tool |
|---|---|---|---|
| **auth-status** — confirm credentials + workspace | `wrapper/examples/auth.ts` | `clk115 status` | `clockify_status` |
| **pagination** — walk every page | `wrapper/examples/paginate-all.ts`, `paginated-list-basic.ts` | `clk115 projects list --json` (one page); `clk115 api GET … --all` (all pages) | `clockify_*` list tools |
| **time-entry** — log finished work | `wrapper/examples/log-time-entry.ts` | `clk115 log` | `clockify_log_work` |
| **business-admin** — invoice a client | — | `clk115 invoices create` | `clockify_invoice_client_work` (`dry_run:true` first) |
| **retry-idempotency** — safe retries | `wrapper/examples/retry-custom.ts`, `idempotency.ts` | — | non-idempotent creates are not auto-retried |
| **observability** — structured logging | `wrapper/examples/structured-logging.ts`, `middleware-datadog.ts` | `--output ndjson` | `structuredContent` envelopes |
| **demo-cleanup** — seed then clean up | `wrapper/examples/bulk-archive.ts` | — | `clockify_demo_seed` → `clockify_demo_cleanup` |

For automation, run `bulk-archive.ts --apply --fail-on-error` to return a nonzero
exit status if any archive fails.

## Shared helpers (any surface)

The CLI and MCP use the SDK's `clockify-sdk-ts-115/resolve` and
`clockify-sdk-ts-115/dates` helpers. Use `clk115 start --project "Acme"` to
resolve a project by name. For an expense, pass `--date "2026-06-10"`.
For a relative report range, use `clk115 reports summary --from yesterday --to today`. See
`wrapper/examples/auth.ts` for the client setup every example shares.
