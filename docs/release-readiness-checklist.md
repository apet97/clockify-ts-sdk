# Release Readiness Evidence Checklist

This repo does not default to publishing packages, but it still needs a concrete
release-readiness checklist. Use this before any tag, package handoff, direct
consumer install, or final claim that the SDK, CLI, and MCP surfaces are safe to
use.

The [vendor adoption procedure](./naming-taxonomy-policy.md#if-clockify-adopts-the-project) defines the ownership and naming changes and the public interfaces to preserve.

## 2026-11-29 release candidate

| Package | Candidate | Change requiring a major |
|---|---|---|
| SDK | 6.0.0 | Rounding and redirect errors change existing call results. |
| CLI | 6.0.0 | Local validation exits 2 and projection selects JSON output. |
| MCP | 7.0.0 | Discovery defaults to lean and HTTP defaults to caller API keys. |

Both consumers require SDK `^6.0.0`. Review the [migration instructions](./migration-guide.md) and the [host evidence](./mcp-host-compatibility.md) for supported configurations. Publication requires a current human-approved live campaign. Reviewer-supplied container evidence and local host handshakes cover different checks from hosted CI, role-specific live acceptance and the pending model benchmarks.

The [instruction verification receipt](./release-instruction-receipt-2026-11-29.md) records the commands, fixture substitutions, and remaining release blockers. It covers the tree at `a33c4987` and predates later SDK, CLI and MCP changes. Rerun its checks on the release commit.

## Readiness rule

A release is not ready because the code looks finished. It is ready only when
evidence exists for each required surface and command receipts record the
commands that produced that evidence.

## Required evidence

Readiness is the evidence in this table, not a static preflight. Open
blockers live in [`risk-register.md`](./risk-register.md); close one only
through its exact closure gate and a recorded command receipt.

| Area | Evidence | Gate or file |
|---|---|---|
| Source of truth | The spec's provenance record, source lock and local SDK generation path are green. | `make perfect-full`, `make openapi-source-lock` |
| Generated boundary | No hand edits landed in `spec/corrected/**`, `output/ts-sdk/**`, or `wrapper/src/**`. | `make generated-edit-check` |
| SDK package | Type-check, tests, build, dual-build smoke, and dry-run pack pass. | `make wrapper-gates` |
| CLI package | Type-check, tests, build, and dry-run pack pass. | `make cli-gates` |
| MCP package | Type-check, tests, build, and dry-run pack pass. | `make mcp-gates` |
| Packed consumer | Fresh temp consumers can install and run packed SDK, CLI, and MCP tarballs. | `make pack-smoke` |
| Public contracts | Package, env, public API, CLI/MCP, write-safety, examples, and snippet contracts pass. | `make contract-gates`, `make perfect-fast` |
| Docs | README tables, troubleshooting, error docs, links, and headline counts are current. | `make readme-tables-drift`, `make troubleshooting-drift`, `make docs-quality` |
| Changelogs | Touched package scopes have entries under `[Unreleased]` during development. On release, the dated version section contains those entries and `[Unreleased]` is empty. | `make changelog-drift` |
| Breaking-change review | Public SDK, CLI, MCP, OpenAPI, package, and install breakage has replacement-first migration evidence. | `make release-proof` |
| Security posture | Secret hygiene, npm audit, dependency boundary, release workflows, and live-harness safety tests pass. | `make secret-hygiene`, `node scripts/check-npm-audit.mjs`, `make dependency-boundary`, `make ci-contract`, `make live-harness-tests` |
| Performance | Built artifacts are under tightened budgets calibrated from measured receipts. | `make performance-budgets`, `make performance-receipt` |
| Live proof | Live cleanup ran in a sacrificial sandbox; failed live proof must be rerun before acceptance. | `make perfect-live` |

## Publish decision boundary

Do not run `npm publish` from a laptop. Do not create or push a release tag until
all readiness evidence is present and a maintainer explicitly approves a publish
or tag workflow. The presence of `publishConfig.provenance` and
`prepublishOnly` gates is safety equipment, not permission to publish.

## Release decisions

Before treating any release decision as safe, generate and review the
no-network support bundle (`node scripts/create-support-bundle.mjs --output
/tmp/clockify-support-bundle.json`) and keep its `safeCommandHints` in the
handoff notes when they explain why a release, tag, npm publication, or
workflow change is blocked.

Supported decisions:

- `local-tarball-handoff` keeps npm publication off and is the default safe
  path when a consumer needs an installable artifact.
- `tag-github-release-only` requires explicit maintainer approval and proof that
  tag automation will not publish npm packages unexpectedly.
- `npm-via-ci` requires explicit maintainer approval, reviewed workflow posture,
  provenance, support, rollback, and post-publish smoke-install evidence.
- `retire-legacy-workflow` requires explicit maintainer approval and a dedicated
  CI/CD change that closes `legacy-release-workflow-needs-maintainer-decision`.

## Handoff decision boundary

If a future maintainer wants a package artifact without npm publication, prefer a
packed-consumer smoke path:

1. Run `make perfect-full`.
2. Run `make pack-smoke` if it was not already included in the proof path.
3. Attach the generated tarball path and command receipts.
4. Include `docs/support-runbook.md` for escalation and redaction rules.

## Readiness closure

Capture evidence for each required surface, then confirm readiness by:

1. Command receipts exist and are filled from real command output.
2. Performance budgets are calibrated from measured receipts and the receipt
   says `Budget status: tightened`.
3. Live proof is completed in a sacrificial sandbox; failed live proof must be
   rerun before acceptance.
4. `make perfect-full` passes on a clean tree.

## Operator checklist

```md
Release or handoff name:
Commit or tree state:
SDK evidence:
CLI evidence:
MCP evidence:
OpenAPI/local-generator evidence:
Packed-consumer evidence:
Docs evidence:
Security evidence:
Performance evidence:
Live proof status:
Final proof receipt path:
Publish/tag approval: none | explicit maintainer approval
Known residual risks:
```
