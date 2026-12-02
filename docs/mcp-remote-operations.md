# Clockify MCP remote operations

## Deploy with caller API keys

The HTTP binary defaults to `CLOCKIFY_MCP_AUTH_MODE=api-key`. Each POST carries the caller’s Clockify API key and a 24-hex workspace ID. The service creates an SDK client for that request. Clockify decides which operations the key may perform. Discovery, tool listing, previews and legacy initialization require an authenticated key. Admission checks the status of `GET https://api.clockify.me/api/v1/user`, discards the body and refuses redirects. The caller’s workspace role is checked by Clockify when a tool accesses workspace data. API-key HTTP returns JSON for both legacy and modern RPC calls.

Start with a checkout of this release, Docker Engine with Compose v2, a free loopback port 3000 and outbound HTTPS to the global Clockify API. A source build also needs access to the pinned base image and npm dependencies. No database or server-side Clockify key is required. From the repository root:

```sh
export CLOCKIFY_MCP_HOST_ALLOWLIST=mcp.example.com
docker compose -f deploy/mcp-remote/compose.yaml up -d --wait
curl --fail -H "Host: $CLOCKIFY_MCP_HOST_ALLOWLIST" http://127.0.0.1:3000/healthz
curl --fail -H "Host: $CLOCKIFY_MCP_HOST_ALLOWLIST" http://127.0.0.1:3000/readyz
```

The [primary Compose file](../deploy/mcp-remote/compose.yaml) publishes only on host loopback. For production, set `CLOCKIFY_MCP_IMAGE` to the approved image digest and `CLOCKIFY_MCP_PULL_POLICY=always`. For internet-facing service, terminate TLS and enforce per-IP rate limits at a trusted proxy before forwarding to port 3000. Set the allowlist to the exact Host forwarded (including any non-default port). Protect the proxy-to-service hop with loopback or a private encrypted link. Never log `Authorization`, `X-Api-Key`, request bodies, or response bodies at the proxy, ingress, tracing agent, or host. Disable caching of MCP traffic and cap request bodies at 1 MiB.

Anyone with a valid Clockify key can use the endpoint. Restrict network exposure to the intended callers. Each replica indexes verdicts by a process-random HMAC of the key across all workspaces. It retains up to 4,096 successful verdicts and, separately, up to 4,096 definitive 401 verdicts for 30 seconds. A replica serving more distinct keys than that within one verification TTL re-verifies the evicted ones; with four verification slots, plan for roughly 1,000 active keys per replica at the default 60-second TTL and scale replicas or raise the TTL beyond that. Each cache evicts its oldest entry first. Concurrent checks for the same key share a read. At most four verification reads run at once, each with a five-second timeout. An unknown caller can receive 503 with `Retry-After` while all slots are occupied. Health and readiness probes never contact Clockify.

After revocation, local discovery and pure previews normally remain available for at most the positive TTL. When verification slots are full or Clockify cannot verify the key (including throttling, timeout or network failure), a previous success can admit the caller for up to TTL + 60 seconds from that success. With the maximum TTL of 300 seconds the absolute bound is six minutes. A verification 401 immediately removes the positive verdict and returns a Bearer challenge. Every data operation presents the key upstream, so a revoked key cannot read or write Clockify data during this window. Without a usable positive verdict, upstream throttling returns 429 with a retry delay bounded to 1–60 seconds, and other verification outages return 503 with a retry delay.

A deployment pin mismatch returns 403 locally. A valid key can select an inaccessible workspace in an unpinned deployment. Its data tools return structured Clockify permission or missing-resource errors. Account-level operations retain the permissions of the caller’s key.

### Request and service configuration

Send `Authorization: Bearer <key>` or `X-Api-Key: <key>`. Supply `X-Clockify-Workspace-Id: <workspace>` or append `?workspace_id=<workspace>` to the endpoint. The key belongs only in a credential header. If both forms of either field are supplied, they must agree. The service never selects the account’s default workspace.

| Setting | Default and effect |
|---|---|
| `CLOCKIFY_MCP_AUTH_MODE` | `api-key`. Use `oauth` for the advanced deployment below. |
| `CLOCKIFY_MCP_WORKSPACE_ID` | Unset (no deployment restriction). Callers still supply a workspace on every POST. |
| `CLOCKIFY_MCP_BIND_HOST`, `CLOCKIFY_MCP_PORT` | `127.0.0.1`, `3000`. Compose binds inside the container and publishes on loopback. |
| `CLOCKIFY_MCP_HOST_ALLOWLIST` | Exact comma-separated Host values. Required for a non-loopback bind. Direct loopback startup defaults to the bind address and port. |
| `CLOCKIFY_MCP_ORIGIN_ALLOWLIST` | Comma-separated serialized origins. By default only requests without an Origin header pass. |
| `CLOCKIFY_MCP_MAX_CONCURRENT_REQUESTS` | 64 admitted MCP requests per process, range 1–10,000. |
| `CLOCKIFY_MCP_MAX_CONCURRENT_PER_CALLER` | 8 per API key across all workspaces, range 1–10,000. |
| `CLOCKIFY_MCP_CLOCKIFY_TIMEOUT_SECONDS` | 180 per upstream attempt, range 1–600. |
| `CLOCKIFY_MCP_VERIFICATION_TTL_SECONDS` | 60 seconds for successful key verification, range 1–300. |
| `CLOCKIFY_MCP_TOOLS` | Deployment selection, default `lean` (25 tools). Use `full` or `lean,<selector>` for direct domain tools. See [tool surface selection](#tool-surface-selection). |
| `CLOCKIFY_MCP_READ_ONLY` | `false`. Set `true` to offer and run no tool that changes data. Unlike the other options, an empty value stops the start. |
| `CLOCKIFY_MCP_TOOL_CATEGORIES` | Unset. Deprecated comma-separated additive groups. |
| `CLOCKIFY_MCP_DISCOVERY` | Unset. Deprecated fallback when `CLOCKIFY_MCP_TOOLS` is absent. `1` selects lean, `0` full. Compose sets the new selector. |

Compose binds to `0.0.0.0:3000` inside the container and defaults the allowed Host to `127.0.0.1:3000`. The local image is `clockify115-mcp-remote:local` with pull policy `build`. Build arguments default to the Node 22.23.1 bookworm-slim digest in the Compose file with `CLOCKIFY_MCP_SOURCE_REVISION=unknown` and `CLOCKIFY_MCP_IMAGE_VERSION=9.0.0`. Supply the actual revision when building a release image.

Keep `CLOCKIFY_API_KEY` and `CLOCKIFY_WORKSPACE_ID` absent from the service environment, including empty values. API-key mode requires no public URL, database, issuer or key ring. Service-owned OAuth, public URL, migration, key-ring and database settings trigger a startup error that names the conflicting settings. Remove them for API-key mode or select OAuth. Generic ambient libpq settings and `DATABASE_URL` are ignored in API-key mode. Blank optional settings use their defaults. API-key HTTP uses the global Clockify API hosts. The MCP routing variables `CLOCKIFY_REGION`, `CLOCKIFY_SUBDOMAIN` and `CLOCKIFY_BASE_URL` are stdio-only. API-key startup refuses each variable, including an empty setting, and names it in the configuration error. Use the stdio server for regional or subdomain accounts.

### Connect a host

These examples use client-side secret references. Replace `WORKSPACE` in a URL with the intended workspace ID. Use a trusted host, since it presents the caller’s credential to the service.

- **Claude Code** supports a preconfigured Authorization header. A 401 or 403 on that connection is reported as a failure. Single quotes preserve environment references for Claude Code to expand. [Claude Code MCP documentation](https://code.claude.com/docs/en/mcp)

  ```sh
  claude mcp add --transport http clockify 'https://mcp.example.com/mcp?workspace_id=WORKSPACE' --header 'Authorization: Bearer ${CLOCKIFY_API_KEY}'
  ```

- **Codex** can source headers from client environment variables. [Codex MCP configuration](https://developers.openai.com/codex/mcp/)

  ```toml
  [mcp_servers.clockify]
  url = "https://mcp.example.com/mcp"
  env_http_headers = { "X-Api-Key" = "CLOCKIFY_API_KEY", "X-Clockify-Workspace-Id" = "CLOCKIFY_WORKSPACE_ID" }
  ```

Once connected, list tools, call `clockify_status` and verify the intended account and workspace. For a domain read, search its name with `clockify_tools_search` and call the returned read executor. See the [host compatibility guide](mcp-host-compatibility.md) for Desktop, API connector and editor settings.

### Offline acceptance

Run `make mcp-remote-proof MCP_REMOTE_PROOF_ARGS=--api-key-only` for the loopback API-key proof. The default `make mcp-remote-proof` additionally runs the PostgreSQL/OAuth proof. With the MCP package built, run `node scripts/smoke-mcp-container.mjs --compose-config-only` to render the default Compose environment and check startup, readiness and shutdown on loopback. Both container targets exercise the API-key image. The service proof also exercises the advanced deployment.

### Health, sizing and upgrades

`GET /healthz` checks liveness. `GET /readyz` succeeds after the listener is ready and fails when drain starts. Use an allowlisted Host for both probes. Keep readiness private. The initial Compose limits are 512 MiB, one CPU and 128 PIDs. Validate these limits with representative report sizes and request concurrency. The Node heap also holds request bodies, results and parsed objects beyond the serialized-preview byte limit.

Each process keeps pending confirmation previews in memory for five minutes. Each key can retain up to 64 entries and 1 MiB of serialized previews across all workspaces. Each process holds up to 1,024 entries and 16 MiB. At a global limit, a key below its own quota with fewer previews than the heaviest holder can issue a preview. The store selects a holder with the most previews, breaking entry-count ties by bytes held. It evicts that holder’s oldest preview and repeats until the new preview fits. An evicted token requires a fresh dry run. A process-random HMAC identifies a caller without retaining the credential as a map key. The owner’s first confirmation attempt consumes the token even if the arguments differ. Another key or workspace cannot consume it.

Any replica can authenticate, list, search, read and perform routine writes. Each replica enforces its own admission and preview quotas. A guarded write can preview anywhere, but confirmation must return to the process that issued the token with the same key, workspace and target scope. Without affinity, repeat the preview on the replica that will commit it. Use one replica, or configure proxy affinity on a secret-safe hash of the credential header. Normalize the two supported header forms before choosing the replica. A restart, key rotation or routing to a different replica requires a fresh `dry_run`. For confirmations shared across replicas, use the advanced deployment below.

The service bounds request bodies to 1 MiB, incoming headers to 15 seconds and request receipt to 30 seconds. Per-key and global concurrency limits bound outstanding work. They do not impose a per-IP request rate. The non-root container has a read-only root, a 16 MiB temporary filesystem and no additional privileges.

Stderr emits `http_request` JSON events (request ID, method, route, status, duration and coarse auth/failure outcome) and service lifecycle events (`starting`, `ready`, `draining`, `stopped`, or `fatal`). The `mcp_tool_outcome` event identifies the tool, risk, outcome, stable code, retryability, elapsed time and executor use. Logs omit credentials, raw headers, query strings, tool arguments, bodies and confirmation tokens. The Compose log driver retains five 10 MiB files. On SIGTERM or SIGINT the process lowers readiness, stops admission, waits for admitted handlers and closes the listener. A hard 25-second deadline forces a failed exit if drain cannot finish.

For an upgrade, record the running digest, drain traffic, send SIGTERM and allow the 25-second shutdown deadline before replacing the image. Compose allows 30 seconds for termination. Recheck readiness and a read tool through the proxy. Roll back to the recorded API-key-capable digest the same way. Returning to an OAuth-only release requires its original configuration and database.

| Symptom | Operator action |
|---|---|
| HTTP 401 with the `clockify-mcp` realm | Check the configured credential header. The OAuth metadata endpoints return 404 in this mode. |
| HTTP 400 or 403 before dispatch | Check conflicting headers and query values, workspace format and deployment pin, Host and Origin. |
| Tool error `auth_or_permission` | Verify the caller’s key and workspace permissions in Clockify. |
| HTTP 429 or overload 503 | Honor `Retry-After` and reduce concurrency. Inspect readiness for other 503s. |
| Missing, used or expired confirmation | Read `error.confirmation`. On `unavailable`, read back the affected records first because the write may have applied. On `expired`, run `dry_run` again. On `scope_mismatch`, check the tool and arguments. Confirm against the same replica. |
| Startup requests `CLOCKIFY_MCP_AUTH_MODE=oauth` | Existing OAuth operators should set it explicitly and retain the original database, secrets and Compose project. |

## Optional OAuth with PostgreSQL

Select `CLOCKIFY_MCP_AUTH_MODE=oauth` when running the binary directly. The advanced Compose file sets it explicitly. Run its Compose commands from `deploy/mcp-remote/oauth/`. For an existing installation preserve its Compose project name, PostgreSQL volume, public URL and secret mounts when changing the file path.

### Architecture and trust boundaries

Each `POST /mcp` is independent. The service verifies the caller's bearer
token, resolves one provisioned principal to one encrypted Clockify credential,
builds a fresh MCP server, and discards the request context afterward. There is
no MCP session ID, sticky state, shared Clockify key, or bearer-token storage.
Horizontal replicas share PostgreSQL and the same key ring.

Put the service behind an HTTPS reverse proxy that:

- terminates TLS for the exact `CLOCKIFY_MCP_PUBLIC_URL`;
- preserves the public `Host` header;
- accepts a maximum request body of 1 MiB or less;
- applies an operator-defined per-client request-rate limit;
- caps upstream connections at or below the configured process admission limit;
- does not rewrite `/mcp` or either well-known metadata path; and
- forwards no untrusted identity headers as authorization.

Keep `/readyz` on a private probe path. Do not expose it through a public load
balancer. Every route, including `/healthz` and `/readyz`, validates the exact
`Host` header before it runs. Configure the probe with one value from
`CLOCKIFY_MCP_HOST_ALLOWLIST`; a default pod-IP or loopback Host value fails.

The process binds to loopback by default. Set `CLOCKIFY_MCP_BIND_HOST=0.0.0.0`
only inside a private container or network boundary. The supplied Compose
example publishes the service on host loopback and intentionally omits a proxy
and authorization server.

The portable example is [`deploy/mcp-remote/oauth/compose.yaml`](../deploy/mcp-remote/oauth/compose.yaml).
It pins PostgreSQL by manifest digest, can build the non-root MCP image, drops
Linux capabilities, uses a read-only root filesystem, and keeps PostgreSQL
private. A production deployment must set `CLOCKIFY_MCP_IMAGE` to an immutable
registry reference such as `registry.example/mcp@sha256:<digest>` and set
`CLOCKIFY_MCP_PULL_POLICY=always`. A registry failure must stop deployment; it
must never fall back to building the checkout. Do not use the local default tag
as deployment identity. `CLOCKIFY_MCP_NODE_IMAGE` and
`CLOCKIFY_MCP_POSTGRES_IMAGE` may point at approved internal mirrors, but both
references must remain digest-qualified. The image publishes OCI source,
revision, version, description, title, license labels. Set
`CLOCKIFY_MCP_SOURCE_REVISION` and `CLOCKIFY_MCP_IMAGE_VERSION` when you build
the image, then record the resulting digest and labels in the deployment
receipt.

For an authenticated npm proxy or private build CA, run the following build from the repository root. Pass BuildKit secrets
instead of copying configuration into the context or image. The optional npmrc
can set its registry, scoped authentication, and `cafile=/run/secrets/npm-ca`:

```sh
docker build \
  --secret id=npmrc,src=/private/build/npmrc \
  --secret id=npm-ca,src=/private/build/npm-ca.pem \
  --file mcp/Dockerfile.remote .
```

The repository-owned container proofs accept the same digest-qualified
`CLOCKIFY_MCP_NODE_IMAGE` and `CLOCKIFY_MCP_POSTGRES_IMAGE` overrides. They
reject tags and unqualified references before creating proof resources.

The `admin` Compose profile uses the same image and has no published port.
Before its first local use, run `docker compose build mcp`; in a registry-backed
deployment, pull the configured digest first. Then run an administrative
command through the profile, for example:

```sh
docker compose --profile admin run --rm admin encryption status
```

Before using it on Linux, create `deploy/mcp-remote/oauth/secrets/`, make the MCP
secret files owner UID/GID `1000:1000`, make `postgres-password` owner
`999:999`, and set every file to mode `0600`. Bind-mounted file ownership varies
under desktop virtualization; verify ownership from inside each container
instead of weakening the mode check. Supply the non-secret OAuth/public URL
settings to Compose, then put the host-loopback listener behind the separately
managed TLS proxy.

Some secret stores project values through symlinks or read-only files with a
mode other than `0600`. The service rejects those files. Use an init container
or a platform startup adapter to copy each projected value into a private
memory-backed volume as a regular file owned by the service UID. Create the
destination directory with mode `0700` and each file with mode `0600`. Point
the service at the copied file. Do not disable the file check, follow the
projection symlink directly, or change the shared projection in place.

For an image that provides `install`, the materialization step has this shape.
Run it as the UID that will run the service. Do not print either file.

```sh
install -d -m 0700 /run/clockify-mcp-private
install -m 0600 /projected/keyring.json \
  /run/clockify-mcp-private/keyring.json
install -m 0600 /projected/oauth-client-secret \
  /run/clockify-mcp-private/oauth-client-secret
```

### Required configuration

Both remote binaries fail closed when either local-mode variable,
`CLOCKIFY_API_KEY` or `CLOCKIFY_WORKSPACE_ID`, is present, including as an empty
variable. In OAuth mode, provision each principal’s Clockify credential through the admin CLI. The public URL, issuer, verifier endpoints, algorithm list, introspection client credentials, key ring and authorization/token endpoints are required and have no binary defaults. OAuth Compose supplies RS256 and mounted secret-file paths.

| Setting | Purpose |
|---|---|
| `CLOCKIFY_MCP_PUBLIC_URL` | Exact externally visible HTTPS URL ending in `/mcp`. It is also the exact OAuth resource and audience. |
| `CLOCKIFY_MCP_OAUTH_ISSUER` | One canonical trusted HTTPS issuer. |
| `CLOCKIFY_MCP_OAUTH_JWKS_URL` | HTTPS JWKS endpoint used for JWT-shaped access tokens. Responses must use a JSON JWK-set media type and stay within 256 KiB. |
| `CLOCKIFY_MCP_OAUTH_JWT_ALGORITHMS` | Comma-separated asymmetric allowlist, such as `RS256`. |
| `CLOCKIFY_MCP_OAUTH_INTROSPECTION_URL` | HTTPS RFC 7662 endpoint for non-JWT tokens. Requests time out after five seconds; redirects and responses larger than 64 KiB are rejected. |
| `CLOCKIFY_MCP_OAUTH_CLIENT_ID` | OAuth client ID for `client_secret_basic` introspection. |
| `CLOCKIFY_MCP_OAUTH_CLIENT_SECRET_FILE` | Regular mode-`0600` file containing exactly one secret line. |
| `CLOCKIFY_MCP_OAUTH_AUTHORIZATION_ENDPOINT` | Authorization endpoint published in compatibility metadata. |
| `CLOCKIFY_MCP_OAUTH_TOKEN_ENDPOINT` | Token endpoint published in compatibility metadata. |
| `CLOCKIFY_MCP_KEYRING_FILE` | Regular mode-`0600` AES-256-GCM key-ring JSON file. |
| `CLOCKIFY_MCP_HOST_ALLOWLIST` | Optional exact comma-separated `hostname[:port]` values. The public URL host is always required. |
| `CLOCKIFY_MCP_ORIGIN_ALLOWLIST` | Optional exact comma-separated origins. A missing `Origin` is accepted; a present origin must match. |
| `CLOCKIFY_MCP_BIND_HOST` | Listen address; defaults to `127.0.0.1`. |
| `CLOCKIFY_MCP_PORT` | Listen port; defaults to `3000`. |
| `CLOCKIFY_MCP_MIGRATION_MODE` | `apply` or `verify`; defaults to `apply`. Use `verify` for a least-privilege runtime after a separate migrator applies the schema. |
| `CLOCKIFY_MCP_CLOCKIFY_TIMEOUT_SECONDS` | Per-attempt Clockify request deadline from 1 through 600 seconds; defaults to 180. Retry-safe reads can make more than one bounded attempt. |
| `CLOCKIFY_MCP_MAX_CONCURRENT_REQUESTS` | Process-local authenticated MCP admission limit from 1 through 10000; defaults to 64. An excess request receives `503` and `Retry-After: 1`. |
| `CLOCKIFY_MCP_TOOLS` | Same selector as stdio. Defaults to `lean`. The deprecated `CLOCKIFY_MCP_TOOL_CATEGORIES` alias adds groups. |
| `CLOCKIFY_MCP_READ_ONLY` | `true` or `false`; defaults to `false`. An empty value stops the start. In read-only mode no write is listed, found or run, whatever scopes a token carries. |
| `CLOCKIFY_MCP_DATABASE_URL_FILE` | Optional mode-`0600` PostgreSQL URL file. It is mutually exclusive with `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER`, `PGPASSFILE`, and `PGSSLMODE`. |
| `CLOCKIFY_MCP_DATABASE_CA_FILE` | Optional mode-`0600` PEM private-CA file, limited to 256 KiB. It is valid only with `sslmode=verify-full` or `PGSSLMODE=verify-full`. |
| `DATABASE_URL` | Rejected because it commonly exposes a database password through the process environment. Use `CLOCKIFY_MCP_DATABASE_URL_FILE`. |
| `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER` | Binary defaults: loopback (`127.0.0.1`), 5432, database named for the user, and OS user (`USER`), respectively. Compose sets `postgres`, 5432 and `clockify_mcp` for both names. |
| `PGPASSFILE` | Optional mode-`0600` PostgreSQL password file. `PGPASSWORD` is rejected. |
| `PGSSLMODE` | Unset uses the PostgreSQL driver default (TLS off). Compose sets `disable`. Accepted values are `disable`, `require` and `verify-full`. Use `verify-full` outside an isolated private network. |

A URL file may contain only the `sslmode` query parameter, using those same
three values. The service owns connection limits, query/statement/lock
timeouts, application name, UTF-8 client encoding, public-schema search path,
and non-replication mode. `PGOPTIONS`, `PGREPLICATION`, and every other
unlisted `PG*` setting are rejected; URL parameters cannot override policy.

The database pool uses at most ten connections per process, a five-second
connection timeout, and a 30-second idle timeout. An unexpected idle-client
error produces only a sanitized `service_dependency` log. The service does not
write the raw driver error. Capacity planning must reserve
`replica count × 10` connections plus space for administration, migration, and
backups.

The process stops admission, closes the listener, waits for admitted handlers,
closes MCP resources and PostgreSQL, and enforces a 25-second total
shutdown deadline. The supplied Compose service gives it 30 seconds before a
forced stop. Keep the platform termination grace period above 25 seconds.

### OAuth issuer setup

Configure the existing authorization server before starting the MCP service:

1. Register the exact `CLOCKIFY_MCP_PUBLIC_URL`, including `/mcp`, as the OAuth
   resource and audience. Do not use a host-only or wildcard audience.
2. Define the exact `clockify:read`, `clockify:write`, and `clockify:admin`
   scopes. A token scope never raises the principal's database grant ceiling.
3. Issue access tokens with one trusted `iss`, a nonempty `sub`, OAuth client
   ID, future expiry, exact audience/resource, and recognized scope list.
4. Publish an HTTPS JWKS endpoint and configure only approved asymmetric JWT
   algorithms. A JWT-shaped token that fails local verification is rejected and
   never retried through introspection.
5. For opaque tokens, expose an HTTPS RFC 7662 endpoint that accepts
   `client_secret_basic`. Put its client secret in the configured mode-`0600`
   file; redirects, timeouts, oversized responses, inactive tokens, and claim
   mismatches fail closed.

The service publishes protected-resource metadata and an OAuth compatibility
response. It does not register clients or provide an authorization server.

#### Key-ring format

The key ring is external to the image and database. Every value is canonical
base64 for exactly 32 random bytes. The active key is used for new writes; all
listed keys remain available for reads. Each key ID is immutable: never replace
its key material or reuse a retired ID.

```json
{
  "version": 1,
  "activeKeyId": "2026-08-a",
  "keys": {
    "2026-08-a": "BASE64_OF_32_RANDOM_BYTES"
  }
}
```

From `deploy/mcp-remote/oauth/`, provision the key ring and secret files from your secret manager. Generate each key from 32 random bytes and encode it as base64. Limit access before starting Compose:

```sh
umask 077
chmod 600 secrets/keyring.json secrets/oauth-client-secret secrets/postgres.pgpass secrets/postgres-password
```

Do not put access tokens, Clockify API keys, database passwords, or encryption
keys in argv, images, Compose environment values, logs, screenshots, or support
bundles.

### Database lifecycle

Run the checksum-verified migrations with the database-owner or migrator role
before provisioning users:

```sh
clockify115-mcp-admin db migrate
```

`CLOCKIFY_MCP_MIGRATION_MODE=apply` makes the HTTP binary apply migrations at
startup. This compatible default requires schema-write privileges. For
production, run the separate migration command and set the HTTP service to
`CLOCKIFY_MCP_MIGRATION_MODE=verify`. Verify mode checks the packaged migration
inventory, exact application-owned columns and defaults, primary/unique/foreign
key/check constraints, critical indexes, and checksums without data definition
language (DDL) privileges. An applied migration whose bytes no longer match its
stored SHA-256 checksum stops startup. Never edit an applied migration; add the
next numbered file.

Use a dedicated database. Separate the migration owner, runtime, and
administrator roles. The runtime needs only the following table privileges.
The column-level `UPDATE` grants permit the implementation's
`SELECT ... FOR UPDATE` row locks; the runtime does not issue an update against
those columns.

```sql
GRANT CONNECT ON DATABASE clockify_mcp TO mcp_runtime;
GRANT USAGE ON SCHEMA public TO mcp_runtime;
GRANT SELECT ON mcp_schema_migrations TO mcp_runtime;
GRANT SELECT ON mcp_principals, mcp_credentials TO mcp_runtime;
GRANT UPDATE (id) ON mcp_principals TO mcp_runtime;
GRANT SELECT, INSERT, DELETE ON mcp_confirmations TO mcp_runtime;
GRANT UPDATE (token_hash) ON mcp_confirmations TO mcp_runtime;
```

The offline administrator needs `SELECT`, `INSERT`, `UPDATE`, and `DELETE` on
the three data tables. The migration role must own the schema objects because
migrations can create and alter them. Do not give the HTTP runtime the migration
or administrator role. The Compose file uses one role to remain a small local
example; override its database identity when you apply this production split.

`/healthz` reports process liveness. `/readyz` stays unavailable until the
migration apply or verification step completes, PostgreSQL responds, and the
configured key ring contains every referenced key ID and can open a
representative credential and confirmation for each key. A missing retired key
or wrong key material therefore stops readiness before traffic. After startup,
every readiness refresh runs one bounded database query that rejects any
credential or confirmation key ID absent from this process's loaded key ring.
It does not load or decrypt ciphertext rows. Readiness checks are single-flight
and cache their result for one second to bound anonymous database work.

`make mcp-remote-proof` owns a uniquely labeled PostgreSQL volume and local
OAuth plus Clockify fixtures. It drives the real admin process through
stdin-only credential set and stored-credential validation. Its TLS OAuth
fixture proves real-socket JWKS and opaque introspection behavior,
redirect/timeout/oversize rejection, cross-client and cross-principal
confirmation isolation, database-owned five-minute expiry, migration-history
shape and checksum enforcement, custom-format dump/restore, restored credential
decryption, and the remaining successful admin CLI paths. Its `finally`
cleanup fails unless both its container and volume are absent.

`make mcp-remote-live-proof` is the separate credentialed composition gate.
It retains the local OAuth issuer and ephemeral database but replaces the fake
Clockify boundary with the exact fingerprint-pinned sacrificial workspace. It
provisions the Clockify key only through admin-CLI stdin, proves JWT and opaque
stateless calls, report App envelopes or exact entitlement recovery, DEMO
retry/cleanup, database row teardown, and a direct zero-leftover fallback
sweep. Run it serially with `make perfect-live`; neither gate deploys a service
or rotates the Clockify key.

Each principal may retain at most 256 active confirmation previews totaling
4 MiB. Each request removes at most 256 expired confirmations before it applies
those limits. A process-local maintenance task removes at most 10,000
more expired rows once per minute. Both paths use row locks with
`SKIP LOCKED`, so replicas cannot turn cleanup into one unbounded transaction.

The schema contains exactly four concerns: migration history, principals,
encrypted Clockify credentials, and encrypted confirmation previews. Back up
PostgreSQL and the external key ring as one recovery set. A database backup
without its matching key ring cannot recover API keys. Keep the OAuth client
secret in the deployment secret store, not in the database backup.

#### Backup and restore

1. Record the running image digest and active key ID.
2. Create a PostgreSQL custom-format backup with `pg_dump --format=custom`.
3. Back up the mode-`0600` key ring through the organization's secret-backup
   process.
4. Restore into an empty, access-controlled database with `pg_restore`.
5. Mount the matching key ring, verify migration checksums, and run
   `encryption status`.
6. Start one replica, require `/readyz` success, and validate one provisioned
   credential before returning traffic.

Confirmation rows expire after five minutes and may be discarded during
recovery. Credential rows and their key ring are the recovery-critical data.
The local remote proof verifies a custom-format `pg_dump`/`pg_restore` round
trip and exact credential decryption with the matching key ring. It does not
prove a platform backup schedule, retention policy, recovery point objective
(RPO), or recovery time objective (RTO). The owning platform must define and
test those values in its environment.

#### Rollback

Roll back by immutable image digest, not a mutable tag. First stop new traffic
and back up the database. A previous image is safe only when it understands all
already-applied migrations. Migration history is forward-only and
checksum-bound; never delete history rows or reverse schema manually. If
compatibility is uncertain, keep the new image stopped, restore the pre-change
database backup into a separate database, and validate there before switching.

### Provisioning and revocation

The admin CLI is the only administration surface. `db migrate` requires only
the PostgreSQL configuration needed by the separate migration owner. Principal,
credential, and encryption commands additionally require
`CLOCKIFY_MCP_OAUTH_ISSUER` and `CLOCKIFY_MCP_KEYRING_FILE`. Receipts contain
identifiers and revisions, never secrets or account email.

```sh
clockify115-mcp-admin principal grant --subject SUBJECT --grant read
clockify115-mcp-admin principal grant --subject SUBJECT --grant write
clockify115-mcp-admin principal grant --subject SUBJECT --grant admin
clockify115-mcp-admin principal disable --subject SUBJECT
clockify115-mcp-admin principal delete --subject SUBJECT
```

Each principal has one active workspace credential. Relinking atomically
replaces it, increments its revision, and invalidates outstanding confirmations.
Set `WORKSPACE` to the intended workspace ID. The API key is accepted only as one line on stdin. `credential set` authenticates
the current user and verifies access to the pinned workspace before committing.

```sh
secret-provider read clockify-key | \
  clockify115-mcp-admin credential set \
    --subject SUBJECT --workspace "$WORKSPACE" --region global

clockify115-mcp-admin credential validate --subject SUBJECT
clockify115-mcp-admin credential revoke --subject SUBJECT
```

Token scopes and database grants are both required. They do not imply one
another:

| Tool risk | Exact token scope | Database ceiling |
|---|---|---|
| `read` | `clockify:read` | `read`, `write`, or `admin` |
| `routine_write`, `business_write`, `external_side_effect` | `clockify:write` | `write` or `admin` |
| `privileged`, `destructive` | `clockify:admin` | `admin` |

Disabling or deleting a principal and revoking or replacing a credential clear
its outstanding confirmations. Bearer-token revocation remains the
authorization server's responsibility.

### Encryption rotation

Rotation is a two-stage all-replica rollout followed by bounded re-encryption:

1. Back up the database and current key ring.
2. Create the stage-one key ring: add the new 32-byte key, retain the old key,
   and keep the **old** ID as `activeKeyId`. Every replica is now capable of
   dual-read but continues old-key writes.
3. Distribute that exact stage-one secret revision and restart every replica.
   Require the deployment controller to report the rollout complete and every
   replica to pass `/readyz`. Readiness cannot attest an unused new key before a
   row references it, so the exact secret revision and completed rollout are
   mandatory evidence. Do not switch the active key or start rotation earlier.
4. Run `clockify115-mcp-admin encryption status` with the same stage-one key
   ring.
5. Create the stage-two key ring with the same two keys and set the **new** ID
   as `activeKeyId`. Distribute that exact secret revision, restart every
   replica, and require the rollout complete with every replica ready. During
   this rollout, replicas that still write with the old key can read new-key
   rows because stage one already gave every replica both keys.
6. Run `clockify115-mcp-admin encryption status` with the stage-two key ring,
   then run `clockify115-mcp-admin encryption rotate --batch-size 100`.
7. Run `encryption status` again. Require zero rows on the old key and confirm
   that it appears in `retireableKeyIds`.
8. Remove the old key from every key-ring file, restart all replicas, and
   require the rollout complete with every replica ready.

Run exactly one rotation command. A PostgreSQL advisory lock rejects a second
coordinator while rotation is active. The coordinator uses bounded
transactions and `FOR UPDATE SKIP LOCKED`, so it releases row locks between
batches. Never retire a key merely because one replica reports the new key
active.

### Health, logs, and incident response

Endpoints are deliberately small:

- `GET /healthz`: process is serving requests.
- `GET /readyz`: migration state, PostgreSQL, and ongoing stored-ciphertext key
  coverage are ready. The bounded database check is single-flight and cached
  for one second.
- `POST /mcp`: authenticated stateless MCP request.
- `GET /.well-known/oauth-protected-resource/mcp`: RFC 9728 metadata.
- `GET /.well-known/oauth-authorization-server`: compatibility metadata.

Every request needs an allowed `Host`, including a local health probe:

```sh
curl --fail --header 'Host: mcp.example.internal' \
  http://127.0.0.1:3000/healthz
```

Both Compose readiness probes use `node:http` to connect to loopback and send
the first configured allowlisted Host. A public-host-only allowlist works
without adding a loopback hostname.

All other paths return 404; unsupported methods return 405. MCP, health, and
ready responses are `Cache-Control: no-store`; metadata is bounded public cache
data. Modern responses do not issue `Mcp-Session-Id`, and GET/DELETE are not MCP
session controls.

#### Tool surface selection

Set `CLOCKIFY_MCP_TOOLS` to `lean` (default), `full`, or a selection such as
`lean,reports,tags`. HTTP and stdio share this selector. The deprecated
`CLOCKIFY_MCP_TOOL_CATEGORIES` alias adds deployment groups. Host or proxy
operators can configure the `x-clockify-tool-categories` header to advertise
additional groups on a request. The header preserves every deployment-selected
tool. The list has private MCP cache scope and the HTTP response uses
`Cache-Control: no-store`. Search and both executors work with the host's
original headers. An invalid deployment selection fails startup.

`CLOCKIFY_MCP_READ_ONLY=true` narrows any selection to reads for every caller.
The request header can add read groups to it and nothing else.

Header and category-alias values are comma-separated, trimmed and lowercased,
with at most 256 characters and 1 through 24 tokens. Each name matches `[a-z_]{1,32}` and may carry a `category:` or `group:` qualifier.
Allowed tokens are the 7 coarse categories, the 21 domain resource groups,
`workflow` (workflow tools only; workflow tools are always advertised), and
`all` (full surface, no filter). When a name is both a category and a resource
group (`projects`, `scheduling`, `reports`), the bare selector includes the category. Use `group:reports` to select just the five interactive report tools:

| Category | Resource groups (`clockify_<prefix>` domain tools) |
|---|---|
| `time` | `entries` (`entries_`, 7), `timer` (`timer_`, 2), `approvals` (`approvals_`, 6) |
| `projects` | `projects` (`projects_`, 11), `clients` (`clients_`, 5), `tasks` (`tasks_`, 6), `tags` (`tags_`, 5), `custom_fields` (`custom_fields_` 4, `project_custom_fields_` 3) |
| `billing` | `invoices` (`invoices_`, 14), `expenses` (`expenses_`, 10) |
| `people` | `users` (`users_` 6, `member_profile_` 2), `groups` (`groups_`, 8), `time_off` (`time_off_`, 18), `holidays` (`holidays_`, 5) |
| `scheduling` | `scheduling` (`scheduling_`, 8) |
| `reports` | `reports` (`reports_`, 5), `shared_reports` (`shared_reports_`, 5) |
| `admin` | `webhooks` (`webhooks_`, 7), `audit_log` (`audit_log_`, 1), `entity_changes` (`entity_changes_`, 1), `workspace` (`workspace_`, 1) |

The header is inspected after authentication succeeds. Any invalid
header value returns HTTP `400` `{"error":"invalid_tool_categories"}` (logged
under the existing `invalid_request` failure code) before context resolution.
Neither the header value nor the `CLOCKIFY_MCP_TOOL_CATEGORIES` value is logged,
and the raw header is never forwarded into the SDK handler. Search returns schemas and entry points for hidden
targets. Call the read or write executor with the target name and arguments.
OAuth scopes and the stored grant ceiling are checked for the target itself.

Stderr contains one-line JSON request logs with request ID, method, route,
status, duration, coarse authentication outcome, and one allowlisted failure
code. Lifecycle phases are `starting`, `migrating` or
`verifying_migrations`, `validating_encryption`, `ready`, `draining`,
`stopped`, and `fatal`. A PostgreSQL idle-client error produces a sanitized
`service_dependency` event. Expired-confirmation cleanup produces a bounded
`service_maintenance` event only when it removes rows or fails. Logs exclude
bearer tokens, subjects, Clockify keys, request bodies, previews, raw database
errors, and error objects. Preserve `x-request-id` when it is safe ASCII; the
service generates a UUID otherwise.

Fatal lifecycle events use one stable allowlisted `failure` value:
`invalid_configuration`, `postgresql_initialization_failed`,
`secret_loading_failed`, `oauth_initialization_failed`,
`listener_initialization_failed`, `migration_apply_failed`,
`migration_verification_failed`, `encryption_validation_failed`,
`runtime_failure`, `shutdown_failed`, or `shutdown_timeout`. These codes are
safe alert dimensions; no raw exception text accompanies them.

Alert on sustained 5xx responses, readiness failure, repeated authentication
unavailability, repeated `overloaded` failures, migration checksum failure,
`idle_client_error`, failed confirmation cleanup, database pool exhaustion,
and Clockify rate-limit receipts. During an incident:

1. Remove the instance from traffic and retain structured logs.
2. Revoke affected OAuth tokens at the issuer.
3. Disable the affected principal or revoke its Clockify credential.
4. Rotate a potentially exposed Clockify API key in Clockify, then relink it by
   stdin.
5. Rotate the database encryption key if its material may have been exposed.
6. Validate zero plaintext secrets in database extracts and support artifacts.

### Local proof and deployment acceptance

Use Node 22.13 or newer. The remote integration proof owns and removes a
digest-pinned ephemeral PostgreSQL container and local OAuth fixture:

```sh
make mcp-remote-proof
make mcp-remote-live-proof  # credentialed sacrificial-workspace acceptance
make mcp-container-smoke
make mcp-container-service-proof
make mcp-gates
make mcpb-smoke
make pack-smoke
```

The container-service proof starts two independent non-root replicas of the
exact built image against one digest-pinned PostgreSQL database and synthetic
OAuth fixture. It alternates JWT and opaque stateless discovery across both
replicas, and proves that a confirmation issued on one replica is visible on
the other. Wrong business arguments from the same principal and OAuth client
burn that owner's token without dispatching a Clockify mutation; another
principal or client can neither read nor burn it. The surviving replica remains
ready for both token forms.

The same proof holds a credential read behind a PostgreSQL lock, sends SIGTERM
to the replica with the admitted request, and requires that request to finish
with HTTP 200 before the drain deadline while new admission stops. It also
retains migration apply/verify separation, readiness, deterministic
startup-failure precedence, ordered lifecycle events, and zero owned
containers or temporary files after cleanup.

`make perfect-fast` intentionally excludes containerized remote proof. A
deployment is accepted only after the chosen immutable image digest, restored
secret files, migration status, `/readyz`, OAuth issuer metadata, JWT and opaque
token paths, all three authorization ceilings, and credential revocation have
been exercised in that environment.
