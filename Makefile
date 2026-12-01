# Clockify TypeScript SDK workspace gates.
#
# Aggregates:
#   contract-gates  offline API-truth, package, security, release-workflow, and doc checks (CI-blocking)
#   release-proof   compiler-owned compatibility proof, the published-surface diff, and
#                   live-evidence currentness (release-blocking; red until a fresh approved campaign)
#   perfect-fast    scripts/verify.mjs fast  (codegen, build, lint, type-check, tests, pack snapshot, perf)
#   perfect-full    contract-gates + release-proof + scripts/verify.mjs full
#
# scripts/lib/verify-plan.mjs is the single command authority for perfect-fast/full.
# It keeps performance-budgets last; run aggregates serially (no -j).
# Credentialed targets (perfect-live, live-*, mcp-remote-live-proof) are never part
# of an offline aggregate.

.PHONY: help perfect perfect-fast perfect-full contract-gates release-proof formal-verify \
	perfect-live live-differential live-evidence-campaign live-evidence-tests live-evidence-currentness live-harness-tests \
	mcp-remote-proof mcp-remote-live-proof mcp-container-smoke mcp-container-service-proof \
	lint pack-snapshot pack-snapshot-check pack-smoke mcpb mcpb-validate mcpb-smoke \
	goclmcp-drift spec-sync-drift sdk-codegen sdk-codegen-sync sdk-wrapper-build sdk-codegen-drift \
	sdk-codegen-test codegen-determinism build-determinism generated-edit-check \
	product-surface product-surface-drift error-docs error-docs-drift error-registry \
	troubleshooting troubleshooting-drift openapi-operations openapi-operations-drift \
	operation-parity operation-parity-drift mcp-tool-manifest mcp-tool-manifest-drift \
	mcp-tool-manifest-drift-run mcp-tool-schemas mcp-schema-parity operation-coverage operation-coverage-run \
	openapi-lint schema-quality pagination-coverage service-routing-matrix \
	official-openapi-report official-openapi-drift official-openapi-fetch openapi-source-lock sync-locked-openapi \
	generator-independence generator-comparison doc-correctness-anchor doc-correctness-anchor-strict \
	package-contract sdk-public-api examples-contract examples-run snippet-method-parity snippet-compile \
	env-contract dependency-boundary tag-hygiene version-consistency secret-hygiene container-hardening gitleaks-config \
	breaking-typecheck consumer-cast-budget consumer-cast-budget-run published-surface-diff \
	mcp-contract mcp-write-safety mcp-write-safety-run cli-contract cli-write-safety lint-config tsconfig-parity \
	mock-contract replay-fixtures cassettes cassettes-run fixture-mock-parity \
	readme-tables readme-tables-drift changelog-drift docs-counts doc-integrity docs-quality \
	wrapper-gates cli-gates mcp-gates \
	ci-contract release-scripts performance-budgets performance-receipt sandbox-key-health mock-clockify \
	coverage coverage-run mutation mutation-ci size size-run repo-doctor

help:
	@printf '%s\n' \
	'Aggregates:' \
	'  make contract-gates   Offline API-truth, package, security, release-workflow and doc checks (CI).' \
	'  make release-proof    breaking-typecheck, operation coverage, consumer cast budget, published-surface diff, live-evidence currentness.' \
	'  make perfect-fast     scripts/verify.mjs fast: codegen, build, lint, type-check, tests, pack snapshot, perf.' \
	'  make perfect-full     contract-gates + release-proof + scripts/verify.mjs full.' \
	'  make formal-verify    Run formal/verify.mjs when present.' \
	'' \
	'Credentialed (sandbox only, never in an offline aggregate):' \
	'  make perfect-live  live-differential  live-evidence-campaign  mcp-remote-live-proof' \
	'' \
	'Regenerate committed truth surfaces:' \
	'  make sdk-codegen  product-surface  openapi-operations  operation-parity  mcp-tool-manifest' \
	'  make mcp-tool-schemas  official-openapi-report  error-docs  troubleshooting  readme-tables' \
	'' \
	'Every leaf target is listed in .PHONY above; docs/quality-gates.md explains each group.'

perfect: perfect-fast

## Aggregates

perfect-fast:
	node scripts/verify.mjs fast
perfect-full: contract-gates release-proof
	node scripts/verify.mjs full

