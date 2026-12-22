# Documentation

Search the [operation behavior reference](https://apet97.github.io/clockify-ts-sdk/behavior/) by SDK method, path or operation ID. Select a role and settings profile to see which requests succeeded, which were refused and where the evidence ends. Each result links to the recorded request.

Start with the guide for the package you use:

- [SDK](../wrapper/README.md): install, authentication, pagination, errors, webhooks.
- [CLI](../cli/README.md): commands, output formats, profiles, batches.
- [MCP server](../mcp/README.md): setup, tools, previews and confirmations.

Then:

| Document | What it answers |
|---|---|
| [`capabilities.md`](./capabilities.md) | Check actions against measured roles, project membership, task state and workspace settings. |
| [`workspace-evidence.md`](./workspace-evidence.md) | Find the exact recorded contexts for an action and understand the coverage limits. |
| [`domain.md`](./domain.md) | Validate IDs, elapsed seconds and monetary units. |
| [`report-query.md`](./report-query.md) | Query and stream reports, then compare earned, cost, profit and rounded totals per currency. |
| [`sync.md`](./sync.md) | Mirror eight collections and repair missed updates. |
| [`changes.md`](./changes.md) | Follow ordered changes, checkpoint a consumer and replay missed updates and removals. |
| [`testkit.md`](./testkit.md) | Emulate a workspace with a virtual clock, configure seeded scenarios and replay recorded requests. |
| [`emulator-agreement.md`](./emulator-agreement.md) | Check per-operation coverage, exact HTTP results and selected response fields across the recordings. |
| [`twin-coverage.md`](./twin-coverage.md) | See which operations the emulator answers with a recording as the proof, for which roles, and which ones are missing. |
| [`plan.md`](./plan.md) | Review a diff and resume a journaled import. |
| [`migration-1.0.md`](./migration-1.0.md) | Every breaking change of the next release (SDK 1.0.0, CLI, testkit) and what to change. |
| [`intents.md`](./intents.md) | Log time, run timers and ensure named records with receipts. |
| [`api-behavior.md`](./api-behavior.md) | What the Clockify API does that its documentation does not say, and the helper that handles it. |
| [`roles-and-permissions.md`](./roles-and-permissions.md) | What a Member, a Project manager and a Team manager can do over the API, and which workspace settings change it. |
| [`cookbook.md`](./cookbook.md) | Short SDK recipes: find or create, resolve names, money, dates, reports, bulk work. |
| [`recipes.md`](./recipes.md) | Larger jobs: webhook receivers, nightly exports, bulk imports, agent setup. |
| [`troubleshooting.md`](./troubleshooting.md) | Every error code, what causes it and what to do. |
| [`error-codes.md`](./error-codes.md) | The error codes in one table. |
| [`openapi-operations.md`](./openapi-operations.md) | All 175 operations of the Clockify API with their method, path and SDK method. |
| [`mcp-host-compatibility.md`](./mcp-host-compatibility.md) | Setting up the MCP server in Claude, Cursor, VS Code, Codex and other hosts. |
| [`mcp-remote-operations.md`](./mcp-remote-operations.md) | Running the MCP server as a shared HTTP service. |
| [`maintainers/twin-and-spec.md`](./maintainers/twin-and-spec.md) | Maintainers: how the twin baseline scores recordings and how `spec:decompose` compares API contracts. |
| [`../examples/README.md`](../examples/README.md) | Each common job as an SDK script, a CLI command and an MCP tool. |
| [`resources/`](../wrapper/docs/resources/) | Every SDK method, one page per resource. |
