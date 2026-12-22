---
name: verify-clockify-invariants
description: Check bounded TLA+ properties for Clockify SDK request retries, write outcomes, marker readback, page integrity, cancellation, bulk streams, rollback, testkit installations and faults, CLI batch workers and MCP admission, confirmation, recovery or drain.
---

# Verify Clockify invariants

Use this skill when you change one of these:

- the generated request emitter, the transport or the error classification;
- a write helper, the iterator, the stream or the composition;
- the batch command, the testkit lifecycle, the fault controls or an MCP request handler.

Read the [coverage record](references/coverage.md) and the [bounds and assumptions](references/bounds.md) before you change a model.

## The write rule (AM-4)

- The SDK transports send a write once, whatever Clockify answers.
- `runWrite`, plan apply, the CLI, the MCP server and the add-on client send a write again after one answer only: Clockify's own rate-limit refusal, a 429 whose `message` is "Too many requests!" or "Too many requests". Clockify answers it before it applies the write. At most `retry.refusedWrites` (10) resends.
- Every other answer to a write is `possibly-committed`, a 429 with another body and every other 4xx included.
- A write is definitely failed only if it never left the client, or if Clockify refused every send.
- An ambiguous write is read back (found, absent after a settled second search, or unreadable) or reported as possibly committed.
- Reads repeat within one budget per call. Both retry loops spend it.

`formal/sdk/AmbiguousWrite.tla` states the rule for the SDK, plan apply, `clk115 batch` and the add-on client. The default suite also runs a planted bug, a resend after a 429 with another body, that TLC must catch.

## Run the checks

Start at the SDK repository root. You need Java 11 or later, the TLC v1.7.4 jar and the generated request runtime of this checkout. The runner reads the jar from `~/.cache/tla2tools/v1.7.4/tla2tools.jar` or from `TLA2TOOLS_JAR`. No Clockify account or network is necessary.

```sh
node formal/verify.mjs --coverage
node formal/verify.mjs --pins
CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' node --test formal/sync.test.mjs
CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' node formal/verify.mjs
CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' node formal/verify.mjs --mutants
CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' node formal/verify.mjs --deep
```

`--coverage` lists each source, symbol, model and operator. `--list` lists the run IDs. `--only ID --trace` runs one of them and prints its trace.

## Read the results

| Result | Meaning |
| --- | --- |
| `PASS` | TLC completed the configured search. The [properties](references/properties.md) and [exclusions](references/exclusions.md) give its scope. |
| `CAUGHT` | The planted fault violated its named invariant. Layer controls must pass. Examine a different violation, a fault that survives or a TLC failure. State counts of a counterexample can change with worker scheduling. |
| `DRIFT` | A pin, a source file, an ordered code fragment, a coverage name or the generated runtime does not agree with the reviewed version. A pin drift names the declaration and its model. Review that declaration, also the code between anchors. |
| `UNEXPECTED` | Use the [triage steps](references/triage.md) to tell a product defect from a model error. |

## What to check after a change

| Change | Check |
| --- | --- |
| Writes | Without Clockify's own refusal, no write of the write class is sent twice. Only an opted-in harmless-write PUT or DELETE repeats. Both retry layers spend one budget. An ambiguous write ends confirmed, confirmed absent or flagged. Check both retry layers, plan apply, the batch worker and the bounded marker search. |
| Pages | Rejection comes before yield. Check all accepted fingerprints, caller truncation and the safety limit. |
| Testkit | Check replies to earlier installations, delivery timeouts and the number of matching reads that consume each fault. |

## Pins

[`formal/reviewed-source.pins`](../../../formal/reviewed-source.pins) holds the sha256 of each top-level declaration of each covered file, with whitespace normalised. A declaration that only moves needs no new pin. A merge of branches that changed different declarations needs none.

1. Review the source.
2. Run `node formal/verify.mjs --pin`. It writes the pin file from the current sources. Never edit that file by hand.
3. Run the checks again.
4. Account for each result in the [findings record](references/findings.md).

Git merges the pin file with the union driver (`.gitattributes`). After a merge, a declaration can list the reviewed digests of both branches. Each one passes, and the next `--pin` removes the other.