contract-gates: \
	generated-edit-check openapi-lint schema-quality pagination-coverage service-routing-matrix \
	official-openapi-drift openapi-operations-drift operation-parity-drift product-surface-drift \
	generator-independence generator-comparison doc-correctness-anchor live-evidence-tests \
	mock-contract replay-fixtures cassettes-run fixture-mock-parity \
	package-contract sdk-public-api examples-contract examples-run snippet-method-parity snippet-compile \
	env-contract dependency-boundary mcp-contract mcp-schema-parity mcp-write-safety-run mcp-context-budget \
	cli-contract cli-write-safety lint-config tsconfig-parity \
	secret-hygiene container-hardening tag-hygiene version-consistency changelog-drift ci-contract release-scripts live-harness-tests \
	error-docs-drift error-registry troubleshooting-drift readme-tables-drift docs-quality

# live-evidence-currentness is release-blocking (every release workflow runs release-proof)
# but not in contract-gates: it is red by design between campaigns and would mask every
# other offline gate's result in PR CI. Its offline unit suites stay in contract-gates.
release-proof: breaking-typecheck operation-coverage-run consumer-cast-budget-run published-surface-diff \
	live-evidence-currentness
formal-verify:
	@if [ -f formal/verify.mjs ]; then node --test formal/sync.test.mjs && node formal/verify.mjs; \
	else echo 'formal-verify: SKIPPED -- formal/verify.mjs is not present in this checkout.'; fi

## Live / credentialed proof (sandbox only)

live-harness-tests:
	node --test scripts/live/orchestrator.test.mjs scripts/live/cleanup.test.mjs \
		scripts/live/project-update-omission-probe.test.mjs scripts/lib/live-differential.test.mjs
perfect-live: live-harness-tests sdk-wrapper-build
	node scripts/run-live-proof.mjs

# Compares live read-only responses to the corrected OpenAPI; no-ops without creds.
live-differential:
	node --test scripts/lib/live-differential.test.mjs
	node scripts/live/check-live-differential.mjs

live-evidence-campaign: live-harness-tests
	node scripts/live/run-live-evidence-campaign.mjs

# Offline unit tests for the live-evidence/currentness/source-lock tooling (contract-gates).
live-evidence-tests:
	node --test scripts/check-live-evidence-currentness.test.mjs scripts/check-live-evidence-manifest.test.mjs \
		scripts/import-live-evidence-manifest.test.mjs scripts/record-live-evidence-currentness.test.mjs \
		scripts/live/live-evidence-attestation.test.mjs scripts/live/run-live-evidence-campaign.test.mjs \
		scripts/openapi-source-lock.test.mjs scripts/openapi-source-lock-verify.test.mjs \
		scripts/sync-locked-openapi.test.mjs

# Release-blocking (release-proof). Red until a fresh sandbox campaign re-attests the
# governed inputs; never fix by editing the record.
live-evidence-currentness: live-evidence-tests
	node scripts/check-live-evidence-currentness.mjs

sandbox-key-health:
	node scripts/check-sandbox-key-health.mjs
mcp-remote-proof: sdk-wrapper-build
	node mcp/scripts/remote-proof.mjs $(MCP_REMOTE_PROOF_ARGS)
mcp-remote-live-proof: mcp-remote-proof live-harness-tests
	node mcp/scripts/remote-live-proof.mjs
mcp-container-smoke:
	node scripts/smoke-mcp-container.mjs
mcp-container-service-proof:
	node mcp/scripts/container-service-proof.mjs

## Codegen, OpenAPI truth, and generated surfaces

sdk-codegen-sync:
	node scripts/generate-sdk-from-openapi.mjs --write
	cd wrapper && npm run sync
sdk-codegen: sdk-codegen-sync
sdk-wrapper-build: sdk-codegen-sync
	npm run build -w clockify-sdk-ts-115
sdk-codegen-drift:
	node scripts/generate-sdk-from-openapi.mjs --check
sdk-codegen-test:
	npm run test:codegen
codegen-determinism:
	node scripts/check-codegen-determinism.mjs
build-determinism:
	node --test scripts/check-build-determinism.test.mjs
	node scripts/check-build-determinism.mjs
generated-edit-check:
	node --test scripts/check-no-generated-edits.test.mjs
	node scripts/check-no-generated-edits.mjs

