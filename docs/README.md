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

- [`install-personas.md`](./install-personas.md) — which install path fits you, and the mock vs. live boundary.
- [`quickstart-receipt.md`](./quickstart-receipt.md) — a diagnostics-first first run with no live calls.
- [`workflow-cookbook.md`](./workflow-cookbook.md) — cross-surface recipes (set up work, log it, invoice a client, review a timesheet).
- [`cookbook.md`](./cookbook.md) — compile-checked SDK helper snippets (ensure, resolve, money, dates, reports, bulk).
- [`migration-guide.md`](./migration-guide.md) — package naming, import, auth, CLI, and MCP migration notes.
- [`troubleshooting.md`](./troubleshooting.md) and [`error-codes.md`](./error-codes.md) — every stable error code with recovery steps (generated).
- [`api-behavior.md`](./api-behavior.md) — what the live API does that its documentation does not say, and the helper for it.
- [`../spec/evidence/discrepancies.md`](../spec/evidence/discrepancies.md) — the live-verified Clockify wire-shape evidence ledger.

## Operating the repo

| Document | Purpose |
|---|---|
| [`quality-gates.md`](./quality-gates.md) | What `contract-gates`, `release-proof`, `perfect-fast`, `perfect-full`, and the live targets run. |
| [`../formal/README.md`](../formal/README.md) | TLA+ models and pinned TLC runner (`make formal-verify`) for SDK request lifecycle, composition, CLI batch, remote key admission, confirmations, read-only deployments, write recovery, and HTTP drain. |
| [`maintainer-notes.md`](./maintainer-notes.md) | Running gates cleanly, generated-path boundaries, live-evidence re-attestation, release ordering. |
| [`maintenance-playbook.md`](./maintenance-playbook.md) | Routine upkeep: dependency and generator bumps, Clockify API drift, release rehearsal, rollback. |
| [`live-tests.md`](./live-tests.md) | Sandbox-only live proof: env vars, workspace confirmation, cleanup. |
| [`mcp-remote-operations.md`](./mcp-remote-operations.md) | Remote MCP deployment with caller API keys, plus advanced OAuth and PostgreSQL operations. |
| [`support-runbook.md`](./support-runbook.md) | Triage path and the redacted support bundle (`node scripts/create-support-bundle.mjs`). |
| [`release-readiness-checklist.md`](./release-readiness-checklist.md) | Evidence to collect before a tag. |
| [`risk-register.md`](./risk-register.md) | Known limitations and open risks. |
| [`security-threat-model.md`](./security-threat-model.md) | SDK/CLI/MCP threats and their mitigations. |
| [`decisions/`](./decisions/) | Architecture decision records (corrected-spec source, generated-core boundary, no default publish, sandbox-only live proof, local generator, MCP tool scope). |

## Product rules and policies

| Document | Purpose |
|---|---|
| [`axioms.md`](./axioms.md) | Durable SDK/CLI/MCP product rules (each row is asserted by `wrapper/tests/axioms-checklist.test.ts`). |
| [`product-north-star.md`](./product-north-star.md) | Final-state quality bar. |
| [`naming-taxonomy-policy.md`](./naming-taxonomy-policy.md) | One Clockify vocabulary across SDK, CLI, MCP, and docs. |
| [`compatibility-policy.md`](./compatibility-policy.md) / [`breaking-change-review-policy.md`](./breaking-change-review-policy.md) | Public compatibility rules and replacement-first breaking changes. |
| [`config-precedence-policy.md`](./config-precedence-policy.md) | Flag, env, rc-file, and base-URL override precedence. |
| [`dependency-policy.md`](./dependency-policy.md) | Local codegen tooling, runtime floors, dependency update rules. |
| [`ci-policy.md`](./ci-policy.md) | Workflow roles, CI safety rules, tag-only release posture, trusted publishing. |
| [`cli-write-safety-policy.md`](./cli-write-safety-policy.md) / [`mcp-write-safety-policy.md`](./mcp-write-safety-policy.md) | Write-safety rules for CLI commands and MCP tools. |
| [`receipts-policy.md`](./receipts-policy.md) / [`receipt-examples.md`](./receipt-examples.md) | Cross-surface receipts and golden examples. |
| [`schema-quality-policy.md`](./schema-quality-policy.md) | OpenAPI model-quality rules. |
| [`service-routing-matrix-policy.md`](./service-routing-matrix-policy.md) | Evidence-backed service host routing. |
| [`snippet-compile-policy.md`](./snippet-compile-policy.md) / [`snippet-method-parity-policy.md`](./snippet-method-parity-policy.md) | README snippets pinned to compiled examples and real generated methods. |
| [`operation-coverage-policy.md`](./operation-coverage-policy.md) | Operation coverage thresholds. |
| [`openapi-source-lock-policy.md`](./openapi-source-lock-policy.md) | How the corrected OpenAPI is pinned to an exact public commit of this repository. |
| [`acceptance-scenarios.md`](./acceptance-scenarios.md) / [`examples-matrix.md`](./examples-matrix.md) | User journeys and the cross-surface examples matrix. |
| [`mcp-backlog.md`](./mcp-backlog.md) | MCP tool candidates deferred by ADR 0006. |

