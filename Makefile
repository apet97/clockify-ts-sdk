.PHONY: help perfect-fast perfect-full contract-gates model-gates release-proof formal-verify formal-anchors \
	perfect-live live-differential live-evidence-campaign live-evidence-tests live-evidence-currentness live-harness-tests \
	mcp-remote-proof mcp-remote-live-proof mcp-container-service-proof \
	lint pack-snapshot pack-snapshot-check pack-smoke mcpb mcpb-validate mcpb-smoke \
	sdk-codegen sdk-codegen-sync sdk-wrapper-build mcp-build testkit-build sdk-codegen-drift \
	sdk-codegen-test codegen-determinism build-determinism generated-edit-check \
	product-surface product-surface-drift error-docs error-docs-drift error-registry \
	troubleshooting troubleshooting-drift openapi-operations openapi-operations-drift \
	operation-parity operation-parity-drift mcp-tool-manifest mcp-tool-manifest-drift \
	mcp-tool-manifest-drift-run mcp-tool-schemas mcp-schema-parity operation-coverage-run \
	openapi-lint pagination-coverage service-routing-matrix \
	official-openapi-drift official-openapi-fetch openapi-source-lock sync-locked-openapi \
	generator-comparison \
	package-contract sdk-public-api examples-contract examples-run snippet-compile \
	env-contract dependency-boundary tag-hygiene version-consistency secret-hygiene container-hardening gitleaks-config \
	breaking-typecheck published-surface-diff \
	mcp-contract mcp-write-safety mcp-write-safety-run cli-contract cli-write-safety workflow-parity lint-config \
	mock-contract testkit-check replay-fixtures cassettes-run fixture-mock-parity \
	readme-tables readme-tables-drift changelog-drift docs-counts doc-integrity docs-quality llms llms-drift \
	wrapper-gates cli-gates mcp-gates \
	ci-contract release-scripts performance-budgets performance-receipt sandbox-key-health mock-clockify \
	operational-qualification operational-benchmark \
	coverage coverage-run mutation mutation-ci size size-run

help:
	@printf '%s\n' \
	'Aggregates:' \
	'  make contract-gates   Offline API-truth, package, security, release-workflow and doc checks (CI).' \
	'  make model-gates      Behaviour model links, generated-output drift, spec corrections and the trap registry (part of contract-gates).' \
	'  make release-proof    breaking-typecheck, operation coverage, published-surface diff, live-evidence currentness.' \
	'  make perfect-fast     scripts/verify.mjs fast: codegen, build, lint, type-check, tests, pack snapshot, perf.' \
	'  make perfect-full     contract-gates + release-proof + scripts/verify.mjs full.' \
	'  make formal-verify    TLA+ models: formal/sync.test.mjs, then formal/verify.mjs.' \
	'' \
	'Local loopback measurements of the built SDK (scripts/qualification/README.md):' \
	'  make operational-qualification  operational-benchmark' \
	'' \
	'Credentialed (sandbox only, never in an offline aggregate):' \
	'  make perfect-live  live-differential  live-evidence-campaign  mcp-remote-live-proof' \
	'' \
	'Regenerate committed truth surfaces:' \
	'  make sdk-codegen  product-surface  openapi-operations  operation-parity  mcp-tool-manifest' \
	'  make mcp-tool-schemas  error-docs  troubleshooting  readme-tables  llms' \
	'' \
	'Every leaf target is listed in .PHONY above.'

perfect-fast:
	node scripts/verify.mjs fast
perfect-full: contract-gates release-proof
	node scripts/verify.mjs full

