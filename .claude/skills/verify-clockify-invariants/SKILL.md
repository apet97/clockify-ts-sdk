---
name: verify-clockify-invariants
description: Check bounded TLA+ safety properties when changing Clockify SDK request retries, redirects, aborts or composition, the CLI batch command, or MCP key admission, read-only deployments, guarded writes, recovery or HTTP drain.
---

# Verify Clockify invariants

TLC explores interleavings of SDK dispatch, cancellation, garbage collection, retry and rollback, the workers of a CLI batch, MCP key verification and preview consumption, and HTTP shutdown. The properties constrain duplicate or misdirected writes, lost cancellations and request bodies, misleading recovery, unauthorized token use and premature teardown within the [bounds and assumptions](references/bounds.md).

Sync commit: `2ab69005e59e7171bf7667f19151c33305009206`

Use this skill for changes to those behaviours, including the generated request emitter, fetch boundary, batch command, tool authorization, guarded-tool helpers, confirmation stores and HTTP handlers. From the repository root, `node formal/verify.mjs --coverage` prints the authoritative file/function → model/action table. Read the [coverage record](references/coverage.md) for the current correspondence and the conditions for adding a guarded tool.

```sh
CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' node formal/verify.mjs
CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' node formal/verify.mjs --mutants
```

- **PASS** means the configured invariants held throughout that finite search. Use the [property catalogue](references/properties.md) to interpret the promise and the [exclusions](references/exclusions.md) to delimit it.
- **Counterexample** means TLC reached a state that violates the named invariant. Replay the action sequence against the current source. A feasible, independently reproduced trace is a product finding. Correct an impossible model step or unsupported assumption at its source. Follow the [drift walkthrough](references/triage.md).
- **CAUGHT** means the broken variant violated its designated invariant. A surviving mutant makes the suite red. Inspect the guard, the invariant and whether the bounds can reach the distinguishing state. Layer controls should pass.
- **DRIFT** means the pin, a covered source or an anchor disagrees. Even a complete model search then needs source review. Advance both pins together to the reviewed source revision only after reconciling every changed row, running both suites and accounting for every outcome. Rerun with the matching pins and require a clean correspondence check. Keep accepted findings and historical controls in the [findings record](references/findings.md).
