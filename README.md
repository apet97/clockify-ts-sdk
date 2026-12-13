# Clockify for TypeScript: SDK, CLI, MCP server and testkit

Use [Clockify](https://clockify.me/) from code, from your terminal, or from an AI agent.

| Package | What you get |
|---|---|
| [`@apet97/clockify115-sdk`](./wrapper/README.md) | TypeScript SDK with all 175 Clockify API operations, typed errors, pagination and webhook verification. |
| [`@apet97/clockify115-cli`](./cli/README.md) | CLI with 84 CLI commands for time tracking, projects, reports, invoices and more. |
| [`@apet97/clockify115-mcp`](./mcp/README.md) | MCP server with 165 MCP tools, so Claude or another agent can work in Clockify. |
| [`@apet97/clockify115-testkit`](./testkit/README.md) | Offline workspace scenarios, a local HTTP server and redacted cassette replay. |

> Unofficial and community-built. Not affiliated with, endorsed by, or sponsored by CAKE.com
> or Clockify. "Clockify" is a trademark of CAKE.com. See [NOTICE.md](./NOTICE.md).

## Your API key and workspace

1. In Clockify, open **Profile settings → API** and generate an API key.
2. Copy your workspace ID from the address bar: `app.clockify.me/workspaces/<workspaceId>/…`.

```sh
export CLOCKIFY_API_KEY=...
export CLOCKIFY_WORKSPACE_ID=...
```

## CLI

```sh
npm install --global @apet97/clockify115-cli
clk115 auth login                              # stores the key in your OS keychain

clk115 status                                  # who you are, the workspace, any running timer
clk115 start "Website redesign" --project "Acme"
clk115 stop
clk115 reports summary --period this_month
clk115 --help                                  # every command
```

Output comes as a table, JSON, NDJSON or CSV. Everything else is in the [CLI guide](./cli/README.md).

## SDK

```sh
npm install @apet97/clockify115-sdk
```

```ts
import { createClockifyClient } from "@apet97/clockify115-sdk";

const clockify = createClockifyClient(); // reads CLOCKIFY_API_KEY
const workspaceId = process.env.CLOCKIFY_WORKSPACE_ID!;

const projects = await clockify.projects.list({ workspaceId, "page-size": 50 });
```

The [SDK guide](./wrapper/README.md) covers authentication, pagination, errors, webhooks and
regions. [`examples/`](./examples/README.md) has runnable scripts, and the
[cookbook](./docs/cookbook.md) has short recipes.

## MCP server for AI agents

```sh
npm install --global @apet97/clockify115-mcp
```

Claude Code:

```sh
claude mcp add clockify -- clockify115-mcp
```

Claude Desktop or any client with an `mcpServers` config:

```json
{
  "mcpServers": {
    "clockify": {
      "command": "clockify115-mcp",
      "env": { "CLOCKIFY_API_KEY": "...", "CLOCKIFY_WORKSPACE_ID": "..." }
    }
  }
}
```

Ask the agent to start with `clockify_status`. Changes that delete or overwrite data show a
preview first and run only after you confirm. Set `CLOCKIFY_MCP_READ_ONLY=true` to allow reads
only. The [MCP guide](./mcp/README.md) covers the Claude Desktop bundle and the other tools, and
the [host guide](./docs/mcp-host-compatibility.md) covers Cursor, VS Code, Codex and others. To
run it as a shared HTTP service, see [remote operations](./docs/mcp-remote-operations.md).

The Claude Code plugin installs the MCP server and the agent skills together:

```
/plugin install clockify115 --marketplace apet97/clockify-ts-sdk
```

## When something goes wrong

- [Troubleshooting](./docs/troubleshooting.md): every error code and what to do about it.
- [What each role can do](./docs/roles-and-permissions.md): what the API answers a Member, a Project manager and a
  Team manager, which settings change it, and what the MCP server does about it.
- [How the Clockify API behaves](./docs/api-behavior.md): what the API does that its own
  documentation does not say.
- [Issues](https://github.com/apet97/clockify-ts-sdk/issues): report a bug or ask for a feature.

## License

MIT
