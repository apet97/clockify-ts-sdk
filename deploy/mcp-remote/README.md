# Self-hosted Clockify MCP

From a release checkout, start the API-key service and check readiness on loopback.

```sh
docker compose -f deploy/mcp-remote/compose.yaml up -d --wait
curl --fail http://127.0.0.1:3000/readyz
```

The default deployment runs one container. Clients send their own API key and workspace on every MCP request. Before exposing the listener, configure the Host allowlist, TLS and per-IP rate limiting. See the [operator guide](../../docs/mcp-remote-operations.md) for settings, probes, shutdown, scaling and rollback. The [optional OAuth deployment](oauth/compose.yaml) uses PostgreSQL and an existing issuer.
