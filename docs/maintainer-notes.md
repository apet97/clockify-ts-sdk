# Maintainer notes

Details that bite maintainers. Read the section that matches what you are touching.
[`CONTRIBUTING.md`](../CONTRIBUTING.md) has the rules and the checks per change,
[`quality-gates.md`](./quality-gates.md) lists the gates, [`releasing.md`](./releasing.md)
has the release, and [`maintenance-playbook.md`](./maintenance-playbook.md) has the procedures.

## Running gates

- `performance-budgets` measures startup time. Under CPU contention it reports 6 to 10 times
  the budget. Run it alone, and rerun it on an idle machine before you believe a red. After a
  material runtime change, recalibrate with `make performance-receipt`.
- The canonical verify plan (`scripts/lib/verify-plan.mjs`, consumed by
  `scripts/verify.mjs`) owns aggregate order, keeping `performance-budgets`
  fatal, exactly once, and last. Make prerequisites only provide setup; never
  infer execution order from the Makefile layout.
- `make perfect-fast` runs the make exit code last; capture it directly. A
  `make ... ; echo $?` compound masks make's real status.
- Transient tsserver diagnostics during or after `npm install` or
  `make sdk-codegen` are not real. Rebuild the wrapper
  (`npm run build -w clockify-sdk-ts-115`) and run `npm run type-check -w <pkg>`;
  a clean type-check is the source of truth.

## Counts are generated

- Look-alike counts are different metrics. The live-evidence manifest's row
  count, the spec's live-success count, and the operation total each answer a
  different question; never copy one into another's slot.
- When the operation total moves, re-pin `docs/operation-coverage-contract.json`,
  `docs/openapi-source-lock.json`, and `scripts/operation-evidence-semantics.test.mjs`.

## A spec change invalidates live evidence

