# Connecting an MCP host

For local stdio, install the MCP package so that the host can run `clockify115-mcp`, and give **that child process** `CLOCKIFY_API_KEY` and `CLOCKIFY_WORKSPACE_ID`. For remote HTTP, use a trusted HTTPS endpoint that ends in `/mcp`. In the examples, replace `WORKSPACE` with the 24-hex workspace ID. Keep the API key in a header; only the host that sends the request needs it.

| Host | Local stdio | Remote API-key HTTP | Tool loading and limits | Evidence |
|---|---|---|---|---|
| Claude Code | Local binary | Configured Authorization header | Tool search by default; four always-load hints | tested in this repository |
| Claude Desktop | MCPB extension | Custom connector with request headers | Bundle lists 30 tools up front; model loading is host-controlled | vendor-documented, not tested here |
| Claude API MCP connector | Remote only | Bearer field plus workspace in URL | MCP toolset, optional deferred loading | vendor-documented, not tested here |
| Codex CLI | Command in TOML | Environment-backed HTTP headers | Discovers the list; model exposure depends on client configuration | tested in this repository |
| Cursor | Command in mcp.json | Headers in mcp.json | Dynamic discovery of tool descriptions | vendor-documented, not tested here |
| VS Code | Command in mcp.json | HTTP server with headers | Enabled tools, on-demand groups; 128 tools per request | vendor-documented, not tested here |
| Gemini CLI | Command in settings.json | httpUrl with headers | Discovers into the tool registry; names over 63 characters truncated | vendor-documented, not tested here |
| ChatGPT connectors | Remote only | Cannot present a custom API key | Workspace approval freezes tools and inputs | not supported |
| OpenAI Responses API | Remote only | MCP tool with headers | Imports the list up front; can filter or defer | vendor-documented, not tested here |

The server lists 25 tools by default (lean), whatever the host does for discovery. `CLOCKIFY_MCP_TOOLS=full` lists 167 tools, and `lean,group:reports` adds the five report tools. In lean mode, call `clockify_tools_search` and call the returned tool through `clockify_tools_read` or `clockify_tools_write`. Each "Tested here" note covers only the steps that it names.

## Limit what the assistant may do

