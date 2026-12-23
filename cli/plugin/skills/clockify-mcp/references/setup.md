# Connect the MCP server

```sh
npm install -g @apet97/clockify115-mcp @apet97/clockify115-cli
clk115 auth login
claude mcp add clockify -- clk115 auth exec -- clockify115-mcp
```

Until 1.0.0 is released, npm has SDK 0.14.0, CLI 0.2.0 and MCP 0.2.0, while this page describes `main`: to install `main`, run `npm ci && make sdk-codegen && npm run build && npm pack -w wrapper -w cli -w mcp` in a checkout of [the repository](https://github.com/apet97/clockify-ts-sdk), then `npm install` the `.tgz` files with `-g`.

`auth exec` gives the key from the OS keychain to the server, so no host configuration holds it. The server also reads
`CLOCKIFY_API_KEY` and `CLOCKIFY_WORKSPACE_ID` from its environment. One server serves one workspace.

If a deployment must not change anything, set `CLOCKIFY_MCP_READ_ONLY=true`. The server then has no write tools and
refuses a call to one.