goclmcp-drift:
	@if [ ! -d ../GOCLMCP ]; then echo 'goclmcp-drift: ../GOCLMCP not found.' >&2; exit 1; fi
	cd ../GOCLMCP && $(MAKE) openapi-drift catalog-drift selfinspect-drift raw-allowlist-drift
	cd ../GOCLMCP && go test ./internal/tools/...

# spec/corrected must be a byte-faithful copy of GOCLMCP's canonical OpenAPI, or a
# local overlay pinned by spec/corrected/local-spec-provenance.json: the sibling must
# still match upstreamBase.sha256 and the snapshot correctedLocal.sha256. Anything
# else fails closed. perfect-full only; skips when the sibling checkout is absent.
GOCLMCP_DIR ?= ../GOCLMCP
SPEC_PROVENANCE := spec/corrected/local-spec-provenance.json
spec-sync-drift:
	@if [ ! -d "$(GOCLMCP_DIR)" ]; then echo 'spec-sync-drift: $(GOCLMCP_DIR) not found, skipping.'; exit 0; fi; \
	 a=`shasum -a 256 spec/corrected/clockify.corrected.openapi.yaml | cut -d' ' -f1`; \
	 b=`shasum -a 256 "$(GOCLMCP_DIR)/docs/openapi/clockify-openapi.yaml" 2>/dev/null | cut -d' ' -f1`; \
	 if [ -n "$$b" ] && [ "$$a" = "$$b" ]; then echo "spec-sync-drift: OK ($$a)"; exit 0; fi; \
	 if [ -n "$$b" ] && [ -f $(SPEC_PROVENANCE) ] && node -e ' \
	   const [file, local, base] = process.argv.slice(1); const hex = (v) => /^[0-9a-f]{64}$$/.test(v ?? ""); \
	   let p; try { p = JSON.parse(require("node:fs").readFileSync(file, "utf8")); } catch (e) { console.error(`  $${file}: $${e.message}`); process.exit(1); } \
	   const errs = []; \
	   if (!hex(p.upstreamBase?.sha256)) errs.push("upstreamBase.sha256 missing or malformed"); \
	   else if (p.upstreamBase.sha256 !== base) errs.push(`upstreamBase.sha256 $${p.upstreamBase.sha256} != sibling $${base}`); \
	   if (!hex(p.correctedLocal?.sha256)) errs.push("correctedLocal.sha256 missing or malformed"); \
	   else if (p.correctedLocal.sha256 !== local) errs.push(`correctedLocal.sha256 $${p.correctedLocal.sha256} != snapshot $${local}`); \
	   if (p.correctedLocal?.upstreamSyncPending !== true) errs.push("correctedLocal.upstreamSyncPending is not true"); \
	   for (const e of errs) console.error(`  $${file}: $${e}`); process.exit(errs.length ? 1 : 0); \
	 ' $(SPEC_PROVENANCE) "$$a" "$$b"; then \
	   echo "spec-sync-drift: OK (verified local overlay active on base $$b; local $$a; upstream $(GOCLMCP_DIR) sync pending)"; exit 0; \
	 fi; \
	 echo "spec-sync-drift: SDK corrected snapshot $$a != GOCLMCP canonical $${b:-<missing $(GOCLMCP_DIR)/docs/openapi/clockify-openapi.yaml>}" >&2; \
	 echo '  and no matching $(SPEC_PROVENANCE) overlay record (see messages above).' >&2; \
	 echo '  Re-copy: cp $(GOCLMCP_DIR)/docs/openapi/clockify-openapi.yaml spec/corrected/clockify.corrected.openapi.yaml' >&2; \
	 echo '  or refresh the overlay record after reviewing the diff.' >&2; \
	 exit 1

openapi-lint:
	node scripts/lint-openapi-contract.mjs
schema-quality:
	node scripts/check-schema-quality.mjs
pagination-coverage:
	node --test scripts/check-pagination-coverage.test.mjs
	node scripts/check-pagination-coverage.mjs
service-routing-matrix:
	node --test scripts/service-routing-matrix.test.mjs
	node scripts/service-routing-matrix.mjs
official-openapi-report:
	node scripts/official-openapi-drift.mjs --write