contract-gates: \
	model-gates generated-edit-check openapi-lint pagination-coverage service-routing-matrix \
	official-openapi-drift openapi-operations-drift operation-parity-drift product-surface-drift helper-operations-drift \
	generator-comparison live-evidence-tests \
	mock-contract testkit-check replay-fixtures cassettes-run fixture-mock-parity \
	package-contract sdk-public-api examples-contract examples-run snippet-compile \
	env-contract dependency-boundary mcp-contract mcp-schema-parity mcp-write-safety-run mcp-context-budget \
	cli-contract cli-write-safety workflow-parity lint-config \
	secret-hygiene container-hardening tag-hygiene version-consistency changelog-drift ci-contract release-scripts live-harness-tests \
	error-docs-drift error-registry troubleshooting-drift readme-tables-drift docs-quality llms-drift formal-anchors size-run
	npm run proofs:check

# The behaviour model: its links and hand-kept list, a rebuild compared with
# every generated file (a hand edit to docs/api-behavior.md fails here),
# the spec corrections handover, and the trap registry (each trap backed by
# claims and enforced beyond documentation; scripts/model/traps.test.mjs).
model-gates:
	npm run model:check
	npm run model:roles:check
	npm run model:refusals:check
	npm run model:drift
	npm run spec:corrections
	npm run model:traps

release-proof: breaking-typecheck operation-coverage-run published-surface-diff
formal-verify:
	node --test formal/sync.test.mjs
	node formal/verify.mjs $(FORMAL_ARGS)
formal-anchors:
	node --test formal/sync.test.mjs
	node formal/verify.mjs --anchors

live-harness-tests:
	node --test scripts/live/orchestrator.test.mjs scripts/live/cleanup.test.mjs \
		scripts/live/project-update-omission-probe.test.mjs scripts/lib/live-differential.test.mjs \
		scripts/live/role-access-probe.test.mjs scripts/live/write-semantics-round.test.mjs \
		scripts/live/invoice-units-probe.test.mjs scripts/live/directory-callers.test.mjs \
		scripts/live/money-probe.test.mjs scripts/live/probe-queue.test.mjs scripts/live/report-measure-probe.test.mjs \
		scripts/live/reads-import.test.mjs scripts/live/reads-probe.test.mjs scripts/live/reads-writes.test.mjs \
		scripts/live/webhook-redelivery-probe.test.mjs \
		scripts/live/webhook-events-probe.test.mjs \
		scripts/live/developer-recording.test.mjs scripts/live/addon-user-token-probe.test.mjs \
		scripts/sealed/sealed.test.mjs scripts/live/differential.test.mjs \
		scripts/drift/drift.test.mjs scripts/drift/drift-plan.test.mjs
perfect-live: live-harness-tests sdk-wrapper-build
	node scripts/run-live-proof.mjs

live-differential:
	node --test scripts/lib/live-differential.test.mjs
	node scripts/live/check-live-differential.mjs

live-evidence-campaign: live-harness-tests
	node scripts/live/run-live-evidence-campaign.mjs

live-evidence-tests:
	node --test scripts/check-live-evidence-currentness.test.mjs scripts/check-live-evidence-manifest.test.mjs \
		scripts/import-live-evidence-manifest.test.mjs scripts/record-live-evidence-currentness.test.mjs \
		scripts/live/live-evidence-attestation.test.mjs scripts/live/run-live-evidence-campaign.test.mjs \
		scripts/openapi-source-lock.test.mjs scripts/openapi-source-lock-verify.test.mjs \
		scripts/sync-locked-openapi.test.mjs

live-evidence-currentness: live-evidence-tests
	node scripts/check-live-evidence-currentness.mjs

sandbox-key-health:
	node scripts/check-sandbox-key-health.mjs
mcp-remote-proof: sdk-wrapper-build
	node mcp/scripts/remote-proof.mjs $(MCP_REMOTE_PROOF_ARGS)
mcp-remote-live-proof: mcp-remote-proof live-harness-tests
	node mcp/scripts/remote-live-proof.mjs
mcp-container-service-proof:
	node mcp/scripts/container-service-proof.mjs

