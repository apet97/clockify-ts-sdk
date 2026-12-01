# Examples Matrix

Examples are a product surface, not a dumping ground. This matrix ties the SDK
starter scripts, CLI command examples, MCP workflow examples, mock/live safety,
and receipt expectations to the same user jobs described in the product surface
and workflow cookbook.

## Rules

- SDK examples must import `clockify-sdk-ts-115`, never local source paths.
- CLI examples must use `clk115` or `clockify115` commands documented in `cli/README.md`.
- MCP examples must use documented workflow tools from `mcp/README.md` and preserve `structuredContent` receipts.
- Any live write example must name the sandbox-only boundary and cleanup or rollback expectation.
- Any high-risk MCP write example must start with `dry_run:true` and execute only with the returned `confirm_token`.
- Any retry or idempotency example must say that non-idempotent creates are not auto-retried by default.

## Coverage matrix

`make examples-contract` checks that every SDK example imports the public package
and stays catalogued; shell examples must pass `bash -n`.

For runtime proof (not just shape), `make examples-run` (part of
`make contract-gates`; it builds the SDK and spawns real child processes, so it
is not part of `perfect-fast`) executes every example on the mock-safe allowlist
(`scripts/run-mock-examples.mjs`) against a real mock Clockify server and
asserts each one's documented output, so an example regression is caught
before a reader hits it.

| User job | SDK example or path | CLI example or path | MCP example or path | Safety boundary |
|---|---|---|---|---|
| First-run confidence (quickstart) | `wrapper/examples/quickstart.ts` | `clk115 doctor` | `clockify://mcp/doctor` resource | No network required for diagnostics; the health probe is mock-safe via `CLOCKIFY_BASE_URL`. |
| Authenticate and construct a client | `wrapper/examples/auth.ts` | `clk115 status` | `clockify_status` | Use environment variables; never commit tokens. |
| Paginate lists | `wrapper/examples/paginate-all.ts`, `wrapper/examples/paginated-list-basic.ts` | `clk115 projects list --json` | list domain tools such as `clockify_projects_list` | Read-only; safe for mock or sandbox. |
| Log and clean up time | `wrapper/examples/log-time-entry.ts` | `clk115 log`, then `clk115 entries delete <id>` | `clockify_log_work`, `clockify_review_day`, `clockify_fix_entry` | Live write requires sandbox and returned IDs. |
| Create or reuse work package objects | `wrapper/examples/create-project.ts` | `clk115 clients create`, `clk115 projects create`, `clk115 tags create` | `clockify_create_work_package` | Prefer reuse receipts and explicit IDs. |
| Business/admin write preview | SDK resource clients plus `withResponse()` | `clk115 invoices create`, `clk115 scheduling create`, `clk115 webhooks create` | `clockify_invoice_client_work`, `clockify_schedule_work`, `clockify_setup_webhook` | MCP uses `dry_run:true` plus `confirm_token`; CLI remains explicit and non-interactive. |
| Retry and idempotency | `wrapper/examples/retry-custom.ts`, `wrapper/examples/idempotency.ts`, `wrapper/examples/pass-idempotency-key.ts` | retry at caller shell level only after checking receipts | MCP recovery hints instead of blind retries | Non-idempotent creates are not auto-retried by default. |
| Observability and support | `wrapper/examples/structured-logging.ts`, `wrapper/examples/middleware-datadog.ts` | `--json` receipts and exit codes | `structuredContent`, `changed`, `warnings`, `next`, `recovery` | Preserve request IDs and stable error codes. |
| Webhook handling | `wrapper/examples/webhook-express.ts`, `wrapper/examples/verify-webhook.ts` | `clk115 webhooks list/create/delete/listen/trigger/recover` | `clockify_setup_webhook` | Never expose webhook secrets; use sanitized payloads. |
| Find and call any operation | `wrapper/examples/operation-catalog.ts` | `clk115 operations list/show/call` | `clockify_operation_guide` | Read the schema and the effect first; a write is never repeated without a read-back. |
| Change one field safely | `wrapper/examples/safe-update.ts` | `clk115 projects update <id>` | `clockify_projects_update` | An incomplete read sends nothing. |
| Import and export in bulk | `wrapper/examples/bulk-import.ts`, `wrapper/examples/nightly-export.ts` | `clk115 batch`, `clk115 reports detailed --output csv` | `clockify_reports_detailed` | Every row is checked before the first request; an unknown outcome stops the batch. |
| Demo and cleanup | SDK clients with timestamped slugs | normal create/list/delete commands in sandbox | `clockify_demo_seed`, `clockify_demo_cleanup` | Cleanup receipt and leftover count are proof. |

## Mock versus live

- Mock examples should use `CLOCKIFY_BASE_URL` or SDK `environment` override and synthetic IDs.
- Live read examples may run with `CLOCKIFY_API_KEY` and `CLOCKIFY_WORKSPACE_ID` in a sandbox workspace.
- Live write examples must create timestamped or prefixed records and delete or archive them in the same flow.
- Customer workspaces are never acceptable for demo, cleanup, mutation, or proof examples.

## Promotion checklist

Before adding a new example:

1. Add it to `wrapper/examples/README.md` when it is an SDK script.
2. Add or update the row in this matrix when the user job is cross-surface.
3. Make sure snippets use placeholders, not committed secrets or real customer data.
4. Decide whether the example is mock-only, live read-only, live write+cleanup, or docs-only.
5. Update the supporting contract if the example changes CLI/MCP command names, receipt fields, or safety boundaries.
