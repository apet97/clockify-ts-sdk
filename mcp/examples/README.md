# MCP examples

Each block is a tool name and its arguments, ready to send to `@apet97/clockify115-mcp`.

## Run the server

[`claude-desktop.json`](./claude-desktop.json) is a Claude Desktop configuration. Use the key of a workspace that you can
throw away. For offline runs, set `CLOCKIFY_BASE_URL` to the mock server.

Call `clockify_status` first. To choose a tool, read the `clockify://guide/which-tool` resource.

## Recipes

Check the key, the workspace and the timer:

```jsonc
{ "tool": "clockify_status", "arguments": {} }
```

Log 90 minutes that end now:

```jsonc
{ "tool": "clockify_log_work",
  "arguments": { "duration_seconds": 5400, "description": "Sprint planning", "project": "Acme" } }
```

Invoice a client. A risky write takes two calls: preview it, then send the same arguments with the token.

```jsonc
{ "tool": "clockify_invoice_client_work",
  "arguments": { "client": "Acme", "currency": "USD", "dry_run": true } }
{ "tool": "clockify_invoice_client_work",
  "arguments": { "client": "Acme", "currency": "USD", "confirm_token": "<token from the preview>" } }
```

Create demo objects, then delete them by their prefix. The delete takes a preview and a token:

```jsonc
{ "tool": "clockify_demo_seed", "arguments": {} }
{ "tool": "clockify_demo_cleanup", "arguments": { "dry_run": true } }
{ "tool": "clockify_demo_cleanup", "arguments": { "confirm_token": "<token from the preview>" } }
```

For the result fields and error codes, see [Result Envelope](../README.md#result-envelope). For the SDK and CLI forms of
these jobs, see [`../../examples/README.md`](../../examples/README.md).
