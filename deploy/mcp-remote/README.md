# Self-hosted Clockify MCP

From a release checkout, start the API-key service and check readiness on loopback:

```sh
docker compose -f deploy/mcp-remote/compose.yaml up -d --wait
curl --fail http://127.0.0.1:3000/readyz
```

The default deployment runs one container. Each MCP request carries the client's API key and workspace. Before you expose
the listener, configure the Host allowlist, TLS and a rate limit per IP address.

For settings, probes, shutdown, scaling and rollback, see the [operator guide](../../docs/mcp-remote-operations.md). The
[optional OAuth deployment](oauth/compose.yaml) uses PostgreSQL and an existing issuer.
