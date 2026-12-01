# Quality Gates

Every gate here executes product code, parses real package/workflow/spec
artifacts, or compares generated output against its generator. There are no
gates that only check that other gates exist.

Run aggregates serially (no `-j`) with credentials blanked, e.g.
`CLOCKIFY_API_KEY= CLOCKIFY_WORKSPACE_ID= make contract-gates`.

## Aggregates

| Command | Runs | Network |
|---|---|---|
| `make contract-gates` | Every offline check listed below (CI `contracts` job, every release workflow). Builds the SDK once for the MCP manifest. | No |
| `make release-proof` | `breaking-typecheck`, `operation-coverage-run`, `consumer-cast-budget-run`, `published-surface-diff`, `live-evidence-currentness` (every release workflow; see below). | npm registry (published baselines) |
| `make perfect-fast` | `scripts/verify.mjs fast`: SDK codegen + drift + fixture tests, generator comparison, lint, type-check, all package tests, builds, MCP manifest and write-safety, pack snapshots, `npm audit` exceptions, performance budgets last. | npm audit |
| `make perfect-full` | `contract-gates` + `release-proof` + `scripts/verify.mjs full` (adds codegen/build determinism, packed-consumer smoke, size ceilings, coverage floors, mutation-CI wiring). | Yes |
| `make formal-verify` | `node formal/verify.mjs` when present; prints SKIPPED otherwise. | No |

`scripts/lib/verify-plan.mjs` is the only command list for `perfect-fast` and
`perfect-full`; `scripts/verify.mjs` blanks credentials and fails if a run
mutates tracked files.

## What `contract-gates` checks

| Area | Targets |
|---|---|
| Codegen and OpenAPI truth | `generated-edit-check`, `openapi-lint`, `pagination-coverage`, `service-routing-matrix`, `official-openapi-drift` (incl. no consumer calls a dead-route SDK method), `openapi-operations-drift`, `operation-parity-drift`, `product-surface-drift`, `generator-independence`, `generator-comparison` (methods, README calls, fixed model problems) |
| Live evidence tooling | `live-evidence-tests` — offline unit tests for the currentness checker/recorder, manifest import and attestation, campaign runner, and OpenAPI source lock. |
| Mock, replay, fixtures | `mock-contract` (behavior parity + mock routes), `replay-fixtures`, `cassettes-run`, `fixture-mock-parity` |
| Packages and consumers | `package-contract`, `sdk-public-api` (+ dual-build test), `examples-contract`, `examples-run` (mock-safe examples executed), `snippet-compile`, `env-contract` (rc-file keys parsed from source), `dependency-boundary` |
| MCP and CLI | `mcp-contract`, `mcp-schema-parity`, `mcp-write-safety-run`, `cli-contract`, `cli-write-safety`, `lint-config`, `tsconfig-parity` |
| Security and release | `secret-hygiene`, `container-hardening` (remote MCP `compose.yaml`/`Dockerfile.remote`: `read_only`, `cap_drop: [ALL]`, `no-new-privileges`, digest-pinned `postgres`/`NODE_IMAGE` defaults, `USER node`, `STOPSIGNAL SIGTERM`), `tag-hygiene`, `version-consistency`, `changelog-drift`, `ci-contract` (workflow inventory, pins, permissions, step order, release Node binding, steps of the release and mutation workflows, verify-plan tests), `release-scripts` (release state machine, publish boundaries incl. trusted-publishing auth preflight, registry smoke), `live-harness-tests` (live orchestrator, cleanup, differential unit tests) |
| Docs | `error-docs-drift`, `error-registry`, `troubleshooting-drift`, `readme-tables-drift`, `docs-quality` (`doc-integrity`: zero broken links/anchors across every tracked Markdown file; `docs-counts`: generated count sources agree and prose holds no stale headline counts) |

## Live-evidence currentness (release-blocking)

`make live-evidence-currentness` (`live-evidence-tests`, then
`scripts/check-live-evidence-currentness.mjs`) checks that the imported campaign
manifest still matches the hashed API-wire inputs (spec, source lock, operation
inventory, SDK transport/codegen, campaign harness). It runs in `release-proof`,
which `release.yml`, `ci-cli-release.yml`, and `ci-mcp-release.yml` all execute,
so stale or unapproved live evidence blocks every release. It is not in
`contract-gates`: it is red by design between sandbox campaigns, and inside the
PR aggregate that red would hide whether every other offline gate passed. It is
fixed only by a fresh approved sandbox campaign, never by editing the record.

## Credentialed and operator targets

Never part of an offline aggregate. Live targets require
`CLOCKIFY_API_KEY`, `CLOCKIFY_WORKSPACE_ID`, and
`CLOCKIFY_LIVE_WORKSPACE_CONFIRM` for the sandbox pinned by
[`live-sandbox-fingerprint.json`](./live-sandbox-fingerprint.json).

| Command | Purpose |
|---|---|
| `make perfect-live` | Sandbox live proof with cleanup receipt ([`live-tests.md`](./live-tests.md)). |
| `make live-differential` | Live read-only responses vs corrected OpenAPI schemas; no-ops on blank credentials. |
| `make live-evidence-campaign` | Content-snapshotted 175-operation campaign producing candidates for human approval and import ([procedure](./maintenance-playbook.md#live-evidence-campaign-approval-and-import)). |
| `make sandbox-key-health` | Offline key-shape check; probes live only when a key is present. |
| `make mcp-remote-proof` / `make mcp-remote-live-proof` | Remote API-key loopback proof and advanced ephemeral PostgreSQL/OAuth proof. The live variant uses the sandbox. |
| `make mcp-container-smoke` / `make mcp-container-service-proof` | Build and run the non-root remote-service image. |
| `make official-openapi-fetch` / `make openapi-source-lock` / `make sync-locked-openapi` | Networked OpenAPI currentness, lock verification, and lock-only snapshot sync. |
| `make mcpb` / `make mcpb-smoke` | Build and inspect the MCP one-click bundle. |
| `make mutation` | GitHub Actions only; dispatch the Mutation workflow. |
| `make gitleaks-config` | Needs the gitleaks binary; proves `.gitleaks.toml` narrows rather than mutes. |

## Package inner loop

| Command | Runs |
|---|---|
| `make wrapper-gates` | `cd wrapper && npm run type-check && npm test && npm run build && npm run build:smoke && npm pack --dry-run` |
| `make cli-gates` / `make mcp-gates` | type-check, test, build, `npm pack --dry-run` for that package |
| `make sdk-codegen` / `make sdk-codegen-drift` / `make sdk-codegen-test` | Regenerate `output/ts-sdk/**` + `wrapper/src/**`; check reproducibility; generator fixture tests |
| `make repo-doctor` | No-network JSON setup diagnosis |

## Failure handling

1. A dirty generated file after a gate is usually the gate's own regeneration: inspect it, then commit the regeneration rather than reverting.
2. If a package gate fails, fix that package before widening scope.
3. If a `*-drift` target fails, run its regenerate target (see [`README.md`](./README.md#generated-truth-surfaces)) and review the diff.
4. If live cleanup leaves objects behind, do not claim readiness until cleanup is proven.
