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

- [ ] While you work: `npm run verify:quick`
- [ ] Before a push: `npm run verify:full`. It needs Java and the TLC jar. Without them, say which checks you ran and leave the rest to CI.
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