# verify:full runs this once in its first stage and sets VERIFY_CODEGEN_DONE=1
# for its concurrent lanes, so no lane rewrites wrapper/src while another reads it.
sdk-codegen-sync:
ifeq ($(VERIFY_CODEGEN_DONE),1)
	@echo "sdk-codegen-sync: already run by the first stage of verify:full"
else
	node scripts/generate-sdk-from-openapi.mjs --write
	cd wrapper && npm run sync
endif
sdk-codegen: sdk-codegen-sync
sdk-wrapper-build: sdk-codegen-sync
	node scripts/cached-build.mjs @apet97/clockify115-sdk
sdk-codegen-drift:
	node scripts/generate-sdk-from-openapi.mjs --check
sdk-codegen-test:
	npm run test:codegen
codegen-determinism:
	node scripts/check-codegen-determinism.mjs
build-determinism:
	node scripts/check-build-determinism.mjs
generated-edit-check:
	node --test scripts/check-no-generated-edits.test.mjs
	node scripts/check-no-generated-edits.mjs

openapi-lint:
	node --test scripts/lib/spec-provenance.test.mjs scripts/lint-openapi-contract.test.mjs scripts/spec-measured-notes.test.mjs
	node scripts/lint-openapi-contract.mjs
pagination-coverage:
	node --test scripts/check-pagination-coverage.test.mjs
	node scripts/check-pagination-coverage.mjs
service-routing-matrix:
	node --test scripts/service-routing-matrix.test.mjs
	node scripts/service-routing-matrix.mjs
official-openapi-drift:
	node --test scripts/official-openapi-drift.test.mjs
	node scripts/official-openapi-drift.mjs --report > /dev/null
	node scripts/check-official-openapi-drift.mjs

official-openapi-fetch:
	node scripts/official-openapi-drift.mjs --fetch

openapi-source-lock:
	node scripts/verify-openapi-source-lock.mjs

sync-locked-openapi:
	node scripts/sync-locked-openapi.mjs

openapi-operations:
	node scripts/generate-openapi-operations.mjs --write
openapi-operations-drift:
	node scripts/generate-openapi-operations.mjs --check
helper-operations:
	node scripts/generate-helper-operations.mjs --write
helper-operations-drift:
	node --test scripts/generate-helper-operations.test.mjs
	node scripts/generate-helper-operations.mjs --check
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
	node scripts/generate-operations.mjs
operation-parity-drift: mcp-tool-manifest-drift
	node scripts/generate-operation-parity.mjs --check
	node --test scripts/lib/addon-scopes.test.mjs
	node scripts/generate-operations.mjs --check
	node --import tsx --test mcp/scripts/exact-operations.test.mjs
operation-coverage-run:
	node --test scripts/generate-operation-parity.test.mjs
	node scripts/check-operation-coverage.mjs
generator-comparison:
	node --test scripts/check-generator-comparison.test.mjs
	node scripts/check-generator-comparison.mjs

mock-clockify:
	node scripts/mock-clockify-server.mjs
testkit-build:
	node scripts/generate-testkit-fixtures.mjs --check
	node scripts/cached-build.mjs @apet97/clockify115-testkit
testkit-check: testkit-build
	npm run lint -w @apet97/clockify115-testkit
	npm run type-check -w @apet97/clockify115-testkit
	npm test -w @apet97/clockify115-testkit
	node scripts/testkit-consumer.mjs
	node --test scripts/emulator-agreement.test.mjs
	node scripts/emulator-agreement.mjs --check
	node scripts/twin/coverage.mjs --check
	node scripts/twin/live-agreement.mjs --check
	npm run twin:baseline:test

mock-contract:
	node --import tsx --test scripts/behavior-parity/behavior-parity.test.mjs
	node scripts/check-mock-clockify-contract.mjs
	node --test scripts/mock-clockify-server.role.test.mjs
replay-fixtures:
	node --import tsx --test scripts/check-replay-fixtures.test.mjs scripts/probe-and-stamp.test.mjs
	node --import tsx scripts/check-replay-fixtures.mjs