A host rule matches the name of the tool that the host calls. The hidden tools all run through `clockify_tools_read` and `clockify_tools_write`, in full mode too. So a rule that blocks `clockify_projects_delete` does not stop the assistant from deleting a project through `clockify_tools_write`. The `confirm_token` does not stop it either, because the assistant holds the token. Only a host that can [ask you](#deletes-ask-you-in-a-host-that-can) does.

- **No deletes.** On the lean list, block `clockify_tools_write` and `clockify_demo_cleanup`. No other listed tool deletes. The workflow tools still log and correct time. They also still create invoices, expenses, time-off requests, assignments and webhooks: block these tools by name if you do not want that.
- **More tools.** List a group, for example `lean,group:approvals`, and block its unwanted tools by name. Keep `clockify_tools_write` blocked.
- **No writes.** Set [`CLOCKIFY_MCP_READ_ONLY=true`](../mcp/README.md#read-only-mode).

Do not approve `clockify_tools_write` permanently ("don't ask again"). That approval covers every hidden write, also deletes and role changes. In Claude Code, the two rules go into `permissions.deny` of `settings.json`. `clockify` is the name that you gave the server. [Claude Code permissions](https://code.claude.com/docs/en/permissions)

```json
{ "permissions": { "deny": ["mcp__clockify__clockify_tools_write", "mcp__clockify__clockify_demo_cleanup"] } }
```

## Deletes ask you, in a host that can

Before a delete, a role change, an invitation or another privileged write, the server asks the person through the host: it shows the stored preview and one field to confirm. The server reads the name of each record for the question and shows it beside the ID: for several entries their number, days and people, and the first five. When a name could not be read, the question says so. A scheduled assignment and an approval request have only the ID. Then say no, and ask the assistant what it is. The write is sent only after a yes. After a no, or a closed question, nothing is sent and the token is used up. This is MCP form elicitation, so it works when the host declares it. Claude Code and VS Code do.

- **Other hosts.** The `confirm_token` alone confirms, and the host's own permission prompt is the only control. The same holds for a client of an earlier protocol than 2026-07-28 over HTTP, because stateless HTTP cannot ask it.
- **Runs without a person.** Set `CLOCKIFY_MCP_UNATTENDED=true`. Otherwise nobody answers the question, and no delete goes through.

[Claude Code elicitation](https://code.claude.com/docs/en/mcp#respond-to-mcp-elicitation-requests) · [VS Code MCP support](https://code.visualstudio.com/api/extension-guides/ai/mcp)

## Claude Code

Local registration: `claude mcp add --transport stdio clockify -- clockify115-mcp`. The single quotes in the remote command let Claude expand the environment reference. A 401 or 403 at connection time shows as a connection failure. By default the host limits upfront descriptions and instructions to 4,096 characters, and descriptions that search loads to 16,384. With tool search, status, search and both executors stay available through their always-load hints. The host writes a text result over 50,000 characters to a file and gives the model only its path. For the entry list, the detailed report and the read executor, the server raises this limit to 100,000 (`anthropic/maxResultSizeChars`): use pages of about 100 entries, or of 50 for a detailed report with many custom fields. [Claude Code configuration and tool search](https://code.claude.com/docs/en/mcp)

```sh
claude mcp add --transport http clockify 'https://mcp.example.com/mcp?workspace_id=WORKSPACE' --header 'Authorization: Bearer ${CLOCKIFY_API_KEY}'
```

Tested here: Claude Code 2.1.332 registered the compiled stdio entry and `claude mcp get clockify-docs` reported **Connected** with credentials blank. The same host connected to the compiled HTTP service with the Bearer header and workspace query above, and a loopback upstream received the temporary key. These checks cover both handshakes.

## Claude Desktop

In Settings → Desktop app → Extensions → Advanced settings, select **Install Extension…**, choose the `.mcpb` of the release and enter the API key and workspace ID. The bundle requests `lean,group:reports`. For a remote custom connector, enter the HTTPS endpoint and set the request headers `X-Api-Key: <key>` and `X-Clockify-Workspace-Id: <workspace>`. A header that an organization shares gives each user the access of that key; for per-user grants, use the OAuth deployment. [Desktop extensions](https://support.claude.com/en/articles/10949351-getting-started-with-local-mcp-servers-on-claude-desktop) · [Remote connector request headers](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp)

## Claude API MCP connector

Configure a server in `mcp_servers` with `type: "url"`, `name: "clockify"`, `url: "https://mcp.example.com/mcp?workspace_id=WORKSPACE"` and `authorization_token` set to the key when you build the request. The connector sends `Authorization: Bearer <key>`. Include its `mcp_toolset` in `tools`; `defer_loading` turns on tool search. [Claude API MCP connector](https://platform.claude.com/docs/en/agents-and-tools/mcp-connector)

## Codex CLI

Put one of these in the client configuration. The CLI can limit the enabled tools. Which schemas a Codex model receives on its first turn is not measured. [Codex MCP configuration](https://developers.openai.com/codex/mcp/)

```toml
[mcp_servers.clockify]
command = "clockify115-mcp"
env_vars = ["CLOCKIFY_API_KEY", "CLOCKIFY_WORKSPACE_ID"]
```

```toml
[mcp_servers.clockify]
url = "https://mcp.example.com/mcp"
env_http_headers = { "X-Api-Key" = "CLOCKIFY_API_KEY", "X-Clockify-Workspace-Id" = "CLOCKIFY_WORKSPACE_ID" }
```

Tested here: Codex CLI 0.169.0 parsed both entries with `codex mcp get clockify`. It reported the stdio command and the HTTP transport with both environment-header mappings. This check covers configuration only.

## Cursor

Under `mcpServers.clockify` in `mcp.json`, use `{"command":"clockify115-mcp","env":{"CLOCKIFY_API_KEY":"${env:CLOCKIFY_API_KEY}","CLOCKIFY_WORKSPACE_ID":"${env:CLOCKIFY_WORKSPACE_ID}"}}` locally. For HTTP use `{"url":"https://mcp.example.com/mcp?workspace_id=WORKSPACE","headers":{"Authorization":"Bearer ${env:CLOCKIFY_API_KEY}"}}`. Cursor looks up tool descriptions when it needs them. [Cursor MCP configuration](https://cursor.com/docs/mcp) · [Dynamic context discovery](https://cursor.com/blog/dynamic-context-discovery)

## VS Code

In `.vscode/mcp.json`, configure `servers.clockify` as `{"type":"stdio","command":"clockify115-mcp","env":{"CLOCKIFY_API_KEY":"${input:clockify-key}","CLOCKIFY_WORKSPACE_ID":"${env:CLOCKIFY_WORKSPACE_ID}"}}`. For remote use `{"type":"http","url":"https://mcp.example.com/mcp?workspace_id=WORKSPACE","headers":{"Authorization":"Bearer ${input:clockify-key}"}}`. At the top level set `"inputs":[{"id":"clockify-key","type":"promptString","description":"Clockify API key","password":true}]`. The lean list leaves room for other tools under the limit of 128. VS Code can group tools for discovery on demand. [MCP configuration](https://code.visualstudio.com/docs/agents/reference/mcp-configuration) · [Agent tool limits](https://code.visualstudio.com/docs/agents/run/tools)

## Gemini CLI

Under `mcpServers.clockify` in `settings.json`, use `{"command":"clockify115-mcp","env":{"CLOCKIFY_API_KEY":"$CLOCKIFY_API_KEY","CLOCKIFY_WORKSPACE_ID":"$CLOCKIFY_WORKSPACE_ID"}}`. For HTTP use `{"httpUrl":"https://mcp.example.com/mcp?workspace_id=WORKSPACE","headers":{"Authorization":"Bearer <key>"}}` and supply the key from your private configuration process. Gemini registers the tools on connection and truncates names over 63 characters. [Gemini MCP configuration](https://geminicli.com/docs/tools/mcp-server/)

## ChatGPT connectors

Custom connectors cannot send a Clockify API key. Use the [OAuth service](mcp-remote-operations.md#optional-oauth-with-postgresql) and provision a principal. After the workspace approves the connector, an admin reviews and publishes each change of the tool snapshot. [ChatGPT developer mode and MCP connectors](https://help.openai.com/en/articles/12584461-developer-mode-and-full-mcp-connectors-in-chatgpt-beta)

## OpenAI Responses API

Include an MCP tool with `type: "mcp"`, `server_label: "clockify"`, `server_url: "https://mcp.example.com/mcp"` and `headers: {"X-Api-Key": key, "X-Clockify-Workspace-Id": workspaceId}`, on each request. The API returns an `mcp_list_tools` item. Limit the imported tools with `allowed_tools`, or use `tool_search` with `defer_loading: true` on a supported model. [Remote MCP tools](https://developers.openai.com/api/docs/guides/tools-connectors-mcp)

## Reports App

Claude Desktop, Cursor, VS Code and ChatGPT document MCP Apps rendering; ChatGPT needs the OAuth deployment. List the report tools with `lean,group:reports` and call one from a client with Apps support. A text-only host, or a call through the read executor, gets the report page in the normal text and structured result; the server then does not fetch the dashboard data. A client that speaks an earlier protocol than 2026-07-28 over HTTP gets the dashboard of a detailed, attendance or expense report only when the call gives `page` and `pageSize: 50`. [MCP Apps support](https://blog.modelcontextprotocol.io/posts/2026-01-26-mcp-apps/) · [Cursor Apps support](https://cursor.com/docs/mcp) · [Reports App interop test](../mcp/tests/reports-app-ext-apps-interop.test.ts)
