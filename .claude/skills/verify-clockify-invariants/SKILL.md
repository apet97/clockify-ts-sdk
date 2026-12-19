---
name: verify-clockify-invariants
description: Check bounded TLA+ properties for Clockify SDK request retries, write outcomes, marker readback, page integrity, cancellation, bulk streams, rollback, testkit installations and faults, CLI batch workers and MCP admission, confirmation, recovery or drain.
---

# Verify Clockify invariants

Use this skill when you change the generated request emitter, transport, error classification, write helpers, iterator, stream, composition, batch command, testkit lifecycle, fault controls or MCP request handlers. Check the [coverage record](references/coverage.md) and the [bounds and assumptions](references/bounds.md) before you change a model.

The models follow AM-4: a write is sent once, whatever it is answered. Every answered write, a 429 with Clockify's own message and any other 4xx included, is `possibly-committed`; only a send that never left the client is definitely failed. An ambiguous write is read back (found, absent after a settled second search, or unreadable) or reported as possibly committed. Reads repeat within one budget per call that both retry loops spend. `formal/sdk/AmbiguousWrite.tla` states the rule end to end for the SDK, plan apply, `clk115 batch` and the add-on client, and the default suite also runs a planted resend-after-429 bug that TLC must catch.

Reviewed source: [`formal/reviewed-source.pins`](../../../formal/reviewed-source.pins) pins every top-level declaration of each covered file by the sha256 of its whitespace-normalised text. There is no sync commit: a declaration that only moves, and a merge of branches that changed different declarations, need no re-pin.

## Run the checks

Start at the SDK repository root. Use Java 11 or later, the pinned TLC v1.7.4 jar and the generated request runtime for this checkout. The runner checks the local jar at `~/.cache/tla2tools/v1.7.4/tla2tools.jar` or the path in `TLA2TOOLS_JAR`. The checks need no Clockify account or network access.

```sh
node formal/verify.mjs --coverage
node formal/verify.mjs --pins
CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' node --test formal/sync.test.mjs
CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' node formal/verify.mjs
CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' node formal/verify.mjs --mutants
CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' node formal/verify.mjs --deep
```

The coverage command lists each source, symbol, model and operator. Run `--list` for all run IDs. Use `--only ID --trace` to investigate one run.

## Interpret the results

- **PASS** means TLC completed the configured search. Read the [properties](references/properties.md) and [exclusions](references/exclusions.md) for its scope.
- **CAUGHT** means the selected fault violated its designated invariant. Layer controls must pass. A different violation, a surviving fault or a TLC failure needs review. State counts for counterexamples can vary with worker scheduling.
- **DRIFT** means a reviewed-source pin, a source file, an exact ordered code fragment, a coverage name or the generated runtime disagrees with the reviewed version. A pin drift names the changed, new or removed declaration and its model; review that declaration, including code between anchors.
- **UNEXPECTED** requires investigation. Use the [triage steps](references/triage.md) to distinguish a product defect from a model error.

For write changes, check that no write of the write class is sent twice, that only an opted-in harmless-write PUT or DELETE repeats, that both retry layers spend one budget, and that an ambiguous write ends confirmed, confirmed absent or flagged. Check both retry layers, plan apply, the batch worker and the bounded marker search. For page changes, check rejection before yield, all accepted fingerprints, caller truncation and the safety limit. For testkit changes, check replies to earlier installations, delivery timeouts and the number of matching reads that consume each fault.

Pin only after source review: `node formal/verify.mjs --pin` rewrites the pin file from the covered sources as they are. Never edit the pin file by hand. Git merges it with the union driver (`.gitattributes`), so after a merge a declaration may list both branches' reviewed digests; either one passes, and the next `--pin` drops the other. Rerun the checks and account for every result in the [findings record](references/findings.md).
