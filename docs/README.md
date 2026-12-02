# Documentation Index

Product docs, generated truth surfaces, and the small set of machine-read
contracts that the gates enforce. Start with the surface you use.

See the [MCP host compatibility guide](./mcp-host-compatibility.md) for client setup and Reports App support.

## Start here

| I want to… | First read |
|---|---|
| Use the **SDK** (`clockify-sdk-ts-115`) | [SDK README](../wrapper/README.md) — install, auth, pagination, typed errors, webhooks, the `client.fetch()` escape hatch |
| Use the **CLI** (`@apet97/clockify-cli-115`) | [CLI README](../cli/README.md) — `clockify115` / `clk115` commands, output modes, config precedence, `clk115 api` |
| Run the **MCP server** (`@apet97/clockify-mcp-115`) | [MCP README](../mcp/README.md) — transports, guide resources, dry-run + `confirm_token` write safety |

Then:

- [`../examples/README.md`](../examples/README.md) — every user job with its SDK script, CLI command and MCP tool.
- [`cookbook.md`](./cookbook.md) — compile-checked SDK helper snippets (ensure, resolve, money, dates, reports, bulk).
- [`migration-guide.md`](./migration-guide.md) — what changed in each recent major and what replaces it.
- [`troubleshooting.md`](./troubleshooting.md) and [`error-codes.md`](./error-codes.md) — every stable error code with recovery steps (generated).
- [`api-behavior.md`](./api-behavior.md) — what the live API does that its documentation does not say, and the helper for it.

## Operating the repo

| Document | Purpose |
|---|---|
| [`quality-gates.md`](./quality-gates.md) | What `contract-gates`, `release-proof`, `perfect-fast`, `perfect-full`, and the live targets run. |
| [`../formal/README.md`](../formal/README.md) | TLA+ models and pinned TLC runner (`make formal-verify`) for SDK request lifecycle, composition, CLI batch, remote key admission, confirmations, read-only deployments, write recovery, and HTTP drain. |
| [`maintainer-notes.md`](./maintainer-notes.md) | Traps: gates, counts, live evidence, mutation floors, write safety, API behavior, pack snapshots. |
| [`maintenance-playbook.md`](./maintenance-playbook.md) | Procedures: key rotation, dependency and spec bumps, Clockify API drift, the live-evidence campaign, rollback. |
| [`live-tests.md`](./live-tests.md) | Sandbox-only live proof: env vars, workspace confirmation, cleanup. |
| [`mcp-remote-operations.md`](./mcp-remote-operations.md) | Remote MCP deployment with caller API keys, plus advanced OAuth and PostgreSQL operations. |
| [`releasing.md`](./releasing.md) | Prepare, prove, tag and check a release. |
| [`security-threat-model.md`](./security-threat-model.md) | SDK/CLI/MCP threats and their mitigations. |
| [`openapi-source-lock-policy.md`](./openapi-source-lock-policy.md) | How the corrected OpenAPI is pinned to an exact public commit of this repository. |
| [`decisions/`](./decisions/) | Architecture decision records (generated-core boundary, sandbox-only live proof, local generator, corrected-spec source). |

## Generated truth surfaces

Regenerate with the listed target; the paired `*-drift` / check target in
`contract-gates` fails if the committed copy is stale.

| Surface | Regenerate | Content |
|---|---|---|
| [`openapi-operations.md`](./openapi-operations.md) / [`openapi-operations.json`](./openapi-operations.json) | `make openapi-operations` | All 175 operations in the corrected OpenAPI. |
| [`operation-parity.md`](./operation-parity.md) / [`operation-parity.json`](./operation-parity.json) | `make operation-parity` | OpenAPI ↔ SDK ↔ CLI ↔ MCP parity. |
| [`product-surface.json`](./product-surface.json) | `make product-surface` | Package, workflow, and root-gate matrix. |
| [`mcp-tool-manifest.json`](./mcp-tool-manifest.json) / [`mcp-tool-schemas.json`](./mcp-tool-schemas.json) | `make mcp-tool-manifest` / `make mcp-tool-schemas` | Runtime-introspected MCP tool list and input schemas. |
| [`spec-diff-official.md`](./spec-diff-official.md), [`spec-confidence.md`](./spec-confidence.md) | `make official-openapi-report` | Official-vs-corrected OpenAPI drift and confidence. |
| [`error-codes.md`](./error-codes.md) / [`troubleshooting.md`](./troubleshooting.md) | `make error-docs` / `make troubleshooting` | From [`error-codes.json`](./error-codes.json). |

## Machine-read contracts

These JSON files are inputs to a checker or to package code; edit them only
alongside the behavior they pin.

| File | Read by |
|---|---|
| [`package-contract.json`](./package-contract.json) | `check-package-contract`, `repo-doctor` |
| [`sdk-public-api.json`](./sdk-public-api.json) | `check-sdk-public-api`, `wrapper/scripts/verify-dual-build.mjs` |
| [`cli-commands.json`](./cli-commands.json), [`cli-write-safety-contract.json`](./cli-write-safety-contract.json) | CLI completions/exit-code tests, `check-cli-contract`, `check-cli-write-safety` |
| [`mcp-tools.json`](./mcp-tools.json) | MCP discovery, `check-mcp-contract` |
| [`env-contract.json`](./env-contract.json) | `check-env-contract`, support bundle |
| [`fixture-mock-parity-map.json`](./fixture-mock-parity-map.json), [`replay-fixtures-contract.json`](./replay-fixtures-contract.json) | fixture and replay gates |
| [`service-routing-matrix.json`](./service-routing-matrix.json) | `service-routing-matrix`, `wrapper/tests/routing-matrix-equality.test.ts` |
| [`coverage-contract.json`](./coverage-contract.json), [`mutation-score-contract.json`](./mutation-score-contract.json) | coverage floors and Stryker score floors |
| [`performance-budgets.json`](./performance-budgets.json), [`consumer-cast-budget-contract.json`](./consumer-cast-budget-contract.json) | `performance-budgets`, `consumer-cast-budget` |
| [`openapi-source-lock.json`](./openapi-source-lock.json), [`live-sandbox-fingerprint.json`](./live-sandbox-fingerprint.json), [`live-evidence-currentness-contract.json`](./live-evidence-currentness-contract.json) | source-lock and live-evidence gates |
| [`ci-contract.json`](./ci-contract.json) | `check-ci-contract` (workflow inventory, pins, permissions, step order, release Node binding) |
| [`docs-counts-contract.json`](./docs-counts-contract.json) | `check-docs-counts` (cross-source counts, stale-count denylist) |
