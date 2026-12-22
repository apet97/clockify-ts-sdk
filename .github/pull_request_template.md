<!--
The rules for a change are in AGENTS.md.
Do not paste secrets, customer data, raw live probe captures or private tokens.
-->

## Summary

<!-- 1-3 sentences: what changed and why. Link related issues. -->

## Surface

<!-- Tick each surface that you changed. -->

- [ ] SDK wrapper (`wrapper/*.ts`, `wrapper/tests/**`, `wrapper/examples/**`)
- [ ] CLI (`cli/src/**`, `cli/tests/**`, `cli/README.md`)
- [ ] MCP (`mcp/src/**`, `mcp/tests/**`, `mcp/README.md`)
- [ ] OpenAPI spec or generator (`spec/**`, `scripts/generate-sdk-from-openapi.mjs`, generated metadata)
- [ ] Docs or contracts (`docs/**`, `README.md`, `AGENTS.md`)
- [ ] Package or install surface (`package.json`, lockfiles, pack smoke, runtime support)
- [ ] Governance (`SECURITY.md`, `.github/ISSUE_TEMPLATE/**`, this template)
- [ ] CI or release workflow (`.github/workflows/**`): needs explicit maintainer approval

## Evidence and gates

<!-- Paste the commands that you ran, or say why the proof is deferred. -->

- [ ] Narrow contract gates: `make ...` (`make help` lists them)
- [ ] Package gates: `make wrapper-gates`, `make cli-gates`, `make mcp-gates`
- [ ] Drift: `make readme-tables-drift`, `make docs-quality`, `make contract-gates`
- [ ] Mock and replay: `make mock-contract`, `make replay-fixtures`
- [ ] Formal models, for retry, redirect, abort, composition, confirmation or drain code: `make formal-verify`
- [ ] Packed consumer: `make pack-smoke`
- [ ] Full proof, when required: `make perfect-full`
- [ ] Live proof, with a sacrificial sandbox only: `make perfect-live`

## Docs, changelog and support

- [ ] The README, cookbook or examples document each user-facing behaviour.
- [ ] Each changed package has a changelog line if its public behaviour changed.
- [ ] `docs/api-behavior.md` has each new workaround or limit of the live API.

## Diagnostics

- [ ] I considered the effect on `clockifyDiagnostics()`, `clk115 doctor --json` and `clockify://mcp/doctor`.
- [ ] No support artifact has env values, tokens, workspace IDs, raw logs, probe captures, cookies, shell history or `.env`
      files.

## Generated paths

- [ ] For a change to `spec/corrected/**`, the commit message says what the live API did, and `appliedFixCategories` in
      `local-spec-provenance.json` has a line for it.
- [ ] No hand edit in `output/ts-sdk/**` or `wrapper/src/**`.
- [ ] No raw probe file from `spec/evidence/probes/*.{json,hdr}` is committed.

## Residual risk

<!-- What is unproven, deferred, blocked upstream or accepted? -->

- Risk:
- Owner and next proof:
