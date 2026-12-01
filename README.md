# Clockify TypeScript SDK · CLI · MCP

An **unofficial, community-built** TypeScript toolkit for [Clockify](https://clockify.me/) in
three install-and-go layers — an **SDK**, a **CLI**, and an **MCP server**. The published
OpenAPI and the live API disagree in a few dozen places; each one this toolkit works around
is written down with the evidence behind it — and where that evidence is a document rather
than a live probe, the entry says so. Read
[`spec/evidence/discrepancies.md`](./spec/evidence/discrepancies.md).

> Not affiliated with, endorsed by, or sponsored by CAKE.com or Clockify. "Clockify" is a
> trademark of CAKE.com, used here only nominatively to identify the public API these packages
> integrate against; the `-115` / `115` suffixes are deliberate trademark distance. See
> [NOTICE.md](./NOTICE.md).

> **MCP 7.0.0 and later:** the package ships the MCP `2026-07-28` transport,
> authenticated stateless HTTP service, administration CLI, and Reports App
> described below. The remote service is self-hosted; this repository does not
> operate a public Clockify MCP endpoint.

## Pick your layer

| Package | What it is | Reach for it when… |
|---|---|---|
| **`clockify-sdk-ts-115`** ([docs](./wrapper/README.md)) | SDK — 33 resource modules, 175 generated operations (149 explicit + 26 operationId-derived), dual ESM/CJS | You call Clockify from Node/TypeScript and want typed errors, pagination, webhooks, and OTel hooks. |
| **`@apet97/clockify-cli-115`** ([docs](./cli/README.md)) | CLI — the `clk115` / `clockify115` binaries | You want time tracking and admin from the terminal or scripts: every API operation, batches, webhooks, and `table`/`json`/`ndjson`/`csv` output. |
| **`@apet97/clockify-mcp-115`** ([docs](./mcp/README.md)) | MCP server — 165 tools, local stdio or authenticated stateless HTTP, plus a Reports App | You want an AI agent or MCP host to drive Clockify safely, with dry-run + confirm-token writes. |

The CLI and MCP packages use the personal `@apet97` npm scope. The SDK is unscoped. The install commands below install the published versions. To try the versions in this checkout before publication, use the [local tarball instructions](./docs/install-personas.md#1-local-tarball-user-default).

## Get started

**1 · Get your credentials (once).** In Clockify, open **Profile → API** and generate an API
key, then copy your **Workspace ID** from the workspace URL
(`app.clockify.me/workspaces/<workspaceId>/…`).

```sh
export CLOCKIFY_API_KEY=...        # your Clockify API key
export CLOCKIFY_WORKSPACE_ID=...   # the workspace to act on
```

**2 · Pick a layer and run it.**

### 🖥️ CLI — the fastest way to try it

```sh
npm i -g @apet97/clockify-cli-115        # installs the clk115 + clockify115 binaries
clk115 auth login                        # keeps the key in the OS keychain, instead of the two variables

clk115 status                                  # who am I, which workspace, any running timer?
clk115 start "WIP refactor" --project "Acme"   # resolves the project name to an id for you
clk115 operations list archive a project       # finds the operation when no command fits
clk115 batch @rows.ndjson --dry-run            # checks every row before anything is sent
clk115 --help                                  # every command and flag
```

### 📦 SDK — call Clockify from TypeScript

```sh
npm i clockify-sdk-ts-115
```

```ts
import { createClockifyClient } from "clockify-sdk-ts-115";

const clockify = createClockifyClient();
const workspaceId = process.env.CLOCKIFY_WORKSPACE_ID!;

const projects = await clockify.projects.list({ workspaceId, "page-size": 50 });
```

Auth, pagination, typed errors, webhooks, and observability hooks are documented in the
[SDK README](./wrapper/README.md); runnable scripts live in [`examples/`](./examples/README.md).
Small subpaths do the rest: `/resolve` turns a **name** into an id, `/dates` turns `"yesterday"` into
the instants the API wants, `/updates` changes one field without resetting the others, and
`/operations` searches, checks and calls any operation by name.

### 🤖 MCP server — let an AI agent drive Clockify

```sh
npm i -g @apet97/clockify-mcp-115        # provides the clockify115-mcp binary
```

With the CLI installed, the key stays in the keychain: `claude mcp add clockify -- clk115 auth exec -- clockify115-mcp`.
Or add it to your MCP client (Claude Desktop, or any `mcpServers` config):

```jsonc
{
  "mcpServers": {
    "clockify": {
      "command": "clockify115-mcp",
      "env": { "CLOCKIFY_API_KEY": "...", "CLOCKIFY_WORKSPACE_ID": "..." }
    }
  }
}
```

Call `clockify_status` first; read the `clockify://guide/which-tool` resource to route a request
to the right tool. Risky writes preview with `dry_run: true` and commit with the returned
`confirm_token`; `CLOCKIFY_MCP_READ_ONLY=true` leaves writes out altogether. For a one-click
Claude Desktop `.mcpb` bundle, see the [MCP README](./mcp/README.md).

The self-hosted `clockify115-mcp-http` service runs in one container. Send your
own Clockify key and workspace with each request. The default lean list has 25
tools. Use `clockify_tools_search`, then call the returned workflow,
`clockify_tools_read` or `clockify_tools_write`. Set `CLOCKIFY_MCP_TOOLS=full`
for direct access to the entire catalog. Operators who need OAuth can deploy
the separate PostgreSQL configuration and provision principals with
`clockify115-mcp-admin`. See the [remote operations guide](./docs/mcp-remote-operations.md)
and [host compatibility guide](./docs/mcp-host-compatibility.md).

### 🤝 Agents and automation

Claude Code gets the skills and the MCP server as one plugin:

```
/plugin install clockify115 --marketplace apet97/clockify-ts-sdk
```

Other agents: `clk115 skill install --dir <folder>`, or point them at [`llms.txt`](./llms.txt). The
[recipes](./docs/recipes.md) cover webhook receivers, nightly exports, bulk imports and agent setup, and
[API behavior](./docs/api-behavior.md) lists what the live API does that its documentation does not say.

## Build from source / contribute

The three packages are npm workspaces; the SDK source is generated locally from the corrected
OpenAPI snapshot — deterministic and offline (no Docker, Fern, hosted generator, or Clockify
credentials):

```sh
git clone https://github.com/apet97/clockify-ts-sdk.git
cd clockify-ts-sdk
node scripts/repo-doctor.mjs   # run this first: no-network repo-shape check, fails fast and clearly
npm ci                         # install all three workspaces
make sdk-codegen               # generate output/ts-sdk/** and sync wrapper/src/**
make perfect-fast              # local runtime/package proof: type-check, build, smoke, tests
```

`node scripts/repo-doctor.mjs` runs no network, git, or build steps — it just confirms the repo
shape (Node 22.13+, the three workspaces, the local-generator wiring) so a fresh clone fails fast
before `npm ci`. The first five rows need no Clockify credentials (`release-proof` reads the
published npm baselines); the last two need a dedicated sandbox workspace:

| Gate | What it proves |
|---|---|
| `make contract-gates` | CI-enforced offline suite: API truth, packages, MCP/CLI contracts, security, release workflows, docs; run before push |
| `make release-proof` | Breaking-change type-check, operation coverage, consumer cast budget, published-surface diff, live-evidence currentness (release-blocking; red until a fresh approved sandbox campaign) |
| `make perfect-fast` | SDK/CLI/MCP runtime and package proof with npm registry audit and packed-consumer install. Uses no live Clockify credentials. |
| `make perfect-full` | Runs `contract-gates` and `release-proof`, **and** adds slower proof: codegen and build determinism, packed-consumer smoke, coverage, and mutation-workflow wiring |
| `make formal-verify` | TLA+ / TLC model checks for SDK request lifecycle, work-package composition, CLI batches, remote key admission, confirmations, read-only deployments, write recovery, and HTTP drain (`formal/`) |
| `make perfect-live` | Separate explicit sandbox cleanup proof (needs a dedicated sandbox workspace `CLOCKIFY_API_KEY`) |
| `make mcp-remote-live-proof` | Separate authenticated HTTP/OAuth/PostgreSQL acceptance against the same confirmed sandbox workspace |

`make help` lists every focused gate. The contribution workflow, contract system, and
spec/generator relationship are in [`CONTRIBUTING.md`](./CONTRIBUTING.md); the full
documentation index is [`docs/README.md`](./docs/README.md). This repository is the source of
the corrected OpenAPI in `spec/corrected/`;
[`spec/corrected/local-spec-provenance.json`](./spec/corrected/local-spec-provenance.json)
records its bytes and where it came from.

## Layout

```
clockify-ts-sdk/
├── wrapper/   clockify-sdk-ts-115        — the SDK package
├── cli/       @apet97/clockify-cli-115   — the CLI package
├── mcp/       @apet97/clockify-mcp-115   — local/remote MCP and Reports App
├── deploy/    portable deployment examples
├── examples/  runnable SDK / CLI / MCP examples
├── formal/    TLA+ models and pinned TLC runner (make formal-verify)
├── spec/      corrected + official OpenAPI snapshots and the evidence ledger
├── scripts/   local generator + contract checkers
├── docs/      product docs, policies, and generated truth surfaces (see docs/README.md)
└── Makefile   one-command local / full / live gates
```

## Status

| Package | Version | Surface |
|---|---|---|
| `clockify-sdk-ts-115` | 7.0.0 | 33 resource modules, 175 generated operations (149 explicit + 26 operationId-derived), dual ESM/CJS, typed multi-service routing, pagination, webhook verification, typed errors, scoped clients, OTel/health/rate-limit helpers, name/date resolution, safe updates, an operation catalog |
| `@apet97/clockify-cli-115` | 7.0.0 | 84 commands incl. CRUD for `projects`/`clients`/`tags`/`tasks`/`expenses`, `reports`, `shared-reports`, `users`, every operation by name, NDJSON batches, webhook receiving and recovery, a raw `api`, keychain profiles, `--region`/`--subdomain` routing, `table`/`json`/`ndjson`/`csv` output, recovery hints, shell completion |
| `@apet97/clockify-mcp-115` | 8.0.0 | 165 tools (25 workflow + 140 domain), dual-era stdio, stateless authenticated HTTP, read-only deployments, Reports App, guide resources, `changed`/`next` envelopes, dry-run confirmation |

**Upgrading these three packages together.** Install SDK 6 alongside CLI 6 or MCP 7. Check money rounding and redirect error handling in SDK callers, exit-code handling in CLI scripts, and the tool selector and authentication mode in MCP hosts. The [migration guide](./docs/migration-guide.md) gives the previous and current behavior and the settings for retaining the full MCP catalog or an existing OAuth deployment.

Two defaults are worth knowing either way. **Routing:** a typed `routing`
option selects a region, workspace subdomain, or per-service host; only the
`global` profile is live-confirmed, so anything else needs an explicit
`acknowledgeUnconfirmedRegion: true`. **Retries are read-only:** `PUT` and
`DELETE` are not auto-retried, because a failure after a mutation is ambiguous
— opt in with `retryMutationMethods: true`. Both are covered in
[`wrapper/README.md`](./wrapper/README.md).

Release history is in each package's `CHANGELOG.md`.

## License

MIT. See [`SECURITY.md`](./SECURITY.md) for vulnerability reporting.
