# Documentation

The [operation behavior reference](https://apet97.github.io/clockify-ts-sdk/behavior/) shows, for each SDK method, path or operation ID, which requests succeeded or were refused for a role and settings profile, with the recorded request.

Start with the guide of your package:

- [SDK](../wrapper/README.md): install, authentication, pagination, errors, webhooks.
- [CLI](../cli/README.md): commands, output formats, profiles, batches.
- [MCP server](../mcp/README.md): setup, tools, previews and confirmations.

Then:

| Document | Subject |
|---|---|
| [`capabilities.md`](./capabilities.md) | Actions by role, project membership, task state and workspace settings |
| [`workspace-evidence.md`](./workspace-evidence.md) | The recorded contexts of an action and the coverage limits |
| [`api-behavior.md`](./api-behavior.md) | What the Clockify API does that its documentation does not say, and the helper for it |
| [`roles-and-permissions.md`](./roles-and-permissions.md) | What Members, Project managers and Team managers can do over the API |
| [`behavior-model.md`](./behavior-model.md) | Read a claim of the behavior model and its evidence |
| [`intents.md`](./intents.md) | Log time, run timers and ensure named records |
| [`plan.md`](./plan.md) | Review a diff and resume a journaled import |
| [`domain.md`](./domain.md) | Validate IDs, seconds and money |
| [`report-query.md`](./report-query.md) | Query, stream and reconcile reports |
| [`sync.md`](./sync.md) | Mirror eight collections and repair missed updates |
| [`changes.md`](./changes.md) | Follow ordered changes with a resumable cursor |
| [`cookbook.md`](./cookbook.md) | Short SDK recipes |
| [`recipes.md`](./recipes.md) | Larger jobs: webhooks, nightly exports, bulk imports, agent setup |
| [`testkit.md`](./testkit.md) | The offline Clockify with a virtual clock, seeded scenarios and replay |
| [`emulator-agreement.md`](./emulator-agreement.md) | How well the emulator agrees with the recordings |
| [`twin-coverage.md`](./twin-coverage.md) | Which operations and roles the emulator answers with a recording as proof |
| [`troubleshooting.md`](./troubleshooting.md) | The meaning and recovery of each error code |
| [`error-codes.md`](./error-codes.md) | HTTP status, retry hint and surfaces of each code |
| [`openapi-operations.md`](./openapi-operations.md) | All 175 operations with method, path and SDK call |
| [`migration-1.0.md`](./migration-1.0.md) | The breaking changes of SDK 1.0.0, CLI, MCP server and testkit |
| [`mcp-host-compatibility.md`](./mcp-host-compatibility.md) | MCP setup in Claude, Cursor, VS Code, Codex and other hosts |
| [`mcp-remote-operations.md`](./mcp-remote-operations.md) | Run the MCP server as a shared HTTP service |
| [`maintainers/twin-and-spec.md`](./maintainers/twin-and-spec.md) | For maintainers: how to make a recording, the twin baseline and `spec:decompose` |
| [`../examples/README.md`](../examples/README.md) | Each common job as an SDK script, a CLI command and an MCP tool |
| [`resources/`](../wrapper/docs/resources/) | Every SDK method, one page per resource |