## Generated truth surfaces

Regenerate with the listed target; the paired `*-drift` / check target in
`contract-gates` fails if the committed copy is stale.

| Surface | Regenerate | Content |
|---|---|---|
| [`openapi-operations.md`](./openapi-operations.md) / [`openapi-operations.json`](./openapi-operations.json) | `make openapi-operations` | All 175 operations in the corrected OpenAPI. |
| [`operation-parity.md`](./operation-parity.md) / [`operation-parity.json`](./operation-parity.json) | `make operation-parity` | OpenAPI ↔ SDK ↔ CLI ↔ MCP parity. |
| [`operation-dispositions.json`](./operation-dispositions.json) | `make operation-parity` | Every operation's codegen reachability, naming class, and evidence ids. |
| [`operation-evidence-map.json`](./operation-evidence-map.json) | `make operation-parity` | Derived 175-row evidence audit joined to [`operation-evidence-anchor-inventory.json`](./operation-evidence-anchor-inventory.json). |
| [`product-surface.md`](./product-surface.md) / [`product-surface.json`](./product-surface.json) | `make product-surface` | Package, workflow, and root-gate matrix. |
| [`mcp-tool-manifest.json`](./mcp-tool-manifest.json) / [`mcp-tool-schemas.json`](./mcp-tool-schemas.json) | `make mcp-tool-manifest` / `make mcp-tool-schemas` | Runtime-introspected MCP tool list and input schemas. |
| [`spec-diff-official.md`](./spec-diff-official.md), [`spec-confidence.md`](./spec-confidence.md), [`live-evidence-index.md`](./live-evidence-index.md) | `make official-openapi-report` | Official-vs-corrected OpenAPI drift and confidence. |
| [`error-codes.md`](./error-codes.md) / [`troubleshooting.md`](./troubleshooting.md) | `make error-docs` / `make troubleshooting` | From [`error-codes.json`](./error-codes.json). |

## Machine-read contracts

These JSON files are inputs to a checker or to package code; edit them only
alongside the behavior they pin.

| File | Read by |
|---|---|
| [`package-contract.json`](./package-contract.json) | `check-package-contract`, `repo-doctor` |
| [`sdk-public-api.json`](./sdk-public-api.json) | `check-sdk-public-api`, `wrapper/tests/dual-build.test.ts` |
| [`cli-commands.json`](./cli-commands.json), [`cli-contract.json`](./cli-contract.json), [`cli-write-safety-contract.json`](./cli-write-safety-contract.json) | CLI completions/exit-code tests, `check-cli-contract`, `check-cli-write-safety` |
| [`mcp-tools.json`](./mcp-tools.json), [`mcp-contract.json`](./mcp-contract.json), [`mcp-write-safety-contract.json`](./mcp-write-safety-contract.json) | MCP discovery, `check-mcp-contract`, `check-mcp-write-safety` |
| [`env-contract.json`](./env-contract.json) | `check-env-contract`, support bundle |
| [`mock-clockify-contract.json`](./mock-clockify-contract.json), [`fixture-mock-parity-map.json`](./fixture-mock-parity-map.json), [`replay-fixtures-contract.json`](./replay-fixtures-contract.json) | mock, fixture, and replay gates |
| [`service-routing-matrix.json`](./service-routing-matrix.json) | `service-routing-matrix`, `wrapper/tests/routing-matrix-equality.test.ts` |
| [`coverage-contract.json`](./coverage-contract.json), [`mutation-score-contract.json`](./mutation-score-contract.json) | coverage floors and Stryker score floors |
| [`performance-budgets.json`](./performance-budgets.json), [`consumer-cast-budget-contract.json`](./consumer-cast-budget-contract.json) | `performance-budgets`, `consumer-cast-budget` |
| [`openapi-source-lock.json`](./openapi-source-lock.json), [`live-sandbox-fingerprint.json`](./live-sandbox-fingerprint.json), [`live-evidence-currentness-contract.json`](./live-evidence-currentness-contract.json) | source-lock and live-evidence gates |
| [`ci-contract.json`](./ci-contract.json) | `check-ci-contract` (workflow pins, permissions, step order, release Node binding) |
| [`docs-counts-contract.json`](./docs-counts-contract.json) | `check-docs-counts` (cross-source counts, stale-count denylist) |
