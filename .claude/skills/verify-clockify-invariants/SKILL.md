---
name: verify-clockify-invariants
description: Check bounded TLA+ properties for Clockify SDK request retries, write outcomes, marker readback, page integrity, cancellation, bulk streams, rollback, testkit installations and faults, CLI batch workers and MCP admission, confirmation, recovery or drain.
---

# Verify Clockify invariants

Use this skill when you change the generated request emitter, transport, error classification, write helpers, iterator, stream, composition, batch command, testkit lifecycle, fault controls or MCP request handlers. Check the [coverage record](references/coverage.md) and the [bounds and assumptions](references/bounds.md) before you change a model.

The models and their references predate AM-4. Where they treat a verified Clockify 429 as a refusal or let a PUT, DELETE or batch write be sent again after one, the SDK no longer does: every answered write, a 429 included, is `possibly-committed`, a batch write answered 429 is `unknown`, and no write is resent (see `wrapper/CHANGELOG.md`). Those properties check the older, looser rules until the models are updated.

Sync commit: `8dfe3f79fa936da4ef35a72e0fecd63f0fe16aa2`

## Run the checks

Start at the SDK repository root. Use Java 11 or later, the pinned TLC v1.7.4 jar and the generated request runtime for this checkout. The runner checks the local jar at `~/.cache/tla2tools/v1.7.4/tla2tools.jar` or the path in `TLA2TOOLS_JAR`. The checks need no Clockify account or network access.

```sh
node formal/verify.mjs --coverage
CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' node --test formal/sync.test.mjs
CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' node formal/verify.mjs
CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' node formal/verify.mjs --mutants
CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' node formal/verify.mjs --deep
```

The coverage command lists each source, symbol, model and operator. Run `--list` for all run IDs. Use `--only ID --trace` to investigate one run.

## Interpret the results

- **PASS** means TLC completed the configured search. Read the [properties](references/properties.md) and [exclusions](references/exclusions.md) for its scope.
- **CAUGHT** means the selected fault violated its designated invariant. Layer controls must pass. A different violation, a surviving fault or a TLC failure needs review. State counts for counterexamples can vary with worker scheduling.
- **DRIFT** means a pin, a source file, an exact ordered code fragment, a coverage name or the generated runtime disagrees with the reviewed version. Review the full file, including code between anchors.
- **UNEXPECTED** requires investigation. Use the [triage steps](references/triage.md) to distinguish a product defect from a model error.

For write changes, check that only a fresh, verified Clockify refusal can authorize a later physical write. Check both retry layers, the batch worker and the bounded marker search. For page changes, check rejection before yield, all accepted fingerprints, caller truncation and the safety limit. For testkit changes, check replies to earlier installations, delivery timeouts and the number of matching reads that consume each fault.

Advance both pins together only after source review. Rerun the checks with matching pins and account for every result in the [findings record](references/findings.md).
