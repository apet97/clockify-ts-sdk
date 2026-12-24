# Clockify MCP remote operations

Two ways to run the MCP server over HTTP:

- [Caller API keys](#deploy-with-caller-api-keys) (default): no database, no server-side key.
- [OAuth with PostgreSQL](#optional-oauth-with-postgresql): per-user grants, encrypted credentials and confirmations that replicas share.

## What the administrator must do

The service cannot do these things for you. They hold for both modes unless a line names one.

- **Put a TLS proxy with a rate limit per IP address before it.** The service answers only plain HTTP. A stranger who sends many invented keys takes the places for callers whose key is not checked yet, at most half of all places. A colleague whose key was checked in the last two minutes works on; another one gets 503 until the flood ends. OAuth mode reserves no places: a request with an invented token holds one until the authorization server answers, so only the proxy keeps such a flood out. This nginx example is a start; check it with `nginx -t`:

  ```nginx
  # In the http block. An office often shares one address, so the limit is for all its people together.
  limit_req_zone $binary_remote_addr zone=mcp_ip:10m rate=20r/s;
  limit_conn_zone $http_authorization$http_x_api_key zone=mcp_caller:10m;
  log_format mcp '$remote_addr $time_iso8601 $status $request_time $upstream_http_x_request_id';

  server {
      listen 443 ssl;
      server_name mcp.example.com;
      ssl_certificate     /etc/nginx/mcp.crt;
      ssl_certificate_key /etc/nginx/mcp.key;
      access_log /var/log/nginx/mcp.log mcp;
      client_max_body_size 1m;

      location / {
          limit_req zone=mcp_ip burst=100 nodelay;
          limit_req_status 429;
          limit_conn mcp_caller 8;
          proxy_pass http://127.0.0.1:3000;
          proxy_set_header Host $http_host;
          proxy_read_timeout 200s;
      }
      location = /readyz { return 404; }
  }
  ```

- **Limit the calls of one person in OAuth mode.** Only API-key mode has its own limit (`CLOCKIFY_MCP_MAX_CONCURRENT_PER_CALLER`). In OAuth mode one person can take all 64 places; `limit_conn` in the example prevents it.
- **Find a caller in the log of the proxy.** The service logs no caller, on purpose. Its `requestId` is the `x-request-id` of the reply, which the example writes beside the IP address. Never log `Authorization` or `X-Api-Key` there.
- **Send the calls of one person to one instance in API-key mode**, or run one instance. A confirmation token holds only in the process that issued it. After a restart, run the preview again.
- **Give the process enough memory.** With 64 answers of 1 MB at the same time it needed 840 MB; with 512 MiB it ended. If you raise `CLOCKIFY_MCP_MAX_CONCURRENT_REQUESTS`, raise `mem_limit` in the same proportion.
- **Watch the disk of the log.** With a full disk the service goes on, but its log lines are lost.
- **End the access of a person who leaves.** In API-key mode, remove or deactivate the person in the Clockify workspace; Clockify checks the key on each data call. In OAuth mode, run `principal disable` and revoke the tokens at the issuer.
- **Back up the database and the key ring together** in OAuth mode, and try the restore. One without the other recovers nothing.

## Deploy with caller API keys

The HTTP binary defaults to `CLOCKIFY_MCP_AUTH_MODE=api-key`. Each POST carries the caller’s Clockify API key and a 24-hex workspace ID, and the service creates an SDK client for that request. Clockify decides what the key can do; a tool that reads workspace data gets the caller’s role check there.

Discovery, tool listing, previews and legacy initialization need an authenticated key. Admission checks the status of `GET https://api.clockify.me/api/v1/user`, discards the body and refuses redirects. Legacy and modern RPC calls both get JSON.

You need a checkout of this release, Docker Engine with Compose v2, a free loopback port 3000 and outbound HTTPS to the global Clockify API. A source build also needs the pinned base image and the npm dependencies. From the repository root:

```sh
export CLOCKIFY_MCP_HOST_ALLOWLIST=mcp.example.com
docker compose -f deploy/mcp-remote/compose.yaml up -d --wait
curl --fail -H "Host: $CLOCKIFY_MCP_HOST_ALLOWLIST" http://127.0.0.1:3000/healthz
curl --fail -H "Host: $CLOCKIFY_MCP_HOST_ALLOWLIST" http://127.0.0.1:3000/readyz
```

The [Compose file](../deploy/mcp-remote/compose.yaml) publishes on host loopback only. For production:

- Set `CLOCKIFY_MCP_IMAGE` to the approved image digest and `CLOCKIFY_MCP_PULL_POLICY=always`.
- Terminate TLS and limit the rate at a trusted proxy before port 3000 ([example](#what-the-administrator-must-do)).
- Set the allowlist to the exact Host that the proxy forwards, with any non-default port.
- Protect the hop from proxy to service with loopback or a private encrypted link.
- **Never log `Authorization`, `X-Api-Key`, request bodies or response bodies** at the proxy, ingress, tracing agent or host.
- Turn off caching of MCP traffic, and cap request bodies at 1 MiB.

Anyone with a valid Clockify key can use the endpoint, so restrict network access to the intended callers.

### Request and service configuration

Send `Authorization: Bearer <key>` or `X-Api-Key: <key>`. Send `X-Clockify-Workspace-Id: <workspace>` or append `?workspace_id=<workspace>` to the endpoint. The key belongs only in a header. If you send both forms of a field, they must agree. The service never selects the account’s default workspace.

| Setting | Default and effect |
|---|---|
| `CLOCKIFY_MCP_AUTH_MODE` | `api-key`. `oauth` selects the deployment below. |
| `CLOCKIFY_MCP_WORKSPACE_ID` | Unset (no restriction). Set it to pin the deployment to one workspace. Callers still send a workspace on each POST. |
| `CLOCKIFY_MCP_BIND_HOST`, `CLOCKIFY_MCP_PORT` | `127.0.0.1`, `3000`. Compose binds `0.0.0.0:3000` inside the container and publishes on loopback. |
| `CLOCKIFY_MCP_HOST_ALLOWLIST` | Exact comma-separated Host values. Required for a non-loopback bind. A direct loopback start uses the bind address and port. Compose uses `127.0.0.1:3000`. |
| `CLOCKIFY_MCP_ORIGIN_ALLOWLIST` | Comma-separated serialized origins. By default only a request without an `Origin` header passes. |
| `CLOCKIFY_MCP_MAX_CONCURRENT_REQUESTS` | 64 admitted MCP requests per process, range 1–10,000. |
| `CLOCKIFY_MCP_MAX_CONCURRENT_PER_CALLER` | 8 per API key across workspaces, range 1–10,000. |
| `CLOCKIFY_MCP_CLOCKIFY_TIMEOUT_SECONDS` | Unset: 180 for a read and 30 for a write, per upstream attempt. A value holds for both, range 1–600. |
| `CLOCKIFY_MCP_VERIFICATION_TTL_SECONDS` | 60 seconds for a successful key verification, range 1–300. |
| `CLOCKIFY_MCP_TOOLS` | `lean` (25 tools). `full` or `lean,<selector>` lists domain tools directly. See [tool surface selection](#tool-surface-selection). |
| `CLOCKIFY_MCP_READ_ONLY` | `false`. `true` offers and runs no tool that changes data. An empty value stops the start. |
| `CLOCKIFY_MCP_UNATTENDED` | `false`. `true` for callers without a person: no question before a delete or a privileged write. The `confirm_token` then confirms alone. |

Other blank optional settings use their defaults.

API-key mode needs no public URL, database, issuer or key ring. **The service does not start** if any of these is set. The `operatorAction` of the `fatal` log line names it:

- `CLOCKIFY_API_KEY` or `CLOCKIFY_WORKSPACE_ID`, also as an empty value.
- A service-owned OAuth, public URL, migration, key-ring or database setting. Remove it, or select OAuth.
- `CLOCKIFY_REGION`, `CLOCKIFY_SUBDOMAIN` or `CLOCKIFY_BASE_URL`, also as an empty value. These are for stdio only: use the stdio server for a regional or subdomain account. API-key HTTP uses the global Clockify hosts.

Generic libpq settings and `DATABASE_URL` are ignored in this mode.

The local image is `clockify115-mcp-remote:local` with pull policy `build`. The build arguments default to the Node 24.24.0 bookworm-slim digest in the Compose file, `CLOCKIFY_MCP_SOURCE_REVISION=unknown` and `CLOCKIFY_MCP_IMAGE_VERSION=0.3.0`. For a release image, supply the actual revision.

### Key verification

- Each replica caches up to 4,096 successful and, separately, 4,096 definitive 401 verdicts for 30 seconds (negative) or the TTL (successful). It indexes them by a process-random HMAC of the key, and evicts the oldest first.
- At most four verifications run at one time, each with a five-second timeout. Checks of one key share a read. While all four are busy, other callers wait for their turn, each for at most five seconds. Checks and waits together take at most half of `CLOCKIFY_MCP_MAX_CONCURRENT_REQUESTS`, 32 by default, and requests that repeat a key count too. After the wait, or beyond that half, an unknown caller gets 503 with `Retry-After`. Health probes never call Clockify.
- More distinct keys than the cache holds in one TTL are verified again. Plan for about 1,000 active keys per replica at the 60-second TTL; beyond that, add replicas or raise the TTL.
- After a revocation, discovery and pure previews normally work for at most the TTL. If Clockify cannot verify the key (busy slots, throttling, timeout or network failure), an earlier success can admit the caller for up to TTL + 60 seconds after that success: six minutes at the maximum TTL of 300.
- A verification 401 removes the success at once and returns a Bearer challenge. Each data operation sends the key to Clockify, so **a revoked key cannot read or write data** in this window.
- Without a usable success, upstream throttling returns 429 with a retry delay of 1–60 seconds, and another verification outage returns 503 with a retry delay.

A request for another workspace than the deployment pin gets 403 locally. Without a pin, a valid key can name a workspace it cannot access; its data tools then return Clockify’s permission or missing-resource errors. Account-level operations keep the permissions of the key.

### Connect a host

Replace `WORKSPACE` with your workspace ID. Use a trusted host, because it sends the caller’s credential to the service. For Claude Desktop, the API connector and editors, see [host compatibility](mcp-host-compatibility.md).

- **Claude Code** takes a configured `Authorization` header and reports a 401 or 403 as a failure. The single quotes keep the environment reference for Claude Code to expand ([MCP documentation](https://code.claude.com/docs/en/mcp)).

  ```sh
  claude mcp add --transport http clockify 'https://mcp.example.com/mcp?workspace_id=WORKSPACE' --header 'Authorization: Bearer ${CLOCKIFY_API_KEY}'
  ```

- **Codex** takes headers from environment variables ([MCP configuration](https://developers.openai.com/codex/mcp/)).

  ```toml
  [mcp_servers.clockify]
  url = "https://mcp.example.com/mcp"
  env_http_headers = { "X-Api-Key" = "CLOCKIFY_API_KEY", "X-Clockify-Workspace-Id" = "CLOCKIFY_WORKSPACE_ID" }
  ```

Then list the tools, call `clockify_status` and check the account and workspace. For a domain read, find it with `clockify_tools_search` and call the returned read executor.

### Confirmation previews

A process keeps pending previews in memory for five minutes. A restart, a key rotation or another replica needs a new `dry_run`.

- Each key holds up to 64 entries and 1 MiB of previews across workspaces; each process up to 1,024 entries and 16 MiB.
- At a process limit, a key below its quota with fewer previews than the largest holder still gets a preview. The store evicts the oldest preview of the holder with the most previews (then the most bytes) until the new one fits.
- The first confirmation attempt of the owner consumes the token, also if the arguments differ. Another key or workspace cannot consume it.

Any replica serves authentication, listing, search, reads and routine writes, and enforces its own quotas. **A guarded write must be confirmed on the replica that issued the token**, with the same key, workspace and target. Use one replica, or proxy affinity on a hash of the credential header (make the two header forms equal first). Without affinity, run the preview again on the replica that commits. To share confirmations across replicas, use the OAuth deployment.

### Health, sizing and upgrades

`GET /healthz` checks liveness. `GET /readyz` succeeds after the listener is ready and fails when the drain starts. Both need an allowlisted Host. Keep readiness private.

The Compose limits are 1 GiB, one CPU and 128 PIDs; check them with your report sizes and concurrency. The Node heap holds request bodies, results and parsed objects besides the previews. Request bodies are limited to 1 MiB, incoming headers to 15 seconds and request receipt to 30 seconds. The service reads a body only after it accepts the credential. A client that reads nothing of its answer loses the connection after 30 to 60 seconds; until then the answer counts against its limit. An idle connection stays open for 125 seconds, longer than common proxies keep one. The container runs as non-root, with a read-only root, a 16 MiB temporary filesystem and no added privileges.

Stderr has `http_request` JSON events (request ID, method, route, status, duration, coarse auth or failure outcome), lifecycle events (`starting`, `ready`, `draining`, `stopped`, `fatal`) and `mcp_tool_outcome` events (tool, risk, outcome, stable code, retryability, elapsed time, executor use). Logs have no credentials, raw headers, query strings, tool arguments, bodies or confirmation tokens. Compose keeps five log files of 10 MiB.

On SIGTERM or SIGINT the process drops readiness, stops admission, waits for admitted handlers and closes the listener. A request whose body has not arrived after five seconds is dropped; it has changed nothing. One second after the last handler it closes the connections that are left, also those with half a request, and exits with 0. If a handler still runs after 25 seconds, it exits with a failure.

To upgrade:

1. Record the running image digest.
2. Drain the traffic and send SIGTERM. Allow 25 seconds (Compose allows 30).
3. Replace the image.
4. Check readiness and a read tool through the proxy.

Roll back to the recorded digest the same way, if it supports API keys. A release that has only OAuth needs its original configuration and database.

| Symptom | Action |
|---|---|
| HTTP 401 with the `clockify-mcp` realm | Check the credential header. The OAuth metadata endpoints return 404 in this mode. |
| HTTP 400 or 403 before dispatch | Check conflicting headers and query values, the workspace format and pin, Host and Origin. |
| Tool error `auth_or_permission` | Check the caller’s key and workspace permissions in Clockify. |
| HTTP 429, or 503 for overload | Honor `Retry-After` and reduce concurrency. For another 503, check readiness. |
| Missing, used or expired confirmation | Read `error.confirmation`. On `unavailable`, **read back the records first**, because the write can have applied. On `expired`, run `dry_run` again. On `scope_mismatch`, check the tool and arguments. Confirm on the same replica. |
| The start asks for `CLOCKIFY_MCP_AUTH_MODE=oauth` | For an existing OAuth deployment, set it and keep the database, secrets and Compose project. |

## Optional OAuth with PostgreSQL

Set `CLOCKIFY_MCP_AUTH_MODE=oauth` when you run the binary. The OAuth Compose file sets it; run its commands from `deploy/mcp-remote/oauth/`. To move an existing installation to this path, keep its Compose project name, PostgreSQL volume, public URL and secret mounts.

### Architecture and trust boundaries

Each `POST /mcp` is independent. The service verifies the bearer token, resolves one provisioned principal to one encrypted Clockify credential, builds a new MCP server and then discards the request context. There is no MCP session ID, sticky state, shared Clockify key or bearer-token storage. Replicas share PostgreSQL and the key ring.

Put the service behind an HTTPS reverse proxy that:

- terminates TLS for the exact `CLOCKIFY_MCP_PUBLIC_URL`;
- keeps the public `Host` header;
- accepts a request body of at most 1 MiB;
- applies the limits of the [proxy example](#what-the-administrator-must-do);
- does not rewrite `/mcp` or the two well-known metadata paths; and
- forwards no untrusted identity headers as authorization.

Keep `/readyz` on a private probe path, not on a public load balancer. Each route, `/healthz` and `/readyz` included, checks the exact `Host` header first. A probe must send a value of `CLOCKIFY_MCP_HOST_ALLOWLIST`: a default pod-IP or loopback Host fails.

The process binds to loopback by default. Set `CLOCKIFY_MCP_BIND_HOST=0.0.0.0` only inside a private container or network. The [Compose example](../deploy/mcp-remote/oauth/compose.yaml) publishes on host loopback and has no proxy and no authorization server. It pins PostgreSQL by manifest digest, builds the non-root MCP image, drops Linux capabilities, uses a read-only root filesystem and keeps PostgreSQL private.

For production:

- Set `CLOCKIFY_MCP_IMAGE` to an immutable reference such as `registry.example/mcp@sha256:<digest>`, and `CLOCKIFY_MCP_PULL_POLICY=always`. A registry failure must stop the deployment; it must never build the checkout instead. Do not use the local default tag as the identity of a deployment.
- `CLOCKIFY_MCP_NODE_IMAGE` and `CLOCKIFY_MCP_POSTGRES_IMAGE` can name approved internal mirrors, with digests.
- When you build the image, set `CLOCKIFY_MCP_SOURCE_REVISION` and `CLOCKIFY_MCP_IMAGE_VERSION`. Record the digest and the OCI labels (source, revision, version, description, title, license).

For an authenticated npm proxy or a private build CA, pass BuildKit secrets; do not copy the configuration into the context or image. The optional npmrc can set its registry, scoped authentication and `cafile=/run/secrets/npm-ca`. From the repository root:

```sh
docker build \
  --secret id=npmrc,src=/private/build/npmrc \
  --secret id=npm-ca,src=/private/build/npm-ca.pem \
  --build-arg SOURCE_REVISION="$(git rev-parse HEAD)" \
  --tag clockify115-mcp-remote:local \
  --file mcp/Dockerfile.remote .
```

Compose builds without these secrets. Start the image that you built here with `CLOCKIFY_MCP_PULL_POLICY=never`.

The container proofs of the repository accept the same `CLOCKIFY_MCP_NODE_IMAGE` and `CLOCKIFY_MCP_POSTGRES_IMAGE`, and reject a tag or an unqualified reference before they create anything.

On Linux, first create `deploy/mcp-remote/oauth/secrets/`. Give the MCP secret files the owner `1000:1000` and `postgres-password` the owner `999:999`, all with mode `0600`. Desktop virtualization changes the ownership of bind mounts: check it inside each container; do not weaken the mode check. Set the non-secret OAuth and public URL settings for Compose, and put the loopback listener behind your TLS proxy.

The service rejects a secret file that is a symlink or has a mode other than `0600`. If your secret store projects such files, use an init container or startup adapter to copy each one into a private memory-backed volume: a regular file owned by the service UID, mode `0600`, in a directory with mode `0700`. Point the service at the copy. Do not turn off the check, follow the symlink or change the shared projection. Run this as the service UID, and do not print the files:

```sh
install -d -m 0700 /run/clockify-mcp-private
install -m 0600 /projected/keyring.json \
  /run/clockify-mcp-private/keyring.json
install -m 0600 /projected/oauth-client-secret \
  /run/clockify-mcp-private/oauth-client-secret
```

The `admin` Compose profile uses the same image and publishes no port. Compose stops each command, also a build, while a required setting is missing, so set them first. Before the first local use of the profile, run `docker compose build mcp` (with a registry, pull the digest). Then:

```sh
docker compose --profile admin run --rm admin db migrate
docker compose --profile admin run --rm admin encryption status
```

`encryption status` needs the tables that `db migrate` creates.

### Required configuration

Both remote binaries do not start if `CLOCKIFY_API_KEY` or `CLOCKIFY_WORKSPACE_ID` is present, also as an empty variable. Provision the Clockify credential of each principal with the admin CLI. The public URL, issuer, verifier endpoints, algorithm list, introspection client credentials, key ring and authorization and token endpoints are required and have no default in the binary. OAuth Compose supplies RS256 and the paths of the secret files.

| Setting | Purpose |
|---|---|
| `CLOCKIFY_MCP_PUBLIC_URL` | The exact external HTTPS URL, ending in `/mcp`. Also the OAuth resource and audience. |
| `CLOCKIFY_MCP_OAUTH_ISSUER` | One canonical trusted HTTPS issuer. |
| `CLOCKIFY_MCP_OAUTH_JWKS_URL` | HTTPS JWKS endpoint for JWT access tokens. The reply needs a JSON JWK-set media type and at most 256 KiB. |
| `CLOCKIFY_MCP_OAUTH_JWT_ALGORITHMS` | Comma-separated asymmetric allowlist, such as `RS256`. |
| `CLOCKIFY_MCP_OAUTH_INTROSPECTION_URL` | HTTPS RFC 7662 endpoint for tokens that are not JWTs. Timeout five seconds; redirects and replies over 64 KiB are rejected. |
| `CLOCKIFY_MCP_OAUTH_CLIENT_ID` | OAuth client ID for `client_secret_basic` introspection. |
| `CLOCKIFY_MCP_OAUTH_CLIENT_SECRET_FILE` | Regular mode-`0600` file with exactly one secret line. |
| `CLOCKIFY_MCP_OAUTH_AUTHORIZATION_ENDPOINT` | Authorization endpoint in the compatibility metadata. |
| `CLOCKIFY_MCP_OAUTH_TOKEN_ENDPOINT` | Token endpoint in the compatibility metadata. |
| `CLOCKIFY_MCP_KEYRING_FILE` | Regular mode-`0600` AES-256-GCM key-ring JSON file. |
| `CLOCKIFY_MCP_HOST_ALLOWLIST` | Optional comma-separated `hostname[:port]` values. The host of the public URL is always required. |
| `CLOCKIFY_MCP_ORIGIN_ALLOWLIST` | Optional comma-separated origins. A missing `Origin` passes; a present one must match. |
| `CLOCKIFY_MCP_BIND_HOST`, `CLOCKIFY_MCP_PORT` | Default `127.0.0.1`, `3000`. |
| `CLOCKIFY_MCP_MIGRATION_MODE` | `apply` (default) or `verify`. See [database lifecycle](#database-lifecycle). |
| `CLOCKIFY_MCP_CLOCKIFY_TIMEOUT_SECONDS` | Deadline per Clockify attempt for reads and writes, 1–600. Unset: 180 for a read, 30 for a write. A retry-safe read can make more than one attempt. |
| `CLOCKIFY_MCP_MAX_CONCURRENT_REQUESTS` | Authenticated MCP requests per process, 1–10000, default 64. One more gets `503` with `Retry-After: 1`. |
| `CLOCKIFY_MCP_TOOLS` | The stdio selector. Default `lean`. |
| `CLOCKIFY_MCP_READ_ONLY` | `true` or `false` (default). An empty value stops the start. In read-only mode no write is listed, found or run, whatever the token scopes. |
| `CLOCKIFY_MCP_UNATTENDED` | `true` or `false` (default). `true` asks no person before a delete or a privileged write. |
| `CLOCKIFY_MCP_DATABASE_URL_FILE` | Optional mode-`0600` file with the PostgreSQL URL. Do not set it together with `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER`, `PGPASSFILE` or `PGSSLMODE`. |
| `CLOCKIFY_MCP_DATABASE_CA_FILE` | Optional mode-`0600` PEM file of a private CA, at most 256 KiB. Valid only with `sslmode=verify-full` or `PGSSLMODE=verify-full`. |
| `DATABASE_URL` | Rejected, because it can show a database password in the process environment. Use `CLOCKIFY_MCP_DATABASE_URL_FILE`. |
| `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER` | Defaults: `127.0.0.1`, 5432, the user’s name and the OS user (`USER`). Compose sets `postgres`, 5432 and `clockify_mcp` for database and user. |
| `PGPASSFILE` | Optional mode-`0600` password file. `PGPASSWORD` is rejected. |
| `PGSSLMODE` | `disable`, `require` or `verify-full`. Unset is the driver default (TLS off); Compose sets `disable`. Outside an isolated private network, use `verify-full`. |

A URL file can have only the `sslmode` query parameter, with these values. `PGOPTIONS`, `PGREPLICATION` and each other `PG*` setting are rejected, and URL parameters cannot override the policy. The service sets the connection limits, query, statement and lock timeouts, application name, UTF-8 client encoding, public-schema search path and non-replication mode.

The pool has at most ten connections per process, a five-second connection timeout and a 30-second idle timeout. An error of an idle client gives only a sanitized `service_dependency` log, without the driver error. Reserve `replica count × 10` connections, plus space for administration, migration and backups.

On shutdown, the process stops admission, closes the listener, waits for admitted handlers and closes MCP resources and PostgreSQL within 25 seconds. Compose forces a stop after 30. Keep the termination grace period of your platform above 25 seconds.

### OAuth issuer setup

Configure your authorization server before you start the service. The service publishes protected-resource metadata and an OAuth compatibility response; it registers no clients and is not an authorization server.

1. Register the exact `CLOCKIFY_MCP_PUBLIC_URL`, with `/mcp`, as the OAuth resource and audience. Do not use a host-only or wildcard audience.
2. Define the scopes `clockify:read`, `clockify:write` and `clockify:admin`. A read-only deployment (`CLOCKIFY_MCP_READ_ONLY=true`) needs and publishes only `clockify:read`. A token scope never raises the grant ceiling of the principal in the database.
3. Issue access tokens with one trusted `iss`, a non-empty `sub`, an OAuth client ID, a future expiry, the exact audience/resource and a recognized scope list.
4. Publish an HTTPS JWKS endpoint and configure only approved asymmetric JWT algorithms. A JWT that fails local verification is rejected and never retried with introspection.
5. For opaque tokens, expose an HTTPS RFC 7662 endpoint that accepts `client_secret_basic`, and put its client secret in the mode-`0600` file. Redirects, timeouts, oversized replies, inactive tokens and claim mismatches are refused.

#### Key-ring format

The key ring is outside the image and database. Each value is canonical base64 of exactly 32 random bytes. The active key encrypts new writes; all listed keys can read. A key ID is immutable: never replace its key or reuse a retired ID.

```json
{
  "version": 1,
  "activeKeyId": "2026-08-a",
  "keys": {
    "2026-08-a": "BASE64_OF_32_RANDOM_BYTES"
  }
}
```

Create the key ring and secret files from your secret manager in `deploy/mcp-remote/oauth/`, and restrict them before you start Compose:

```sh
umask 077
openssl rand -base64 32   # one value for "keys" in keyring.json
openssl rand -hex 32 > secrets/postgres-password
printf 'postgres:5432:clockify_mcp:clockify_mcp:%s\n' "$(cat secrets/postgres-password)" > secrets/postgres.pgpass
chmod 600 secrets/keyring.json secrets/oauth-client-secret secrets/postgres.pgpass secrets/postgres-password
```

Do not put access tokens, Clockify API keys, database passwords or encryption keys in argv, images, Compose environment values, logs, screenshots or support bundles.

### Database lifecycle

Before you provision users, run the migrations with the owner or migrator role:

```sh
clockify115-mcp-admin db migrate
```

In Compose, put `docker compose --profile admin run --rm -T admin` before the arguments of each `clockify115-mcp-admin` command in this guide. `-T` lets a key arrive on stdin. A command that fails prints `error` and, if the cause is known, a `message` that says what to correct.

`CLOCKIFY_MCP_MIGRATION_MODE=apply` (default) also migrates at startup and needs schema-write privileges. For production, migrate with the command and run the service with `CLOCKIFY_MCP_MIGRATION_MODE=verify`. It then checks, without DDL privileges, the packaged migration inventory, the application-owned columns and defaults, the key and check constraints, the critical indexes and the checksums. An applied migration whose SHA-256 checksum changed stops the start. Never edit an applied migration; add the next numbered file.

Use a dedicated database with separate roles for migration owner, runtime and administrator. The runtime needs only these privileges; the column-level `UPDATE` grants allow `SELECT ... FOR UPDATE` row locks.

```sql
GRANT CONNECT ON DATABASE clockify_mcp TO mcp_runtime;
GRANT USAGE ON SCHEMA public TO mcp_runtime;
GRANT SELECT ON mcp_schema_migrations TO mcp_runtime;
GRANT SELECT ON mcp_principals, mcp_credentials TO mcp_runtime;
GRANT UPDATE (id) ON mcp_principals TO mcp_runtime;
GRANT SELECT, INSERT, DELETE ON mcp_confirmations TO mcp_runtime;
GRANT UPDATE (token_hash) ON mcp_confirmations TO mcp_runtime;
```

The offline administrator needs `SELECT`, `INSERT`, `UPDATE` and `DELETE` on the three data tables. The migration role owns the schema objects. Do not give the HTTP runtime the migration or administrator role. The local Compose file uses one role; override it for this split.

`/readyz` stays unavailable until the migration step ends, PostgreSQL responds, and the key ring has each referenced key ID and can open a sample credential and confirmation per key. So a missing retired key or a wrong key stops readiness before traffic. Each later refresh runs one bounded query that rejects a key ID that this process has not loaded; it decrypts nothing.

A principal keeps at most 256 active previews of 4 MiB in total. Each request first removes up to 256 expired confirmations, and a task in each process removes up to 10,000 more each minute, both with `SKIP LOCKED`.

The schema holds migration history, principals, encrypted Clockify credentials and encrypted confirmation previews. Back up PostgreSQL and the key ring as **one recovery set**: without its key ring, a database backup cannot recover API keys. Keep the OAuth client secret in the secret store of the deployment, not in the database backup.

#### Backup and restore

1. Record the running image digest and the active key ID.
2. Create a backup with `pg_dump --format=custom`.
3. Back up the mode-`0600` key ring with your secret-backup process.
4. On a new server, create the roles of the backup first; `pg_restore` does not create them. Restore into an empty, access-controlled database with `pg_restore`.
5. Mount the matching key ring, check the migration checksums and run `encryption status`.
6. Start one replica, require `/readyz` success and validate one provisioned credential before you return traffic.

Confirmation rows expire after five minutes and can be discarded; credentials and the key ring are what recovery needs. The local remote proof checks a `pg_dump`/`pg_restore` round trip and exact credential decryption. It does not prove a backup schedule, retention, RPO or RTO: your platform must define and test them.

#### Rollback

Roll back by immutable image digest, not by a mutable tag.

1. Stop new traffic and back up the database.
2. Check that the earlier image understands all applied migrations. Migration history is forward-only: never delete history rows or reverse the schema by hand.
3. If you are not sure, keep the new image stopped, restore the backup from before the change into a separate database and check there first.

### Provisioning and revocation

The admin CLI is the only administration interface. `db migrate` needs only the PostgreSQL configuration of the migration owner. Principal, credential and encryption commands also need `CLOCKIFY_MCP_OAUTH_ISSUER` and `CLOCKIFY_MCP_KEYRING_FILE`. Their receipts have IDs and revisions, never secrets or the account email.

```sh
clockify115-mcp-admin principal grant --subject SUBJECT --grant read
clockify115-mcp-admin principal grant --subject SUBJECT --grant write
clockify115-mcp-admin principal grant --subject SUBJECT --grant admin
clockify115-mcp-admin principal disable --subject SUBJECT
clockify115-mcp-admin principal delete --subject SUBJECT
```

Set `WORKSPACE` to the workspace ID. A principal has one active workspace credential. A new link replaces it, raises its revision and invalidates open confirmations. The API key is accepted only as one line on stdin. `credential set` authenticates the user and checks access to the workspace before it saves.

```sh
secret-provider read clockify-key | \
  clockify115-mcp-admin credential set \
    --subject SUBJECT --workspace "$WORKSPACE" --region global

clockify115-mcp-admin credential validate --subject SUBJECT
clockify115-mcp-admin credential revoke --subject SUBJECT
```

A call needs both the token scope and the database grant:

| Tool risk | Exact token scope | Database ceiling |
|---|---|---|
| `read` | `clockify:read` | `read`, `write` or `admin` |
| `routine_write`, `business_write`, `external_side_effect` | `clockify:write` | `write` or `admin` |
| `privileged`, `destructive` | `clockify:admin` | `admin` |

To disable or delete a principal, or to revoke or replace a credential, also clears its open confirmations. Your authorization server revokes bearer tokens.

### Encryption rotation

Rotate in two rollouts to all replicas, then re-encrypt in batches. A replica must have a new key before any replica writes with it, and readiness cannot check a key that no row uses yet. So record the secret revision and the complete rollout as evidence at each stage.

1. Back up the database and the key ring.
2. Create the stage-one key ring: add the new 32-byte key, keep the old one and keep the **old** ID as `activeKeyId`.
3. Distribute this secret revision and restart every replica. Require a complete rollout with every replica ready before you continue.
4. Run `clockify115-mcp-admin encryption status` with the stage-one key ring. It lists the new key in `retireableKeyIds`, because no row uses it yet. Keep it.
5. Create the stage-two key ring: the same two keys, with the **new** ID as `activeKeyId`. Distribute it, restart every replica and require every replica ready.
6. Run `clockify115-mcp-admin encryption status` with the stage-two ring, then `clockify115-mcp-admin encryption rotate --batch-size 100`.
7. Run `encryption status` again. Require zero rows on the old key and its ID in `retireableKeyIds`.
8. Remove the old key from every key-ring file, restart all replicas and require every replica ready.

Run one rotation command at a time; a PostgreSQL advisory lock rejects a second one. It works in bounded transactions with `FOR UPDATE SKIP LOCKED`. Do not retire a key because one replica reports the new key as active.

### Health, logs, and incident response

| Endpoint | Purpose |
|---|---|
| `GET /healthz` | The process serves requests |
| `GET /readyz` | Migration state, PostgreSQL and the key coverage of stored ciphertext are ready (cached one second) |
| `POST /mcp` | Authenticated stateless MCP request |
| `GET /.well-known/oauth-protected-resource/mcp` | RFC 9728 metadata |
| `GET /.well-known/oauth-authorization-server` | Compatibility metadata |

Other paths return 404, and other methods 405. MCP, health and ready replies are `Cache-Control: no-store`; metadata has a bounded public cache. Modern replies issue no `Mcp-Session-Id`, and GET and DELETE control no session.

Every request needs an allowed `Host`, a local probe also:

```sh
curl --fail --header 'Host: mcp.example.internal' \
  http://127.0.0.1:3000/healthz
```

The Compose readiness probes connect to loopback and send the first allowlisted Host, so an allowlist with only the public host works.

#### Tool surface selection

`CLOCKIFY_MCP_TOOLS` is `lean` (default), `full` or a selection such as `lean,reports,tags`; HTTP and stdio share it. An invalid value stops the start. `CLOCKIFY_MCP_READ_ONLY=true` limits every selection to reads.

A host or proxy can add the header `x-clockify-tool-categories` to list more groups on one request. The header removes no deployment-selected tool, and with read-only mode it adds read groups only. The tool list has a private MCP cache scope, and the reply has `Cache-Control: no-store`. Search and the two executors also work without the header.

- Header values and the groups after `lean,` are comma-separated, trimmed and lowercased: at most 256 characters and 1–24 tokens, each `[a-z_]{1,32}` with an optional `category:` or `group:` qualifier.
- Tokens are the 7 categories, the 21 resource groups, `workflow` (workflow tools only; they are always listed) and `all`.
- For `projects`, `scheduling` and `reports`, which are both a category and a group, the bare name means the category. `group:reports` selects the five interactive report tools.

| Category | Resource groups (`clockify_<prefix>` domain tools) |
|---|---|
| `time` | `entries` (`entries_`, 7), `timer` (`timer_`, 2), `approvals` (`approvals_`, 6) |
| `projects` | `projects` (`projects_`, 11), `clients` (`clients_`, 5), `tasks` (`tasks_`, 6), `tags` (`tags_`, 5), `custom_fields` (`custom_fields_` 4, `project_custom_fields_` 3) |
| `billing` | `invoices` (`invoices_`, 14), `expenses` (`expenses_`, 10) |
| `people` | `users` (`users_` 6, `member_profile_` 2), `groups` (`groups_`, 8), `time_off` (`time_off_`, 18), `holidays` (`holidays_`, 5) |
| `scheduling` | `scheduling` (`scheduling_`, 8) |
| `reports` | `reports` (`reports_`, 5), `shared_reports` (`shared_reports_`, 5) |
| `admin` | `webhooks` (`webhooks_`, 7), `audit_log` (`audit_log_`, 1), `entity_changes` (`entity_changes_`, 1), `workspace` (3: `clockify_workspace_settings`, `clockify_can`, `clockify_apply_plan`) |

The header is read after authentication. An invalid value returns HTTP `400` `{"error":"invalid_tool_categories"}`, logged as `invalid_request`. The value is not logged and never reaches the SDK handler. Search returns schemas and entry points of hidden tools; call them with the read or write executor. OAuth scopes and the grant ceiling apply to the target tool.

#### Logs and alerts

Stderr has one-line JSON request logs (the MCP library adds one plain line about `responseMode` at the start): request ID, method, route, status, duration, coarse authentication outcome and one allowlisted failure code. Lifecycle phases are `starting`, `migrating` or `verifying_migrations`, `validating_encryption`, `ready`, `draining`, `stopped` and `fatal`. An idle-client error gives a `service_dependency` event; cleanup of expired confirmations gives a `service_maintenance` event only if it removes rows or fails. Logs have no bearer tokens, subjects, Clockify keys, request bodies, previews, raw database errors or error objects. A safe ASCII `x-request-id` is kept; otherwise the service makes a UUID.

A fatal event has one `failure` value, safe as an alert dimension and without exception text. If the cause is known, `operatorAction` names the setting or file to correct, never its value. The values of `failure` are `invalid_configuration`, `postgresql_initialization_failed`, `secret_loading_failed`, `oauth_initialization_failed`, `listener_initialization_failed`, `migration_apply_failed`, `migration_verification_failed`, `encryption_validation_failed`, `runtime_failure`, `shutdown_failed` or `shutdown_timeout`.

Alert on sustained 5xx, readiness failure, repeated unavailable authentication, repeated `overloaded`, a migration checksum failure, `idle_client_error`, failed confirmation cleanup, an exhausted database pool and Clockify rate-limit receipts. During an incident:

1. Remove the instance from traffic and keep the structured logs.
2. Revoke the affected OAuth tokens at the issuer.
3. Disable the affected principal or revoke its Clockify credential.
4. Rotate a possibly exposed Clockify API key in Clockify, then link it again by stdin.
5. Rotate the database encryption key if its material can be exposed.
6. Check that database extracts and support artifacts have no plaintext secrets.

### Deployment acceptance

Accept a deployment only after you have exercised these in that environment: the chosen image digest, restored secret files, migration status, `/readyz`, OAuth issuer metadata, the JWT and opaque token paths, all three authorization ceilings and credential revocation.
