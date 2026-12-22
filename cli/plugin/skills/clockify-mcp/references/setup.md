# Connect the MCP server

```sh
npm install -g @apet97/clockify115-mcp @apet97/clockify115-cli
clk115 auth login
claude mcp add clockify -- clk115 auth exec -- clockify115-mcp
```

`auth exec` gives the key from the OS keychain to the server, so no host configuration holds it. The server also reads
`CLOCKIFY_API_KEY` and `CLOCKIFY_WORKSPACE_ID` from its environment. One server serves one workspace.

If a deployment must not change anything, set `CLOCKIFY_MCP_READ_ONLY=true`. The server then has no write tools and
refuses a call to one.