`live-evidence-currentness` binds the imported manifest, the sanitized receipt and the
approval to the hashes of every file in `docs/live-evidence-currentness-contract.json`: the
spec, the source lock, the operation inventory, the sandbox fingerprint, the wrapper manifest,
tsconfigs and transport, and the codegen and live scripts. `Makefile`, the root
`package.json` and the lockfile are deliberately not in it. A change makes `release-proof` red
until a [campaign](./maintenance-playbook.md#live-evidence-campaign-approval-and-import) ran
and a human approved its exact hashes.

- Batch every edit of these files before the run, or you pay for it twice.
- Only a run and its approval fix staleness. Never edit `docs/live-evidence-currentness.json`.
- `docs/openapi-source-lock.json` needs its own approval only when its content changes, which
  is a new locked commit or `sourceSha256`.

## Mutation score is GitHub-only

- Never run `make mutation`, `npm run mutation -w <pkg>`, or `npx stryker`
  locally. Dispatch the manual **Mutation** workflow (`workflow_dispatch`,
  target `all`/`wrapper`/`mcp`/`cli`). A local run costs 30+ minutes, pins two
  cores, and writes the report that `scripts/check-mutation-score.mjs` reads,
  so a stale or partial local report yields a wrong score, not a missing one.
  `make mutation-ci` verifies the wiring offline and is the only mutation gate
  in `perfect-full`.
- Dispatch the workflow after every substantive change, not only at release.
  The weekly scheduled run (Mondays 05:00 UTC, `target=all`) is a safety net,
  not a substitute.
- Floors in `docs/mutation-score-contract.json` ratchet monotonic-up. Kill an
  equivalent mutant by proving it (`// Stryker disable next-line` with the
  argument in the comment), never by lowering a floor. To prove a single
  mutant flips, apply it by hand, run that one test, and revert.
- Adding a module to a `mutate` list is a two-step change: dispatch the
  workflow first, then commit the measured floor. `check-mutation-score.mjs`
  requires an exact one-to-one mapping between active mutate sources and
  `moduleFloors`.
- Coverage floors (`docs/coverage-contract.json`) re-baseline only via a
  commit; `scripts/check-coverage-floor.mjs` reads the prior floor from
  `git show HEAD:` and rejects any downward move. Pin floors to the measured
  baseline minus a small margin, in both the package `vitest.config.ts` and
  the contract.
- Comments ship in `dist`, so documentation moves `size-run` (`size-limit`
  measures the emitted bundle). `size-run` is `perfect-full`-only, so a
  doc-only commit can red an aggregate nothing else runs. Raise a ceiling with
  the reason written down.
- A `x !== undefined ? {x} : {}` mapper is a coverage trap: test it with the
  field populated, asserting the value reaches the request body.

## MCP tools and write safety

- `mcp/src/tools/workflows/` holds the workflow-first surface (`index.ts`
  registers the tools). `defineTool(...)`, `defineGuardedTool(...)` and
  `defineDelegatingTool(...)` in `mcp/src/result.ts` own registration. The
  delegating helper is reserved for the read and write executors. Tool modules must not make raw
  `server.registerTool` calls in `mcp/src/tools/**`. `defineTool` accepts only
  `read` and `routine_write`; `defineGuardedTool` accepts `business_write`,
  `external_side_effect`, `privileged`, and `destructive` from
  `mcp/src/tool-risk.ts`.
- Guarded tools store one canonical preview for five minutes and execute that
  exact stored preview once; token calls never recompute resolution or state.
  If semantics change, update `docs/mcp-write-safety-contract.json`,
  `scripts/check-mcp-write-safety.mjs`, the tests, and `mcp/README.md`
  together. See [`mcp-write-safety-policy.md`](./mcp-write-safety-policy.md).
- Receipts carry `ids`, `changed`, `warnings`, `next`, stable error codes, and
  recovery hints. Domain create/update/delete tools populate `entity` and
  `changed` via `writeReceipt`; read-only tools stay receipt-free.
- Adding or removing a tool moves the tool count through `docs/mcp-tools.json`,
  `docs/product-surface.json`, the README tables, and the `mcp-contract` /
  `docs-counts` gates. The manifest generator reads registered tool handles.
  `scripts/check-mcp-write-safety.mjs` checks their risk, confirmation and
  annotations, and enforces the registration boundary. `operation-parity-drift` runs in
  `contract-gates` after `mcp-tool-manifest-drift` re-checks the manifest.
- CLI and MCP validate callback URLs through `assertSafeWebhookUrl`
  (`clockify-sdk-ts-115/webhooks`). The guard is offline: it rejects
  non-HTTPS, embedded credentials, private/loopback/link-local/CGNAT/metadata
  IPs (including IPv4-mapped and NAT64 `64:ff9b::/96` embeddings), and
  localhost-ish hostnames, but not DNS rebinding.
- Deleting an ACTIVE project, task, or client 400s. The archive-then-delete
  sequences live once in `archiveThenDeleteProject` /
  `archiveThenDeleteClient` (`clockify-sdk-ts-115/ensure`); the CLI and MCP
  call them. See `spec/evidence/discrepancies.md` (`deletes.archive-first.*`).

## Live credentials, sandbox, and scope filters

- `CLOCKIFY_API_KEY` and `CLOCKIFY_WORKSPACE_ID` are live sandbox values.
  Check presence, never print values. `make sandbox-key-health` is the optional
  preflight; it exits 0 when credentials are blank and never prints the key.
- Live suites require the orchestrator prefix and
  `CLOCKIFY_LIVE_WORKSPACE_CONFIRM` equal to the workspace id. Never invoke a
  package live suite directly with credentials. `sha256(workspaceId)` must
  match `docs/live-sandbox-fingerprint.json`; `CLOCKIFY_BASE_URL` must be
  unset for the evidence run.
- `make live-differential` is credentialed and not in any aggregate. It fails
  both on new drift and when a recorded `knownDrift` record stops reproducing,
  so remove an entry after fixing its cause upstream. Over-declaration is
  warn-only; read the receipt's `schemaOnlyCount`.
- `mcp/src/scope-filter.ts` builds the `{contains, ids, status}` user/group
  scope filter for holidays and time-off. Time-off **policies** scope
  `status:"ACTIVE"`; holidays keep the `"ALL"` default. See
  `spec/evidence/discrepancies.md`
  (`time-off.policies.scope.status-active-not-all`).
- A date window is a wall clock, not an instant: the core host re-reads a
  UTC instant in the account's timezone, so a whole-day UTC window is correct
  and a sub-day window is shifted. The reports host honours a `timeZone`
  request field and renders `timeInterval` in it. Never take a day from a
  reports-host timestamp by string slicing.
- Some documented routes are not live (`scheduling.calculateUsersTotals`,
  `projects.archive`). Probe a write route with a fake-id request (404 vs 405)
  before adding a tool; record dead endpoints in
  `spec/evidence/discrepancies.md`. The webhooks list ignores `page`/`page-size`.

## Generated docs and pack snapshots

- `wrapper/.packsnapshot`, `cli/.packsnapshot`, and `mcp/.packsnapshot` must be
  the sorted `npm pack --dry-run --json` file lists. `make pack-snapshot-check`
  is a CI-only pack step, not part of `contract-gates`; run it locally whenever
  package contents change.
- `make changelog-drift` reads the working tree locally but the committed diff
  in CI (via `GITHUB_EVENT_BEFORE` / `GITHUB_BASE_REF`). A commit that touches
  `wrapper/**` without its own `wrapper/CHANGELOG.md` line passes locally and
  reds CI. The scope rule is a path prefix with no exclusions, per commit.
- `make docs-quality` owns parser-backed Markdown integrity (links, images,
  heading fragments, path case, repository escapes, symlink boundaries).
  `node scripts/check-doc-links.mjs --format=json` prints the receipt; exit 1
  reports findings, exit 2 means the scanner failed. Links into `docs/api/**`
  are excluded (gitignored TypeDoc output). `make docs-quality` also runs
  `make docs-counts`, which keeps headline counts derived from generated sources.
- `docs/troubleshooting.md` is generated from `docs/error-codes.json`; run
  `make troubleshooting` after error-registry changes.
- `docs/ci-contract.json` is enforced by `check-ci-contract.mjs`
  (`workflows[]`, `supportingDocs[]`, `retiredWorkflows[]`, `crossWorkflowNodeVersion`).
  `workflows[]` must name every file in `.github/workflows`, and every action in those
  files must be pinned; the pin regex matches both `uses:` and `- uses:`.
- A release workflow has the steps that `scripts/check-release-workflows.mjs` lists. Change
  the workflow and the list together.