official-openapi-drift:
	node --test scripts/official-openapi-drift.test.mjs
	node scripts/official-openapi-drift.mjs --check
	node scripts/check-official-openapi-drift.mjs

# Networked: compare today's live official OpenAPI against the corrected contract.
official-openapi-fetch:
	node scripts/official-openapi-drift.mjs --fetch

# Networked: fetch the locked upstream commit and verify byte identity.
openapi-source-lock:
	node scripts/verify-openapi-source-lock.mjs

# Networked: replace the corrected snapshot from the verified lock only.
sync-locked-openapi:
	node scripts/sync-locked-openapi.mjs

openapi-operations:
	node scripts/generate-openapi-operations.mjs --write
openapi-operations-drift:
	node scripts/generate-openapi-operations.mjs --check
product-surface:
	node scripts/generate-product-surface.mjs --write
product-surface-drift:
	node --test scripts/generate-product-surface.test.mjs
	node scripts/generate-product-surface.mjs --check
mcp-tool-manifest: sdk-wrapper-build
	cd mcp && node --import tsx scripts/generate-tool-manifest.mjs --write
mcp-tool-manifest-drift: sdk-wrapper-build
	$(MAKE) --no-print-directory mcp-tool-manifest-drift-run
mcp-tool-manifest-drift-run:
	cd mcp && node --import tsx scripts/generate-tool-manifest.mjs --check
mcp-tool-schemas: sdk-wrapper-build
	cd mcp && node --import tsx scripts/generate-mcp-tool-schemas.mjs --write
mcp-schema-parity:
	node --test scripts/check-mcp-schema-parity.test.mjs
	node scripts/check-mcp-schema-parity.mjs
operation-parity: mcp-tool-manifest
	node scripts/generate-operation-parity.mjs --write
	node mcp/scripts/generate-exact-operations.mjs
	node scripts/check-operation-coverage.mjs --write-table
operation-parity-drift: mcp-tool-manifest-drift
	node scripts/generate-operation-parity.mjs --check
	node mcp/scripts/generate-exact-operations.mjs --check
	node --import tsx --test mcp/scripts/exact-operations.test.mjs
operation-coverage: operation-parity-drift
	$(MAKE) --no-print-directory operation-coverage-run
operation-coverage-run:
	node --test scripts/operation-evidence-semantics.test.mjs scripts/generate-operation-parity.test.mjs
	node scripts/check-operation-coverage.mjs
generator-independence:
	node scripts/check-generator-independence.mjs
generator-comparison:
	node scripts/check-generator-comparison.mjs
doc-correctness-anchor:
	node scripts/check-doc-correctness-anchor.mjs
doc-correctness-anchor-strict:
	STRICT_DOC_ANCHOR=1 node scripts/check-doc-correctness-anchor.mjs

## Mock, replay, and fixture proof

mock-clockify:
	node scripts/mock-clockify-server.mjs
mock-contract:
	node --import tsx --test scripts/behavior-parity/behavior-parity.test.mjs
	node scripts/check-mock-clockify-contract.mjs
replay-fixtures:
	node --import tsx --test scripts/check-replay-fixtures.test.mjs scripts/probe-and-stamp.test.mjs
	node --import tsx scripts/check-replay-fixtures.mjs
cassettes: sdk-codegen-sync
	$(MAKE) --no-print-directory cassettes-run
cassettes-run:
	node --import tsx scripts/check-cassettes.mjs
fixture-mock-parity:
	node scripts/check-fixture-mock-parity.mjs

## Packages, public surface, and consumers

package-contract:
	node scripts/check-package-contract.mjs
sdk-public-api:
	node scripts/check-sdk-public-api.mjs
	node --test scripts/verify-dual-build.test.mjs

# Spawns the mock-safe examples against the mock server (self-builds the SDK).
examples-contract:
	node scripts/check-examples-contract.mjs

examples-run:
	node --test scripts/run-mock-examples.test.mjs
	node scripts/run-mock-examples.mjs
	node --import tsx --test examples/expenses-date.test.mjs
snippet-method-parity:
	node scripts/check-snippet-method-parity.mjs
snippet-compile:
	node scripts/check-snippet-compile.mjs
	node scripts/check-sdk-readme-samples.mjs
env-contract:
	node scripts/check-env-contract.mjs