cassettes-run:
	node --import tsx scripts/check-cassettes.mjs
	node --test scripts/live/elevation-*.test.mjs scripts/live/capability-*.test.mjs scripts/live/workspace-only.test.mjs scripts/generate-capabilities.test.mjs scripts/capability-*.test.mjs
	node scripts/live/elevation-evidence.mjs
	node scripts/capability-coverage.mjs --check
fixture-mock-parity:
	node scripts/check-fixture-mock-parity.mjs

package-contract:
	node scripts/check-package-contract.mjs
sdk-public-api:
	node scripts/check-sdk-public-api.mjs
	node --test scripts/verify-dual-build.test.mjs scripts/plan-recovery.test.mjs

examples-contract:
	node scripts/check-examples-contract.mjs

examples-run:
	node --test scripts/run-mock-examples.test.mjs
	node scripts/run-mock-examples.mjs
	node --import tsx --test examples/expenses-date.test.mjs
	node --test examples/emulator-changes.test.mjs
snippet-compile:
	node scripts/check-snippet-compile.mjs
	node scripts/check-sdk-readme-samples.mjs
env-contract:
	node scripts/check-env-contract.mjs
dependency-boundary:
	node --test scripts/check-dependency-boundary.test.mjs scripts/check-coverage-floor.test.mjs
	node scripts/check-dependency-boundary.mjs
.PHONY: mcp-agent-qualification
# Scripted intents against the role-aware mock: outcome classes, state checks and context cost, with a receipt.
mcp-agent-qualification:
	mkdir -p output/agent-qualification
	cd mcp && CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' AGENT_QUALIFICATION_RECEIPT=../output/agent-qualification/receipt.json npx vitest run --maxWorkers=1 tests/agent-qualification
	node mcp/scripts/agent-qualification-summary.mjs output/agent-qualification/receipt.json > output/agent-qualification/summary.md
	node --test scripts/check-mcp-result-budget.test.mjs
	node scripts/check-mcp-result-budget.mjs output/agent-qualification/receipt.json

.PHONY: mcp-context-budget
mcp-build: sdk-wrapper-build
	node scripts/cached-build.mjs @apet97/clockify115-mcp
mcp-context-budget: mcp-build
	node --test scripts/check-mcp-context-budget.test.mjs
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
	node scripts/check-cli-write-safety.mjs
workflow-parity: mcp-build testkit-build
	node scripts/cached-build.mjs @apet97/clockify115-cli
	node scripts/check-workflow-parity.mjs
lint-config:
	node --test scripts/eslint-config.test.mjs

wrapper-gates:
	cd wrapper && npm run type-check && npm test && npm run build && npm run build:smoke && npm pack --dry-run

cli-gates:
	cd cli && npm run type-check && npm test && npm run build && npm pack --dry-run
mcp-gates:
	cd mcp && npm run type-check && npm test && npm run build && npm pack --dry-run

lint:
	npm run lint -w @apet97/clockify115-sdk
	npm run lint -w @apet97/clockify115-cli
	npm run lint -w @apet97/clockify115-mcp
	npm run lint -w @apet97/clockify115-testkit

pack-snapshot:
	npm run build
	node scripts/pack-snapshot.mjs --pkg=wrapper
	node scripts/pack-snapshot.mjs --pkg=cli
	node scripts/pack-snapshot.mjs --pkg=mcp
	node scripts/pack-snapshot.mjs --pkg=testkit

pack-snapshot-check:
	node scripts/pack-snapshot.mjs --pkg=wrapper --check
	node scripts/pack-snapshot.mjs --pkg=cli --check
	node scripts/pack-snapshot.mjs --pkg=mcp --check
	node scripts/pack-snapshot.mjs --pkg=testkit --check

pack-smoke:
	node --test scripts/pack-consumer-smoke.test.mjs
	node scripts/pack-consumer-smoke.mjs

mcpb: mcpb-validate
	npm run build -w @apet97/clockify115-sdk
	npm run build -w @apet97/clockify115-mcp
	node scripts/build-mcpb.mjs

