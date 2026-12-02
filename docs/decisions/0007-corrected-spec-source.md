# 0007: This repository is the source of the corrected spec

## Status

Accepted on 2026-12-01. Supersedes 0001, which made the Go MCP server in GOCLMCP the
canonical API truth.

## Context

The corrected OpenAPI used to be generated in `apet97/go-clockify` and copied
here. Since 2026-11-29 the copy carries live-verified corrections which that
repository does not have, and the maintainer decided that it is no longer the
source. Two gates still needed its checkout: `goclmcp-drift` ran the other
repository's own gates, and `spec-sync-drift` compared bytes with it and passed
without comparing anything when the checkout was absent, as it is in CI.

## Decision

`spec/corrected/clockify.corrected.openapi.yaml` is the source of the API shape.
`spec/corrected/local-spec-provenance.json` records its bytes and those of the
official document, and `make openapi-lint`, which CI runs, fails when either file
differs from the record. Both gates above are gone.

`apet97/go-clockify` remains a sibling product. The parity matrix and the live
proof compare with it; no offline gate needs its checkout.

## Consequences

- A spec edit carries its ledger entry and the refreshed record in one commit.
- `docs/openapi-source-lock.json` pins a public commit of this repository. It
  proves which bytes a maintainer approved, not that an independent source
  agrees. The outside checks that remain are the official-spec drift report and
  the sandbox campaign.
- Generated output is still never patched by hand.

## Proof

- `make openapi-lint`
- `make openapi-source-lock`
- `make official-openapi-drift`
- `make sdk-codegen-drift`
- `make operation-parity-drift`