dependency-boundary:
	node --test scripts/check-dependency-boundary.test.mjs scripts/root-vitest-coverage.test.mjs scripts/check-coverage-floor.test.mjs
	node scripts/check-dependency-boundary.mjs
.PHONY: mcp-context-benchmark mcp-context-budget
mcp-context-benchmark: sdk-wrapper-build
	npm run build -w @apet97/clockify-mcp-115
	node mcp/scripts/context-benchmark.mjs
mcp-context-budget: sdk-wrapper-build
	npm run build -w @apet97/clockify-mcp-115
	node --test scripts/check-mcp-context-budget.test.mjs mcp/scripts/host-benchmark.test.mjs
	node scripts/check-mcp-context-budget.mjs

mcp-contract:
	node scripts/check-mcp-contract.mjs
mcp-write-safety: mcp-tool-manifest-drift
	$(MAKE) --no-print-directory mcp-write-safety-run
mcp-write-safety-run:
	node --test scripts/check-mcp-write-safety.test.mjs
	node scripts/check-mcp-write-safety.mjs
cli-contract:
	node scripts/check-cli-contract.mjs
cli-write-safety:
	node --test scripts/check-cli-write-safety.test.mjs
	node scripts/check-cli-write-safety.mjs
lint-config:
	node --test scripts/check-lint-config.test.mjs
	node scripts/check-lint-config.mjs
tsconfig-parity:
	node --test scripts/check-tsconfig-parity.test.mjs
	node scripts/check-tsconfig-parity.mjs

# Per-package inner loop (assumes `make sdk-codegen` for cli/mcp).
wrapper-gates:
	cd wrapper && npm run type-check && npm test && npm run build && npm run build:smoke && npm pack --dry-run

cli-gates:
	cd cli && npm run type-check && npm test && npm run build && npm pack --dry-run
mcp-gates:
	cd mcp && npm run type-check && npm test && npm run build && npm pack --dry-run

lint:
	npm run lint -w clockify-sdk-ts-115
	npm run lint -w @apet97/clockify-cli-115
	npm run lint -w @apet97/clockify-mcp-115

# Rebuild dists and rewrite the committed .packsnapshot files; commit the result.
pack-snapshot:
	npm run build
	node scripts/pack-snapshot.mjs --pkg=wrapper
	node scripts/pack-snapshot.mjs --pkg=cli
	node scripts/pack-snapshot.mjs --pkg=mcp

# Assumes built dists (CI runs the same check per package).
pack-snapshot-check:
	node scripts/pack-snapshot.mjs --pkg=wrapper --check
	node scripts/pack-snapshot.mjs --pkg=cli --check
	node scripts/pack-snapshot.mjs --pkg=mcp --check

pack-smoke:
	node --test scripts/pack-consumer-smoke.test.mjs
	node scripts/pack-consumer-smoke.mjs

# MCP one-click bundle: needs network and emits a binary, so never in an aggregate.
mcpb: mcpb-validate
	npm run build -w clockify-sdk-ts-115
	npm run build -w @apet97/clockify-mcp-115
	node scripts/build-mcpb.mjs

mcpb-validate:
	node scripts/generate-package-versions.mjs
	node scripts/check-mcpb-manifest.mjs
	node --test scripts/mcpb-artifacts.test.mjs scripts/build-mcpb-audit.test.mjs
mcpb-smoke: mcpb
	node scripts/smoke-mcpb.mjs

## Release-blocking compatibility proof

breaking-typecheck:
	npm run type-check:breaking -w clockify-sdk-ts-115
consumer-cast-budget: sdk-wrapper-build breaking-typecheck
	$(MAKE) --no-print-directory consumer-cast-budget-run
consumer-cast-budget-run:
	node --test scripts/check-consumer-cast-budget.test.mjs
	node scripts/check-consumer-cast-budget.mjs

# Dials out to the npm registry for the published baselines; self-builds candidates.
published-surface-diff:
	node --test scripts/lib/published-artifact.test.mjs scripts/published-surface-diff/diff-engine.test.mjs \
		scripts/published-surface-diff/compare-package.test.mjs scripts/published-surface-diff/extract-mcp-surface.test.mjs \
		scripts/published-surface-diff/run.test.mjs
	node scripts/published-surface-diff/run.mjs

## Security, versions, and release workflows