mcpb-validate:
	node scripts/generate-package-versions.mjs
	node scripts/check-mcpb-manifest.mjs
	node --test scripts/mcpb-artifacts.test.mjs scripts/build-mcpb-audit.test.mjs
mcpb-smoke: mcpb
	node scripts/smoke-mcpb.mjs

breaking-typecheck:
	npm run type-check:breaking -w @apet97/clockify115-sdk

published-surface-diff:
	node --test scripts/lib/published-artifact.test.mjs scripts/published-surface-diff/diff-engine.test.mjs \
		scripts/published-surface-diff/compare-package.test.mjs scripts/published-surface-diff/extract-mcp-surface.test.mjs \
		scripts/published-surface-diff/run.test.mjs
	node scripts/published-surface-diff/run.mjs

secret-hygiene:
	node scripts/check-secret-hygiene.mjs

container-hardening:
	node --test scripts/check-container-hardening.test.mjs
	node scripts/check-container-hardening.mjs

gitleaks-config:
	bash scripts/gitleaks-config.test.sh

tag-hygiene:
	node scripts/check-tag-hygiene.mjs

version-consistency:
	node scripts/check-version-consistency.mjs
	node --test scripts/check-version-consistency.test.mjs

changelog-drift:
	node --test scripts/check-changelog-entry.test.mjs
	node scripts/check-changelog-entry.mjs

ci-contract:
	node --test scripts/release-workflow-rules.test.mjs scripts/lib/verify-plan.test.mjs scripts/ship.test.mjs

release-scripts:
	node --test scripts/release-state.test.mjs scripts/release-boundaries.test.mjs scripts/registry-smoke.test.mjs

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
llms:
	node scripts/generate-llms.mjs --write
llms-drift:
	node --test scripts/generate-llms.test.mjs
	node scripts/generate-llms.mjs --check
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
	node --test scripts/lib/behavior-reference.test.mjs scripts/behavior-site/*.test.mjs scripts/migration-rows.test.mjs

performance-budgets:
	node scripts/check-performance-budgets.mjs
performance-receipt:
	node scripts/check-performance-budgets.mjs --write-receipt

# Local loopback measurements of the built SDK (wrapper/dist); see scripts/qualification/README.md.
# Neither target is part of an aggregate, and neither sends a request off 127.0.0.1.
QUALIFICATION_ARGS ?= --size full --runs 5 --variants default,heap128
operational-qualification:
	CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' node --test scripts/qualification/qualification.test.mjs
operational-benchmark:
	CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' node scripts/qualification/run.mjs $(QUALIFICATION_ARGS)

coverage: sdk-codegen
	$(MAKE) --no-print-directory coverage-run

coverage-run:
	CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' npm run test:coverage -w @apet97/clockify115-sdk
	CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' npm run test:coverage -w @apet97/clockify115-cli
	CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' npm run test:coverage -w @apet97/clockify115-mcp
	node scripts/check-coverage-floor.mjs

mutation:
	@test "$$GITHUB_ACTIONS" = 'true' || { printf '%s\n' 'mutation is GitHub Actions-only; dispatch the Mutation workflow instead' >&2; exit 2; }
	$(MAKE) --no-print-directory sdk-codegen
	CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' npm run mutation -w @apet97/clockify115-sdk
	CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' npm run mutation -w @apet97/clockify115-mcp
	CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' npm run mutation -w @apet97/clockify115-cli
	node scripts/check-mutation-score.mjs

mutation-ci:
	node --test scripts/check-mutation-score.e2e.test.mjs \
		scripts/lib/mutation-score.test.mjs scripts/lib/mutation-score-contract.test.mjs

size: sdk-wrapper-build
	npm run build -w @apet97/clockify115-testkit
	$(MAKE) --no-print-directory size-run

size-run:
	npm run size -w @apet97/clockify115-sdk