secret-hygiene:
	node scripts/check-secret-hygiene.mjs

# Offline: remote MCP compose/Dockerfile keep read_only, no-new-privileges, digest pins, USER node, SIGTERM.
container-hardening:
	node --test scripts/check-container-hardening.test.mjs
	node scripts/check-container-hardening.mjs

# Needs the gitleaks binary; proves .gitleaks.toml narrows rather than mutes.
gitleaks-config:
	bash scripts/gitleaks-config.test.sh

tag-hygiene:
	node scripts/check-tag-hygiene.mjs

version-consistency:
	node scripts/generate-package-versions.mjs
	node scripts/check-version-consistency.mjs
	node --test scripts/check-version-consistency.test.mjs

changelog-drift:
	node --test scripts/check-changelog-entry.test.mjs
	node scripts/check-changelog-entry.mjs

# Workflow structure: pins, permissions, step order, release dispatch guards, verify plan.
ci-contract:
	node --test scripts/check-ci-contract.test.mjs scripts/check-wrapper-release-workflow.test.mjs \
		scripts/check-cli-release-workflow.test.mjs scripts/check-mcp-release-workflow.test.mjs \
		scripts/lib/verify-plan.test.mjs
	node scripts/check-ci-contract.mjs
	node scripts/check-release-dispatch-guard.mjs
	node scripts/test-release-workflow-sha-pins.mjs

# Unit tests for the release state machine, publish boundaries, and registry smoke.
release-scripts:
	node --test scripts/release-state.test.mjs scripts/release-boundaries.test.mjs scripts/registry-smoke.test.mjs

## Generated docs and documentation integrity

error-docs:
	node scripts/generate-error-docs.mjs --write
error-docs-drift:
	node scripts/generate-error-docs.mjs --check
error-registry:
	node --test scripts/check-error-registry.test.mjs
	node scripts/check-error-registry.mjs
troubleshooting:
	node scripts/generate-troubleshooting.mjs --write
troubleshooting-drift:
	node scripts/generate-troubleshooting.mjs --check
readme-tables:
	node scripts/update-readme-tables.mjs --write
readme-tables-drift:
	node scripts/update-readme-tables.mjs --check
docs-counts:
	node --test scripts/check-docs-counts.test.mjs
	node scripts/check-docs-counts.mjs
doc-integrity:
	node --test scripts/check-doc-links.test.mjs
	node scripts/check-doc-links.mjs --format=json
docs-quality: doc-integrity docs-counts
repo-doctor:
	node scripts/repo-doctor.mjs

## Performance, coverage, mutation, size

performance-budgets:
	node scripts/check-performance-budgets.mjs
performance-receipt:
	node scripts/check-performance-budgets.mjs --write-receipt

# Floors live in docs/coverage-contract.json.
coverage: sdk-codegen
	$(MAKE) --no-print-directory coverage-run

coverage-run:
	CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' npm run test:coverage -w clockify-sdk-ts-115
	CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' npm run test:coverage -w @apet97/clockify-cli-115
	CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' npm run test:coverage -w @apet97/clockify-mcp-115
	node scripts/check-coverage-floor.mjs

# GitHub Actions only (Stryker); fails closed locally. Dispatch the Mutation workflow instead.
mutation:
	@test "$$GITHUB_ACTIONS" = 'true' || { printf '%s\n' 'mutation is GitHub Actions-only; dispatch the Mutation workflow instead' >&2; exit 2; }
	$(MAKE) --no-print-directory sdk-codegen
	CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' npm run mutation -w clockify-sdk-ts-115
	CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' npm run mutation -w @apet97/clockify-mcp-115
	CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' npm run mutation -w @apet97/clockify-cli-115
	node scripts/check-mutation-score.mjs

mutation-ci:
	node --test scripts/check-mutation-ci-workflow.test.mjs scripts/check-mutation-score.e2e.test.mjs \
		scripts/lib/mutation-score.test.mjs scripts/lib/mutation-score-contract.test.mjs \
		scripts/lib/test-perfect-full-prereqs.mjs
	node scripts/check-mutation-ci-workflow.mjs

# Per-export byte ceilings in wrapper/.size-limit.json.
size: sdk-wrapper-build
	$(MAKE) --no-print-directory size-run

size-run:
	npm run size -w clockify-sdk-ts-115

